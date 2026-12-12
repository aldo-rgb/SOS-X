// Detección de excepciones de cobro (tareas 1242 y 1243).
//
// Qué detecta: órdenes de pago (pobox_payments, que es el registro unificado de
// asesor y cliente) cuyo total COBRADO no incluye el flete nacional que la regla
// de cobro sí manda cobrar — la familia "costo de envío no generado"
// (tareas 1112, 1128, 1175, 1211, 1213, 1218).
//
// Cómo lo decide (sin mover nada): recalcula, por guía, el flete ESPERADO con las
// MISMAS funciones autoritativas que usa la generación de la orden
// (fleteLocalDeLaOrden para las paqueterías con tarifa fija como entregax_pobox
// $99/gratis-desde-3, y el piso de Paquete Express), lo compara contra el flete
// ya sellado en la guía (lectura canónica, una vez por guía) y, si falta, suma el
// faltante. Si el faltante supera el umbral, es una excepción.
//
// Qué NO marca (por diseño, para no generar ruido):
//   • Servicios donde la última milla va incluida en el flete: Aéreo China
//     (AIR_CHN_MX), TDI y DHL (FLETE_INCLUYE_ENTREGA). DHL además vive en otra
//     tabla y tiene sus propios candados (sellarEvisaDhlPrepagado).
//   • Paqueterías "por cobrar" (allows_collect = true: estafeta, fedex, dhl, ptx,
//     tresguerras, pitc, pqtx_cod, sendex): ahí el destinatario paga el flete, así
//     que un $0 al cliente es CORRECTO, no una fuga. Se detecta por la columna
//     is_collect de la guía.
//   • Órdenes marítimas o DHL (ids desplazados): totalCanonicoDeOrden devuelve
//     null y se saltan.
//
// NO bloquea nada (tarea 1243): solo registra la excepción y avisa al equipo
// interno, que revisa y corrige antes de cobrar (o concilia después). Bloquear la
// generación de la orden daría mala experiencia al cliente.

import cron from 'node-cron';
import { pool } from './db';
import { totalCanonicoDeOrden, fleteLocalDeLaOrden } from './totalDeOrden';

/** Servicios donde la entrega nacional ya va dentro del precio del flete. */
const FLETE_INCLUYE_ENTREGA = ['AIR_CHN_MX', 'TDI_EXPRESS', 'AA_DHL'];
/** Piso de Paquete Express por caja (su flete es dinámico vía API). */
const PQTX_PISO_MXN = Number(process.env.PQTX_FLETE_PISO_MXN) || 400;
/** Centavos de diferencia que se ignoran (redondeos). */
const UMBRAL_MXN = Number(process.env.COBRO_EXCEPCION_UMBRAL_MXN) || 50;

export async function ensureCobroExcepcionesTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cobro_excepciones (
      id               SERIAL PRIMARY KEY,
      tipo             TEXT NOT NULL DEFAULT 'flete_insuficiente',
      pobox_payment_id INTEGER,
      order_reference  TEXT UNIQUE,
      service_type     TEXT,
      client_id        INTEGER,
      charged          NUMERIC(14,2),
      should_be        NUMERIC(14,2),
      shortfall        NUMERIC(14,2),
      guias            INTEGER,
      carriers         TEXT,
      detalle          JSONB,
      order_created_at TIMESTAMPTZ,
      order_status     TEXT,
      detectada_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      estado           TEXT NOT NULL DEFAULT 'abierta',
      resuelta_por     INTEGER,
      resuelta_at      TIMESTAMPTZ,
      nota_resolucion  TEXT,
      alert_sent_at    TIMESTAMPTZ
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_cobro_exc_estado ON cobro_excepciones (estado)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_cobro_exc_detectada ON cobro_excepciones (detectada_at)`);
}

interface Hallazgo {
  shortfall: number;
  shouldBe: number;
  charged: number;
  guias: number;
  carriers: string[];
  motivos: Array<{ guia: number; carrier: string; cajas: number; esperado: number; sellado: number; falta: number }>;
}

async function selladoPorGuia(ids: number[]): Promise<any[]> {
  const r = await pool.query(
    `SELECT p.id, p.service_type::text AS svc,
            LOWER(COALESCE(p.national_carrier, '')) AS carrier,
            CASE WHEN UPPER(COALESCE(p.tracking_internal, '')) LIKE 'US-REPACK-%'
                 THEN 1 ELSE GREATEST(COALESCE(p.total_boxes, 1), 1) END AS cajas,
            COALESCE(
              NULLIF(p.national_shipping_cost, 0),
              (SELECT MAX(COALESCE(c.national_shipping_cost, 0)) FROM packages c WHERE c.master_id = p.id),
              0)::numeric AS sealed,
            COALESCE(p.is_collect, false) AS is_collect
       FROM packages p WHERE p.id = ANY($1::int[])`,
    [ids],
  );
  return r.rows;
}

/**
 * Analiza UNA orden. Devuelve el hallazgo cuando el total cobrado se queda corto
 * de flete por encima del umbral; null cuando está bien, no aplica o no se puede
 * armar la cuenta (marítima/DHL).
 */
export async function analizarOrden(o: {
  package_ids: any; amount: any; payment_reference: string | null; tipo_cambio_usd?: any; service_type?: any;
}): Promise<Hallazgo | null> {
  const ids = (Array.isArray(o.package_ids) ? o.package_ids : [])
    .map((n: any) => Number(n)).filter((n: number) => Number.isFinite(n) && n > 0);
  if (ids.length === 0) return null;

  // Servicios donde la última milla ya va dentro del flete (Aéreo China, TDI,
  // DHL) o que se cobran por otra cuenta (marítimo): ahí NO se cobra flete
  // nacional extra, así que un $0 es correcto y no se evalúa (memoria:
  // última milla incluida en aéreo/TDI).
  const svcOrden = String(o.service_type || '').toUpperCase();
  if ([...FLETE_INCLUYE_ENTREGA, 'SEA_CHN_MX'].includes(svcOrden)) return null;

  const tc = Number(o.tipo_cambio_usd) > 0 ? Number(o.tipo_cambio_usd) : 18.5;
  const canon = await totalCanonicoDeOrden(pool, ids, o.payment_reference, tc);
  if (!canon) return null; // marítima / DHL: ids desplazados

  const guias = await selladoPorGuia(ids);
  const local = await fleteLocalDeLaOrden(pool, ids);

  let shortfall = 0;
  const carriers = new Set<string>();
  const motivos: Hallazgo['motivos'] = [];
  for (const g of guias) {
    if (FLETE_INCLUYE_ENTREGA.includes(String(g.svc))) continue;
    if (g.is_collect) continue; // "por cobrar": el $0 es legítimo
    const sealed = Number(g.sealed) || 0;
    const cajas = Number(g.cajas) || 1;
    const carrier = String(g.carrier || '').replace(/[ _]/g, '');
    let esperado = Number(local.porGuia.get(Number(g.id)) || 0);
    if (carrier === 'paqueteexpress') esperado = Math.max(esperado, PQTX_PISO_MXN * cajas);
    if (carrier === 'estafetapre') esperado = Math.max(esperado, 99 * cajas);
    const falta = Math.round(Math.max(0, esperado - sealed) * 100) / 100;
    if (falta > 0) {
      shortfall += falta;
      carriers.add(String(g.carrier || '?'));
      motivos.push({ guia: Number(g.id), carrier: String(g.carrier || ''), cajas, esperado, sellado: sealed, falta });
    }
  }
  shortfall = Math.round(shortfall * 100) / 100;
  if (shortfall <= 0) return null;

  // El flete corregido a mano no se sella en national_shipping_cost: entra como
  // cargo_extra con concepto "Costo de envío nacional" (tareas 1209/1218), y la
  // cuenta canónica ya lo cobra vía ajustes. Si no lo descontáramos aquí,
  // marcaríamos como fuga una orden que SÍ cobró el flete por ese camino. Se
  // resta el flete ya cobrado como ajuste antes de decidir.
  let fleteEnAjustes = 0;
  try {
    const aj = await pool.query(
      `SELECT COALESCE(SUM(aj.monto * CASE WHEN aj.tipo='descuento' THEN -1 ELSE 1 END
                * CASE WHEN UPPER(COALESCE(aj.moneda,'MXN'))='USD' AND $3::numeric>0 THEN $3::numeric ELSE 1 END),0)::numeric AS flete
         FROM guias_ajustes_financieros aj
        WHERE aj.activo = TRUE
          AND (aj.payment_reference IS NULL OR aj.payment_reference = $2)
          AND (aj.concepto ILIKE '%envio%' OR aj.concepto ILIKE '%envío%'
               OR aj.concepto ILIKE '%flete%' OR aj.concepto ILIKE '%local%' OR aj.concepto ILIKE '%paqueter%')
          AND aj.guia_tracking IN (
            SELECT p.tracking_internal FROM packages p WHERE p.id = ANY($1::int[]) OR p.master_id = ANY($1::int[]))`,
      [ids, o.payment_reference, tc]);
    fleteEnAjustes = Math.max(0, Number(aj.rows[0]?.flete) || 0);
  } catch { /* sin ajustes: shortfall tal cual */ }

  shortfall = Math.round(Math.max(0, shortfall - fleteEnAjustes) * 100) / 100;
  if (shortfall < UMBRAL_MXN) return null;

  const charged = Number(o.amount) || 0;
  return {
    shortfall,
    shouldBe: Math.round((canon.total + shortfall) * 100) / 100,
    charged,
    guias: ids.length,
    carriers: Array.from(carriers),
    motivos,
  };
}

/**
 * Escanea las órdenes de la ventana dada y persiste/actualiza las excepciones.
 * @param sinceInterval intervalo SQL, p.ej. '1 day' o '35 minutes'.
 * @returns conteo e importe, y cuáles quedaron nuevas (sin alertar aún).
 */
export async function scanCobroExcepciones(sinceInterval: string): Promise<{
  escaneadas: number; abiertas: number; nuevas: any[]; totalShortfall: number;
}> {
  await ensureCobroExcepcionesTable();
  const orders = await pool.query(
    `SELECT id, package_ids, amount, payment_reference, status, service_type, created_at, tipo_cambio_usd
       FROM pobox_payments
      WHERE created_at > NOW() - $1::interval
        AND status NOT IN ('cancelled')`,
    [sinceInterval],
  );
  const nuevas: any[] = [];
  let abiertas = 0, totalShortfall = 0;

  for (const o of orders.rows) {
    let h: Hallazgo | null = null;
    try { h = await analizarOrden(o); } catch (e: any) {
      console.warn('[cobro-excepciones] no pude analizar', o.payment_reference, e?.message);
      continue;
    }
    const existe = o.payment_reference
      ? await pool.query(`SELECT id, estado FROM cobro_excepciones WHERE order_reference = $1`, [o.payment_reference])
      : { rows: [] as any[] };

    if (!h) {
      // Si había una excepción abierta y ya quedó cubierta, se marca corregida.
      if (existe.rows[0] && existe.rows[0].estado === 'abierta') {
        await pool.query(
          `UPDATE cobro_excepciones SET estado='corregida', resuelta_at=NOW(),
             nota_resolucion=COALESCE(nota_resolucion,'') || ' [auto: el total ya cubre el flete]'
           WHERE id=$1`, [existe.rows[0].id]);
      }
      continue;
    }

    abiertas++; totalShortfall += h.shortfall;
    const detalle = { motivos: h.motivos };
    if (existe.rows[0]) {
      // Actualiza cifras; no reabre una que ya se revisó/descartó manualmente.
      await pool.query(
        `UPDATE cobro_excepciones
            SET charged=$2, should_be=$3, shortfall=$4, guias=$5, carriers=$6, detalle=$7,
                order_status=$8, order_created_at=$9
          WHERE id=$1`,
        [existe.rows[0].id, h.charged, h.shouldBe, h.shortfall, h.guias,
         h.carriers.join(', '), JSON.stringify(detalle), o.status, o.created_at]);
    } else {
      const ins = await pool.query(
        `INSERT INTO cobro_excepciones
           (tipo, pobox_payment_id, order_reference, service_type, client_id,
            charged, should_be, shortfall, guias, carriers, detalle, order_created_at, order_status)
         VALUES ('flete_insuficiente',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (order_reference) DO NOTHING
         RETURNING id`,
        [o.id, o.payment_reference, o.service_type, o.user_id || null,
         h.charged, h.shouldBe, h.shortfall, h.guias, h.carriers.join(', '),
         JSON.stringify(detalle), o.created_at, o.status]);
      if (ins.rows[0]) nuevas.push({ id: ins.rows[0].id, ref: o.payment_reference, shortfall: h.shortfall, carriers: h.carriers, status: o.status });
    }
  }
  return { escaneadas: orders.rows.length, abiertas, nuevas, totalShortfall: Math.round(totalShortfall * 100) / 100 };
}

async function destinatariosGerencia(): Promise<number[]> {
  const r = await pool.query(
    `SELECT u.id FROM users u
      WHERE COALESCE(u.is_active, true) = true
        AND u.deleted_at IS NULL
        AND (
          u.role IN ('super_admin', 'admin', 'director')
          OR EXISTS (SELECT 1 FROM user_panel_permissions p
                      WHERE p.user_id = u.id AND p.panel_key = 'cobro_excepciones' AND p.can_view = TRUE)
        )`);
  return r.rows.map((x: any) => Number(x.id));
}

function dinero(n: number): string {
  return '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ── 1243: alerta no bloqueante, cada 20 min, por órdenes nuevas ──────────────
export const startCobroExcepcionesAlertaCron = () => {
  const correr = async () => {
    try {
      const r = await scanCobroExcepciones('35 minutes');
      if (r.nuevas.length === 0) return;
      const monto = r.nuevas.reduce((s, x) => s + Number(x.shortfall || 0), 0);
      const destinatarios = await destinatariosGerencia();
      if (destinatarios.length === 0) return;
      const titulo = `⚠️ ${r.nuevas.length} orden${r.nuevas.length === 1 ? '' : 'es'} generada${r.nuevas.length === 1 ? '' : 's'} sin flete nacional`;
      const cuerpo = `${dinero(monto)} de flete que la regla manda cobrar y la orden no trae. ` +
        'No se bloqueó el cobro: revísalas y corrige antes de cobrar, o concilia después.';
      const { createCustomNotification } = await import('./notificationController');
      const { sendPushToUsers } = await import('./pushService');
      for (const uid of destinatarios) {
        await createCustomNotification(
          uid, titulo, cuerpo, 'warning', 'alert',
          { screen: 'CobroExcepciones', nuevas: r.nuevas.length },
          '/cobro-excepciones',
        ).catch(() => {});
      }
      await sendPushToUsers(destinatarios, {
        title: titulo, body: cuerpo, data: { screen: 'CobroExcepciones', nuevas: String(r.nuevas.length) },
      }).catch(() => {});
      await pool.query(`UPDATE cobro_excepciones SET alert_sent_at=NOW() WHERE id = ANY($1::int[])`,
        [r.nuevas.map((x) => x.id)]).catch(() => {});
      console.log(`📬 [CRON] Excepciones de cobro: avisadas ${r.nuevas.length} nuevas (${dinero(monto)}) a ${destinatarios.length} personas`);
    } catch (e: any) {
      console.error('[CRON] alerta excepciones de cobro:', e?.message || e);
    }
  };
  cron.schedule('*/20 * * * *', correr, { timezone: 'America/Mexico_City' });
  console.log('📅 [CRON] Alerta de excepciones de cobro: cada 20 min (MX)');
};

// ── 1242: reporte diario de excepciones del día anterior ─────────────────────
export const startCobroExcepcionesReporteDiarioCron = () => {
  const correr = async () => {
    try {
      // Reescanea los últimos 7 días (recoge correcciones y el backlog reciente, no
      // solo el día anterior) para que el panel se mantenga poblado y no aparezca
      // vacío si aún no cae una orden nueva en la ventana corta de la alerta.
      await scanCobroExcepciones('7 days');
      const r = await pool.query(
        `SELECT COUNT(*)::int AS n,
                COALESCE(SUM(shortfall),0)::numeric(14,2) AS monto,
                COUNT(*) FILTER (WHERE order_status IN ('paid','completed'))::int AS ya_pagadas
           FROM cobro_excepciones
          WHERE estado = 'abierta'`);
      const { n, monto, ya_pagadas } = r.rows[0] || {};
      const destinatarios = await destinatariosGerencia();
      if (destinatarios.length === 0) return;
      if (!n || Number(n) === 0) {
        console.log('📅 [CRON] Reporte diario de excepciones de cobro: sin excepciones abiertas');
        return;
      }
      const titulo = `📋 ${n} excepción${Number(n) === 1 ? '' : 'es'} de cobro por revisar`;
      const cuerpo = `${dinero(Number(monto))} de flete que falta por cobrar en ${n} orden${Number(n) === 1 ? '' : 'es'}.` +
        (Number(ya_pagadas) > 0 ? ` ${ya_pagadas} ya se pagaron (decisión de recuperación).` : '');
      const { createCustomNotification } = await import('./notificationController');
      for (const uid of destinatarios) {
        await createCustomNotification(
          uid, titulo, cuerpo, 'info', 'clipboard-alert',
          { screen: 'CobroExcepciones', pendientes: Number(n) },
          '/cobro-excepciones',
        ).catch(() => {});
      }
      console.log(`📬 [CRON] Reporte diario de excepciones: ${n} abiertas (${dinero(Number(monto))}) a ${destinatarios.length} personas`);
    } catch (e: any) {
      console.error('[CRON] reporte diario excepciones de cobro:', e?.message || e);
    }
  };
  cron.schedule('30 7 * * *', correr, { timezone: 'America/Mexico_City' });
  console.log('📅 [CRON] Reporte diario de excepciones de cobro: 7:30am (MX)');
};

// ── Endpoints de consulta/resolución ─────────────────────────────────────────
// GET /api/admin/cobro-excepciones?estado=abierta
export async function listarCobroExcepciones(req: any, res: any): Promise<void> {
  try {
    await ensureCobroExcepcionesTable();
    const estado = String(req.query.estado || 'abierta');
    const r = await pool.query(
      `SELECT id, tipo, order_reference, service_type, client_id, charged, should_be,
              shortfall, guias, carriers, detalle, order_created_at, order_status,
              detectada_at, estado, resuelta_por, resuelta_at, nota_resolucion, alert_sent_at
         FROM cobro_excepciones
        WHERE ($1 = 'todas' OR estado = $1)
        ORDER BY detectada_at DESC LIMIT 500`,
      [estado]);
    const tot = await pool.query(
      `SELECT COALESCE(SUM(shortfall),0)::numeric(14,2) AS monto, COUNT(*)::int AS n
         FROM cobro_excepciones WHERE estado='abierta'`);
    res.json({ success: true, excepciones: r.rows, resumen: tot.rows[0] });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Error al listar excepciones de cobro' });
  }
}

// PATCH /api/admin/cobro-excepciones/:id  { estado, nota }
export async function resolverCobroExcepcion(req: any, res: any): Promise<void> {
  try {
    const id = Number(req.params.id);
    const estado = String(req.body?.estado || '');
    const nota = req.body?.nota ? String(req.body.nota) : null;
    if (!Number.isFinite(id) || !['revisada', 'descartada', 'corregida', 'abierta'].includes(estado)) {
      res.status(400).json({ error: 'estado inválido' }); return;
    }
    await pool.query(
      `UPDATE cobro_excepciones
          SET estado=$2, nota_resolucion=COALESCE($3, nota_resolucion),
              resuelta_por=$4, resuelta_at = CASE WHEN $2='abierta' THEN NULL ELSE NOW() END
        WHERE id=$1`,
      [id, estado, nota, req.user?.userId || null]);
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Error al actualizar la excepción' });
  }
}
