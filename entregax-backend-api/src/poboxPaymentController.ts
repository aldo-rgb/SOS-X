import { Request, Response } from 'express';
import { pool } from './db';
import { markDhlGroupPaid } from './dhlGroup';
import { sellarTcDeLaOrden } from './tipoCambioOrden';
import { desgloseDeGuia, COLUMNAS_DEL_DESGLOSE } from './desgloseDeGuia';
import axios from 'axios';
import crypto from 'crypto';
import { getOpenpayCredentials, ServiceType } from './services/openpayConfig';
import {
  getPaypalCredentials,
  getPaypalApiUrl,
  PayPalCredentials,
} from './services/paypalConfig';
import {
  evaluatePaypalCapture,
  buildPaypalErrorResponse,
} from './services/paypalErrors';
import { createInvoice } from './fiscalController';
import { generateCommissionsForPackages } from './commissionService';
import { ensureCargoExtraSchema } from './customerServiceController';
import { anotarMovimientoCredito } from './creditoBitacora';

// ============================================
// POBOX PAYMENT CONTROLLER - MULTISUCURSAL
// Pagos para paquetes de PO Box USA
// Integrado con:
// - OpenPay Multi-Empresa (tarjeta y SPEI)
// - Caja Chica (efectivo)
// - Dashboard de Cobranza
// ============================================

/**
 * Mapea cualquier alias de service_type al nombre canónico que usa
 * la tabla user_service_credits (aereo / maritimo / dhl_liberacion / po_box).
 * Devuelve null si no hay un mapeo válido.
 */
export function normalizeServiceForCredit(raw: any): string | null {
  if (!raw) return null;
  const s = String(raw).trim().toLowerCase();
  const map: Record<string, string> = {
    // Aéreo China
    'china_air': 'aereo',
    'air_chn_mx': 'aereo',
    'aereo': 'aereo',
    'air': 'aereo',
    // Marítimo
    'maritime': 'maritimo',
    'china_sea': 'maritimo',
    'sea_chn_mx': 'maritimo',
    'fcl': 'maritimo',
    'maritimo': 'maritimo',
    // DHL liberación
    'dhl': 'dhl_liberacion',
    'aa_dhl': 'dhl_liberacion',
    'mx_cedis': 'dhl_liberacion',
    'dhl_liberacion': 'dhl_liberacion',
    // PO Box USA
    'pobox_usa': 'po_box',
    'po_box': 'po_box',
    'pobox': 'po_box',
    'usa': 'po_box',
  };
  return map[s] || null;
}

interface AuthRequest extends Request {
  user?: {
    userId: number;
    id?: number;
    name?: string;
    role?: string;
    branch_id?: number;
  };
}

// ============ URLS BASE OPENPAY ============
const OPENPAY_SANDBOX_URL = 'https://sandbox-api.openpay.mx/v1';
const OPENPAY_PROD_URL = 'https://api.openpay.mx/v1';

// ============ TOKEN PAYPAL (usa credenciales multi-empresa) ============
// `getPaypalCredentials(serviceType)` resuelve el emisor correcto a partir
// de service_company_config.emitter_id. Si serviceType es undefined hace
// fallback al primer emisor con PayPal configurado (legacy).
const getPayPalToken = async (credentials: PayPalCredentials): Promise<string> => {
    const apiUrl = getPaypalApiUrl(credentials);
    const auth = Buffer.from(`${credentials.clientId}:${credentials.secret}`).toString('base64');

    const response = await axios.post(
        `${apiUrl}/v1/oauth2/token`,
        'grant_type=client_credentials',
        {
            headers: {
                'Authorization': `Basic ${auth}`,
                'Content-Type': 'application/x-www-form-urlencoded'
            }
        }
    );

    return response.data.access_token;
};

// Generar referencia única para pago (máximo 8 caracteres alfanuméricos)
const generatePaymentReference = (prefix: string = 'PB'): string => {
    // Usar últimos 4 dígitos del timestamp + 4 caracteres random = 8 caracteres
    const timestamp = (Date.now() % 10000).toString().padStart(4, '0');
    const random = crypto.randomBytes(2).toString('hex').toUpperCase(); // 4 caracteres hex
    return `${prefix}-${timestamp}${random}`;
};

// Marca como PAGADA la guía master cuyas cajas hijas ya están todas pagadas.
// Necesario porque las órdenes a veces incluyen las hijas (o ids mezclados) y el
// master quedaba 'pending' aunque el pago cubrió toda la guía.
export const markMastersPaidIfChildrenPaid = async (packageIds: number[]): Promise<void> => {
    if (!Array.isArray(packageIds) || packageIds.length === 0) return;
    await pool.query(`
        UPDATE packages m SET
            payment_status = 'paid',
            client_paid = TRUE,
            saldo_pendiente = 0,
            client_paid_at = COALESCE(m.client_paid_at, NOW())
        WHERE m.is_master = TRUE
          AND COALESCE(m.payment_status, '') <> 'paid'
          AND (
                m.id = ANY($1)
                OR m.id IN (SELECT master_id FROM packages WHERE id = ANY($1) AND master_id IS NOT NULL)
              )
          AND EXISTS (SELECT 1 FROM packages c WHERE c.master_id = m.id)
          AND NOT EXISTS (
                SELECT 1 FROM packages c
                 WHERE c.master_id = m.id AND COALESCE(c.payment_status, '') <> 'paid'
              )
    `, [packageIds]);
};

// Verificar si alguno de los paquetes ya está en una orden de pago pendiente
const checkDuplicatePackagesInOrders = async (packageIds: number[], userId: number): Promise<{ hasDuplicates: boolean; duplicates: { packageId: number; reference: string; tracking?: string }[] }> => {
    // 1) Auto-cancelar órdenes pendientes "huérfanas" (>30 min sin completarse)
    //    que estorban para ESTA compra. El propósito siempre fue que un intento
    //    abandonado no bloqueara el pago DE LOS MISMOS PAQUETES, pero la
    //    consulta no lo decía: cancelaba TODA orden pendiente del usuario,
    //    compartiera cajas o no.
    //
    //    TKT-2026-3076 (tarea 796). Joaquín González (S3128) lleva desde el
    //    28-sep intentando pagar las mismas 27 cajas: generó la referencia tres
    //    veces y las tres murieron. 5 de sus órdenes canceladas no compartían
    //    NI UNA caja con ninguna orden posterior — se mataron solas porque creó
    //    otra cosa media hora después. Es literalmente lo que reportó: "la
    //    referencia anterior está vencida" y "se me desaparecen las órdenes".
    //
    //    Y el daño no se queda en la molestia: el cliente transfiere citando la
    //    referencia, y cuando el depósito llega la orden ya no existe. Hay 11
    //    depósitos de 5 clientes por $72,620.23 en el banco, por el monto
    //    exacto de su orden, que nadie pudo aplicar por esto. Por eso tampoco
    //    se cancela una orden a la que YA le llegó el dinero.
    try {
        const canceladas = await pool.query(`
            UPDATE pobox_payments pp
            SET status = 'cancelled'
            WHERE pp.user_id = $1
              AND pp.status IN ('pending', 'pending_payment')
              -- La ventana depende de si el cliente puede terminar SIN SALIR
              -- del sistema. Con tarjeta o PayPal se paga en la misma sesión y
              -- media hora sobra. Con transferencia o efectivo hay que ir al
              -- banco o a un mostrador, y media hora no alcanza ni de cerca:
              -- de 533 comprobantes de esos métodos, 256 —el 48%— llegaron
              -- DESPUÉS de los 30 minutos, con p95 de 41.6 h en transferencia
              -- y 91 h en efectivo. Pasando de 48 h solo quedan 38.
              --
              -- TKT-2026-3081 (tarea 802), el asesor de S3128 con las palabras
              -- exactas del problema: "en los casos que demoran 2 días o más en
              -- subir comprobante, la orden desaparece de su panel y requieren
              -- volver a generar orden, y por consecuencia se genera
              -- discrepancia en la referencia del comprobante y la de la orden".
              -- El candado de traslape de la tarea 796 no cubría esto: cuando
              -- vuelve a generar la orden de LAS MISMAS cajas, sí hay traslape
              -- y la vieja moría igual. De sus 63 canceladas, ese candado salvó
              -- 5; estas 72 horas son para las otras.
              --
              -- Lo que pasa ahora si insiste antes de las 72 h no es que se le
              -- borre nada: el chequeo de duplicados le responde con la
              -- referencia que ya tiene ("Cancela o paga esa orden primero"),
              -- que es justo la que le dio a su banco. Y si de verdad la quiere
              -- tirar, el botón de cancelar sigue ahí.
              AND pp.created_at < NOW() - (CASE
                    WHEN COALESCE(pp.payment_method, '') IN ('paypal', 'openpay_card', 'card', 'wallet')
                      THEN INTERVAL '30 minutes'
                    ELSE INTERVAL '72 hours'
                  END)
              -- Solo las que de verdad estorban: las que comparten alguna caja
              -- con la orden que se está creando.
              AND EXISTS (
                    SELECT 1
                      FROM jsonb_array_elements_text(COALESCE(pp.package_ids, '[]'::jsonb)) AS pid
                     WHERE pid ~ '^[0-9]+$' AND pid::int = ANY($2::int[])
                  )
              -- Nunca una cuya referencia ya aparezca en un abono del banco: ese
              -- dinero ya se transfirió contra ella y matarla lo deja huérfano.
              AND NOT EXISTS (
                    SELECT 1 FROM bank_statement_entries b
                     WHERE COALESCE(pp.payment_reference, '') <> ''
                       AND COALESCE(b.abono, 0) > 0
                       AND (b.concepto ILIKE '%' || pp.payment_reference || '%'
                            OR b.referencia ILIKE '%' || pp.payment_reference || '%')
                  )
            RETURNING pp.id
        `, [userId, packageIds]);

        // Sincronizar SOLO las órdenes del asesor de las que acabamos de
        // cancelar. Antes se sincronizaba contra cualquier pobox_payment
        // cancelado del usuario, incluidas las de hace meses.
        const ids = canceladas.rows.map((r: any) => Number(r.id)).filter(Boolean);
        if (ids.length > 0) {
            await pool.query(`
                UPDATE advisor_payment_orders
                SET status = 'cancelado', updated_at = NOW()
                WHERE pobox_payment_id = ANY($1::int[])
                  AND status NOT IN ('cancelado', 'pagado')
            `, [ids]);
        }
    } catch (cleanupErr) {
        console.warn('⚠️ No se pudieron limpiar órdenes pendientes antiguas:', cleanupErr);
    }

    // El match es por package_id exacto (id de la fila de la guía hija).
    // Joineamos con packages/maritime_orders/dhl_shipments para devolver el
    // tracking real al frontend y que el usuario pueda ver cuál paquete
    // específicamente está bloqueado, no una lista de IDs internos.
    const result = await pool.query(`
        SELECT pp.payment_reference, pkg_id::int as package_id,
               COALESCE(p.tracking_internal, mo.ordersn, dh.inbound_tracking) AS tracking
        FROM pobox_payments pp,
             jsonb_array_elements(pp.package_ids) AS pkg_id
        LEFT JOIN packages p ON p.id = pkg_id::int
        LEFT JOIN maritime_orders mo ON mo.id = pkg_id::int
        LEFT JOIN dhl_shipments dh ON dh.id = pkg_id::int
        WHERE pp.user_id = $1
          AND pp.status NOT IN ('cancelled', 'expired', 'paid', 'completed')
          AND pkg_id::int = ANY($2)
    `, [userId, packageIds]);

    const duplicates = result.rows.map((r: any) => ({
        packageId: r.package_id,
        reference: r.payment_reference,
        tracking: r.tracking || undefined,
    }));

    // Guías YA PAGADAS (sin deuda): tampoco se debe generar otra orden para
    // algo que ya se pagó. El chequeo de arriba solo mira órdenes PENDIENTES,
    // así que si la guía se pagó por una orden ya 'completed'/'paid', una
    // segunda orden abandonada quedaba viva como 'pending' y el cliente la veía
    // como por pagar (TKT-2026-4142: una orden PayPal nunca capturada seguía
    // apareciendo tras pagarse el paquete por otra orden). Se excluyen igual que
    // los duplicados y se devuelve la referencia de la orden que SÍ la pagó.
    try {
        const pagadas = await pool.query(`
            SELECT p.id AS package_id, p.tracking_internal AS tracking,
                   (SELECT o.payment_reference FROM pobox_payments o
                     WHERE o.status IN ('paid', 'completed')
                       AND o.package_ids @> to_jsonb(ARRAY[p.id])
                     ORDER BY o.paid_at DESC NULLS LAST LIMIT 1) AS reference
              FROM packages p
             WHERE p.id = ANY($2::int[]) AND p.user_id = $1
               AND COALESCE(p.client_paid, false) = true
               AND COALESCE(p.saldo_pendiente, 0) = 0
               AND COALESCE(p.payment_status::text, '') = 'paid'
        `, [userId, packageIds]);
        for (const r of pagadas.rows) {
            const pid = Number(r.package_id);
            if (duplicates.some((d) => Number(d.packageId) === pid)) continue;
            duplicates.push({ packageId: pid, reference: r.reference || 'orden ya pagada', tracking: r.tracking || undefined });
        }
    } catch (paidErr) {
        console.warn('⚠️ No se pudo revisar guías ya pagadas:', paidErr);
    }

    return { hasDuplicates: duplicates.length > 0, duplicates };
};

// ============================================
// 1. CREAR PAGO PAYPAL PARA POBOX
// ============================================
/**
 * ¿Estos ids son del usuario y en que tabla viven?
 *
 * Un id de orden de pago puede ser de `packages`, de `maritime_orders` o de
 * `dhl_shipments`, y las tres tablas tienen secuencias independientes: el mismo
 * numero existe en mas de una a la vez. Por eso se buscan las tres y se
 * desempata por tabla, prefiriendo packages, que es lo que el frontend arma.
 *
 * Esta regla vivia solo en el alta de ordenes en efectivo. PayPal y la tarjeta
 * revisaban unicamente `packages`, asi que una guia DHL se les caia con
 * "Algunos paquetes no existen o no pertenecen al usuario": el id de la guia
 * existe en dhl_shipments y en packages es otra caja, de otro cliente. Al
 * cliente le negaba el pago de una guia que si era suya y si existia, con un
 * mensaje que decia lo contrario de lo que pasaba (tarea 980).
 */
export async function paquetesDelUsuario(packageIds: number[], userId: number) {
    // El box_id acepta tambien los paquetes legacy: user_id NULL pero el
    // casillero coincide. El panel del cliente ya los muestra asi.
    let userBoxId: string | null = null;
    try {
        const u = await pool.query(`SELECT box_id FROM users WHERE id = $1`, [userId]);
        userBoxId = u.rows[0]?.box_id || null;
    } catch { /* si falla seguimos con solo user_id */ }

    const packagesCheck = await pool.query(
        `SELECT id, tracking_internal, status::text, service_type, assigned_cost_mxn, NULL::text as brand_type, NULL::text as merchandise_type, 'package' as source
         FROM packages
         WHERE id = ANY($1)
           AND (user_id = $2 OR ($3::text IS NOT NULL AND UPPER(COALESCE(box_id, '')) = UPPER($3::text)))
        UNION ALL
        SELECT id, ordersn as tracking_internal, status::text, 'maritime' as service_type, assigned_cost_mxn, brand_type::text, merchandise_type::text, 'maritime' as source
         FROM maritime_orders
         WHERE id = ANY($1)
           AND (user_id = $2 OR ($3::text IS NOT NULL AND UPPER(COALESCE(shipping_mark, '')) = UPPER($3::text)))
        UNION ALL
        SELECT id, inbound_tracking as tracking_internal, status::text, 'AA_DHL' as service_type, total_cost_mxn as assigned_cost_mxn, NULL::text as brand_type, NULL::text as merchandise_type, 'dhl' as source
         FROM dhl_shipments
         -- Guia con proceso especial y costo retenido: no se puede cobrar
         -- hasta que operaciones le asigne el suyo (tarea 573).
         WHERE id = ANY($1)
           AND COALESCE(costo_retenido, FALSE) = FALSE
           AND (user_id = $2 OR ($3::text IS NOT NULL AND UPPER(COALESCE(box_id, '')) = UPPER($3::text)))`,
        [packageIds, userId, userBoxId]
    );

    const sourcePriority: Record<string, number> = { package: 0, dhl: 1, maritime: 2 };
    const porId = new Map<number, any>();
    for (const r of packagesCheck.rows) {
        const id = Number(r.id);
        const existing = porId.get(id);
        if (!existing || (sourcePriority[r.source] ?? 99) < (sourcePriority[existing.source] ?? 99)) {
            porId.set(id, r);
        }
    }
    const faltantes = (packageIds as number[]).filter(id => !porId.has(Number(id)));
    return { rows: Array.from(porId.values()), porId, faltantes };
}

export const createPoboxPaypalPayment = async (req: Request, res: Response): Promise<any> => {
    try {
        // Los costos PO Box están en MXN; el default de moneda debe ser MXN (no USD).
        const { packageIds, userId, totalAmount, currency = 'MXN', requireInvoice, fiscalData } = req.body;

        if (!packageIds || !Array.isArray(packageIds) || packageIds.length === 0) {
            return res.status(400).json({ error: 'packageIds es requerido y debe ser un array' });
        }

        if (!totalAmount || totalAmount <= 0) {
            return res.status(400).json({ error: 'totalAmount es requerido y debe ser mayor a 0' });
        }

        // Si requiere factura, validar datos fiscales
        if (requireInvoice) {
            if (!fiscalData || !fiscalData.razon_social || !fiscalData.rfc || !fiscalData.codigo_postal || !fiscalData.regimen_fiscal) {
                return res.status(400).json({ 
                    error: 'Datos fiscales incompletos',
                    message: 'Para solicitar factura, debes proporcionar: razón social, RFC, código postal y régimen fiscal'
                });
            }
            
            // Guardar/actualizar datos fiscales del usuario
            await pool.query(`
                UPDATE users SET
                    fiscal_razon_social = $1,
                    fiscal_rfc = $2,
                    fiscal_codigo_postal = $3,
                    fiscal_regimen_fiscal = $4,
                    fiscal_uso_cfdi = $5
                WHERE id = $6
            `, [
                fiscalData.razon_social,
                fiscalData.rfc.toUpperCase(),
                fiscalData.codigo_postal,
                fiscalData.regimen_fiscal,
                fiscalData.uso_cfdi || 'G03',
                userId
            ]);
        }

        // Verificar que los paquetes existen y pertenecen al usuario, con la
        // misma regla que el alta en efectivo: packages, marítimo y DHL.
        const revision = await paquetesDelUsuario(packageIds, userId);
        if (revision.faltantes.length > 0) {
            return res.status(400).json({
                error: 'Algunos paquetes no existen o no pertenecen al usuario',
                missing_ids: revision.faltantes,
            });
        }

        // Verificar que ningún paquete esté ya en una orden de pago pendiente
        const dupCheck = await checkDuplicatePackagesInOrders(packageIds, userId);
        if (dupCheck.hasDuplicates) {
            const refs = [...new Set(dupCheck.duplicates.map(d => d.reference))].join(', ');
            return res.status(400).json({ 
                error: 'Paquetes ya en orden de pago',
                message: `Algunos paquetes ya están en otra orden o ya fueron pagados (${refs}). Revisa esa orden antes de volver a pagar.`,
                duplicates: dupCheck.duplicates
            });
        }

        // De que servicio es lo que se esta cobrando.
        //
        // Antes esta orden nacia con service_type = 'POBOX_USA' a fuerza, aunque
        // se estuviera cobrando una guia de DHL o una orden maritima: esta misma
        // pantalla cobra los tres. Con la etiqueta equivocada, al pagar la orden
        // se resolvia el servicio por otro camino, caia en 'aereo' -que tiene los
        // pagos apagados- y el cobro se rechazaba sin decir por que (tarea 1035).
        //
        // revision.rows ya trae de que tabla salio cada cosa, y acotado al dueno,
        // asi que el dato estaba aqui mismo: solo habia que usarlo.
        const serviceTypeDb = (() => {
            const tipos = new Set(
                revision.rows.map((r: any) => {
                    if (r.source === 'dhl') return 'AA_DHL';
                    if (r.source === 'maritime') return 'SEA_CHN_MX';
                    return String(r.service_type || 'POBOX_USA');
                })
            );
            // Una orden con cosas de dos servicios no deberia existir; si pasa,
            // se queda con el primero y queda el aviso en el log.
            if (tipos.size > 1) {
                console.warn('[pobox-paypal] la orden mezcla servicios:', Array.from(tipos).join(', '));
            }
            return Array.from(tipos)[0] || 'POBOX_USA';
        })();
        const servicioCobro = ({
            POBOX_USA: 'po_box',
            AIR_CHN_MX: 'aereo',
            SEA_CHN_MX: 'maritimo',
            AA_DHL: 'dhl_liberacion',
            TDI_EXPRESS: 'terrestre_nacional',
        } as Record<string, any>)[serviceTypeDb] || 'po_box';

        // Servicio apagado en Ajustes del Sistema: no se cobra. Este camino no
        // tenia el candado; el otro si. Ahora que el servicio es el de verdad,
        // aplicarlo aqui deja de ser un riesgo y cierra el hueco.
        {
            const { bloqueadoPorServicio } = await import('./servicioHabilitado');
            if (await bloqueadoPorServicio(res, serviceTypeDb, 'pago PayPal PO Box')) return;
        }

        // 🧮 PO Box: red de flete nacional (tarea 1181). En tarjeta/PayPal el
        // cobro es inmediato, así que NO se sube el monto a escondidas —cobrarle
        // al cliente más de lo que vio su pantalla es peor que el bug—. Si la
        // cuenta del servidor (que ya trae el flete nacional sellado en la guía)
        // es mayor que la del navegador, la cotización venía vieja: se rechaza y
        // se pide recargar.
        try {
            const idsCanon = (packageIds as any[]).map(Number).filter(Boolean);
            if (serviceTypeDb === 'POBOX_USA' && idsCanon.length > 0) {
                const { totalCanonicoDeOrden } = await import('./totalDeOrden');
                const { getUsdToMxnRate } = await import('./customerServiceController');
                const canon = await totalCanonicoDeOrden(pool, idsCanon, null, await getUsdToMxnRate());
                if (canon && canon.total > 0 && canon.total - Number(totalAmount) >= 0.01) {
                    console.warn(`[orden-pago PayPal] pobox: navegador $${Number(totalAmount).toFixed(2)} vs servidor $${canon.total.toFixed(2)}. Cotización vieja, se rechaza.`);
                    return res.status(409).json({
                        error: 'Tu cotización cambió',
                        message: 'El flete nacional de tu envío se actualizó. Recarga la página para ver el total correcto antes de pagar.',
                        serverTotal: canon.total,
                    });
                }
            }
        } catch (e: any) { console.warn('[orden-pago PayPal] no se pudo revisar el total pobox:', e?.message); }

        // Tope de PayPal por transaccion (mismo caso que multiServicePayment):
        // PayPal rechaza los montos grandes con un 422 cripti­co en esta cuenta
        // (ninguna orden > ~$16,800 MXN se ha podido crear). Avisamos claro en
        // vez de dejar que falle el create. Configurable con PAYPAL_MAX_AMOUNT_MXN.
        {
            const PAYPAL_MAX_MXN = Number(process.env.PAYPAL_MAX_AMOUNT_MXN || 20000);
            if (Number(totalAmount) > PAYPAL_MAX_MXN) {
                return res.status(422).json({
                    error: 'PayPal no admite pagos de este monto',
                    message: `PayPal no puede procesar pagos mayores a $${PAYPAL_MAX_MXN.toLocaleString('es-MX')} MXN. `
                        + `Tu total es $${Number(totalAmount).toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN: `
                        + `págalo por transferencia u otro método, o divídelo en pagos más pequeños.`,
                    paypalMaxMxn: PAYPAL_MAX_MXN,
                });
            }
        }

        // Crear registro de pago en base de datos
        const paymentRef = generatePaymentReference('PP');

        const paymentResult = await pool.query(`
            INSERT INTO pobox_payments (
                user_id, package_ids, amount, currency, payment_method,
                payment_reference, status, requiere_factura, service_type, created_at
            ) VALUES ($1, $2, $3, $4, 'paypal', $5, 'pending', $6, $7, CURRENT_TIMESTAMP)
            RETURNING id
        `, [userId, JSON.stringify(packageIds), totalAmount, currency, paymentRef, requireInvoice || false, serviceTypeDb]);

        const paymentId = paymentResult.rows[0].id;

        // El tipo de cambio con el que se cotizo queda sellado en la orden. Sin esto
        // la cotizacion se reimprimia con el TC vigente y el mismo folio cambiaba de
        // numero al cambiar la configuracion (tarea 1086).
        await sellarTcDeLaOrden(pool, paymentId, serviceTypeDb);

        // Obtener credenciales de PayPal desde la BD.
        // Cobra la empresa del servicio que se esta pagando, igual que en el
        // resto de los cobros. Con 'po_box' fijo, una guia de DHL se cobraba
        // con la empresa de PO Box. Si ese servicio no tiene PayPal, la propia
        // funcion cae al primer emisor configurado, como siempre.
        let credentials: PayPalCredentials;
        try {
            credentials = await getPaypalCredentials(servicioCobro);
        } catch (credError: any) {
            console.error('Error obteniendo credenciales PayPal:', credError.message);
            return res.status(500).json({ 
                error: 'PayPal no configurado para este servicio',
                details: credError.message 
            });
        }

        // Obtener token de PayPal
        const token = await getPayPalToken(credentials);

        // URL de API según ambiente
        const paypalApiUrl = getPaypalApiUrl(credentials);

        // Crear orden en PayPal
        const order = await axios.post(
            `${paypalApiUrl}/v2/checkout/orders`,
            {
                intent: 'CAPTURE',
                purchase_units: [{
                    reference_id: paymentRef,
                    amount: {
                        // PO Box se cobra en MXN; forzamos MXN para no cobrar en USD (~18x).
                        currency_code: 'MXN',
                        value: totalAmount.toFixed(2)
                    },
                    description: `PO Box USA - ${packageIds.length} paquete(s)`
                }],
                application_context: {
                    brand_name: 'EntregaX',
                    landing_page: 'LOGIN',
                    user_action: 'PAY_NOW',
                    return_url: 'https://entregax.com/payment/success',
                    cancel_url: 'https://entregax.com/payment/cancel'
                }
            },
            {
                headers: { 
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        // Actualizar registro con paypal_order_id
        await pool.query(
            'UPDATE pobox_payments SET external_order_id = $1 WHERE id = $2',
            [order.data.id, paymentId]
        );

        // Obtener URL de aprobación
        const approveLink = order.data.links.find((link: any) => link.rel === 'approve')?.href;

        if (!approveLink) {
            return res.status(500).json({ error: 'No se pudo obtener el link de pago' });
        }

        console.log(`💳 PO Box PayPal orden creada: ${order.data.id} - $${totalAmount} ${currency}`);

        res.json({ 
            success: true,
            approvalUrl: approveLink,
            paymentId: paymentId,
            orderId: order.data.id,
            reference: paymentRef,
            amount: totalAmount,
            currency: currency
        });

    } catch (error: any) {
        const ppd = error.response?.data;
        const issue = String(ppd?.details?.[0]?.issue || '');
        console.error('Error creando pago PayPal PO Box:', ppd || error.message);
        // Cuenta PayPal restringida por PayPal (PAYEE_ACCOUNT_RESTRICTED → 422):
        // mensaje claro en vez del error críptico (tareas 1223/1249).
        if (error.response?.status === 422 || /RESTRICTED/i.test(issue)) {
            return res.status(422).json({
                error: 'PayPal no disponible',
                message: 'En este momento no se puede pagar este servicio con PayPal. '
                    + 'Págalo por transferencia u otro método, o pídele a tu asesor el dato para transferencia.',
            });
        }
        res.status(500).json({ error: 'No se pudo crear el pago con PayPal. Intenta con otro método.' });
    }
};

// ============================================
// 2. CAPTURAR PAGO PAYPAL PARA POBOX
// ============================================
export const capturePoboxPaypalPayment = async (req: Request, res: Response): Promise<any> => {
    try {
        const { paypalOrderId, paymentId } = req.body;

        if (!paypalOrderId) {
            return res.status(400).json({ error: 'paypalOrderId es requerido' });
        }

        // Idempotencia: si ya capturamos antes esta orden, devolvemos éxito.
        try {
            const already = await pool.query(
                `SELECT id, status, external_transaction_id
                   FROM pobox_payments
                  WHERE external_order_id = $1
                    AND status = 'completed'
                  LIMIT 1`,
                [paypalOrderId]
            );
            if (already.rows.length) {
                console.log(`ℹ️ PO Box PayPal ${paypalOrderId} ya estaba capturada, idempotente.`);
                return res.json({
                    success: true,
                    idempotent: true,
                    transactionId: already.rows[0].external_transaction_id,
                });
            }
        } catch { /* la tabla siempre existe; ignorar */ }

        // Obtener credenciales de PayPal desde la BD (empresa asignada a PO Box)
        let credentials: PayPalCredentials;
        try {
            credentials = await getPaypalCredentials('po_box');
        } catch (credError: any) {
            console.error('Error obteniendo credenciales PayPal:', credError.message);
            return res.status(500).json({
                error: 'PayPal no configurado',
                details: credError.message
            });
        }

        // Obtener token de PayPal
        const token = await getPayPalToken(credentials);
        const paypalApiUrl = getPaypalApiUrl(credentials);

        // Capturar el pago en PayPal — tolerando 422 para inspeccionar el issue
        let capture: any;
        try {
            capture = await axios.post(
                `${paypalApiUrl}/v2/checkout/orders/${paypalOrderId}/capture`,
                {},
                {
                    headers: {
                        'Authorization': `Bearer ${token}`,
                        'Content-Type': 'application/json'
                    }
                }
            );
        } catch (httpErr: any) {
            const check = evaluatePaypalCapture(undefined, httpErr);
            console.error(
                `❌ PO Box PayPal captura HTTP error [${check.rawCode}]: ${check.rawDescription || httpErr.message}`
            );
            // ORDER_ALREADY_CAPTURED → trátalo como éxito idempotente
            if (check.mapped?.action === 'already_paid') {
                return res.json({ success: true, idempotent: true });
            }
            const resp = buildPaypalErrorResponse(check);
            return res.status(resp.status).json(resp.body);
        }

        const check = evaluatePaypalCapture(capture.data);
        console.log(`💰 PO Box PayPal captura: ${check.orderStatus}/${check.captureStatus || 'n/a'}`);

        if (!check.ok) {
            console.error(`❌ PO Box PayPal captura fallida [${check.rawCode}]`);
            const resp = buildPaypalErrorResponse(check);
            return res.status(resp.status).json(resp.body);
        }

        const captureDetails = capture.data.purchase_units[0]?.payments?.captures[0];

        // Obtener el pago de la BD incluyendo requiere_factura
        const paymentResult = await pool.query(
            'SELECT id, user_id, package_ids, amount, requiere_factura, payment_reference FROM pobox_payments WHERE external_order_id = $1',
            [paypalOrderId]
        );

        if (paymentResult.rows.length > 0) {
            const payment = paymentResult.rows[0];

            // Actualizar estado del pago — guard idempotencia: solo si no estaba completed
            const updPay = await pool.query(`
                UPDATE pobox_payments SET
                    status = 'completed',
                    external_transaction_id = $1,
                    paid_at = CURRENT_TIMESTAMP
                WHERE id = $2 AND status <> 'completed'
                RETURNING id
            `, [captureDetails?.id, payment.id]);

            const alreadyCompleted = updPay.rowCount === 0;

            // Actualizar estado de los paquetes
            const packageIds = typeof payment.package_ids === 'string'
                ? JSON.parse(payment.package_ids)
                : payment.package_ids;

            if (!alreadyCompleted) {
                await pool.query(`
                    UPDATE packages SET
                        -- Un peso de diferencia NO es una deuda.
                        --
                        -- El costo de la guia y el monto de la orden se convierten de
                        -- dolares a pesos en momentos distintos, y el redondeo deja
                        -- centavos de sobra: una guia pagada completa quedaba en
                        -- 'parcial' con $0.09 encima y al cliente le aparecia el boton
                        -- de pagar flete sobre un envio que ya habia pagado
                        -- (TKT-2026-3736, tarea 1074). Medido el 21-nov-2026: 7 guias
                        -- de 5 clientes en ese estado, $0.37 en total.
                        --
                        -- La tolerancia era de un centavo; ahora es de un peso, que es
                        -- lo que la casa no va a ir a cobrar.
                        payment_status = CASE WHEN COALESCE(NULLIF(assigned_cost_mxn,0),0) > 0 AND (COALESCE(monto_pagado,0) + $1) < assigned_cost_mxn - 1 THEN 'partial' ELSE 'paid' END,
                        monto_pagado = COALESCE(monto_pagado, 0) + $1,
                        saldo_pendiente = CASE WHEN COALESCE(NULLIF(assigned_cost_mxn,0),0) > 0 THEN CASE WHEN assigned_cost_mxn - (COALESCE(monto_pagado,0) + $1) <= 1 THEN 0 ELSE assigned_cost_mxn - (COALESCE(monto_pagado,0) + $1) END ELSE 0 END,
                        client_paid = CASE WHEN COALESCE(NULLIF(assigned_cost_mxn,0),0) > 0 AND (COALESCE(monto_pagado,0) + $1) < assigned_cost_mxn - 1 THEN FALSE ELSE TRUE END
                    WHERE (id = ANY($2) OR master_id = ANY($2))
                      AND COALESCE(payment_status, '') <> 'paid'
                `, [payment.amount, packageIds]);
                // El pago del cliente NO marca costing_paid (pago a proveedor). Eso se marca
                // únicamente desde el flujo real de pago a proveedor (caja chica / mark-paid).

                // Marcar la guía MASTER como pagada si TODAS sus cajas hijas ya
                // están pagadas. Cubre el caso en que la orden incluía las hijas
                // (o ids mezclados) y el master quedaba 'pending'.
                await markMastersPaidIfChildrenPaid(packageIds).catch(() => {});

                // Si la orden ya tenía un log pendiente con la REFERENCIA (RO-...),
                // marcarlo procesado para que salga de "Pagos Pendientes en Sucursal".
                if (payment.payment_reference) {
                    await pool.query(`
                        UPDATE openpay_webhook_logs
                           SET estatus_procesamiento = 'procesado', processed_at = CURRENT_TIMESTAMP
                         WHERE transaction_id = $1 AND estatus_procesamiento = 'pending_payment'
                    `, [payment.payment_reference]);
                }

                // Registrar en openpay_webhook_logs (idempotente por transaction_id)
                await pool.query(`
                    INSERT INTO openpay_webhook_logs (
                        transaction_id, monto_recibido, monto_neto, concepto,
                        fecha_pago, estatus_procesamiento, user_id, tipo_pago, service_type, payment_method
                    ) VALUES ($1, $2, $2, $3, CURRENT_TIMESTAMP, 'procesado', $4, 'paypal', 'POBOX_USA', 'paypal')
                    ON CONFLICT (transaction_id) WHERE (transaction_id IS NOT NULL AND transaction_id <> '') DO NOTHING
                `, [
                    captureDetails?.id,
                    payment.amount,
                    `Pago PO Box PayPal - ${packageIds.length} paquete(s)`,
                    payment.user_id
                ]);

                console.log(`✅ Paquetes ${packageIds.join(', ')} marcados como pagados`);

                // Generar comisiones para paquetes pagados via PayPal
                generateCommissionsForPackages(packageIds).catch(err =>
                    console.error('Error generando comisiones (PayPal PO Box):', err)
                );

                // 🧾 FACTURACIÓN AUTOMÁTICA si requiere_factura = true
                if (payment.requiere_factura) {
                    console.log(`🧾 Generando factura automática para pago PayPal ${payment.id}...`);
                    try {
                        const invoiceResult = await createInvoice({
                            paymentId: captureDetails?.id || paypalOrderId,
                            paymentType: 'paypal',
                            userId: payment.user_id,
                            amount: parseFloat(payment.amount),
                            currency: 'MXN',
                            paymentMethod: 'paypal',
                            description: `Servicio PO Box USA - ${packageIds.length} paquete(s)`,
                            packageIds: packageIds,
                            serviceType: 'po_box'
                        });

                        if (invoiceResult.success) {
                            await pool.query(`
                                UPDATE pobox_payments SET
                                    facturada = TRUE,
                                    factura_uuid = $1,
                                    factura_created_at = CURRENT_TIMESTAMP
                                WHERE id = $2
                            `, [invoiceResult.uuid, payment.id]);
                            console.log(`✅ Factura generada: ${invoiceResult.uuid}`);
                        } else {
                            await pool.query(`
                                UPDATE pobox_payments SET factura_error = $1 WHERE id = $2
                            `, [invoiceResult.error, payment.id]);
                            console.error(`❌ Error generando factura: ${invoiceResult.error}`);
                        }
                    } catch (invoiceError: any) {
                        console.error(`❌ Excepción generando factura:`, invoiceError.message);
                        await pool.query(`
                            UPDATE pobox_payments SET factura_error = $1 WHERE id = $2
                        `, [invoiceError.message, payment.id]);
                    }
                }
            } else {
                console.log(`ℹ️ PO Box PayPal ${paypalOrderId} fue captured pero el pago ya estaba completed (idempotencia DB).`);
            }
        }

        return res.json({
            success: true,
            status: 'success',
            message: 'Pago completado exitosamente',
            transactionId: captureDetails?.id,
            amount: captureDetails?.amount?.value,
            currency: captureDetails?.amount?.currency_code
        });

    } catch (error: any) {
        console.error('Error capturando pago PayPal:', error.message);
        return res.status(500).json({ error: 'Error al capturar el pago' });
    }
};

// ============================================
// 3. CREAR PAGO OPENPAY (TARJETA) - MULTISUCURSAL
// Usa credenciales de la empresa asignada al servicio po_box
// ============================================
export const createPoboxOpenpayPayment = async (req: Request, res: Response): Promise<any> => {
    try {
        const { packageIds, userId, totalAmount, currency = 'MXN', requireInvoice, fiscalData } = req.body;

        if (!packageIds || !Array.isArray(packageIds) || packageIds.length === 0) {
            return res.status(400).json({ error: 'packageIds es requerido y debe ser un array' });
        }

        if (!totalAmount || totalAmount <= 0) {
            return res.status(400).json({ error: 'totalAmount es requerido y debe ser mayor a 0' });
        }

        // Si requiere factura, validar datos fiscales
        if (requireInvoice) {
            if (!fiscalData || !fiscalData.razon_social || !fiscalData.rfc || !fiscalData.codigo_postal || !fiscalData.regimen_fiscal) {
                return res.status(400).json({ 
                    error: 'Datos fiscales incompletos',
                    message: 'Para solicitar factura, debes proporcionar: razón social, RFC, código postal y régimen fiscal'
                });
            }
            
            // Guardar/actualizar datos fiscales del usuario
            await pool.query(`
                UPDATE users SET
                    fiscal_razon_social = $1,
                    fiscal_rfc = $2,
                    fiscal_codigo_postal = $3,
                    fiscal_regimen_fiscal = $4,
                    fiscal_uso_cfdi = $5
                WHERE id = $6
            `, [
                fiscalData.razon_social,
                fiscalData.rfc.toUpperCase(),
                fiscalData.codigo_postal,
                fiscalData.regimen_fiscal,
                fiscalData.uso_cfdi || 'G03',
                userId
            ]);
        }

        // Verificar que los paquetes existen y pertenecen al usuario, con la
        // misma regla que el alta en efectivo: packages, marítimo y DHL.
        const revision = await paquetesDelUsuario(packageIds, userId);
        if (revision.faltantes.length > 0) {
            return res.status(400).json({
                error: 'Algunos paquetes no existen o no pertenecen al usuario',
                missing_ids: revision.faltantes,
            });
        }

        // Verificar que ningún paquete esté ya en una orden de pago pendiente
        const dupCheck = await checkDuplicatePackagesInOrders(packageIds, userId);
        if (dupCheck.hasDuplicates) {
            const refs = [...new Set(dupCheck.duplicates.map(d => d.reference))].join(', ');
            return res.status(400).json({ 
                error: 'Paquetes ya en orden de pago',
                message: `Algunos paquetes ya están en otra orden o ya fueron pagados (${refs}). Revisa esa orden antes de volver a pagar.`,
                duplicates: dupCheck.duplicates
            });
        }

        // 🧮 PO Box: red de flete nacional (tarea 1181). Cobro con tarjeta es
        // inmediato: no se sube el monto a escondidas. Si la cuenta del servidor
        // (que ya trae el flete nacional sellado en la guía) supera la del
        // navegador, la cotización venía vieja → se rechaza y se pide recargar.
        try {
            const idsCanon = (packageIds as any[]).map(Number).filter(Boolean);
            if (idsCanon.length > 0) {
                const { totalCanonicoDeOrden } = await import('./totalDeOrden');
                const { getUsdToMxnRate } = await import('./customerServiceController');
                const canon = await totalCanonicoDeOrden(pool, idsCanon, null, await getUsdToMxnRate());
                if (canon && canon.total > 0 && canon.total - Number(totalAmount) >= 0.01) {
                    console.warn(`[orden-pago OpenPay] pobox: navegador $${Number(totalAmount).toFixed(2)} vs servidor $${canon.total.toFixed(2)}. Cotización vieja, se rechaza.`);
                    return res.status(409).json({
                        error: 'Tu cotización cambió',
                        message: 'El flete nacional de tu envío se actualizó. Recarga la página para ver el total correcto antes de pagar.',
                        serverTotal: canon.total,
                    });
                }
            }
        } catch (e: any) { console.warn('[orden-pago OpenPay] no se pudo revisar el total pobox:', e?.message); }

        // Obtener datos del usuario
        const userResult = await pool.query(
            'SELECT id, full_name, email, phone FROM users WHERE id = $1',
            [userId]
        );

        if (userResult.rows.length === 0) {
            return res.status(404).json({ error: 'Usuario no encontrado' });
        }

        const user = userResult.rows[0];
        const paymentRef = generatePaymentReference('OP');

        // Obtener credenciales de OpenPay para el servicio po_box (multi-empresa)
        let credentials;
        try {
            credentials = await getOpenpayCredentials('po_box' as ServiceType);
        } catch (credError: any) {
            console.error('Error obteniendo credenciales OpenPay:', credError.message);
            return res.status(500).json({ 
                error: 'OpenPay no configurado para este servicio',
                details: credError.message 
            });
        }

        const openpayBaseUrl = credentials.isSandbox ? OPENPAY_SANDBOX_URL : OPENPAY_PROD_URL;
        // Usar API de charges con redirect en lugar de checkouts
        const openpayUrl = `${openpayBaseUrl}/${credentials.merchantId}/charges`;

        // Crear registro de pago en base de datos
        const paymentResult = await pool.query(`
            INSERT INTO pobox_payments (
                user_id, package_ids, amount, currency, payment_method, 
                payment_reference, status, requiere_factura, service_type, created_at
            ) VALUES ($1, $2, $3, $4, 'openpay_card', $5, 'pending', $6, 'POBOX_USA', CURRENT_TIMESTAMP)
            RETURNING id
        `, [userId, JSON.stringify(packageIds), totalAmount, currency, paymentRef, requireInvoice || false]);

        const paymentId = paymentResult.rows[0].id;

        // El tipo de cambio con el que se cotizo queda sellado en la orden. Sin esto
        // la cotizacion se reimprimia con el TC vigente y el mismo folio cambiaba de
        // numero al cambiar la configuracion (tarea 1086).
        await sellarTcDeLaOrden(pool, paymentId, 'POBOX_USA');

        // Crear cargo con redireccionamiento en OpenPay
        // NOTA: OpenPay no acepta caracteres especiales en description (paréntesis, etc.)
        const packageCount = packageIds.length;
        const cleanDescription = `Pago PO Box USA ${packageCount} ${packageCount === 1 ? 'paquete' : 'paquetes'}`;
        
        // Usar API de charges con confirm: false para redireccionamiento
        const chargeData = {
            method: 'card',
            amount: totalAmount,
            currency: currency,
            description: cleanDescription,
            order_id: paymentRef,
            confirm: false,
            send_email: false,
            redirect_url: `${process.env.API_URL || 'https://api.entregax.com'}/webhooks/pobox/openpay/callback?paymentId=${paymentId}`,
            customer: {
                name: user.full_name?.split(' ')[0] || 'Cliente',
                last_name: user.full_name?.split(' ').slice(1).join(' ') || 'EntregaX',
                email: user.email || `cliente${userId}@entregax.com`,
                phone_number: user.phone?.replace(/\D/g, '').slice(-10) || '0000000000'
            }
        };

        const openpayResponse = await axios.post(openpayUrl, chargeData, {
            auth: {
                username: credentials.privateKey,
                password: ''
            }
        });

        // Actualizar registro con external_order_id (transaction id de OpenPay)
        await pool.query(
            'UPDATE pobox_payments SET external_order_id = $1 WHERE id = $2',
            [openpayResponse.data.id, paymentId]
        );

        // La URL de pago viene en payment_method.url para cargos con redirect
        const paymentUrl = openpayResponse.data.payment_method?.url;
        
        if (!paymentUrl) {
            console.error('OpenPay no devolvió URL de pago:', openpayResponse.data);
            return res.status(500).json({ 
                error: 'OpenPay no devolvió URL de pago',
                details: 'payment_method.url no encontrado en respuesta'
            });
        }

        console.log(`💳 PO Box OpenPay cargo creado: ${openpayResponse.data.id} - $${totalAmount} ${currency}`);
        console.log(`🔗 Payment URL: ${paymentUrl}`);

        res.json({ 
            success: true,
            approvalUrl: paymentUrl,
            paymentId: paymentId,
            transactionId: openpayResponse.data.id,
            reference: paymentRef,
            amount: totalAmount,
            currency: currency
        });

    } catch (error: any) {
        console.error('Error creando pago OpenPay PO Box:', error.response?.data || error.message);
        res.status(500).json({ 
            error: 'Error al crear cargo de pago',
            details: error.response?.data?.description || error.message
        });
    }
};

// ============================================
// 4. CREAR PAGO EN EFECTIVO/TRANSFERENCIA - MULTISUCURSAL
// Genera referencia para pago en sucursal o SPEI
// Si ya existe un pago pendiente para los mismos paquetes, devuelve ese
// ============================================
export const createPoboxCashPayment = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const { packageIds, totalAmount, currency = 'MXN', branchId, requireInvoice, fiscalData } = req.body;
        const userId = req.body.userId || req.user?.userId || req.user?.id;

        // Método: 'cash' (Pago a cuenta, sin factura) o 'transferencia' (permite
        // factura y se clasifica como Transferencia en cobranza). La diferencia
        // operativa con cash es: factura permitida + payment_method distinto.
        const rawMethod = String(req.body.paymentMethod || req.body.method || 'cash').toLowerCase();
        const paymentMethod = rawMethod === 'transferencia' ? 'transferencia' : 'cash';
        // Solo la transferencia permite factura.
        const wantsInvoice = paymentMethod === 'transferencia' && !!requireInvoice;

        if (!packageIds || !Array.isArray(packageIds) || packageIds.length === 0) {
            return res.status(400).json({ error: 'packageIds es requerido y debe ser un array' });
        }

        if (!totalAmount || totalAmount <= 0) {
            return res.status(400).json({ error: 'totalAmount es requerido y debe ser mayor a 0' });
        }

        // Si pidió factura (solo transferencia), validar y guardar datos fiscales
        // del usuario (mismo patrón que el flujo PayPal).
        if (wantsInvoice) {
            if (!fiscalData || !fiscalData.razon_social || !fiscalData.rfc || !fiscalData.codigo_postal || !fiscalData.regimen_fiscal) {
                return res.status(400).json({
                    error: 'Datos fiscales incompletos',
                    message: 'Para solicitar factura, debes proporcionar: razón social, RFC, código postal y régimen fiscal'
                });
            }
            await pool.query(`
                UPDATE users SET
                    fiscal_razon_social = $1,
                    fiscal_rfc = $2,
                    fiscal_codigo_postal = $3,
                    fiscal_regimen_fiscal = $4,
                    fiscal_uso_cfdi = $5
                WHERE id = $6
            `, [
                fiscalData.razon_social,
                String(fiscalData.rfc).toUpperCase(),
                fiscalData.codigo_postal,
                fiscalData.regimen_fiscal,
                fiscalData.uso_cfdi || 'G03',
                userId
            ]);
        }

        // Misma revisión que PayPal y la tarjeta, en un solo lugar.
        const revision = await paquetesDelUsuario(packageIds, userId);
        const checkedRows = revision.rows;
        const dedupedById = revision.porId;

        if (revision.faltantes.length > 0) {
            return res.status(400).json({
                error: 'Algunos paquetes no existen o no pertenecen al usuario',
                missing_ids: revision.faltantes,
            });
        }

        // 🚧 BLOQUEAR pago de órdenes marítimas con mercancía SIN clasificar.
        // Mientras brand_type/merchandise_type esté 'pending', no hay tarifa
        // válida y no se debe cobrar. El staff debe clasificar primero.
        const pendingClassif = checkedRows.filter((r: any) => {
            if (r.source !== 'maritime') return false;
            const b = String(r.brand_type || '').toLowerCase();
            const m = String(r.merchandise_type || '').toLowerCase();
            return b === 'pending' || b === 'pending_classification'
                || (b === '' && (m === 'pending' || m === 'pending_classification'));
        });
        if (pendingClassif.length > 0) {
            return res.status(400).json({
                error: 'Mercancía pendiente de clasificación',
                message: `No se puede cobrar carga sin clasificar. Espera a que el staff clasifique la mercancía (logo / sensible / genérico / startup) para generar la tarifa.`,
                pending_orders: pendingClassif.map((r: any) => ({ id: r.id, tracking: r.tracking_internal })),
            });
        }

        // Determinar el service_type por MAYORÍA dominante de la selección.
        // Antes era "si CUALQUIER paquete es maritime → todo va a SEA_CHN_MX",
        // así que una guía mal clasificada o un id colisionado entre tablas
        // arrastraba toda la orden al lado equivocado (caso real: 200 guías
        // AIR aparecían bajo "Marítimo China" en el dashboard de empresa).
        const serviceCounts: Record<string, number> = { maritime: 0, dhl: 0, air: 0, tdi: 0, pobox: 0 };
        for (const p of checkedRows) {
            const st = String(p.service_type || '').toLowerCase();
            if (p.source === 'maritime' || p.service_type === 'maritime' || p.service_type === 'SEA_CHN_MX' || p.service_type === 'fcl') {
                serviceCounts.maritime!++;
            } else if (st.includes('tdi') || st === 'tdx') {
                // TDI Express / TDX cobra con su propia empresa asignada (no PO Box).
                serviceCounts.tdi!++;
            } else if (p.source === 'dhl' || p.service_type === 'AA_DHL' || p.service_type === 'dhl') {
                serviceCounts.dhl!++;
            } else if (p.service_type === 'AIR_CHN_MX' || p.service_type === 'china_air' || p.service_type === 'aereo') {
                serviceCounts.air!++;
            } else {
                serviceCounts.pobox!++;
            }
        }
        const dominantService = Object.entries(serviceCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'pobox';
        const serviceTypeForConfig =
            dominantService === 'maritime' ? 'SEA_CHN_MX' :
            dominantService === 'tdi' ? 'TDI_EXPRESS' :
            dominantService === 'dhl' ? 'AA_DHL' :
            dominantService === 'air' ? 'AIR_CHN_MX' :
            'POBOX_USA';
        console.log(`💳 [PAY] service_type clasificación:`, serviceCounts, '→', serviceTypeForConfig);

        // Verificar duplicados: paquetes que YA están en otra orden pendiente.
        // Antes esto rechazaba TODA la selección con 400 si algún paquete
        // estaba duplicado. Ahora simplemente filtramos los duplicados de
        // packageIds y procesamos los demás. El frontend recibe en la
        // respuesta excluded_duplicates con tracking + referencia, así el
        // usuario sabe qué se omitió y por qué.
        const dupCheck = await checkDuplicatePackagesInOrders(packageIds, userId);
        const duplicateIds = new Set(dupCheck.duplicates.map(d => Number(d.packageId)));
        const filteredPackageIds: number[] = (packageIds as number[]).filter(
            (id) => !duplicateIds.has(Number(id))
        );

        if (filteredPackageIds.length === 0) {
            const dupRefs = [...new Set(dupCheck.duplicates.map(d => d.reference))];
            return res.status(400).json({
                error: 'Todos los paquetes ya están en otra orden de pago',
                message: `Todos los paquetes seleccionados ya están en otra orden o ya fueron pagados (${dupRefs.join(", ")}). Revisa esa orden antes de volver a pagar.`,
                duplicates: dupCheck.duplicates,
            });
        }

        // DHL multicaja: una guía son varias cajas que se pagan por separado.
        // Si en la selección viene una caja YA PAGADA junto con pendientes (pasa
        // cuando el panel manda las dos cajas de la guía), se quita la pagada y
        // se cobran solo las pendientes. Si no se quita, el candado de doble pago
        // cancela la orden ENTERA al momento de pagarla, dejando sin forma de
        // cobrar la caja pendiente (TKT-2026-4148). La generación del asesor ya
        // hacía esto; faltaba aquí, en el alta por transferencia/efectivo.
        const paidDhlStripped = new Set<number>();
        if (serviceTypeForConfig === 'AA_DHL' && filteredPackageIds.length > 0) {
            try {
                const paidDhl = await pool.query(
                    `SELECT id FROM dhl_shipments
                      WHERE id = ANY($1::int[])
                        AND (paid_at IS NOT NULL OR COALESCE(monto_pagado, 0) > 0)`,
                    [filteredPackageIds]
                );
                for (const r of paidDhl.rows) paidDhlStripped.add(Number(r.id));
                if (paidDhlStripped.size > 0) {
                    const pendientes = filteredPackageIds.filter((id) => !paidDhlStripped.has(Number(id)));
                    if (pendientes.length === 0) {
                        const tkq = await pool.query(
                            `SELECT DISTINCT COALESCE(secondary_tracking, inbound_tracking) AS tk
                               FROM dhl_shipments WHERE id = ANY($1::int[])`, [filteredPackageIds]);
                        return res.status(409).json({
                            error: 'Guías ya pagadas',
                            message: `Estas guías ya están pagadas: ${tkq.rows.map((x: any) => x.tk).filter(Boolean).join(', ')}. No hay nada pendiente por cobrar en esta orden.`,
                        });
                    }
                    console.log(`📦 [PAY ${paymentMethod} DHL] se excluyen ${paidDhlStripped.size} caja(s) ya pagada(s); se cobran ${pendientes.length} pendiente(s)`);
                    filteredPackageIds.length = 0;
                    filteredPackageIds.push(...pendientes);
                }
            } catch (e: any) {
                console.warn('[PAY DHL] no se pudo excluir cajas ya pagadas:', e?.message);
            }
        }

        // Recalculamos totalAmount sumando solo los paquetes que quedan,
        // para no cobrar de más por los que se filtraron. Usamos checkedRows
        // (ya deduplicado por id) para no doble-contar costos de filas
        // colisionadas entre tablas.
        const filteredRows = checkedRows.filter(
            (r: any) => !duplicateIds.has(Number(r.id)) && !paidDhlStripped.has(Number(r.id))
        );
        const recalculatedAmount = filteredRows.reduce(
            (sum: number, r: any) => sum + Number(r.assigned_cost_mxn || 0),
            0
        );
        let finalTotalAmount =
            recalculatedAmount > 0 && (duplicateIds.size > 0 || paidDhlStripped.size > 0)
                ? recalculatedAmount
                : Number(totalAmount);

        // El monto lo calcula el navegador y aquí solo se recalcula cuando hubo
        // duplicados que filtrar. En todo lo demás se acepta lo que llegó, sin
        // contrastarlo contra nada.
        //
        // Se cuela así: si el cliente arma la orden con un master Y sus cajas a
        // la vista, la pantalla suma el master y otra vez sus cajas, pero manda
        // solo el id del master. La orden RO-1719C82D de Oscar Cortez (S186)
        // cobró $1,852.08 cuando debía cobrar $1,153.22: los $698.86 de más son
        // exactamente sus dos cajas de $349.43, el mismo envío contado dos veces
        // (TKT-2026-2955).
        //
        // NO se corrige el monto automáticamente y es a propósito: el flete de
        // última milla no siempre queda grabado en la guía, así que recalcular a
        // ciegas cobraría de MENOS en las órdenes que sí lo traen. Se deja el
        // aviso con los dos números para que se vea y se pueda revisar; corregir
        // a ciegas un cobro es peor que cobrar mal una vez.
        try {
            const idsParaCotejo = filteredPackageIds.map(Number).filter(Boolean);
            if (idsParaCotejo.length > 0 && Number(finalTotalAmount) > 0) {
                const base = await pool.query(
                    `SELECT COALESCE(SUM(COALESCE(saldo_pendiente, assigned_cost_mxn, 0)), 0) AS guias,
                            COALESCE(SUM(COALESCE(gex_total_cost, 0)), 0) AS gex,
                            -- En un pick up la caja no viaja: lo que hay en
                            -- national_shipping_cost es la maniobra de $3 USD
                            -- por caja, que ya viene contada en la guia. Sumarla
                            -- tambien como flete hacia que este cotejo esperara
                            -- justo el doble, y por eso no avisó del cobro
                            -- duplicado que reporto la tarea 984.
                            COALESCE(SUM(CASE
                              WHEN status::text = 'ready_pickup'
                                OR COALESCE(national_carrier, carrier, '') ILIKE '%pick%up%'
                              THEN 0 ELSE COALESCE(national_shipping_cost, 0) END), 0) AS flete
                       FROM packages WHERE id = ANY($1::int[])`, [idsParaCotejo]);
                const b = base.rows[0] || {};
                const esperado = Number(b.guias || 0) + Number(b.gex || 0) + Number(b.flete || 0);
                const sobra = Number(finalTotalAmount) - esperado;
                if (esperado > 0 && sobra > 1) {
                    const hijas = await pool.query(
                        `SELECT COALESCE(SUM(COALESCE(pobox_service_cost, assigned_cost_mxn, 0)), 0) AS suma
                           FROM packages WHERE master_id = ANY($1::int[])`, [idsParaCotejo]);
                    const sumaHijas = Number(hijas.rows[0]?.suma || 0);
                    const pareceDuplicado = sumaHijas > 0 && Math.abs(sobra - sumaHijas) < 1;
                    console.warn(
                        `[orden-pago] ⚠️ user ${userId}: el navegador pidió $${Number(finalTotalAmount).toFixed(2)} ` +
                        `y las guías suman $${esperado.toFixed(2)} (guías ${Number(b.guias).toFixed(2)} + ` +
                        `garantía ${Number(b.gex).toFixed(2)} + flete ${Number(b.flete).toFixed(2)}). ` +
                        `Sobran $${sobra.toFixed(2)}.` +
                        (pareceDuplicado
                            ? ` COINCIDE con la suma de las cajas hijas ($${sumaHijas.toFixed(2)}): es el mismo envío contado dos veces.`
                            : ` Puede ser flete de última milla no grabado en la guía.`) +
                        ` Guías: ${idsParaCotejo.join(', ')}`);
                }
            }
        } catch (e: any) {
            console.warn('[orden-pago] no se pudo cotejar el monto:', e?.message);
        }

        // DHL: el total lo calcula el navegador y una versión vieja le suma la
        // paquetería nacional dos veces. El candado existía solo en el alta de
        // órdenes del asesor, así que por aquí seguían pasando dobles
        // (UW-1110AA0D cobró $19,509.00 en vez de $17,909.00, tarea 440).
        if (String(serviceTypeForConfig) === 'AA_DHL') {
            const { corregirTotalDhlDuplicado } = await import('./orderService');
            const chk = await corregirTotalDhlDuplicado(pool, filteredPackageIds, finalTotalAmount);
            if (chk.corregido) {
                console.warn(`[orden-pago] paquetería DHL duplicada corregida para user ${userId}.`);
                finalTotalAmount = chk.total;
            }

            // 📦 DHL MULTICAJA: la orden cobra la GUÍA COMPLETA pero solo guardaba
            // UNA caja en package_ids. Las hermanas quedaban sin orden que las
            // respaldara y el tablero de comisiones las pintaba como "pendiente
            // de pago" aunque el cliente ya hubiera pagado: al asesor le salían
            // 24 comisiones por cobrar y a Dirección 18 — la diferencia eran
            // justo las cajas huérfanas de dos guías master.
            //
            // 14 órdenes entre el 11 y el 28 de agosto quedaron así, con 21
            // cajas sueltas. El alta de órdenes del asesor ya expandía el grupo;
            // por esta ruta no pasaba (reportado por Neida).
            //
            // El monto NO se toca: ya venía cobrando la guía completa. Lo único
            // que cambia es que la orden diga qué cajas cubrió.
            try {
                const { expandDhlGroupIds } = await import('./dhlGroup');
                // excludePaidSiblings: NO re-agregar la caja hermana YA PAGADA que
                // el strip de arriba acaba de quitar; si vuelve a entrar, el candado
                // de doble pago cancela la orden entera al pagar y la caja pendiente
                // nunca se puede cobrar (TKT-2026-4148).
                const grupo = await expandDhlGroupIds(pool, filteredPackageIds, { excludePaidSiblings: true });
                const nuevos = grupo.filter((id: number) => !filteredPackageIds.includes(id) && !paidDhlStripped.has(Number(id)));
                if (nuevos.length > 0) {
                    filteredPackageIds.push(...nuevos);
                    console.log(`[orden-pago] DHL multicaja: se agregaron ${nuevos.length} caja(s) hermana(s) a la orden (user ${userId}).`);
                }
            } catch (e: any) {
                console.error('[orden-pago] no pude expandir el grupo DHL:', e?.message);
            }

            // 🚚 eVISA en DHL es SIEMPRE prepagado ($400), nunca "Por cobrar"
            // (tarea 1217, orden de CLIENTE UW-78226B2E: 9 guías eVISA collect
            // salieron sin cobrar los $400 de última milla). Última línea de
            // defensa al crear la orden: toda guía DHL+eVISA sin flete sellado y
            // sin pagar se sella a la tarifa del catálogo y el delta se suma al
            // total. La regla vive en sellarEvisaDhlPrepagado (orderService); se
            // corre DESPUÉS de expandir el grupo para cubrir todas las cajas.
            try {
                const { sellarEvisaDhlPrepagado } = await import('./orderService');
                const sello = await sellarEvisaDhlPrepagado(pool, filteredPackageIds);
                if (sello.delta > 0) {
                    finalTotalAmount = Math.round((Number(finalTotalAmount) + sello.delta) * 100) / 100;
                    console.log(`💳 [orden-pago DHL] total +$${sello.delta.toFixed(2)} por eVISA prepagado → $${Number(finalTotalAmount).toFixed(2)} (user ${userId}).`);
                }
            } catch (e: any) {
                console.warn('[orden-pago DHL] no pude sellar eVISA prepagado:', e?.message);
            }
        }

        // ✈️ Aereo sin costear: el total lo arma el servidor, con el TC sellado.
        //
        // El monto sigue llegando del navegador y arriba solo se cotejaba con
        // un aviso en el log; eso se queda asi a proposito, porque el flete de
        // ultima milla no siempre esta grabado en la guia y recalcular a ciegas
        // cobraria de menos.
        //
        // Pero una orden donde TODAS las guias son aereas sin costear no tiene
        // esa duda: su precio es peso cobrable x tarifa USD x el tipo de cambio
        // que se le sello a la guia, y no hay flete ni garantia que se le pueda
        // escapar al servidor. Ahi el navegador solo puede equivocarse, y se
        // equivoco: el 21-nov-2026 dos ordenes de un mismo cliente salieron con
        // un TC escrito a mano en la pantalla (18.50) en vez del pactado,
        // cobrando $782,378.69 y $518,963.11 cuando les tocaban $796,757.54 y
        // $530,464.45 —$25,880.19 de menos— y una ya se pago contra la linea
        // de credito (tarea 1070). Medido sobre 45 dias, son 9 ordenes en total,
        // todas de este caso.
        try {
            const idsCanon = filteredPackageIds.map(Number).filter(Boolean);
            if (idsCanon.length > 0) {
                const q = await pool.query(
                    `SELECT COUNT(*)::int AS n,
                            COUNT(*) FILTER (
                              WHERE service_type = 'AIR_CHN_MX'
                                AND COALESCE(air_sale_price, 0) > 0
                                AND COALESCE(registered_exchange_rate, 0) > 0
                                AND COALESCE(assigned_cost_mxn, 0) = 0)::int AS aereas
                       FROM packages WHERE id = ANY($1::int[])`, [idsCanon]);
                const x = q.rows[0] || {};
                if (Number(x.n) > 0 && Number(x.n) === Number(x.aereas)) {
                    const { totalCanonicoDeOrden } = await import('./totalDeOrden');
                    const { getUsdToMxnRate } = await import('./customerServiceController');
                    const canon = await totalCanonicoDeOrden(pool, idsCanon, null, await getUsdToMxnRate());
                    if (canon && canon.total > 0 && Math.abs(Number(finalTotalAmount) - canon.total) >= 0.01) {
                        console.warn(
                            `[orden-pago] aereo: el navegador pidio $${Number(finalTotalAmount).toFixed(2)} y con el `
                            + `tipo de cambio sellado de las ${canon.guias} guias son $${canon.total.toFixed(2)}. `
                            + 'Se cobra el del servidor.');
                        finalTotalAmount = canon.total;
                    }
                }
            }
        } catch (e: any) {
            console.warn('[orden-pago] no se pudo revisar el total aereo:', e?.message);
        }

        // 🧮 PO Box: la misma red que el aéreo, pero por el FLETE NACIONAL.
        // La cotización la arma el navegador; si trae la página vieja —o la guía
        // llega con national_shipping_cost en 0— sale sin última milla y nadie
        // del lado servidor lo atrapaba (TKT-2026-4076 / tarea 1181). El total
        // canónico ya aplica el piso de $400 para paquetería real, así que si es
        // MAYOR al que pidió el navegador, se cobra el del servidor. Nunca se
        // BAJA: un total mayor pactado a mano se respeta. Solo órdenes 100% PO
        // Box (el canónico devuelve null si hay ids desplazados de DHL/marítimo).
        // El total del servidor lee el flete ya sellado en national_shipping_cost
        // (al asignar Paquete Express queda ahí), así que ve la última milla
        // aunque el navegador traiga la cotización vieja.
        try {
            const idsCanon = filteredPackageIds.map(Number).filter(Boolean);
            if (serviceTypeForConfig === 'POBOX_USA' && idsCanon.length > 0) {
                const { totalCanonicoDeOrden, sellarFleteMasterMultipieza, sellarFleteLocalDeLaOrden } = await import('./totalDeOrden');
                const { getUsdToMxnRate } = await import('./customerServiceController');
                // 🚚 Master multipieza: sellar en el master el flete que ya vive en
                // sus hijas antes de cotizar, para que el escaner y Cajito (que leen
                // la columna del master) coincidan con el total de la orden. Tarea
                // 1218: el flete es de la guia completa, no una porcion por caja.
                await sellarFleteMasterMultipieza(pool, idsCanon);
                // 🚚 Entrega local ($99/caja entregax_pobox, gratis desde 3): el camino
                // del ASESOR ya la sellaba, pero este camino del CLIENTE (app/web) solo
                // sellaba el master y NUNCA el flete local, asi que toda orden PO Box
                // hecha desde la app nacia con el local en $0 y el total canonico —que lee
                // national_shipping_cost tal cual— no lo cobraba (tarea 1236). Se sella aqui
                // igual que el asesor para que el $99 entre al total hacia adelante. No
                // toca guias ya pagadas (el UPDATE lo excluye) ni borra el flete PQTX (salta
                // los carriers sin precio fijo).
                await sellarFleteLocalDeLaOrden(pool, idsCanon);
                const canon = await totalCanonicoDeOrden(pool, idsCanon, null, await getUsdToMxnRate());
                if (canon && canon.total > 0 && canon.total - Number(finalTotalAmount) >= 0.01) {
                    console.warn(
                        `[orden-pago] pobox: el navegador pidio $${Number(finalTotalAmount).toFixed(2)} y la `
                        + `cuenta del servidor (con el flete nacional sellado) son $${canon.total.toFixed(2)}. `
                        + 'Se cobra el del servidor.');
                    finalTotalAmount = canon.total;
                }
            }
        } catch (e: any) {
            console.warn('[orden-pago] no se pudo revisar el total pobox:', e?.message);
        }

        // ✨ Verificar si ya existe un pago pendiente para EXACTAMENTE estos paquetes (post-filtrado)
        const sortedPackageIds = [...filteredPackageIds].sort((a, b) => a - b);
        const existingPayment = await pool.query(`
            SELECT
                pp.id, pp.payment_reference, pp.amount, pp.currency,
                pp.expires_at, pp.created_at, pp.status
            FROM pobox_payments pp
            WHERE pp.user_id = $1
              AND pp.status IN ('pending', 'pending_payment')
              AND pp.payment_method = 'cash'
              AND pp.package_ids::jsonb @> $2::jsonb
              AND pp.package_ids::jsonb <@ $2::jsonb
              AND (pp.expires_at IS NULL OR pp.expires_at > CURRENT_TIMESTAMP)
            ORDER BY pp.created_at DESC
            LIMIT 1
        `, [userId, JSON.stringify(sortedPackageIds)]);

        // (Antes acá rechazábamos toda la orden si había overlap; ahora ya
        // filtramos esos package_ids más arriba y seguimos con los demás.)

        // Si ya existe un pago pendiente válido, devolver ese
        if (existingPayment.rows.length > 0) {
            const existingPay = existingPayment.rows[0];
            console.log(`♻️ Reutilizando pago existente: ${existingPay.payment_reference}`);

            // Obtener información de empresa y sucursal
            const trackings = checkedRows.map(p => p.tracking_internal).join(', ');
            
            // Obtener info bancaria
            let companyInfo: any = null;
            try {
                const companyResult = await pool.query(
                    `SELECT 
                        fe.alias as company_name,
                        fe.business_name as legal_name,
                        fe.bank_name,
                        fe.bank_clabe,
                        fe.bank_account
                     FROM service_company_config scc
                     JOIN fiscal_emitters fe ON scc.emitter_id = fe.id
                     WHERE scc.service_type = $1 AND scc.is_active = TRUE`,[serviceTypeForConfig]
                );
                if (companyResult.rows.length > 0) {
                    companyInfo = companyResult.rows[0];
                }
            } catch (e) {
                console.log('No se encontró config de empresa para', serviceTypeForConfig);
            }

            if (!companyInfo || !companyInfo.bank_clabe) {
                return res.status(500).json({ error: `No hay cuenta bancaria configurada para el servicio ${serviceTypeForConfig}. Configura la empresa emisora en Comisiones → Servicios.` });
            }

            const bankInfo = {
                banco: companyInfo.bank_name,
                clabe: companyInfo.bank_clabe,
                cuenta: companyInfo.bank_account || companyInfo.bank_clabe?.slice(-10) || '',
                beneficiario: companyInfo.legal_name,
                concepto: existingPay.payment_reference
            };

            // Obtener info de sucursal
            let branchInfo;
            try {
                const branchResult = await pool.query(
                    `SELECT name, address, phone, business_hours FROM branches WHERE is_active = TRUE ORDER BY id LIMIT 1`
                );
                branchInfo = branchResult.rows[0];
            } catch (e) {
                branchInfo = null;
            }

            if (!branchInfo) {
                branchInfo = {
                    name: 'CEDIS Monterrey',
                    address: 'Av. Industrial #123, Col. Centro, Monterrey, N.L.',
                    phone: '81 1234 5678',
                    business_hours: 'Lunes a Viernes 9:00 - 18:00, Sábados 9:00 - 14:00'
                };
            }

            return res.json({ 
                success: true,
                reused: true, // Indicar que es un pago reutilizado
                paymentId: existingPay.id,
                reference: existingPay.payment_reference,
                amount: parseFloat(existingPay.amount),
                currency: existingPay.currency,
                expiresAt: existingPay.expires_at,
                trackings: trackings,
                bankInfo: bankInfo,
                branchInfo: {
                    nombre: branchInfo.name,
                    direccion: branchInfo.address,
                    telefono: branchInfo.phone,
                    horario: branchInfo.business_hours
                },
                instructions: {
                    transfer: `1. Realiza la transferencia SPEI por $${parseFloat(existingPay.amount).toFixed(2)} ${existingPay.currency}\n2. Usa como concepto: ${existingPay.payment_reference}\n3. Una vez recibido el pago, tus paquetes serán procesados`,
                    cash: `1. Acude a nuestra sucursal\n2. Proporciona tu referencia: ${existingPay.payment_reference}\n3. Realiza el pago de $${parseFloat(existingPay.amount).toFixed(2)} ${existingPay.currency}\n4. Conserva tu comprobante`
                }
            });
        }

        // No existe pago pendiente, crear uno nuevo
        // Obtener información de la empresa asignada al servicio
        let companyInfo: any = null;
        let empresaId: number | null = null;
        try {
            const companyResult = await pool.query(
                `SELECT 
                    fe.id as empresa_id,
                    fe.alias as company_name,
                    fe.business_name as legal_name,
                    fe.rfc,
                    fe.bank_name,
                    fe.bank_clabe,
                    fe.bank_account
                 FROM service_company_config scc
                 JOIN fiscal_emitters fe ON scc.emitter_id = fe.id
                 WHERE scc.service_type = $1 AND scc.is_active = TRUE`,[serviceTypeForConfig]
            );
            if (companyResult.rows.length > 0) {
                companyInfo = companyResult.rows[0];
                empresaId = companyInfo.empresa_id;
            }
        } catch (e) {
            console.log('No se encontró config de empresa para', serviceTypeForConfig);
        }

        // Prefijo con las iniciales de la empresa. La regla vive en
        // referencePrefixes para que sea LA MISMA que usa el conciliador al
        // reconocerlas: si las dos se separan, se emiten referencias con un
        // prefijo que nadie sabe leer en el estado de cuenta.
        const { prefijoDeEmpresa } = await import('./referencePrefixes');
        const refPrefix = prefijoDeEmpresa(companyInfo?.company_name) || 'EF';
        const paymentRef = generatePaymentReference(refPrefix);

        if (!companyInfo || !companyInfo.bank_clabe) {
            return res.status(500).json({ error: `No hay cuenta bancaria configurada para el servicio ${serviceTypeForConfig}. Configura la empresa emisora en Comisiones → Servicios.` });
        }

        // Crear registro de pago (sin vencimiento para pagos en efectivo/sucursal)
        // Usamos los paquetes filtrados (sin duplicados con otras órdenes
        // pendientes) y el monto recalculado.
        const paymentResult = await pool.query(`
            INSERT INTO pobox_payments (
                user_id, package_ids, amount, currency, payment_method,
                payment_reference, status, requiere_factura, service_type, created_at
            ) VALUES ($1, $2, $3, $4, $6, $5, 'pending_payment', $7, $8,
                      CURRENT_TIMESTAMP)
            RETURNING id
        `, [userId, JSON.stringify(filteredPackageIds), finalTotalAmount, currency, paymentRef, paymentMethod, wantsInvoice, serviceTypeForConfig]);

        const payment = paymentResult.rows[0];

        // El tipo de cambio con el que se cotizo queda sellado en la orden. Sin esto
        // la cotizacion se reimprimia con el TC vigente y el mismo folio cambiaba de
        // numero al cambiar la configuracion (tarea 1086).
        await sellarTcDeLaOrden(pool, payment.id, serviceTypeForConfig);

        // Obtener lista de guías para mostrar (sólo las efectivamente cobradas)
        const trackings = filteredRows.map((p: any) => p.tracking_internal).join(', ');

        // ✨ NUEVO: Crear registro en openpay_webhook_logs como "pending_payment" para el dashboard
        try {
            await pool.query(`
                INSERT INTO openpay_webhook_logs (
                    transaction_id, empresa_id, user_id, monto_recibido, monto_neto,
                    concepto, fecha_pago, estatus_procesamiento, service_type,
                    payment_method, payload_json, branch_id
                ) VALUES (
                    $1, $2, $3, $4, $4,
                    $5, CURRENT_TIMESTAMP, 'pending_payment', $8,
                    $9, $6, $7
                )
            `, [
                paymentRef,
                empresaId,
                userId,
                finalTotalAmount,
                `Pago en espera - ${filteredRows.length} paquete(s): ${trackings}`,
                JSON.stringify({
                    packageIds: filteredPackageIds,
                    payment_id: payment.id,
                    trackings: trackings
                }),
                branchId || null,
                serviceTypeForConfig,
                paymentMethod
            ]);
            console.log(`📝 Registro pendiente creado en dashboard: ${paymentRef} (${paymentMethod})`);
        } catch (logError) {
            console.log('Nota: No se pudo crear log en dashboard', logError);
        }

        console.log(`💵 PO Box Pago en efectivo creado: ${paymentRef} - $${finalTotalAmount} ${currency}`);

        // Información bancaria para transferencia SPEI
        const bankInfo = {
            banco: companyInfo.bank_name,
            clabe: companyInfo.bank_clabe,
            cuenta: companyInfo.bank_account || companyInfo.bank_clabe?.slice(-10) || '',
            beneficiario: companyInfo.legal_name,
            concepto: paymentRef
        };

        // Información de sucursal para pago en efectivo
        let branchInfo;
        try {
            const branchResult = await pool.query(
                `SELECT name, address, phone, business_hours FROM branches WHERE is_active = TRUE ORDER BY id LIMIT 1`
            );
            branchInfo = branchResult.rows[0];
        } catch (e) {
            branchInfo = null;
        }

        if (!branchInfo) {
            branchInfo = {
                name: 'CEDIS Monterrey',
                address: 'Av. Industrial #123, Col. Centro, Monterrey, N.L.',
                phone: '81 1234 5678',
                business_hours: 'Lunes a Viernes 9:00 - 18:00, Sábados 9:00 - 14:00'
            };
        }

        res.json({
            success: true,
            paymentId: payment.id,
            reference: paymentRef,
            amount: finalTotalAmount,
            currency: currency,
            trackings: trackings,
            // Si filtramos algunos paquetes por ya estar en otra orden,
            // los reportamos para que el frontend pueda avisar al usuario.
            excluded_duplicates: dupCheck.duplicates.length > 0 ? dupCheck.duplicates : undefined,
            bankInfo: bankInfo,
            branchInfo: {
                nombre: branchInfo.name,
                direccion: branchInfo.address,
                telefono: branchInfo.phone,
                horario: branchInfo.business_hours
            },
            instructions: {
                transfer: `1. Realiza la transferencia SPEI por $${finalTotalAmount.toFixed(2)} ${currency}\n2. Usa como concepto: ${paymentRef}\n3. Una vez recibido el pago, tus paquetes serán procesados`,
                cash: `1. Acude a nuestra sucursal\n2. Proporciona tu referencia: ${paymentRef}\n3. Realiza el pago de $${finalTotalAmount.toFixed(2)} ${currency}\n4. Conserva tu comprobante`
            }
        });

    } catch (error: any) {
        console.error('Error creando pago en efectivo PO Box:', error.message);
        res.status(500).json({ error: 'Error al generar referencia de pago' });
    }
};

// ============================================
// 5. VERIFICAR ESTADO DE PAGO POBOX
// ============================================
export const getPoboxPaymentStatus = async (req: Request, res: Response): Promise<any> => {
    try {
        const { paymentId } = req.params;

        const result = await pool.query(`
            SELECT 
                p.id, p.user_id, p.package_ids, p.amount, p.currency,
                p.payment_method, p.payment_reference, p.status,
                p.external_order_id, p.external_transaction_id,
                p.created_at, p.paid_at, p.expires_at,
                u.full_name as user_name
            FROM pobox_payments p
            LEFT JOIN users u ON p.user_id = u.id
            WHERE p.id = $1
        `, [paymentId]);

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Pago no encontrado' });
        }

        res.json(result.rows[0]);
    } catch (error) {
        console.error('Error obteniendo estado de pago:', error);
        res.status(500).json({ error: 'Error al obtener estado de pago' });
    }
};

// ============================================
// 6. CONFIRMAR PAGO EN EFECTIVO (ADMIN) - INTEGRADO CON CAJA CHICA
// Registra el pago en caja chica para el dashboard de cobranza
// ============================================
export const confirmPoboxCashPayment = async (req: AuthRequest, res: Response): Promise<any> => {
    const client = await pool.connect();
    
    try {
        const { paymentId, notes } = req.body;
        const adminId = req.user?.id || req.user?.userId;
        const adminName = req.user?.name || 'Admin';

        if (!paymentId) {
            return res.status(400).json({ error: 'paymentId es requerido' });
        }

        await client.query('BEGIN');

        // Obtener el pago
        const paymentResult = await client.query(
            `SELECT id, user_id, package_ids, amount, status, payment_reference, service_type
             FROM pobox_payments WHERE id = $1`,
            [paymentId]
        );

        if (paymentResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Pago no encontrado' });
        }

        const payment = paymentResult.rows[0];

        if (payment.status === 'completed') {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Este pago ya fue confirmado' });
        }

        // Obtener nombre del cliente
        const clientResult = await client.query(
            'SELECT full_name FROM users WHERE id = $1',
            [payment.user_id]
        );
        const clientName = clientResult.rows[0]?.full_name || 'Cliente';

        // Calcular saldo actual de caja
        const saldoResult = await client.query(`
            SELECT COALESCE(SUM(CASE WHEN tipo = 'ingreso' THEN monto ELSE -monto END), 0) as saldo
            FROM caja_chica_transacciones
        `);
        const saldoAnterior = parseFloat(saldoResult.rows[0].saldo);
        const nuevoSaldo = saldoAnterior + parseFloat(payment.amount);

        // Registrar en caja chica
        const cajaResult = await client.query(`
            INSERT INTO caja_chica_transacciones 
                (tipo, monto, concepto, cliente_id, admin_id, admin_name, 
                 saldo_despues_movimiento, categoria, notas)
            VALUES ('ingreso', $1, $2, $3, $4, $5, $6, 'cobro_guias', $7)
            RETURNING id
        `, [
            payment.amount,
            `Pago PO Box USA - ${payment.payment_reference} - ${clientName}`,
            payment.user_id,
            adminId,
            adminName,
            nuevoSaldo,
            notes || null
        ]);

        const cajaTransaccionId = cajaResult.rows[0].id;

        // Actualizar estado del pago
        await client.query(`
            UPDATE pobox_payments SET 
                status = 'completed',
                paid_at = CURRENT_TIMESTAMP,
                confirmed_by = $1,
                confirmation_notes = $2
            WHERE id = $3
        `, [adminId, notes, paymentId]);

        // Resolver el SERVICIO real de cada id. Los ids de pobox_payments.package_ids
        // COLISIONAN entre tablas (packages / dhl_shipments / maritime_orders). Si el
        // pago está ligado a una orden de asesor, sus package_uids traen el prefijo
        // autoritativo (PKG-/DHL-/MAR-). Antes se asumía siempre 'packages', por lo que
        // los pagos DHL/marítimos marcaban un PO Box ajeno (colisión) y NO aplicaban a
        // la guía real (bug de la orden UW-480474B1).
        const packageIds: number[] = (typeof payment.package_ids === 'string'
            ? JSON.parse(payment.package_ids)
            : (payment.package_ids || [])).map((x: any) => parseInt(String(x), 10)).filter((n: number) => Number.isFinite(n));

        const apoRes = await client.query(
            `SELECT package_uids FROM advisor_payment_orders WHERE pobox_payment_id = $1 LIMIT 1`,
            [paymentId]
        );
        let pkgIds: number[] = [];
        let dhlIds: number[] = [];
        let marIds: number[] = [];
        const rawUids = apoRes.rows[0]?.package_uids;
        const uidArr: string[] = Array.isArray(rawUids)
            ? rawUids
            : (typeof rawUids === 'string' ? JSON.parse(rawUids) : []);
        if (uidArr.length > 0) {
            for (const uid of uidArr) {
                const [prefix, idStr] = String(uid).split('-');
                const numId = parseInt(idStr ?? '', 10);
                if (!Number.isFinite(numId)) continue;
                if (prefix === 'DHL') dhlIds.push(numId);
                else if (prefix === 'MAR') marIds.push(numId);
                else pkgIds.push(numId);
            }
        } else {
            // Sin orden de asesor gemela: NO asumir 'packages'. Los ids COLISIONAN
            // entre tablas, así que se enruta por el service_type de la propia orden
            // (igual que hacen los demás caminos de pago: interno, crédito, wallet).
            // Antes se asumía siempre packages y un pago en efectivo de una orden DHL
            // marcaba cajas de OTRO cliente en packages (colisión) y dejaba la guía DHL
            // real sin pagar — era justo el bug de UW-1852F351 (TKT-2026-3915, tarea 1134).
            const st = String(payment.service_type || '').toUpperCase();
            if (st === 'AA_DHL' || st === 'DHL') dhlIds = packageIds;
            else if (st === 'SEA_CHN_MX' || st === 'MARITIME') marIds = packageIds;
            else pkgIds = packageIds;
        }

        // DHL: el master agrupa varias cajas por secondary_tracking; marcar TODAS las
        // que compartan el mismo secondary_tracking (la orden solo referencia una).
        if (dhlIds.length > 0) {
            const sib = await client.query(
                `SELECT id FROM dhl_shipments
                  WHERE id = ANY($1::int[])
                     OR secondary_tracking IN (
                         SELECT secondary_tracking FROM dhl_shipments
                          WHERE id = ANY($1::int[]) AND COALESCE(secondary_tracking,'') <> ''
                     )`,
                [dhlIds]
            );
            dhlIds = sib.rows.map((r: any) => Number(r.id));
        }

        // packages (PO Box / aéreo / TDI)
        for (const pkgId of pkgIds) {
            const pkgResult = await client.query(
                'SELECT COALESCE(saldo_pendiente, assigned_cost_mxn) as saldo FROM packages WHERE id = $1',
                [pkgId]
            );
            if (pkgResult.rows.length > 0) {
                const montoAplicado = parseFloat(pkgResult.rows[0].saldo) || 0;
                await client.query(
                    `INSERT INTO caja_chica_aplicacion_pagos (transaccion_id, package_id, monto_aplicado) VALUES ($1, $2, $3)`,
                    [cajaTransaccionId, pkgId, montoAplicado]
                ).catch(() => {});
                // payment_status/saldo/client_paid cascadean a hijos. El pago del cliente
                // NO marca costing_paid / pago a proveedor.
                await client.query(`
                    UPDATE packages SET
                        payment_status = 'paid', monto_pagado = assigned_cost_mxn,
                        saldo_pendiente = 0, client_paid = TRUE,
                        -- COALESCE y no NOW() a secas: si ya traia fecha, manda la
                        -- primera. Sin este sello la guia queda "pagada" sin cuando,
                        -- y el reporte de demoras de PO Box no la puede medir
                        -- (CJD-2026-0033: 641 de 2,417 guias sin fecha de pago).
                        client_paid_at = COALESCE(client_paid_at, NOW())
                    WHERE id = $1 OR master_id = $1
                `, [pkgId]);
            }
        }
        // dhl_shipments: expandir a TODAS las cajas del envío (multicaja). onlyUnpaid
        // para no re-sellar una caja hermana ya pagada antes (ej. la "1 de 2" que
        // salió el día previo): solo se marcan las pendientes de esta orden.
        if (dhlIds.length > 0) {
            await markDhlGroupPaid(client, dhlIds, { onlyUnpaid: true }).catch(() => {});
        }
        // maritime_orders
        if (marIds.length > 0) {
            await client.query(
                `UPDATE maritime_orders SET payment_status='paid', client_paid_at=CURRENT_TIMESTAMP WHERE id = ANY($1::int[])`,
                [marIds]
            ).catch(() => {});
        }

        // Sincronizar la orden de asesor ligada a 'pagado' (antes quedaba 'pendiente').
        await client.query(
            `UPDATE advisor_payment_orders SET status='pagado', updated_at=NOW() WHERE pobox_payment_id = $1 AND status <> 'cancelado'`,
            [paymentId]
        ).catch(() => {});

        await client.query('COMMIT');

        // Comisiones: ids reales (packages + DHL + marítimo). El generador ya enruta
        // PKG -> DHL -> MAR internamente por id.
        generateCommissionsForPackages([...pkgIds, ...dhlIds, ...marIds]).catch(err =>
            console.error('Error generando comisiones (efectivo):', err)
        );

        console.log(`✅ Pago en efectivo ${paymentId} confirmado por ${adminName} - Registrado en caja chica`);

        res.json({ 
            success: true, 
            message: 'Pago confirmado exitosamente',
            packageIds: packageIds,
            cajaTransaccionId: cajaTransaccionId,
            nuevoSaldoCaja: nuevoSaldo
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error confirmando pago en efectivo:', error);
        res.status(500).json({ error: 'Error al confirmar pago' });
    } finally {
        client.release();
    }
};

// ============================================
// Facturación de una Orden de Pago por TRANSFERENCIA al confirmarse en cobranza.
// Pago a cuenta (efectivo) no factura; transferencia sí, si requiere_factura.
// Idempotente: si ya está facturada o no requiere factura, no hace nada.
// Forma de pago SAT '03' (transferencia electrónica de fondos).
// ============================================
export const generateInvoiceForPoboxPaymentByRef = async (paymentReference: string): Promise<void> => {
    try {
        const ref = String(paymentReference || '').toUpperCase().trim();
        if (!ref) return;
        const r = await pool.query(
            `SELECT id, user_id, package_ids, amount, currency, payment_method,
                    requiere_factura, facturada
               FROM pobox_payments WHERE payment_reference = $1`,
            [ref]
        );
        const payment = r.rows[0];
        if (!payment) return;
        // Transferencia, o crédito ya pagado con dinero (se factura hasta el pago,
        // nunca antes). En ambos casos solo si el cliente pidió factura.
        if (payment.payment_method !== 'transferencia' && payment.payment_method !== 'credit') return;
        if (!payment.requiere_factura || payment.facturada) return;

        // Una sola ruta con las reglas de la tarea 581 (conciliada con el banco,
        // mes en curso, una factura por pago). Antes esta función timbraba el
        // TOTAL de la orden al aprobar el comprobante, sin esperar el depósito.
        const { autoInvoicePoboxPayment } = await import('./fiscalController');
        await autoInvoicePoboxPayment(Number(payment.id));
        return;
    } catch (e: any) {
        console.error('❌ [TRANSFERENCIA] Excepción generando factura:', e.message);
        try {
            await pool.query(
                `UPDATE pobox_payments SET factura_error = $1 WHERE payment_reference = $2`,
                [e.message, String(paymentReference).toUpperCase().trim()]
            );
        } catch { /* noop */ }
    }
};

// ============================================
// 7. WEBHOOK OPENPAY PARA POBOX - MULTISUCURSAL
// Procesa notificaciones de pago de tarjeta y SPEI
// Registra en openpay_webhook_logs para el dashboard
// Genera factura automática si requiere_factura = true
// ============================================
export const handlePoboxOpenpayWebhook = async (req: Request, res: Response): Promise<any> => {
    try {
        const event = req.body;

        console.log('📬 Webhook OpenPay PO Box recibido:', event.type);

        if (event.type === 'charge.succeeded' || event.type === 'spei.received') {
            const orderId = event.transaction?.order_id;
            const transactionId = event.transaction?.id;
            const amount = parseFloat(event.transaction?.amount || 0);
            
            // Comisión de OpenPay (aprox 2.9% + IVA para tarjeta, menor para SPEI)
            const comisionRate = event.type === 'spei.received' ? 0.01 : 0.0336;
            const montoNeto = amount * (1 - comisionRate);

            if (orderId) {
                // Buscar el pago por referencia incluyendo campo requiere_factura
                const paymentResult = await pool.query(
                    'SELECT id, user_id, package_ids, amount, requiere_factura FROM pobox_payments WHERE payment_reference = $1',
                    [orderId]
                );

                if (paymentResult.rows.length > 0) {
                    const payment = paymentResult.rows[0];

                    // Actualizar estado del pago
                    await pool.query(`
                        UPDATE pobox_payments SET 
                            status = 'completed',
                            external_transaction_id = $1,
                            paid_at = CURRENT_TIMESTAMP
                        WHERE id = $2
                    `, [transactionId, payment.id]);

                    // Actualizar paquetes
                    const packageIds = typeof payment.package_ids === 'string' 
                        ? JSON.parse(payment.package_ids) 
                        : payment.package_ids;

                    await pool.query(`
                        UPDATE packages SET
                            payment_status = CASE WHEN COALESCE(NULLIF(assigned_cost_mxn,0),0) > 0 AND (COALESCE(monto_pagado,0) + $1) < assigned_cost_mxn - 1 THEN 'partial' ELSE 'paid' END,
                            monto_pagado = COALESCE(monto_pagado, 0) + $1,
                            saldo_pendiente = CASE WHEN COALESCE(NULLIF(assigned_cost_mxn,0),0) > 0 THEN CASE WHEN assigned_cost_mxn - (COALESCE(monto_pagado,0) + $1) <= 1 THEN 0 ELSE assigned_cost_mxn - (COALESCE(monto_pagado,0) + $1) END ELSE 0 END,
                            client_paid = CASE WHEN COALESCE(NULLIF(assigned_cost_mxn,0),0) > 0 AND (COALESCE(monto_pagado,0) + $1) < assigned_cost_mxn - 1 THEN FALSE ELSE TRUE END
                        WHERE id = ANY($2) OR master_id = ANY($2)
                    `, [payment.amount, packageIds]);

                    // Registrar en openpay_webhook_logs para el dashboard de cobranza
                    await pool.query(`
                        INSERT INTO openpay_webhook_logs (
                            transaction_id, monto_recibido, monto_neto, concepto,
                            fecha_pago, estatus_procesamiento, user_id, tipo_pago, service_type
                        ) VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, 'procesado', $5, $6, 'POBOX_USA')
                    `, [
                        transactionId,
                        amount,
                        montoNeto,
                        `Pago PO Box ${event.type === 'spei.received' ? 'SPEI' : 'Tarjeta'} - ${packageIds.length} paquete(s)`,
                        payment.user_id,
                        event.type === 'spei.received' ? 'spei' : 'tarjeta'
                    ]);

                    console.log(`✅ Pago OpenPay ${orderId} completado vía webhook - $${amount} MXN`);

                    // Generar comisiones para paquetes pagados via OpenPay
                    generateCommissionsForPackages(packageIds).catch(err =>
                        console.error('Error generando comisiones (OpenPay PO Box):', err)
                    );

                    // 🧾 FACTURACIÓN AUTOMÁTICA si requiere_factura = true
                    if (payment.requiere_factura) {
                        console.log(`🧾 Generando factura automática para pago ${payment.id}...`);
                        try {
                            const invoiceResult = await createInvoice({
                                paymentId: transactionId,
                                paymentType: 'openpay',
                                userId: payment.user_id,
                                amount: amount,
                                currency: 'MXN',
                                paymentMethod: event.type === 'spei.received' ? 'spei' : 'card',
                                description: `Servicio PO Box USA - ${packageIds.length} paquete(s)`,
                                packageIds: packageIds,
                                serviceType: 'po_box'
                            });

                            if (invoiceResult.success) {
                                // Actualizar el registro de pago con datos de factura
                                await pool.query(`
                                    UPDATE pobox_payments SET
                                        facturada = TRUE,
                                        factura_uuid = $1,
                                        factura_created_at = CURRENT_TIMESTAMP
                                    WHERE id = $2
                                `, [invoiceResult.uuid, payment.id]);
                                
                                console.log(`✅ Factura generada: ${invoiceResult.uuid}`);
                            } else {
                                // Guardar error para reintento posterior
                                await pool.query(`
                                    UPDATE pobox_payments SET
                                        factura_error = $1
                                    WHERE id = $2
                                `, [invoiceResult.error, payment.id]);
                                
                                console.error(`❌ Error generando factura: ${invoiceResult.error}`);
                            }
                        } catch (invoiceError: any) {
                            console.error(`❌ Excepción generando factura:`, invoiceError.message);
                            await pool.query(`
                                UPDATE pobox_payments SET factura_error = $1 WHERE id = $2
                            `, [invoiceError.message, payment.id]);
                        }
                    }
                }
            }
        }

        res.json({ received: true });
    } catch (error) {
        console.error('Error procesando webhook OpenPay PO Box:', error);
        res.status(500).json({ error: 'Error procesando webhook' });
    }
};

// ============================================
// 7.5 CALLBACK OPENPAY PARA POBOX
// Redirige al usuario después del pago en WebView
// ============================================
export const handlePoboxOpenpayCallback = async (req: Request, res: Response): Promise<any> => {
    try {
        const { paymentId, id: transactionId } = req.query;
        
        console.log(`📱 Callback OpenPay PO Box - paymentId: ${paymentId}, transactionId: ${transactionId}`);
        
        if (paymentId) {
            // Verificar estado del pago
            const paymentResult = await pool.query(
                'SELECT id, status, amount, payment_reference FROM pobox_payments WHERE id = $1',
                [paymentId]
            );
            
            if (paymentResult.rows.length > 0) {
                const payment = paymentResult.rows[0];
                
                // Si el pago ya fue completado por el webhook, redirigir a éxito
                if (payment.status === 'completed') {
                    return res.redirect(`entregax://payment/success?paymentId=${paymentId}&amount=${payment.amount}`);
                }
                
                // Si no, marcar como pendiente de verificación y redirigir
                // El webhook debería procesarlo pronto
                return res.redirect(`entregax://payment/pending?paymentId=${paymentId}&ref=${payment.payment_reference}`);
            }
        }
        
        // Página HTML de confirmación como fallback (para WebView que no maneja deeplinks)
        res.send(`
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Pago Procesado - EntregaX</title>
                <style>
                    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; text-align: center; padding: 40px 20px; background: #f5f5f5; }
                    .container { max-width: 400px; margin: 0 auto; background: white; padding: 30px; border-radius: 16px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
                    .icon { font-size: 64px; margin-bottom: 20px; }
                    h1 { color: #333; font-size: 24px; margin-bottom: 10px; }
                    p { color: #666; font-size: 16px; line-height: 1.5; }
                    .btn { display: inline-block; margin-top: 20px; padding: 14px 28px; background: #F05A28; color: white; text-decoration: none; border-radius: 8px; font-weight: 600; }
                </style>
            </head>
            <body>
                <div class="container">
                    <div class="icon">✅</div>
                    <h1>Pago Procesado</h1>
                    <p>Tu pago está siendo verificado. Regresa a la app para ver el estado actualizado.</p>
                    <a href="entregax://home" class="btn">Volver a la App</a>
                </div>
            </body>
            </html>
        `);
    } catch (error) {
        console.error('Error en callback OpenPay PO Box:', error);
        res.send(`
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Error - EntregaX</title>
                <style>
                    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; text-align: center; padding: 40px 20px; background: #f5f5f5; }
                    .container { max-width: 400px; margin: 0 auto; background: white; padding: 30px; border-radius: 16px; }
                    .icon { font-size: 64px; margin-bottom: 20px; }
                    h1 { color: #333; font-size: 24px; }
                    .btn { display: inline-block; margin-top: 20px; padding: 14px 28px; background: #F05A28; color: white; text-decoration: none; border-radius: 8px; }
                </style>
            </head>
            <body>
                <div class="container">
                    <div class="icon">⚠️</div>
                    <h1>Procesando...</h1>
                    <p>Tu pago está siendo procesado. Regresa a la app para verificar.</p>
                    <a href="entregax://home" class="btn">Volver a la App</a>
                </div>
            </body>
            </html>
        `);
    }
};

// ============================================
// 8. LISTAR PAGOS PENDIENTES POBOX (ADMIN)
// Para el panel de cuentas por cobrar
// ============================================
export const getPoboxPendingPayments = async (req: Request, res: Response): Promise<any> => {
    try {
        const { status, userId, dateFrom, dateTo } = req.query;

        let whereClause = "WHERE p.status IN ('pending', 'pending_payment')";
        const params: any[] = [];
        let paramIndex = 1;

        if (userId) {
            whereClause += ` AND p.user_id = $${paramIndex++}`;
            params.push(userId);
        }

        if (dateFrom) {
            whereClause += ` AND p.created_at >= $${paramIndex++}`;
            params.push(dateFrom);
        }

        if (dateTo) {
            whereClause += ` AND p.created_at <= $${paramIndex++}`;
            params.push(dateTo + ' 23:59:59');
        }

        const result = await pool.query(`
            SELECT 
                p.id,
                p.user_id,
                u.full_name as user_name,
                u.email as user_email,
                p.package_ids,
                p.amount,
                p.currency,
                p.payment_method,
                p.payment_reference,
                p.status,
                p.created_at,
                p.expires_at,
                -- Lo abonado y lo que falta. Sin esto el panel del cliente
                -- pintaba una orden a medias como "Procesando", igual que una
                -- ya cubierta: el cliente creía que había pagado todo.
                COALESCE(p.voucher_total, 0) AS voucher_total,
                COALESCE(p.wallet_applied, 0) AS wallet_applied,
                COALESCE(p.credit_applied, 0) AS credit_applied,
                GREATEST(0, p.amount
                    - COALESCE(p.voucher_total, 0)
                    - COALESCE(p.wallet_applied, 0)
                    - COALESCE(p.credit_applied, 0)) AS saldo_pendiente
            FROM pobox_payments p
            LEFT JOIN users u ON p.user_id = u.id
            ${whereClause}
            ORDER BY p.created_at DESC
            LIMIT 100
        `, params);

        // Calcular totales
        const totals = await pool.query(`
            SELECT 
                COUNT(*) as total_pendientes,
                COALESCE(SUM(amount), 0) as monto_total_pendiente
            FROM pobox_payments
            ${whereClause}
        `, params);

        res.json({
            success: true,
            payments: result.rows,
            totals: totals.rows[0]
        });
    } catch (error) {
        console.error('Error obteniendo pagos pendientes PO Box:', error);
        res.status(500).json({ error: 'Error al obtener pagos pendientes' });
    }
};

// ============================================
// 9. HISTORIAL DE PAGOS POBOX (CLIENTE)
// Para la app móvil
// ============================================
/**
 * Lo que se le cobra por una guía DHL: importación (que ya trae el impuesto de
 * aduana) más la paquetería nacional. Mismo criterio que el detalle del asesor.
 * `total_cost_mxn` no sirve como cobro: en unas guías incluye la paquetería y
 * en otras no, y `saldo_pendiente` queda en 0 cuando ya se pagó — por eso el
 * PDF del cliente imprimía las guías en $0.00 (tarea 282).
 */
const montoGuiaDhl = (d: any): number => {
    const imp = Number(d?.import_cost_mxn) || 0;
    const usdTc = (Number(d?.import_cost_usd) || 0) * (Number(d?.exchange_rate) || 0);
    const base = imp > 0
        ? imp
        : (usdTc > 0 ? usdTc + (Number(d?.import_tax_mxn) || 0) : (Number(d?.total_cost_mxn) || Number(d?.saldo_pendiente) || 0));
    return Math.round((base + (Number(d?.national_cost_mxn) || 0)) * 100) / 100;
};

export const getPoboxPaymentHistory = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || req.user?.id;
        await ensureCargoExtraSchema();

        const result = await pool.query(`
            SELECT
                p.id,
                p.package_ids,
                p.amount,
                p.currency,
                p.payment_method,
                p.payment_reference,
                p.status,
                p.created_at,
                p.paid_at,
                p.expires_at,
                p.concepto,
                p.bank_name AS row_bank_name,
                p.bank_clabe AS row_bank_clabe,
                p.bank_account AS row_bank_account,
                p.beneficiario AS row_beneficiario,
                p.credit_applied,
                p.credit_service,
                p.credit_applied_at,
                COALESCE(p.credit_settled, false) AS credit_settled,
                p.wallet_applied,
                p.wallet_applied_at,
                -- El tipo de cambio con el que se cotizó, sellado al crearla.
                p.tipo_cambio_usd
            FROM pobox_payments p
            WHERE p.user_id = $1 AND p.status != 'cancelled'
            ORDER BY p.created_at DESC
            LIMIT 50
        `, [userId]);

        // Cuenta bancaria POR SERVICIO. Cada servicio lo opera una empresa
        // distinta (PO Box → Rodada, DHL → Urban Wod, …) y la referencia de pago
        // ya se genera con las iniciales de esa empresa al crear la orden.
        // Antes esto se resolvía con 'POBOX_USA' fijo, así que una orden DHL
        // salía con referencia UW-xxxx (correcta) pero con la cuenta de Rodada
        // en el PDF/app: el cliente depositaba a la empresa equivocada.
        const bankByService = new Map<string, any>();
        let bankInfo: any = null;   // PO Box: fallback cuando no se conoce el servicio
        let branchInfo: any = null;
        try {
            const companyResult = await pool.query(`
                SELECT scc.service_type,
                       fe.bank_name, fe.bank_clabe, fe.bank_account,
                       fe.business_name AS legal_name
                FROM service_company_config scc
                JOIN fiscal_emitters fe ON fe.id = scc.emitter_id
                WHERE scc.is_active = TRUE
            `);
            for (const c of companyResult.rows) {
                if (!c.bank_clabe) continue;
                const svc = String(c.service_type || '').toUpperCase();
                if (!svc || bankByService.has(svc)) continue;
                bankByService.set(svc, {
                    banco: c.bank_name,
                    clabe: c.bank_clabe,
                    cuenta: c.bank_account || String(c.bank_clabe).slice(-10) || '',
                    beneficiario: c.legal_name,
                });
            }
            bankInfo = bankByService.get('POBOX_USA') || null;
            const branchResult = await pool.query(`SELECT name, address, phone, business_hours FROM branches WHERE is_active = TRUE ORDER BY id LIMIT 1`);
            const br = branchResult.rows[0];
            branchInfo = br ? { nombre: br.name, direccion: br.address, telefono: br.phone, horario: br.business_hours } : null;
        } catch (e) {
            // bankInfo remains null — frontend handles gracefully
        }

        // ─── BATCH QUERIES (fix N+1) ────────────────────────────────────
        // Parse all package_ids once
        const rowPkgIds: number[][] = result.rows.map((row: any) => {
            try {
                const raw = typeof row.package_ids === 'string' ? JSON.parse(row.package_ids) : row.package_ids;
                return (Array.isArray(raw) ? raw : []).map(Number).filter((n: number) => Number.isFinite(n) && n > 0);
            } catch { return []; }
        });
        const allTopIds = Array.from(new Set(rowPkgIds.flat()));

        // 1) Cargar todos los paquetes top-level de una sola vez
        const PKG_COLS = `
            id, tracking_internal, international_tracking, weight,
            assigned_cost_mxn, saldo_pendiente, national_shipping_cost,
            pobox_service_cost, pobox_tarifa_nivel,
            national_carrier, status,
            COALESCE(pkg_length, long_cm, 0) as length_cm,
            COALESCE(pkg_width, width_cm, 0) as width_cm,
            COALESCE(pkg_height, height_cm, 0) as height_cm,
            COALESCE(is_master, false) as is_master,
            description,
            COALESCE(gex_total_cost, 0) as gex_total_cost,
            master_id,
            -- De qué se compone el importe de la guía: dólares, precio por kilo,
            -- peso cobrable y volumétrico. Sin esto el PDF del cliente enseñaba
            -- un total en pesos y nada que lo explicara (tarea 1086).
            ${COLUMNAS_DEL_DESGLOSE}
        `;
        const topPkgsRes = allTopIds.length > 0
            ? await pool.query(`SELECT ${PKG_COLS} FROM packages WHERE id = ANY($1)`, [allTopIds])
            : { rows: [] as any[] };
        const topPkgById = new Map<number, any>(topPkgsRes.rows.map((p: any) => [Number(p.id), p]));

        // 2) Para masters multi-pieza, cargar TODAS las hijas en un solo query
        const masterIds = topPkgsRes.rows.filter((p: any) => p.is_master).map((p: any) => Number(p.id));
        const childRes = masterIds.length > 0
            ? await pool.query(`SELECT ${PKG_COLS} FROM packages WHERE master_id = ANY($1) ORDER BY master_id ASC, id ASC`, [masterIds])
            : { rows: [] as any[] };
        const childrenByMaster = new Map<number, any[]>();
        for (const c of childRes.rows) {
            const mid = Number(c.master_id);
            const arr = childrenByMaster.get(mid) || [];
            arr.push(c);
            childrenByMaster.set(mid, arr);
        }

        // 3) Fallback por payment_reference: cargar advisor_payment_orders en batch
        const allRefs = result.rows.map((r: any) => r.payment_reference).filter(Boolean);
        const apoMap = new Map<string, string[]>(); // payment_reference -> trackings[]
        if (allRefs.length > 0) {
            const apoRes = await pool.query(
                `SELECT payment_reference, trackings FROM advisor_payment_orders WHERE payment_reference = ANY($1::text[])`,
                [allRefs]
            ).catch(() => ({ rows: [] as any[] }));
            for (const r of apoRes.rows) {
                try {
                    const t = typeof r.trackings === 'string' ? JSON.parse(r.trackings) : r.trackings;
                    apoMap.set(String(r.payment_reference), Array.isArray(t) ? t.map(String) : []);
                } catch { apoMap.set(String(r.payment_reference), []); }
            }
        }
        // Cargar paquetes por tracking_internal en batch (para fallback)
        const allFallbackTrks = Array.from(new Set(Array.from(apoMap.values()).flat()));
        const trkPkgByTracking = new Map<string, any>();
        if (allFallbackTrks.length > 0) {
            const trkRes = await pool.query(
                `SELECT ${PKG_COLS} FROM packages WHERE tracking_internal = ANY($1::text[]) ORDER BY is_master ASC, id ASC`,
                [allFallbackTrks]
            ).catch(() => ({ rows: [] as any[] }));
            for (const r of trkRes.rows) {
                trkPkgByTracking.set(String(r.tracking_internal), r);
            }
        }

        // 4) Cargar ajustes financieros (cargos extra) por tracking en batch
        const allRelevantTrks = new Set<string>();
        for (const p of topPkgsRes.rows) if (p.tracking_internal) allRelevantTrks.add(String(p.tracking_internal));
        for (const c of childRes.rows) if (c.tracking_internal) allRelevantTrks.add(String(c.tracking_internal));
        const ajustesByTracking = new Map<string, number>();    // tracking -> neto
        const cargosByTracking = new Map<string, number>();     // tracking -> cargos
        const descuentosByTracking = new Map<string, number>(); // tracking -> descuentos (negativo)
        if (allRelevantTrks.size > 0) {
            // Un cargo que ya se cobro en su PROPIA orden trae esa referencia
            // encima (28 de los 208 activos son asi). Se guarda a que orden
            // pertenece cada ajuste para no sumarlo en la que no le toca: en la
            // cotizacion de la guia original aparecia otra vez, cobrado dos
            // veces en el documento (tarea 1086).
            const ajRes = await pool.query(
                `SELECT guia_tracking, tipo, monto, COALESCE(moneda, 'MXN') AS moneda,
                        payment_reference
                   FROM guias_ajustes_financieros
                 WHERE activo = true AND guia_tracking = ANY($1::text[])`,
                [Array.from(allRelevantTrks)]
            ).catch(() => ({ rows: [] as any[] }));
            // Un ajuste puede estar capturado en DOLARES: de los 208 activos, 139
            // traen moneda USD. Se sumaban sin mirar la moneda, asi que un cargo
            // de 78.26 USD se imprimia como "$78.26" en un documento en pesos.
            // El tipo de cambio de referencia es el del aereo, que es el servicio
            // donde se capturan en dolares (tarea 1086).
            let tcParaAjustes = 0;
            try {
                const tcRes = await pool.query(
                    `SELECT tipo_cambio_final FROM exchange_rate_config
                      WHERE servicio = 'tdi' AND estado = true LIMIT 1`);
                tcParaAjustes = parseFloat(tcRes.rows[0]?.tipo_cambio_final) || 0;
            } catch { /* sin tipo de cambio se deja el monto crudo */ }
            for (const a of ajRes.rows) {
                const t = String(a.guia_tracking) + '|' + String(a.payment_reference || '');
                const crudo = Number(a.monto) || 0;
                const monto = String(a.moneda).toUpperCase() === 'USD' && tcParaAjustes > 0
                    ? +(crudo * tcParaAjustes).toFixed(2)
                    : crudo;
                const sign = a.tipo === 'descuento' ? -1 : 1;
                ajustesByTracking.set(t, (ajustesByTracking.get(t) || 0) + sign * monto);
                // Separados además del neto: un descuento impreso bajo la etiqueta
                // "Cargos Extra" se lee como un cobro (tarea 282).
                if (a.tipo === 'descuento') descuentosByTracking.set(t, (descuentosByTracking.get(t) || 0) - monto);
                else cargosByTracking.set(t, (cargosByTracking.get(t) || 0) + monto);
            }
        }

        // 5) Servicio autoritativo por orden (desde openpay_webhook_logs). Sirve
        //    para desambiguar la tabla de origen de package_ids: un mismo id puede
        //    existir en `packages` (aéreo/PO Box) y en `dhl_shipments` (colisión),
        //    y antes las órdenes DHL mostraban un paquete aéreo equivocado y no
        //    ofrecían el crédito DHL.
        const svcByRef = new Map<string, string>();
        if (allRefs.length > 0) {
            const svcRes = await pool.query(
                `SELECT DISTINCT ON (transaction_id) transaction_id, service_type
                   FROM openpay_webhook_logs
                  WHERE transaction_id = ANY($1::text[]) AND service_type IS NOT NULL
                  ORDER BY transaction_id, id DESC`,
                [allRefs]
            ).catch(() => ({ rows: [] as any[] }));
            for (const r of svcRes.rows) svcByRef.set(String(r.transaction_id), String(r.service_type).toUpperCase());
        }
        // 6) Para las órdenes DHL, cargar sus embarques desde dhl_shipments (no packages).
        const dhlIdSet = new Set<number>();
        for (let i = 0; i < result.rows.length; i++) {
            if (svcByRef.get(String(result.rows[i].payment_reference)) === 'AA_DHL') {
                for (const id of (rowPkgIds[i] || [])) dhlIdSet.add(id);
            }
        }
        const dhlById = new Map<number, any>();
        if (dhlIdSet.size > 0) {
            const dRes = await pool.query(
                `SELECT id, COALESCE(secondary_tracking, inbound_tracking) AS tracking,
                        inbound_tracking, national_tracking, national_carrier,
                        weight_kg, description, status,
                        COALESCE(length_cm, 0) AS length_cm, COALESCE(width_cm, 0) AS width_cm, COALESCE(height_cm, 0) AS height_cm,
                        total_cost_mxn, saldo_pendiente, import_tax_mxn, national_cost_mxn,
                        import_cost_usd, exchange_rate, import_cost_mxn
                   FROM dhl_shipments WHERE id = ANY($1) AND COALESCE(costo_retenido, FALSE) = FALSE`,
                [Array.from(dhlIdSet)]
            ).catch(() => ({ rows: [] as any[] }));
            for (const d of dRes.rows) dhlById.set(Number(d.id), d);
        }

        // ─── Construir respuesta por orden usando los maps batch ────────
        const payments = [];
        for (let i = 0; i < result.rows.length; i++) {
            const row = result.rows[i];
            const pkgIds = rowPkgIds[i] || [];
            let packages: any[] = [];
            const orderSvc = svcByRef.get(String(row.payment_reference)) || null;
            const isDhlOrder = orderSvc === 'AA_DHL';

            // 1) Expandir paquetes. DHL se resuelve contra dhl_shipments (NO packages)
            //    para no caer en la colisión de id que mostraba un paquete aéreo.
            if (isDhlOrder) {
                for (const id of pkgIds) {
                    const d = dhlById.get(id);
                    if (!d) continue;
                    packages.push({
                        id: d.id,
                        service_type: 'AA_DHL',
                        tracking_internal: d.tracking,
                        tracking: d.tracking,
                        international_tracking: d.inbound_tracking,
                        national_tracking: d.national_tracking,
                        national_carrier: d.national_carrier,
                        weight: d.weight_kg,
                        length_cm: d.length_cm, width_cm: d.width_cm, height_cm: d.height_cm,
                        description: d.description,
                        status: d.status,
                        saldo_pendiente: d.saldo_pendiente ?? d.total_cost_mxn,
                        assigned_cost_mxn: d.total_cost_mxn,
                        // Monto de la guía y de qué se compone, para que el PDF del
                        // cliente lo abra igual que el del asesor (tarea 282).
                        venta_mxn: montoGuiaDhl(d),
                        import_cost_usd: Number(d.import_cost_usd) || 0,
                        exchange_rate: Number(d.exchange_rate) || 0,
                        import_tax_mxn: Number(d.import_tax_mxn) || 0,
                        national_cost_mxn: Number(d.national_cost_mxn) || 0,
                        is_master: false,
                    });
                }
            } else {
            for (const id of pkgIds) {
                const pkg = topPkgById.get(id);
                if (!pkg) continue;
                if (pkg.is_master) {
                    const ch = childrenByMaster.get(Number(pkg.id)) || [];
                    if (ch.length > 0) packages.push(...ch);
                    else packages.push(pkg);
                } else {
                    packages.push(pkg);
                }
            }

            // 2) Fallback por tracking_internal si packages está vacío
            if (packages.length === 0 && row.payment_reference) {
                const trks = apoMap.get(String(row.payment_reference)) || [];
                if (trks.length > 0) {
                    const found = trks.map(t => trkPkgByTracking.get(t)).filter(Boolean) as any[];
                    const nonMasters = found.filter(r => !r.is_master);
                    const masters = found.filter(r => r.is_master);
                    if (nonMasters.length > 0) {
                        packages.push(...nonMasters);
                    } else if (masters.length > 0) {
                        for (const m of masters) {
                            const ch = childrenByMaster.get(Number(m.id)) || [];
                            // Si no estaba cargado el master desde topPkgsRes, intentar hijas con master_id
                            if (ch.length > 0) packages.push(...ch);
                            else packages.push(m);
                        }
                    }
                }
            }

            } // fin resolución de paquetes no-DHL

            // 3) cost_breakdown. DHL: el total ya es todo-incluido; se desglosa
            //    con los campos del embarque (nacional + impuestos DHL).
            //
            // El desglose se arma contra el monto BRUTO, no contra amount.
            // amount es lo que al cliente le queda por transferir: ya viene con
            // el saldo a favor y la linea de credito descontados. Al restarle la
            // suma de las guias, la diferencia salia impresa como "Descuento
            // aplicado" por el monto completo, y una orden liberada a credito se
            // leia como regalada (TKT-2026-3299, UW-48372034: $23,334.70 de
            // guias con un "descuento" de $23,334.70 y $0.00 a pagar, cuando en
            // realidad son $20,771.70 de credito y $2,563.00 de saldo a favor).
            // Los comprobantes NO entran aqui: esos no bajan amount.
            const montoBruto = (Number(row.amount) || 0)
                + (Number(row.credit_applied) || 0)
                + (Number(row.wallet_applied) || 0);
            const cost_breakdown: any = {
                pobox: 0, paqueteria: 0, gex: 0, extra: 0,
                cargos_extra: 0, descuento: 0,
                dhl_importacion: 0, dhl_impuesto: 0, dhl_paqueteria: 0,
                dhl_total_guias: 0, dhl_ajuste: 0, dhl_tc: 0,
            };
            if (isDhlOrder) {
                // Se suman TODAS las guías. Antes se tomaba solo la primera y su
                // impuesto salía rotulado como "cargo extra", con el resto del
                // cobro amontonado en "Paquetería" (tarea 282, UW-8779E04B).
                for (const id of pkgIds) {
                    const d = dhlById.get(id);
                    if (!d) continue;
                    cost_breakdown.dhl_importacion += (Number(d.import_cost_usd) || 0) * (Number(d.exchange_rate) || 0);
                    cost_breakdown.dhl_impuesto += Number(d.import_tax_mxn) || 0;
                    cost_breakdown.dhl_paqueteria += Number(d.national_cost_mxn) || 0;
                    cost_breakdown.dhl_total_guias += montoGuiaDhl(d);
                    if (!cost_breakdown.dhl_tc) cost_breakdown.dhl_tc = Number(d.exchange_rate) || 0;
                }
                const redondear = (n: number) => Math.round(n * 100) / 100;
                cost_breakdown.dhl_importacion = redondear(cost_breakdown.dhl_importacion);
                cost_breakdown.dhl_total_guias = redondear(cost_breakdown.dhl_total_guias);
                // Lo que falte o sobre contra el total cobrado: un descuento pactado
                // o un ajuste manual. Se imprime en vez de dejar que el cliente
                // adivine por qué el renglón no cuadra con el total.
                cost_breakdown.dhl_ajuste = redondear(montoBruto - cost_breakdown.dhl_total_guias);
                // Compatibilidad con versiones viejas de la app: la paquetería es la
                // suma real y el impuesto NUNCA es un cargo extra.
                cost_breakdown.paqueteria = redondear(cost_breakdown.dhl_paqueteria);
                cost_breakdown.extra = 0;
            } else try {
                if (pkgIds.length > 0) {
                    for (const id of pkgIds) {
                        const pkg = topPkgById.get(id);
                        if (!pkg) continue;
                        // Aereo/TDI: la ultima milla YA va incluida en el flete
                        // aereo, asi que no se cobra envio nacional aparte (aunque
                        // national_shipping_cost traiga el $400 de eVISA). El total
                        // ya lo excluye; se omite del desglose para no mostrarle al
                        // cliente el apartado fantasma de envio nacional (tarea 1275).
                        const esAereoTdi = /AIR|TDI/i.test(String(pkg.service_type || ''));
                        if (!esAereoTdi) cost_breakdown.paqueteria += Number(pkg.national_shipping_cost) || 0;
                        cost_breakdown.gex += Number(pkg.gex_total_cost) || 0;
                    }
                    // Cargos extra: trackings de master + hijas
                    const trks: string[] = [];
                    for (const id of pkgIds) {
                        const pkg = topPkgById.get(id);
                        if (pkg?.tracking_internal) trks.push(String(pkg.tracking_internal));
                        const ch = childrenByMaster.get(id) || [];
                        for (const c of ch) if (c.tracking_internal) trks.push(String(c.tracking_internal));
                    }
                    // Los ajustes sin referencia son de esta orden; los que traen
                    // una referencia solo cuentan en la orden que los cobro.
                    for (const t of trks) {
                        for (const clave of [t + '|', t + '|' + String(row.payment_reference || '')]) {
                            cost_breakdown.extra += ajustesByTracking.get(clave) || 0;
                            cost_breakdown.cargos_extra += cargosByTracking.get(clave) || 0;
                            cost_breakdown.descuento += descuentosByTracking.get(clave) || 0;
                            if (!row.payment_reference) break;
                        }
                    }
                    cost_breakdown.pobox = montoBruto
                        - cost_breakdown.paqueteria - cost_breakdown.gex - cost_breakdown.extra;
                }
            } catch (e) {
                console.error('[getPoboxPaymentHistory] cost_breakdown error:', e);
            }

            // Abrir el importe de cada guía en sus partes, con la MISMA cuenta
            // que el detalle del asesor: si se escribiera dos veces, los dos
            // documentos del mismo cobro acabarían diciendo cosas distintas.
            //
            // El tipo de cambio sale del sellado al crear la orden. Las de antes
            // del 20-nov-2026 no lo traen, y entonces se deriva del propio monto
            // —lo que queda después del flete, el GEX y los cargos, entre los
            // dólares de las guías—, que es el único testigo de con cuánto se
            // cotizó. NUNCA de la configuración vigente: ésa es la de hoy, no la
            // de la cotización, y reimprimir una orden del 19-nov la habría
            // sacado a 19.23 cuando se cobró a 18.93 (tarea 1086).
            if (!isDhlOrder) {
                const tcSellado = Number(row.tipo_cambio_usd) || 0;
                let tcDerivado = 0;
                // Sólo se deriva si la orden se explica sola: lo que cobra, entre
                // los dólares de sus guías. Con flete nacional, GEX o ajustes por
                // guía esa división ya no es un tipo de cambio —en el lote de la
                // tarea 1081 daba 23.10 cuando se cotizó a 18.40— y es mejor
                // dejar la columna en blanco que imprimir un número inventado.
                const ordenLimpia = Math.abs(Number(cost_breakdown.paqueteria) || 0) < 0.01
                    && Math.abs(Number(cost_breakdown.gex) || 0) < 0.01
                    && Math.abs(Number(cost_breakdown.extra) || 0) < 0.01;
                if (!(tcSellado > 0) && ordenLimpia) {
                    const dolares = packages.reduce(
                        (a: number, p: any) => a + (Number(p.air_sale_price) || Number(p.pobox_venta_usd) || 0), 0);
                    const t = dolares > 0 ? (Number(cost_breakdown.pobox) || 0) / dolares : 0;
                    // Fuera de ese rango no es un tipo de cambio: es una orden con
                    // guías que ya no están o con cargos que no le corresponden.
                    if (t > 5 && t < 50) tcDerivado = t;
                }
                packages = packages.map((p: any) => {
                    const tcDeLaFila = Number(p.registered_exchange_rate) || tcSellado || tcDerivado;
                    // El importe que esta fila enseña como Total: el desglose
                    // abre ese mismo número, con la misma cadena de respaldo que
                    // usan el portal y el PDF (1086).
                    //
                    // El último eslabón son los dólares del flete aéreo. Sin él, una
                    // guía aérea recién cotizada —sin saldo, sin costo asignado y sin
                    // costo PO Box, que es como nacen— salía con Total $0.00 en la
                    // cotización del cliente: 87 renglones en $0.00 bajo una orden
                    // de $807,170.73. El panel del asesor ya la tenía; esta no.
                    //
                    // En una guia cuyo precio vive en DOLARES esos dolares van
                    // ANTES que el saldo. El saldo es una conversion congelada
                    // -se escribe con el tipo de cambio que hubiera ese dia y no
                    // se vuelve a tocar-, mientras que la orden se cotiza con el
                    // suyo y lo sella. Cuando no son el mismo dia, el documento
                    // se contradice: cinco cajas impresas a 19.23 sumaban
                    // $66,920.39 bajo un "TOTAL A PAGAR" de $67,198.80 (1092).
                    const enDolares = (Number(p.air_sale_price) || 0) > 0 && tcDeLaFila > 0;
                    const ventaMxn = Number(p.venta_mxn) || Number(p.pobox_service_cost)
                        || (enDolares ? Number(p.air_sale_price) * tcDeLaFila : 0)
                        || Number(p.saldo_pendiente) || Number(p.assigned_cost_mxn)
                        || (tcDeLaFila > 0 ? (Number(p.air_sale_price) || 0) * tcDeLaFila : 0)
                        || 0;
                    return ({
                        ...p,
                        // El TC pactado en la guia manda sobre el de la orden (1070).
                        ...desgloseDeGuia(p, tcDeLaFila, ventaMxn),
                        venta_mxn: ventaMxn > 0 ? +ventaMxn.toFixed(2) : (p.venta_mxn ?? null),
                    });
                });
            }

            // service_type autoritativo (del log): permite al frontend ofrecer el
            // crédito del servicio correcto (DHL → dhl_liberacion), que antes no
            // aparecía porque la orden se resolvía como aéreo/PO Box.
            const enriched: any = { ...row, packages, cost_breakdown, service_type: orderSvc || (row as any).service_type || null };
            // El monto de las órdenes PO Box siempre está en MXN; normalizamos la
            // moneda para corregir filas heredadas marcadas como 'USD' (evita que la
            // app las muestre/cobre como dólares).
            enriched.currency = 'MXN';
            // Antes solo se enviaba bank_info cuando payment_method === 'cash'.
            // Eso dejaba sin datos al PDF de instrucciones de pago cuando el
            // cliente cambiaba su método a transferencia/spei después de crear
            // la orden (el campo payment_method en BD puede seguir siendo
            // 'paypal' u otro) y el PDF salía con "Cuenta: -" y "CLABE: -".
            // Ahora siempre adjuntamos la cuenta bancaria del servicio para
            // que el frontend pueda mostrarla cuando el usuario elija
            // transferir manualmente.
            // La cuenta debe ser la de la empresa que opera ESTE servicio, no la
            // de PO Box: orderSvc viene de openpay_webhook_logs (fuente autoritativa,
            // la misma que resuelve las guías de la orden).
            enriched.bank_info = (orderSvc ? bankByService.get(String(orderSvc).toUpperCase()) : null) || bankInfo;
            // Cargo extra cobrable (CEX): la fila trae su propia cuenta (según el
            // servicio de la guía) y el concepto/motivo para el botón "Detalles".
            if (row.row_bank_clabe) {
                enriched.bank_info = {
                    banco: row.row_bank_name,
                    clabe: row.row_bank_clabe,
                    cuenta: row.row_bank_account || String(row.row_bank_clabe).slice(-10) || '',
                    beneficiario: row.row_beneficiario,
                };
            }
            enriched.is_cargo_extra = String(row.payment_reference || '').startsWith('CEX-');
            enriched.branch_info = branchInfo;
            payments.push(enriched);
        }

        res.json({
            success: true,
            payments
        });
    } catch (error) {
        console.error('Error obteniendo historial de pagos PO Box:', error);
        res.status(500).json({ error: 'Error al obtener historial' });
    }
};
/**
 * Cancelar/Eliminar una orden de pago pendiente del cliente
 * Solo permite cancelar si la orden está en estado pendiente (no pagada)
 */
export const cancelPoboxPaymentOrder = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = (req.user as any)?.userId || (req.user as any)?.id;
        if (!userId) return res.status(401).json({ error: 'No autenticado' });

        const orderId = parseInt(String(req.params.id), 10);
        if (!orderId || isNaN(orderId)) {
            return res.status(400).json({ error: 'ID de orden inválido' });
        }

        // Verificar que la orden pertenezca al usuario y esté en estado cancelable
        const orderRes = await pool.query(
            `SELECT id, user_id, status, payment_reference, credit_applied, credit_service, wallet_applied
             FROM pobox_payments
             WHERE id = $1`,
            [orderId]
        );

        if (orderRes.rows.length === 0) {
            return res.status(404).json({ error: 'Orden no encontrada' });
        }

        const order = orderRes.rows[0];
        const role = String((req.user as any)?.role || '').toLowerCase();
        const isPrivileged = ['super_admin', 'admin', 'director'].includes(role);
        const isAdvisorRole = ['advisor', 'asesor', 'sub_advisor'].includes(role);
        // 🔒 Los cargos extra cobrables (CEX-) NO se pueden eliminar por el cliente
        // ni por el asesor (solo administración, para casos excepcionales).
        if (String(order.payment_reference || '').startsWith('CEX-') && !isPrivileged) {
            return res.status(403).json({ error: 'Un cargo extra no se puede eliminar. Si hay un error, contacta a administración.' });
        }
        if (Number(order.user_id) !== Number(userId) && !isPrivileged && !isAdvisorRole) {
            return res.status(403).json({ error: 'No autorizado para esta orden' });
        }

        // El CLIENTE (dueño) no puede cancelar órdenes creadas por su ASESOR —
        // solo las que él mismo generó. El asesor/admin sí puede.
        const advisorLink = await pool.query(
            `SELECT id, advisor_id FROM advisor_payment_orders
              WHERE pobox_payment_id = $1 OR payment_reference = $2 LIMIT 1`,
            [orderId, order.payment_reference]
        );
        const isAdvisorOrder = advisorLink.rows.length > 0;
        const callerIsOwnerClient = Number(order.user_id) === Number(userId) && !isPrivileged && !isAdvisorRole;
        if (isAdvisorOrder && callerIsOwnerClient) {
            return res.status(403).json({
                error: 'Orden creada por tu asesor',
                message: 'Esta orden de pago fue creada por tu asesor. Pídele a él que la cancele.',
            });
        }

        const cancelableStatuses = ['pending_payment', 'pending', 'vouchers_partial'];
        if (!cancelableStatuses.includes(order.status)) {
            return res.status(400).json({
                error: 'No se puede cancelar',
                message: `La orden está en estado "${order.status}" y no puede ser cancelada.`
            });
        }

        // Reintegrar crédito si se había aplicado parcialmente
        const creditApplied = parseFloat(order.credit_applied || 0);
        if (creditApplied > 0 && order.credit_service) {
            try {
                await pool.query(
                    `UPDATE user_service_credits
                     SET used_credit = GREATEST(0, COALESCE(used_credit,0) - $1), updated_at = NOW()
                     WHERE user_id = $2 AND service = $3`,
                    [creditApplied, userId, order.credit_service]
                );
                console.log(`↩️ Crédito reintegrado: $${creditApplied} al servicio ${order.credit_service} (usuario ${userId})`);
                await anotarMovimientoCredito(pool, {
                    userId, servicio: order.credit_service, monto: -creditApplied,
                    movimiento: 'reverso', ordenRef: order.payment_reference, ordenId: order.id,
                    concepto: 'Se canceló la orden: se devuelve el crédito que se le había aplicado',
                });
            } catch (e) {
                console.warn('No se pudo reintegrar crédito al cancelar:', e);
            }
        }

        // Reintegrar saldo a favor si se había aplicado parcialmente
        const walletApplied = parseFloat(order.wallet_applied || 0);
        if (walletApplied > 0) {
            try {
                await pool.query(
                    `UPDATE users SET wallet_balance = COALESCE(wallet_balance,0) + $1 WHERE id = $2`,
                    [walletApplied, userId]
                );
                try {
                    await pool.query(
                        `INSERT INTO financial_transactions (user_id, type, amount, description, reference_id, reference_type, created_at)
                         VALUES ($1, 'refund', $2, $3, $4, 'pobox_payment', NOW())`,
                        [userId, walletApplied, `Reversa por cancelación de orden ${order.payment_reference}`, orderId]
                    );
                } catch {}
                console.log(`↩️ Saldo a favor reintegrado: $${walletApplied} (usuario ${userId})`);
            } catch (e) {
                console.warn('No se pudo reintegrar saldo al cancelar:', e);
            }
        }

        // Marcar como cancelled
        await pool.query(
            `UPDATE pobox_payments
             SET status = 'cancelled'
             WHERE id = $1`,
            [orderId]
        );

        // Sincronizar la orden del asesor vinculada (si existe), para que no
        // quede como activa en la verificación de duplicados ni en su panel.
        try {
            await pool.query(
                `UPDATE advisor_payment_orders
                    SET status = 'cancelado', updated_at = NOW()
                  WHERE (pobox_payment_id = $1 OR payment_reference = $2)
                    AND status NOT IN ('cancelado', 'pagado')`,
                [orderId, order.payment_reference]
            );
        } catch (e) {
            console.warn('No se pudo sincronizar advisor_payment_orders al cancelar', e);
        }

        // Limpiar el log del dashboard para que los paquetes vuelvan a estar disponibles
        try {
            await pool.query(
                `UPDATE openpay_webhook_logs
                 SET estatus_procesamiento = 'cancelled'
                 WHERE transaction_id = $1
                   AND estatus_procesamiento = 'pending_payment'`,
                [order.payment_reference]
            );
        } catch (e) {
            console.warn('No se pudo actualizar webhook log al cancelar orden', e);
        }

        console.log(`🗑️ Orden de pago cancelada: ${order.payment_reference} (id ${orderId})`);

        return res.json({
            success: true,
            message: 'Orden de pago cancelada correctamente',
            reference: order.payment_reference
        });
    } catch (error) {
        console.error('Error cancelando orden de pago PO Box:', error);
        res.status(500).json({ error: 'Error al cancelar orden de pago' });
    }
};

/**
 * Pagar orden con saldo interno: Saldo a favor (wallet) o Crédito disponible
 * body: { method: 'wallet' | 'credit', requiere_factura?: boolean }
 *
 * Reglas:
 *  - Si method = 'wallet', descuenta del users.wallet_balance (no se permite factura).
 *  - Si method = 'credit', incrementa used_credit hasta available_credit.
 *  - Marca la orden como completed, paquetes como pagados, y genera factura si aplica.
 */
export const payPoboxOrderInternal = async (req: AuthRequest, res: Response): Promise<any> => {
    const client = await pool.connect();
    try {
        const userId = (req.user as any)?.userId || (req.user as any)?.id;
        if (!userId) return res.status(401).json({ error: 'No autenticado' });

        const orderId = parseInt(String(req.params.id), 10);
        if (!orderId || isNaN(orderId)) {
            return res.status(400).json({ error: 'ID de orden inválido' });
        }

        const { method, service: rawService } = req.body || {};
        if (!method || !['wallet', 'credit'].includes(method)) {
            return res.status(400).json({ error: 'Método inválido. Usa wallet o credit.' });
        }

        // Normalizar service (china_air|AIR_CHN_MX → aereo, etc.)
        let service = normalizeServiceForCredit(rawService);
        console.log(`[pay-internal] orderId=${orderId} userId=${userId} method=${method} rawService=${rawService} normalized=${service}`);

        await client.query('BEGIN');

        // Obtener orden
        const orderRes = await client.query(
            `SELECT id, user_id, status, amount, currency, payment_reference, package_ids, service_type
             FROM pobox_payments
             WHERE id = $1
             FOR UPDATE`,
            [orderId]
        );
        if (orderRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Orden no encontrada' });
        }
        const order = orderRes.rows[0];
        if (Number(order.user_id) !== Number(userId)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ error: 'No autorizado para esta orden' });
        }

        const payableStatuses = ['pending_payment', 'pending', 'vouchers_partial'];
        if (!payableStatuses.includes(order.status)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                error: 'No se puede pagar',
                message: `La orden está en estado "${order.status}".`
            });
        }

        // ── Que ninguna guia de esta orden la haya pagado YA otra orden ──────
        //
        // El FOR UPDATE de arriba protege contra pagar DOS VECES LA MISMA
        // orden, pero no contra dos ordenes distintas que llevan la misma
        // guia. Eso fue lo que paso con S204 (tarea 864): se generaron dos
        // ordenes por la caja US-3634962846 con 24 segundos de diferencia y
        // las dos se pagaron con credito, cobrandole 373.01 dos veces.
        //
        // El alta de ordenes del asesor si revisa esto, pero este pago no, y
        // es el punto donde de verdad se mueve el dinero. Aqui es donde tiene
        // que cortarse: cuando la segunda orden se pago, la guia ya estaba
        // marcada como pagada por la primera desde 16 segundos antes.
        {
            const pkgIdsRaw = typeof order.package_ids === 'string'
                ? JSON.parse(order.package_ids || '[]') : (order.package_ids || []);
            const pkgIds = (Array.isArray(pkgIdsRaw) ? pkgIdsRaw : [])
                .map((n: any) => Number(String(n).replace(/^[A-Za-z]+-/, ''))).filter(Boolean);
            if (pkgIds.length > 0) {
                // La guia se busca en la tabla que le corresponde al servicio.
                // En una orden DHL los package_ids apuntan a dhl_shipments y sus
                // ids COLISIONAN con los de packages: buscarlos en packages lee
                // las guias de OTROS clientes, que casualmente llevan ese mismo
                // id. Eso freno un pago legitimo (tarea 927): las guias de la
                // orden estaban sin pagar en dhl_shipments, pero los dos ids
                // existian tambien en packages, ya pagados y de otros dos
                // clientes, y el error acusaba al cliente de duplicar un pago
                // nombrandole guias que no son suyas.
                const svcRes = await client.query(
                    `SELECT service_type FROM openpay_webhook_logs
                      WHERE transaction_id = $1 AND service_type IS NOT NULL
                      ORDER BY id DESC LIMIT 1`,
                    [order.payment_reference]
                );
                const svcOrden = String(
                    svcRes.rows[0]?.service_type || order.service_type || ''
                ).toUpperCase();
                const esDhl = svcOrden === 'AA_DHL'
                    || /^UW-/i.test(String(order.payment_reference || ''));

                // En dhl_shipments payment_reference viene vacio en las 1594
                // filas, asi que la marca de pagada son paid_at y monto_pagado.
                const yaPagadas = esDhl
                    ? await client.query(
                        `SELECT COALESCE(inbound_tracking, gex_folio, id::text) AS tracking_internal
                           FROM dhl_shipments
                          WHERE id = ANY($1::int[])
                            AND (paid_at IS NOT NULL OR COALESCE(monto_pagado, 0) > 0)`,
                        [pkgIds]
                      )
                    : await client.query(
                        `SELECT tracking_internal FROM packages
                          WHERE id = ANY($1::int[])
                            AND (payment_status = 'paid' OR client_paid = TRUE)`,
                        [pkgIds]
                      );
                if (yaPagadas.rows.length > 0) {
                    await client.query('ROLLBACK');
                    const guias = yaPagadas.rows.map((x: any) => x.tracking_internal).filter(Boolean);
                    return res.status(409).json({
                        error: 'Guías ya pagadas',
                        message: guias.length === 1
                            ? `La guía ${guias[0]} ya está pagada en otra orden. Esta orden se tiene que cancelar, no pagar.`
                            : `Estas guías ya están pagadas en otra orden: ${guias.join(', ')}. Esta orden se tiene que cancelar, no pagar.`,
                        guias_ya_pagadas: guias,
                    });
                }
            }
        }

        const amount = parseFloat(order.amount);

        // 🔧 FIX: Derivar el servicio REAL de la orden. Se prioriza el
        // service_type autoritativo de openpay_webhook_logs (por payment_reference)
        // porque package_ids puede apuntar a dhl_shipments y sus ids COLISIONAN con
        // ids de la tabla packages (aéreo/PO Box): derivar desde packages resolvía
        // una orden DHL como 'aereo' y luego el crédito DHL salía en $0.
        let dbServiceType: string | null = null;
        try {
            const logRes = await client.query(
                `SELECT service_type FROM openpay_webhook_logs
                  WHERE transaction_id = $1 AND service_type IS NOT NULL
                  ORDER BY id DESC LIMIT 1`,
                [order.payment_reference]
            );
            dbServiceType = logRes.rows[0]?.service_type || null;
            // Fallback: solo si el log no trae servicio, derivar desde packages.
            if (!dbServiceType) {
                const pkgIdsRaw = typeof order.package_ids === 'string'
                    ? JSON.parse(order.package_ids)
                    : order.package_ids;
                if (Array.isArray(pkgIdsRaw) && pkgIdsRaw.length > 0) {
                    const stRes = await client.query(
                        `SELECT DISTINCT service_type FROM packages WHERE id = ANY($1::int[]) AND service_type IS NOT NULL LIMIT 1`,
                        [pkgIdsRaw]
                    );
                    dbServiceType = stRes.rows[0]?.service_type || null;
                }
            }
            const derived = normalizeServiceForCredit(dbServiceType);
            if (derived) {
                if (service && service !== derived) {
                    console.warn(`[pay-internal] service override: frontend=${service} derived=${derived} (using derived)`);
                }
                service = derived;
            } else if (!service) {
                service = 'po_box';
            }
        } catch (deriveErr) {
            console.warn('[pay-internal] no pude derivar service:', deriveErr);
        }
        console.log(`[pay-internal] final service=${service} dbServiceType=${dbServiceType}`);

        // Mapear el servicio normalizado al service_type usado por openpay_webhook_logs / dashboard
        const SERVICE_TO_DB_TYPE: Record<string, string> = {
            aereo: 'AIR_CHN_MX',
            maritime: 'SEA_CHN_MX',
            fcl: 'SEA_CHN_MX',
            dhl: 'AA_DHL',
            dhl_liberacion: 'AA_DHL',
            po_box: 'POBOX_USA',
            pobox: 'POBOX_USA',
            usa: 'POBOX_USA',
        };
        const webhookServiceType = dbServiceType || SERVICE_TO_DB_TYPE[String(service || '').toLowerCase()] || 'POBOX_USA';

        // Obtener monedero / crédito
        const userRes = await client.query(
            `SELECT wallet_balance, credit_limit, used_credit, is_credit_blocked
             FROM users WHERE id = $1 FOR UPDATE`,
            [userId]
        );
        if (userRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Usuario no encontrado' });
        }
        const u = userRes.rows[0];
        const walletBalance = parseFloat(u.wallet_balance || 0);
        const creditLimit = parseFloat(u.credit_limit || 0);
        const usedCredit = parseFloat(u.used_credit || 0);
        const availableCredit = Math.max(0, creditLimit - usedCredit);

        if (method === 'wallet') {
            if (walletBalance < amount) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    error: 'Saldo insuficiente',
                    message: `Saldo disponible: $${walletBalance.toFixed(2)}. Requerido: $${amount.toFixed(2)}.`
                });
            }
            await client.query(
                `UPDATE users SET wallet_balance = wallet_balance - $1 WHERE id = $2`,
                [amount, userId]
            );
        } else if (method === 'credit') {
            if (u.is_credit_blocked) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Línea de crédito bloqueada' });
            }

            // Crédito disponible: si viene "service", usar sólo ese; sino el mejor de la tabla
            let serviceAvail = 0;
            let serviceRow: any = null;
            try {
                const svcRes = service
                    ? await client.query(
                        `SELECT id, service, credit_limit, used_credit, is_blocked
                         FROM user_service_credits
                         WHERE user_id = $1 AND service = $2 AND COALESCE(is_blocked,false) = FALSE
                         LIMIT 1
                         FOR UPDATE`,
                        [userId, service]
                    )
                    : await client.query(
                        `SELECT id, service, credit_limit, used_credit, is_blocked
                         FROM user_service_credits
                         WHERE user_id = $1 AND COALESCE(is_blocked,false) = FALSE
                         ORDER BY (COALESCE(credit_limit,0) - COALESCE(used_credit,0)) DESC
                         LIMIT 1
                         FOR UPDATE`,
                        [userId]
                    );
                if (svcRes.rows.length > 0) {
                    serviceRow = svcRes.rows[0];
                    serviceAvail = Math.max(
                        0,
                        parseFloat(serviceRow.credit_limit || 0) - parseFloat(serviceRow.used_credit || 0)
                    );
                }
            } catch (e) {
                // Tabla puede no existir; continuar con crédito wallet
            }

            // Si el cliente eligió un servicio específico, NO usar crédito wallet como fallback
            const bestAvail = service ? serviceAvail : Math.max(availableCredit, serviceAvail);
            if (bestAvail < amount) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    error: 'Crédito insuficiente',
                    message: `Crédito disponible: $${bestAvail.toFixed(2)}. Requerido: $${amount.toFixed(2)}.`
                });
            }

            // Preferir el crédito de servicio si cubre o si fue solicitado explícitamente
            if (serviceRow && serviceAvail >= amount) {
                await client.query(
                    `UPDATE user_service_credits SET used_credit = COALESCE(used_credit,0) + $1, updated_at = NOW() WHERE id = $2`,
                    [amount, serviceRow.id]
                );
                await anotarMovimientoCredito(client, {
                    userId, servicio: serviceRow.service, monto: amount,
                    movimiento: 'consumo_orden', ordenRef: order.payment_reference, ordenId: order.id,
                    concepto: 'Orden pagada a crédito',
                });
            } else if (!service) {
                await client.query(
                    `UPDATE users SET used_credit = COALESCE(used_credit, 0) + $1 WHERE id = $2`,
                    [amount, userId]
                );
            } else {
                // service solicitado pero sin cupo (no debería ocurrir por validación anterior)
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Crédito insuficiente para el servicio seleccionado' });
            }
        }

        // Regla de negocio: pago interno (wallet/crédito) NO genera factura.
        // La factura se solicita únicamente en el flujo de tarjeta/PayPal.
        const willInvoice = false;

        // Marcar orden pagada
        await client.query(
            `UPDATE pobox_payments SET
                status = 'completed',
                paid_at = CURRENT_TIMESTAMP,
                payment_method = $1,
                requiere_factura = $2
             WHERE id = $3`,
            [method === 'wallet' ? 'wallet' : 'credit', willInvoice, orderId]
        );

        // Marcar paquetes como pagados
        const packageIds = typeof order.package_ids === 'string'
            ? JSON.parse(order.package_ids)
            : order.package_ids;
        // Para órdenes DHL, package_ids apunta a dhl_shipments (no a packages).
        // Marcar la tabla equivocada dejaba el embarque DHL sin liberar y pagaba
        // un paquete aéreo colisionado por id.
        const isDhlOrder = service === 'dhl_liberacion' || String(dbServiceType || '').toUpperCase() === 'AA_DHL';

        if (Array.isArray(packageIds) && packageIds.length > 0 && isDhlOrder) {
            await markDhlGroupPaid(client, packageIds, { onlyUnpaid: true });
        } else if (Array.isArray(packageIds) && packageIds.length > 0) {
            await client.query(
                `UPDATE packages SET
                    payment_status = 'paid',
                    monto_pagado = COALESCE(assigned_cost_mxn, 0),
                    saldo_pendiente = 0,
                    client_paid = TRUE,
                    client_paid_at = COALESCE(client_paid_at, NOW())
                 WHERE id = ANY($1) OR master_id = ANY($1)`,
                [packageIds]
            );
            // El pago del cliente NO marca costing_paid (pago a proveedor).

            // 🔧 También propagar a china_receipts (los paquetes china_air viven ahí también)
            // Buscar china_receipt_id desde los packages y marcar esos receipts como pagados.
            try {
                await client.query(
                    `UPDATE china_receipts cr SET
                        payment_status = 'paid',
                        monto_pagado = COALESCE(cr.assigned_cost_mxn, cr.monto_pagado, 0),
                        saldo_pendiente = 0
                     WHERE cr.id IN (
                        SELECT DISTINCT china_receipt_id FROM packages
                         WHERE (id = ANY($1) OR master_id = ANY($1))
                           AND china_receipt_id IS NOT NULL
                     )`,
                    [packageIds]
                );
            } catch (crErr) {
                console.warn('[pay-internal] no pude actualizar china_receipts:', crErr);
            }
        }

        // Log en webhook_logs para dashboard
        try {
            // 🔄 Si ya existe un webhook log "pending_payment" para esta orden (cash flow),
            // marcarlo como procesado en lugar de duplicar.
            const upd = await client.query(
                `UPDATE openpay_webhook_logs
                   SET estatus_procesamiento = 'procesado',
                       payment_method = $1,
                       tipo_pago = $1,
                       monto_neto = $2,
                       concepto = $3,
                       fecha_pago = CURRENT_TIMESTAMP,
                       service_type = COALESCE(service_type, $5)
                 WHERE transaction_id = $4
                   AND estatus_procesamiento = 'pending_payment'
                 RETURNING id`,
                [
                    method === 'wallet' ? 'wallet' : 'credit',
                    amount,
                    `Pago (${method === 'wallet' ? 'Saldo a favor' : 'Crédito'}) - ${Array.isArray(packageIds) ? packageIds.length : 0} paquete(s)`,
                    order.payment_reference,
                    webhookServiceType,
                ]
            );

            if (upd.rowCount === 0) {
                await client.query(
                    `INSERT INTO openpay_webhook_logs (
                        transaction_id, monto_recibido, monto_neto, concepto,
                        fecha_pago, estatus_procesamiento, user_id, tipo_pago, payment_method, service_type
                     ) VALUES ($1, $2, $2, $3, CURRENT_TIMESTAMP, 'procesado', $4, $5, $5, $6)`,
                    [
                        `INTERNAL-${order.payment_reference}`,
                        amount,
                        `Pago (${method === 'wallet' ? 'Saldo a favor' : 'Crédito'}) - ${Array.isArray(packageIds) ? packageIds.length : 0} paquete(s)`,
                        userId,
                        method === 'wallet' ? 'wallet' : 'credit',
                        webhookServiceType,
                    ]
                );
            }
        } catch (logErr) {
            console.warn('No se pudo registrar webhook log interno:', logErr);
        }

        await client.query('COMMIT');

        // Generar comisiones. Si se pagó con CRÉDITO, nacen retenidas (no pagables al
        // asesor) hasta que el cliente abone su línea de crédito (liberación FIFO).
        generateCommissionsForPackages(packageIds, { creditHold: method === 'credit' }).catch(err =>
            console.error('Error generando comisiones (pago interno):', err)
        );

        // Facturación automática (no aplica en pagos internos)
        if (willInvoice) {
            try {
                const invoiceResult = await createInvoice({
                    paymentId: `INTERNAL-${order.payment_reference}`,
                    paymentType: 'pobox',
                    userId: userId,
                    amount: amount,
                    currency: order.currency || 'MXN',
                    paymentMethod: method,
                    description: `Servicio PO Box USA - ${Array.isArray(packageIds) ? packageIds.length : 0} paquete(s)`,
                    packageIds: packageIds,
                    serviceType: 'po_box'
                });
                if (invoiceResult?.success) {
                    await pool.query(
                        `UPDATE pobox_payments SET facturada = TRUE, factura_uuid = $1, factura_created_at = CURRENT_TIMESTAMP WHERE id = $2`,
                        [invoiceResult.uuid, orderId]
                    );
                } else {
                    await pool.query(
                        `UPDATE pobox_payments SET factura_error = $1 WHERE id = $2`,
                        [invoiceResult?.error || 'unknown', orderId]
                    );
                }
            } catch (invErr: any) {
                console.error('Error generando factura automática (interno):', invErr?.message || invErr);
            }
        }

        return res.json({
            success: true,
            message: method === 'wallet'
                ? '✅ Pago procesado con tu saldo a favor'
                : '✅ Pago procesado con tu línea de crédito',
            reference: order.payment_reference,
            method,
            amount,
            invoice_requested: willInvoice
        });
    } catch (error: any) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error en pago interno PO Box:', error);
        res.status(500).json({ error: 'Error al procesar pago interno', message: error?.message });
    } finally {
        client.release();
    }
};

/**
 * Aplica parcialmente crédito (por servicio) a una orden pobox_payments y reduce el monto pendiente.
 * body: { service: string, credit_amount: number }
 *
 * - Descuenta credit_amount del user_service_credits.used_credit
 * - Actualiza pobox_payments: amount = amount - credit_amount, credit_applied += credit_amount, credit_service, credit_applied_at
 * - Si amount restante llega a 0, marca la orden como completed y los paquetes pagados.
 * - Si queda monto pendiente, deja la orden abierta para completarse con otro método (tarjeta/paypal/saldo).
 */
export const applyCreditToPoboxOrder = async (req: AuthRequest, res: Response): Promise<any> => {
    const client = await pool.connect();
    try {
        const userId = (req.user as any)?.userId || (req.user as any)?.id;
        if (!userId) return res.status(401).json({ error: 'No autenticado' });

        const orderId = parseInt(String(req.params.id), 10);
        if (!orderId || isNaN(orderId)) return res.status(400).json({ error: 'ID de orden inválido' });

        const { service: rawServicePartial, credit_amount } = req.body || {};
        const reqAmount = Number(credit_amount || 0);
        const service = normalizeServiceForCredit(rawServicePartial);
        if (!service || !(reqAmount > 0)) {
            return res.status(400).json({ error: 'Parámetros inválidos (service, credit_amount)' });
        }
        console.log(`[pay-credit-partial] orderId=${orderId} userId=${userId} rawService=${rawServicePartial} normalized=${service} amount=${reqAmount}`);

        await client.query('BEGIN');

        const orderRes = await client.query(
            `SELECT id, user_id, status, amount, currency, payment_reference, package_ids, credit_applied,
                    COALESCE(voucher_total, 0) AS voucher_total
             FROM pobox_payments WHERE id = $1 FOR UPDATE`,
            [orderId]
        );
        if (orderRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Orden no encontrada' });
        }
        const order = orderRes.rows[0];
        if (Number(order.user_id) !== Number(userId)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ error: 'No autorizado' });
        }
        const payableStatuses = ['pending_payment', 'pending', 'vouchers_partial'];
        if (!payableStatuses.includes(order.status)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Orden no pagable' });
        }

        const orderAmount = parseFloat(order.amount);
        // El tope es el FALTANTE, no el total: en una orden parcial el total
        // todavia incluye lo que el comprobante ya cubrio, y usar credito por
        // ese monto le cargaba al cliente deuda por un dinero que ya pago
        // (tarea 883).
        const faltante = Math.max(0, orderAmount - (parseFloat(order.voucher_total) || 0));
        const applied = Math.min(reqAmount, faltante);

        // Validar bloqueo global
        const u = await client.query(`SELECT is_credit_blocked FROM users WHERE id = $1`, [userId]);
        if (u.rows[0]?.is_credit_blocked) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Línea de crédito bloqueada' });
        }

        // Buscar línea de crédito del servicio
        const svcRes = await client.query(
            `SELECT id, credit_limit, used_credit, is_blocked
             FROM user_service_credits
             WHERE user_id = $1 AND service = $2 AND COALESCE(is_blocked,false) = FALSE
             FOR UPDATE`,
            [userId, service]
        );
        if (svcRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'No tienes crédito disponible para este servicio' });
        }
        const svcRow = svcRes.rows[0];
        const svcAvail = Math.max(0, parseFloat(svcRow.credit_limit || 0) - parseFloat(svcRow.used_credit || 0));
        if (svcAvail < applied) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                error: 'Crédito insuficiente',
                message: `Crédito disponible: $${svcAvail.toFixed(2)}. Solicitado: $${applied.toFixed(2)}`
            });
        }

        // Descontar crédito de servicio
        await client.query(
            `UPDATE user_service_credits SET used_credit = COALESCE(used_credit,0) + $1, updated_at = NOW() WHERE id = $2`,
            [applied, svcRow.id]
        );

        // Actualizar orden
        const newAmount = Math.max(0, orderAmount - applied);
        await anotarMovimientoCredito(client, {
            userId, servicio: service, monto: applied,
            movimiento: 'credito_aplicado', ordenRef: order.payment_reference, ordenId: orderId,
            concepto: `Crédito aplicado a la orden: de $${orderAmount.toFixed(2)} baja a $${newAmount.toFixed(2)}`,
        });
        await client.query(
            `UPDATE pobox_payments SET
                amount = $1,
                credit_applied = COALESCE(credit_applied,0) + $2,
                credit_service = $3,
                credit_applied_at = CURRENT_TIMESTAMP
             WHERE id = $4`,
            [newAmount, applied, service, orderId]
        );

        let completed = false;
        // Contra lo ya depositado, no contra cero: al cubrir el faltante de una
        // orden parcial, amount baja hasta el monto del comprobante y no llega a
        // cero. Sin esto la orden quedaba cubierta pero abierta (tarea 883).
        const yaDepositado = parseFloat(order.voucher_total) || 0;
        if (newAmount - yaDepositado <= 0.009) {
            // Pago cubierto 100% con crédito
            await client.query(
                `UPDATE pobox_payments SET status='completed', paid_at=CURRENT_TIMESTAMP, payment_method='credit' WHERE id=$1`,
                [orderId]
            );

            const packageIds = typeof order.package_ids === 'string' ? JSON.parse(order.package_ids) : order.package_ids;
            const isDhlOrder = service === 'dhl_liberacion';
            if (Array.isArray(packageIds) && packageIds.length > 0 && isDhlOrder) {
                await markDhlGroupPaid(client, packageIds, { onlyUnpaid: true });
            } else if (Array.isArray(packageIds) && packageIds.length > 0) {
                await client.query(
                    `UPDATE packages SET
                        payment_status='paid',
                        monto_pagado = COALESCE(assigned_cost_mxn, 0),
                        saldo_pendiente = 0,
                        client_paid = TRUE,
                        client_paid_at = COALESCE(client_paid_at, NOW())
                     WHERE id = ANY($1) OR master_id = ANY($1)`,
                    [packageIds]
                );
                // El pago del cliente NO marca costing_paid (pago a proveedor).
            }
            try {
                await client.query(
                    `INSERT INTO openpay_webhook_logs (
                        transaction_id, monto_recibido, monto_neto, concepto,
                        fecha_pago, estatus_procesamiento, user_id, tipo_pago, service_type
                     ) VALUES ($1, $2, $2, $3, CURRENT_TIMESTAMP, 'procesado', $4, 'credit', 'POBOX_USA')`,
                    [
                        `CREDIT-${order.payment_reference}`,
                        applied,
                        `Pago PO Box (Crédito ${service}) - ${Array.isArray(packageIds) ? packageIds.length : 0} paquete(s)`,
                        userId,
                    ]
                );
            } catch (logErr) {
                console.warn('No se pudo registrar log crédito:', logErr);
            }

            completed = true;
            await client.query('COMMIT');
            if (Array.isArray(packageIds)) {
                // Orden liquidada con crédito → comisiones retenidas hasta el abono del cliente.
                generateCommissionsForPackages(packageIds, { creditHold: true }).catch(err =>
                    console.error('Error comisiones (crédito total):', err)
                );
            }
        } else {
            await client.query('COMMIT');
        }

        return res.json({
            success: true,
            message: completed
                ? '✅ Pago cubierto totalmente con crédito'
                : `✅ Crédito aplicado. Restante: $${newAmount.toFixed(2)}`,
            credit_applied: applied,
            new_amount: newAmount,
            completed,
            reference: order.payment_reference
        });
    } catch (error: any) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error aplicando crédito:', error);
        res.status(500).json({ error: 'Error al aplicar crédito', message: error?.message });
    } finally {
        client.release();
    }
};

/**
 * REVERTIR crédito aplicado a una orden PO Box (si el pago externo no se concretó).
 * - Devuelve el crédito a user_service_credits (used_credit -= credit_applied)
 * - Restaura pobox_payments.amount += credit_applied
 * - Limpia credit_applied, credit_service, credit_applied_at
 * - Solo permitido si la orden sigue en status pending/pending_payment/vouchers_partial
 */
export const revertCreditFromPoboxOrder = async (req: AuthRequest, res: Response): Promise<any> => {
    const orderId = parseInt(req.params.id as string);
    const userId = (req.user as any)?.userId || (req.user as any)?.id;
    if (!userId) return res.status(401).json({ error: 'No autorizado' });
    if (!orderId) return res.status(400).json({ error: 'ID de orden inválido' });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const orderRes = await client.query(
            `SELECT id, user_id, status, amount, credit_applied, credit_service, payment_reference
             FROM pobox_payments WHERE id = $1 AND user_id = $2 FOR UPDATE`,
            [orderId, userId]
        );
        if (orderRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Orden no encontrada' });
        }
        const order = orderRes.rows[0];
        const allowedStatuses = ['pending_payment', 'pending', 'vouchers_partial'];
        if (!allowedStatuses.includes(order.status)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: `No se puede revertir crédito en una orden con status ${order.status}` });
        }

        const creditApplied = parseFloat(order.credit_applied || 0);
        if (creditApplied <= 0) {
            await client.query('ROLLBACK');
            return res.json({ success: true, message: 'No había crédito aplicado', reverted: 0 });
        }

        const service = order.credit_service;
        if (service) {
            await client.query(
                `UPDATE user_service_credits
                 SET used_credit = GREATEST(0, COALESCE(used_credit,0) - $1),
                     updated_at = NOW()
                 WHERE user_id = $2 AND service = $3`,
                [creditApplied, userId, service]
            );
            await anotarMovimientoCredito(client, {
                userId, servicio: service, monto: -creditApplied,
                movimiento: 'reverso', ordenRef: order.payment_reference, ordenId: orderId,
                concepto: 'Se revirtió el crédito aplicado a la orden',
            });
        }

        const updRes = await client.query(
            `UPDATE pobox_payments
             SET amount = COALESCE(amount,0) + $2,
                 credit_applied = 0,
                 credit_service = NULL,
                 credit_applied_at = NULL
             WHERE id = $1
             RETURNING amount`,
            [orderId, creditApplied]
        );

        await client.query('COMMIT');

        return res.json({
            success: true,
            message: `✅ Crédito revertido: $${creditApplied.toFixed(2)}`,
            reverted: creditApplied,
            new_amount: parseFloat(updRes.rows[0].amount),
            reference: order.payment_reference
        });
    } catch (error: any) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error revirtiendo crédito:', error);
        res.status(500).json({ error: 'Error al revertir crédito', message: error?.message });
    } finally {
        client.release();
    }
};

/**
 * Aplica parcialmente SALDO A FAVOR (wallet) a una orden pobox_payments y reduce el monto pendiente.
 * body: { wallet_amount: number }
 *
 * - Descuenta wallet_amount del users.wallet_balance
 * - Actualiza pobox_payments: amount = amount - wallet_amount, wallet_applied += wallet_amount, wallet_applied_at
 * - Registra financial_transactions tipo 'payment' por trazabilidad
 * - Si amount restante llega a 0, marca la orden como completed y los paquetes pagados.
 */
export const applyWalletToPoboxOrder = async (req: AuthRequest, res: Response): Promise<any> => {
    const client = await pool.connect();
    try {
        const userId = (req.user as any)?.userId || (req.user as any)?.id;
        if (!userId) return res.status(401).json({ error: 'No autenticado' });

        const orderId = parseInt(String(req.params.id), 10);
        if (!orderId || isNaN(orderId)) return res.status(400).json({ error: 'ID de orden inválido' });

        const { wallet_amount } = req.body || {};
        const reqAmount = Number(wallet_amount || 0);
        if (!(reqAmount > 0)) {
            return res.status(400).json({ error: 'Parámetro inválido (wallet_amount)' });
        }

        await client.query('BEGIN');

        const orderRes = await client.query(
            `SELECT id, user_id, status, amount, currency, payment_reference, package_ids, wallet_applied,
                    COALESCE(voucher_total, 0) AS voucher_total
             FROM pobox_payments WHERE id = $1 FOR UPDATE`,
            [orderId]
        );
        if (orderRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Orden no encontrada' });
        }
        const order = orderRes.rows[0];
        if (Number(order.user_id) !== Number(userId)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ error: 'No autorizado' });
        }
        const payableStatuses = ['pending_payment', 'pending', 'vouchers_partial'];
        if (!payableStatuses.includes(order.status)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Orden no pagable' });
        }

        const orderAmount = parseFloat(order.amount);
        // Se topa en lo que FALTA. En una orden parcial el total todavia
        // incluye lo que el comprobante ya cubrio: topar en el total dejaba
        // aplicar monedero de mas y regalarle al cliente su propio deposito
        // (tarea 883).
        const faltante = Math.max(0, orderAmount - (parseFloat(order.voucher_total) || 0));
        const applied = Math.min(reqAmount, faltante);

        // Validar saldo disponible
        const uRes = await client.query(
            `SELECT wallet_balance FROM users WHERE id = $1 FOR UPDATE`,
            [userId]
        );
        const walletBalance = parseFloat(uRes.rows[0]?.wallet_balance || 0);
        if (walletBalance < applied) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                error: 'Saldo insuficiente',
                message: `Saldo disponible: $${walletBalance.toFixed(2)}. Solicitado: $${applied.toFixed(2)}`
            });
        }

        // Descontar saldo
        const newWallet = walletBalance - applied;
        await client.query(
            `UPDATE users SET wallet_balance = $1 WHERE id = $2`,
            [newWallet, userId]
        );

        // Registrar transacción (si la tabla existe) — usar SAVEPOINT para no abortar el tx
        try {
            await client.query('SAVEPOINT sp_fintx');
            await client.query(
                `INSERT INTO financial_transactions
                 (user_id, type, amount, balance_after, description, reference_id, reference_type, created_at)
                 VALUES ($1, 'payment_wallet', $2, $3, $4, $5, 'pobox_payment', NOW())`,
                [
                    userId,
                    -applied,
                    newWallet,
                    `Aplicado a orden ${order.payment_reference}`,
                    orderId,
                ]
            );
            await client.query('RELEASE SAVEPOINT sp_fintx');
        } catch (e) {
            await client.query('ROLLBACK TO SAVEPOINT sp_fintx').catch(() => {});
            console.warn('No se pudo registrar financial_transactions (wallet):', (e as any)?.message);
        }

        // Actualizar orden
        const newAmount = Math.max(0, orderAmount - applied);
        await client.query(
            `UPDATE pobox_payments SET
                amount = $1,
                wallet_applied = COALESCE(wallet_applied,0) + $2,
                wallet_applied_at = CURRENT_TIMESTAMP
             WHERE id = $3`,
            [newAmount, applied, orderId]
        );

        let completed = false;
        // Contra lo ya depositado, no contra cero: al cubrir el faltante de una
        // orden parcial, amount baja hasta el monto del comprobante y no llega a
        // cero. Sin esto la orden quedaba cubierta pero abierta (tarea 883).
        const yaDepositado = parseFloat(order.voucher_total) || 0;
        if (newAmount - yaDepositado <= 0.009) {
            await client.query(
                `UPDATE pobox_payments SET status='completed', paid_at=CURRENT_TIMESTAMP, payment_method='wallet' WHERE id=$1`,
                [orderId]
            );

            const packageIds = typeof order.package_ids === 'string' ? JSON.parse(order.package_ids) : order.package_ids;
            // DHL: package_ids apunta a dhl_shipments. Se detecta por el service_type
            // autoritativo del log (evita la colisión de id con la tabla packages).
            let isDhlOrder = false;
            try {
                const lg = await client.query(
                    `SELECT service_type FROM openpay_webhook_logs WHERE transaction_id = $1 AND service_type IS NOT NULL ORDER BY id DESC LIMIT 1`,
                    [order.payment_reference]
                );
                isDhlOrder = String(lg.rows[0]?.service_type || '').toUpperCase() === 'AA_DHL';
            } catch { /* ignore */ }
            if (Array.isArray(packageIds) && packageIds.length > 0 && isDhlOrder) {
                await markDhlGroupPaid(client, packageIds, { onlyUnpaid: true });
            } else if (Array.isArray(packageIds) && packageIds.length > 0) {
                await client.query(
                    `UPDATE packages SET
                        payment_status='paid',
                        monto_pagado = COALESCE(assigned_cost_mxn, 0),
                        saldo_pendiente = 0,
                        client_paid = TRUE,
                        client_paid_at = COALESCE(client_paid_at, NOW())
                     WHERE id = ANY($1) OR master_id = ANY($1)`,
                    [packageIds]
                );
                // El pago del cliente NO marca costing_paid (pago a proveedor).
            }
            try {
                // La orden YA tiene su renglón en la bitácora desde que se
                // generó. Se cierra ESE, no se abre otro.
                //
                // Antes se insertaba uno nuevo con un folio inventado
                // (`WALLET-<ref>`) y el original se quedaba en
                // 'pending_payment' con el método con que nació —casi siempre
                // transferencia, que Cobranza lee como SPEI—. Resultado: la
                // misma orden aparecía dos veces, una pagada con saldo y otra
                // pendiente por SPEI, y la que ve Contabilidad es la pendiente.
                // De ahí el reporte "el pago con saldo a favor aparece por
                // SPEI" (tarea 1006). Son 10 órdenes por $61,258.18.
                //
                // El patrón de cerrar el renglón en vez de duplicarlo ya existe
                // en este mismo archivo para el pago con crédito; este camino
                // era el único que se había quedado fuera.
                //
                // `monto_neto` NO se toca: el renglón nació con el total de la
                // orden y `applied` es solo la parte que cubrió el saldo. En
                // una orden mixta, pisarlo borraría lo que entró por otra vía.
                const cerrado = await client.query(
                    `UPDATE openpay_webhook_logs
                        SET estatus_procesamiento = 'procesado',
                            payment_method = 'wallet',
                            tipo_pago = 'wallet',
                            concepto = $2,
                            fecha_pago = CURRENT_TIMESTAMP,
                            processed_at = CURRENT_TIMESTAMP
                      WHERE transaction_id = $1
                        AND estatus_procesamiento = 'pending_payment'
                      RETURNING id`,
                    [
                        order.payment_reference,
                        `Pago PO Box (Saldo a favor) - ${Array.isArray(packageIds) ? packageIds.length : 0} paquete(s)`,
                    ]
                );

                // Solo si no había renglón que cerrar se abre uno. Pasa con las
                // órdenes viejas, de antes de que la generación lo creara.
                if (cerrado.rowCount === 0) {
                    // payload_json es NOT NULL y este INSERT no la traía, así que
                    // siempre reventaba y el catch de abajo se lo tragaba: 10
                    // órdenes pagadas con monedero y cero rastros en la bitácora.
                    await client.query(
                        `INSERT INTO openpay_webhook_logs (
                            transaction_id, monto_recibido, monto_neto, concepto,
                            fecha_pago, estatus_procesamiento, user_id, tipo_pago, service_type, payload_json
                         ) VALUES ($1, $2, $2, $3, CURRENT_TIMESTAMP, 'procesado', $4, 'wallet', 'POBOX_USA', $5::jsonb)`,
                        [
                            `WALLET-${order.payment_reference}`,
                            applied,
                            `Pago PO Box (Saldo a favor) - ${Array.isArray(packageIds) ? packageIds.length : 0} paquete(s)`,
                            userId,
                            JSON.stringify({ origen: 'wallet_general', pobox_payment_id: orderId, packageIds: packageIds || [] }),
                        ]
                    );
                }
            } catch (logErr) {
                console.warn('No se pudo registrar log wallet:', logErr);
            }

            completed = true;
            await client.query('COMMIT');
            if (Array.isArray(packageIds)) {
                generateCommissionsForPackages(packageIds).catch(err =>
                    console.error('Error comisiones (wallet total):', err)
                );
            }
        } else {
            // Saldo que NO alcanzó a cubrir la orden: el resto llega por el
            // método con que nació, así que ése se respeta. Pero la parte que
            // ya se pagó con saldo tiene que decirse, o Contabilidad ve una
            // orden pendiente por el total y nada que indique que una parte ya
            // está cubierta con dinero que ya era nuestro (tarea 1006).
            //
            // Se escribe en el concepto, que es lo que la bitácora enseña. No
            // se toca el método: cambiarlo diría que TODO entró por saldo.
            const acumulado = (parseFloat(order.wallet_applied) || 0) + applied;
            try {
                await client.query(
                    `UPDATE openpay_webhook_logs
                        SET concepto = REGEXP_REPLACE(COALESCE(concepto, ''), ' \\(incluye .* de saldo a favor\\)$', '')
                                       || $2
                      WHERE transaction_id = $1
                        AND estatus_procesamiento = 'pending_payment'`,
                    [
                        order.payment_reference,
                        ` (incluye $${acumulado.toFixed(2)} de saldo a favor)`,
                    ]
                );
            } catch (e: any) {
                console.warn('[wallet] no se pudo anotar el saldo en la bitácora:', e?.message);
            }
            await client.query('COMMIT');
        }

        return res.json({
            success: true,
            message: completed
                ? '✅ Pago cubierto totalmente con saldo a favor'
                : `✅ Saldo aplicado. Restante: $${newAmount.toFixed(2)}`,
            wallet_applied: applied,
            new_amount: newAmount,
            new_wallet_balance: newWallet,
            completed,
            reference: order.payment_reference
        });
    } catch (error: any) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error aplicando saldo a favor:', error);
        res.status(500).json({ error: 'Error al aplicar saldo a favor', message: error?.message });
    } finally {
        client.release();
    }
};

/**
 * REVERTIR saldo a favor aplicado a una orden (si el pago externo no se concretó).
 */
export const revertWalletFromPoboxOrder = async (req: AuthRequest, res: Response): Promise<any> => {
    const orderId = parseInt(req.params.id as string);
    const userId = (req.user as any)?.userId || (req.user as any)?.id;
    if (!userId) return res.status(401).json({ error: 'No autorizado' });
    if (!orderId) return res.status(400).json({ error: 'ID de orden inválido' });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const orderRes = await client.query(
            `SELECT id, user_id, status, amount, wallet_applied, payment_reference, metadata
             FROM pobox_payments WHERE id = $1 AND user_id = $2 FOR UPDATE`,
            [orderId, userId]
        );
        if (orderRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Orden no encontrada' });
        }
        const order = orderRes.rows[0];
        const allowedStatuses = ['pending_payment', 'pending', 'vouchers_partial'];
        if (!allowedStatuses.includes(order.status)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: `No se puede revertir saldo en una orden con status ${order.status}` });
        }

        const walletApplied = parseFloat(order.wallet_applied || 0);
        if (walletApplied <= 0) {
            await client.query('ROLLBACK');
            return res.json({ success: true, message: 'No había saldo aplicado', reverted: 0 });
        }

        // 🔒 Si el cliente ya subió un comprobante, ese importe lo calculó CON el
        // saldo aplicado. Revertirlo ahora sube el monto de la orden y lo deja
        // pagando de menos sin enterarse: pasó en UW-1229F712, donde el cliente
        // depositó $3,113 de una orden que volvió a valer $4,266.75.
        const compRes = await client.query(
            `SELECT COUNT(*)::int n FROM payment_vouchers
              WHERE payment_order_id = $1 AND status <> 'rejected'`,
            [orderId]
        );
        if (Number(compRes.rows[0]?.n) > 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                error: 'Ya hay un comprobante en esta orden',
                message: 'No se puede quitar el saldo a favor porque ya subiste un comprobante calculado con él. Si necesitas cambiar la forma de pago, contacta a soporte para que ajusten la orden.',
            });
        }

        // ¿De qué bolsa salió? El saldo POR SERVICIO comparte esta columna con el
        // monedero general, y devolverlo todo a users.wallet_balance convertía un
        // saldo amarrado a DHL en dinero gastable en cualquier servicio. Lo que
        // vino de la billetera del servicio se regresa a esa misma billetera.
        const marca = (order.metadata && (order.metadata as any).saldo_servicio_aplicado) || null;
        const montoServicio = Math.min(walletApplied, Math.max(0, Number(marca?.monto) || 0));
        const servicioOrigen = marca?.servicio ? String(marca.servicio) : null;
        const montoGeneral = +(walletApplied - montoServicio).toFixed(2);

        if (montoServicio > 0 && servicioOrigen) {
            const { abonarBilleteraServicio } = await import('./voucherController');
            await abonarBilleteraServicio(client, {
                userId,
                serviceType: servicioOrigen,
                monto: montoServicio,
                concepto: `Reversa de saldo aplicado a la orden ${order.payment_reference}`,
            });
            await client.query(
                `UPDATE pobox_payments SET metadata = COALESCE(metadata, '{}'::jsonb) - 'saldo_servicio_aplicado' WHERE id = $1`,
                [orderId]
            );
        }

        // Reintegrar al monedero general solo lo que de ahí salió.
        const uRes = montoGeneral > 0
            ? await client.query(
                `UPDATE users SET wallet_balance = COALESCE(wallet_balance,0) + $1 WHERE id = $2 RETURNING wallet_balance`,
                [montoGeneral, userId]
              )
            : await client.query(`SELECT COALESCE(wallet_balance,0) AS wallet_balance FROM users WHERE id = $1`, [userId]);
        const newBalance = parseFloat(uRes.rows[0]?.wallet_balance || 0);

        try {
            await client.query(
                `INSERT INTO financial_transactions
                 (user_id, type, amount, balance_after, description, reference_id, reference_type, created_at)
                 VALUES ($1, 'refund', $2, $3, $4, $5, 'pobox_payment', NOW())`,
                [
                    userId,
                    walletApplied,
                    newBalance,
                    `Reversa de saldo aplicado a orden ${order.payment_reference}`,
                    orderId,
                ]
            );
        } catch (e) {
            console.warn('No se pudo registrar reversa en financial_transactions:', (e as any)?.message);
        }

        const updRes = await client.query(
            `UPDATE pobox_payments
             SET amount = COALESCE(amount,0) + $2,
                 wallet_applied = 0,
                 wallet_applied_at = NULL
             WHERE id = $1
             RETURNING amount`,
            [orderId, walletApplied]
        );

        await client.query('COMMIT');

        return res.json({
            success: true,
            message: `✅ Saldo revertido: $${walletApplied.toFixed(2)}`,
            reverted: walletApplied,
            new_amount: parseFloat(updRes.rows[0].amount),
            new_wallet_balance: newBalance,
            reference: order.payment_reference
        });
    } catch (error: any) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error revirtiendo saldo a favor:', error);
        res.status(500).json({ error: 'Error al revertir saldo a favor', message: error?.message });
    } finally {
        client.release();
    }
};