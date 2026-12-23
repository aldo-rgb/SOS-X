/**
 * Driver Controller - Controlador para la App del Repartidor
 * Maneja: Carga de unidad (Scan-to-Load), Retorno a bodega, Estado de ruta
 */

import { Request, Response } from 'express';
import { pool } from './db';
import { persistBase64ToS3 } from './s3Service';

// Compatibilidad de esquema: algunos entornos no tienen tracking_number o tracking_provider.
// Con to_jsonb(p)->>'campo' evitamos errores SQL cuando el campo no existe.
// Aéreo China: la guía pública/impresa es la completa (child_no, p.ej.
// AIR2615662DJOtz-001), NO el código interno CN-...  Preferimos child_no solo
// cuando empieza con AIR para no afectar otros servicios.
// Columnas reales indexables (tracking_internal tiene índice único). Se usa
// to_jsonb solo para columnas OPCIONALES que pueden no existir (tracking_number,
// skydropx_label_id, dhl_awb). Antes todo era to_jsonb → seq scan de ~19s.
const TRACKING_PUBLIC_SQL = `COALESCE(
    CASE WHEN p.child_no ~* '^AIR' THEN p.child_no END,
    to_jsonb(p)->>'tracking_number',
    p.tracking_internal,
    p.tracking_provider
)`;

const TRACKING_MATCH_SQL = `(
    -- Rutas exactas primero (usan índice de tracking_internal cuando aplica).
    p.tracking_internal = $1
    OR p.tracking_provider = $1
    OR p.child_no = $1
    OR UPPER(COALESCE(p.child_no,'')) = UPPER($1)
    OR UPPER(COALESCE(p.tracking_internal,'')) = UPPER($1)
    OR to_jsonb(p)->>'tracking_number' = $1
    OR to_jsonb(p)->>'skydropx_label_id' = $1
    OR to_jsonb(p)->>'dhl_awb' = $1
    OR REPLACE(UPPER(COALESCE(p.child_no,'')), '-', '') = REPLACE(UPPER($1), '-', '')
    OR REPLACE(UPPER(COALESCE(p.tracking_internal,'')), '-', '') = REPLACE(UPPER($1), '-', '')
    OR REPLACE(UPPER(${TRACKING_PUBLIC_SQL}), '-', '') = REPLACE(UPPER($1), '-', '')
    OR REGEXP_REPLACE(UPPER(${TRACKING_PUBLIC_SQL}), '-0+([0-9])', '-\\1', 'g')
       = REGEXP_REPLACE(UPPER($1), '-0+([0-9])', '-\\1', 'g')
)`;

// Columnas reales indexadas (delivery_status, status, assigned_driver_id,
// payment_status existen en el esquema y tienen índices). Usarlas directo — en
// vez de to_jsonb(p)->>'...' — permite usar los índices y evita seq scans
// (route-today pasaba de ~40s a instantáneo con esto).
const DELIVERY_STATUS_SQL = `COALESCE(p.delivery_status::text, p.status::text)`;

// Filtro de estado SARGABLE para el WHERE (usa idx_packages_delivery_status).
// delivery_status solo está poblado en ~8% de filas (el resto usa el enum status);
// la forma COALESCE(delivery_status, status) NO es sargable → seq scan (~2s). Esta
// versión sí usa índices (≈140ms). Usar SOLO en WHERE, no en SELECT.
const DS_IN = (vals: string[]): string => {
    const list = vals.map(v => `'${v.replace(/'/g, "''")}'`).join(', ');
    return `(p.delivery_status::text IN (${list}) OR (p.delivery_status IS NULL AND p.status::text IN (${list})))`;
};
const DS_EQ = (v: string): string => DS_IN([v]);

const ASSIGNED_DRIVER_SQL = `p.assigned_driver_id::text`;
const PAYMENT_STATUS_SQL = `COALESCE(LOWER(p.payment_status), 'paid')`;
const DELIVERY_ADDRESS_SQL = `COALESCE(to_jsonb(p)->>'delivery_address', to_jsonb(p)->>'destination_address')`;
const DELIVERY_CITY_SQL = `COALESCE(to_jsonb(p)->>'delivery_city', to_jsonb(p)->>'destination_city')`;
const DELIVERY_ZIP_SQL = `COALESCE(to_jsonb(p)->>'delivery_zip', to_jsonb(p)->>'destination_zip')`;
const RECIPIENT_NAME_SQL = `COALESCE(to_jsonb(p)->>'recipient_name', to_jsonb(p)->>'destination_contact')`;
const RECIPIENT_PHONE_SQL = `COALESCE(to_jsonb(p)->>'recipient_phone', to_jsonb(p)->>'destination_phone')`;
const CLIENT_NUMBER_SQL = `COALESCE(
    NULLIF(TRIM(to_jsonb(p)->>'client_code'), ''),
    NULLIF(TRIM(to_jsonb(p)->>'client_box_id'), ''),
    NULLIF(TRIM(to_jsonb(p)->>'box_id'), ''),
    NULLIF(TRIM(to_jsonb(p)->>'mailbox_number'), ''),
    NULLIF(TRIM(to_jsonb(p)->>'mailbox'), ''),
    NULLIF(TRIM(to_jsonb(u)->>'box_id'), '')
)`;
const REFERENCE_HINT_SQL = `COALESCE(
    NULLIF(TRIM(to_jsonb(p)->>'shipping_mark'), ''),
    NULLIF(TRIM(to_jsonb(p)->>'reference_code'), ''),
    NULLIF(TRIM(to_jsonb(p)->>'reference'), ''),
    NULLIF(TRIM(to_jsonb(p)->>'client_reference'), ''),
    NULLIF(TRIM(to_jsonb(p)->>'bl_client_code'), ''),
    NULLIF(TRIM(to_jsonb(m)->>'shipping_mark'), ''),
    NULLIF(TRIM(to_jsonb(m)->>'reference_code'), ''),
    NULLIF(TRIM(to_jsonb(m)->>'reference'), ''),
    NULLIF(TRIM(to_jsonb(m)->>'client_reference'), ''),
    NULLIF(TRIM(to_jsonb(m)->>'bl_client_code'), '')
)`;
const PACKAGE_GROUP_KEY_SQL = `COALESCE(
    NULLIF(p.master_id::text, ''),
    CONCAT('pkg-', p.id::text)
)`;
const NATIONAL_TRACKING_SQL = `COALESCE(
    to_jsonb(p)->>'national_tracking',
    to_jsonb(p)->>'skydropx_label_id',
    to_jsonb(p)->>'dhl_awb'
)`;
const NATIONAL_CARRIER_SQL = `COALESCE(p.national_carrier, p.carrier)`;
const LOADED_AT_SQL = `to_jsonb(p)->>'loaded_at'`;
const HAS_LABEL_SQL = `(
    to_jsonb(p)->>'national_label_url' IS NOT NULL
    OR to_jsonb(p)->>'national_tracking' IS NOT NULL
    OR to_jsonb(p)->>'skydropx_label_id' IS NOT NULL
    OR to_jsonb(p)->>'dhl_awb' IS NOT NULL
    OR EXISTS (SELECT 1 FROM package_documents pd WHERE pd.package_id = p.id AND pd.doc_type = 'guia_externa')
)`;

// Incluir: paquetes no-master, O masters sin hijos (standalone como US-1379808951 con PQTX).
// EXCEPCIÓN REPACK: un REPACK (US-REPACK-*) es una sola caja física consolidada; debe salir
// como UNA sola guía (el master), no como sus N guías hijas. Por eso:
//   1) se OCULTAN siempre las hijas de un master REPACK, y
//   2) se MUESTRA siempre el master REPACK (aunque tenga hijos).
// El resto de casos (no-repack) conserva exactamente la regla original.
const NOT_MASTER_WITH_CHILDREN_SQL = `(
    NOT EXISTS (
        SELECT 1 FROM packages rp
        WHERE rp.id = p.master_id
          AND rp.tracking_internal LIKE 'US-REPACK-%'
    )
    AND (
        p.tracking_internal LIKE 'US-REPACK-%'
        OR COALESCE(p.is_master, false) = false
        OR NOT EXISTS (SELECT 1 FROM packages c WHERE c.master_id = p.id LIMIT 1)
    )
)`;

let packageStatusColumnCache: 'delivery_status' | 'status' | null = null;
let packageBranchSqlCache: string | null = null;
const packageColumnsCache = new Set<string>();
const packageMissingColumnsCache = new Set<string>();
let outForDeliveryWriteStatusCache: 'out_for_delivery' | 'in_transit' | null = null;
let inCedisWriteStatusCache: 'in_cedis' | 'received_mty' | null = null;
let sentWriteStatusCache: 'sent' | 'delivered' | null = null;
let pqtxShipmentsTableExistsCache: boolean | null = null;

// Cache de 10s para getDriverRouteToday — evita recalcular cuando el repartidor
// entra/sale de pantallas rápidamente (useFocusEffect dispara en cada foco).
const routeCache = new Map<string, { data: any; expiresAt: number }>();
const ROUTE_CACHE_TTL = 10_000; // 10 segundos

export const invalidateRouteCache = (driverId: number) => {
    for (const key of routeCache.keys()) {
        if (key.startsWith(`${driverId}:`)) routeCache.delete(key);
    }
};

interface LoadingFlags {
    requirePayment: boolean;
    requireLabel: boolean;
    requirePoboxInstructions: boolean;
    // Excepciones por servicio a cada requisito: { aereo: false } deja cargar
    // aéreo sin ese requisito, sin tocar PO Box ni DHL (Aldo, 17-sep-2026).
    pagoPorServicio: Record<string, boolean>;
    etiquetaPorServicio: Record<string, boolean>;
    instruccionesPorServicio: Record<string, boolean>;
}

/** Nombre corto del servicio, como lo maneja la pantalla de Ajustes. */
export const servicioCorto = (serviceType: string | null | undefined): string | null => {
    const s = String(serviceType || '').toLowerCase();
    if (['air_chn_mx', 'china_air', 'aereo', 'air'].includes(s)) return 'aereo';
    if (['sea_chn_mx', 'china_sea', 'maritime', 'maritimo', 'fcl'].includes(s)) return 'maritimo';
    if (['pobox_usa', 'usa_pobox', 'pobox', 'usa'].includes(s)) return 'pobox';
    if (['aa_dhl', 'dhl'].includes(s)) return 'dhl';
    if (['tdi_express'].includes(s)) return 'tdi_express';
    return null;
};

/** ¿Hay que exigir el pago para cargar ESTA guía? */
export const exigePago = (flags: LoadingFlags, serviceType: string | null | undefined): boolean => {
    if (!flags.requirePayment) return false;
    const corto = servicioCorto(serviceType);
    if (corto && flags.pagoPorServicio[corto] === false) return false;
    return true;
};

/** ¿Hay que exigir la etiqueta impresa para cargar ESTA guía? */
export const exigeEtiqueta = (flags: LoadingFlags, serviceType: string | null | undefined): boolean => {
    if (!flags.requireLabel) return false;
    const corto = servicioCorto(serviceType);
    if (corto && flags.etiquetaPorServicio[corto] === false) return false;
    return true;
};

/**
 * ¿Hay que exigir instrucciones de entrega para cargar ESTA guía?
 *
 * Por servicio manda lo que diga el interruptor; si no hay nada configurado se
 * conserva la regla vieja: solo PO Box, y solo si su interruptor está prendido.
 */
export const exigeInstrucciones = (flags: LoadingFlags, serviceType: string | null | undefined): boolean => {
    const corto = servicioCorto(serviceType);
    if (corto && flags.instruccionesPorServicio[corto] !== undefined) return flags.instruccionesPorServicio[corto] === true;
    return corto === 'pobox' ? flags.requirePoboxInstructions : false;
};
let loadingFlagsCache: LoadingFlags | null = null;
let loadingFlagsCacheAt: number | null = null;
const LOADING_FLAGS_TTL_MS = 15_000;

const getLoadingFlags = async (): Promise<LoadingFlags> => {
    const now = Date.now();
    if (loadingFlagsCache && loadingFlagsCacheAt && now - loadingFlagsCacheAt < LOADING_FLAGS_TTL_MS) {
        return loadingFlagsCache;
    }
    try {
        const r = await pool.query(
            `SELECT config_key, config_value FROM system_configurations
             WHERE config_key IN ('require_payment_to_load', 'require_label_to_load', 'require_instructions_to_load_pobox', 'require_payment_to_load_by_service',
                    'require_label_to_load_by_service', 'require_instructions_to_load_by_service') AND is_active = TRUE`
        );
        const byKey: Record<string, any> = {};
        r.rows.forEach((row: any) => { byKey[row.config_key] = row.config_value; });
        loadingFlagsCache = {
            requirePayment:          byKey['require_payment_to_load']              !== undefined ? byKey['require_payment_to_load']?.enabled              !== false : true,
            requireLabel:            byKey['require_label_to_load']                !== undefined ? byKey['require_label_to_load']?.enabled                !== false : true,
            requirePoboxInstructions: byKey['require_instructions_to_load_pobox']  !== undefined ? byKey['require_instructions_to_load_pobox']?.enabled    === true  : false,
            pagoPorServicio: (byKey['require_payment_to_load_by_service'] || {}) as Record<string, boolean>,
            etiquetaPorServicio: (byKey['require_label_to_load_by_service'] || {}) as Record<string, boolean>,
            instruccionesPorServicio: (byKey['require_instructions_to_load_by_service'] || {}) as Record<string, boolean>,
        };
        loadingFlagsCacheAt = now;
    } catch {
        loadingFlagsCache = { requirePayment: true, requireLabel: true, requirePoboxInstructions: false, pagoPorServicio: {}, etiquetaPorServicio: {}, instruccionesPorServicio: {} };
        loadingFlagsCacheAt = now;
    }
    return loadingFlagsCache;
};

const getPackageStatusColumn = async (): Promise<'delivery_status' | 'status'> => {
        if (packageStatusColumnCache) return packageStatusColumnCache;

        const result = await pool.query(
                `
                    SELECT 1
                    FROM information_schema.columns
                    WHERE table_name = 'packages'
                        AND column_name = 'delivery_status'
                    LIMIT 1
                `
        );

        packageStatusColumnCache = result.rows.length > 0 ? 'delivery_status' : 'status';
        return packageStatusColumnCache;
};

const hasPackageColumn = async (columnName: string): Promise<boolean> => {
        if (packageColumnsCache.has(columnName)) return true;
        // Cache negativo: evita re-consultar information_schema en cada request para
        // columnas que NO existen (p.ej. loaded_at). Antes esto pegaba a la DB en
        // cada llamada de route-today.
        if (packageMissingColumnsCache.has(columnName)) return false;

        const result = await pool.query(
                `
                    SELECT 1
                    FROM information_schema.columns
                    WHERE table_name = 'packages'
                        AND column_name = $1
                    LIMIT 1
                `,
                [columnName]
        );

        const exists = result.rows.length > 0;
        if (exists) packageColumnsCache.add(columnName);
        else packageMissingColumnsCache.add(columnName);
        return exists;
};

    const hasPqtxShipmentsTable = async (): Promise<boolean> => {
        if (pqtxShipmentsTableExistsCache !== null) return pqtxShipmentsTableExistsCache;

        const result = await pool.query(
            `
                SELECT 1
                FROM information_schema.tables
                WHERE table_name = 'pqtx_shipments'
                LIMIT 1
            `
        );

        pqtxShipmentsTableExistsCache = result.rows.length > 0;
        return pqtxShipmentsTableExistsCache;
    };

    const getPaqueteExpressServiceRequestCode = async (nationalTracking: string | null | undefined): Promise<string | null> => {
        const tracking = String(nationalTracking || '').trim();
        if (!tracking) return null;

        const hasTable = await hasPqtxShipmentsTable();
        if (!hasTable) return null;

        try {
            const result = await pool.query(
                `
                    SELECT s.folio_porte
                    FROM pqtx_shipments s
                    WHERE UPPER(s.tracking_number) = UPPER($1)
                      AND COALESCE(s.folio_porte, '') <> ''
                    ORDER BY s.created_at DESC NULLS LAST, s.id DESC
                    LIMIT 1
                `,
                [tracking]
            );

            const rawCode = String(result.rows[0]?.folio_porte || '').trim();
            if (!rawCode) return null;

            const fromToken = rawCode.match(/([A-Z]{2,}\d[A-Z0-9]+)/i);
            const normalized = (fromToken?.[1] || rawCode)
                .replace(/\s+/g, '')
                .toUpperCase();

            return normalized || null;
        } catch (error) {
            console.warn('No se pudo obtener folio_porte desde pqtx_shipments:', error);
            return null;
        }
    };

const getOutForDeliveryWriteStatus = async (): Promise<'out_for_delivery' | 'in_transit'> => {
        const statusColumn = await getPackageStatusColumn();
        if (statusColumn === 'delivery_status') return 'out_for_delivery';

        if (outForDeliveryWriteStatusCache) return outForDeliveryWriteStatusCache;

        const result = await pool.query(
                `
                    SELECT 1
                    FROM pg_type t
                    JOIN pg_enum e ON e.enumtypid = t.oid
                    WHERE t.typname = 'package_status'
                        AND e.enumlabel = 'out_for_delivery'
                    LIMIT 1
                `
        );

        outForDeliveryWriteStatusCache = result.rows.length > 0 ? 'out_for_delivery' : 'in_transit';
        return outForDeliveryWriteStatusCache;
};

const getInCedisWriteStatus = async (): Promise<'in_cedis' | 'received_mty'> => {
        const statusColumn = await getPackageStatusColumn();
        if (statusColumn === 'delivery_status') return 'in_cedis';

        if (inCedisWriteStatusCache) return inCedisWriteStatusCache;

        const result = await pool.query(
                `
                    SELECT 1
                    FROM pg_type t
                    JOIN pg_enum e ON e.enumtypid = t.oid
                    WHERE t.typname = 'package_status'
                        AND e.enumlabel = 'in_cedis'
                    LIMIT 1
                `
        );

        inCedisWriteStatusCache = result.rows.length > 0 ? 'in_cedis' : 'received_mty';
        return inCedisWriteStatusCache;
};

    const getSentWriteStatus = async (): Promise<'shipped' | 'sent' | 'delivered'> => {
        const statusColumn = await getPackageStatusColumn();
        if (statusColumn === 'delivery_status') return 'shipped';

        if (sentWriteStatusCache) return sentWriteStatusCache as any;

        // Preferir 'shipped' (Enviado) sobre 'sent' o 'delivered'
        const result = await pool.query(
            `
                SELECT e.enumlabel
                FROM pg_type t
                JOIN pg_enum e ON e.enumtypid = t.oid
                WHERE t.typname = 'package_status'
                AND e.enumlabel IN ('shipped', 'sent', 'delivered')
                ORDER BY CASE e.enumlabel WHEN 'shipped' THEN 1 WHEN 'sent' THEN 2 ELSE 3 END
                LIMIT 1
            `
        );

        sentWriteStatusCache = result.rows[0]?.enumlabel || 'delivered';
        return sentWriteStatusCache as any;
    };

    const getPackageBranchSql = async (alias: string = 'p'): Promise<string> => {
        if (packageBranchSqlCache) {
            return packageBranchSqlCache.split('__ALIAS__').join(alias);
        }

        const result = await pool.query(
            `
              SELECT column_name
              FROM information_schema.columns
              WHERE table_name = 'packages'
                AND column_name IN ('current_branch_id', 'branch_id')
            `
        );

        const cols = new Set(result.rows.map((r: any) => r.column_name));

        if (cols.has('current_branch_id') && cols.has('branch_id')) {
            packageBranchSqlCache = 'COALESCE(__ALIAS__.current_branch_id, __ALIAS__.branch_id)';
        } else if (cols.has('current_branch_id')) {
            packageBranchSqlCache = '__ALIAS__.current_branch_id';
        } else if (cols.has('branch_id')) {
            packageBranchSqlCache = '__ALIAS__.branch_id';
        } else {
            packageBranchSqlCache = 'NULL::int';
        }

        return packageBranchSqlCache.split('__ALIAS__').join(alias);
    };

const getAuthUserId = (req: Request): number | null => {
    const rawId = (req as any).user?.id ?? (req as any).user?.userId;
    const id = Number(rawId);
    return Number.isFinite(id) && id > 0 ? id : null;
};

const getDriverBranchId = async (driverId: number): Promise<number | null> => {
    const userRes = await pool.query('SELECT branch_id FROM users WHERE id = $1', [driverId]);
    const branchId = Number(userRes.rows[0]?.branch_id);
    return Number.isFinite(branchId) && branchId > 0 ? branchId : null;
};

// ============================================================================
// SCAN TO LOAD - Escaneo para carga de unidad
// ============================================================================

/**
 * Escanear paquete para cargar a la unidad del chofer
 * Valida: existencia, asignación correcta, no duplicados
 */
export const scanPackageToLoad = async (req: Request, res: Response): Promise<any> => {
    let { barcode } = req.body;
    const driverId = getAuthUserId(req);

    if (!barcode) {
        return res.status(400).json({ error: '❌ Código de barras requerido.' });
    }

    if (!driverId) {
        return res.status(401).json({ error: '❌ Sesión no válida.' });
    }

    try {
        const packageBranchSql = await getPackageBranchSql('p');

        // Normalización flexible de cajas hijas: si viene `<MASTER>-<n>` (cualquier número de dígitos)
        // y existe una hija con `<MASTER>-<n a 4 dígitos>`, usar ese tracking. Esto evita falsos
        // "es MASTER" cuando el operador escribe `LOG26CNMX00077-001` en lugar de `-0001`.
        try {
            const original = String(barcode).trim();
            const m = original.match(/^(.+?)-(\d+)$/);
            if (m) {
                const prefix = m[1] as string;
                const rawSuffix = m[2] as string;
                const n = parseInt(rawSuffix, 10);
                // 1) Probar variantes con padding exacto (1-4 dígitos).
                if (rawSuffix.length <= 4) {
                    const padded = `${prefix}-${String(n).padStart(4, '0')}`;
                    if (padded.toUpperCase() !== original.toUpperCase()) {
                        const probe = await pool.query(
                            `SELECT 1 FROM packages WHERE UPPER(tracking_internal) = UPPER($1) LIMIT 1`,
                            [padded]
                        );
                        if (probe.rows.length > 0) {
                            barcode = padded;
                        }
                    }
                }
                // 2) Si seguimos sin match (sufijo largo o no había hija exacta),
                //    intentar LIKE: cualquier hija cuyo número empiece por lo
                //    tipeado. Cubre casos como "US-3180293332-000" (falta el
                //    último dígito) que debe resolver a "US-3180293332-0001".
                if (String(barcode).trim().toUpperCase() === original.toUpperCase()) {
                    const fuzzy = await pool.query(
                        `SELECT tracking_internal FROM packages
                         WHERE UPPER(tracking_internal) LIKE UPPER($1)
                         LIMIT 6`,
                        [`${prefix}-${rawSuffix}%`]
                    );
                    if (fuzzy.rows.length === 1) {
                        barcode = fuzzy.rows[0].tracking_internal;
                    } else if (fuzzy.rows.length > 1) {
                        return res.status(400).json({
                            error: `⚠️ Código truncado: hay ${fuzzy.rows.length}${fuzzy.rows.length >= 6 ? '+' : ''} cajas de "${prefix}" cuyo número empieza por "${rawSuffix}". Escanea el QR o captura el código completo manualmente.`,
                            barcode,
                            possibleMatches: fuzzy.rows.map((r: any) => r.tracking_internal),
                        });
                    }
                }
            }
        } catch {}

        // Recuperación del separador y del último dígito perdido por la pistola:
        // las pistolas de mano a veces (a) leen el barcode AIR/LOG/DHL completo
        // sin el guión separador y (b) en barcodes Code128/EAN se pierde el
        // último 0 de la secuencia. Caso real: el cliente escanea
        // "AIR2610265SCHJM040" pero al backend llega "AIR2610265SCHJM04".
        // Si el barcode no trae guión, separamos master + dígitos al final y
        // probamos varias variantes contra la DB en una sola query.
        try {
            const trk = String(barcode).trim().toUpperCase();
            if (!trk.includes('-')) {
                const m = trk.match(/^([A-Z]{2,3}[A-Z0-9]+?)(\d+)$/);
                if (m) {
                    const masterPrefix = m[1] as string;
                    const suffix = m[2] as string;
                    const num = parseInt(suffix, 10);
                    // Orden de prioridad: primero la hipótesis "se perdió un 0
                    // al final" (lo que más reporta la operación), luego las
                    // variantes con padding estándar.
                    const candidates = [
                        `${masterPrefix}-${suffix}0`,
                        `${masterPrefix}-${(suffix + '0').padStart(3, '0')}`,
                        `${masterPrefix}-${(suffix + '0').padStart(4, '0')}`,
                        `${masterPrefix}-${suffix}`,
                        `${masterPrefix}-${String(num).padStart(3, '0')}`,
                        `${masterPrefix}-${String(num).padStart(4, '0')}`,
                    ];
                    const uniq = [...new Set(candidates)];
                    const probe = await pool.query(
                        `SELECT tracking_internal FROM packages
                         WHERE UPPER(tracking_internal) = ANY($1::text[])
                         LIMIT 5`,
                        [uniq.map(c => c.toUpperCase())]
                    );
                    if (probe.rows.length === 1) {
                        barcode = probe.rows[0].tracking_internal;
                    } else if (probe.rows.length > 1) {
                        // Ambigüedad real (ej. existen tanto -004 como -040).
                        // Mejor pedir confirmación que adivinar mal.
                        return res.status(400).json({
                            error: '⚠️ Código truncado / ambiguo. Vuelve a escanear o ingresa el código completo manualmente.',
                            barcode,
                            possibleMatches: probe.rows.map((r: any) => r.tracking_internal),
                        });
                    } else {
                        // Las variantes exactas no matchearon. Caso peor: la
                        // pistola perdió 2+ dígitos finales. Buscamos por
                        // prefijo: cualquier hija que empiece por
                        // "<MASTER>-<digits parciales>". Si solo 1 hija
                        // calza, la usamos. Si hay varias, devolvemos la
                        // lista para que el operador confirme cuál.
                        const likePartials = [
                            `${masterPrefix}-${suffix}%`,
                            `${masterPrefix}-${suffix.replace(/^0+/, '')}%`,
                            `${masterPrefix}-0${suffix}%`,
                            `${masterPrefix}-00${suffix}%`,
                        ];
                        const fuzzy = await pool.query(
                            `SELECT tracking_internal FROM packages
                             WHERE UPPER(tracking_internal) LIKE ANY($1::text[])
                             LIMIT 6`,
                            [likePartials.map(p => p.toUpperCase())]
                        );
                        if (fuzzy.rows.length === 1) {
                            barcode = fuzzy.rows[0].tracking_internal;
                        } else if (fuzzy.rows.length > 1) {
                            return res.status(400).json({
                                error: `⚠️ Código truncado: hay ${fuzzy.rows.length}${fuzzy.rows.length >= 6 ? '+' : ''} cajas de "${masterPrefix}" cuyo número empieza por "${suffix}". Escanea el QR o captura el código completo manualmente.`,
                                barcode,
                                possibleMatches: fuzzy.rows.map((r: any) => r.tracking_internal),
                            });
                        } else if (suffix.length >= 5) {
                            // Caso peor: la pistola perdió el guion separador
                            // entre master y child (y posiblemente el último
                            // dígito). Ej.: tracking real
                            // "US-3180293332-0001" → escaneado como
                            // "US3180293332000" (falta guion y un dígito).
                            // Probamos varios puntos de corte:
                            //   prefix-<master_part>-<child_part>%
                            // donde master_part + child_part = suffix.
                            const splitPatterns: string[] = [];
                            for (let k = Math.max(4, suffix.length - 6); k <= suffix.length - 1; k++) {
                                const masterPart = suffix.slice(0, k);
                                const childPart = suffix.slice(k);
                                splitPatterns.push(`${masterPrefix}-${masterPart}-${childPart}%`);
                            }
                            if (splitPatterns.length > 0) {
                                const splitRes = await pool.query(
                                    `SELECT tracking_internal FROM packages
                                     WHERE UPPER(tracking_internal) LIKE ANY($1::text[])
                                     LIMIT 6`,
                                    [splitPatterns.map(p => p.toUpperCase())]
                                );
                                if (splitRes.rows.length === 1) {
                                    barcode = splitRes.rows[0].tracking_internal;
                                } else if (splitRes.rows.length > 1) {
                                    return res.status(400).json({
                                        error: `⚠️ Código truncado / ambiguo: hay ${splitRes.rows.length}${splitRes.rows.length >= 6 ? '+' : ''} posibles cajas. Escanea el QR o captura el código completo manualmente.`,
                                        barcode,
                                        possibleMatches: splitRes.rows.map((r: any) => r.tracking_internal),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        } catch {}

        // 1. BUSCAR EL PAQUETE — RUTA RÁPIDA primero: match exacto por columnas
        //    indexadas (índices funcionales UPPER). Evita el seq scan de ~19s del
        //    match difuso (TRACKING_MATCH_SQL) para el caso común.
        const fastMatch = await pool.query(
            `SELECT id FROM packages p
              WHERE UPPER(p.tracking_internal) = UPPER($1)
                 OR UPPER(p.tracking_provider) = UPPER($1)
                 OR UPPER(p.child_no) = UPPER($1)
              LIMIT 1`,
            [barcode]
        );
        let matchedId: number | null = fastMatch.rows[0]?.id ?? null;

        // Si el exacto falló, revisar DHL ANTES del match difuso (caro): las guías
        // DHL viven en dhl_shipments (no en packages). El repartidor las CARGA
        // (out_for_delivery); la entrega se confirma por otro flujo.
        if (matchedId === null) {
            const bcNorm = String(barcode).toUpperCase().trim();
            const bcCompact = bcNorm.replace(/[^A-Z0-9]/g, '');
            const dhlRes = await pool.query(
                `SELECT id, inbound_tracking, secondary_tracking, status, cost_payment_status
                   FROM dhl_shipments
                  WHERE UPPER(inbound_tracking) = $1
                     OR UPPER(COALESCE(secondary_tracking,'')) = $1
                     OR REGEXP_REPLACE(UPPER(inbound_tracking), '[^A-Z0-9]', '', 'g') = $2
                     OR REGEXP_REPLACE(UPPER(COALESCE(secondary_tracking,'')), '[^A-Z0-9]', '', 'g') = $2
                  LIMIT 1`,
                [bcNorm, bcCompact]
            );
            if (dhlRes.rows.length > 0) {
                const d = dhlRes.rows[0];
                const displayTn = d.secondary_tracking || d.inbound_tracking;
                if (d.status === 'delivered') {
                    return res.status(400).json({ error: '⚠️ Esta guía DHL ya fue entregada.', barcode });
                }
                if (d.status === 'out_for_delivery') {
                    return res.status(400).json({ error: '⚠️ Esta guía DHL ya está cargada en tu unidad.', barcode });
                }
                if (d.status !== 'received_mty') {
                    return res.status(400).json({ error: `⚠️ Guía DHL en estado "${d.status}" — no se puede cargar todavía.`, barcode });
                }
                const { requirePayment } = await getLoadingFlags();
                if (requirePayment && String(d.cost_payment_status || '').toLowerCase() !== 'paid') {
                    return res.status(400).json({ error: '⚠️ Falta el pago del costo DHL para poder cargar esta guía.', barcode });
                }
                await pool.query(
                    `UPDATE dhl_shipments
                        SET status = 'out_for_delivery',
                            dispatched_at = COALESCE(dispatched_at, NOW()),
                            dispatched_by = $2,
                            updated_at = NOW()
                      WHERE id = $1`,
                    [d.id, driverId]
                );
                return res.json({
                    success: true,
                    message: `✅ Guía DHL ${displayTn} cargada en tu unidad.`,
                    tracking: displayTn,
                    isDhl: true,
                });
            }
        }

        // Query pesada: por id (rápido, ya resuelto) o TRACKING_MATCH_SQL (difuso,
        // último recurso para códigos truncados/normalizados).
        const pkgRes = await pool.query(`
            SELECT 
                p.id, 
                ${TRACKING_PUBLIC_SQL} as tracking_number,
                COALESCE((to_jsonb(p)->>'is_master')::boolean, false) as is_master,
                p.master_id as master_id,
                (SELECT COUNT(*) FROM packages c WHERE c.master_id = p.id) as children_count,
                ${ASSIGNED_DRIVER_SQL} as assigned_driver_id,
                -- Para carga: si delivery_status TEXT dice 'delivered' pero el ENUM status
                -- dice un estado cargable (received_mty, etc.), el ENUM es más reciente.
                -- Usamos el ENUM cuando delivery_status dice 'delivered' para evitar falsos bloqueos.
                CASE
                    WHEN COALESCE(to_jsonb(p)->>'delivery_status','') = 'delivered'
                     AND to_jsonb(p)->>'status' NOT IN ('', 'delivered', 'sent', 'shipped')
                    THEN to_jsonb(p)->>'status'
                    ELSE ${DELIVERY_STATUS_SQL}
                END as delivery_status,
                ${LOADED_AT_SQL} as loaded_at,
                -- Si el MASTER está pagado, las hijas heredan 'paid' (aunque su propio
                -- payment_status haya quedado en 'pending' por desincronización).
                CASE
                    WHEN LOWER(COALESCE(to_jsonb(m)->>'payment_status','')) = 'paid' THEN 'paid'
                    ELSE COALESCE(LOWER(to_jsonb(p)->>'payment_status'), 'pending')
                END as payment_status,
                COALESCE(to_jsonb(p)->>'national_label_url', to_jsonb(m)->>'national_label_url') as national_label_url,
                COALESCE(to_jsonb(p)->>'national_tracking', to_jsonb(m)->>'national_tracking') as national_tracking,
                COALESCE(to_jsonb(p)->>'skydropx_label_id', to_jsonb(m)->>'skydropx_label_id') as skydropx_label_id,
                COALESCE(to_jsonb(p)->>'dhl_awb', to_jsonb(m)->>'dhl_awb') as dhl_awb,
                COALESCE(to_jsonb(p)->>'national_carrier', to_jsonb(p)->>'carrier', to_jsonb(m)->>'national_carrier', to_jsonb(m)->>'carrier') as national_carrier,
                COALESCE(to_jsonb(p)->>'assigned_address_id', to_jsonb(m)->>'assigned_address_id') as assigned_address_id,
                ${packageBranchSql} as package_branch_id,
                COALESCE(to_jsonb(p)->>'warehouse_location', to_jsonb(m)->>'warehouse_location') as warehouse_location,
                COALESCE(to_jsonb(p)->>'service_type', to_jsonb(m)->>'service_type') as service_type,
                COALESCE(to_jsonb(p)->>'user_id', to_jsonb(m)->>'user_id') as owner_user_id,
                NULL::text as driver_name,
                NULL::text as client_name,
                NULL::text as client_email
            FROM packages p
            LEFT JOIN packages m ON m.id = p.master_id
            WHERE ${matchedId !== null ? 'p.id = $1' : TRACKING_MATCH_SQL}
        `, [matchedId !== null ? matchedId : barcode]);

        if (pkgRes.rows.length === 0) {
            // DHL ya se revisó arriba (ruta rápida). Si llegamos aquí, no existe.
            return res.status(404).json({
                error: '❌ Código no encontrado en el sistema.',
                barcode
            });
        }

        const pkg = pkgRes.rows[0];

        // 1.a UBICACIÓN FÍSICA: si el paquete aún está en origen (USA / China)
        // no puede cargarse en la unidad de un chofer de MX. Esto detecta
        // errores humanos comunes (escanear guía equivocada en app de chofer).
        {
            const wh = String(pkg.warehouse_location || '').toLowerCase();
            const ds = String(pkg.delivery_status || '').toLowerCase();
            // warehouse_location es un marcador ESTÁTICO de origen (nunca se actualiza).
            // Si el paquete ya está recibido en CUALQUIER CEDIS de México (o después),
            // NO está en origen: no debe bloquearse por el marcador. Esto cubre POBOX/USK
            // (llegan a MTY) y AIR China (se reciben en CDMX, NO pasan por MTY).
            const alreadyInMx = [
                'received_mty', 'received_cedis', 'received_cdmx', 'received_cdx',
                'received_gdl', 'received_qro',
                'received', 'in_cedis', 'received_partial', 'inspected', 'pending_inspection',
                'returned_to_warehouse',   // se cargó y se regresó a bodega → sigue en MX
                'ready_pickup', 'ready_for_pickup',
                'assigned', 'out_for_delivery', 'en_ruta_entrega', 'delivered',
            ].includes(ds);
            const inOrigin = !alreadyInMx && (
                wh === 'usa_pobox' || wh === 'hidalgo_tx' ||
                wh === 'china_air' || wh === 'china_sea' || wh === 'china' ||
                (wh && wh.startsWith('china')));
            if (inOrigin) {
                return res.status(400).json({
                    error: `⛔ Este paquete aún está en ${wh.includes('china') ? 'China' : 'Hidalgo TX (USA)'}. No puede cargarse en tu unidad porque no ha llegado a México.`,
                    warehouseLocation: pkg.warehouse_location,
                    serviceType: pkg.service_type,
                    barcode
                });
            }
        }

        // 1.b RECHAZAR MASTER: el master es lógico, no es una caja física.
        // El chofer debe escanear cada hija (caja real).
        //
        // EXCEPCIÓN REPACK (US-REPACK-*): un reempaque SÍ es UNA sola caja física
        // —sus "hijas" son las guías consolidadas DENTRO de esa caja, que no tienen
        // etiqueta propia ni sufijo -0001—. Rechazarlo como master mandaba al chofer
        // a escanear sufijos que no existen ("US-REPACK-8043-0001"), que caían en
        // "código no encontrado" y dejaban el repack sin poder cargarse (tarea 1216,
        // TKT-2026-4191). El repack ya se muestra como master en la lista de
        // pendientes (NOT_MASTER_WITH_CHILDREN_SQL), así que la carga debe aceptarlo
        // igual. Se carga el master y sus hijas lo siguen (paso 5.b).
        const esRepack = /^US-REPACK-/i.test(String(pkg.tracking_number || ''));
        const isMaster = !esRepack && (pkg.is_master === true || (Number(pkg.children_count) > 0 && !pkg.master_id));
        if (isMaster) {
            const cc = Number(pkg.children_count) || 0;
            return res.status(400).json({
                error: `📦 Este es un MASTER (${cc} cajas). Escanea cada caja física con el sufijo -0001 a -${String(cc).padStart(4, '0')}.`,
                isMaster: true,
                childrenCount: cc,
                expectedSuffixRange: cc > 0 ? `${pkg.tracking_number}-0001 a ${pkg.tracking_number}-${String(cc).padStart(4, '0')}` : null,
                barcode
            });
        }

        const isPaid = String(pkg.payment_status || '').toLowerCase() === 'paid';
        const carrierLower = String(pkg.national_carrier || '').toLowerCase();
        const isLocalDelivery = carrierLower.includes('entregax') || carrierLower.includes('local') || carrierLower.includes('pick up') || carrierLower.includes('pickup');
        const hasInstructions = Boolean(pkg.assigned_address_id);
        // Etiqueta IMPRESA:
        // - Para paqueterías externas (DHL, Skydropx, Paquete Express, etc.) se
        //   requiere uno de los campos generados al comprar la guía (URL de
        //   etiqueta / número de guía nacional / id Skydropx / AWB DHL).
        // - Para entregas locales (EntregaX Local / Pickup) NO existe una guía
        //   de courier externo; nuestra propia etiqueta interna se imprime en
        //   la bodega junto con las instrucciones de entrega. Por tanto, en
        //   ese flujo la presencia de `assigned_address_id` (instrucciones
        //   asignadas) implica que la etiqueta interna ya fue generada.
        const hasExternalLabel = Boolean(
            pkg.national_label_url ||
            pkg.national_tracking ||
            pkg.skydropx_label_id ||
            pkg.dhl_awb
        );
        const hasPrintedLabel = hasExternalLabel || (isLocalDelivery && hasInstructions);

        // Caja sin cliente: nada de lo demas se puede cumplir.
        //
        // Sin dueno no hay a quien cobrarle, ni direccion que asignar, ni
        // etiqueta que imprimir. Decirle al repartidor "falta pago, etiqueta e
        // instrucciones" lo manda a buscar tres cosas que NADIE puede resolver
        // desde la unidad: lo que falta es que alguien ligue la caja a su
        // casillero. Hay 495 cajas aereas asi.
        if (!pkg.owner_user_id) {
            return res.status(400).json({
                error: '⛔ Esta caja no tiene cliente asignado. No es cosa de pago ni de etiqueta: '
                     + 'nadie puede darle instrucciones hasta que se ligue a un casillero. Avisa a CEDIS con esta guia.',
                sinCliente: true,
                hasInstructions: false,
                barcode,
            });
        }

        const flags = await getLoadingFlags();
        const requirePayment = exigePago(flags, pkg.service_type);
        const requireLabel = exigeEtiqueta(flags, pkg.service_type);
        const requireInstrucciones = exigeInstrucciones(flags, pkg.service_type);
        if ((requirePayment && !isPaid) || (requireLabel && !hasPrintedLabel) || (requireInstrucciones && !hasInstructions)) {
            const missing: string[] = [];
            if (requirePayment && !isPaid) missing.push('pago del cliente');
            if (requireInstrucciones && !hasInstructions && !requireLabel) missing.push('instrucciones de entrega');
            if (requireLabel && !hasPrintedLabel) {
                missing.push(hasInstructions ? 'etiqueta impresa (la guía tiene instrucciones pero aún no se imprimió la etiqueta)' : 'instrucciones de entrega y etiqueta');
            }
            // El resumen solo habla de lo que SE EXIGE para este servicio.
            //
            // Antes pintaba los tres siempre, asi que una caja aerea —a la que
            // a proposito no se le exige pago ni etiqueta— salia con tres
            // tachas rojas aunque lo unico que la frenara fueran las
            // instrucciones. El repartidor se iba a buscar un pago y una
            // etiqueta que por politica no existen. Lo que no se exige se dice
            // "no aplica", no se tacha.
            const marca = (seExige: boolean, cumple: boolean) =>
                !seExige ? '➖' : (cumple ? '✅' : '❌');
            const summary = [
                `${marca(requirePayment, isPaid)} Pago`,
                `${marca(requireLabel, hasPrintedLabel)} Etiqueta impresa`,
                `${marca(requireInstrucciones, hasInstructions)} Instrucciones`,
            ].join(' · ');
            return res.status(400).json({
                error: `⚠️ Falta: ${missing.join(' y ')}. ${summary}.`,
                paymentStatus: pkg.payment_status || 'pending',
                isPaid,
                hasPrintedLabel,
                hasInstructions,
                missing,
                // Para que la pantalla pinte en gris lo que no aplica en vez de
                // en rojo: una tacha roja sobre algo que no se exige es una
                // instruccion equivocada.
                seExige: { pago: requirePayment, etiqueta: requireLabel, instrucciones: requireInstrucciones },
                nationalCarrier: pkg.national_carrier || null,
                isLocalDelivery,
                barcode
            });
        }

        // El candado "otro chofer" solo debe aplicar cuando el paquete sigue EN RUTA
        // (out_for_delivery) en la unidad del otro chofer. Si ya volvió a bodega
        // (received_mty, returned_to_warehouse, etc.) está libre para reasignarse a
        // otro chofer, aunque conserve el assigned_driver_id anterior.
        const freeToReassign = pkg.delivery_status !== 'out_for_delivery';

        // 2. REGLA DE SEGURIDAD: ¿Le toca a este chofer?
        if (pkg.assigned_driver_id && Number(pkg.assigned_driver_id) !== driverId && !freeToReassign) {
            // Obtener nombre del chofer asignado para el mensaje
            const assignedDriverName = pkg.driver_name || 'otro chofer';
            return res.status(403).json({
                error: `⛔ ALTO: Este paquete está asignado a ${assignedDriverName}. Devuélvelo a bodega.`,
                assignedTo: assignedDriverName,
                barcode
            });
        }

        // Si no está asignado (o ya volvió a bodega), permitirlo solo si pertenece a la sucursal del chofer
        if (!pkg.assigned_driver_id || freeToReassign) {
            const driverBranchId = await getDriverBranchId(driverId);
            if (!driverBranchId || Number(pkg.package_branch_id) !== driverBranchId) {
                return res.status(403).json({
                    error: '⛔ Este paquete no pertenece a tu sucursal asignada.',
                    barcode
                });
            }
        }

        // 3. REGLA DE DUPLICIDAD: ¿Ya lo había escaneado?
        if (pkg.delivery_status === 'out_for_delivery' && pkg.loaded_at) {
            return res.status(400).json({ 
                error: '⚠️ Este paquete ya está cargado en tu unidad.',
                loadedAt: pkg.loaded_at,
                barcode
            });
        }

        // 4. VALIDAR QUE EL PAQUETE ESTÉ EN ESTADO CORRECTO PARA CARGAR
        const validStatusesToLoad = ['received', 'in_cedis', 'ready_for_pickup', 'ready_pickup', 'assigned', 'received_mty', 'received_cdmx', 'received_cdx', 'received_partial', 'inspected', 'pending_inspection', 'returned_to_warehouse'];
        if (!validStatusesToLoad.includes(pkg.delivery_status) && pkg.delivery_status !== 'out_for_delivery') {
            // Incluir contexto completo: si llegó hasta aquí ya pasó las
            // validaciones de pagado/etiquetado, así que el bloqueo es
            // por estado del paquete (no por falta de pago/etiqueta).
            // Aún así devolvemos paid/hasLabel para que el chofer vea
            // que esos requisitos sí están cubiertos y entienda que el
            // problema es otro (estado en bodega no apto para cargar).
            return res.status(400).json({
                error: `⚠️ Este paquete no puede cargarse aún. Estado en bodega: ${pkg.delivery_status}. ✅ Pago: pagado · ✅ Etiqueta: lista.`,
                currentStatus: pkg.delivery_status,
                paymentStatus: pkg.payment_status,
                isPaid: true,
                hasLabel: true,
                hint: 'El paquete está pagado y etiquetado, pero su estado actual no permite cargarlo. Pide a almacén que lo libere (pase a "received" / "ready_pickup").',
                barcode
            });
        }

        // 5. MARCAR COMO CARGADO (OUT FOR DELIVERY)
        const statusColumn = await getPackageStatusColumn();
        const outForDeliveryStatus = await getOutForDeliveryWriteStatus();
        const hasAssignedDriverColumn = await hasPackageColumn('assigned_driver_id');
        const hasLoadedAtColumn = await hasPackageColumn('loaded_at');

        const setParts: string[] = [`${statusColumn} = '${outForDeliveryStatus}'`, 'updated_at = NOW()'];
        const values: any[] = [pkg.id];

        if (hasAssignedDriverColumn) {
            values.push(driverId);
            // De vuelta en bodega → reasignar al chofer que lo vuelve a cargar; si
            // sigue en ruta con el mismo chofer, conservar el asignado.
            setParts.push(freeToReassign
                ? `assigned_driver_id = $${values.length}`
                : `assigned_driver_id = COALESCE(assigned_driver_id, $${values.length})`);
        }

        if (hasLoadedAtColumn) {
            setParts.push('loaded_at = NOW()');
        }

        // Auto-detectar vehículo desde la inspección de hoy del chofer
        const hasLoadedVehicleColumn = await hasPackageColumn('loaded_vehicle_id');
        if (hasLoadedVehicleColumn) {
            try {
                const inspRes = await pool.query(`
                    SELECT dvi.vehicle_id FROM daily_vehicle_inspections dvi
                    WHERE dvi.driver_id = $1
                      AND dvi.created_at >= NOW() AT TIME ZONE 'America/Monterrey' - INTERVAL '20 hours'
                    ORDER BY dvi.created_at DESC
                    LIMIT 1
                `, [driverId]);
                if (inspRes.rows[0]?.vehicle_id) {
                    values.push(inspRes.rows[0].vehicle_id);
                    setParts.push(`loaded_vehicle_id = $${values.length}`);
                }
            } catch { /* no crítico */ }
        }

        await pool.query(
            `UPDATE packages SET ${setParts.join(', ')} WHERE id = $1`,
            values
        );

        // 5.b PROPAGAR AL MASTER: si este paquete es hijo, marcar el master como
        // out_for_delivery también para que el cliente lo vea "En Ruta" en la app.
        if (pkg.master_id) {
            try {
                await pool.query(
                    `UPDATE packages SET ${statusColumn} = '${outForDeliveryStatus}', updated_at = NOW() WHERE id = $1`,
                    [pkg.master_id]
                );
            } catch (propErr) {
                console.warn('No se pudo propagar out_for_delivery al master:', propErr);
            }
        }

        // 5.c REPACK: es UNA caja física (el master) con N guías consolidadas
        // dentro. Al cargar el master, sus hijas van en ruta también, para que el
        // cliente las vea "En Ruta" y la entrega del repack las cubra (tarea 1216).
        if (esRepack) {
            try {
                await pool.query(
                    `UPDATE packages SET ${statusColumn} = '${outForDeliveryStatus}', updated_at = NOW()
                      WHERE master_id = $1 AND COALESCE(${statusColumn}::text, '') NOT IN ('delivered', 'sent', 'shipped')`,
                    [pkg.id]
                );
            } catch (propErr) {
                console.warn('No se pudo propagar out_for_delivery a las hijas del repack:', propErr);
            }
        }

        // 6. REGISTRAR EN HISTORIAL DE PAQUETE
        try {
            await pool.query(`
                INSERT INTO package_history (package_id, status, notes, created_by, created_at)
                VALUES ($1, 'out_for_delivery', 'Paquete cargado en unidad de reparto', $2, NOW())
            `, [pkg.id, driverId]);
        } catch (historyError) {
            console.warn('No se pudo registrar package_history en scanPackageToLoad:', historyError);
        }

        // TODO: Enviar notificación al cliente
        // await sendPushNotification(pkg.client_id, '🚚 En Camino', 'Tu paquete ha sido cargado en la unidad de reparto.');

        invalidateRouteCache(driverId);
        return res.json({
            success: true,
            message: '✅ Paquete cargado correctamente.',
            package: {
                id: pkg.id,
                trackingNumber: pkg.tracking_number,
                clientName: pkg.client_name
            }
        });

    } catch (error) {
        console.error('Error en scanPackageToLoad:', error);
        res.status(500).json({ error: 'Error al procesar la carga.' });
    }
};

// ============================================================================
// ROUTE INFO - Información de la ruta del día
// ============================================================================

/**
 * Obtener resumen de la ruta del chofer para hoy
 * Incluye: total asignados, cargados, entregados, pendientes
 */
export const getDriverRouteToday = async (req: Request, res: Response): Promise<any> => {
    const driverId = getAuthUserId(req);

    if (!driverId) {
        return res.status(401).json({ error: '❌ Sesión no válida.' });
    }

    try {
        const driverBranchId = await getDriverBranchId(driverId);
        // ── Cache de 10s para evitar recalcular en cada useFocusEffect ──────────
        const cacheKey = `${driverId}:${driverBranchId || 'none'}`;
        const cached = routeCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
            return res.json(cached.data);
        }
        const packageBranchSql = await getPackageBranchSql('p');
        const hasAssignedDriverColumn = await hasPackageColumn('assigned_driver_id');

        // Si el repartidor tiene sucursal, mostrar paquetes listos de su CEDIS
        // (pagados + etiquetados) tal como se ve en panel de etiquetado.
        // IMPORTANTE: excluimos masters (no son cajas físicas). Las hijas heredan
        // payment/label/carrier del master via LEFT JOIN.
        const flagsRuta = await getLoadingFlags();
        const { requirePayment: reqPay, requireLabel: reqLabel, requirePoboxInstructions: reqPobox } = flagsRuta;
        // Servicios a los que se les quitó el requisito de pago: sus guías
        // aparecen en la lista aunque no estén pagadas.
        const SERVICIOS_SQL: Record<string, string[]> = {
            aereo: ['AIR_CHN_MX', 'china_air', 'aereo', 'air'],
            maritimo: ['SEA_CHN_MX', 'china_sea', 'maritime', 'maritimo', 'fcl'],
            pobox: ['POBOX_USA', 'usa_pobox', 'pobox', 'usa'],
            dhl: ['AA_DHL', 'dhl'],
            tdi_express: ['tdi_express'],
        };
        const exentosDe = (mapa: Record<string, boolean>) => {
            const tipos = Object.entries(mapa).filter(([, v]) => v === false).flatMap(([k]) => SERVICIOS_SQL[k] || []);
            return tipos.length
                ? ` OR COALESCE(to_jsonb(p)->>'service_type', to_jsonb(m)->>'service_type') IN (${tipos.map(x => `'${x}'`).join(', ')})`
                : '';
        };
        const exentosSql = exentosDe(flagsRuta.pagoPorServicio);
        const exentosEtiquetaSql = exentosDe(flagsRuta.etiquetaPorServicio);
        const paymentWhereClause = reqPay ? `AND (
                        LOWER(COALESCE(to_jsonb(p)->>'payment_status', '')) = 'paid'
                     OR LOWER(COALESCE(to_jsonb(m)->>'payment_status', '')) = 'paid'
                     ${exentosSql}
                  )` : '';
        const labelWhereClause = reqLabel ? `AND (
                        ${exentosEtiquetaSql ? exentosEtiquetaSql.replace(/^ OR /, '') + ' OR' : ''}
                        to_jsonb(p)->>'national_label_url' IS NOT NULL
                     OR to_jsonb(p)->>'national_tracking' IS NOT NULL
                     OR to_jsonb(p)->>'skydropx_label_id' IS NOT NULL
                     OR to_jsonb(p)->>'dhl_awb' IS NOT NULL
                     OR to_jsonb(m)->>'national_label_url' IS NOT NULL
                     OR to_jsonb(m)->>'national_tracking' IS NOT NULL
                     OR to_jsonb(m)->>'skydropx_label_id' IS NOT NULL
                     OR to_jsonb(m)->>'dhl_awb' IS NOT NULL
                  )` : '';
        const pendingPromise = driverBranchId
            ? pool.query(`
                SELECT
                    p.id,
                    ${TRACKING_PUBLIC_SQL} as tracking_number,
                    ${DELIVERY_STATUS_SQL} as delivery_status,
                    ${DELIVERY_ADDRESS_SQL} as delivery_address,
                    ${DELIVERY_CITY_SQL} as delivery_city,
                    ${DELIVERY_ZIP_SQL} as delivery_zip,
                    ${RECIPIENT_NAME_SQL} as recipient_name,
                    ${RECIPIENT_PHONE_SQL} as recipient_phone,
                    COALESCE(p.national_carrier, m.national_carrier) as national_carrier,
                    COALESCE(p.assigned_address_id, m.assigned_address_id) as assigned_address_id,
                    (${HAS_LABEL_SQL}
                     OR (m.id IS NOT NULL AND (
                         to_jsonb(m)->>'national_label_url' IS NOT NULL
                         OR to_jsonb(m)->>'national_tracking' IS NOT NULL
                         OR EXISTS (SELECT 1 FROM package_documents pd WHERE pd.package_id = m.id AND pd.doc_type = 'guia_externa')
                     ))
                    ) as has_label,
                    ${CLIENT_NUMBER_SQL} as client_number,
                    ${REFERENCE_HINT_SQL} as reference_hint,
                    ROW_NUMBER() OVER (PARTITION BY ${PACKAGE_GROUP_KEY_SQL} ORDER BY p.created_at ASC, p.id ASC) as box_number,
                    COUNT(*) OVER (PARTITION BY ${PACKAGE_GROUP_KEY_SQL}) as total_boxes
                FROM packages p
                LEFT JOIN packages m ON m.id = p.master_id
                LEFT JOIN users u ON u.id::text = COALESCE(NULLIF(to_jsonb(p)->>'user_id', ''), NULLIF(to_jsonb(m)->>'user_id', ''))
                WHERE ${packageBranchSql} = $1
                  AND ${NOT_MASTER_WITH_CHILDREN_SQL}
                  AND ${DS_IN(['received', 'in_cedis', 'ready_for_pickup', 'ready_pickup', 'assigned', 'received_mty', 'received_cdmx', 'received_cdx', 'received_partial', 'inspected', 'pending_inspection', 'returned_to_warehouse'])}
                  AND COALESCE(to_jsonb(p)->>'status', '') NOT IN ('delivered', 'shipped', 'sent')
                  ${paymentWhereClause}
                ORDER BY p.updated_at ASC NULLS LAST, p.created_at ASC
            `, [driverBranchId])
            : pool.query(`
                SELECT
                    p.id,
                    ${TRACKING_PUBLIC_SQL} as tracking_number,
                    ${DELIVERY_STATUS_SQL} as delivery_status,
                    ${DELIVERY_ADDRESS_SQL} as delivery_address,
                    ${DELIVERY_CITY_SQL} as delivery_city,
                    ${DELIVERY_ZIP_SQL} as delivery_zip,
                    ${RECIPIENT_NAME_SQL} as recipient_name,
                    ${RECIPIENT_PHONE_SQL} as recipient_phone,
                    COALESCE(p.national_carrier, m.national_carrier) as national_carrier,
                    COALESCE(p.assigned_address_id, m.assigned_address_id) as assigned_address_id,
                    (${HAS_LABEL_SQL}
                     OR (m.id IS NOT NULL AND (
                         to_jsonb(m)->>'national_label_url' IS NOT NULL
                         OR to_jsonb(m)->>'national_tracking' IS NOT NULL
                         OR EXISTS (SELECT 1 FROM package_documents pd WHERE pd.package_id = m.id AND pd.doc_type = 'guia_externa')
                     ))
                    ) as has_label,
                    ${CLIENT_NUMBER_SQL} as client_number,
                    ${REFERENCE_HINT_SQL} as reference_hint,
                    ROW_NUMBER() OVER (PARTITION BY ${PACKAGE_GROUP_KEY_SQL} ORDER BY p.created_at ASC, p.id ASC) as box_number,
                    COUNT(*) OVER (PARTITION BY ${PACKAGE_GROUP_KEY_SQL}) as total_boxes
                FROM packages p
                LEFT JOIN packages m ON m.id = p.master_id
                                LEFT JOIN users u ON u.id::text = COALESCE(NULLIF(to_jsonb(p)->>'user_id', ''), NULLIF(to_jsonb(m)->>'user_id', ''))
                WHERE ${ASSIGNED_DRIVER_SQL} = $1::text
                  AND ${NOT_MASTER_WITH_CHILDREN_SQL}
                  AND ${DS_IN(['received', 'in_cedis', 'ready_for_pickup', 'ready_pickup', 'assigned', 'received_mty', 'received_cdmx', 'received_cdx', 'received_partial', 'inspected', 'pending_inspection', 'returned_to_warehouse'])}
                  AND COALESCE(to_jsonb(p)->>'status', '') NOT IN ('delivered', 'shipped', 'sent')
                ORDER BY p.created_at ASC
            `, [driverId]);

        // Obtener lista de paquetes ya cargados (out for delivery)
        const loadedPromise = hasAssignedDriverColumn
            ? pool.query(`
                SELECT 
                    p.id,
                    ${TRACKING_PUBLIC_SQL} as tracking_number,
                    ${DELIVERY_STATUS_SQL} as delivery_status,
                    ${DELIVERY_ADDRESS_SQL} as delivery_address,
                    ${DELIVERY_CITY_SQL} as delivery_city,
                    ${DELIVERY_ZIP_SQL} as delivery_zip,
                    ${RECIPIENT_NAME_SQL} as recipient_name,
                    ${RECIPIENT_PHONE_SQL} as recipient_phone,
                    ${LOADED_AT_SQL} as loaded_at,
                    ${NATIONAL_TRACKING_SQL} as national_tracking,
                    COALESCE(p.national_carrier, m.national_carrier) as national_carrier,
                    ${CLIENT_NUMBER_SQL} as client_number,
                    ${REFERENCE_HINT_SQL} as reference_hint,
                    ROW_NUMBER() OVER (PARTITION BY ${PACKAGE_GROUP_KEY_SQL} ORDER BY p.created_at ASC, p.id ASC) as box_number,
                    COUNT(*) OVER (PARTITION BY ${PACKAGE_GROUP_KEY_SQL}) as total_boxes
                FROM packages p
                LEFT JOIN packages m ON m.id = p.master_id
                                LEFT JOIN users u ON u.id::text = COALESCE(NULLIF(to_jsonb(p)->>'user_id', ''), NULLIF(to_jsonb(m)->>'user_id', ''))
                WHERE (
                    ${ASSIGNED_DRIVER_SQL} = $1::text
                    OR (${ASSIGNED_DRIVER_SQL} IS NULL
                        AND p.updated_at >= NOW() - INTERVAL '7 days')
                )
                  AND ${DS_EQ('out_for_delivery')}
                  AND ${NOT_MASTER_WITH_CHILDREN_SQL}
                ORDER BY p.updated_at ASC, p.created_at ASC
            `, [driverId])
            : driverBranchId
                ? pool.query(`
                    SELECT
                        p.id,
                        ${TRACKING_PUBLIC_SQL} as tracking_number,
                        ${DELIVERY_STATUS_SQL} as delivery_status,
                        ${DELIVERY_ADDRESS_SQL} as delivery_address,
                        ${DELIVERY_CITY_SQL} as delivery_city,
                        ${DELIVERY_ZIP_SQL} as delivery_zip,
                        ${RECIPIENT_NAME_SQL} as recipient_name,
                        ${RECIPIENT_PHONE_SQL} as recipient_phone,
                        ${LOADED_AT_SQL} as loaded_at,
                        ${NATIONAL_TRACKING_SQL} as national_tracking,
                        COALESCE(p.national_carrier, m.national_carrier) as national_carrier,
                        ${CLIENT_NUMBER_SQL} as client_number,
                        ${REFERENCE_HINT_SQL} as reference_hint,
                        ROW_NUMBER() OVER (PARTITION BY ${PACKAGE_GROUP_KEY_SQL} ORDER BY p.created_at ASC, p.id ASC) as box_number,
                        COUNT(*) OVER (PARTITION BY ${PACKAGE_GROUP_KEY_SQL}) as total_boxes
                    FROM packages p
                    LEFT JOIN packages m ON m.id = p.master_id
                                        LEFT JOIN users u ON u.id::text = COALESCE(NULLIF(to_jsonb(p)->>'user_id', ''), NULLIF(to_jsonb(m)->>'user_id', ''))
                    WHERE ${packageBranchSql} = $1
                      AND ${DS_EQ('out_for_delivery')}
                      AND ${NOT_MASTER_WITH_CHILDREN_SQL}
                    ORDER BY p.updated_at ASC, p.created_at ASC
                `, [driverBranchId])
                : Promise.resolve({ rows: [] as any[] });

        // CLIENT_NUMBER_SQL usa alias 'u' — no disponible aquí, usar fallback sin 'u'
        const CLIENT_NUMBER_NO_USER_SQL = `COALESCE(
            NULLIF(TRIM(to_jsonb(p)->>'client_code'), ''),
            NULLIF(TRIM(to_jsonb(p)->>'client_box_id'), ''),
            NULLIF(TRIM(to_jsonb(p)->>'box_id'), ''),
            NULLIF(TRIM(to_jsonb(p)->>'mailbox_number'), ''),
            NULLIF(TRIM(to_jsonb(p)->>'mailbox'), '')
        )`;
        const DELIVERED_SELECT = `
            SELECT p.id, ${TRACKING_PUBLIC_SQL} as tracking_number,
                ${DELIVERY_STATUS_SQL} as delivery_status,
                ${DELIVERY_ADDRESS_SQL} as delivery_address,
                ${DELIVERY_CITY_SQL} as delivery_city,
                ${RECIPIENT_NAME_SQL} as recipient_name,
                COALESCE(p.national_carrier, m.national_carrier) as national_carrier,
                ${CLIENT_NUMBER_NO_USER_SQL} as client_number,
                p.updated_at
            FROM packages p
            LEFT JOIN packages m ON m.id = p.master_id
        `;
        const deliveredPromise = hasAssignedDriverColumn
            ? pool.query(`${DELIVERED_SELECT}
                WHERE p.assigned_driver_id::text = $1::text
                    AND ${DS_IN(['delivered', 'sent', 'shipped'])}
                    AND DATE(p.updated_at) = CURRENT_DATE
                    AND COALESCE(p.is_master, false) = false
                ORDER BY p.updated_at DESC
            `, [driverId])
            : driverBranchId
                ? pool.query(`${DELIVERED_SELECT}
                    WHERE ${packageBranchSql} = $1
                        AND ${DS_IN(['delivered', 'sent', 'shipped'])}
                        AND DATE(p.updated_at) = CURRENT_DATE
                        AND COALESCE(p.is_master, false) = false
                    ORDER BY p.updated_at DESC
                `, [driverBranchId])
                : Promise.resolve({ rows: [] as any[] });

        // DHL: incluir para drivers de sucursal MTY o drivers con assigned_driver_id
        // (sistema opera actualmente solo en Monterrey — ampliar con city filter si se expande)
        const isMtyBranch = driverBranchId != null
            ? await pool.query(
                `SELECT 1 FROM branches WHERE id = $1 AND city ILIKE '%monterrey%'`,
                [driverBranchId]
              ).then(r => r.rows.length > 0).catch(() => false)
            : hasAssignedDriverColumn; // si usa assigned_driver_id es driver MTY

        // Query DHL shipments pendientes de entrega local MTY (solo sucursales MTY)
        const dhlPendingPromise = isMtyBranch
            ? pool.query(`
                SELECT
                    'DHL-' || ds.id::text AS id,
                    COALESCE(NULLIF(ds.secondary_tracking,''), ds.inbound_tracking) AS tracking_number,
                    ds.inbound_tracking AS national_tracking,
                    COALESCE(NULLIF(ds.national_carrier, ''), 'DHL') AS national_carrier,
                    ds.status AS delivery_status,
                    COALESCE(
                        a.street || ' ' || a.exterior_number,
                        'Pendiente de asignar'
                    ) AS delivery_address,
                    COALESCE(a.city, 'MTY') AS delivery_city,
                    a.zip_code AS delivery_zip,
                    u.full_name AS recipient_name,
                    u.phone AS recipient_phone,
                    ds.box_id AS client_number,
                    true AS is_dhl_shipment,
                    ds.delivery_address_id AS assigned_address_id,
                    (ds.national_tracking IS NOT NULL OR ds.national_label_url IS NOT NULL) AS has_label
                FROM dhl_shipments ds
                LEFT JOIN users u ON u.id = ds.user_id
                LEFT JOIN addresses a ON a.id = ds.delivery_address_id
                WHERE ds.status = 'received_mty'
                  -- Misma regla que los paquetes: solo aparecen las guías DHL
                  -- PAGADAS (cost_payment_status='paid') y con ETIQUETA impresa.
                  ${reqPay ? `AND LOWER(COALESCE(ds.cost_payment_status,'')) = 'paid'` : ``}
                  ${reqLabel ? `AND (ds.national_tracking IS NOT NULL OR ds.national_label_url IS NOT NULL)` : ``}
                ORDER BY ds.created_at ASC
            `)
            : Promise.resolve({ rows: [] as any[] });

        // DHL ya CARGADAS (out_for_delivery) → cuentan como cargadas y pasan a
        // "Confirmar Entrega". La entrega se confirma por su propio flujo.
        const dhlLoadedPromise = isMtyBranch
            ? pool.query(`
                SELECT
                    'DHL-' || ds.id::text AS id,
                    COALESCE(NULLIF(ds.secondary_tracking,''), ds.inbound_tracking) AS tracking_number,
                    ds.inbound_tracking AS national_tracking,
                    COALESCE(NULLIF(ds.national_carrier, ''), 'DHL') AS national_carrier,
                    ds.status AS delivery_status,
                    COALESCE(a.street || ' ' || a.exterior_number, 'Pendiente de asignar') AS delivery_address,
                    COALESCE(a.city, 'MTY') AS delivery_city,
                    a.zip_code AS delivery_zip,
                    u.full_name AS recipient_name,
                    u.phone AS recipient_phone,
                    ds.box_id AS client_number,
                    true AS is_dhl_shipment,
                    ds.delivery_address_id AS assigned_address_id,
                    ds.dispatched_at AS loaded_at,
                    (ds.national_tracking IS NOT NULL OR ds.national_label_url IS NOT NULL) AS has_label
                FROM dhl_shipments ds
                LEFT JOIN users u ON u.id = ds.user_id
                LEFT JOIN addresses a ON a.id = ds.delivery_address_id
                WHERE ds.status = 'out_for_delivery'
                ORDER BY ds.dispatched_at ASC NULLS LAST
            `)
            : Promise.resolve({ rows: [] as any[] });

        // DHL entregadas HOY → aparecen en "Entregados hoy".
        const dhlDeliveredPromise = isMtyBranch
            ? pool.query(`
                SELECT
                    'DHL-' || ds.id::text AS id,
                    COALESCE(NULLIF(ds.secondary_tracking,''), ds.inbound_tracking) AS tracking_number,
                    ds.inbound_tracking AS national_tracking,
                    COALESCE(NULLIF(ds.national_carrier, ''), 'DHL') AS national_carrier,
                    ds.status AS delivery_status,
                    COALESCE(a.street || ' ' || a.exterior_number, 'Pendiente de asignar') AS delivery_address,
                    COALESCE(a.city, 'MTY') AS delivery_city,
                    a.zip_code AS delivery_zip,
                    u.full_name AS recipient_name,
                    u.phone AS recipient_phone,
                    ds.box_id AS client_number,
                    true AS is_dhl_shipment,
                    ds.delivered_at
                FROM dhl_shipments ds
                LEFT JOIN users u ON u.id = ds.user_id
                LEFT JOIN addresses a ON a.id = ds.delivery_address_id
                WHERE ds.status = 'delivered' AND DATE(ds.delivered_at) = CURRENT_DATE
                ORDER BY ds.delivered_at DESC
            `)
            : Promise.resolve({ rows: [] as any[] });

        // Ejecutar las queries en paralelo
        const [pendingRes, loadedResRaw, deliveredRawRes, dhlPendingRes, dhlLoadedRes, dhlDeliveredRes] = await Promise.all([
            pendingPromise, loadedPromise, deliveredPromise, dhlPendingPromise, dhlLoadedPromise, dhlDeliveredPromise
        ]);
        // Entregados hoy = packages + DHL entregadas hoy
        const deliveredTodayRes = { rows: [...deliveredRawRes.rows, ...dhlDeliveredRes.rows] };
        // Combinar cargados regulares (packages) + DHL cargadas
        const loadedRes = { rows: [...loadedResRaw.rows, ...dhlLoadedRes.rows] };

        // Combinar pendientes regulares + DHL pendientes
        const allPendingRows = [...pendingRes.rows, ...dhlPendingRes.rows];

        const deliveredToday = deliveredTodayRes.rows.length;

                const isLocalCarrier = (carrier: string) => {
                    const c = String(carrier || '').toLowerCase();
                    return !c || c.includes('local') || c.includes('entregax') || c.includes('pickup') || c.includes('pick up') || c.includes('bodega');
                };
                const isPoBox = (p: any) => /^US-/i.test(String(p.tracking_number || ''));

                // Cada servicio decide si exige instrucciones para aparecer aquí.
                // La consulta de pendientes no trae service_type, así que se
                // deduce de la guía: US- es PO Box, AIR/CN- es TDI Aéreo, TDX-
                // es TDI Express. Sin esto, quitar el requisito de PO Box se
                // habría llevado por delante su filtro de siempre.
                const servicioDeFila = (p: any): string => {
                    const t = String(p.tracking_number || '').toUpperCase();
                    if (t.startsWith('US-')) return 'POBOX_USA';
                    if (t.startsWith('TDX-')) return 'tdi_express';
                    if (t.startsWith('AIR') || t.startsWith('CN-')) return 'AIR_CHN_MX';
                    if (t.startsWith('LOG')) return 'SEA_CHN_MX';
                    return String(p.service_type || '');
                };
                const visiblePending = allPendingRows.filter(p =>
                    !exigeInstrucciones(flagsRuta, p.service_type || servicioDeFila(p)) || !!p.assigned_address_id);

                // Un envío es HANDOFF a paquetería (Salidas Paqueterías) si su carrier
                // nacional es un courier externo. Paquetes normales: carrier presente y
                // no-local. dhl_shipments: solo si el carrier es un courier real
                // (paquete_express, fedex…), NO el 'DHL' por defecto (= entrega local MTY).
                const carrierKey = (c: string) => String(c || '').replace(/[\s_]+/g, '').toLowerCase();
                const isCourierHandoff = (p: any) => {
                    const c = p.national_carrier || '';
                    if (!c || isLocalCarrier(c)) return false;
                    if (p.is_dhl_shipment) return carrierKey(c) !== 'dhl';
                    return true;
                };
                // Entrega LOCAL del driver: no es handoff Y (es DHL o carrier local).
                const isLocalDelivery = (p: any) => !isCourierHandoff(p) && (p.is_dhl_shipment || isLocalCarrier(String(p.national_carrier || '')));
                // CDMX despacha entrega local y eVISA con GUÍA INTERNA (AIR/CN/LOG),
                // sin etiqueta de courier externo. Exigir has_label dejaba esas
                // cajas fuera de Salidas Locales y Paqueterías aunque estuvieran
                // listas. Si ya tiene instrucciones, su etiqueta interna está
                // impresa (igual criterio que scan-load). Solo CDMX (sucursal 2);
                // MTY no se toca.
                const esCdmx = Number(driverBranchId) === 2;
                const listoParaSalir = (p: any) => p.has_label || (esCdmx && !!p.assigned_address_id);
                // pendingToLoad = entregas LOCALES pendientes listas (Salidas Locales).
                const pendingToLoad = reqLabel
                    ? visiblePending.filter(p => listoParaSalir(p) && isLocalDelivery(p)).length
                    : visiblePending.filter(p => isLocalDelivery(p)).length;
                const loadedToday = loadedRes.rows.length;
                // "Asignados Hoy" es el TOTAL (umbral): todo lo pendiente visible (local +
                // paquetería, packages + DHL) + cargados + entregados hoy. Antes solo
                // sumaba pendingToLoad (local) y por eso no contaba DHL/paqueterías.
                const totalAssigned = visiblePending.length + loadedToday + deliveredToday;
                const outStatus = await getOutForDeliveryWriteStatus();
                // Incluir DHL pendientes (allPendingRows) para que las guías DHL vía
                // courier externo (Paquete Express) cuenten en Salidas Paqueterías.
                const allPkgs = [...allPendingRows, ...loadedRes.rows];
                // paqueteriaCount = handoffs a courier externo que el front muestra
                // (mismo gate de etiqueta que DriverHomeScreen).
                const paqueteriaCount = allPkgs.filter(p => {
                    if (!isCourierHandoff(p)) return false;
                    const isLoaded = String(p.delivery_status || '').includes('out_for_delivery')
                                  || String(p.delivery_status || '').includes('in_transit');
                    if (!isLoaded && reqLabel && !listoParaSalir(p)) return false;
                    return true;
                }).length;

        const payload = {
            success: true,
            route: {
                totalAssigned, loadedToday, deliveredToday,
                pendingToLoad, paqueteriaCount, requireLabelToLoad: reqLabel, requirePoboxInstructions: reqPobox,
                // Solo CDMX (sucursal 2): sus cajas suelen no caer en el carrier
                // "local/DHL" con que la app cuenta los pendientes, así que el
                // manifiesto se vacía antes de tiempo y la pantalla cantaba
                // "listo" dejando el resto para cargar de una por una. Con esta
                // bandera la app de CDMX mantiene el escáner activo para seguir
                // cargando en serie. MTY (sucursal 1) no se toca.
                allowExtraLoading: Number(driverBranchId) === 2,
                // CDMX: la app relaja el requisito de etiqueta externa en las
                // listas de salida (local/eVISA se despachan con guía interna).
                isCdmxBranch: esCdmx,
                pendingPackages: visiblePending,
                loadedPackages: loadedRes.rows,
                deliveredPackages: deliveredTodayRes.rows,
            },
        };
        routeCache.set(cacheKey, { data: payload, expiresAt: Date.now() + ROUTE_CACHE_TTL });
        return res.json(payload);

    } catch (error) {
        console.error('Error en getDriverRouteToday:', error);
        res.status(500).json({ error: 'Error al obtener información de ruta.' });
    }
};

// ============================================================================
// RETURN TO WAREHOUSE - Escaneo de retorno a bodega
// ============================================================================

/**
 * Escanear paquete al regresar a bodega (no entregado)
 * Devuelve el paquete al inventario del CEDIS
 */
export const scanPackageReturn = async (req: Request, res: Response): Promise<any> => {
    const { barcode, returnReason } = req.body;
    const driverId = getAuthUserId(req);

    if (!barcode) {
        return res.status(400).json({ error: '❌ Código de barras requerido.' });
    }

    if (!driverId) {
        return res.status(401).json({ error: '❌ Sesión no válida.' });
    }

    // Razones válidas de retorno
    const validReasons = [
        'client_not_home',      // Cliente no estaba
        'wrong_address',        // Dirección incorrecta
        'client_refused',       // Cliente rechazó
        'damaged_package',      // Paquete dañado
        'reschedule_requested', // Reprogramación solicitada
        'access_denied',        // No se pudo acceder
        'other'                 // Otro
    ];

    const reason = returnReason || 'client_not_home';

    try {
        const packageBranchSql = await getPackageBranchSql('p');

        // 1. BUSCAR EL PAQUETE
        const pkgRes = await pool.query(`
            SELECT 
                p.id, 
                ${TRACKING_PUBLIC_SQL} as tracking_number,
                ${ASSIGNED_DRIVER_SQL} as assigned_driver_id,
                ${DELIVERY_STATUS_SQL} as delivery_status,
                ${packageBranchSql} as package_branch_id
            FROM packages p
            WHERE ${TRACKING_MATCH_SQL}
        `, [barcode]);

        if (pkgRes.rows.length === 0) {
            return res.status(404).json({ 
                error: '❌ Código no encontrado en el sistema.',
                barcode 
            });
        }

        const pkg = pkgRes.rows[0];

        // 2. VALIDAR QUE SEA DEL CHOFER QUE LO TENÍA
        if (pkg.assigned_driver_id && Number(pkg.assigned_driver_id) !== driverId) {
            return res.status(403).json({ 
                error: '⛔ Este paquete no estaba asignado a ti.',
                barcode
            });
        }

        if (!pkg.assigned_driver_id) {
            const driverBranchId = await getDriverBranchId(driverId);
            if (!driverBranchId || Number(pkg.package_branch_id) !== driverBranchId) {
                return res.status(403).json({
                    error: '⛔ Este paquete no pertenece a tu sucursal asignada.',
                    barcode
                });
            }
        }

        // 3. VALIDAR QUE ESTABA EN RUTA
        if (pkg.delivery_status !== 'out_for_delivery') {
            return res.status(400).json({ 
                error: `⚠️ Este paquete no estaba en ruta. Estado: ${pkg.delivery_status}`,
                currentStatus: pkg.delivery_status,
                barcode
            });
        }

        // 4. DEVOLVER A BODEGA
        const statusColumn = await getPackageStatusColumn();
        const returnStatus = 'returned_to_warehouse';
        const hasLoadedAtColumn = await hasPackageColumn('loaded_at');
        const hasReturnReasonColumn = await hasPackageColumn('return_reason');
        const hasReturnCountColumn = await hasPackageColumn('return_count');

        const setParts: string[] = [`${statusColumn} = '${returnStatus}'`, 'updated_at = NOW()'];
        const values: any[] = [pkg.id];

        if (hasLoadedAtColumn) {
            setParts.push('loaded_at = NULL');
        }

        // Al retornar a bodega, liberar el paquete del chofer para que pueda
        // reasignarse a otro chofer en el siguiente intento de entrega. Antes
        // quedaba assigned_driver_id del chofer anterior → "asignado a otro chofer".
        if (await hasPackageColumn('assigned_driver_id')) {
            setParts.push('assigned_driver_id = NULL');
        }

        if (hasReturnReasonColumn) {
            values.push(reason);
            setParts.push(`return_reason = $${values.length}`);
        }

        if (hasReturnCountColumn) {
            setParts.push('return_count = COALESCE(return_count, 0) + 1');
        }

        await pool.query(
            `UPDATE packages SET ${setParts.join(', ')} WHERE id = $1`,
            values
        );

        // 5. REGISTRAR EN HISTORIAL
        const reasonLabels: Record<string, string> = {
            'client_not_home': 'Cliente no estaba en domicilio',
            'wrong_address': 'Dirección incorrecta o no encontrada',
            'client_refused': 'Cliente rechazó el paquete',
            'damaged_package': 'Paquete dañado',
            'reschedule_requested': 'Cliente solicitó reprogramación',
            'access_denied': 'No se pudo acceder al domicilio',
            'other': 'Otro motivo'
        };

        try {
            await pool.query(`
                INSERT INTO package_history (package_id, status, notes, created_by, created_at)
                VALUES ($1, 'returned_to_warehouse', $2, $3, NOW())
            `, [pkg.id, `Retornado a CEDIS: ${reasonLabels[reason] || reason}`, driverId]);
        } catch (historyError) {
            console.warn('No se pudo registrar package_history en scanPackageReturn:', historyError);
        }

        return res.json({ 
            success: true, 
            message: '✅ Paquete devuelto a bodega correctamente.',
            package: {
                id: pkg.id,
                trackingNumber: pkg.tracking_number,
                returnReason: reason,
                reasonLabel: reasonLabels[reason] || reason
            }
        });

    } catch (error) {
        console.error('Error en scanPackageReturn:', error);
        res.status(500).json({ error: 'Error al procesar el retorno.' });
    }
};

/**
 * Obtener resumen de paquetes a retornar
 * Lista todos los paquetes que el chofer tiene como out_for_delivery
 */
export const getPackagesToReturn = async (req: Request, res: Response): Promise<any> => {
    const driverId = getAuthUserId(req);

    if (!driverId) {
        return res.status(401).json({ error: '❌ Sesión no válida.' });
    }

    try {
        const hasAssignedDriverColumn = await hasPackageColumn('assigned_driver_id');
        const driverBranchId = await getDriverBranchId(driverId);
        const packageBranchSql = await getPackageBranchSql('p');

        const packagesRes = hasAssignedDriverColumn
            ? await pool.query(`
                SELECT 
                    p.id,
                    ${TRACKING_PUBLIC_SQL} as tracking_number,
                    ${DELIVERY_ADDRESS_SQL} as delivery_address,
                    ${DELIVERY_CITY_SQL} as delivery_city,
                    ${RECIPIENT_NAME_SQL} as recipient_name,
                    ${LOADED_AT_SQL} as loaded_at
                FROM packages p
                WHERE ${ASSIGNED_DRIVER_SQL} = $1::text
                    AND ${DS_EQ('out_for_delivery')}
                    AND COALESCE((to_jsonb(p)->>'is_master')::boolean, false) = false
                ORDER BY p.updated_at ASC, p.created_at ASC
            `, [driverId])
            : driverBranchId
                ? await pool.query(`
                    SELECT 
                        p.id,
                        ${TRACKING_PUBLIC_SQL} as tracking_number,
                        ${DELIVERY_ADDRESS_SQL} as delivery_address,
                        ${DELIVERY_CITY_SQL} as delivery_city,
                        ${RECIPIENT_NAME_SQL} as recipient_name,
                        ${LOADED_AT_SQL} as loaded_at
                    FROM packages p
                    WHERE ${packageBranchSql} = $1
                        AND ${DS_EQ('out_for_delivery')}
                        AND COALESCE((to_jsonb(p)->>'is_master')::boolean, false) = false
                    ORDER BY p.updated_at ASC, p.created_at ASC
                `, [driverBranchId])
                : { rows: [] as any[] };

        return res.json({
            success: true,
            totalToReturn: packagesRes.rows.length,
            packages: packagesRes.rows
        });

    } catch (error) {
        console.error('Error en getPackagesToReturn:', error);
        res.status(500).json({ error: 'Error al obtener paquetes pendientes.' });
    }
};

// ============================================================================
// DELIVERY CONFIRMATION - Confirmar entrega
// ============================================================================

/**
 * Confirmar entrega de un paquete
 * Incluye: firma digital, foto de evidencia
 */
export const confirmDelivery = async (req: Request, res: Response): Promise<any> => {
    const { barcode, signatureBase64, photoBase64, recipientName, notes } = req.body;
    const driverId = getAuthUserId(req);
    const recipientNameTrimmed = String(recipientName || '').trim();

    if (!barcode) {
        return res.status(400).json({ error: '❌ Código de barras requerido.' });
    }

    if (!driverId) {
        return res.status(401).json({ error: '❌ Sesión no válida.' });
    }

    try {
        const packageBranchSql = await getPackageBranchSql('p');

        // 1. BUSCAR EL PAQUETE (con herencia de master para hijas)
        const pkgRes = await pool.query(`
            SELECT 
                p.id, 
                ${TRACKING_PUBLIC_SQL} as tracking_number,
                ${ASSIGNED_DRIVER_SQL} as assigned_driver_id,
                ${DELIVERY_STATUS_SQL} as delivery_status,
                ${packageBranchSql} as package_branch_id,
                COALESCE(
                    to_jsonb(p)->>'national_tracking',
                    to_jsonb(p)->>'skydropx_label_id',
                    to_jsonb(p)->>'dhl_awb',
                    to_jsonb(m)->>'national_tracking',
                    to_jsonb(m)->>'skydropx_label_id',
                    to_jsonb(m)->>'dhl_awb'
                ) as national_tracking,
                COALESCE(
                    to_jsonb(p)->>'national_carrier',
                    to_jsonb(p)->>'carrier',
                    to_jsonb(m)->>'national_carrier',
                    to_jsonb(m)->>'carrier'
                ) as national_carrier,
                p.user_id,
                p.tracking_internal,
                p.service_type
            FROM packages p
            LEFT JOIN packages m ON m.id = p.master_id
            WHERE ${TRACKING_MATCH_SQL}
        `, [barcode]);

        if (pkgRes.rows.length === 0) {
            // Fallback DHL: confirmar entrega de guía DHL (vive en dhl_shipments).
            const bcNorm = String(barcode).toUpperCase().trim();
            const bcCompact = bcNorm.replace(/[^A-Z0-9]/g, '');
            const dhlRes = await pool.query(
                `SELECT id, inbound_tracking, secondary_tracking, status, delivery_address_id
                   FROM dhl_shipments
                  WHERE UPPER(inbound_tracking) = $1
                     OR UPPER(COALESCE(secondary_tracking,'')) = $1
                     OR REGEXP_REPLACE(UPPER(inbound_tracking), '[^A-Z0-9]', '', 'g') = $2
                     OR REGEXP_REPLACE(UPPER(COALESCE(secondary_tracking,'')), '[^A-Z0-9]', '', 'g') = $2
                  LIMIT 1`,
                [bcNorm, bcCompact]
            );
            if (dhlRes.rows.length > 0) {
                const d = dhlRes.rows[0];
                const displayTn = d.secondary_tracking || d.inbound_tracking;
                if (d.status === 'delivered') {
                    return res.status(400).json({ error: '⚠️ Esta guía DHL ya fue entregada.', barcode });
                }
                // La guía tiene que ir SALIENDO. Sin esto, escanear el código de
                // una guía que sigue en bodega la marcaba entregada: pasó con dos
                // guías sin instrucciones, sin salida y sin pagar, escaneadas con
                // 29 segundos de diferencia. El camino de `packages` sí exige que
                // el paquete esté en ruta; este no exigía nada.
                const EN_RUTA = ['out_for_delivery', 'dispatched', 'shipped', 'in_transit'];
                if (!EN_RUTA.includes(String(d.status || ''))) {
                    return res.status(400).json({
                        error: `⚠️ Esta guía no está en ruta (estado: ${d.status}). Primero hay que darle salida.`,
                        barcode,
                    });
                }
                if (!d.delivery_address_id) {
                    return res.status(400).json({
                        error: '⚠️ Esta guía no tiene instrucciones de entrega. No se puede cerrar como entregada.',
                        barcode,
                    });
                }
                if (!recipientNameTrimmed) {
                    return res.status(400).json({ error: '❌ El nombre de quien recibe es obligatorio.' });
                }
                // Evidencia de entrega. Antes solo se marcaba el estado y la
                // firma, la foto, el receptor y las notas se descartaban: el
                // repartidor las capturaba y morían en el request (34 guías DHL
                // entregadas sin un solo rastro). Se suben a S3 —no base64— para
                // no repetir el disco muerto que dejó la migración de fotos.
                await pool.query(
                    `ALTER TABLE dhl_shipments
                       ADD COLUMN IF NOT EXISTS delivery_signature TEXT,
                       ADD COLUMN IF NOT EXISTS delivery_photo TEXT,
                       ADD COLUMN IF NOT EXISTS delivery_recipient_name TEXT,
                       ADD COLUMN IF NOT EXISTS delivery_notes TEXT,
                       ADD COLUMN IF NOT EXISTS delivered_by INTEGER`
                ).catch(() => {});
                const firmaUrl = await persistBase64ToS3(signatureBase64, `dhl/${d.id}/delivery-signature`);
                const fotoUrl = await persistBase64ToS3(photoBase64, `dhl/${d.id}/delivery-photo`);
                await pool.query(
                    `UPDATE dhl_shipments
                        SET status = 'delivered', delivered_at = NOW(), updated_at = NOW(),
                            delivery_signature = COALESCE($2, delivery_signature),
                            delivery_photo = COALESCE($3, delivery_photo),
                            delivery_recipient_name = COALESCE($4, delivery_recipient_name),
                            delivery_notes = COALESCE($5, delivery_notes),
                            delivered_by = COALESCE($6, delivered_by)
                      WHERE id = $1`,
                    [d.id, firmaUrl || null, fotoUrl || null, recipientNameTrimmed || null, notes || null, driverId]
                );
                return res.json({
                    success: true,
                    message: `✅ Guía DHL ${displayTn} entregada a ${recipientNameTrimmed}.`,
                    tracking: displayTn,
                    isDhl: true,
                });
            }
            return res.status(404).json({
                error: '❌ Código no encontrado.',
                barcode
            });
        }

        const pkg = pkgRes.rows[0];
        const nationalCarrier = String(pkg.national_carrier || '').toLowerCase();
        const isEntregaLocal = nationalCarrier.includes('entregax') || nationalCarrier.includes('local');
        const requiresCarrierGuideScan = !!pkg.national_tracking && !isEntregaLocal;

        if (!requiresCarrierGuideScan && !recipientNameTrimmed) {
            return res.status(400).json({ error: '❌ El nombre de quien recibe es obligatorio.' });
        }

        // 2. VALIDAR ASIGNACIÓN
        if (pkg.assigned_driver_id && Number(pkg.assigned_driver_id) !== driverId) {
            return res.status(403).json({ 
                error: '⛔ Este paquete no está asignado a ti.',
                barcode
            });
        }

        if (!pkg.assigned_driver_id) {
            const driverBranchId = await getDriverBranchId(driverId);
            if (!driverBranchId || Number(pkg.package_branch_id) !== driverBranchId) {
                return res.status(403).json({
                    error: '⛔ Este paquete no pertenece a tu sucursal asignada.',
                    barcode
                });
            }
        }

        // 3. VALIDAR ESTADO — idempotente: si ya está entregado, retornar 200 (sync offline)
        if (['delivered', 'sent', 'shipped'].includes(pkg.delivery_status)) {
            return res.json({
                success: true,
                message: '✅ Entrega ya registrada anteriormente (sync offline).',
                package: { id: pkg.id, trackingNumber: pkg.tracking_number, deliveredAt: new Date().toISOString() },
            });
        }
        if (pkg.delivery_status !== 'out_for_delivery') {
            return res.status(400).json({
                error: `⚠️ Este paquete no está en ruta. Estado: ${pkg.delivery_status}`,
                barcode
            });
        }

        // 4. MARCAR COMO ENTREGADO (compatible con esquema legacy)
        // Para paquetería externa usar 'sent' cuando el esquema lo soporte; en legacy usar 'delivered'.
        const finalStatus = requiresCarrierGuideScan
            ? await getSentWriteStatus()
            : 'delivered';
        const statusColumn = await getPackageStatusColumn();
        // Si ambas columnas existen (esquema actual: enum `status` + legacy `delivery_status`),
        // actualizamos las dos. El enum `status` es la fuente de verdad que lee el frontend
        // y demás módulos; `delivery_status` se conserva por compatibilidad con código legacy.
        const hasEnumStatusColumn = statusColumn !== 'status' ? await hasPackageColumn('status') : false;
        const hasDeliveredAtColumn = await hasPackageColumn('delivered_at');
        const hasDeliverySignatureColumn = await hasPackageColumn('delivery_signature');
        const hasDeliveryPhotoColumn = await hasPackageColumn('delivery_photo');
        const hasDeliveryRecipientNameColumn = await hasPackageColumn('delivery_recipient_name');
        const hasDeliveryNotesColumn = await hasPackageColumn('delivery_notes');

        const setParts: string[] = [`${statusColumn} = '${finalStatus}'`, 'updated_at = NOW()'];
        if (hasEnumStatusColumn) {
            setParts.push(`status = '${finalStatus}'`);
        }
        const values: any[] = [pkg.id];

        if (hasDeliveredAtColumn) {
            setParts.push('delivered_at = NOW()');
        }

        // Asegurar que el driver_id quede asignado al paquete entregado
        const hasAssignedDriverColumnConfirm = await hasPackageColumn('assigned_driver_id');
        if (hasAssignedDriverColumnConfirm) {
            values.push(driverId);
            setParts.push(`assigned_driver_id = COALESCE(assigned_driver_id, $${values.length})`);
        }

        if (hasDeliverySignatureColumn && signatureBase64) {
            values.push(signatureBase64);
            setParts.push(`delivery_signature = $${values.length}`);
        }

        if (hasDeliveryPhotoColumn && photoBase64) {
            // Subir la foto a S3 y guardar la URL (no el base64) para no inflar la DB.
            const storedPhoto = await persistBase64ToS3(photoBase64, `packages/${pkg.id}/delivery-photo`);
            values.push(storedPhoto);
            setParts.push(`delivery_photo = $${values.length}`);
        }

        if (hasDeliveryRecipientNameColumn && recipientNameTrimmed) {
            values.push(recipientNameTrimmed);
            setParts.push(`delivery_recipient_name = $${values.length}`);
        }

        if (hasDeliveryNotesColumn && notes) {
            values.push(notes);
            setParts.push(`delivery_notes = $${values.length}`);
        }

        await pool.query(
            `UPDATE packages SET ${setParts.join(', ')} WHERE id = $1`,
            values
        );

        // 4.a REPACK: el paquete entregado ES el master de un reempaque —UNA caja
        // fisica con N guias consolidadas dentro—. Al entregar el master, sus
        // hijas se marcan entregadas tambien, igual que al cargar van en ruta
        // juntas (tareas 1216/1271). Sin esto las guias originales quedaban en
        // ruta para siempre aunque el reempaque ya se entrego.
        if (/^US-REPACK-/i.test(String(pkg.tracking_internal || ''))) {
            try {
                const repackSet = [`${statusColumn} = '${finalStatus}'`, 'updated_at = NOW()'];
                if (hasEnumStatusColumn) repackSet.push(`status = '${finalStatus}'`);
                if (hasDeliveredAtColumn) repackSet.push('delivered_at = NOW()');
                await pool.query(
                    `UPDATE packages SET ${repackSet.join(', ')}
                      WHERE master_id = $1
                        AND COALESCE(${statusColumn}::text, '') NOT IN ('delivered', 'sent', 'shipped')`,
                    [pkg.id]
                );
            } catch (propErr) {
                console.warn('No se pudo propagar la entrega a las hijas del repack:', propErr);
            }
        }

        // 4.b PROPAGAR AL MASTER: si todas las hijas están entregadas, marcar el master también.
        try {
            const masterRes = await pool.query(
                `SELECT p.master_id as master_id FROM packages p WHERE p.id = $1`,
                [pkg.id]
            );
            const masterId = masterRes.rows[0]?.master_id;
            if (masterId) {
                const childRes = await pool.query(
                    `SELECT 
                        COUNT(*) as total,
                        SUM(CASE WHEN COALESCE(${statusColumn}::text, '') IN ('delivered', 'sent') THEN 1 ELSE 0 END) as done
                     FROM packages p 
                     WHERE p.master_id = $1`,
                    [masterId]
                );
                const total = Number(childRes.rows[0]?.total || 0);
                const done = Number(childRes.rows[0]?.done || 0);
                // Regla: master se marca entregado en cuanto AL MENOS 1 hija esté entregada.
                // Los detalles individuales conservan su propio status.
                if (total > 0 && done >= 1) {
                    const masterSet = hasEnumStatusColumn
                        ? `${statusColumn} = '${finalStatus}', status = '${finalStatus}'`
                        : `${statusColumn} = '${finalStatus}'`;
                    await pool.query(
                        `UPDATE packages SET ${masterSet}, updated_at = NOW() WHERE id = $1`,
                        [masterId]
                    );
                }
            }
        } catch (propErr) {
            console.warn('No se pudo propagar entrega al master:', propErr);
        }

        // 5. REGISTRAR EN HISTORIAL
        try {
            const historyNote = requiresCarrierGuideScan
                ? `Entrega validada con guía de paquetería: ${pkg.national_tracking}. ${notes || ''}`
                : `Entregado a: ${recipientNameTrimmed}. ${notes || ''}`;

            await pool.query(`
                INSERT INTO package_history (package_id, status, notes, created_by, created_at)
                VALUES ($1, $2, $3, $4, NOW())
            `, [pkg.id, finalStatus, historyNote, driverId]);
        } catch (historyError) {
            console.warn('No se pudo registrar package_history en confirmDelivery:', historyError);
        }

        // Notificar al cliente (fire-and-forget, no bloquea la respuesta)
        if (finalStatus === 'delivered' && pkg.user_id) {
            const svcLabels: Record<string, string> = { POBOX_USA: 'PO Box USA', AIR_CHN_MX: 'Aéreo China', SEA_CHN_MX: 'Marítimo China', AA_DHL: 'DHL' };
            const svcLabel = svcLabels[pkg.service_type] || pkg.service_type || 'EntregaX';
            const svcKey = pkg.service_type === 'POBOX_USA' ? 'notif_pobox'
                : pkg.service_type === 'AIR_CHN_MX' ? 'notif_air'
                : pkg.service_type === 'SEA_CHN_MX' ? 'notif_maritime'
                : pkg.service_type === 'AA_DHL' ? 'notif_dhl'
                : 'notif_push';
            pool.query(
                `SELECT u.notif_push, u.notif_whatsapp, u.${svcKey} AS notif_service,
                        u.phone, u.phone_verified, u.whatsapp_verified, u.full_name
                 FROM users u WHERE u.id = $1`,
                [pkg.user_id]
            ).then(async (prefRow: any) => {
                const prefs = prefRow.rows[0] || {};
                const notifTitle = `🎉 ¡Paquete entregado! · ${svcLabel}`;
                const notifBody = `Tu paquete ${pkg.tracking_internal} ha sido entregado exitosamente.`;
                const notifData = { screen: 'Home', tracking: pkg.tracking_internal };
                const { createCustomNotification } = await import('./notificationController');
                await createCustomNotification(pkg.user_id, notifTitle, notifBody, 'success', 'package', notifData);
                if (prefs.notif_push !== false && prefs.notif_service !== false) {
                    const { sendPushToUsers } = await import('./pushService');
                    await sendPushToUsers([pkg.user_id], { title: notifTitle, body: notifBody, data: notifData, notificationType: 'package_delivered' });
                }
                if (prefs.notif_whatsapp !== false && (prefs.phone_verified === true || prefs.whatsapp_verified === true) && prefs.notif_service !== false && prefs.phone) {
                    const { sendTemplate } = await import('./whatsappService').catch(() => ({ sendTemplate: undefined })) as any;
                    if (typeof sendTemplate === 'function') {
                        const firstName = (prefs.full_name || '').split(' ')[0] || 'Cliente';
                        await sendTemplate({
                            to: prefs.phone,
                            template: process.env.WHATSAPP_PACKAGE_DELIVERED_TEMPLATE || 'paquete_entregado',
                            languageCode: 'es_MX',
                            parameters: [firstName, pkg.tracking_internal],
                        }).catch(() => {});
                    }
                }
            }).catch((e: any) => console.warn('[notif] delivered notify failed:', e?.message));
        }

        invalidateRouteCache(driverId);
        return res.json({
            success: true,
            message: '✅ Entrega confirmada exitosamente.',
            package: {
                id: pkg.id,
                trackingNumber: pkg.tracking_number,
                deliveredAt: new Date().toISOString()
            }
        });

    } catch (error) {
        console.error('Error en confirmDelivery:', error);
        res.status(500).json({ error: 'Error al confirmar entrega.' });
    }
};

/**
 * Confirmar entrega múltiple (multi-piece o Paquete Express)
 * Recibe array de {internalGuide, carrierGuide} y actualiza packages.
 * Para entrega local marca como 'delivered'; para carrier externo como 'sent'.
 */
export const confirmDeliveryBulk = async (req: Request, res: Response): Promise<any> => {
    const { packages, photoBase64, signatureBase64, recipientName, notes } = req.body;
    const driverId = getAuthUserId(req);
    const recipientNameTrimmed = String(recipientName || '').trim();

    if (!packages || !Array.isArray(packages) || packages.length === 0) {
        return res.status(400).json({ error: '❌ Se requiere al menos un paquete.' });
    }

    if (!driverId) {
        return res.status(401).json({ error: '❌ Sesión no válida.' });
    }

    try {
        const confirmed = [];
        const errors = [];
        const statusColumn = await getPackageStatusColumn();
        const sentStatus = await getSentWriteStatus();
        // Si ambas columnas existen (esquema actual: enum `status` + legacy `delivery_status`),
        // actualizamos las dos. El enum `status` es la fuente de verdad que lee el frontend.
        const hasEnumStatusColumnBulk = statusColumn !== 'status' ? await hasPackageColumn('status') : false;
        const hasDeliveredAtColumn = await hasPackageColumn('delivered_at');
        const hasDeliveryPhotoColumn = await hasPackageColumn('delivery_photo');
        const hasDeliverySignatureColumn = await hasPackageColumn('delivery_signature');
        const hasDeliveryRecipientNameColumn = await hasPackageColumn('delivery_recipient_name');
        const hasDeliveryNotesColumn = await hasPackageColumn('delivery_notes');
        const hasNationalTrackingColumn = await hasPackageColumn('national_tracking');
        const hasAssignedDriverColumnBulk = await hasPackageColumn('assigned_driver_id');

        // La foto/firma es LA MISMA para todo el lote: se sube a S3 UNA sola vez y
        // se reusa su URL en cada caja. Antes se subía dentro del loop (una vez por
        // caja): con 47 guías eran 47 subidas a S3 y la pantalla del repartidor se
        // quedaba "Registrando..." minutos hasta colgarse (reporte de Roman).
        let sharedPhotoUrl: string | null = null;
        if (hasDeliveryPhotoColumn && photoBase64) {
            try {
                sharedPhotoUrl = (await persistBase64ToS3(photoBase64, `deliveries/bulk/${driverId}-${Date.now()}`)) || null;
            } catch (e: any) {
                console.warn('[BULK] no se pudo subir la foto una sola vez, se omite:', e?.message);
            }
        }

        for (const pkg of packages) {
            const { internalGuide, carrierGuide, selectedCarrierName } = pkg;

            if (!internalGuide) {
                errors.push('Guía interna requerida');
                continue;
            }

            try {
                console.log(`📦 [BULK] Procesando: internal="${internalGuide}" carrier="${carrierGuide || 'N/A'}"`);
                // Buscar paquete por guía interna (incluyendo carrier para decidir status)
                const pkgRes = await pool.query(`
                    SELECT
                        p.id,
                        p.${statusColumn} as status,
                        p.user_id,
                        p.tracking_internal,
                        p.service_type,
                        COALESCE(
                            to_jsonb(p)->>'national_carrier',
                            to_jsonb(p)->>'carrier',
                            to_jsonb(m)->>'national_carrier',
                            to_jsonb(m)->>'carrier'
                        ) as national_carrier,
                        COALESCE(
                            to_jsonb(p)->>'national_tracking',
                            to_jsonb(m)->>'national_tracking'
                        ) as national_tracking
                    FROM packages p
                    LEFT JOIN packages m ON m.id = p.master_id
                    WHERE ${TRACKING_MATCH_SQL}
                    LIMIT 1
                `, [internalGuide]);

                if (pkgRes.rows.length === 0) {
                    console.warn(`⚠️ [BULK] Paquete NO encontrado: "${internalGuide}"`);
                    errors.push(`Paquete ${internalGuide} no encontrado`);
                    continue;
                }

                const row = pkgRes.rows[0];
                const packageId = row.id;
                const carrierLower = String(row.national_carrier || '').toLowerCase();
                const isLocalDelivery = carrierLower.includes('entregax') || carrierLower.includes('local') || carrierLower.includes('pick up') || carrierLower.includes('pickup');
                // selectedCarrierName = paquetería elegida por el repartidor en el selector
                const hasExternalDelivery = !!carrierGuide || !!selectedCarrierName || !!row.national_tracking;
                const finalStatus = (!isLocalDelivery && hasExternalDelivery) ? sentStatus : 'delivered';

                console.log(`✅ [BULK] Paquete ID=${packageId} carrier="${row.national_carrier || selectedCarrierName || 'local'}" status=${row.status} → '${finalStatus}'`);

                // Construir UPDATE dinámicamente
                const setParts: string[] = [`${statusColumn} = '${finalStatus}'`, 'updated_at = NOW()'];
                if (hasEnumStatusColumnBulk) {
                    setParts.push(`status = '${finalStatus}'`);
                }
                const values: any[] = [packageId];

                // Si el repartidor seleccionó una paquetería y el paquete no tenía una asignada, guardarla
                const hasNationalCarrierColumn = await hasPackageColumn('national_carrier');
                if (selectedCarrierName && hasNationalCarrierColumn && !row.national_carrier) {
                    values.push(selectedCarrierName);
                    setParts.push(`national_carrier = $${values.length}`);
                }

                // Actualizar con guía del carrier si está presente
                if (carrierGuide && hasNationalTrackingColumn) {
                    values.push(carrierGuide);
                    setParts.push(`national_tracking = $${values.length}`);
                }

                if (hasDeliveredAtColumn) {
                    setParts.push('delivered_at = NOW()');
                }

                // Asegurar que el driver_id quede asignado al paquete entregado
                if (hasAssignedDriverColumnBulk) {
                    values.push(driverId);
                    setParts.push(`assigned_driver_id = COALESCE(assigned_driver_id, $${values.length})`);
                }

                if (hasDeliveryPhotoColumn && sharedPhotoUrl) {
                    // URL de la foto ya subida una sola vez para todo el lote.
                    values.push(sharedPhotoUrl);
                    setParts.push(`delivery_photo = $${values.length}`);
                }

                if (hasDeliverySignatureColumn && signatureBase64) {
                    values.push(signatureBase64);
                    setParts.push(`delivery_signature = $${values.length}`);
                }

                if (hasDeliveryRecipientNameColumn && recipientNameTrimmed) {
                    values.push(recipientNameTrimmed);
                    setParts.push(`delivery_recipient_name = $${values.length}`);
                }

                if (hasDeliveryNotesColumn && notes) {
                    values.push(notes);
                    setParts.push(`delivery_notes = $${values.length}`);
                }

                // Ejecutar UPDATE
                await pool.query(
                    `UPDATE packages SET ${setParts.join(', ')} WHERE id = $1`,
                    values
                );

                // Propagar al MASTER si todas las hijas ya están entregadas
                try {
                    const mres = await pool.query(
                        `SELECT p.master_id as master_id FROM packages p WHERE p.id = $1`,
                        [packageId]
                    );
                    const masterId = mres.rows[0]?.master_id;
                    if (masterId) {
                        const cres = await pool.query(
                            `SELECT 
                                COUNT(*) as total,
                                SUM(CASE WHEN COALESCE(${statusColumn}::text, '') IN ('delivered', 'sent') THEN 1 ELSE 0 END) as done
                             FROM packages p WHERE p.master_id = $1`,
                            [masterId]
                        );
                        const total = Number(cres.rows[0]?.total || 0);
                        const done = Number(cres.rows[0]?.done || 0);
                        // Regla: master entregado en cuanto AL MENOS 1 hija esté entregada.
                        if (total > 0 && done >= 1) {
                            await pool.query(
                                `UPDATE packages SET ${statusColumn} = '${finalStatus}', updated_at = NOW() WHERE id = $1`,
                                [masterId]
                            );
                        }
                    }
                } catch (propErr) {
                    console.warn('[BULK] No se pudo propagar al master:', propErr);
                }

                // Registrar en historial
                try {
                    const histNote = finalStatus === 'delivered'
                        ? `Entregado a: ${recipientNameTrimmed || 'sin nombre'}. ${notes || ''}`
                        : `Enviado con guía ${carrierGuide || row.national_tracking || 'desconocida'}. ${notes || ''}`;
                    await pool.query(`
                        INSERT INTO package_history (package_id, status, notes, created_by, created_at)
                        VALUES ($1, $2, $3, $4, NOW())
                    `, [packageId, finalStatus, histNote, driverId]);
                } catch (historyError) {
                    console.warn('No se pudo registrar package_history:', historyError);
                }

                confirmed.push(internalGuide);

                // Notificar al cliente (fire-and-forget)
                if (finalStatus === 'delivered' && row.user_id) {
                    const svcLabels: Record<string, string> = { POBOX_USA: 'PO Box USA', AIR_CHN_MX: 'Aéreo China', SEA_CHN_MX: 'Marítimo China', AA_DHL: 'DHL' };
                    const svcLabel = svcLabels[row.service_type] || row.service_type || 'EntregaX';
                    const svcKey = row.service_type === 'POBOX_USA' ? 'notif_pobox'
                        : row.service_type === 'AIR_CHN_MX' ? 'notif_air'
                        : row.service_type === 'SEA_CHN_MX' ? 'notif_maritime'
                        : row.service_type === 'AA_DHL' ? 'notif_dhl'
                        : 'notif_push';
                    pool.query(
                        `SELECT u.notif_push, u.notif_whatsapp, u.${svcKey} AS notif_service,
                                u.phone, u.phone_verified, u.whatsapp_verified, u.full_name
                         FROM users u WHERE u.id = $1`,
                        [row.user_id]
                    ).then(async (prefRow: any) => {
                        const prefs = prefRow.rows[0] || {};
                        const notifTitle = `🎉 ¡Paquete entregado! · ${svcLabel}`;
                        const notifBody = `Tu paquete ${row.tracking_internal} ha sido entregado exitosamente.`;
                        const notifData = { screen: 'Home', tracking: row.tracking_internal };
                        const { createCustomNotification } = await import('./notificationController');
                        await createCustomNotification(row.user_id, notifTitle, notifBody, 'success', 'package', notifData);
                        if (prefs.notif_push !== false && prefs.notif_service !== false) {
                            const { sendPushToUsers } = await import('./pushService');
                            await sendPushToUsers([row.user_id], { title: notifTitle, body: notifBody, data: notifData, notificationType: 'package_delivered' });
                        }
                        if (prefs.notif_whatsapp !== false && (prefs.phone_verified === true || prefs.whatsapp_verified === true) && prefs.notif_service !== false && prefs.phone) {
                            const { sendTemplate } = await import('./whatsappService').catch(() => ({ sendTemplate: undefined })) as any;
                            if (typeof sendTemplate === 'function') {
                                const firstName = (prefs.full_name || '').split(' ')[0] || 'Cliente';
                                await sendTemplate({
                                    to: prefs.phone,
                                    template: process.env.WHATSAPP_PACKAGE_DELIVERED_TEMPLATE || 'paquete_entregado',
                                    languageCode: 'es_MX',
                                    parameters: [firstName, row.tracking_internal],
                                }).catch(() => {});
                            }
                        }
                    }).catch((e: any) => console.warn('[notif] bulk delivered notify failed:', e?.message));
                }
            } catch (pkgError) {
                console.error(`Error procesando ${internalGuide}:`, pkgError);
                errors.push(`Error en ${internalGuide}: ${(pkgError as Error).message}`);
            }
        }

        if (confirmed.length === 0) {
            return res.status(400).json({ 
                error: `❌ No se pudieron procesar los paquetes: ${errors.join(', ')}`,
                details: errors
            });
        }

        res.json({
            success: true,
            message: `✅ ${confirmed.length} paquete(s) procesado(s)`,
            confirmed,
            errors: errors.length > 0 ? errors : undefined
        });

    } catch (error) {
        console.error('Error en confirmDeliveryBulk:', error);
        res.status(500).json({ error: 'Error al confirmar entregas múltiples.' });
    }
};

/**
 * Obtener historial de entregas del día
 */
export const getDeliveriesToday = async (req: Request, res: Response): Promise<any> => {
    const driverId = getAuthUserId(req);

    if (!driverId) {
        return res.status(401).json({ error: '❌ Sesión no válida.' });
    }

    try {
        const deliveriesRes = await pool.query(`
            SELECT 
                                p.id,
                                ${TRACKING_PUBLIC_SQL} as tracking_number,
                                p.delivery_address,
                                p.delivery_city,
                                p.recipient_name,
                                p.delivery_recipient_name,
                                p.delivered_at
                        FROM packages p
                        WHERE p.assigned_driver_id = $1 
                            AND ${DS_EQ('delivered')}
                            AND DATE(p.delivered_at) = CURRENT_DATE
                        ORDER BY p.delivered_at DESC
        `, [driverId]);

        return res.json({
            success: true,
            totalDelivered: deliveriesRes.rows.length,
            deliveries: deliveriesRes.rows
        });

    } catch (error) {
        console.error('Error en getDeliveriesToday:', error);
        res.status(500).json({ error: 'Error al obtener entregas.' });
    }
};

// ============================================================================
// VERIFY PACKAGE - Verificar paquete para entrega
// ============================================================================

/**
 * Verificar que un paquete existe y está asignado al repartidor
 * Se usa antes de iniciar el proceso de confirmación de entrega
 */
export const verifyPackageForDelivery = async (req: Request, res: Response): Promise<any> => {
    const { barcode } = req.params;
    const driverId = getAuthUserId(req);

    if (!barcode) return res.status(400).json({ error: '❌ Código de barras requerido.' });
    if (!driverId) return res.status(401).json({ error: '❌ Sesión no válida.' });

    try {
        // Preparar variantes del código — normalizadas en JS (rápido) antes de ir a la DB
        const barcodeUpper = String(barcode).toUpperCase().trim();
        const barcodeNoHyphens = barcodeUpper.replace(/-/g, '');
        const barcodeNormalized = barcodeUpper.replace(/(-)(0*\d{1,3})$/, (_m, d, n) => d + n.padStart(4, '0'));
        const barcodeCompact = /^US\d{11,14}$/.test(barcodeUpper)
            ? `US-${barcodeUpper.slice(2, 12)}-${barcodeUpper.slice(12).padStart(4, '0')}`
            : barcodeNormalized;

        // ── UNA SOLA QUERY: buscar + todos los campos + hijos + driver name ──────────
        // Prioridad: exact match en tracking_internal/tracking_provider (usa índices).
        // Fallback REPLACE solo si no hay match exacto — PostgreSQL evalúa con LIMIT 1
        // y puede short-circuit en cuanto encuentra el primer match.
        const [packageBranchSql] = await Promise.all([getPackageBranchSql('p')]);

        const result = await pool.query(`
            SELECT
                p.id,
                ${TRACKING_PUBLIC_SQL}                                        AS tracking_number,
                ${ASSIGNED_DRIVER_SQL}                                        AS assigned_driver_id,
                ${DELIVERY_STATUS_SQL}                                        AS delivery_status,
                ${packageBranchSql}                                           AS package_branch_id,
                ${DELIVERY_ADDRESS_SQL}                                       AS delivery_address,
                ${DELIVERY_CITY_SQL}                                          AS delivery_city,
                ${DELIVERY_ZIP_SQL}                                           AS delivery_zip,
                ${RECIPIENT_NAME_SQL}                                         AS recipient_name,
                ${RECIPIENT_PHONE_SQL}                                        AS recipient_phone,
                ${NATIONAL_TRACKING_SQL}                                      AS national_tracking,
                ${NATIONAL_CARRIER_SQL}                                       AS national_carrier,
                u.full_name                                                   AS assigned_driver_name,
                (SELECT COUNT(*)::int FROM packages c WHERE c.master_id = p.id) AS children_count,
                (UPPER(COALESCE(p.tracking_internal, '')) LIKE 'US-REPACK-%')  AS is_repack,
                COALESCE(
                    (SELECT ARRAY_AGG(
                        COALESCE(to_jsonb(c)->>'tracking_internal', to_jsonb(c)->>'tracking_provider')
                        ORDER BY c.created_at
                    ) FROM packages c WHERE c.master_id = p.id),
                    '{}'::text[]
                )                                                             AS child_guides
            FROM packages p
            LEFT JOIN users u ON u.id = (${ASSIGNED_DRIVER_SQL})::int AND (${ASSIGNED_DRIVER_SQL})::int != $5
            WHERE
                tracking_internal  = $1 OR tracking_provider  = $1 OR
                tracking_internal  = $2 OR tracking_provider  = $2 OR
                tracking_internal  = $3 OR tracking_provider  = $3 OR
                tracking_internal  = $4 OR tracking_provider  = $4 OR
                REPLACE(UPPER(tracking_internal),  '-', '') = $4 OR
                REPLACE(UPPER(tracking_provider),  '-', '') = $4
                -- La MISMA forma de reconocer la caja que usa la pantalla de
                -- cargar.
                --
                -- Eran dos: cargar acepta tambien el child_no, la guia del
                -- proveedor y el sufijo sin importar cuantos ceros traiga
                -- (-1 = -001 = -0001); entregar solo probaba cuatro variantes
                -- propias, y una de ellas rellena el sufijo a CUATRO digitos.
                -- Una multipieza numerada con tres —TDX-...-001— se carga bien
                -- y al entregarla contesta "paquete no encontrado o no esta
                -- asignado a ti", con la caja ya en el domicilio (tarea 1028).
                -- La caja es la misma; reconocerla tiene que ser lo mismo.
                OR ${TRACKING_MATCH_SQL}
            ORDER BY
                CASE
                    WHEN tracking_internal = $1 OR tracking_provider = $1 THEN 1
                    WHEN tracking_internal = $2 OR tracking_provider = $2 THEN 2
                    WHEN tracking_internal = $3 OR tracking_provider = $3 THEN 3
                    ELSE 4
                END,
                -- Las 5 piezas de una multipieza comparten la guia del
                -- proveedor, asi que ese codigo empata entre todas: que no
                -- gane una ya entregada ni la de otro chofer.
                CASE WHEN ${DELIVERY_STATUS_SQL} = 'delivered' THEN 1 ELSE 0 END,
                CASE WHEN (${ASSIGNED_DRIVER_SQL})::int = $5 THEN 0 ELSE 1 END,
                p.id
            LIMIT 1
        `, [barcodeUpper, barcodeNormalized, barcodeCompact, barcodeNoHyphens, driverId]);

        if (result.rows.length === 0) {
            // Fallback DHL: verificar guía DHL para entrega (vive en dhl_shipments).
            const bcNorm = barcodeUpper;
            const bcCompact = barcodeUpper.replace(/[^A-Z0-9]/g, '');
            const dhlRes = await pool.query(
                `SELECT ds.id, ds.inbound_tracking, ds.secondary_tracking, ds.status,
                        COALESCE(NULLIF(ds.national_carrier,''),'DHL') AS national_carrier,
                        COALESCE(a.street || ' ' || a.exterior_number, 'Pendiente de asignar') AS delivery_address,
                        COALESCE(a.city,'MTY') AS delivery_city, a.zip_code AS delivery_zip,
                        u.full_name AS recipient_name, u.phone AS recipient_phone
                   FROM dhl_shipments ds
                   LEFT JOIN users u ON u.id = ds.user_id
                   LEFT JOIN addresses a ON a.id = ds.delivery_address_id
                  WHERE UPPER(ds.inbound_tracking) = $1
                     OR UPPER(COALESCE(ds.secondary_tracking,'')) = $1
                     OR REGEXP_REPLACE(UPPER(ds.inbound_tracking), '[^A-Z0-9]', '', 'g') = $2
                     OR REGEXP_REPLACE(UPPER(COALESCE(ds.secondary_tracking,'')), '[^A-Z0-9]', '', 'g') = $2
                  LIMIT 1`,
                [bcNorm, bcCompact]
            );
            if (dhlRes.rows.length > 0) {
                const d = dhlRes.rows[0];
                const displayTn = d.secondary_tracking || d.inbound_tracking;
                if (d.status === 'delivered') {
                    return res.status(400).json({ error: '⚠️ Esta guía DHL ya fue entregada.', currentStatus: 'delivered', barcode });
                }
                if (!['out_for_delivery', 'received_mty'].includes(d.status)) {
                    return res.status(400).json({ error: `⚠️ Guía DHL en estado "${d.status}" — no está lista para entregar.`, currentStatus: d.status, barcode });
                }
                return res.json({
                    success: true,
                    package: {
                        id: d.id,
                        tracking_number: displayTn,
                        recipient_name: d.recipient_name,
                        recipient_phone: d.recipient_phone,
                        delivery_address: d.delivery_address,
                        delivery_city: d.delivery_city,
                        delivery_zip: d.delivery_zip,
                        delivery_status: d.status,
                        national_tracking: d.inbound_tracking,
                        national_carrier: d.national_carrier,
                        carrier_service_request_code: null,
                        requires_carrier_scan: false,
                        has_children: false,
                        child_guides: [],
                        is_dhl: true,
                    }
                });
            }
            console.warn(`⚠️ Paquete NO encontrado: "${barcode}"`);
            return res.status(404).json({ error: '❌ Paquete no encontrado o no está asignado a ti.', barcode });
        }

        const pkg = result.rows[0];

        // Verificar asignación
        if (pkg.assigned_driver_id && Number(pkg.assigned_driver_id) !== driverId) {
            const assignedName = pkg.assigned_driver_name || `Chofer #${pkg.assigned_driver_id}`;
            return res.status(403).json({
                error: `⛔ Este paquete está asignado a ${assignedName}. Devuélvelo a bodega.`,
                assignedTo: assignedName, barcode,
            });
        }

        if (!pkg.assigned_driver_id) {
            const driverBranchId = await getDriverBranchId(driverId);
            if (!driverBranchId || Number(pkg.package_branch_id) !== driverBranchId) {
                return res.status(403).json({ error: '⛔ Este paquete no pertenece a tu sucursal asignada.', barcode });
            }
        }

        const deliverableStates = ['out_for_delivery', 'received_mty', 'received_usa', 'received_china', 'ready_for_delivery', 'awaiting_delivery'];
        if (!deliverableStates.includes(pkg.delivery_status)) {
            return res.status(400).json({
                error: `⚠️ Este paquete no está listo para entregar. Estado: ${pkg.delivery_status}`,
                currentStatus: pkg.delivery_status, barcode,
            });
        }

        // Bloquear masters con hijos — SALVO reempaques (US-REPACK-*).
        //
        // Un reempaque es UNA sola caja fisica: sus "hijas" son las guias
        // originales que quedaron consolidadas DENTRO, no cajas que viajen por
        // separado. El chofer entrega el reempaque escaneando el master, igual
        // que la pantalla de cargar ya lo acepta tal cual. Antes esto le exigia
        // escanear 11-12 guias inexistentes y no podia dar salida/entrega
        // (tarea 1271).
        if (pkg.children_count > 0 && !pkg.is_repack) {
            const childGuides: string[] = pkg.child_guides || [];
            return res.status(400).json({
                error: `⚠️ ${pkg.tracking_number} tiene ${pkg.children_count} cajas. Escanea cada caja: ${childGuides.slice(0, 3).join(', ')}${childGuides.length > 3 ? '…' : ''}`,
                has_children: true,
                child_guides: childGuides,
            });
        }

        const nationalCarrier = String(pkg.national_carrier || '').toLowerCase();
        const isEntregaLocal = nationalCarrier.includes('entregax') || nationalCarrier.includes('local');
        const requiresCarrierGuideScan = !!pkg.national_tracking && !isEntregaLocal;
        const isPaqueteExpress = nationalCarrier.includes('paquete express') || nationalCarrier.includes('paquetexpress');
        const carrierServiceRequestCode = isPaqueteExpress
            ? await getPaqueteExpressServiceRequestCode(pkg.national_tracking)
            : null;

        return res.json({
            success: true,
            package: {
                id: pkg.id,
                tracking_number: pkg.tracking_number,
                recipient_name: pkg.recipient_name,
                recipient_phone: pkg.recipient_phone,
                delivery_address: pkg.delivery_address,
                delivery_city: pkg.delivery_city,
                delivery_zip: pkg.delivery_zip,
                delivery_status: pkg.delivery_status,
                national_tracking: pkg.national_tracking,
                national_carrier: pkg.national_carrier,
                carrier_service_request_code: carrierServiceRequestCode,
                requires_carrier_scan: requiresCarrierGuideScan,
                has_children: false,
                child_guides: [],
            }
        });

    } catch (error: any) {
        console.error('Error en verifyPackageForDelivery:', error?.message || error);
        res.status(500).json({ error: `Error al verificar paquete: ${error?.message || 'error interno'}` });
    }
};

/**
 * Verifica si una guía de carrier (national_tracking) ya está asignada a OTRO paquete.
 * GET /api/driver/check-carrier-guide/:guide?excludeInternal=US-...
 * Devuelve { available: boolean, usedBy?: { tracking, status } }
 */
export const checkCarrierGuideAvailable = async (req: Request, res: Response): Promise<any> => {
    const { guide } = req.params;
    const excludeInternal = String(req.query.excludeInternal || '').trim();
    if (!guide) return res.status(400).json({ error: 'guide requerida' });

    try {
        const hasNT = await hasPackageColumn('national_tracking');
        if (!hasNT) return res.json({ available: true });

        // Comparación tolerante (sin guiones, mayúsculas)
        const normGuide = String(guide).toUpperCase().replace(/[^A-Z0-9]/g, '');
        const r = await pool.query(`
            SELECT p.id, ${TRACKING_PUBLIC_SQL} as tracking_number, ${DELIVERY_STATUS_SQL} as status,
                   to_jsonb(p)->>'national_tracking' as national_tracking
            FROM packages p
            WHERE REPLACE(UPPER(COALESCE(to_jsonb(p)->>'national_tracking','')), '-', '') = $1
            LIMIT 5
        `, [normGuide]);

        // Las cajas del MISMO embarque no cuentan: una guía multipieza está en
        // el master y en todas sus cajas a propósito.
        const delMismoEmbarque = (t: string): boolean => {
            if (!excludeInternal) return false;
            const raiz = (x: string) => x.toUpperCase().replace(/-\d{1,4}$/, '');
            return raiz(t) === raiz(excludeInternal);
        };
        const others = r.rows.filter((row: any) => {
            if (!excludeInternal) return true;
            const t = String(row.tracking_number || '').toUpperCase();
            const e = excludeInternal.toUpperCase();
            return t !== e && t.replace(/-/g, '') !== e.replace(/-/g, '') && !delMismoEmbarque(t);
        });

        if (others.length > 0) {
            return res.json({
                available: false,
                usedBy: {
                    tracking: others[0].tracking_number,
                    status: others[0].status,
                    national_tracking: others[0].national_tracking,
                }
            });
        }
        return res.json({ available: true });
    } catch (err) {
        console.error('Error checkCarrierGuideAvailable:', err);
        return res.status(500).json({ error: 'Error al validar guía' });
    }
};
/**
 * Entrega Paquetería — Escaneo en dos fases (internal + carrier) o una (cargar_unidad)
 * POST /api/driver/paqueteria-handoff/scan
 * mode: 'mostrador' | 'recoleccion' | 'cargar_unidad'
 * phase: 'internal' | 'external'
 */
/**
 * Guías genéricas que comparten muchos envíos a propósito y NO son un número de
 * rastreo: Evisa sale con el mismo QR "08 ENTREGA NACIONAL" en todas sus cajas,
 * y hay marcadores viejos como "09SALIDALOCAL" o "10PAQUETERIAEXTERNA". El
 * candado de "esta guía ya está en otro envío" no aplica a ellas; si aplica,
 * bloquea todas las salidas de Evisa (pasó el 14-sep, envío 1093639234).
 */
const esGuiaGenerica = (codigo: string): boolean =>
    codigo.length < 8 || /(SALIDA|ENTREGA|PAQUETERIA|EVISA)/.test(codigo.toUpperCase());

/** Nombre de paquetería como lo lee el operador en la etiqueta ("ptx" → "Paquetexpress"). */
const nombrePaqueteria = (c: any): string => {
    const k = String(c || '').toLowerCase().replace(/[\s_-]+/g, '');
    if (!k) return 'la paquetería';
    if (k === 'ptx' || k.includes('paqueteexpress') || k.includes('paquetexpress')) return 'Paquetexpress';
    if (k.includes('estafeta')) return 'Estafeta';
    if (k.includes('fedex')) return 'FedEx';
    if (k.includes('dhl')) return 'DHL';
    return String(c);
};

/**
 * ¿Salió por una paquetería PREPAGADA una guía marcada como POR COBRAR?
 *
 * Si el cliente eligió "por cobrar", su flete nacional se guarda en $0 porque lo
 * paga él al recibir. Cuando la caja termina saliendo por una paquetería que sí
 * nos cuesta (Evisa Prepagado, Estafeta…), ese costo se queda sin cobrar y nadie
 * se entera: US-0004828505 salió por EVISA PREPAGADO y los $6,000 se detectaron
 * a mano, días después (TKT-2026-2709).
 *
 * No cobra solo —un cargo sobre una guía pagada va como CEX y eso lo autoriza
 * una persona—: avisa a Servicio a Cliente y a Contabilidad con el monto ya
 * calculado, y se lo devuelve a quien está despachando.
 */
const avisarSalidaPrepagadaEnPorCobrar = async (
    packageId: number, carrierUsado: string, quienDespacha: number | null
): Promise<{ aviso: string; monto: number } | null> => {
    try {
        const p = (await pool.query(
            `SELECT p.id, p.tracking_internal, p.is_collect, p.collect_carrier, p.national_carrier,
                    COALESCE(p.national_shipping_cost, 0) AS flete, COALESCE(p.total_boxes, 1) AS cajas,
                    p.user_id, u.full_name AS cliente, u.box_id
               FROM packages p LEFT JOIN users u ON u.id = p.user_id
              WHERE p.id = $1`, [packageId])).rows[0];
        if (!p) return null;
        // Solo interesa cuando la guía se pactó por cobrar y no se le cobró flete.
        if (p.is_collect !== true || Number(p.flete) > 0.01) return null;

        const clave = String(carrierUsado || '').toLowerCase().replace(/[\s_-]+/g, '');
        const opciones = await pool.query(
            `SELECT carrier_key, name, price_label, COALESCE(allows_collect, false) AS collect
               FROM carrier_service_options WHERE is_active = TRUE`);
        const usada = opciones.rows.find((o: any) =>
            String(o.carrier_key || '').toLowerCase().replace(/[\s_-]+/g, '') === clave
            || String(o.name || '').toLowerCase().replace(/[\s_-]+/g, '') === clave);
        // Si salió por una "por cobrar", todo en orden: no hay nada que cobrar.
        if (!usada || usada.collect === true) return null;
        const precio = parseFloat(String(usada.price_label || '').replace(/[^0-9.]/g, '')) || 0;
        if (precio <= 0) return null;

        const esRepack = String(p.tracking_internal || '').toUpperCase().startsWith('US-REPACK-');
        const cajas = esRepack ? 1 : (Number(p.cajas) || 1);
        const monto = Math.round(precio * cajas * 100) / 100;
        const texto = `${p.tracking_internal} salió por ${usada.name} (prepagada) pero está marcada como POR COBRAR, `
            + `así que su flete nacional quedó en $0. Cargo extra sugerido: $${monto.toLocaleString('es-MX', { minimumFractionDigits: 2 })} `
            + `(${cajas} caja(s) × $${precio}). Cliente ${p.box_id || ''} ${p.cliente || ''}.`;

        const destinos = await pool.query(
            `SELECT id FROM users WHERE role IN ('customer_service', 'accountant')
               AND COALESCE(is_active, TRUE) AND deleted_at IS NULL`);
        const { createCustomNotification } = await import('./notificationController');
        for (const d of destinos.rows) {
            await createCustomNotification(Number(d.id), '💸 Salió prepagada una guía por cobrar', texto, 'warning', 'cash',
                { screen: 'MyPackages', tracking: p.tracking_internal }, '/cobranza').catch(() => {});
        }
        console.warn(`[paqHandoff] ${texto} (despachó user #${quienDespacha ?? '—'})`);
        return { aviso: texto, monto };
    } catch (e: any) {
        console.warn('[paqHandoff] aviso de prepagada en por cobrar:', e?.message);
        return null;
    }
};

export const paqueteriaHandoffScan = async (req: Request, res: Response): Promise<any> => {
    const { barcode, carrier, mode, phase, packageId: confirmedId, externalTracking } = req.body;
    const driverId = getAuthUserId(req);
    if (!barcode && !confirmedId) return res.status(400).json({ error: 'barcode o packageId requerido' });
    if (!driverId) return res.status(401).json({ error: 'Sesión no válida' });

    try {
        // Normalizar código — layout teclado ES: ' → -, Ñ → :, y extraer tracking de URL
        const normalizeCode = (raw: string): string => {
            // Sin espacios ni saltos de línea en NINGÚN lugar: la etiqueta de
            // Paquetexpress llega partida ("P2609B⏎41E2F") y así se guardaba.
            // La misma guía quedó en dos cajas de S20 porque, con el salto en
            // otra posición, para el sistema eran textos distintos.
            let v = String(raw || '').replace(/\s+/g, '')
                .replace(/Ñ/gi, ':')
                .replace(/['’ʼ]/g, '-')  // apostrofe regular, curvo y modificador
                .replace(/¿/g, '/')
                .toUpperCase();
            // Reparar URL si viene completa (scanner distorsionó https://...)
            if (/^HTTPS?:-+/i.test(v)) {
                v = v.replace(/^(HTTPS?):-+/i, '$1://');
                v = v.replace(/([A-Z]{2,}\.[A-Z]{2,})-/gi, '$1/');
                v = v.replace(/TRACK-/gi, 'TRACK/');
            }
            // Extraer tracking de URL. OJO: "TRACK|T" DEBE ir pegado a inicio de
            // cadena, "/" o ".", para que sea un segmento de URL y no una letra en
            // medio de la guia. Sin ese ancla, la "T" suelta mordia cualquier guia
            // que terminara en "T-NNN": AIR2623539UIRGT-001 (child_no de eVISA/aereo)
            // se truncaba a "001" y Cargar Unidad respondia "solo el numero de caja"
            // aunque mandaran la guia completa (tarea 1203).
            const urlMatch = v.match(/(?:^|[/.])(?:TRACK|T)[/-]([A-Z0-9-]+)/i);
            if (urlMatch) return urlMatch[1] as string;
            // Auto-insertar guion si viene pegado (US1379808951 → US-1379808951)
            const prefixMatch = v.match(/^(US|AIR|LOG|TRK)(\d+)$/);
            if (prefixMatch) return `${prefixMatch[1] as string}-${prefixMatch[2] as string}`;
            return v;
        };

        // ── FASE 1: validar guía interna ──────────────────────────────────────────
        if (phase === 'internal' || mode === 'cargar_unidad') {
            const code = normalizeCode(barcode || '');
            const result = await pool.query(
                `SELECT p.id, ${TRACKING_PUBLIC_SQL} as tracking_number,
                        COALESCE(p.national_carrier, m.national_carrier) as national_carrier,
                        COALESCE(to_jsonb(p)->>'delivery_status', to_jsonb(p)->>'status') as delivery_status,
                        p.national_tracking
                 FROM packages p
                 LEFT JOIN packages m ON m.id = p.master_id
                 WHERE UPPER(p.tracking_internal) = $1 OR UPPER(p.tracking_provider) = $1
                    OR UPPER(COALESCE(p.child_no, '')) = $1
                    OR REPLACE(UPPER(COALESCE(p.child_no, '')), '-', '') = REPLACE($1, '-', '')`,
                [code]
            );
            // Fuzzy: si el código está truncado (scanner cortó el último char), buscar con LIKE
            if (result.rows.length === 0 && code.length >= 6) {
                // ── El sufijo con ceros de mas es la MISMA caja ──────────────
                //
                // Las guias aereas y TDI numeran la caja con TRES digitos
                // (TDX-3935633809-001) y PO Box con CUATRO (US-...-0001). Lo
                // unico que esta pantalla sabia hacer con un sufijo era
                // rellenarlo a cuatro —la forma de PO Box—, asi que una
                // etiqueta aerea o TDI reimpresa, que sale con -0001, no
                // empataba con ninguna guia y contestaba "guia no encontrada"
                // con la caja ya en la mano, lista para entregarse a la
                // paqueteria (tarea 1028).
                //
                // Cargar y Confirmar Entrega ya la reconocen asi; darle salida
                // era la unica de las tres que no. Son 6,782 cajas pendientes
                // con sufijo de tres digitos (6,698 aereas y 84 TDI).
                //
                // Se normalizan los ceros a la izquierda del sufijo de los dos
                // lados: -1, -001 y -0001 quedan iguales. Solo se acepta si
                // empata con UNA sola guia.
                const porCeros = await pool.query(
                    `SELECT p.id, ${TRACKING_PUBLIC_SQL} as tracking_number,
                            COALESCE(p.national_carrier, m.national_carrier) as national_carrier,
                            COALESCE(to_jsonb(p)->>'delivery_status', to_jsonb(p)->>'status') as delivery_status,
                            p.national_tracking
                       FROM packages p
                       LEFT JOIN packages m ON m.id = p.master_id
                      WHERE REGEXP_REPLACE(UPPER(COALESCE(p.tracking_internal, '')), '-0+([0-9])', '-\\1', 'g')
                            = REGEXP_REPLACE(UPPER($1), '-0+([0-9])', '-\\1', 'g')
                      LIMIT 2`,
                    [code]
                );
                if (porCeros.rows.length === 1) {
                    result.rows = porCeros.rows;
                    console.log(`[paqHandoff] Sufijo con ceros: ${code} → ${porCeros.rows[0].tracking_number}`);
                }
            }
            if (result.rows.length === 0 && code.length >= 6) {
                // Intentar reconstruir child tracking cuando el scanner trunca ceros del sufijo.
                // Ej: US-4917481320-0001 compacto = US49174813200001 → scanner lee US491748132001
                //     Después de normalizeCode → US-491748132001 (prefijo US + 12 dígitos)
                // Estrategia: separar últimos 1-3 dígitos como sufijo, pad a 4, insertar guion
                const compactChildMatch = code.match(/^(US|AIR|LOG|TRK)-(\d{10,})$/i);
                if (compactChildMatch) {
                    const prefix = (compactChildMatch[1] || 'US').toUpperCase();
                    const digits = compactChildMatch[2] || '';
                    // Probar splits: master=primeros 8-10 dígitos, sufijo=resto
                    for (let masterLen = 10; masterLen >= 8; masterLen--) {
                        if (digits.length > masterLen) {
                            const masterDigits = digits.slice(0, masterLen);
                            const suffixDigits = digits.slice(masterLen);
                            const candidate = `${prefix}-${masterDigits}-${suffixDigits.padStart(4, '0')}`;
                            const retry = await pool.query(
                                `SELECT p.id, ${TRACKING_PUBLIC_SQL} as tracking_number,
                                        COALESCE(p.national_carrier, m.national_carrier) as national_carrier,
                                        COALESCE(to_jsonb(p)->>'delivery_status', to_jsonb(p)->>'status') as delivery_status,
                                        p.national_tracking
                                 FROM packages p
                                 LEFT JOIN packages m ON m.id = p.master_id
                                 WHERE UPPER(p.tracking_internal) = $1 LIMIT 1`,
                                [candidate.toUpperCase()]
                            );
                            if (retry.rows.length === 1) {
                                result.rows = retry.rows;
                                console.log(`[paqHandoff] Compact-child match: ${code} → ${retry.rows[0].tracking_number}`);
                                break;
                            }
                        }
                    }
                }

                // Sufijo de caja con ceros: "<MASTER>-01" / "-1" / "-001" → "-0001".
                // Cubre cuando el operador captura el sufijo sin padding completo.
                if (result.rows.length === 0) {
                    const sufMatch = code.match(/^(.+)-(\d{1,4})$/);
                    if (sufMatch) {
                        const padded = `${sufMatch[1]}-${String(parseInt(sufMatch[2] as string, 10)).padStart(4, '0')}`;
                        if (padded.toUpperCase() !== code.toUpperCase()) {
                            const retry = await pool.query(
                                `SELECT p.id, ${TRACKING_PUBLIC_SQL} as tracking_number,
                                        COALESCE(p.national_carrier, m.national_carrier) as national_carrier,
                                        COALESCE(to_jsonb(p)->>'delivery_status', to_jsonb(p)->>'status') as delivery_status,
                                        p.national_tracking
                                 FROM packages p
                                 LEFT JOIN packages m ON m.id = p.master_id
                                 WHERE UPPER(p.tracking_internal) = $1 LIMIT 1`,
                                [padded.toUpperCase()]
                            );
                            if (retry.rows.length === 1) {
                                result.rows = retry.rows;
                                console.log(`[paqHandoff] Suffix-pad match: ${code} → ${retry.rows[0].tracking_number}`);
                            }
                        }
                    }
                }

                // La etiqueta aérea de China termina con una letra que nuestro
                // código NO tiene: la caja AIR2620185yodnH-001 viene rotulada
                // "AIR2620185YODNH-001L" (la L del tipo de tarifa, Logo — las
                // 13,925 cajas aéreas son tipo L). Esa letra sobrante hacía que
                // la fase 1 contestara "guía no encontrada" con la caja correcta
                // en la mano, y el operador terminaba capturándola de otro modo.
                // Se quita solo si lo que queda empata con UNA guía: el empate
                // exacto es la prueba de que la letra era de la etiqueta.
                if (result.rows.length === 0 && /^[A-Z0-9-]+\d-?\d*[A-Z]$/.test(code)) {
                    const sinLetra = code.slice(0, -1);
                    const retry = await pool.query(
                        `SELECT p.id, ${TRACKING_PUBLIC_SQL} as tracking_number,
                                COALESCE(p.national_carrier, m.national_carrier) as national_carrier,
                                COALESCE(to_jsonb(p)->>'delivery_status', to_jsonb(p)->>'status') as delivery_status,
                                p.national_tracking
                           FROM packages p
                           LEFT JOIN packages m ON m.id = p.master_id
                          WHERE UPPER(p.tracking_internal) = $1 OR UPPER(COALESCE(p.child_no, '')) = $1
                          LIMIT 2`,
                        [sinLetra]
                    );
                    if (retry.rows.length === 1) {
                        result.rows = retry.rows;
                        console.log(`[paqHandoff] Letra de tarifa al final: ${code} → ${retry.rows[0].tracking_number}`);
                    }
                }

                // Si aún no encontrado, LIKE fuzzy (para truncación al final)
                if (result.rows.length === 0) {
                    const fuzzyRes = await pool.query(
                        `SELECT p.id, ${TRACKING_PUBLIC_SQL} as tracking_number,
                                COALESCE(p.national_carrier, m.national_carrier) as national_carrier,
                                COALESCE(to_jsonb(p)->>'delivery_status', to_jsonb(p)->>'status') as delivery_status,
                                p.national_tracking
                         FROM packages p
                         LEFT JOIN packages m ON m.id = p.master_id
                         WHERE UPPER(p.tracking_internal) LIKE $1 OR UPPER(p.tracking_provider) LIKE $1
                            OR UPPER(COALESCE(p.child_no, '')) LIKE $1
                         LIMIT 2`,
                        [`${code}%`]
                    );
                    if (fuzzyRes.rows.length === 1) {
                        result.rows = fuzzyRes.rows;
                        console.log(`[paqHandoff] Fuzzy match: ${code} → ${fuzzyRes.rows[0].tracking_number}`);
                    } else if (fuzzyRes.rows.length > 1) {
                        return res.status(400).json({ error: `⚠️ Código truncado: múltiples guías empiezan con ${code}` });
                    }
                }
            }
            // ── Fallback DHL: la guía puede ser un envío DHL vía courier externo
            // (Paquete Express, FedEx…), que vive en dhl_shipments y NO en packages.
            // Estos SÍ entran a "Salidas Paqueterías", pero antes no se podían
            // escanear porque el lookup solo miraba packages → "no encontrada".
            // Aplica en CUALQUIER modo (antes solo cargar_unidad): las guías de
            // Paquete Express / courier externo viven en dhl_shipments, no en
            // packages. Es un escaneo único (no requiere fase 2).
            if (result.rows.length === 0) {
                const compact = code.replace(/-/g, '');
                const dhlRes = await pool.query(
                    `SELECT id, secondary_tracking, inbound_tracking, national_carrier, status,
                            delivery_address_id
                       FROM dhl_shipments
                      WHERE UPPER(COALESCE(secondary_tracking,'')) = $1
                         OR UPPER(COALESCE(inbound_tracking,'')) = $1
                         OR REPLACE(UPPER(COALESCE(secondary_tracking,'')),'-','') = $2
                         OR REPLACE(UPPER(COALESCE(inbound_tracking,'')),'-','') = $2
                      LIMIT 1`,
                    [code, compact]
                );
                if (dhlRes.rows.length === 1) {
                    const d = dhlRes.rows[0];
                    const normCarrier = (c: any) => String(c || '').toLowerCase().replace(/[\s_-]+/g, '');
                    // Variantes COD/por cobrar de Paquete Express (pqtx_cod, pqtx,
                    // paquete_express_pc) empatan con "paquete_express" (tarea 1267).
                    const canonCarrier = (c: any) => {
                        const n = normCarrier(c);
                        if (/^(pqtx|paquetexpress|paqueteexpress)/.test(n)) return 'paqueteexpress';
                        return n;
                    };
                    const dc = canonCarrier(d.national_carrier), rc = canonCarrier(carrier);
                    if (rc && dc && !dc.includes(rc) && !rc.includes(dc)) {
                        return res.status(400).json({ error: `⚠️ Esta guía es de ${d.national_carrier || 'otra paquetería'}, no de ${carrier}` });
                    }
                    const dhlTracking = d.secondary_tracking || d.inbound_tracking || String(d.id);
                    if (d.status === 'shipped') {
                        return res.status(400).json({ error: `⚠️ ${dhlTracking} ya tenía salida (enviada)` });
                    }
                    // Sin dirección no sale. Un envío despachado sin domicilio no
                    // se puede rastrear ni reclamar: el destino queda solo en el
                    // sistema de la paquetería, escrito a mano por quien hizo la
                    // guía, y de este lado no hay contra qué comparar. Le pasó a
                    // SANKIE GUO (S105) con la guía 2135960256, que salió el
                    // 18-sep sin destinatario, sin CP y sin domicilio: cuando el
                    // cliente reclamó, nadie podia decir a donde habia ido.
                    if (!d.delivery_address_id) {
                        return res.status(400).json({
                            error: `⚠️ ${dhlTracking} no tiene dirección de entrega. Asígnale las instrucciones antes de darle salida.`,
                        });
                    }
                    // cargar_unidad = la subes a la CAMIONETA (rumbo a la paquetería):
                    // → out_for_delivery, para que cuente en "Cargados" (igual que un
                    // paquete normal). El 'shipped' se marca al confirmar en el courier.
                    if (mode === 'cargar_unidad') {
                        if (d.status === 'out_for_delivery') {
                            // Contestaba un éxito, así que la app la volvía a
                            // sumar a la lista y la carga quedaba inflada.
                            return res.status(400).json({
                                error: `⚠️ ${dhlTracking} ya estaba cargada a unidad (${d.national_carrier || carrier})`,
                                ayuda: 'Ya iba en la carga; no la cuentes otra vez. Sigue con la siguiente caja.',
                            });
                        }
                        await pool.query(
                            `UPDATE dhl_shipments SET status = 'out_for_delivery',
                                    dispatched_at = COALESCE(dispatched_at, NOW()), dispatched_by = $2, updated_at = NOW()
                              WHERE id = $1`,
                            [d.id, driverId]
                        );
                        return res.json({
                            success: true, phase: 'complete', mode, isDhl: true,
                            packageId: `dhl-${d.id}`, tracking: dhlTracking, newStatus: 'out_for_delivery',
                            message: `✅ Cargado a unidad (${d.national_carrier || carrier})`
                        });
                    }
                    // Mostrador / recolección = entrega directa al courier → 'shipped'.
                    // Registra quién y cuándo le dio salida (trazabilidad).
                    await pool.query(
                        `UPDATE dhl_shipments SET status = 'shipped',
                                dispatched_at = COALESCE(dispatched_at, NOW()), dispatched_by = $2, updated_at = NOW()
                          WHERE id = $1`,
                        [d.id, driverId]
                    );
                    // FASE 2 también para DHL: hay que escanear la guía con la que el
                    // courier se lo lleva. Antes esto respondía phase:'complete' y esa
                    // guía NUNCA se guardaba — dhl_shipments.national_tracking quedaba
                    // NULL y la consulta mostraba la paquetería (heredada de la
                    // dirección) pero sin número de guía.
                    // La salida ya quedó registrada arriba, así que una app vieja que
                    // ignore este phase se comporta igual que antes (sin regresión).
                    return res.json({
                        success: true, phase: 'internal', mode, isDhl: true,
                        packageId: `dhl-${d.id}`, tracking: dhlTracking, newStatus: 'shipped',
                        nationalTracking: d.national_tracking || null,
                        message: `✅ ${dhlTracking} — Ahora escanea la guía de ${d.national_carrier || carrier}`
                    });
                }
            }
            if (result.rows.length === 0) {
                // Antes solo decía "no encontrada" y el operador no sabía qué
                // hizo mal. El caso más común es escanear en el paso 1 la
                // etiqueta de la paquetería en vez de la nuestra.
                const yaRegistrada = await pool.query(
                    `SELECT tracking_internal, national_carrier FROM packages
                      WHERE UPPER(REGEXP_REPLACE(COALESCE(national_tracking,''), '\\s', '', 'g')) = $1
                      LIMIT 1`, [code]);
                if (yaRegistrada.rows[0]) {
                    return res.status(400).json({
                        error: `⚠️ ${code} es una guía de paquetería, no una guía interna`,
                        ayuda: `Ya está registrada en la caja ${yaRegistrada.rows[0].tracking_internal}. `
                             + `En el paso 1 escanea la etiqueta de EntregaX de la caja (la que empieza con US-, AIR- o LOG-). `
                             + `La etiqueta de la paquetería va en el paso 2.`,
                    });
                }
                if (/^[GP]\d{4}[0-9A-F]{6}$/.test(code)) {
                    return res.status(400).json({
                        error: `⚠️ ${code} es una etiqueta de Paquetexpress, no la guía interna`,
                        ayuda: 'Primero escanea la etiqueta de EntregaX de la caja (la que empieza con US-, AIR- o LOG-). '
                             + 'Cuando el sistema la acepte, escanea la etiqueta de Paquetexpress pegada en esa MISMA caja.',
                    });
                }
                // Solo llegó el número de caja (p.ej. "001"): es ambiguo —hay muchas
                // guías que terminan en ese número— y por eso no empata. Decírselo
                // claro en vez del genérico "no encontrada".
                if (/^0*\d{1,4}$/.test(code)) {
                    return res.status(404).json({
                        error: `⚠️ Solo se leyó el número de caja (${code}), no la guía completa`,
                        ayuda: 'Ese número lo comparten muchas cajas, por eso no se puede identificar. '
                             + 'Escanea o teclea la guía COMPLETA de la etiqueta de EntregaX (empieza con AIR-, LOG- o US-), no solo el número de caja.',
                    });
                }
                return res.status(404).json({
                    error: `❌ Guía ${code} no encontrada en el sistema`,
                    ayuda: 'Revisa que estés escaneando la etiqueta de EntregaX (empieza con US-, AIR- o LOG-). '
                         + 'Si la etiqueta está dañada, escribe el número completo a mano (no solo el número de caja). Si aun así no aparece, avisa a sistemas con foto de la etiqueta.',
                });
            }
            const pkg = result.rows[0];

            // Caja que ya salió con su guía: no se vuelve a despachar. Si se
            // deja, la segunda pasada le sobreescribe la guía con otra.
            const estado = String(pkg.delivery_status || '').toLowerCase();
            if (mode !== 'cargar_unidad' && pkg.national_tracking && ['shipped', 'sent', 'delivered', 'enviado'].includes(estado)) {
                return res.status(400).json({
                    error: `⚠️ ${pkg.tracking_number} ya salió con la guía ${String(pkg.national_tracking).replace(/\s+/g, '')}`,
                    ayuda: 'Esta caja ya tiene salida registrada; no hace falta escanearla otra vez. '
                         + 'Si la guía registrada no es la que trae pegada, apártala y avisa a sistemas.',
                });
            }

            // Rechazar si es un MASTER con cajas hijas — escanear cada caja individual.
            // EXCEPCIÓN REPACK (US-REPACK-*): es UNA sola caja física consolidada; se
            // escanea el master como una única unidad (no existen guías -0001 por caja).
            const masterInfo = await pool.query(
                `SELECT (SELECT COUNT(*) FROM packages c WHERE c.master_id = p.id) AS cnt,
                        p.tracking_internal
                   FROM packages p WHERE p.id = $1`,
                [pkg.id]
            );
            const childCnt = parseInt(masterInfo.rows[0]?.cnt) || 0;
            const isRepackMaster = /^US-REPACK-/i.test(String(masterInfo.rows[0]?.tracking_internal || ''));
            if (childCnt > 0 && !isRepackMaster) {
                return res.status(400).json({
                    error: `⚠️ ${pkg.tracking_number} es un embarque con ${childCnt} cajas. Escanea cada caja individual (${pkg.tracking_number}-0001, -0002, etc.)`
                });
            }

            // Normalizar nombres de paquetería antes de comparar: 'paquete_express',
            // 'Paquete Express' y 'paquete-express' son la MISMA paquetería. Sin esto
            // daba falso "esta guía es de paquete_express, no de Paquete Express".
            const normCarrier = (c: any) => String(c || '').toLowerCase().replace(/[\s_-]+/g, '');
            // Paquete Express tiene variantes COD / por cobrar guardadas con otra
            // clave: 'pqtx_cod', 'pqtx', 'paquete_express_pc'. Al dar salida el
            // operador elige "Paquete Express" ('paquete_express'), y el cotejo
            // crudo las dejaba como paqueterias distintas -> "esta guia es de
            // pqtx_cod, no de Paquete Express" y la caja se quedaba sin salida
            // (tarea 1267). Se canonizan todas a Paquete Express antes de comparar.
            const canonCarrier = (c: any) => {
                const n = normCarrier(c);
                if (/^(pqtx|paquetexpress|paqueteexpress)/.test(n)) return 'paqueteexpress';
                return n;
            };
            const pkgCarrier = canonCarrier(pkg.national_carrier);
            const reqCarrier = canonCarrier(carrier);
            if (reqCarrier && pkgCarrier && !pkgCarrier.includes(reqCarrier) && !reqCarrier.includes(pkgCarrier)) {
                return res.status(400).json({
                    error: `⚠️ Esta guía es de ${pkg.national_carrier || 'otra paquetería'}, no de ${carrier}`
                });
            }

            // Para cargar_unidad: marcar out_for_delivery en esta misma fase
            if (mode === 'cargar_unidad') {
                // La misma caja escaneada dos veces se contaba dos veces: el
                // servidor volvía a decir "Cargado a unidad" y la app la sumaba
                // otra vez a la lista. Así se cerró una carga de 18 con 17 cajas
                // reales. El aviso va como error a propósito: las versiones de
                // la app que ya están en los celulares solo dejan de sumar la
                // caja si la respuesta no es un éxito.
                if (estado.includes('out_for_delivery') || estado.includes('in_transit')) {
                    return res.status(400).json({
                        error: `⚠️ ${pkg.tracking_number} ya estaba cargada a unidad`,
                        ayuda: 'Ya iba en la carga; no la cuentes otra vez. Sigue con la siguiente caja.',
                    });
                }
                const statusColumn = await getPackageStatusColumn();
                const outStatus = await getOutForDeliveryWriteStatus();
                const hasLoadedAt = await hasPackageColumn('loaded_at');
                const hasAssignedDriver = await hasPackageColumn('assigned_driver_id');
                const setParts = [`${statusColumn} = $1`, 'updated_at = NOW()'];
                if (hasLoadedAt) setParts.push('loaded_at = COALESCE(loaded_at, NOW())');
                if (hasAssignedDriver) setParts.push(`assigned_driver_id = $3`);
                await pool.query(
                    `UPDATE packages SET ${setParts.join(', ')} WHERE id = $2`,
                    hasAssignedDriver ? [outStatus, pkg.id, String(driverId)] : [outStatus, pkg.id]
                );
                // REPACK: las hijas viajan DENTRO del master → propagarles el mismo
                // estado para que no queden rezagadas en received_mty.
                if (isRepackMaster && childCnt > 0) {
                    await pool.query(
                        `UPDATE packages SET ${setParts.join(', ')} WHERE master_id = $2`,
                        hasAssignedDriver ? [outStatus, pkg.id, String(driverId)] : [outStatus, pkg.id]
                    );
                }
                return res.json({
                    success: true, phase: 'complete', mode, packageId: pkg.id,
                    tracking: pkg.tracking_number, newStatus: outStatus,
                    message: '✅ Cargado a unidad'
                });
            }

            // 1263: destino de la caja. La app agrupa la "guía sugerida del
            // embarque" por embarque + destino. Un embarque partido a dos
            // ciudades viaja con dos guías de courier distintas; agrupar solo
            // por embarque le ofrecía a una caja de Chihuahua la guía de MTY y
            // viceversa, revolviendo los destinos (TKT-2026-4272). Con el
            // destino en la respuesta, la sugerencia solo salta entre cajas que
            // van al MISMO lugar. Si no se puede resolver, queda '' y la app cae
            // al comportamiento anterior (sin regresión).
            let destino = '';
            try {
                const dq = await pool.query(
                    `SELECT LOWER(TRIM(COALESCE(a.city, ''))) AS city,
                            LOWER(TRIM(COALESCE(to_jsonb(p)->>'national_delivery_zip', ''))) AS zip
                       FROM packages p
                       LEFT JOIN addresses a ON a.id = p.assigned_address_id
                      WHERE p.id = $1`,
                    [pkg.id]
                );
                const d = dq.rows[0] || {};
                destino = String(d.city || d.zip || '');
            } catch { /* sin destino: la app agrupa solo por embarque, como antes */ }

            return res.json({
                success: true, phase: 'internal', packageId: pkg.id,
                tracking: pkg.tracking_number, nationalTracking: pkg.national_tracking || null,
                destino,
                message: `✅ Guía interna OK. Ahora escanea la guía de ${carrier}`
            });
        }

        // ── FASE 2: guía del carrier externo → marcar como enviado ───────────────
        if (phase === 'external' && confirmedId) {
            // Guías DHL: viven en dhl_shipments, no en packages. El id llega como
            // `dhl-<id>` desde la fase 1.
            const dhlMatch = /^dhl-(\d+)$/i.exec(String(confirmedId));
            if (dhlMatch) {
                const dhlId = Number(dhlMatch[1]);
                const extTracking = String(externalTracking || barcode || '').replace(/\s+/g, '').toUpperCase();
                if (!extTracking) {
                    return res.status(400).json({
                        error: '❌ No llegó la guía de la paquetería',
                        ayuda: 'Escanea la etiqueta de la paquetería pegada en el envío que acabas de validar.',
                    });
                }
                // Red de seguridad del servidor: el código que se escanea en la
                // fase 2 tiene que ser del courier, no una guía nuestra. Los 33
                // cruces del 27-ago quedaron con la guía DHL de OTRO envío en el
                // campo del courier; con esta validación ninguno se habría
                // escrito. Va aquí y no solo en la app porque el equipo puede
                // traer una versión vieja.
                const esGuiaNuestra = await pool.query(
                    `SELECT 1 FROM dhl_shipments
                      WHERE (UPPER(COALESCE(secondary_tracking,'')) = UPPER($1)
                             OR UPPER(COALESCE(inbound_tracking,'')) = UPPER($1))
                      LIMIT 1`, [extTracking]);
                if (esGuiaNuestra.rows.length > 0) {
                    return res.status(400).json({
                        error: `⚠️ ${extTracking} es una guía nuestra, no la de la paquetería`,
                        ayuda: 'Ya se validó el envío. Ahora escanea la etiqueta de la paquetería pegada en ese mismo envío.',
                    });
                }
                // Rechazar si esa guía de courier ya está en OTRO envío (mal escaneo).
                // Se compara sin espacios ni saltos: así estaban guardadas 21.
                // Las guías genéricas (Evisa "08ENTREGANACIONAL") se comparten a propósito.
                const dup = esGuiaGenerica(extTracking) ? { rows: [] as any[] } : await pool.query(
                    `SELECT id, COALESCE(secondary_tracking, inbound_tracking) AS tracking
                       FROM dhl_shipments
                      WHERE UPPER(REGEXP_REPLACE(COALESCE(national_tracking,''), '\\s', '', 'g')) = $1 AND id <> $2
                      LIMIT 1`,
                    [extTracking, dhlId]
                );
                if (dup.rows.length > 0) {
                    return res.status(400).json({
                        error: `⚠️ La guía ${extTracking} ya está registrada en ${dup.rows[0].tracking}`,
                        ayuda: 'Cada envío lleva su propia etiqueta de paquetería. Busca la que está pegada en este envío y escanéala.',
                    });
                }
                const upd = await pool.query(
                    `UPDATE dhl_shipments
                        SET national_tracking = $2,
                            national_carrier  = COALESCE(national_carrier, NULLIF($3,'')),
                            status = 'shipped',
                            dispatched_at = COALESCE(dispatched_at, NOW()),
                            dispatched_by = COALESCE(dispatched_by, $4),
                            updated_at = NOW()
                      WHERE id = $1
                      RETURNING COALESCE(secondary_tracking, inbound_tracking) AS tracking, national_carrier`,
                    [dhlId, extTracking, carrier || '', driverId]
                );
                if (upd.rows.length === 0) {
                    return res.status(404).json({ error: '❌ Envío DHL no encontrado' });
                }
                return res.json({
                    success: true, phase: 'complete', mode, isDhl: true,
                    packageId: confirmedId, tracking: upd.rows[0].tracking,
                    externalTracking: extTracking, newStatus: 'shipped',
                    message: `✅ ${upd.rows[0].tracking} → ${extTracking} — Enviado (${upd.rows[0].national_carrier || carrier})`
                });
            }

            const statusColumn = await getPackageStatusColumn();
            const sentStatus = await getSentWriteStatus();
            const extTracking = String(externalTracking || barcode || '').replace(/\s+/g, '').toUpperCase();
            const cajaRes = await pool.query(`SELECT tracking_internal FROM packages WHERE id = $1`, [confirmedId]);
            const caja = cajaRes.rows[0]?.tracking_internal || 'esta caja';
            if (!extTracking) {
                return res.status(400).json({
                    error: '❌ No llegó la guía de la paquetería',
                    ayuda: `Escanea la etiqueta de ${nombrePaqueteria(carrier)} pegada en ${caja}.`,
                });
            }
            // Candados que ya tenía DHL y aquí no existían.
            // 1) El código del paso 2 no puede ser una guía nuestra.
            //
            // Se pregunta también por el código SIN su última letra. La etiqueta
            // aérea de China lleva al final la letra del tipo de tarifa, y por
            // ese carácter de más el candado no reconocía nuestra propia
            // etiqueta: una caja salió "vía Evisa Pre" con guía de paquetería
            // "AIR2620185YODNH-001L", que es su propio rótulo y no se puede
            // rastrear con nadie. Hay 16 cajas así guardadas.
            const extSinLetra = /^[A-Z0-9-]+\d-?\d*[A-Z]$/.test(extTracking) ? extTracking.slice(0, -1) : extTracking;
            const esNuestra = await pool.query(
                `SELECT 1 FROM packages WHERE UPPER(tracking_internal) IN ($1, $2) OR UPPER(COALESCE(child_no,'')) IN ($1, $2)
                 UNION ALL
                 SELECT 1 FROM dhl_shipments WHERE UPPER(COALESCE(secondary_tracking,'')) IN ($1, $2) OR UPPER(COALESCE(inbound_tracking,'')) IN ($1, $2)
                 LIMIT 1`, [extTracking, extSinLetra]);
            if (esNuestra.rows.length > 0) {
                return res.status(400).json({
                    error: `⚠️ ${extTracking} es una etiqueta de EntregaX, no la de la paquetería`,
                    ayuda: `Ya se validó ${caja}. Ahora escanea la etiqueta de ${nombrePaqueteria(carrier)} pegada en esa misma caja.`,
                });
            }
            // 1.5) Dos códigos encimados en una sola lectura.
            //
            // El lector alcanza a meter la guía nuestra y la del courier en el
            // mismo renglón, o lee dos veces la misma etiqueta, y lo que llega
            // es "US-5700997849MTY01WE6652560001001" o el mismo código
            // repetido. Guardado así, el enlace de rastreo lleva al cliente a
            // una página que no existe: hay 111 guías con ese problema y la
            // reportó Juan Segura con una caja que él mismo probó (tarea 850).
            //
            // No se adivina cuál de los dos era: se rechaza y se pide volver a
            // escanear. Partirlo por nuestra cuenta sería inventar la guía con
            // la que viaja la caja de un cliente.
            const mitad = Math.floor(extTracking.length / 2);
            const esDoble = extTracking.length >= 8 && extTracking.length % 2 === 0
                && extTracking.slice(0, mitad) === extTracking.slice(mitad);
            const traePegadaLaNuestra = /^(?:US-REPACK-\d+|US-\d{10}(?:-\d{1,4})?|(?:AIR|CN|TDX|LOG)[A-Z0-9]*-\d{1,4}).{8,}$/i
                .test(extTracking);
            if (esDoble || traePegadaLaNuestra) {
                return res.status(400).json({
                    error: `⚠️ Llegaron dos códigos pegados: ${extTracking}`,
                    ayuda: esDoble
                        ? 'Se leyó la misma etiqueta dos veces. Borra el campo y escanéala una sola vez.'
                        : `La guía de ${caja} se metió junto con la de ${nombrePaqueteria(carrier)}. `
                          + 'Borra el campo y escanea solo la etiqueta de la paquetería.',
                });
            }

            // 2) Cada caja lleva su propia guía… salvo cuando el embarque entero
            // viaja con UNA sola. Las guías multipieza existen y se generan así:
            // al crear la guía de Paquete Express de un embarque, el mismo número
            // queda escrito en el master y en todas sus cajas. Como este candado
            // no miraba de qué embarque era la otra caja, rechazaba la guía desde
            // la PRIMERA —chocaba con el master— y el embarque no podía salir.
            // Ahora solo cuenta como repetida si la otra caja es de OTRO embarque,
            // que es el error que el candado vino a atrapar.
            // Se omiten los marcadores genéricos viejos ("10PAQUETERIAEXTERNA"…)
            // que comparten cientos de cajas y no son guías de verdad.
            const esGuiaReal = !esGuiaGenerica(extTracking);
            if (esGuiaReal) {
                const dup = await pool.query(
                    `SELECT tracking_internal FROM packages
                      WHERE UPPER(REGEXP_REPLACE(COALESCE(national_tracking,''), '\\s', '', 'g')) = $1
                        AND id <> $2
                        AND COALESCE(master_id, id) <> (SELECT COALESCE(master_id, id) FROM packages WHERE id = $2)
                      LIMIT 1`, [extTracking, confirmedId]);
                if (dup.rows[0]) {
                    return res.status(400).json({
                        error: `⚠️ La guía ${extTracking} ya está registrada en la caja ${dup.rows[0].tracking_internal}`,
                        ayuda: `Cada caja lleva su propia etiqueta de paquetería. Busca la etiqueta que está pegada en ${caja} y escanéala. `
                             + `Si ${caja} no tiene etiqueta, apártala y avisa a quien subió las guías.`,
                    });
                }
            }
            // Actualizar AMBAS columnas: statusColumn (puede ser delivery_status TEXT)
            // Y también 'status' ENUM (que es lo que lee el track endpoint).
            // Si la columna es la misma ('status'), el segundo SET es redundante pero inofensivo.
            // $1=sentStatus (TEXT), $2=extTracking, $3=confirmedId
            // Si statusColumn !== 'status', necesitamos actualizar TAMBIÉN el ENUM status.
            // Usamos $4 separado para evitar "inconsistent types deduced for parameter $1"
            // cuando $1 se usa en contexto TEXT y ENUM en la misma query.
            const setParts = [
                `${statusColumn} = $1`,
                'national_tracking = COALESCE(NULLIF($2,\'\'), national_tracking)',
                'updated_at = NOW()',
            ];
            const queryParams: any[] = [sentStatus, extTracking, confirmedId];
            if (statusColumn !== 'status') {
                setParts.push(`status = $4`);
                queryParams.push(sentStatus);
            }
            await pool.query(
                `UPDATE packages SET ${setParts.join(', ')} WHERE id = $3`,
                queryParams
            );
            // Si el paquete tiene master_id, verificar si todos los hermanos ya están
            // en sentStatus para actualizar también el master
            try {
                const pkgRow = await pool.query(
                    `SELECT to_jsonb(p)->>'master_id' as master_id, p.tracking_internal FROM packages p WHERE id = $1`, [confirmedId]
                );
                const masterId = pkgRow.rows[0]?.master_id;
                // REPACK master enviado → propagar el estado a sus hijas (viajan dentro).
                if (/^US-REPACK-/i.test(String(pkgRow.rows[0]?.tracking_internal || ''))) {
                    const statusColRp = await getPackageStatusColumn();
                    // Se actualizan LAS DOS columnas, igual que en el master.
                    //
                    // Antes solo se tocaba delivery_status, así que las hijas
                    // quedaban con delivery_status='shipped' pero status
                    // 'received_mty'. El panel del asesor lee el ENUM `status`,
                    // y por eso toda guía REPACK enviada seguía apareciendo
                    // "Recibido MTY" para siempre.
                    const setsRp = [`${statusColRp} = $1`, 'updated_at = NOW()'];
                    if (statusColRp !== 'status') setsRp.push('status = $3');
                    const paramsRp: any[] = [sentStatus, confirmedId];
                    if (statusColRp !== 'status') paramsRp.push(sentStatus);
                    await pool.query(
                        `UPDATE packages SET ${setsRp.join(', ')} WHERE master_id = $2`,
                        paramsRp
                    );
                }
                if (masterId) {
                    // Contar hermanos que ya tienen el sentStatus
                    const sibRes = await pool.query(
                        `SELECT COUNT(*) as total,
                                COUNT(CASE WHEN COALESCE(to_jsonb(p)->>'delivery_status', to_jsonb(p)->>'status') = $1 THEN 1 END) as done
                         FROM packages p WHERE master_id = $2`,
                        [sentStatus, masterId]
                    );
                    const { total, done } = sibRes.rows[0] || {};
                    // Si todos (o al menos 1) hijos ya están enviados, actualizar master
                    if (parseInt(done) > 0) {
                        const statusCol = await getPackageStatusColumn();
                        // Se escriben LAS DOS columnas, el mismo arreglo que ya
                        // tenian la caja y las hijas de un REPACK y que aqui se
                        // quedo sin hacer: `statusCol` es delivery_status, y el
                        // panel del asesor y el portal del cliente leen el ENUM
                        // `status`. Por eso el master de una guia multicaja
                        // seguia diciendo "recibido en CEDIS, sin salida"
                        // aunque no quedara ni una caja en bodega: tenia
                        // delivery_status='shipped' y status='received_mty'.
                        // Al revisarlo habia 117 guias master asi (tarea 986).
                        const setsMaster = [`${statusCol} = $1`, 'updated_at = NOW()'];
                        const paramsMaster: any[] = [sentStatus, masterId];
                        if (statusCol !== 'status') {
                            setsMaster.push('status = $3');
                            paramsMaster.push(sentStatus);
                        }
                        await pool.query(
                            `UPDATE packages SET ${setsMaster.join(', ')} WHERE id = $2`,
                            paramsMaster
                        );
                        console.log(`[paqHandoff] Master ${masterId} actualizado a '${sentStatus}' (${done}/${total} hijos procesados)`);
                    }
                }
            } catch (masterErr: any) {
                console.warn('[paqHandoff] No se pudo actualizar master:', masterErr?.message);
            }
            // Historial
            try {
                await pool.query(
                    // La columna es `notes`: con `description` este INSERT fallaba
                    // SIEMPRE y el catch de abajo lo callaba, así que ninguna salida
                    // a paquetería quedaba en el historial de la guía.
                    `INSERT INTO package_history (package_id, status, notes, created_by, created_at)
                     VALUES ($1, $2, $3, $4, NOW())`,
                    [confirmedId, sentStatus,
                     `Enviado vía ${carrier} (${mode === 'mostrador' ? 'Mostrador' : 'Recolección'}) — guía: ${extTracking}`,
                     driverId]
                );
            } catch { /* no crítico */ }
            const cobroPendiente = await avisarSalidaPrepagadaEnPorCobrar(Number(confirmedId), String(carrier || ''), driverId);
            return res.json({
                success: true, phase: 'complete', mode, packageId: confirmedId,
                newStatus: sentStatus, externalTracking: extTracking,
                message: '✅ Enviado correctamente',
                ...(cobroPendiente ? { avisoCobro: cobroPendiente.aviso, montoSugerido: cobroPendiente.monto } : {}),
            });
        }

        return res.status(400).json({ error: 'phase inválido' });
    } catch (error: any) {
        console.error('Error paqueteriaHandoffScan:', error);
        res.status(500).json({ error: error.message });
    }
};
