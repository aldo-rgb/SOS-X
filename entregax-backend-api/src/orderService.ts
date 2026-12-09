import { Pool, PoolClient } from 'pg';

/**
 * A qué servicio pertenece una orden de pago, y a qué tabla van sus ids.
 *
 * pobox_payments.package_ids guarda ids CRUDOS de tres tablas distintas —
 * packages, dhl_shipments y maritime_orders— y esos ids COLISIONAN entre sí.
 * El id 472 existe en las tres. Sin saber el servicio de la orden es imposible
 * saber a cuál aplicar el pago, y cada consumidor que lo dedujo por su cuenta
 * terminó marcando la guía de otro cliente (TKT-2026-2113: un depósito de DHL
 * marcó pagados dos paquetes aéreos de un tercero).
 *
 * pobox_payments.service_type resuelve esto de raíz: la orden dice a qué
 * servicio pertenece. Las órdenes creadas antes de la columna la tienen en NULL,
 * así que se conservan los respaldos históricos para no romperlas.
 */

type Db = Pool | PoolClient;

export type ServiceKey = 'AA_DHL' | 'SEA_CHN_MX' | 'AIR_CHN_MX' | 'POBOX_USA' | 'TDI_EXPRESS';

/** Normaliza los múltiples alias que usa cada módulo a una sola clave. */
export const normalizeServiceType = (raw: any): ServiceKey | null => {
    if (!raw) return null;
    const s = String(raw).trim().toUpperCase();
    if (['AA_DHL', 'DHL', 'MX_CEDIS', 'DHL_LIBERACION'].includes(s)) return 'AA_DHL';
    if (['SEA_CHN_MX', 'MARITIME', 'CHINA_SEA', 'FCL', 'MARITIMO', 'FCL_CHN_MX'].includes(s)) return 'SEA_CHN_MX';
    if (['AIR_CHN_MX', 'CHINA_AIR', 'AEREO', 'AIR'].includes(s)) return 'AIR_CHN_MX';
    if (['POBOX_USA', 'PO_BOX', 'USA_POBOX'].includes(s)) return 'POBOX_USA';
    if (['TDI_EXPRESS'].includes(s)) return 'TDI_EXPRESS';
    return null;
};

/**
 * Resuelve el servicio de una orden. Orden de confianza:
 *   1. pobox_payments.service_type      — lo declara la propia orden
 *   2. advisor_payment_orders.service_type_cfg — lo eligió el asesor
 *   3. openpay_webhook_logs.service_type       — autoritativo del cobro
 * NUNCA se deduce de packages: esa es justo la fuente que miente cuando el id
 * colisiona. Devuelve null si no se puede determinar — quien llame debe tratar
 * eso como "no tocar nada", no como "asumir packages".
 */
export const resolveOrderService = async (
    db: Db,
    opts: { poboxPaymentId?: number | null; paymentReference?: string | null }
): Promise<ServiceKey | null> => {
    const { poboxPaymentId, paymentReference } = opts;

    if (poboxPaymentId) {
        const r = await db.query(
            `SELECT pp.service_type, apo.service_type_cfg
               FROM pobox_payments pp
               LEFT JOIN advisor_payment_orders apo ON apo.pobox_payment_id = pp.id
              WHERE pp.id = $1
              ORDER BY apo.id DESC LIMIT 1`,
            [poboxPaymentId]
        );
        const svc = normalizeServiceType(r.rows[0]?.service_type)
                 || normalizeServiceType(r.rows[0]?.service_type_cfg);
        if (svc) return svc;
    }

    if (paymentReference) {
        const r = await db.query(
            `SELECT service_type FROM openpay_webhook_logs
              WHERE transaction_id = $1 AND service_type IS NOT NULL
              ORDER BY id DESC LIMIT 1`,
            [paymentReference]
        );
        const svc = normalizeServiceType(r.rows[0]?.service_type);
        if (svc) return svc;
    }

    return null;
};

/**
 * Reparte los ids de una orden en la tabla que les corresponde. Es la única
 * forma correcta de interpretar package_ids: sin el servicio, un id es
 * ambiguo entre tres tablas.
 *
 * `service` null ⇒ los tres arreglos vacíos: quien llame no debe escribir nada.
 */
export const classifyOrderIds = (
    service: ServiceKey | null,
    packageIds: number[]
): { pkgIds: number[]; dhlIds: number[]; marIds: number[] } => {
    const ids = (packageIds || []).map(Number).filter((n) => Number.isFinite(n));
    if (!service || ids.length === 0) return { pkgIds: [], dhlIds: [], marIds: [] };
    if (service === 'AA_DHL') return { pkgIds: [], dhlIds: ids, marIds: [] };
    if (service === 'SEA_CHN_MX') return { pkgIds: [], dhlIds: [], marIds: ids };
    return { pkgIds: ids, dhlIds: [], marIds: [] };
};


/**
 * Corrige el cobro DOBLE de paquetería nacional en órdenes DHL.
 *
 * En DHL el monto que recibe el panel ya es total_cost_mxn —importación (con
 * impuesto) + nacional— y el navegador le volvía a sumar la nacional. Se
 * corrigió en pantalla el 26-ago, pero un navegador con la versión vieja sigue
 * mandando el total inflado, así que la última palabra tiene que ser del
 * servidor.
 *
 * Vivía solo en el alta de órdenes del asesor. UW-1110AA0D se creó por otra
 * ruta —sin fila en advisor_payment_orders— y cobró $19,509.00 en vez de
 * $17,909.00: los $400 de nacional de sus 4 guías, dos veces (tarea 440).
 *
 * Solo corrige la duplicación exacta. Cualquier otra diferencia se respeta,
 * porque el asesor puede haber agregado cargos que el servidor no conoce.
 */
export const corregirTotalDhlDuplicado = async (
    db: Db,
    dhlIds: number[],
    totalRecibido: number
): Promise<{ total: number; corregido: boolean; esperado: number; nacional: number }> => {
    const total = Number(totalRecibido) || 0;
    const ids = (dhlIds || []).map(Number).filter(Number.isFinite);
    if (ids.length === 0) return { total, corregido: false, esperado: total, nacional: 0 };
    try {
        const r = await db.query(
            // import_cost_mxn YA trae el impuesto; sumarle import_tax_mxn lo
            // contaría dos veces. La fórmula canónica es importación + nacional.
            `SELECT COALESCE(SUM(COALESCE(import_cost_mxn, 0)), 0) AS importacion,
                    COALESCE(SUM(COALESCE(national_cost_mxn, 0)), 0) AS nacional
               FROM dhl_shipments WHERE id = ANY($1::int[]) AND paid_at IS NULL`,
            [ids]
        );
        const importacion = Number(r.rows[0]?.importacion) || 0;
        const nacional = Number(r.rows[0]?.nacional) || 0;
        const esperado = +(importacion + nacional).toFixed(2);
        const doble = +(esperado + nacional).toFixed(2);
        if (nacional > 0 && Math.abs(total - doble) < 1 && Math.abs(total - esperado) > 1) {
            console.warn(
                `[DHL] Paquetería duplicada: llegó ${total}, se cobra ${esperado} ` +
                `(nacional ${nacional} contada dos veces).`
            );
            return { total: esperado, corregido: true, esperado, nacional };
        }
        return { total, corregido: false, esperado, nacional };
    } catch (e: any) {
        console.error('[DHL] no se pudo validar el total:', e?.message);
        return { total, corregido: false, esperado: total, nacional: 0 };
    }
};

/**
 * eVISA en DHL es SIEMPRE prepagado ($400), nunca "Por cobrar".
 *
 * El catálogo tiene DOS eVISA para el servicio DHL: 'evisa' (Por cobrar /
 * collect, $0 — lo paga el cliente al transportista al recibir) y 'evisa_pre'
 * ($400 prepagado). Cuando la dirección del cliente traía 'evisa' por default, la
 * guía DHL salía en collect y la orden NO cobraba los $400 de última milla: el
 * renglón ni aparecía, aunque cliente/asesor eligiera "prepagada". Mismo patrón
 * que la paquetería sin sellar de 1209/1211, ahora en DHL+eVISA (tarea 1217).
 *
 * Decisión de negocio: para DHL eVISA no admite "por cobrar". Esta función es la
 * última línea de defensa: toda guía DHL+eVISA SIN flete sellado y SIN pagar se
 * normaliza a 'evisa_pre', se le sella la tarifa del catálogo ($400) y se ajusta
 * su total/saldo. `monto_pagado = 0` garantiza que NO toca guías ya pagadas ni el
 * histórico. Devuelve cuántas selló y el delta a sumar al total de la orden.
 */
export const sellarEvisaDhlPrepagado = async (
    db: Db,
    dhlIds: number[]
): Promise<{ sealed: number; perBox: number; delta: number; ids: number[] }> => {
    const ids = (dhlIds || []).map(Number).filter(Number.isFinite);
    if (ids.length === 0) return { sealed: 0, perBox: 0, delta: 0, ids: [] };
    try {
        const et = await db.query(
            `SELECT price_label FROM carrier_service_options WHERE carrier_key = 'evisa_pre' LIMIT 1`
        );
        const perBox = parseFloat(String(et.rows[0]?.price_label || '').replace(/[^0-9.]/g, '')) || 400;
        if (perBox <= 0) return { sealed: 0, perBox: 0, delta: 0, ids: [] };
        const r = await db.query(
            `UPDATE dhl_shipments
                SET national_carrier = 'evisa_pre',
                    national_cost_mxn = $2,
                    total_cost_mxn = COALESCE(total_cost_mxn, 0) + $2,
                    saldo_pendiente = COALESCE(total_cost_mxn, 0) + $2 - COALESCE(monto_pagado, 0),
                    updated_at = NOW()
              WHERE id = ANY($1::int[])
                AND LOWER(REPLACE(REPLACE(COALESCE(national_carrier, ''), '_', ''), ' ', '')) IN ('evisa', 'evisapre')
                AND COALESCE(national_cost_mxn, 0) = 0
                AND COALESCE(monto_pagado, 0) = 0
                AND paid_at IS NULL
              RETURNING id`,
            [ids, perBox]
        );
        const sealedIds = r.rows.map((x: any) => Number(x.id));
        const delta = Math.round(perBox * sealedIds.length * 100) / 100;
        if (sealedIds.length > 0) {
            console.log(`💳 [DHL eVISA] prepagado sellado $${perBox} en ${sealedIds.length} guía(s): ${sealedIds.join(', ')}; delta +$${delta.toFixed(2)}`);
        }
        return { sealed: sealedIds.length, perBox, delta, ids: sealedIds };
    } catch (e: any) {
        console.warn('[DHL eVISA] no pude sellar prepagado:', e?.message);
        return { sealed: 0, perBox: 0, delta: 0, ids: [] };
    }
};
