import { Request, Response } from 'express';
import { clasificarIdsDeOrden } from './servicioDeCobro';
import * as crypto from 'crypto';
import { pool } from './db';
import { markDhlGroupPaid } from './dhlGroup';
import { createInvoice, isAutoFacturaEnabled } from './fiscalController';
import { FacturamaClient } from './facturamaClient';
import { uploadToS3WithSignedUrl, headS3Object, isS3Configured, getS3ObjectBuffer } from './s3Service';

// Dominio web público para enmascarar el enlace del PDF (entregax.app/orden-de-pago/…)
import { urlPublicaFactura, sqlUrlFactura } from './facturaArchivo';
import { getRoleLevel, ROLES } from './authController';
import { sellarTcDeLaOrden } from './tipoCambioOrden';
import { desgloseDeGuia } from './desgloseDeGuia';

/**
 * Como se nombra cada servicio en la columna "Paqueteria" de la cotizacion.
 *
 * Ahi iba el literal 'POBOX' para TODA caja que saliera de la tabla `packages`,
 * sin mirar de que servicio era. Como las guias aereas y las de TDI Express
 * tambien viven en esa tabla, una cotizacion de carga aerea le decia al cliente
 * "POBOX" en los quince renglones (tarea 1084).
 *
 * Se usan los nombres con los que la casa ya nombra los servicios en sus
 * paneles, no los nombres internos de la base.
 */
const ETIQUETA_DE_SERVICIO: Record<string, string> = {
  POBOX_USA: 'PO Box',
  AIR_CHN_MX: 'TDI Aéreo',
  TDI_EXPRESS: 'TDI Express',
  SEA_CHN_MX: 'Marítimo',
};
const etiquetaDeServicio = (st: any): string =>
  ETIQUETA_DE_SERVICIO[String(st || '').toUpperCase()] || 'PO Box';

const webBaseUrl = (): string => (process.env.FRONTEND_URL || 'https://entregax.app').replace(/\/$/, '');

// Nombre de archivo/clave S3 determinístico para la cotización de una orden.
// Permite que un enlace corto (/api/ctz/:code) reconstruya la misma clave y
// re-firme la URL sin guardar nada en BD.
const quotePdfKeyFromRef = (ref: string): string => {
  const safe = String(ref || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60) || 'ctz';
  return `payment-orders/cotizacion-${safe}.pdf`;
};

// ─── helpers ───────────────────────────────────────────────────────────────
const genRef = (prefix = 'EX'): string => {
  const ts = (Date.now() % 10000).toString().padStart(4, '0');
  const rnd = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${ts}${rnd}`;
};

// Normalize pobox_payments status → advisor display status
const fromPobox: Record<string, string> = {
  pending:            'pendiente',
  pending_payment:    'pendiente',
  vouchers_submitted: 'en_proceso',
  vouchers_partial:   'en_proceso',
  completed:          'pagado',
  paid:               'pagado',
  cancelled:          'cancelado',
  expired:            'cancelado',
};

// Normalize advisor status → pobox_payments status
const toPobox: Record<string, string> = {
  pendiente:  'pending_payment',
  en_proceso: 'vouchers_submitted',
  pagado:     'completed',
  cancelado:  'cancelled',
};

const ensureTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS advisor_payment_orders (
      id                SERIAL PRIMARY KEY,
      folio             TEXT NOT NULL UNIQUE,
      advisor_id        INTEGER NOT NULL,
      client_id         INTEGER,
      client_name       TEXT,
      client_box_id     TEXT,
      package_uids      JSONB  DEFAULT '[]',
      trackings         JSONB  DEFAULT '[]',
      notes             TEXT,
      total_mxn         NUMERIC(12,2),
      status            TEXT   DEFAULT 'pendiente',
      pobox_payment_id  INTEGER,
      payment_reference TEXT,
      service_type_cfg  TEXT,
      created_at        TIMESTAMPTZ DEFAULT NOW(),
      updated_at        TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  // Safe migrations for existing tables
  await pool.query(`ALTER TABLE advisor_payment_orders ADD COLUMN IF NOT EXISTS pobox_payment_id INTEGER`).catch(() => {});
  await pool.query(`ALTER TABLE advisor_payment_orders ADD COLUMN IF NOT EXISTS payment_reference TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE advisor_payment_orders ADD COLUMN IF NOT EXISTS service_type_cfg TEXT`).catch(() => {});
};

const advisorId = (req: Request): number | null => (req as any).user?.userId ?? null;

/**
 * Quien puede abrir el detalle de CUALQUIER orden, no solo de las suyas.
 *
 * El detalle estaba amarrado al asesor dueno de la orden, y el Historial de
 * Ordenes de Pago —que lo ve servicio a cliente y arriba— no tiene asesor: ahi
 * la fila solo dice "N piezas" y un monto. Medido el 19-nov-2026: de 1,832
 * ordenes de los ultimos 90 dias, NINGUNA pertenece a quien pidio esto, asi que
 * el detalle le daba 404 en todas; y solo 554 tienen el PDF de la cotizacion
 * guardado, o sea que en 1,278 no habia ninguna manera de ver que guias trae la
 * orden, con que peso y con que costo (tarea 1084).
 *
 * El corte es el MISMO nivel que ya abre ese panel (servicio a cliente). No se
 * ensancha quien ve la orden: a quien ya le aparece la fila con su monto, ahora
 * tambien le abre el desglose. Un asesor sigue viendo solo lo suyo.
 */
const veTodasLasOrdenes = (req: Request): boolean =>
  getRoleLevel((req as any).user?.role) >= getRoleLevel(ROLES.CUSTOMER_SERVICE);

// Ventana para solicitar factura: 3 días después del pago.
const INVOICE_WINDOW_MS = 15 * 24 * 60 * 60 * 1000;

/**
 * Fecha límite para pedir factura de una orden pagada.
 *
 * Son 15 días desde el pago, PERO nunca cruzando al mes siguiente: al cerrar el
 * mes contabilidad factura a público en general, y una factura a nombre del
 * cliente emitida después ya no cuadra con ese corte. Un pago del 30 de agosto
 * vence el 31 de agosto, no el 14 de septiembre (tarea 449, Leonardo Reyna).
 *
 * El mes se calcula en hora de MÉXICO, no del servidor: en UTC un pago del 31
 * a las 7 de la noche ya cae en el mes siguiente y el candado se abriría de más.
 */
const TZ_MX = 'America/Monterrey';

const inicioDelMesSiguienteMX = (ms: number): number => {
  const partes = new Intl.DateTimeFormat('en-CA', { timeZone: TZ_MX, year: 'numeric', month: '2-digit' })
    .formatToParts(new Date(ms));
  const val = (t: string) => Number(partes.find((x) => x.type === t)?.value);
  const y = val('year');
  const m = val('month');                    // 1-12
  const anio = m === 12 ? y + 1 : y;
  const mes = m === 12 ? 1 : m + 1;
  // México va de UTC-6 a UTC-5 segun horario de verano: se prueban ambos y se
  // toma el que efectivamente cae en el dia 1 a las 00:00 hora local.
  for (const desfase of [6, 5]) {
    const cand = Date.UTC(anio, mes - 1, 1, desfase, 0, 0);
    const chk = new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ_MX, day: '2-digit', hour: '2-digit', hour12: false,
    }).formatToParts(new Date(cand));
    const dia = Number(chk.find((x) => x.type === 'day')?.value);
    const hora = Number(chk.find((x) => x.type === 'hour')?.value) % 24;
    if (dia === 1 && hora === 0) return cand;
  }
  return Date.UTC(anio, mes - 1, 1, 6, 0, 0);
};

/** Limite en ms para facturar, o 0 si la orden no tiene fecha de pago. */
export const limiteParaFacturar = (paidAt: any): number => {
  const paidMs = paidAt ? new Date(paidAt).getTime() : 0;
  if (!paidMs) return 0;
  return Math.min(paidMs + INVOICE_WINDOW_MS, inicioDelMesSiguienteMX(paidMs) - 1);
};

// ─── LIST ───────────────────────────────────────────────────────────────────
// Returns both advisor-created orders AND client self-generated orders for
// clients linked to this advisor (union view).
export const listAdvisorPaymentOrders = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureTable();
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });

    const r = await pool.query(`
      SELECT
        apo.id,
        apo.folio,
        'advisor' AS created_by,
        apo.client_id,
        apo.client_name,
        apo.client_box_id,
        apo.package_uids,
        apo.trackings,
        apo.notes,
        apo.total_mxn,
        COALESCE(
          CASE ${Object.entries(fromPobox).map(([k,v]) => `WHEN pp.status='${k}' THEN '${v}'`).join(' ')}
               ELSE pp.status
          END,
          apo.status
        ) AS status,
        COALESCE(apo.payment_reference, pp.payment_reference) AS payment_reference,
        apo.pobox_payment_id,
        pp.bank_clabe,
        pp.bank_name,
        pp.beneficiario,
        pp.paid_at,
        pp.facturada,
        pp.requiere_factura,
        (SELECT ${sqlUrlFactura('fe', 'pdf')} FROM facturas_emitidas fe WHERE fe.uuid_sat = pp.factura_uuid LIMIT 1) AS factura_pdf,
        (SELECT ${sqlUrlFactura('fe', 'xml')} FROM facturas_emitidas fe WHERE fe.uuid_sat = pp.factura_uuid LIMIT 1) AS factura_xml,
        pp.payment_method,
        COALESCE(pp.credit_settled, false) AS credit_settled,
        -- Cuántos comprobantes del cliente están esperando autorización. Sin
        -- esto el asesor solo ve "En proceso" y no puede distinguir "el cliente
        -- todavía no paga" de "el cliente ya pagó y estamos nosotros parados".
        -- Es la queja de la tarea 472: la orden lleva semanas igual y nadie
        -- sabe de qué lado está la pelota.
        COALESCE(pp.comprobantes_en_revision, 0) AS comprobantes_en_revision,
        -- Cuánto falta por cobrar. El asesor veía "Parcial" sin monto y tenía
        -- que abrir la orden y sacar la resta a mano.
        COALESCE(pp.saldo_pendiente, 0) AS saldo_pendiente,
        -- Descuentos ya aplicados y servicio real de la orden: el PDF los
        -- necesita para imprimir el renglón del saldo y para decidir si arma el
        -- desglose de DHL o el de PO Box. Van también en la rama de abajo: las
        -- dos mitades del UNION tienen que llevar las mismas columnas.
        COALESCE(pp.wallet_applied, 0) AS wallet_applied,
        COALESCE(pp.credit_applied, 0) AS credit_applied,
        pp.service_type_cfg,
        apo.created_at
      FROM advisor_payment_orders apo
      LEFT JOIN LATERAL (
        SELECT p2.status, p2.payment_reference, p2.paid_at,
               p2.facturada, p2.requiere_factura, p2.factura_uuid,
               p2.payment_method, p2.credit_settled,
               GREATEST(0, p2.amount
                   - COALESCE(p2.voucher_total, 0)
                   - COALESCE(p2.wallet_applied, 0)
                   - COALESCE(p2.credit_applied, 0)) AS saldo_pendiente,
               -- Estos dos ya se usaban arriba para restar, pero no salían del
               -- endpoint. El PDF los lee de aquí para imprimir el renglón del
               -- descuento, así que sin devolverlos el documento sigue enseñando
               -- guías que suman más que el total a pagar (tarea 634).
               COALESCE(p2.wallet_applied, 0) AS wallet_applied,
               COALESCE(p2.credit_applied, 0) AS credit_applied,
               -- Servicio real de la orden. El PDF decide con esto si arma el
               -- desglose de DHL —importación, impuestos, envío— o el de PO Box.
               -- Se calculaba aquí abajo sólo para elegir la cuenta bancaria y
               -- nunca se devolvía, así que toda orden DHL se imprimía con las
               -- columnas de PO Box y su envío nacional no aparecía por ningún
               -- lado (TKT-2026-2836).
               COALESCE(
                 apo.service_type_cfg,
                 (SELECT UPPER(owl.service_type) FROM openpay_webhook_logs owl
                   WHERE owl.transaction_id = COALESCE(apo.payment_reference, p2.payment_reference)
                     AND owl.service_type IS NOT NULL
                   ORDER BY owl.id DESC LIMIT 1)
               ) AS service_type_cfg,
               fe.bank_clabe, fe.bank_name, fe.business_name AS beneficiario,
               (SELECT COUNT(*) FROM payment_vouchers pv
                 WHERE pv.payment_order_id = p2.id AND pv.status = 'pending_review')
                 AS comprobantes_en_revision
        FROM pobox_payments p2
        -- Servicio autoritativo de la orden: service_type_cfg y, para órdenes
        -- heredadas sin ese campo, openpay_webhook_logs (NO asumir PO Box: eso
        -- ponía la cuenta de Rodada en órdenes DHL con referencia UW-).
        LEFT JOIN service_company_config scc
               ON scc.service_type = COALESCE(
                    apo.service_type_cfg,
                    (SELECT UPPER(owl.service_type) FROM openpay_webhook_logs owl
                      WHERE owl.transaction_id = COALESCE(apo.payment_reference, p2.payment_reference)
                        AND owl.service_type IS NOT NULL
                      ORDER BY owl.id DESC LIMIT 1),
                    'POBOX_USA')
              AND scc.is_active = TRUE
        LEFT JOIN fiscal_emitters fe ON fe.id = scc.emitter_id
        WHERE p2.id = apo.pobox_payment_id
        LIMIT 1
      ) pp ON TRUE
      WHERE apo.advisor_id = $1

      UNION ALL

      SELECT
        pp.id,
        NULL AS folio,
        'client' AS created_by,
        pp.user_id AS client_id,
        u.full_name AS client_name,
        u.box_id AS client_box_id,
        COALESCE(pp.package_ids, '[]'::jsonb) AS package_uids,
        (
          -- Las guias de la orden, buscadas en las tres tablas PERO solo las que
          -- son del dueno de la orden. Los ids no dicen de que tabla salieron y
          -- el mismo numero existe en las tres: sin este filtro, una orden de una
          -- sola guia listaba tambien el paquete ajeno con ese id y se anunciaba
          -- como "2 guias". Pasaba en 529 de 1690 ordenes (tarea 1036).
          -- El paquete de PO Box puede venir sin user_id y solo con el casillero
          -- escrito; ese tambien es suyo.
          SELECT COALESCE(jsonb_agg(tr.val), '[]'::jsonb)
          FROM (
            SELECT COALESCE(p.tracking_internal, p.id::text) AS val
              FROM packages p
             WHERE p.id = ANY(SELECT jsonb_array_elements_text(COALESCE(pp.package_ids,'[]'))::int)
               AND (p.user_id = pp.user_id
                    OR (p.user_id IS NULL AND p.box_id IS NOT NULL AND UPPER(p.box_id) = UPPER(u.box_id)))
            UNION ALL
            SELECT COALESCE(ds.secondary_tracking, ds.inbound_tracking) AS val
              FROM dhl_shipments ds
             WHERE ds.id = ANY(SELECT jsonb_array_elements_text(COALESCE(pp.package_ids,'[]'))::int)
               AND ds.user_id = pp.user_id
            UNION ALL
            SELECT mo.ordersn AS val
              FROM maritime_orders mo
             WHERE mo.id = ANY(SELECT jsonb_array_elements_text(COALESCE(pp.package_ids,'[]'))::int)
               AND mo.user_id = pp.user_id
          ) tr WHERE tr.val IS NOT NULL
        ) AS trackings,
        NULL AS notes,
        pp.amount AS total_mxn,
        CASE pp.status
          ${Object.entries(fromPobox).map(([k,v]) => `WHEN '${k}' THEN '${v}'`).join(' ')}
          ELSE pp.status
        END AS status,
        pp.payment_reference,
        pp.id AS pobox_payment_id,
        -- Antes devolvíamos NULL aquí para órdenes creadas por el cliente.
        -- Como resultado, el PDF de instrucciones de pago salía con
        -- "Cuenta: -" y "CLABE: -". Ahora inferimos el service_type del
        -- primer paquete relacionado y traemos la cuenta bancaria real
        -- desde service_company_config + fiscal_emitters (igual que la
        -- rama de órdenes creadas por asesor).
        pp_bank.bank_clabe,
        pp_bank.bank_name,
        pp_bank.beneficiario,
        pp.paid_at,
        pp.facturada,
        pp.requiere_factura,
        (SELECT ${sqlUrlFactura('fe', 'pdf')} FROM facturas_emitidas fe WHERE fe.uuid_sat = pp.factura_uuid LIMIT 1) AS factura_pdf,
        (SELECT ${sqlUrlFactura('fe', 'xml')} FROM facturas_emitidas fe WHERE fe.uuid_sat = pp.factura_uuid LIMIT 1) AS factura_xml,
        pp.payment_method,
        COALESCE(pp.credit_settled, false) AS credit_settled,
        -- Debe existir también aquí: las dos ramas del UNION tienen que tener
        -- las mismas columnas Y EN EL MISMO ORDEN. Al agregarla solo en la
        -- primera, el endpoint entero responde 500 y el asesor ve la lista
        -- VACÍA. Ya pasó con saldo_pendiente y volvió a pasar con
        -- comprobantes_en_revision (tarea 490, TKT-2026-2553 y 2568).
        (SELECT COUNT(*) FROM payment_vouchers pv
          WHERE pv.payment_order_id = pp.id AND pv.status = 'pending_review')
          AS comprobantes_en_revision,
        GREATEST(0, pp.amount
            - COALESCE(pp.voucher_total, 0)
            - COALESCE(pp.wallet_applied, 0)
            - COALESCE(pp.credit_applied, 0)) AS saldo_pendiente,
        -- Mismas tres columnas que arriba, en el mismo orden. Aquí el servicio
        -- sale del propio cobro; el fallback al log cubre las órdenes viejas
        -- que se crearon antes de que ese campo existiera.
        COALESCE(pp.wallet_applied, 0) AS wallet_applied,
        COALESCE(pp.credit_applied, 0) AS credit_applied,
        COALESCE(
          pp.service_type,
          (SELECT UPPER(owl.service_type) FROM openpay_webhook_logs owl
            WHERE owl.transaction_id = pp.payment_reference
              AND owl.service_type IS NOT NULL
            ORDER BY owl.id DESC LIMIT 1)
        ) AS service_type_cfg,
        pp.created_at
      FROM pobox_payments pp
      JOIN users u ON u.id = pp.user_id
      LEFT JOIN LATERAL (
        SELECT fe.bank_clabe, fe.bank_name, fe.business_name AS beneficiario
          FROM (
            -- 1º el servicio autoritativo de la orden (openpay_webhook_logs); solo
            -- si no existe, se infiere del primer paquete. Los ids de package_ids
            -- COLISIONAN entre packages y dhl_shipments, así que inferir por
            -- packages a secas devolvía PO Box (Rodada) en órdenes DHL.
            SELECT COALESCE(
              (SELECT UPPER(owl.service_type) FROM openpay_webhook_logs owl
                WHERE owl.transaction_id = pp.payment_reference
                  AND owl.service_type IS NOT NULL
                ORDER BY owl.id DESC LIMIT 1),
              (SELECT p.service_type::text FROM packages p
                WHERE p.id = ANY(SELECT jsonb_array_elements_text(COALESCE(pp.package_ids,'[]'))::int)
                ORDER BY p.id ASC LIMIT 1),
              'POBOX_USA') AS svc_type
          ) inferred
          JOIN service_company_config scc
            ON scc.service_type = inferred.svc_type
           AND scc.is_active = TRUE
          JOIN fiscal_emitters fe ON fe.id = scc.emitter_id
         LIMIT 1
      ) pp_bank ON TRUE
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1)
        AND pp.status NOT IN ('expired')
        AND pp.id NOT IN (
          SELECT pobox_payment_id
          FROM advisor_payment_orders
          WHERE pobox_payment_id IS NOT NULL AND advisor_id = $1
        )

      ORDER BY created_at DESC
      LIMIT 300
    `, [aid]);

    // Fecha limite para facturar, calculada en UN solo lugar. Antes la web y la
    // app repetian la regla ("3 dias") por su cuenta y al cambiarla habria tres
    // versiones distintas: el cliente veria el boton y el backend se lo rebota.
    const conLimite = r.rows.map((o: any) => {
      const limite = limiteParaFacturar(o.paid_at);
      return { ...o, invoice_deadline: limite ? new Date(limite).toISOString() : null };
    });
    return res.json(conLimite);
  } catch (e: any) {
    console.error('[payment-orders] list:', e);
    return res.status(500).json({ error: 'Error al listar órdenes' });
  }
};

// ─── CREATE ─────────────────────────────────────────────────────────────────
// Creates a real pobox_payments cash record so the client can see the order
// in "Mis Cuentas por Pagar" in the mobile app.
export const createAdvisorPaymentOrder = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureTable();
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });

    const { client_id, client_name, client_box_id, package_uids, trackings, notes, total_mxn } = req.body;
    if (!package_uids?.length) return res.status(400).json({ error: 'Selecciona al menos una guía' });
    if (!client_id) return res.status(400).json({ error: 'Se requiere el ID del cliente' });
    if (!total_mxn || Number(total_mxn) <= 0) return res.status(400).json({ error: 'El monto total debe ser mayor a 0' });

    // ── 1. Parse UIDs → numeric DB IDs per table ──────────────────────────
    const pkgIds: number[] = [];
    const marIds: number[] = [];
    const dhlIds: number[] = [];

    for (const uid of package_uids as string[]) {
      const parts = String(uid).split('-');
      const prefix = parts[0];
      const numId = parseInt(parts[1] ?? '');
      if (isNaN(numId)) continue;
      if (prefix === 'PKG')       pkgIds.push(numId);
      else if (prefix === 'MAR')  marIds.push(numId);
      else if (prefix === 'DHL')  dhlIds.push(numId);
    }

    // Guía con proceso especial: mientras su costo esté retenido no se puede
    // armar la orden, porque se cobraría un monto que todavía no es el real
    // (tarea 573). Se para aquí y se dice cuál es.
    if (dhlIds.length > 0) {
      const ret = await pool.query(
        `SELECT COALESCE(secondary_tracking, inbound_tracking) AS guia
           FROM dhl_shipments WHERE id = ANY($1::int[]) AND costo_retenido = TRUE`,
        [dhlIds]);
      if (ret.rowCount) {
        return res.status(409).json({
          error: `Esta guía lleva un proceso especial y todavía no tiene su costo asignado: ${ret.rows.map((r: any) => r.guia).join(', ')}. Operaciones tiene que ponerlo antes de poder cobrarla.`,
        });
      }
    }

    // ── 1a. DHL multicaja: expandir a TODAS las cajas que el panel cotizó ──
    // El panel agrupa por secondary_tracking y cotiza la GUÍA COMPLETA (SUM
    // sobre el grupo), pero manda un solo uid por guía: el MIN(id) sin pagar.
    // Guardar únicamente ese id dejaba a las cajas hermanas con paid_at NULL,
    // así que reaparecían como pendientes y el asesor las volvía a cobrar.
    // Le pasó a GIL BROKER (S91): UW-6368A865 cobró 8 guías (12 cajas) por
    // $42,170.45 y al día siguiente UW-873693D2 volvió a cobrar 4 de esas
    // cajas por $14,318.60 — TKT-2026-2178.
    //
    // Se agregan solo las hermanas SIN PAGAR, que es exactamente lo que el
    // panel incluyó en el monto: las ya pagadas las cotiza en 0. Los ids
    // originales se conservan siempre para que el guardo de "ya está pagada"
    // más abajo siga viéndolos.
    if (dhlIds.length > 0) {
      try {
        const exp = await pool.query(
          `SELECT DISTINCT s.id
             FROM dhl_shipments s
            WHERE s.id = ANY($1::int[])
               OR (s.paid_at IS NULL
                   AND EXISTS (SELECT 1 FROM dhl_shipments seed
                                WHERE seed.id = ANY($1::int[])
                                  AND COALESCE(seed.secondary_tracking, '') <> ''
                                  AND seed.secondary_tracking = s.secondary_tracking
                                  -- hay secondary_tracking repetido entre clientes
                                  AND seed.user_id IS NOT DISTINCT FROM s.user_id))`,
          [dhlIds]
        );
        const expandidos = exp.rows.map((r: any) => Number(r.id)).filter((n: number) => Number.isFinite(n));
        const agregadas = expandidos.filter((id: number) => !dhlIds.includes(id));
        if (agregadas.length > 0) {
          console.log(`📦 [Orden asesor DHL] multicaja: ${dhlIds.length} guía(s) → ${expandidos.length} cajas (agregadas ${agregadas.join(', ')})`);
          dhlIds.length = 0;
          dhlIds.push(...expandidos);
        }
      } catch (e: any) {
        console.error('[Orden asesor DHL] no se pudo expandir el multicaja:', e?.message);
      }
    }

    // All real numeric IDs for pobox_payments.package_ids
    let allPackageIds = [...pkgIds, ...marIds, ...dhlIds];
    if (allPackageIds.length === 0) return res.status(400).json({ error: 'No se encontraron IDs válidos en las guías seleccionadas' });

    // ── 1b. Check for duplicate active orders containing any of these UIDs ─
    const dupCheckRes = await pool.query(`
      SELECT COALESCE(apo.payment_reference, apo.folio) as ref
      FROM advisor_payment_orders apo
      LEFT JOIN pobox_payments pp ON pp.id = apo.pobox_payment_id
      WHERE apo.status NOT IN ('cancelado', 'pagado')
        -- La orden vinculada (pobox_payments) puede estar cancelada/pagada aunque
        -- el status del advisor_payment_orders haya quedado desincronizado.
        AND COALESCE(pp.status, '') NOT IN ('cancelled', 'expired', 'paid', 'completed')
        AND apo.client_id = $1
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(apo.package_uids) uid
          WHERE uid = ANY($2)
        )
      LIMIT 5
    `, [client_id, package_uids as string[]]);

    if (dupCheckRes.rows.length > 0) {
      const existingRefs = [...new Set(dupCheckRes.rows.map((r: any) => r.ref))].join(', ');
      return res.status(409).json({
        error: 'Algunas guías ya tienen una orden de pago activa',
        message: `Las guías seleccionadas ya están incluidas en órdenes activas (${existingRefs}). Cancela o paga esa orden primero.`,
        existing_refs: dupCheckRes.rows.map((r: any) => r.ref),
      });
    }

    // Also check pobox_payments (client-originated orders)
    if (allPackageIds.length > 0) {
      const dupPoboxRes = await pool.query(`
        SELECT pp.payment_reference, pkg_id::int as pid
        FROM pobox_payments pp,
             jsonb_array_elements(pp.package_ids) AS pkg_id
        WHERE pp.user_id = $1
          AND pp.status NOT IN ('cancelled', 'expired', 'paid', 'completed')
          AND pkg_id::int = ANY($2)
        LIMIT 5
      `, [client_id, allPackageIds]);

      if (dupPoboxRes.rows.length > 0) {
        const existingRefs = [...new Set(dupPoboxRes.rows.map((r: any) => r.payment_reference))].join(', ');
        return res.status(409).json({
          error: 'Algunas guías ya tienen una orden de pago activa',
          message: `Las guías seleccionadas ya están incluidas en órdenes activas (${existingRefs}). Cancela o paga esa orden primero.`,
          existing_refs: dupPoboxRes.rows.map((r: any) => r.payment_reference),
        });
      }
    }

    // ── 1c. Bloquear guías que YA ESTÁN PAGADAS ────────────────────────────
    // Los dos checks anteriores solo miran órdenes ACTIVAS (excluyen paid/completed),
    // así que una guía ya liquidada quedaba "libre" y se le podía generar otra orden
    // → doble cobro. Caso real: US-7136976900 se pagó por PayPal (PP-43537B51) y luego
    // se le crearon 3 órdenes más (RO-…). Aquí se corta en el origen.
    {
      const paidGuides: string[] = [];
      if (pkgIds.length > 0) {
        const r = await pool.query(
          `SELECT tracking_internal FROM packages
            WHERE id = ANY($1::int[])
              AND (payment_status = 'paid' OR client_paid = TRUE)`,
          [pkgIds]
        );
        paidGuides.push(...r.rows.map((x: any) => x.tracking_internal).filter(Boolean));
      }
      if (dhlIds.length > 0) {
        // DHL multicaja: una guía son varias cajas y se pagan por separado. NO
        // se bloquea toda la orden porque una caja hermana ya esté pagada —eso
        // dejaba al asesor sin poder cobrar la caja 2 cuando la caja 1 se pagó
        // el día antes (TKT-2026-3915). Se quitan las cajas ya pagadas y se
        // cobran solo las pendientes. Solo si TODAS las cajas DHL seleccionadas
        // ya están pagadas se bloquea (guía liquidada), para no perder la
        // protección contra el doble cobro.
        const r = await pool.query(
          `SELECT id FROM dhl_shipments
            WHERE id = ANY($1::int[])
              AND (paid_at IS NOT NULL OR COALESCE(monto_pagado,0) > 0)`,
          [dhlIds]
        );
        const pagadas = new Set(r.rows.map((x: any) => Number(x.id)));
        if (pagadas.size > 0) {
          const pendientes = dhlIds.filter((id) => !pagadas.has(id));
          if (pendientes.length === 0) {
            const tkq = await pool.query(
              `SELECT DISTINCT COALESCE(secondary_tracking, inbound_tracking) AS tk
                 FROM dhl_shipments WHERE id = ANY($1::int[])`, [dhlIds]);
            paidGuides.push(...tkq.rows.map((x: any) => x.tk).filter(Boolean));
          } else {
            console.log(`📦 [Orden asesor DHL] se excluyen ${pagadas.size} caja(s) ya pagada(s); se cobran ${pendientes.length} pendiente(s)`);
            dhlIds.length = 0;
            dhlIds.push(...pendientes);
          }
        }
      }
      if (marIds.length > 0) {
        const r = await pool.query(
          `SELECT COALESCE(national_tracking, container_number, id::text) AS tk FROM maritime_orders
            WHERE id = ANY($1::int[])
              AND (payment_status = 'paid' OR COALESCE(monto_pagado,0) > 0)`,
          [marIds]
        );
        paidGuides.push(...r.rows.map((x: any) => x.tk).filter(Boolean));
      }
      if (paidGuides.length > 0) {
        const list = [...new Set(paidGuides)].join(', ');
        return res.status(409).json({
          error: 'Algunas guías ya están pagadas',
          message: `No se puede generar una orden de pago: ${list} ya ${paidGuides.length > 1 ? 'están pagadas' : 'está pagada'}. Verifica el historial de pagos del cliente antes de cobrar de nuevo.`,
          paid_guides: [...new Set(paidGuides)],
        });
      }
    }

    // Las cajas DHL ya pagadas pudieron quitarse arriba; se recalcula la lista
    // para que la orden y su monto solo lleven las cajas pendientes.
    allPackageIds = [...pkgIds, ...marIds, ...dhlIds];
    if (allPackageIds.length === 0) {
      return res.status(409).json({ error: 'Todas las guías seleccionadas ya están pagadas' });
    }

    // ── 2. Determine dominant service type from actual packages ────────────
    const counts = { maritime: 0, dhl: 0, air: 0, tdi: 0, pobox: 0 };
    counts.dhl = dhlIds.length;
    counts.maritime = marIds.length;

    if (pkgIds.length > 0) {
      const pkgSvcRes = await pool.query(
        `SELECT service_type FROM packages WHERE id = ANY($1)`, [pkgIds]
      );
      for (const p of pkgSvcRes.rows) {
        const st = String(p.service_type || '');
        if (st === 'SEA_CHN_MX') counts.maritime++;
        else if (st === 'AA_DHL') counts.dhl++;
        else if (st.toLowerCase().includes('tdi') || st.toLowerCase() === 'tdx') counts.tdi++;
        else if (st === 'AIR_CHN_MX') counts.air++;
        else counts.pobox++;
      }
    }

    const dominant = (Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0]) || 'pobox';
    const serviceTypeForConfig =
      dominant === 'maritime' ? 'SEA_CHN_MX' :
      dominant === 'tdi'      ? 'TDI_EXPRESS' :
      dominant === 'dhl'      ? 'AA_DHL'      :
      dominant === 'air'      ? 'AIR_CHN_MX'  :
                                'POBOX_USA';

    // ── 3. Get company bank info ───────────────────────────────────────────
    let companyInfo: any = null;
    let empresaId: number | null = null;
    try {
      const cRes = await pool.query(
        `SELECT fe.id AS empresa_id, fe.alias AS company_name,
                fe.business_name AS legal_name,
                fe.bank_name, fe.bank_clabe, fe.bank_account
         FROM service_company_config scc
         JOIN fiscal_emitters fe ON fe.id = scc.emitter_id
         WHERE scc.service_type = $1 AND scc.is_active = TRUE
         LIMIT 1`,
        [serviceTypeForConfig]
      );
      if (cRes.rows.length > 0) { companyInfo = cRes.rows[0]; empresaId = companyInfo.empresa_id; }
    } catch { /* use defaults */ }

    if (!companyInfo?.bank_clabe) {
      return res.status(500).json({ error: `No hay cuenta bancaria configurada para el servicio ${serviceTypeForConfig}. Configura la empresa emisora en Comisiones → Servicios antes de crear órdenes de pago.` });
    }

    // 🔒 Servicio apagado en Ajustes del Sistema: no se genera la orden.
    // El panel del asesor no pasa por el botón "Pagar" del cliente, que era lo
    // único que el toggle apagaba, así que este camino quedaba abierto.
    const { bloqueadoPorServicio } = await import('./servicioHabilitado');
    if (await bloqueadoPorServicio(res, serviceTypeForConfig, `orden de asesor ${aid}`)) return;

    // ── 3b. Total del lado del servidor para órdenes DHL ──────────────────
    //
    // El total llega calculado por el navegador. En DHL el `monto` que el panel
    // recibe ya es total_cost_mxn —importación + impuesto + nacional— y el
    // navegador le volvía a sumar la paquetería nacional: el envío nacional se
    // cobraba dos veces. Se corrigió en la pantalla el 26-ago, pero el 27
    // siguieron saliendo órdenes dobles (UW-79899040 cobró $121,931.25 en vez
    // de $111,931.25, exactamente los $10,000 de paquetería de sus 25 guías),
    // porque un navegador con la versión vieja sigue mandando el total inflado.
    //
    // Aquí se recalcula con la fórmula canónica y, si el cliente mandó de más
    // por el importe exacto de la paquetería, gana el servidor. Solo se corrige
    // el cobro DOBLE: cualquier otra diferencia se respeta, porque el asesor
    // puede haber agregado cargos que el servidor no conoce.
    let totalFinal = Number(total_mxn);
    const totalSubmitted = Number(total_mxn) || 0; // lo que mandó la pantalla, para la bitácora
    if (dhlIds.length > 0 && allPackageIds.length > 0) {
      const { corregirTotalDhlDuplicado } = await import('./orderService');
      const chk = await corregirTotalDhlDuplicado(pool, allPackageIds, totalFinal);
      if (chk.corregido) {
        console.warn(`[orden-asesor] paquetería duplicada corregida. Asesor ${aid}, cliente ${client_id}.`);
        totalFinal = chk.total;
      }

      // 🚚 eVISA en DHL es SIEMPRE prepagado ($400), nunca "Por cobrar" (tarea
      // 1217). Última línea de defensa al crear la orden: toda guía DHL+eVISA sin
      // flete sellado y sin pagar se sella a la tarifa del catálogo y el delta se
      // suma al total, para que el renglón de última milla NUNCA se omita. La
      // regla y el porqué viven en sellarEvisaDhlPrepagado (orderService).
      const { sellarEvisaDhlPrepagado } = await import('./orderService');
      const selloEvisa = await sellarEvisaDhlPrepagado(pool, dhlIds);
      if (selloEvisa.delta > 0) {
        totalFinal = Math.round((totalFinal + selloEvisa.delta) * 100) / 100;
        console.log(`💳 [orden-asesor DHL] total +$${selloEvisa.delta.toFixed(2)} por eVISA prepagado → $${totalFinal.toFixed(2)}`);
      }
    }

    // ── 3c. El total lo arma el servidor ────────────────────────────
    //
    // El panel suma, por guia, su importe mas sus cargos extra. Pero el
    // importe que el panel enseña ya ES el saldo de la guia, y el saldo ya trae
    // dentro esos ajustes: la formula del saldo es base + cargos − descuentos.
    // Resultado: cada cargo se cobraba dos veces y cada descuento se restaba
    // dos veces. La orden de diez guias de la tarea 1096 cobraba $86,841.51
    // cuando le tocaban $78,874.73 —exactamente sus $7,966.80 de ajustes
    // repetidos— y no habia forma de corregirla: borrar el cargo tampoco movia
    // el monto, porque ya estaba congelado.
    //
    // Igual que con la paqueteria de DHL: solo se corrige el cobro DOBLE —el
    // total que llego es el canonico MAS sus ajustes otra vez—; cualquier otra
    // diferencia se respeta, porque el asesor pudo haber ajustado el total a
    // mano.
    if (allPackageIds.length > 0 && dhlIds.length === 0) {
      try {
        const { totalCanonicoDeOrden, sellarFleteLocalDeLaOrden, sellarFleteMasterMultipieza } = await import('./totalDeOrden');
        const { getUsdToMxnRate } = await import('./customerServiceController');
        // 🚚 Master multipieza: sellar primero en el master el flete que ya vive
        // en sus hijas (lee de la DB, sin depender de la API de PQTX). Si el
        // master quedo en 0 porque la columna no se sello al asignar, aqui se
        // copia el valor de la guia completa y se recalcula su total. Va ANTES de
        // la re-cotizacion PQTX de abajo: asi el caso comun se arregla sin red ni
        // API (tarea 1218).
        await sellarFleteMasterMultipieza(pool, allPackageIds);
        // 🚚 La entrega local se decide con las cajas de ESTA cotizacion.
        //
        // "$99 por caja, gratis desde 3" es un umbral de la ENTREGA, y la
        // entrega es la nota: tres cajas en la misma cotizacion viajan juntas.
        // Antes se resolvia al asignar las instrucciones, cuando la nota
        // todavia no existia, y cada camino contaba algo distinto (tarea 1073).
        // 🚚 Paquete Express: su flete es DINÁMICO (cotización por CP/peso/distancia),
        // NO un precio fijo en carrier_service_options, así que sellarFleteLocalDeLaOrden
        // —que solo cubre carriers con price_per_package— lo deja en 0. Resultado: una
        // guía con Paquete Express asignado pero sin flete sellado salía en la orden sin
        // cobrar la última milla (tarea 1211, TKT-2026-4177). Última línea de defensa: al
        // crear la orden, toda guía PQTX (no collect, no pagada) que llegue con
        // national_shipping_cost en 0 se cotiza aquí y se sella, para que el total canónico
        // de abajo ya lo incluya, venga de donde venga la asignación.
        try {
          const { fleteDePqtxDeLaGuia } = await import('./packageController');
          const pend = await pool.query(
            `SELECT id, COALESCE(total_boxes,1) AS cajas, assigned_address_id, user_id, tracking_internal
               FROM packages
              WHERE id = ANY($1::int[])
                AND LOWER(REPLACE(REPLACE(COALESCE(national_carrier,''),'_',''),' ','')) = 'paqueteexpress'
                AND COALESCE(is_collect,false) = false
                AND COALESCE(client_paid,false) = false
                AND COALESCE(payment_status::text,'') <> 'paid'
                AND COALESCE(national_shipping_cost,0) = 0`,
            [allPackageIds]);
          for (const g of pend.rows) {
            const esRepack = String(g.tracking_internal || '').toUpperCase().startsWith('US-REPACK-');
            const cajas = esRepack ? 1 : Math.max(1, parseInt(g.cajas, 10) || 1);
            const flete = Number(await fleteDePqtxDeLaGuia(pool, Number(g.id), g.assigned_address_id || null, cajas, g.user_id || null));
            if (flete > 0) {
              await pool.query(
                `UPDATE packages SET national_shipping_cost = $2, updated_at = NOW()
                  WHERE id = $1 AND COALESCE(national_shipping_cost,0) = 0
                    AND COALESCE(client_paid,false) = false AND COALESCE(payment_status::text,'') <> 'paid'`,
                [g.id, flete]);
              console.log(`🚚 [orden-asesor PQTX] flete dinámico sellado $${flete} en guía ${g.id}`);
            }
          }
        } catch (e: any) { console.warn('[orden-asesor PQTX] no pude sellar el flete PQTX:', e?.message); }

        const fleteLocal = await sellarFleteLocalDeLaOrden(pool, allPackageIds);
        if (fleteLocal.porGuia.size > 0) {
          console.log('[orden-asesor] entrega local de la cotizacion: $'
            + fleteLocal.total.toFixed(2) + ' en ' + fleteLocal.porGuia.size + ' guia(s).');
        }
        const canon = await totalCanonicoDeOrden(pool, allPackageIds, null, await getUsdToMxnRate());
        // Cuando la cuenta se puede armar aqui, manda la de aqui.
        //
        // El total llegaba armado por la pantalla, y una pantalla puede venir
        // de un telefono con bundle viejo o de una pestana abierta desde antes.
        // Dos ordenes seguidas del mismo lote pidieron $782,378.69 cuando sus
        // 87 renglones sumaban $796,757.54: el documento se contradecia solo.
        //
        // Un total escrito a mano por el asesor NO se pierde: ese camino solo
        // se usa cuando las guias no traen precio, y entonces esta cuenta da
        // cero y no toca nada.
        if (canon && canon.total > 0 && Math.abs(totalFinal - canon.total) >= 0.01) {
          console.warn('[orden-asesor] el total no cuadra con sus renglones: '
            + totalFinal.toFixed(2) + ' -> ' + canon.total.toFixed(2)
            + ' (' + canon.guias + ' guias, base ' + canon.base.toFixed(2)
            + ', ajustes ' + canon.ajustes.toFixed(2) + ', flete ' + canon.flete.toFixed(2)
            + ', gex ' + canon.gex.toFixed(2) + ').'
            + ' Asesor ' + aid + ', cliente ' + client_id + '.');
          totalFinal = canon.total;
        }
      } catch (e: any) {
        console.warn('[orden-asesor] no pude revisar el total de la orden:', e?.message);
      }
    }

    // ── 4. Generate payment reference ────────────────────────────────────
    const words = (companyInfo.company_name || 'EX').trim().split(/\s+/)
      .filter((w: string) => !['sa','de','cv','s.a.','c.v.'].includes(w.toLowerCase()));
    const prefix = words.length >= 2
      ? (words[0][0] + words[1][0]).toUpperCase()
      : (words[0] || 'EX').substring(0, 2).toUpperCase();
    const paymentRef = genRef(prefix);

    // ── 5. Create pobox_payments record (same format as client cash flow) ─
    const ppRes = await pool.query(`
      INSERT INTO pobox_payments (user_id, package_ids, amount, currency, payment_method, payment_reference, status, service_type, created_at)
      VALUES ($1, $2, $3, 'MXN', 'cash', $4, 'pending_payment', $5, CURRENT_TIMESTAMP)
      RETURNING id
    `, [client_id, JSON.stringify(allPackageIds), totalFinal, paymentRef, serviceTypeForConfig]);

    const poboxPaymentId = ppRes.rows[0].id;

    // El tipo de cambio con el que se cotizo queda sellado en la orden. Sin esto
    // la cotizacion se reimprimia con el TC vigente y el mismo folio cambiaba de
    // numero al cambiar la configuracion (tarea 1086).
    await sellarTcDeLaOrden(pool, poboxPaymentId, serviceTypeForConfig);

    // ── 6. Log to openpay_webhook_logs for cobranza dashboard ─────────────
    const trackingStr = (trackings || []).join(', ') || package_uids.join(', ');
    try {
      await pool.query(`
        INSERT INTO openpay_webhook_logs (
          transaction_id, empresa_id, user_id, monto_recibido, monto_neto,
          concepto, fecha_pago, estatus_procesamiento, service_type,
          payment_method, payload_json, branch_id
        ) VALUES ($1,$2,$3,$4,$4,$5,CURRENT_TIMESTAMP,'pending_payment',$8,'cash',$6,$7)
      `, [
        paymentRef, empresaId, client_id, totalFinal,
        `Orden asesor - ${allPackageIds.length} guía(s): ${trackingStr}`,
        JSON.stringify({ packageIds: allPackageIds, pobox_payment_id: poboxPaymentId, trackings: trackings || [] }),
        null,
        serviceTypeForConfig,
      ]);
    } catch { /* non-critical */ }

    // ── 7. Create advisor_payment_orders record linked to pobox_payment ───
    const folio = `OP-${aid}-${Date.now()}`;
    const apoRes = await pool.query(`
      INSERT INTO advisor_payment_orders
        (folio, advisor_id, client_id, client_name, client_box_id,
         package_uids, trackings, notes, total_mxn, status,
         pobox_payment_id, payment_reference, service_type_cfg)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pendiente',$10,$11,$12)
      RETURNING *
    `, [
      folio, aid, client_id, client_name || null, client_box_id || null,
      JSON.stringify(package_uids), JSON.stringify(trackings || []),
      notes || null, totalFinal,
      poboxPaymentId, paymentRef, serviceTypeForConfig,
    ]);

    // Bitácora (tarea 1245): si el servidor reajustó el total que mandó la
    // pantalla (flete que faltaba, cobro doble corregido, etc.), queda el rastro
    // de quién generó la orden y de cuánto a cuánto cambió el total.
    try {
      const { registrarCambio } = await import('./bitacoraCambios');
      await registrarCambio({
        entidad: 'orden', ordenRef: paymentRef, campo: 'total',
        valorAntes: totalSubmitted.toFixed(2), valorDespues: Number(totalFinal).toFixed(2),
        actorId: aid, origen: 'orden-asesor',
        motivo: Math.abs(totalFinal - totalSubmitted) >= 0.01
          ? 'Total reajustado por el servidor al generar la orden'
          : 'Orden generada',
      });
    } catch { /* la bitácora nunca tumba la creación de la orden */ }

    // ── 8. Get branch info ────────────────────────────────────────────────
    let branchInfo: any = { name: 'CEDIS Monterrey', address: 'Monterrey, N.L.', phone: '', business_hours: '' };
    try {
      const bRes = await pool.query(`SELECT name, address, phone, business_hours FROM branches WHERE is_active = TRUE ORDER BY id LIMIT 1`);
      if (bRes.rows.length > 0) branchInfo = bRes.rows[0];
    } catch { /* ignore */ }

    return res.status(201).json({
      ...apoRes.rows[0],
      pobox_payment_id: poboxPaymentId,
      payment_reference: paymentRef,
      bank_info: {
        banco: companyInfo.bank_name,
        clabe: companyInfo.bank_clabe,
        cuenta: companyInfo.bank_account || companyInfo.bank_clabe?.slice(-10),
        beneficiario: companyInfo.legal_name,
        concepto: paymentRef,
      },
      branch_info: {
        nombre: branchInfo.name,
        direccion: branchInfo.address,
        telefono: branchInfo.phone,
        horario: branchInfo.business_hours,
      },
    });
  } catch (e: any) {
    console.error('[payment-orders] create:', e);
    return res.status(500).json({ error: 'Error al crear orden' });
  }
};

// ─── UPDATE STATUS ──────────────────────────────────────────────────────────
// Syncs status to the linked pobox_payments record so the client's view is
// consistent.
export const updateAdvisorPaymentOrderStatus = async (req: Request, res: Response): Promise<any> => {
  try {
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });
    const { id } = req.params;
    const { status } = req.body;
    const allowed = ['pendiente', 'en_proceso', 'pagado', 'cancelado'];
    if (!allowed.includes(status)) return res.status(400).json({ error: 'Estado inválido' });

    // Fetch current order to check if transition is allowed
    const current = await pool.query(
      `SELECT id, status, pobox_payment_id, payment_reference, package_uids FROM advisor_payment_orders WHERE id=$1 AND advisor_id=$2`,
      [id, aid]
    );
    if (!current.rows.length) return res.status(404).json({ error: 'Orden no encontrada' });

    const currentStatus = current.rows[0].status;
    // Prevent cancelling already-approved orders
    if (status === 'cancelado' && currentStatus === 'pagado') {
      return res.status(400).json({ error: 'No se puede cancelar una orden ya pagada/aprobada.' });
    }

    const r = await pool.query(
      `UPDATE advisor_payment_orders SET status=$1, updated_at=NOW()
       WHERE id=$2 AND advisor_id=$3 RETURNING *`,
      [status, id, aid]
    );
    if (!r.rows.length) return res.status(404).json({ error: 'Orden no encontrada' });

    const poboxPaymentId = r.rows[0].pobox_payment_id;
    const paymentReference = r.rows[0].payment_reference;
    const poboxStatus = toPobox[status];

    // Sync to pobox_payments if linked
    if (poboxPaymentId && poboxStatus) {
      await pool.query(
        `UPDATE pobox_payments SET status=$1 WHERE id=$2`,
        [poboxStatus, poboxPaymentId]
      ).catch(() => {});
    }

    // When marked pagado: update individual guide payment status in each table
    if (status === 'pagado') {
      try {
        const rawUids = current.rows[0].package_uids;
        const uids: string[] = Array.isArray(rawUids)
          ? rawUids
          : (typeof rawUids === 'string' ? JSON.parse(rawUids) : []);

        const pkgIds: number[] = [];
        const marIds: number[] = [];
        const dhlIds: number[] = [];

        for (const uid of uids) {
          const parts = String(uid).split('-');
          const prefix = parts[0];
          const numId = parseInt(parts[1] ?? '');
          if (isNaN(numId)) continue;
          if (prefix === 'PKG')      pkgIds.push(numId);
          else if (prefix === 'MAR') marIds.push(numId);
          else if (prefix === 'DHL') dhlIds.push(numId);
        }

        if (pkgIds.length > 0) {
          await pool.query(
            `UPDATE packages SET client_paid=TRUE, client_paid_at=CURRENT_TIMESTAMP, saldo_pendiente=0, payment_status='paid' WHERE id=ANY($1)`,
            [pkgIds]
          ).catch(() => {});
        }
        if (dhlIds.length > 0) {
          // DHL MULTICAJA: la orden referencia UNA sola caja (ej. DHL-447), pero el
          // envío agrupa varias por secondary_tracking (447 y 448). Si solo se marca
          // la referenciada, la guía sigue apareciendo "Pendiente" pese al pago.
          await markDhlGroupPaid(pool, dhlIds, { onlyUnpaid: true }).catch(() => {});
        }
        if (marIds.length > 0) {
          await pool.query(
            `UPDATE maritime_orders SET payment_status='paid', client_paid_at=CURRENT_TIMESTAMP WHERE id=ANY($1)`,
            [marIds]
          ).catch(() => {});
        }
      } catch { /* non-critical */ }
    }

    // When cancelling, also remove from cobranza dashboard
    if (status === 'cancelado' && paymentReference) {
      await pool.query(
        `UPDATE openpay_webhook_logs SET estatus_procesamiento='cancelled'
         WHERE transaction_id=$1 AND estatus_procesamiento='pending_payment'`,
        [paymentReference]
      ).catch(() => {});
    }

    return res.json(r.rows[0]);
  } catch (e: any) {
    console.error('[payment-orders] update:', e);
    return res.status(500).json({ error: 'Error al actualizar orden' });
  }
};

// ─── DELETE ─────────────────────────────────────────────────────────────────
export const deleteAdvisorPaymentOrder = async (req: Request, res: Response): Promise<any> => {
  try {
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });
    const { id } = req.params;
    // Pre-check to give better error if already paid
    const check = await pool.query(
      `SELECT status, payment_reference FROM advisor_payment_orders WHERE id=$1 AND advisor_id=$2`,
      [id, aid]
    );
    if (!check.rows.length) return res.status(404).json({ error: 'Orden no encontrada' });
    // 🔒 Un cargo extra cobrable (CEX-) no lo puede eliminar el asesor.
    if (String(check.rows[0].payment_reference || '').startsWith('CEX-')) {
      // Explicar en vez de solo negar: el asesor no la creó y no puede borrarla,
      // pero merece saber de dónde salió (TKT-2026-2395).
      return res.status(403).json({
        error: 'Este cargo lo generó el sistema, no tú',
        message: 'Los cargos extra (CEX-) nacen de un costo real ya registrado —por ejemplo la nota de impuestos '
          + 'de DHL cuando llega más alta de lo cobrado—. Aparece bajo tu nombre porque eres el asesor del cliente, '
          + 'no porque lo hayas creado, y por eso no se puede eliminar desde aquí. Si crees que está mal, pásalo a '
          + 'administración con el folio.',
      });
    }
    if (check.rows[0].status === 'pagado') {
      return res.status(400).json({ error: 'No se puede cancelar una orden ya pagada/aprobada.' });
    }

    const r = await pool.query(
      `UPDATE advisor_payment_orders SET status='cancelado', updated_at=NOW()
       WHERE id=$1 AND advisor_id=$2 AND status='pendiente'
       RETURNING id, pobox_payment_id, payment_reference`,
      [id, aid]
    );
    if (!r.rows.length) return res.status(404).json({ error: 'Orden no encontrada o no cancelable' });

    // Cancel linked pobox_payments and remove from cobranza dashboard
    const { pobox_payment_id: poboxPaymentId, payment_reference: paymentRef } = r.rows[0];
    if (poboxPaymentId) {
      await pool.query(
        `UPDATE pobox_payments SET status='cancelled' WHERE id=$1 AND status IN ('pending','pending_payment')`,
        [poboxPaymentId]
      ).catch(() => {});
    }
    if (paymentRef) {
      await pool.query(
        `UPDATE openpay_webhook_logs SET estatus_procesamiento='cancelled'
         WHERE transaction_id=$1 AND estatus_procesamiento='pending_payment'`,
        [paymentRef]
      ).catch(() => {});
      // Bitácora (1245): queda el rastro de quién canceló la orden y cuándo.
      try {
        const { registrarCambio } = await import('./bitacoraCambios');
        await registrarCambio({
          entidad: 'orden', ordenRef: paymentRef, campo: 'estado_pago',
          valorAntes: 'pendiente', valorDespues: 'cancelada',
          actorId: aid, origen: 'cambio-estado', motivo: 'Orden cancelada',
        });
      } catch { /* no crítico */ }
    }

    return res.json({ ok: true });
  } catch (e: any) {
    console.error('[payment-orders] delete:', e);
    return res.status(500).json({ error: 'Error al eliminar orden' });
  }
};

// ─── DETAIL (con desglose por guía hija) ────────────────────────────────────
// Devuelve la orden + items por package: master con sus hijos (N1/N2/N3 USD + MXN)
/**
 * El asesor paga una orden de su cliente con el SALDO A FAVOR del cliente
 * (su monedero), desde el panel del asesor (tarea 1183). No inventa un camino
 * nuevo de cobro: valida que la orden sea de un cliente suyo y delega en
 * `applyWalletToPoboxOrder` —el mismo que usa el cliente—, poniendo al CLIENTE
 * como dueño del monedero. Así hereda tal cual el descuento del saldo, el
 * cierre de la orden, el marcado de guías pagadas, la bitácora y las comisiones.
 */
export const advisorApplyWalletToOrder = async (req: Request, res: Response): Promise<any> => {
  try {
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });
    const orderId = parseInt(String(req.params.id), 10);
    if (!orderId || Number.isNaN(orderId)) return res.status(400).json({ error: 'ID de orden inválido' });

    // La orden del asesor puede venir como id de advisor_payment_orders (la que
    // creó el asesor, con created_by='advisor' en la lista) o como id de
    // pobox_payments (la del cliente, created_by='client'). OJO: los ids de las
    // DOS tablas se traslapan (ambas SERIAL), así que buscar pobox_payments.id
    // PRIMERO resolvía la orden del asesor (p.ej. apo 1318) a la pobox 1318 de
    // OTRO cliente → 403 "no es de un cliente tuyo", y el asesor nunca podía pagar
    // (tarea 1183). Se resuelve por `source` que manda la app; sin él (app vieja),
    // se prueba primero advisor_payment_orders, que es el caso del botón del asesor.
    const source = String((req.body || {}).source || '').toLowerCase();
    const todas = veTodasLasOrdenes(req);
    // OJO con las prioridades cuando NO llega `source` (app sin la OTA que lo
    // manda): antes advisor_payment_orders quedaba con prio 2 y pobox_payments
    // con prio 1, así que SIN source ganaba pobox_payments — justo al revés de
    // lo que dice el comentario de arriba. Por eso el botón del asesor (que
    // paga una advisor_payment_order) resolvía el MISMO id como la
    // pobox_payments de OTRO cliente y devolvía 403 "no es de un cliente tuyo"
    // (tarea 1183: apo 1307 de un cliente colisiona con la pobox 1307 de otro).
    // Ahora sin source gana advisor_payment_orders (prio 1 < 2), que es el caso
    // del botón del asesor; con source explícito cada rama gana la suya (prio 0).
    const r = await pool.query(
      `SELECT id, user_id, es_suyo FROM (
         SELECT pp2.id, pp2.user_id, (apo.advisor_id = $2) AS es_suyo,
                CASE WHEN $3 = 'advisor' THEN 0 ELSE 1 END AS prio
           FROM advisor_payment_orders apo
           JOIN pobox_payments pp2 ON pp2.id = apo.pobox_payment_id
          WHERE apo.id = $1 AND ($3::text = '' OR $3 = 'advisor')
         UNION ALL
         SELECT pp.id, pp.user_id,
                (COALESCE(u.advisor_id,0) = $2 OR COALESCE(u.referred_by_id,0) = $2) AS es_suyo,
                CASE WHEN $3 = 'client' THEN 0 ELSE 2 END AS prio
           FROM pobox_payments pp JOIN users u ON u.id = pp.user_id
          WHERE pp.id = $1 AND ($3::text = '' OR $3 = 'client')
       ) q ORDER BY prio LIMIT 1`,
      [orderId, aid, source]
    );
    if (r.rowCount === 0) return res.status(404).json({ error: 'Orden no encontrada' });
    const ord = r.rows[0];
    if (!todas && ord.es_suyo !== true) return res.status(403).json({ error: 'Esa orden no es de un cliente tuyo' });

    // Delegar en el camino del cliente, con el CLIENTE como dueño del monedero.
    const { applyWalletToPoboxOrder } = await import('./poboxPaymentController');
    const fakeReq: any = {
      user: { userId: Number(ord.user_id) },
      params: { id: String(ord.id) },
      body: req.body,
    };
    return applyWalletToPoboxOrder(fakeReq, res);
  } catch (e: any) {
    console.error('[advisorApplyWalletToOrder]', e?.message);
    return res.status(500).json({ error: 'No se pudo aplicar el saldo', message: e?.message });
  }
};

export const getAdvisorPaymentOrderDetail = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureTable();
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });
    const { id } = req.params;
    // Desambigua colisiones de id entre advisor_payment_orders y pobox_payments
    const source = req.query.source === 'client' || req.query.source === 'advisor'
      ? String(req.query.source) : null;

    // Obtener la orden (apo o pobox_payments) — reusamos la lógica del list filtrando por id
    const orderRes = await pool.query(`
      SELECT * FROM (
        SELECT
          apo.id, apo.folio, 'advisor' AS created_by,
          apo.client_id, apo.client_name, apo.client_box_id,
          apo.package_uids, apo.trackings, apo.notes, apo.total_mxn,
          apo.status, apo.payment_reference, apo.pobox_payment_id,
          apo.created_at, apo.advisor_id,
          -- Misma lectura que abajo: la orden del asesor apunta al cobro real.
          COALESCE((SELECT pp2.wallet_applied FROM pobox_payments pp2 WHERE pp2.id = apo.pobox_payment_id), 0) AS wallet_applied,
          COALESCE((SELECT pp2.credit_applied FROM pobox_payments pp2 WHERE pp2.id = apo.pobox_payment_id), 0) AS credit_applied,
          -- El tipo de cambio con el que se cotizo, sellado al crear la orden.
          -- NULL en las de antes del 20-nov-2026: ahi se deriva del monto.
          (SELECT pp2.tipo_cambio_usd FROM pobox_payments pp2 WHERE pp2.id = apo.pobox_payment_id) AS tipo_cambio_usd
        FROM advisor_payment_orders apo
        WHERE apo.id = $1 AND ($4::bool OR apo.advisor_id = $2)
        UNION ALL
        SELECT
          pp.id, NULL AS folio, 'client' AS created_by,
          pp.user_id AS client_id, u.full_name AS client_name, u.box_id AS client_box_id,
          COALESCE(pp.package_ids, '[]'::jsonb) AS package_uids,
          '[]'::jsonb AS trackings,
          NULL AS notes, pp.amount AS total_mxn, pp.status, pp.payment_reference,
          pp.id AS pobox_payment_id, pp.created_at, $2::int AS advisor_id,
          -- Saldo a favor que ya se descontó de esta orden. El monto guardado es
          -- el NETO, así que sin este dato el documento enseña unos subtotales
          -- que suman más que el total a pagar y parece un error de suma. Fue lo
          -- que pasó con RO-8183B26D: dos equipos revisaron tres días una
          -- diferencia que era justo el monedero del cliente (tarea 634).
          COALESCE(pp.wallet_applied, 0) AS wallet_applied,
          COALESCE(pp.credit_applied, 0) AS credit_applied,
          pp.tipo_cambio_usd
        FROM pobox_payments pp
        JOIN users u ON u.id = pp.user_id
        WHERE pp.id = $1 AND ($4::bool OR u.advisor_id = $2 OR u.referred_by_id = $2)
      ) o
      WHERE ($3::text IS NULL OR o.created_by = $3)
      LIMIT 1
    `, [id, aid, source, veTodasLasOrdenes(req)]);

    if (orderRes.rowCount === 0) {
      return res.status(404).json({ error: 'Orden no encontrada' });
    }
    const order = orderRes.rows[0];
    // Monto BRUTO de la orden. En la rama 'client' del UNION, total_mxn es
    // pp.amount: lo que falta por transferir, ya neteado del saldo a favor y de
    // la linea de credito. El desglose de abajo se arma contra este bruto; si se
    // arma contra el neto, la diferencia contra la suma de las guias se imprime
    // como "Descuento aplicado" por el total completo (TKT-2026-3299).
    const montoBrutoOrden = (Number(order.total_mxn) || 0)
      + (Number(order.credit_applied) || 0)
      + (Number(order.wallet_applied) || 0);

    // Extraer IDs de packages desde package_uids (PKG-XX, MAR-XX, DHL-XX, o int)
    const uids: any[] = Array.isArray(order.package_uids) ? order.package_uids : [];
    const pkgIds: number[] = [];
    const marIds: number[] = [];
    const dhlIds: number[] = [];
    // Ids SIN prefijo (órdenes creadas por el cliente: pobox_payments.package_ids).
    // NO se puede asumir que son de `packages`: COLISIONAN con dhl_shipments y la
    // cotización salía con guías AIR equivocadas y $0.00 (caso UW-8235EE10).
    const bareIds: number[] = [];
    for (const u of uids) {
      const s = String(u);
      if (s.startsWith('PKG-')) pkgIds.push(parseInt(s.slice(4)));
      else if (s.startsWith('MAR-')) marIds.push(parseInt(s.slice(4)));
      else if (s.startsWith('DHL-')) dhlIds.push(parseInt(s.slice(4)));
      else if (/^\d+$/.test(s)) bareIds.push(parseInt(s));
      // (bareIds se enruta abajo según el servicio autoritativo de la orden)
    }
    if (bareIds.length > 0) {
      // Servicio autoritativo: service_type_cfg de la orden o openpay_webhook_logs.
      let svc = String((order as any).service_type_cfg || '').toUpperCase();
      if (!svc && (order as any).payment_reference) {
        const svcRes = await pool.query(
          `SELECT service_type FROM openpay_webhook_logs
            WHERE transaction_id = $1 AND service_type IS NOT NULL
            ORDER BY id DESC LIMIT 1`,
          [(order as any).payment_reference]
        ).catch(() => ({ rows: [] as any[] }));
        svc = String(svcRes.rows[0]?.service_type || '').toUpperCase();
      }
      // De que tabla es cada id se decide por DE QUIEN ES, no por el servicio
      // que la orden trae escrito. Ese campo puede estar mal —una orden de DHL
      // nacio marcada 'POBOX_USA'— y entonces el id se iba a `packages`, donde
      // ese mismo numero es el paquete de otro cliente: la cotizacion le mostro
      // al cliente una guia ajena, con otro peso y otras medidas, y no pudo
      // reconocer la suya para pagarla (tarea 1036).
      const clasif = await clasificarIdsDeOrden((order as any).client_id, bareIds, svc);
      pkgIds.push(...clasif.pkgIds);
      dhlIds.push(...clasif.dhlIds);
      marIds.push(...clasif.marIds);
      if (clasif.sinDueno.length > 0) {
        // No son de este cliente en ninguna tabla (guia borrada, cliente
        // fusionado...). Ahi no hay a quien preguntarle: se deja el reparto de
        // siempre, por el servicio de la orden, y queda el aviso en el log.
        console.warn('[orden detalle] ids que no son del cliente', (order as any).client_id,
          'en ninguna tabla:', clasif.sinDueno.join(', '), '- se reparten por el servicio', svc || '(ninguno)');
        if (svc === 'AA_DHL') dhlIds.push(...clasif.sinDueno);
        else if (svc === 'SEA_CHN_MX') marIds.push(...clasif.sinDueno);
        else pkgIds.push(...clasif.sinDueno);
      }
    }

    // Tipo de cambio aereo vigente: el MISMO que usa la columna Monto del panel
    // del asesor, para que el desglose sume lo que la fila ya muestra.
    //
    // Hace falta porque el importe de una guia aerea salia en $0.00: la cadena
    // de respaldo de abajo mira pobox_service_cost, assigned_cost_mxn y
    // saldo_pendiente, y en aereo los tres vienen vacios —el precio vive en
    // air_sale_price, que esta en DOLARES—. Medido el 19-nov-2026 sobre las
    // ordenes de los ultimos 90 dias: 68 de 68 guias aereas quedaban en cero,
    // contra 1,197 de 1,202 de PO Box que si traian importe (tarea 1084).
    let tcAereo = 0;
    try {
      const tcRes = await pool.query(
        `SELECT tipo_cambio_final FROM exchange_rate_config
          WHERE servicio = 'tdi' AND estado = true LIMIT 1`
      );
      tcAereo = parseFloat(tcRes.rows[0]?.tipo_cambio_final) || 0;
    } catch (e: any) {
      console.warn('[payment-orders] no pude leer el tipo de cambio aereo:', e?.message);
    }

    // Tipo de cambio de ESTA orden. El sellado al crearla manda; las ordenes
    // anteriores al 20-nov-2026 no lo tienen y mas abajo se deriva del propio
    // monto, que es el unico testigo que quedo de con cuanto se cotizo.
    const tcSellado = parseFloat((order as any).tipo_cambio_usd) || 0;

    // Para packages: traer master + hijos con desglose POBOX (n_level, USD, MXN)
    const items: any[] = [];
    if (pkgIds.length > 0) {
      const pkgRes = await pool.query(`
        SELECT
          p.id, p.tracking_internal, p.is_master, p.master_id, p.child_no,
          p.weight, p.pkg_length, p.pkg_width, p.pkg_height,
          p.long_cm, p.width_cm, p.height_cm, p.description,
          p.pobox_tarifa_nivel, p.pobox_venta_usd, p.pobox_service_cost,
          p.assigned_cost_mxn, p.saldo_pendiente, p.monto_pagado,
          p.air_sale_price, p.registered_exchange_rate,
          -- Para abrir el importe de cada guia en la cotizacion: dolares, precio
          -- por kilo, volumetrico y peso cobrable (tarea 1086).
          p.air_price_per_kg, p.air_chargeable_weight, p.air_tariff_type, p.single_volume,
          p.service_type::text AS service_type,
          p.box_number, p.total_boxes
        FROM packages p
        WHERE p.id = ANY($1::int[])
           OR p.master_id = ANY($1::int[])
        ORDER BY p.master_id NULLS FIRST, p.id
      `, [pkgIds]);

      // Agrupar por master
      const masters = pkgRes.rows.filter((r: any) => pkgIds.includes(r.id));
      for (const m of masters) {
        const children = pkgRes.rows.filter((r: any) => r.master_id === m.id);
        const tc = parseFloat(m.registered_exchange_rate) || (children.find((c: any) => c.registered_exchange_rate) as any)?.registered_exchange_rate || 18.5;
        // Precio de una guia aerea en pesos. Solo aplica cuando la guia trae
        // air_sale_price (aereo/TDI); en PO Box viene vacio y da 0, que es lo
        // que la cadena de respaldo ya devolvia.
        // Importe ya guardado en pesos. En una caja reempacada el precio bueno
        // es assigned_cost_mxn (el reempaque completo); en las demas manda
        // pobox_service_cost. Si los dos vienen vacios, el precio vive en
        // dolares y lo convierte ventaAereaMxn.
        //
        // El SALDO no entra cuando el precio vive en dolares. El saldo de una
        // guia aerea es una conversion congelada: se escribe con el tipo de
        // cambio que hubiera ese dia y ya no se vuelve a tocar. La orden, en
        // cambio, se cotiza con el suyo y lo sella. Cuando los dos dias no son
        // el mismo, el documento se contradice solo: cinco cajas impresas a
        // 19.23 sumaban $66,920.39 bajo un "TOTAL A PAGAR" de $67,198.80, y los
        // $278.41 de diferencia no los explicaba nada (tarea 1092). Para esas
        // guias manda la conversion de abajo, con el TC de la orden.
        const ventaGuardadaMxn = (g: any): number => {
          const enDolares = (parseFloat(g?.air_sale_price) || 0) > 0;
          // En aereo/TDI el precio del renglon vive en air_sale_price (USD). En
          // esas guias assigned_cost_mxn y saldo_pendiente pueden traer OTRA cosa
          // -el flete nacional quedo guardado en la caja ($400)- asi que NO se usan
          // como venta: manda ventaAereaMxn (usd x TC), igual que el historial del
          // cliente. Antes el primer renglon de una orden aerea salia con el flete
          // ($400) en vez de su precio real, y el ultimo renglon absorbia el resto
          // (tarea 1188).
          if (enDolares) return parseFloat(g.pobox_service_cost) || 0;
          const saldo = parseFloat(g.saldo_pendiente) || 0;
          return (g.is_master && children.length > 0)
            ? (parseFloat(g.assigned_cost_mxn) || parseFloat(g.pobox_service_cost) || saldo || 0)
            : (parseFloat(g.pobox_service_cost) || parseFloat(g.assigned_cost_mxn) || saldo || 0);
        };

        const ventaAereaMxn = (g: any): number => {
          const usd = parseFloat(g?.air_sale_price) || 0;
          if (usd <= 0) return 0;
          // El de la guia primero, luego el SELLADO EN LA ORDEN, y solo al
          // final el vigente: el vigente es el de hoy, no el de la cotizacion,
          // y con el la misma orden reimpresa cambiaba de numero cada dia
          // (tarea 1092).
          const tcGuia = parseFloat(g?.registered_exchange_rate) || tcSellado
            || tcAereo || parseFloat(String(tc)) || 18.5;
          return usd * tcGuia;
        };
        // REPACK (US-REPACK-*): UNA caja consolidada; sus hijas van adentro y NO se
        // cobran por separado (el master lleva el precio del reempaque). Multi-pieza
        // NORMAL (US-XXXX con -0001, -0002…): cada hija tiene su PROPIO costo y el
        // master es la suma → hay que mostrar el costo por caja, no $0.
        const isRepack = !!m.is_master && /^US-REPACK-/i.test(String(m.tracking_internal || ''));
        // El TC del renglon NO se cae al de la configuracion vigente: ese es el
        // de hoy, no el de la cotizacion, y reimprimir una orden del 19-nov la
        // habria sacado a 19.23 cuando se cobro a 18.93. Si la orden no lo trae
        // sellado y la guia tampoco, queda en cero y mas abajo se deriva del
        // propio monto de la orden; si ni eso, sale en blanco (tarea 1086).
        // El TC de la propia guia va PRIMERO: es el que se le pacto y cotizo
        // (tarea 1070). El sellado de la orden entra cuando la guia no trae el
        // suyo, que es el caso normal.
        // 📦 Y si el MASTER no trae el suyo, el de sus cajas antes que el de
        // la orden. En PO Box multipieza el precio y el tipo de cambio viven en
        // la CAJA -cada una con su nivel y su tarifa- y al master no se le
        // sella ninguno: sale en cero. La columna de dolares se deriva de los
        // pesos entre el TC de la fila, asi que con el de la orden -que es el
        // vigente del dia en que se imprime- una caja de nivel 1 cotizada a
        // 19.38 se enseñaba en $19.79 USD en vez de los $19.99 del tarifario.
        // El total en pesos siempre estuvo bien; lo que mentia era la columna.
        // "La diferencia es de centavos, pero es menor al que aparece en los
        // costos establecidos en el tarifario" (tarea 1126).
        const tcDeLasCajas = children.reduce(
          (v: number, c: any) => v || (parseFloat(c.registered_exchange_rate) || 0), 0);
        const tcDeLaFila = parseFloat(m.registered_exchange_rate) || tcDeLasCajas || tcSellado || 0;
        // Lo que cobra el renglon, en pesos. Se calcula ANTES del desglose
        // porque el desglose abre justo ese importe: sus columnas tienen que
        // sumar lo mismo que la fila enseña (1086).
        const ventaMasterMxn = ventaGuardadaMxn(m) || ventaAereaMxn(m);
        items.push({
          ...desgloseDeGuia(m, tcDeLaFila, ventaMasterMxn),
          id: m.id,
          tracking: m.tracking_internal,
          service_type: m.service_type,
          description: m.description,
          weight: parseFloat(m.weight) || 0,
          lengthCm: parseFloat(m.pkg_length) || parseFloat(m.long_cm) || 0,
          widthCm: parseFloat(m.pkg_width) || parseFloat(m.width_cm) || 0,
          heightCm: parseFloat(m.pkg_height) || parseFloat(m.height_cm) || 0,
          is_master: m.is_master,
          total_boxes: m.total_boxes || (children.length || 1),
          tipo: etiquetaDeServicio(m.service_type),
          venta_usd: parseFloat(m.pobox_venta_usd) || children.reduce((s: number, c: any) => s + (parseFloat(c.pobox_venta_usd) || 0), 0),
          // REPACK (master con hijas): se cobra el precio del reempaque completo
          // = assigned_cost_mxn ($1576.19), NO pobox_service_cost (costo interno).
          // Las hijas van adentro y NO se cobran por separado (venta_mxn = null).
          venta_mxn: ventaMasterMxn,
          // Dolares que hubo que convertir para este renglon. Se usa mas abajo
          // para que el desglose sume EXACTO lo que cobra la orden.
          air_usd: ventaGuardadaMxn(m) > 0 ? 0 : (parseFloat(m.air_sale_price) || 0),
          exchange_rate: parseFloat(tc) || 18.5,
          children: children.map((c: any) => {
            // Misma regla aerea que el master: si la caja cobra en dolares, su
            // precio es air_sale_price x TC, no assigned_cost_mxn/saldo (que en
            // aereo pueden traer el flete) (tarea 1188).
            const hijaEnDolares = (parseFloat(c.air_sale_price) || 0) > 0;
            const ventaHijaMxn = isRepack
              ? 0
              : (hijaEnDolares
                  ? (parseFloat(c.pobox_service_cost) || ventaAereaMxn(c))
                  : (parseFloat(c.pobox_service_cost) || parseFloat(c.assigned_cost_mxn)
                     || parseFloat(c.saldo_pendiente) || ventaAereaMxn(c)));
            return ({
            // Cada caja con el SUYO: dos cajas de la misma guia pueden haberse
            // costeado en dias distintos, y entonces el TC del master no
            // explica el importe de las dos (tarea 1126).
            ...desgloseDeGuia(
              { ...c, service_type: c.service_type || m.service_type },
              parseFloat(c.registered_exchange_rate) || tcDeLaFila,
              ventaHijaMxn),
            id: c.id,
            tracking: c.tracking_internal,
            child_no: c.child_no,
            n_level: c.pobox_tarifa_nivel ? `N${c.pobox_tarifa_nivel}` : null,
            venta_usd: parseFloat(c.pobox_venta_usd) || 0,
            // REPACK → sin monto por hija (van dentro del master). Multi-pieza normal →
            // costo individual de la caja (pobox_service_cost).
            venta_mxn: isRepack ? null : ventaHijaMxn,
            weight: parseFloat(c.weight) || 0,
            lengthCm: parseFloat(c.pkg_length) || parseFloat(c.long_cm) || 0,
            widthCm: parseFloat(c.pkg_width) || parseFloat(c.width_cm) || 0,
            heightCm: parseFloat(c.pkg_height) || parseFloat(c.height_cm) || 0,
            description: c.description,
          });
          }),
        });
      }
    }

    if (marIds.length > 0) {
      const marRes = await pool.query(`
        SELECT mo.id, mo.ordersn AS tracking, mo.bl_number, mo.goods_name AS description,
               mo.weight, mo.cbm, mo.assigned_cost_mxn, mo.saldo_pendiente, mo.monto_pagado
        FROM maritime_orders mo WHERE mo.id = ANY($1::int[])
      `, [marIds]);
      for (const m of marRes.rows) {
        items.push({
          id: m.id, tracking: m.tracking, service_type: 'SEA_CHN_MX',
          description: m.description, weight: parseFloat(m.weight) || 0,
          tipo: 'MARITIMO', cbm: parseFloat(m.cbm) || 0,
          venta_mxn: parseFloat(m.assigned_cost_mxn) || parseFloat(m.saldo_pendiente) || 0,
          children: [],
        });
      }
    }

    if (dhlIds.length > 0) {
      const dhlRes = await pool.query(`
        SELECT ds.id, ds.inbound_tracking AS tracking, ds.secondary_tracking,
               ds.description, ds.weight_kg AS weight,
               ds.total_cost_mxn, ds.saldo_pendiente, ds.monto_pagado,
               ds.import_cost_usd, ds.exchange_rate, ds.import_tax_mxn, ds.national_cost_mxn,
               ds.import_cost_mxn,
               COALESCE(ds.length_cm, 0) AS length_cm, COALESCE(ds.width_cm, 0) AS width_cm,
               COALESCE(ds.height_cm, 0) AS height_cm,
               COALESCE(ds.national_carrier, a.carrier_config->>'dhl') AS national_carrier
        FROM dhl_shipments ds
        LEFT JOIN addresses a ON a.id = ds.delivery_address_id
        -- Con el costo retenido no entra a la cotización: el número todavía no
        -- es el real (tarea 573).
        WHERE ds.id = ANY($1::int[]) AND COALESCE(ds.costo_retenido, FALSE) = FALSE
      `, [dhlIds]);
      const carrierMap: Record<string, string> = { paquete_express: 'Paquete Express', paquete_express_pc: 'Paquete Express (PC)', pqtx_cod: 'Paquete Express (PC)', dhl: 'DHL', estafeta: 'Estafeta', fedex: 'FedEx', local: 'EntregaX Local', entregax_local: 'EntregaX Local', entregax_local_mty: 'EntregaX Local MTY', entregax_local_cdmx: 'EntregaX Local CDMX', pickup: 'Pick Up', ocurre: 'Ocurre' };
      const carrierLabel = (c: any): string => { const k = String(c || '').toLowerCase().trim(); if (!k) return 'DHL'; return carrierMap[k] || String(c).replace(/[_-]+/g, ' ').replace(/\b\w/g, (mm: string) => mm.toUpperCase()); };
      for (const d of dhlRes.rows) {
        items.push({
          id: d.id, tracking: d.secondary_tracking || d.tracking, service_type: 'AA_DHL',
          description: d.description, weight: parseFloat(d.weight) || 0,
          // Medidas: faltaban en esta consulta y la columna salía siempre en "—".
          lengthCm: parseFloat(d.length_cm) || 0,
          widthCm: parseFloat(d.width_cm) || 0,
          heightCm: parseFloat(d.height_cm) || 0,
          // Paquetería nacional real (Paquete Express, etc.), no el fijo "DHL".
          tipo: carrierLabel(d.national_carrier),
          national_carrier: d.national_carrier || null,
          // Importación (ya trae el impuesto) + paquetería. total_cost_mxn no
          // sirve como cobro: en unas guías incluye la paquetería y en otras no.
          venta_mxn: (() => {
            const imp = parseFloat(d.import_cost_mxn) || 0;
            const usdTc = (parseFloat(d.import_cost_usd) || 0) * (parseFloat(d.exchange_rate) || 0);
            const base = imp > 0 ? imp : (usdTc > 0 ? usdTc + (parseFloat(d.import_tax_mxn) || 0) : (parseFloat(d.total_cost_mxn) || parseFloat(d.saldo_pendiente) || 0));
            return Math.round((base + (parseFloat(d.national_cost_mxn) || 0)) * 100) / 100;
          })(),
          // Desglose de la guía: sin esto la cotización enseñaba un monto y un
          // total distintos sin explicar de dónde salía la diferencia
          // (TKT-2026-2365).
          import_cost_usd: parseFloat(d.import_cost_usd) || 0,
          exchange_rate: parseFloat(d.exchange_rate) || 0,
          import_tax_mxn: parseFloat(d.import_tax_mxn) || 0,
          national_cost_mxn: parseFloat(d.national_cost_mxn) || 0,
          children: [],
        });
      }
    }

    // Desglose de costos para la cotización/PDF (mismo criterio que el historial
    // del cliente): Paquetería y GEX desde las guías PO Box top-level; Cargos Extra
    // por tracking (master + hijas); PO Box como remanente para reconciliar el TOTAL.
    // `paqueteria_collect` distingue "no hay flete" de "el flete lo paga el
    // cliente al recibir". Sin ese dato la cotización simplemente omitía la
    // línea del envío nacional y el asesor la leía como un cobro faltante
    // (TKT-2026-2266: guía con Estafeta por cobrar y $0 de flete).
    // El desglose tiene que SUMAR lo que cobra la orden.
    //
    // Los renglones aereos no traen su importe en pesos —el precio vive en
    // dolares— asi que hay que convertirlos. Convertirlos con el tipo de cambio
    // DE HOY no sirve: la orden se cotizo con el de SU dia, y el documento
    // acabaria con unos renglones que suman una cosa y un "TOTAL A PAGAR" que
    // dice otra. En una orden de 15 guias aereas la diferencia era de $1,547.44
    // contra un total de $99,463.04, sin nada que la explicara.
    //
    // Asi que el tipo de cambio se saca de la propia orden: lo que queda por
    // repartir, entre los dolares que hay que convertir. El sobrante del redondeo
    // se carga al ultimo renglon para que cuadre al centavo. Si el numero que
    // sale no es un tipo de cambio creible, se deja la conversion de siempre.
    let tcDerivadoDeLaOrden = 0;
    const cost_breakdown = {
      // `extra` es el NETO (cargos menos descuentos) y se conserva tal cual
      // porque ya lo consumen la app y el portal del cliente. Los dos campos
      // nuevos lo abren en sus partes: un descuento imprimiéndose bajo la
      // etiqueta "Cargos Extra" y en negativo era justo lo que hacía pensar a
      // los asesores que el costo estaba mal (tarea 282).
      pobox: 0, paqueteria: 0, gex: 0, extra: 0,
      cargos_extra: 0, descuento: 0,
      // Diferencia entre lo que suman los componentes PO Box y el total que
      // cobró la orden (tarea 1209). Normalmente 0; se usa cuando el total
      // congelado de la orden no cuadra con el flete/servicio actual.
      ajuste: 0,
      paqueteria_collect: false, paqueteria_carrier: '' as string,
      // DHL se desglosa aparte: su cobro es importación + impuesto de aduana +
      // última milla, no servicio PO Box.
      dhl_importacion: 0, dhl_impuesto: 0, dhl_paqueteria: 0,
      dhl_total_guias: 0, dhl_ajuste: 0, dhl_tc: 0,
    };
    try {
      if (pkgIds.length > 0) {
        const topRes = await pool.query(`
          SELECT COALESCE(national_shipping_cost, 0) AS ship,
                 COALESCE(gex_total_cost, 0) AS gex,
                 COALESCE(is_collect, false) AS is_collect,
                 COALESCE(NULLIF(collect_carrier,''), NULLIF(national_carrier,'')) AS carrier,
                 service_type::text AS svc
          FROM packages WHERE id = ANY($1::int[])
        `, [pkgIds]);
        for (const r of topRes.rows) {
          // Aereo/TDI: la ultima milla YA va incluida en el flete aereo, asi que
          // no se cobra envio nacional aparte (aun con national_shipping_cost
          // guardado, p. ej. el $400 de eVISA). El total canonico ya lo excluye
          // (FLETE_INCLUYE_ENTREGA); aqui se omite del desglose para que NO
          // aparezca el apartado fantasma de "Envio nacional" que confunde al
          // cliente aunque no sume al total (tarea 1275).
          const esAereoTdi = /AIR|TDI/i.test(String(r.svc || ''));
          if (!esAereoTdi) cost_breakdown.paqueteria += Number(r.ship) || 0;
          cost_breakdown.gex += Number(r.gex) || 0;
          if (r.is_collect) {
            cost_breakdown.paqueteria_collect = true;
            if (r.carrier && !cost_breakdown.paqueteria_carrier) {
              cost_breakdown.paqueteria_carrier = String(r.carrier);
            }
          }
        }
        const trkRes = await pool.query(`
          SELECT tracking_internal FROM packages
          WHERE id = ANY($1::int[]) OR master_id = ANY($1::int[])
        `, [pkgIds]);
        const trks = trkRes.rows.map((r: any) => r.tracking_internal).filter(Boolean).map(String);
        if (trks.length > 0) {
          const ch = await pool.query(
            `SELECT tipo, monto, COALESCE(moneda, 'MXN') AS moneda
               FROM guias_ajustes_financieros
             WHERE activo = true AND guia_tracking = ANY($1::text[])
               -- Un cargo que ya se cobro en su PROPIA orden trae esa referencia
               -- encima (28 de los 208 activos son asi: un cargo sobre una guia
               -- ya pagada sale como orden CEX independiente). Sumarlo aqui lo
               -- cobraba dos veces en el documento: la UW-2744302F imprimia
               -- $16,538.76 de cargos sobre un total de $7,819.85, que es justo
               -- el monto de su CEX (tarea 1086).
               AND (payment_reference IS NULL OR payment_reference = $2)`,
            [trks, (order as any).payment_reference || null]
          );
              // Un ajuste puede estar capturado en DOLARES: de los 208 activos,
              // 139 traen moneda USD. La cotizacion los sumaba sin mirar la
              // moneda, asi que un cargo de 78.26 USD se imprimia como "$78.26"
              // en un documento en pesos —un decimo de lo que es— y la
              // diferencia terminaba escondida en el renglon del servicio. El
              // total no cambia: cambia de que renglon cuelga (tarea 1086).
          const tcParaAjustes = tcSellado || tcAereo || 0;
          for (const c of ch.rows) {
            const crudo = Number(c.monto) || 0;
            const monto = String(c.moneda).toUpperCase() === 'USD' && tcParaAjustes > 0
              ? +(crudo * tcParaAjustes).toFixed(2)
              : crudo;
            if (c.tipo === 'descuento') {
              cost_breakdown.descuento -= monto;   // negativo: resta del total
              cost_breakdown.extra -= monto;
            } else {
              cost_breakdown.cargos_extra += monto;
              cost_breakdown.extra += monto;
            }
          }
        }
      }
      // Guías DHL de la orden: se suman sus tres componentes por separado.
      const dhlItems = items.filter((it: any) => it.service_type === 'AA_DHL');
      if (dhlItems.length > 0) {
        for (const it of dhlItems) {
          cost_breakdown.dhl_importacion += (Number(it.import_cost_usd) || 0) * (Number(it.exchange_rate) || 0);
          cost_breakdown.dhl_impuesto   += Number(it.import_tax_mxn) || 0;
          cost_breakdown.dhl_paqueteria += Number(it.national_cost_mxn) || 0;
          cost_breakdown.dhl_total_guias += Number(it.venta_mxn) || 0;
          if (!cost_breakdown.dhl_tc) cost_breakdown.dhl_tc = Number(it.exchange_rate) || 0;
        }
        const redondear = (n: number) => Math.round(n * 100) / 100;
        cost_breakdown.dhl_importacion = redondear(cost_breakdown.dhl_importacion);
        // Diferencia entre lo que suman las guías y lo que se está cobrando:
        // un descuento pactado, un ajuste manual. Se imprime en vez de dejar
        // que el cliente adivine por qué el total no cuadra con el renglón.
        cost_breakdown.dhl_ajuste = redondear(montoBrutoOrden - cost_breakdown.dhl_total_guias);
      }
      // PO Box / aéreo. Antes PO Box se DERIVABA como total − flete − gex − extra,
      // y salía NEGATIVO cuando la orden se generó antes de sellar el flete: su
      // total congelado no alcanza el flete actual de la guía, así que la resta se
      // iba abajo de cero y el PDF mostraba un servicio PO Box negativo (tarea
      // 1209). Ahora, cuando no cuadra, se muestra el servicio PO Box REAL (lo que
      // suman los renglones) y la diferencia contra el total cobrado va como línea
      // de 'ajuste', igual que DHL. El caso normal queda idéntico: ajuste = 0 y
      // PO Box = el derivado de siempre. No se mueve ningún dato cobrado.
      if (dhlItems.length === 0) {
        const poboxRealRow = (await pool.query(
          `SELECT COALESCE(SUM(COALESCE(pobox_service_cost, 0)), 0) AS pobox
             FROM packages p
            WHERE (p.id = ANY($1::int[]) AND NOT EXISTS (SELECT 1 FROM packages c WHERE c.master_id = p.id))
               OR p.master_id = ANY($1::int[])`, [pkgIds])).rows[0];
        const poboxReal = Number(poboxRealRow?.pobox) || 0;
        const derivado = montoBrutoOrden
          - cost_breakdown.paqueteria - cost_breakdown.gex - cost_breakdown.extra;
        if (poboxReal > 0 && Math.abs(derivado - poboxReal) >= 0.5) {
          cost_breakdown.pobox = Math.round(poboxReal * 100) / 100;
          cost_breakdown.ajuste = Math.round((derivado - poboxReal) * 100) / 100;
        } else {
          cost_breakdown.pobox = Math.round(derivado * 100) / 100;
          cost_breakdown.ajuste = 0;
        }
      } else {
        cost_breakdown.pobox = montoBrutoOrden
          - cost_breakdown.paqueteria - cost_breakdown.gex - cost_breakdown.extra;
      }
    } catch (e) {
      console.error('[payment-orders] detail cost_breakdown:', e);
    }

    // Destino real de la entrega. La cotización lo tenía fijo en "Monterrey,
    // N.L." y mostraba esa ciudad aunque el paquete fuera a otro estado
    // (TKT-2026-2266: guía con entrega en Veracruz que decía Monterrey).
    let destino: string | null = null;
    try {
      if (pkgIds.length > 0) {
        const dRes = await pool.query(`
          SELECT a.city, a.state
            FROM packages p
            JOIN addresses a ON a.id = COALESCE(p.delivery_address_id, p.assigned_address_id)
           WHERE p.id = ANY($1::int[])
           LIMIT 1`, [pkgIds]);
        const d = dRes.rows[0];
        if (d?.city) destino = [d.city, d.state].filter(Boolean).join(', ');
      }
      if (!destino && dhlIds.length > 0) {
        const dRes = await pool.query(`
          SELECT a.city, a.state
            FROM dhl_shipments ds
            JOIN addresses a ON a.id = ds.delivery_address_id
           WHERE ds.id = ANY($1::int[])
           LIMIT 1`, [dhlIds]);
        const d = dRes.rows[0];
        if (d?.city) destino = [d.city, d.state].filter(Boolean).join(', ');
      }
    } catch (e) {
      console.warn('[payment-orders] destino:', (e as Error).message);
    }

    // El desglose tiene que SUMAR lo que cobra la orden.
    //
    // Los renglones aereos no traen su importe en pesos —el precio vive en
    // dolares— asi que hay que convertirlos. Convertirlos con el tipo de cambio
    // DE HOY no sirve: la orden se cotizo con el de SU dia, y el documento
    // acabaria con unos renglones que suman una cosa y un "TOTAL A PAGAR" que
    // dice otra. En una orden de 15 guias aereas la diferencia era de $1,547.44
    // contra un total de $99,463.04, sin nada que la explicara (tarea 1084).
    //
    // Asi que el tipo de cambio se saca de la propia orden: lo que queda por
    // repartir, entre los dolares que hay que convertir. Lo que se reparte es
    // SOLO el servicio —`cost_breakdown.pobox`—, no el total: el flete, el GEX y
    // los cargos extra se imprimen en sus propios renglones mas abajo, y
    // repartirlos otra vez entre las guias los cobraba dos veces en el documento
    // (tarea 1086). El sobrante del redondeo se carga al ultimo renglon para que
    // cuadre al centavo. Si el numero que sale no es un tipo de cambio creible,
    // se deja la conversion de siempre.
    const renglonesEnDolares = items.filter((i: any) => (Number(i.air_usd) || 0) > 0);
    if (renglonesEnDolares.length > 0) {
      const dolares = renglonesEnDolares.reduce((a: number, i: any) => a + Number(i.air_usd), 0);
      const yaEnPesos = items.reduce(
        (a: number, i: any) => a + ((Number(i.air_usd) || 0) > 0 ? 0 : (Number(i.venta_mxn) || 0)), 0);
      const porRepartir = (Number(cost_breakdown.pobox) || montoBrutoOrden) - yaEnPesos;
      const tcDeLaOrden = dolares > 0 ? porRepartir / dolares : 0;
      // Con TC sellado (ordenes desde 20-nov-2026) cada renglon aereo ya quedo en
      // air_sale_price x ese TC -el precio con el que se cotizo y el que enseña el
      // historial del cliente-. Repartir aqui el "pobox" (total menos flete) lo
      // recalculaba a un TC derivado mas bajo y bajaba el precio por caja; el
      // flete aereo va incluido, no se resta. Solo se reparte cuando la orden NO
      // trae TC sellado -las de antes del 20-nov-2026, donde el TC se deriva del
      // propio monto- (tarea 1188).
      if (tcDeLaOrden > 5 && tcDeLaOrden < 50 && !(tcSellado > 0)) {
        let acumulado = 0;
        renglonesEnDolares.forEach((i: any, idx: number) => {
          const parte = idx === renglonesEnDolares.length - 1
            ? +(porRepartir - acumulado).toFixed(2)
            : +(Number(i.air_usd) * tcDeLaOrden).toFixed(2);
          acumulado += parte;
          i.venta_mxn = parte;
        });
        // Si la orden no trae TC sellado —las de antes del 20-nov-2026—, el
        // candidato a imprimir es este: el que sale de su propio monto. Leerlo de
        // la configuracion vigente seria mentir sobre el documento, porque esa
        // configuracion cambia: el 19-nov estaba en 18.93 y el 20 en 19.23, y el
        // mismo folio reimpreso habria dicho 19.23.
        if (!(tcSellado > 0)) tcDerivadoDeLaOrden = +tcDeLaOrden.toFixed(4);
      }
    }
    for (const i of items as any[]) delete i.air_usd;

    // El tipo de cambio derivado ya sale limpio: el reparto de arriba dejo fuera
    // el flete, el GEX y los cargos extra, asi que lo que se dividio entre los
    // dolares es solo el servicio. Sin eso daba 23.10 en el lote de la tarea
    // 1081 sobre una cotizacion hecha a 18.40.
    if (tcDerivadoDeLaOrden > 0) {
      for (const i of items as any[]) {
        if (!(Number(i.tc) > 0)) i.tc = tcDerivadoDeLaOrden;
        for (const c of (i.children || [])) if (!(Number(c.tc) > 0)) c.tc = tcDerivadoDeLaOrden;
      }
    }

    return res.json({ order, items, cost_breakdown, destino });
  } catch (e: any) {
    console.error('[payment-orders] detail:', e);
    return res.status(500).json({ error: 'Error al obtener detalle de orden' });
  }
};

// ─── FACTURACIÓN (solicitar factura de servicios para una orden) ─────────────
// El emisor (empresa) se resuelve por el tipo de servicio de la orden vía
// service_company_config (PO Box → Rodada). El receptor son los datos fiscales
// del cliente. createInvoice() resuelve emisor, timbra con Facturama y guarda.

// service_type_cfg (largo) → código corto que espera createInvoice
const SHORT_SERVICE: Record<string, string> = {
  POBOX_USA: 'po_box',
  SEA_CHN_MX: 'maritimo',
  AA_DHL: 'dhl',
  AIR_CHN_MX: 'aereo',
  TDI_EXPRESS: 'tdi',
  NATIONAL: 'terrestre',
};

// Carga una orden (advisor o cliente) verificando que pertenezca al asesor.
const loadOrderForAdvisor = async (id: any, aid: number, source: string | null) => {
  const r = await pool.query(`
    SELECT * FROM (
      SELECT apo.id, 'advisor' AS created_by, apo.client_id, apo.total_mxn,
             apo.payment_reference, apo.pobox_payment_id, apo.package_uids,
             COALESCE(apo.service_type_cfg, 'POBOX_USA') AS service_type_cfg,
             ppx.paid_at, ppx.status AS pay_status, ppx.factura_uuid
      FROM advisor_payment_orders apo
      LEFT JOIN pobox_payments ppx ON ppx.id = apo.pobox_payment_id
      WHERE apo.id = $1 AND apo.advisor_id = $2
      UNION ALL
      SELECT pp.id, 'client' AS created_by, pp.user_id AS client_id, pp.amount AS total_mxn,
             pp.payment_reference, pp.id AS pobox_payment_id,
             COALESCE(pp.package_ids, '[]'::jsonb) AS package_uids,
             'POBOX_USA' AS service_type_cfg,
             pp.paid_at, pp.status AS pay_status, pp.factura_uuid
      FROM pobox_payments pp
      JOIN users u ON u.id = pp.user_id
      WHERE pp.id = $1 AND (u.advisor_id = $2 OR u.referred_by_id = $2)
    ) o
    WHERE ($3::text IS NULL OR o.created_by = $3)
    LIMIT 1
  `, [id, aid, source]);
  return r.rows[0] || null;
};

const paymentIdOf = (order: any): string =>
  String(order.payment_reference || order.pobox_payment_id || `APO-${order.id}`);

/**
 * La factura de una orden. Se busca PRIMERO por el uuid que la orden guarda en
 * pobox_payments.factura_uuid, y solo despues por payment_id.
 *
 * payment_id no sirve como liga: viene NULL en 954 de las filas de
 * facturas_emitidas, y cuando trae algo no es la referencia de la orden sino la
 * del cobro que la origino. La RO-9171893A apunta a la factura 339, cuyo
 * payment_id dice 'PP-888268FF': buscar por payment_id no la encontraba y el
 * asesor recibia un 404 "Esta orden aun no tiene factura emitida" con la
 * factura timbrada y vigente delante (TKT-2026-3258).
 */
const facturaDeOrden = async (order: any, campos: string) => {
  const uuid = String(order?.factura_uuid || '').trim();
  if (uuid) {
    const r = await pool.query(
      `SELECT ${campos} FROM facturas_emitidas
        WHERE uuid_sat = $1 ORDER BY created_at DESC LIMIT 1`,
      [uuid]
    );
    if (r.rows[0]) return r.rows[0];
  }
  const r = await pool.query(
    `SELECT ${campos} FROM facturas_emitidas
      WHERE payment_id = $1 AND status = 'valid'
      ORDER BY created_at DESC LIMIT 1`,
    [paymentIdOf(order)]
  );
  return r.rows[0] || null;
};

// GET — info para el diálogo: monto, empresa emisora, datos fiscales del
// cliente y si la orden ya tiene factura.
export const getAdvisorOrderInvoiceInfo = async (req: Request, res: Response): Promise<any> => {
  try {
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });
    const { id } = req.params;
    const source = req.query.source === 'client' || req.query.source === 'advisor'
      ? String(req.query.source) : null;

    const order = await loadOrderForAdvisor(id, aid, source);
    if (!order) return res.status(404).json({ error: 'Orden no encontrada' });

    const compRes = await pool.query(`
      SELECT fe.alias, fe.business_name, fe.rfc
      FROM service_company_config scc
      JOIN fiscal_emitters fe ON fe.id = scc.emitter_id
      WHERE scc.service_type = $1 AND scc.is_active = TRUE AND fe.is_active = TRUE
      LIMIT 1
    `, [order.service_type_cfg]);

    const fr = await pool.query(`
      SELECT fiscal_razon_social, fiscal_rfc, fiscal_codigo_postal,
             fiscal_regimen_fiscal, fiscal_uso_cfdi, email
      FROM users WHERE id = $1
    `, [order.client_id]);
    const f = fr.rows[0] || {};

    const facturaInfo = await facturaDeOrden(
      order,
      `uuid_sat, ${sqlUrlFactura('facturas_emitidas', 'pdf')} AS pdf_url, ` +
      `${sqlUrlFactura('facturas_emitidas', 'xml')} AS xml_url`
    );
    const facRes = { rows: facturaInfo ? [facturaInfo] : [] };

    // Perfiles fiscales guardados del cliente (varios, como las direcciones)
    await ensureFiscalProfilesTable();
    const profRes = await pool.query(
      `SELECT id, razon_social, rfc, codigo_postal, regimen_fiscal, uso_cfdi, is_default
       FROM client_fiscal_profiles WHERE user_id = $1 ORDER BY is_default DESC, id DESC`,
      [order.client_id]
    );

    return res.json({
      clientId: order.client_id,
      profiles: profRes.rows,
      amount: Number(order.total_mxn) || 0,
      serviceType: order.service_type_cfg,
      company: compRes.rows[0]
        ? { alias: compRes.rows[0].alias, legal_name: compRes.rows[0].business_name, rfc: compRes.rows[0].rfc }
        : null,
      fiscal: {
        razon_social: f.fiscal_razon_social || '',
        rfc: f.fiscal_rfc || '',
        codigo_postal: f.fiscal_codigo_postal || '',
        regimen_fiscal: f.fiscal_regimen_fiscal || '',
        uso_cfdi: f.fiscal_uso_cfdi || 'G03',
      },
      hasCompleteData: !!(f.fiscal_razon_social && f.fiscal_rfc && f.fiscal_codigo_postal && f.fiscal_regimen_fiscal),
      // El enlace que sale hacia afuera es el nuestro: el guardado apunta al API
      // de Facturama y el navegador pide contraseña (TKT-2026-2639).
      alreadyInvoiced: facRes.rows[0]
        ? {
            uuid: facRes.rows[0].uuid_sat,
            pdf: urlPublicaFactura(facRes.rows[0].uuid_sat, 'pdf'),
            xml: urlPublicaFactura(facRes.rows[0].uuid_sat, 'xml'),
          }
        : null,
    });
  } catch (e: any) {
    console.error('[payment-orders] invoice-info:', e);
    return res.status(500).json({ error: 'Error al obtener datos de facturación' });
  }
};

// GET — descarga el PDF/XML de la factura emitida proxy-ando a Facturama.
// Evita exponer la URL directa (que pediría auth Basic en el navegador).
export const getAdvisorOrderInvoiceFile = async (req: Request, res: Response): Promise<any> => {
  try {
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });
    const { id } = req.params;
    const source = req.query.source === 'client' || req.query.source === 'advisor'
      ? String(req.query.source) : null;
    const type = String(req.query.type || 'pdf').toLowerCase();
    if (type !== 'pdf' && type !== 'xml') {
      return res.status(400).json({ error: 'type debe ser pdf o xml' });
    }

    const order = await loadOrderForAdvisor(id, aid, source);
    if (!order) return res.status(404).json({ error: 'Orden no encontrada' });

    const invoice = await facturaDeOrden(order, 'id, facturama_id, fiscal_emitter_id, uuid_sat');
    if (!invoice) return res.status(404).json({ error: 'Esta orden aún no tiene factura emitida' });
    if (!invoice.facturama_id) {
      return res.status(400).json({ error: 'La factura no se emitió por Facturama' });
    }

    const facturama = await FacturamaClient.fromEmitterId(invoice.fiscal_emitter_id);
    const fileName = `${invoice.uuid_sat || invoice.facturama_id}.${type}`;
    if (type === 'pdf') {
      const buf = await facturama.invoices.downloadPdf(invoice.facturama_id);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
      return res.send(buf);
    } else {
      const xml = await facturama.invoices.downloadXml(invoice.facturama_id);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      return res.send(xml);
    }
  } catch (e: any) {
    console.error('[advisor-orders] invoice-file:', e);
    return res.status(500).json({ error: 'Error descargando factura', message: e?.message || String(e) });
  }
};

// POST — genera (timbra) la factura. Si vienen datos fiscales en el body, se
// guardan en el cliente antes de timbrar.
export const requestAdvisorOrderInvoice = async (req: Request, res: Response): Promise<any> => {
  try {
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });
    const { id } = req.params;
    const { source, fiscalData } = req.body || {};
    const src = source === 'client' || source === 'advisor' ? source : null;

    const order = await loadOrderForAdvisor(id, aid, src);
    if (!order) return res.status(404).json({ error: 'Orden no encontrada' });

    const amount = Number(order.total_mxn) || 0;
    if (amount <= 0) return res.status(400).json({ error: 'La orden no tiene monto a facturar' });

    // 15 dias desde el pago, sin cruzar al mes siguiente (ver limiteParaFacturar).
    const isPaid = ['completed', 'paid'].includes(String(order.pay_status || ''));
    const limite = limiteParaFacturar(order.paid_at);
    if (!isPaid || !limite || Date.now() > limite) {
      const fechaLimite = limite
        ? new Date(limite).toLocaleDateString('es-MX', { timeZone: TZ_MX, day: 'numeric', month: 'long', year: 'numeric' })
        : null;
      return res.status(400).json({
        error: !isPaid
          ? 'La orden todavia no esta pagada, asi que aun no se puede facturar'
          : `El plazo para facturar esta orden vencio el ${fechaLimite}. Son 15 dias desde el pago y nunca despues de que termina el mes en que se pago, porque al cerrar el mes la operacion ya se factura al publico en general. Si la necesitas, pidela a Contabilidad.`,
      });
    }

    // Evitar doble facturación
    const dup = await pool.query(
      `SELECT uuid_sat FROM facturas_emitidas WHERE payment_id = $1 AND status = 'valid' LIMIT 1`,
      [paymentIdOf(order)]
    );
    if (dup.rows[0]) {
      return res.status(400).json({ error: 'Esta orden ya tiene una factura emitida', uuid: dup.rows[0].uuid_sat });
    }

    // Si el asesor capturó/actualizó datos fiscales, guardarlos en el cliente
    if (fiscalData && fiscalData.rfc && fiscalData.razon_social && fiscalData.codigo_postal && fiscalData.regimen_fiscal) {
      await pool.query(
        `UPDATE users SET
           fiscal_razon_social = $1, fiscal_rfc = $2, fiscal_codigo_postal = $3,
           fiscal_regimen_fiscal = $4, fiscal_uso_cfdi = $5
         WHERE id = $6`,
        [
          String(fiscalData.razon_social).trim(),
          String(fiscalData.rfc).toUpperCase().trim(),
          String(fiscalData.codigo_postal).trim(),
          String(fiscalData.regimen_fiscal).trim(),
          (fiscalData.uso_cfdi || 'G03').trim(),
          order.client_id,
        ]
      );
    }

    // Toggle "Facturas EntregaX": si la facturación automática está apagada para
    // este servicio, la solicitud se difiere a "Pendientes por Timbrar" (sin
    // validar RFC ni timbrar). Un usuario lo emitirá manualmente desde Contabilidad.
    const autoFactura = await isAutoFacturaEnabled(SHORT_SERVICE[order.service_type_cfg] || 'po_box');
    if (!autoFactura) {
      if (order.pobox_payment_id) {
        try { await pool.query(`UPDATE pobox_payments SET requiere_factura = TRUE WHERE id = $1`, [order.pobox_payment_id]); } catch {}
      }
      return res.json({ success: true, pending: true, message: 'Factura solicitada. en proceso de timbrado.' });
    }

    // Validar formato del RFC del receptor antes de timbrar (evita el error
    // genérico del PAC; al cliente solo le decimos "RFC inválido").
    const rfcRes = await pool.query(`SELECT fiscal_rfc FROM users WHERE id = $1`, [order.client_id]);
    const effRfc = String(rfcRes.rows[0]?.fiscal_rfc || '').toUpperCase().trim();
    if (!/^[A-ZÑ&]{3,4}\d{6}[A-Z\d]{3}$/.test(effRfc)) {
      return res.status(400).json({ error: 'RFC inválido' });
    }

    // IDs de paquetes (para la descripción de la factura)
    let pkgIds: number[] = [];
    try {
      const uids = Array.isArray(order.package_uids)
        ? order.package_uids
        : JSON.parse(order.package_uids || '[]');
      pkgIds = (uids as any[])
        .map((u) => parseInt(String(u).replace(/^[A-Za-z]+-/, ''), 10))
        .filter((n) => Number.isFinite(n));
    } catch { /* sin ids */ }

    // El monto de la orden es el TOTAL pagado (IVA incluido). createInvoice ya
    // desglosa el IVA hacia adentro (price = monto/1.16), así que pasamos el bruto.
    const result = await createInvoice({
      paymentId: paymentIdOf(order),
      paymentType: 'pobox',
      userId: order.client_id,
      amount,
      currency: 'MXN',
      paymentMethod: 'spei',
      description: `Servicios de logística y paquetería${pkgIds.length ? ` — ${pkgIds.length} guía(s)` : ''}`,
      packageIds: pkgIds,
      serviceType: SHORT_SERVICE[order.service_type_cfg] || 'po_box',
    });

    if (!result.success) {
      // Errores de datos fiscales (RFC/régimen/uso/CP) → devolver el MOTIVO REAL
      // del PAC/SAT, no un genérico "RFC inválido" que oculta la causa (p.ej.
      // razón social que no coincide con la constancia, régimen↔uso incompatible,
      // RFC no inscrito en ListaSAT, CP que no cuadra, etc.).
      const errStr = String(result.error || '').toLowerCase();
      const isFiscalErr = /rfc|regime|regimen|receiver|postal|zip|c[oó]digo|tax id|datos fiscales/.test(errStr);
      if (isFiscalErr) {
        console.error('[invoice] Error fiscal del PAC:', result.error);
        return res.status(400).json({ error: `No se pudo timbrar: ${result.error || 'datos fiscales inválidos'}` });
      }
      // Cualquier otro fallo (PAC/red/credenciales): NO bloquear. Dejar el pago
      // como pendiente por timbrar para emitirlo manualmente desde Contabilidad.
      if (order.pobox_payment_id) {
        try {
          await pool.query(`UPDATE pobox_payments SET requiere_factura = TRUE WHERE id = $1`, [order.pobox_payment_id]);
        } catch (e) { console.warn('[invoice] no se pudo marcar pendiente por timbrar:', e); }
      }
      return res.json({ success: true, pending: true, message: 'Factura solicitada. en proceso de timbrado.' });
    }

    // Marcar el pago como facturado (si existe pobox_payment vinculado)
    if (order.pobox_payment_id) {
      try {
        await pool.query(
          `UPDATE pobox_payments SET facturada = TRUE, factura_uuid = $1, factura_created_at = CURRENT_TIMESTAMP WHERE id = $2`,
          [result.uuid, order.pobox_payment_id]
        );
      } catch (e) { console.warn('[invoice] no se pudo marcar facturada:', e); }
    }

    return res.json({ success: true, uuid: result.uuid, pdfUrl: result.pdfUrl, xmlUrl: result.xmlUrl });
  } catch (e: any) {
    console.error('[payment-orders] request-invoice:', e);
    return res.status(500).json({ error: 'Error al generar la factura' });
  }
};

// ─── PERFILES FISCALES DEL CLIENTE (varios por cliente, como las direcciones) ─
const ensureFiscalProfilesTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS client_fiscal_profiles (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      razon_social VARCHAR(300) NOT NULL,
      rfc VARCHAR(13) NOT NULL,
      codigo_postal VARCHAR(5) NOT NULL,
      regimen_fiscal VARCHAR(5) NOT NULL,
      uso_cfdi VARCHAR(5) DEFAULT 'G03',
      is_default BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_cfp_user ON client_fiscal_profiles(user_id)`);
};

// El asesor solo puede gestionar datos de sus clientes
// Staff interno que factura para cualquier cliente (no está acotado a "sus"
// clientes como un asesor): Soporte, facturación y mostrador, además de la
// dirección. Para estos roles no aplica el filtro de "cliente asignado".
const INVOICING_STAFF_ROLES = ['super_admin', 'admin', 'director', 'branch_manager', 'customer_service', 'accountant', 'counter_staff'];
const isInvoicingStaff = (req: Request): boolean =>
  INVOICING_STAFF_ROLES.includes(String((req as any).user?.role || '').toLowerCase());

const advisorOwnsClient = async (aid: number, clientId: any): Promise<boolean> => {
  // El asesor "posee" al cliente si es su cliente asignado (advisor_id /
  // referred_by_id) O si tiene una orden de pago para ese cliente (la creó
  // para facturarla). Evita el falso "Cliente fuera de tu alcance" al operar
  // sobre órdenes de clientes que otro asesor refirió o sin asesor asignado.
  const r = await pool.query(
    `SELECT 1 FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2)
     UNION ALL
     SELECT 1 FROM advisor_payment_orders WHERE client_id = $1 AND advisor_id = $2
     LIMIT 1`,
    [clientId, aid]
  );
  return r.rows.length > 0;
};

// GET — lista los perfiles fiscales de un cliente
export const listClientFiscalProfiles = async (req: Request, res: Response): Promise<any> => {
  try {
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });
    const { clientId } = req.params;
    if (!isInvoicingStaff(req) && !(await advisorOwnsClient(aid, clientId))) return res.status(403).json({ error: 'Cliente fuera de tu alcance' });
    await ensureFiscalProfilesTable();
    const r = await pool.query(
      `SELECT id, razon_social, rfc, codigo_postal, regimen_fiscal, uso_cfdi, is_default
       FROM client_fiscal_profiles WHERE user_id = $1 ORDER BY is_default DESC, id DESC`,
      [clientId]
    );
    return res.json({ profiles: r.rows });
  } catch (e: any) {
    console.error('[fiscal-profiles] list:', e);
    return res.status(500).json({ error: 'Error al listar datos fiscales' });
  }
};

// POST — agrega un perfil fiscal a un cliente
export const addClientFiscalProfile = async (req: Request, res: Response): Promise<any> => {
  try {
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });
    const { clientId } = req.params;
    if (!isInvoicingStaff(req) && !(await advisorOwnsClient(aid, clientId))) return res.status(403).json({ error: 'Cliente fuera de tu alcance' });
    await ensureFiscalProfilesTable();

    const { razon_social, rfc, codigo_postal, regimen_fiscal, uso_cfdi } = req.body || {};
    // Validación compartida con XPAY. La de antes solo medía el largo del RFC
    // (12–13), y por ahí entró "AISC87041238": doce caracteres es válido para
    // una empresa pero imposible para una persona física, y el proveedor lo
    // rechazaba hasta el momento de operar. También cachaba nada cuando se
    // capturaba el RFC en el campo de la razón social.
    const { validarDatosFiscales, normalizarRfc } = await import('./datosFiscales');
    const motivo = validarDatosFiscales({
      rfc, razon_social, cp: codigo_postal, regimen_fiscal, uso_cfdi: uso_cfdi || 'G03',
    });
    if (motivo) return res.status(400).json({ error: motivo });
    const rfcU = normalizarRfc(rfc);

    const cnt = await pool.query(`SELECT COUNT(*)::int AS n FROM client_fiscal_profiles WHERE user_id = $1`, [clientId]);
    const isDefault = (cnt.rows[0]?.n || 0) === 0; // el primero queda como predeterminado

    // UPSERT: el cliente edita sus datos fiscales desde este mismo endpoint (la
    // app solo hace POST, no hay ruta de edición). Hay un único (user_id, rfc), así
    // que re-guardar el MISMO RFC —para corregir razón social/CP/régimen— chocaba
    // con el índice y tronaba con "Error al guardar datos fiscales" (TKT-2026-4214).
    // Ahora si el RFC ya existe para ese cliente, se ACTUALIZA; no se toca su
    // is_default (quien ya era predeterminado lo sigue siendo).
    const ins = await pool.query(
      `INSERT INTO client_fiscal_profiles (user_id, razon_social, rfc, codigo_postal, regimen_fiscal, uso_cfdi, is_default)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (user_id, upper(trim(rfc))) DO UPDATE SET
         razon_social = EXCLUDED.razon_social,
         codigo_postal = EXCLUDED.codigo_postal,
         regimen_fiscal = EXCLUDED.regimen_fiscal,
         uso_cfdi = EXCLUDED.uso_cfdi
       RETURNING id, razon_social, rfc, codigo_postal, regimen_fiscal, uso_cfdi, is_default`,
      [clientId, String(razon_social).trim(), rfcU, String(codigo_postal).trim(), String(regimen_fiscal).trim(), (uso_cfdi || 'G03').trim(), isDefault]
    );
    const row = ins.rows[0];

    // Mantener users.fiscal_* como caché del predeterminado (lo usa createInvoice).
    // Se mira el is_default REAL de la fila (tras el upsert), no el calculado: al
    // editar el perfil predeterminado hay que reflejarlo aunque no sea el primero.
    if (row.is_default) {
      await pool.query(
        `UPDATE users SET fiscal_razon_social=$1, fiscal_rfc=$2, fiscal_codigo_postal=$3, fiscal_regimen_fiscal=$4, fiscal_uso_cfdi=$5 WHERE id=$6`,
        [row.razon_social, row.rfc, row.codigo_postal, row.regimen_fiscal, row.uso_cfdi, clientId]
      );
    }
    return res.json({ success: true, profile: row });
  } catch (e: any) {
    console.error('[fiscal-profiles] add:', e);
    return res.status(500).json({ error: 'Error al guardar datos fiscales' });
  }
};

// DELETE — elimina un perfil fiscal del cliente
export const deleteClientFiscalProfile = async (req: Request, res: Response): Promise<any> => {
  try {
    const aid = advisorId(req);
    if (!aid) return res.status(401).json({ error: 'No autenticado' });
    const { clientId, profileId } = req.params;
    if (!isInvoicingStaff(req) && !(await advisorOwnsClient(aid, clientId))) return res.status(403).json({ error: 'Cliente fuera de tu alcance' });
    await ensureFiscalProfilesTable();
    await pool.query(`DELETE FROM client_fiscal_profiles WHERE id = $1 AND user_id = $2`, [profileId, clientId]);
    return res.json({ success: true });
  } catch (e: any) {
    console.error('[fiscal-profiles] delete:', e);
    return res.status(500).json({ error: 'Error al eliminar datos fiscales' });
  }
};

// POST /api/advisor/payment-orders/:id/share-pdf
// Recibe el PDF de la cotización (generado en el navegador), lo sube a S3 con
// una clave determinística y devuelve una URL CORTA (/api/ctz/:ref) para
// compartir por WhatsApp. La URL corta redirige al PDF re-firmado cada vez.
export const shareAdvisorPaymentOrderPdf = async (req: Request, res: Response): Promise<any> => {
  try {
    const orderId = parseInt(String(req.params.id), 10);
    const file = (req as any).file;
    if (!file || !file.buffer) {
      return res.status(400).json({ error: 'Falta el archivo PDF' });
    }
    if (!isS3Configured()) {
      return res.status(501).json({ error: 'Almacenamiento de archivos no configurado' });
    }
    // Referencia segura (se usa como código del enlace corto y como clave S3).
    const rawRef = String(req.body?.ref || `orden-${orderId || 'ctz'}`);
    const safeRef = rawRef.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60) || `orden-${orderId || 'ctz'}`;
    const key = quotePdfKeyFromRef(safeRef);
    await uploadToS3WithSignedUrl(file.buffer, key, 'application/pdf', 60 * 60 * 24 * 7);
    // Verificar que el objeto quedó bien subido.
    const head = await headS3Object(key);
    if (!head.exists || (head.size || 0) < 512) {
      return res.status(502).json({ error: 'No se pudo almacenar el PDF' });
    }
    // Enlace enmascarado en el dominio web (entregax.app/orden-de-pago/:code).
    // Vercel lo enruta al backend, que transmite el PDF: el cliente nunca ve S3.
    const shortUrl = `${webBaseUrl()}/orden-de-pago/${encodeURIComponent(safeRef)}`;
    return res.json({ pdfUrl: shortUrl });
  } catch (e: any) {
    console.error('[share-pdf] error:', e?.message);
    return res.status(500).json({ error: e?.message || 'Error al compartir el PDF' });
  }
};

// GET /api/ctz/:code  (PÚBLICO, sin auth)
// Enlace corto para el cliente: reconstruye la clave S3 de la cotización a
// partir del código (referencia) y redirige (302) al PDF re-firmado.
export const getSharedQuotePdf = async (req: Request, res: Response): Promise<any> => {
  try {
    if (!isS3Configured()) return res.status(404).send('No disponible');
    const code = String(req.params.code || '');
    const safeRef = code.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60);
    if (!safeRef) return res.status(404).send('Cotización no encontrada');
    const key = quotePdfKeyFromRef(safeRef);
    const head = await headS3Object(key);
    if (!head.exists) return res.status(404).send('Cotización no encontrada o expirada');
    // Transmitimos el PDF desde el backend (no redirigimos a S3) para que la URL
    // se mantenga enmascarada (entregax.app/orden-de-pago/:code) y no exponga S3.
    const buf = await getS3ObjectBuffer(key);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="cotizacion-${safeRef}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-cache, max-age=0');
    return res.send(buf);
  } catch (e: any) {
    console.error('[ctz] error:', e?.message);
    return res.status(500).send('Error al abrir la cotización');
  }
};
