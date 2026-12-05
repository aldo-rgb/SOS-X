/**
 * CORTES DE COMISIONES (viernes → jueves)
 *
 * El pago a asesores se hacía juntando el reporte a mano: quién ganó qué en la
 * semana, cuánto le toca dispersar al líder a sus subasesores, y después marcar
 * una por una las comisiones como pagadas. Aquí eso es un corte: se calcula el
 * periodo, se revisa, se acepta, y con eso quedan las comisiones liquidadas, el
 * histórico guardado y cada asesor notificado con su detalle.
 *
 * Reglas que respeta el corte:
 *  · Solo entra lo COBRABLE. Una comisión en crédito —el cliente pagó su envío
 *    con su línea y aún no abona— no se le puede pagar al asesor todavía, y una
 *    comisión sin orden de pago detrás no tiene con qué cobrarse.
 *  · El líder recibe lo suyo MÁS el override de sus subasesores, porque él es
 *    quien dispersa; su detalle trae desglosado cuánto le toca a cada sub para
 *    que sepa qué repartir.
 *  · Si a alguien le toca $0 no se le notifica: un push de "te tocan cero" solo
 *    hace ruido.
 */
import { Request, Response } from 'express';
import { pool } from './db';
import { AEREO_PAID_ORDER_SQL, XPAY_COMPLETED_SQL, GEX_PAID_SQL } from './commissionController';

/** Una comisión es cobrable si hay una orden PAGADA que la respalde. */
export const CON_ORDEN_PAGADA = `(
    EXISTS (SELECT 1 FROM pobox_payments pp_o
             WHERE ac.shipment_type = 'PKG'
               AND pp_o.status IN ('completed','paid')
               AND (pp_o.package_ids @> to_jsonb(ac.shipment_id)
                    OR pp_o.id = (SELECT p2.pobox_payment_id FROM packages p2 WHERE p2.id = ac.shipment_id)
                    OR pp_o.payment_reference = NULLIF((SELECT p3.payment_reference FROM packages p3 WHERE p3.id = ac.shipment_id), '')))
    OR EXISTS (SELECT 1 FROM pobox_payments pp_d
                WHERE ac.shipment_type = 'DHL'
                  AND (pp_d.payment_reference LIKE 'UW-%' OR pp_d.service_type = 'AA_DHL')
                  AND pp_d.status IN ('completed','paid')
                  AND pp_d.package_ids @> to_jsonb(ac.shipment_id))
    -- Una orden DHL que cubre varias cajas guarda UN SOLO id en package_ids; el
    -- amarre del resto del grupo es el sello de pago, idéntico al de la orden.
    OR EXISTS (SELECT 1 FROM pobox_payments pp_g
                 JOIN dhl_shipments d_g ON d_g.id = ac.shipment_id
                WHERE ac.shipment_type = 'DHL'
                  AND pp_g.payment_reference LIKE 'UW-%'
                  AND pp_g.status IN ('completed','paid')
                  AND pp_g.user_id = d_g.user_id
                  AND d_g.paid_at IS NOT NULL
                  AND ABS(EXTRACT(EPOCH FROM (pp_g.paid_at - d_g.paid_at))) < 5)
    -- Un REEMPAQUE se cobra como UNA sola guía: la orden guarda el id del
    -- master (US-REPACK-…) y las hijas viajan adentro. La comisión, en cambio,
    -- nace en cada hija, así que al buscarle su orden no la encontraba nunca y
    -- el asesor no cobraba aunque el cliente ya hubiera pagado. Mismo caso que
    -- el grupo multicaja de DHL de arriba, con el amarre por master_id.
    -- Christian lo reportó por dos reempaques suyos; al medirlo eran 130
    -- comisiones de 4 asesores por $11,132.26 (tarea 689).
    OR EXISTS (SELECT 1 FROM pobox_payments pp_r
                 JOIN packages p_r ON p_r.id = ac.shipment_id
                WHERE ac.shipment_type = 'PKG'
                  AND p_r.master_id IS NOT NULL
                  AND pp_r.status IN ('completed','paid')
                  AND pp_r.package_ids @> to_jsonb(p_r.master_id))
    OR EXISTS (SELECT 1 FROM advisor_payment_orders apo_o
                WHERE apo_o.status = 'pagado'
                  AND (apo_o.package_uids ? ('PKG-' || ac.shipment_id::text)
                       OR (ac.tracking IS NOT NULL AND apo_o.trackings ? ac.tracking)))
    OR EXISTS (SELECT 1 FROM entangled_payment_requests epr_o
                WHERE ac.shipment_type = 'XPAY' AND epr_o.id = ac.shipment_id
                  AND epr_o.estatus_global = 'completado')
    OR EXISTS (SELECT 1 FROM warranties w_o
                WHERE ac.shipment_type = 'GEX' AND w_o.id = ac.shipment_id
                  AND NULLIF(w_o.gex_folio, '') IS NOT NULL AND w_o.status = 'active')
)`;

/**
 * Lo que entra a un corte: pendiente, cobrable y con orden pagada.
 *
 * Se exporta para que Cajito conteste con EXACTAMENTE el mismo criterio con el
 * que se arma el corte. Reimplementarlo allá era garantizar que los dos se
 * separaran con el primer ajuste y que Cajito prometiera pagos que el corte no
 * iba a incluir (tarea 721).
 */
export const ELEGIBLE = `
      ac.status = 'pending'
  AND COALESCE(ac.awaiting_client_payment, FALSE) = FALSE
  AND COALESCE(ac.penalized, false) = false
  AND ${CON_ORDEN_PAGADA}
  AND ${AEREO_PAID_ORDER_SQL}
  AND ${XPAY_COMPLETED_SQL}
  AND ${GEX_PAID_SQL}`;

let esquemaListo = false;
async function ensureEsquema(): Promise<void> {
  if (esquemaListo) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS commission_cuts (
      id            SERIAL PRIMARY KEY,
      period_start  DATE NOT NULL,
      period_end    DATE NOT NULL,
      total_mxn     NUMERIC(12,2) NOT NULL DEFAULT 0,
      advisor_count INTEGER NOT NULL DEFAULT 0,
      created_by    INTEGER REFERENCES users(id),
      created_at    TIMESTAMPTZ DEFAULT NOW()
    )`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS commission_cut_lines (
      id           SERIAL PRIMARY KEY,
      cut_id       INTEGER NOT NULL REFERENCES commission_cuts(id) ON DELETE CASCADE,
      advisor_id   INTEGER NOT NULL,
      advisor_name TEXT,
      own_mxn      NUMERIC(12,2) NOT NULL DEFAULT 0,
      override_mxn NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_mxn    NUMERIC(12,2) NOT NULL DEFAULT 0,
      guides_count INTEGER NOT NULL DEFAULT 0,
      detalle      JSONB DEFAULT '[]'::jsonb,
      subs         JSONB DEFAULT '[]'::jsonb,
      created_at   TIMESTAMPTZ DEFAULT NOW()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_cut_lines_advisor ON commission_cut_lines(advisor_id)`);
  // Qué comisión entró en qué corte: sin esto no se puede reconstruir un corte
  // viejo ni evitar que una comisión caiga en dos.
  await pool.query(`ALTER TABLE advisor_commissions ADD COLUMN IF NOT EXISTS cut_id INTEGER`);
  esquemaListo = true;
}

/**
 * Periodo por defecto: el último viernes→jueves YA CERRADO. Si hoy es viernes,
 * el corte que toca es el de los siete días que acaban ayer jueves.
 */
/**
 * "Hoy" leído SIEMPRE en Monterrey, como fecha pura (medianoche UTC).
 *
 * Antes cada periodo se armaba con hoy.getFullYear()/getMonth()/getDate(), que
 * son la hora LOCAL DEL SERVIDOR. En Railway (UTC) y en una máquina en México
 * eso da días distintos durante las 6 horas de diferencia, y como el corte
 * arranca en viernes, un viernes de madrugada la ventana se recorría una
 * semana COMPLETA según dónde corriera el proceso. El filtro de la consulta ya
 * convierte a America/Monterrey, así que la fecha tiene que salir de ahí también.
 */
function hoyEnMonterrey(hoy: Date): Date {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Monterrey', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(hoy);
  const val = (tipo: string) => Number(partes.find(x => x.type === tipo)?.value);
  return new Date(Date.UTC(val('year'), val('month') - 1, val('day')));
}

export function periodoPorDefecto(hoy = new Date()): { from: string; to: string } {
  const d = hoyEnMonterrey(hoy);
  // 0=domingo … 4=jueves. Se retrocede al jueves más reciente ya pasado.
  const dia = d.getUTCDay();
  const restar = ((dia - 4) + 7) % 7 || 7;   // nunca 0: el jueves de hoy aún no cierra
  const jueves = new Date(d); jueves.setUTCDate(d.getUTCDate() - restar);
  const viernes = new Date(jueves); viernes.setUTCDate(jueves.getUTCDate() - 6);
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  return { from: iso(viernes), to: iso(jueves) };
}

/**
 * La fecha con la que un corte decide si una comision le toca.
 *
 * NO es la fecha de la guia. Una comision no se puede pagar hasta que el
 * cliente pago; si pago en octubre una guia de agosto, esa comision es
 * cobrable en OCTUBRE, no en agosto, y el corte de octubre es el que debe
 * recogerla.
 *
 * Medirlo por `created_at` partia el sistema en dos: el corte del 16-oct se
 * cerro con periodo 20-ago → 15-oct para alcanzar lo viejo, mientras que el
 * Ledger —donde se prepara el pago— estaba filtrado a la semana. El corte
 * registro 58 guias de override para Christian Gonzalez y el pago salio con 8:
 * $10,461.90 de diferencia, marcados como pagados sin pagarse (tarea 840).
 *
 * No era un descuido: de 922 comisiones cobrables hoy, SOLO 14 son de la
 * ultima semana. 760 son de hace mas de un mes y se volvieron cobrables
 * despues. Un corte semanal medido por fecha de guia siempre iba a pagar de
 * menos.
 *
 * Las dos columnas son `timestamp without time zone` guardando UTC, asi que
 * las dos se convierten declarando UTC primero. Saltarse ese paso recorre la
 * fecha un dia.
 */
const FECHA_COBRABLE =
  `(COALESCE(
      ac.client_paid_at,
      -- GREATEST contra created_at: una comision no puede volverse cobrable
      -- ANTES de existir. Hay comisiones que se generaron despues del pago
      -- —al regularizar guias viejas— y fecharlas por la orden las empujaba
      -- meses hacia atras, mas lejos todavia del corte semanal en vez de mas
      -- cerca. Medido sin este piso: 170 de PO Box y 108 de DHL se recorrian
      -- hacia atras. GREATEST ignora los NULL, asi que cuando no hay orden
      -- que amarre se queda en created_at, que es el comportamiento de antes.
      GREATEST(
        ac.created_at,
      -- X-Pay no escribe client_paid_at NUNCA: el cliente deposita por
      -- adelantado, asi que esa columna esta vacia en las 80 comisiones de
      -- X-Pay que existen. Sin ella el corte caia en created_at, que es el dia
      -- en que se CAPTURO la solicitud —no el dia en que se pudo cobrar—, y
      -- entre los dos pasan semanas: el dinero no sale al proveedor hasta que
      -- la operacion se completa, y hasta ese momento ELEGIBLE la rechaza por
      -- XPAY_COMPLETED_SQL.
      --
      -- Eso abre un hueco del que la comision no sale sola: la semana de su
      -- created_at todavia no era cobrable, y la semana en que se volvio
      -- cobrable ya no cae en el rango. Diez comisiones de X-Pay por
      -- $34,327.65 quedaron ahi; nueve se pagaron a mano escogiendolas una por
      -- una desde el Ledger —de ahi los cortes con periodos de 58, 74 y 109
      -- dias, que no son rangos que alguien tecleo sino el minimo y el maximo
      -- de lo que se selecciono—. Un asesor lo reporto asi: "las comisiones
      -- aun aparecen por pagar, y no se han sumado al total de esta semana ni
      -- de la anterior" (tarea 937, TKT-2026-3388).
      --
      -- La fecha correcta es el dia en que salio el pago al proveedor, que es
      -- justo cuando la operacion pasa a 'completado'. updated_at queda de
      -- respaldo para una operacion completada sin ese sello.
      CASE WHEN ac.shipment_type = 'XPAY' THEN (
        SELECT COALESCE(epr_f.proveedor_pagado_at, epr_f.updated_at)
          FROM entangled_payment_requests epr_f
         WHERE epr_f.id = ac.shipment_id
      ) END,
      -- PKG y DHL: el dia en que se pago la orden QUE LA RESPALDA. Mismo
      -- hueco que el de X-Pay —1,025 comisiones de DHL y 2,890 de PO Box no
      -- tienen client_paid_at— y mismo efecto: 139 de PKG por $34,832.62 y 60
      -- de DHL por $15,980.85 quedaron fechadas en una semana en la que
      -- todavia no eran cobrables.
      --
      -- La orden tiene que ser DEL MISMO CLIENTE, y eso no es un adorno. El
      -- amarre por package_ids @> shipment_id cruza de persona: una orden
      -- UW-/AA_DHL guarda ids de dhl_shipments y una comision de PO Box
      -- guarda ids de packages, y esos dos espacios de ids chocan. Al
      -- revisarlo, 161 enlaces de PO Box y 42 de DHL apuntaban a la orden de
      -- OTRO cliente; las 103 comisiones de PO Box que solo se sostienen en
      -- un enlace asi tienen todas un dhl_shipments con su mismo id. Sin
      -- este filtro, la fecha de cobro de un asesor saldria del dia en que
      -- otro cliente pago lo suyo.
      --
      -- Con el amarre limpio casi no queda ambiguedad: de 2,917 comisiones de
      -- PO Box solo 12 ven mas de una fecha y 3 separadas por mas de una
      -- semana; en DHL, 4 y 2. Se toma la PRIMERA, que es la orden con la que
      -- la comision se volvio cobrable.
      CASE WHEN ac.shipment_type IN ('PKG', 'DHL') THEN (
        SELECT MIN(pp_f.paid_at)
          FROM pobox_payments pp_f
         WHERE pp_f.status IN ('completed','paid')
           AND pp_f.paid_at IS NOT NULL
           AND pp_f.user_id = ac.client_id
           AND (
             (ac.shipment_type = 'PKG'
              AND COALESCE(pp_f.payment_reference,'') NOT LIKE 'UW-%'
              AND COALESCE(pp_f.service_type,'') <> 'AA_DHL'
              AND (pp_f.package_ids @> to_jsonb(ac.shipment_id)
                   OR pp_f.package_ids @> to_jsonb(
                        (SELECT pk_f.master_id FROM packages pk_f WHERE pk_f.id = ac.shipment_id))
                   OR pp_f.payment_reference = NULLIF(
                        (SELECT pk2_f.payment_reference FROM packages pk2_f WHERE pk2_f.id = ac.shipment_id), '')))
             OR (ac.shipment_type = 'DHL'
                 AND (pp_f.payment_reference LIKE 'UW-%' OR pp_f.service_type = 'AA_DHL')
                 AND (pp_f.package_ids @> to_jsonb(ac.shipment_id)
                      OR EXISTS (SELECT 1 FROM dhl_shipments d_f
                                  WHERE d_f.id = ac.shipment_id
                                    AND d_f.user_id = pp_f.user_id
                                    AND d_f.paid_at IS NOT NULL
                                    AND ABS(EXTRACT(EPOCH FROM (pp_f.paid_at - d_f.paid_at))) < 5)))
           )
      ) END
      ),
      ac.created_at
    ) AT TIME ZONE 'UTC' AT TIME ZONE 'America/Monterrey')::date`;

const rangoValido = (v: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/** Calcula el corte del periodo: una línea por asesor, con su detalle. */
async function calcularCorte(from: string, to: string) {
  const filas = await pool.query(
    `SELECT ac.id, ac.advisor_id, ac.advisor_name, ac.leader_id, ac.leader_name,
            ac.service_type, ac.tracking, ac.client_name, cu.box_id AS client_box,
            ac.payment_amount_mxn, ac.commission_rate_pct, ac.commission_amount_mxn,
            COALESCE(ac.leader_override_amount, 0) AS leader_override_amount,
            ac.created_at
       FROM advisor_commissions ac
       LEFT JOIN users cu ON cu.id = ac.client_id
      WHERE ${ELEGIBLE}
        -- Antes se filtraba FECHA_COBRABLE BETWEEN from AND to (ventana estricta).
        -- Eso dejaba HUÉRFANAS las comisiones que se volvían cobrables DESPUÉS de
        -- que su corte ya había cerrado: no entraban al corte cerrado (su fecha no
        -- caía en la ventana al momento de cerrar) y en el corte siguiente su fecha
        -- quedaba ANTES del nuevo 'from', así que no volvían a aparecer nunca ni se
        -- pagaban. El asesor las veía en el desglose ("por cobrar") pero NO en el
        -- panel / próximo corte de la app (TKT-2026-3933). Ahora el corte barre
        -- TODO lo cobrable hasta 'to'. No hay doble pago: ELEGIBLE exige
        -- status='pending' y cerrar un corte marca sus comisiones como 'paid', con
        -- lo que dejan de ser elegibles. El 'from' sigue siendo la etiqueta del
        -- periodo del corte, pero ya no excluye lo cobrable que se arrastra.
        AND ${FECHA_COBRABLE} <= $1::date
      ORDER BY ac.advisor_name, ac.created_at`,
    [to]
  );

  type Linea = {
    advisorId: number; advisorName: string; leaderId: number | null;
    own: number; override: number; guides: number;
    detalle: any[]; subs: Record<number, { name: string; monto: number; guias: number }>;
  };
  const porAsesor = new Map<number, Linea>();
  const nuevo = (id: number, nombre: string, leaderId: number | null): Linea => ({
    advisorId: id, advisorName: nombre, leaderId, own: 0, override: 0, guides: 0, detalle: [], subs: {},
  });

  for (const r of filas.rows) {
    const aid = Number(r.advisor_id);
    if (!porAsesor.has(aid)) porAsesor.set(aid, nuevo(aid, r.advisor_name || '—', r.leader_id ? Number(r.leader_id) : null));
    const l = porAsesor.get(aid)!;
    const monto = Number(r.commission_amount_mxn) || 0;
    l.own += monto;
    l.guides += 1;
    l.detalle.push({
      id: r.id,
      fecha: r.created_at,
      servicio: r.service_type,
      tracking: r.tracking,
      cliente: r.client_name,
      clienteBox: r.client_box,
      montoBase: Number(r.payment_amount_mxn) || 0,
      tasa: Number(r.commission_rate_pct) || 0,
      comision: monto,
      tipo: 'propia',
    });

    // Override del líder: lo cobra él porque es quien dispersa.
    const ov = Number(r.leader_override_amount) || 0;
    const lid = r.leader_id ? Number(r.leader_id) : null;
    if (lid && ov > 0) {
      if (!porAsesor.has(lid)) porAsesor.set(lid, nuevo(lid, r.leader_name || '—', null));
      const jefe = porAsesor.get(lid)!;
      jefe.override += ov;
      jefe.detalle.push({
        id: r.id,
        fecha: r.created_at,
        servicio: r.service_type,
        tracking: r.tracking,
        cliente: r.client_name,
        clienteBox: r.client_box,
        montoBase: Number(r.payment_amount_mxn) || 0,
        tasa: 0,
        comision: ov,
        tipo: 'override',
        subAsesor: r.advisor_name,
      });
      const s = jefe.subs[aid] || { name: r.advisor_name || '—', monto: 0, guias: 0 };
      s.monto += monto;   // lo que ese sub genera de lo SUYO (lo que el líder le dispersa)
      s.guias += 1;
      jefe.subs[aid] = s;
    }
  }

  const lineas = [...porAsesor.values()]
    .map(l => ({
      advisorId: l.advisorId,
      advisorName: l.advisorName,
      own: +l.own.toFixed(2),
      override: +l.override.toFixed(2),
      total: +(l.own + l.override).toFixed(2),
      guides: l.guides,
      detalle: l.detalle,
      subs: Object.entries(l.subs).map(([id, s]) => ({ subId: Number(id), name: s.name, monto: +s.monto.toFixed(2), guias: s.guias })),
    }))
    .filter(l => l.total > 0.005)
    .sort((a, b) => b.total - a.total);

  return {
    from, to,
    lineas,
    total: +lineas.reduce((s, l) => s + l.total, 0).toFixed(2),
    comisiones: filas.rows.length,
    ids: filas.rows.map((r: any) => Number(r.id)),
  };
}

/** GET /api/admin/commissions/cut/preview?from=&to= — lo que se va a pagar. */
export const previewCorte = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureEsquema();
    const def = periodoPorDefecto();
    const from = rangoValido(req.query.from) ? String(req.query.from) : def.from;
    const to = rangoValido(req.query.to) ? String(req.query.to) : def.to;
    const corte = await calcularCorte(from, to);
    res.json({ success: true, ...corte, ids: undefined });
  } catch (e: any) {
    console.error('[cortes] preview:', e);
    res.status(500).json({ error: 'No se pudo calcular el corte' });
  }
};

/** POST /api/admin/commissions/cut — cierra el corte y notifica. */
export const cerrarCorte = async (req: Request, res: Response): Promise<any> => {
  const client = await pool.connect();
  try {
    await ensureEsquema();
    const uid = (req as any).user?.userId || null;
    const def = periodoPorDefecto();
    const from = rangoValido(req.body?.from) ? String(req.body.from) : def.from;
    const to = rangoValido(req.body?.to) ? String(req.body.to) : def.to;

    const corte = await calcularCorte(from, to);
    if (corte.lineas.length === 0) {
      return res.status(400).json({ error: 'No hay comisiones cobrables en ese periodo' });
    }

    await client.query('BEGIN');
    const cab = await client.query(
      `INSERT INTO commission_cuts (period_start, period_end, total_mxn, advisor_count, created_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING id, created_at`,
      [from, to, corte.total, corte.lineas.length, uid]
    );
    const cutId = Number(cab.rows[0].id);

    for (const l of corte.lineas) {
      await client.query(
        `INSERT INTO commission_cut_lines (cut_id, advisor_id, advisor_name, own_mxn, override_mxn, total_mxn, guides_count, detalle, subs)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)`,
        [cutId, l.advisorId, l.advisorName, l.own, l.override, l.total, l.guides,
         JSON.stringify(l.detalle), JSON.stringify(l.subs)]
      );
    }

    // Marcar pagadas SOLO las comisiones que entraron en este corte.
    await client.query(
      `UPDATE advisor_commissions
          SET status = 'paid', paid_to_advisor_at = NOW(), paid_by_admin_id = $2, cut_id = $3
        WHERE id = ANY($1::int[])`,
      [corte.ids, uid, cutId]
    );
    await client.query('COMMIT');

    // Aviso a cada asesor. Si le toca $0 no entra siquiera en las líneas.
    const fmt = (n: number) => `$${n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const periodoTxt = `${from} al ${to}`;
    for (const l of corte.lineas) {
      const cuerpo = l.override > 0
        ? `Te tocan ${fmt(l.total)} del corte ${periodoTxt}: ${fmt(l.own)} de tus ${l.guides} guías y ${fmt(l.override)} de override por tus subasesores. Entra a Mis Comisiones › Historial para ver el detalle y descargar el PDF.`
        : `Te tocan ${fmt(l.total)} del corte ${periodoTxt} por ${l.guides} guías. Entra a Mis Comisiones › Historial para ver el detalle y descargar el PDF.`;
      try {
        const { createCustomNotification } = await import('./notificationController');
        await createCustomNotification(
          l.advisorId, `💰 Corte de comisiones · ${fmt(l.total)}`, cuerpo,
          'payment', 'cash-check', { type: 'commission_cut', cut_id: String(cutId), screen: 'AdvisorCommissions' }, '/comisiones'
        );
      } catch (e: any) { console.warn('[cortes] in-app:', e?.message); }
      try {
        const { sendPushToUsers } = await import('./pushService');
        await sendPushToUsers([l.advisorId], {
          title: `💰 Corte de comisiones · ${fmt(l.total)}`,
          body: cuerpo,
          data: { type: 'commission_cut', cut_id: String(cutId), screen: 'AdvisorCommissions' },
        });
      } catch (e: any) { console.warn('[cortes] push:', e?.message); }
    }

    res.json({ success: true, cutId, total: corte.total, advisors: corte.lineas.length, comisiones: corte.ids.length });
  } catch (e: any) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[cortes] cerrar:', e);
    res.status(500).json({ error: 'No se pudo cerrar el corte' });
  } finally {
    client.release();
  }
};

const SERVICIOS: Record<string, string> = {
  pobox_usa_mx: 'PO Box USA', aereo_china_mx: 'Aéreo China', maritimo_china_mx: 'Marítimo',
  nacional_mx: 'Nacional', liberacion_aa_dhl: 'DHL', gex_warranty: 'GEX', xpay: 'X-Pay',
  tdi_express: 'TDI Express',
};
const fechaCorta = (v: any) => { try { return new Date(v).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return ''; } };

/** Excel del corte: una pestaña de resumen y una por asesor. */
export const excelCorte = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureEsquema();
    const cutId = parseInt(String(req.params.id));
    let cab: any, lineas: any[];

    if (cutId) {
      const c = await pool.query(`SELECT * FROM commission_cuts WHERE id = $1`, [cutId]);
      if (c.rows.length === 0) return res.status(404).json({ error: 'Corte no encontrado' });
      cab = c.rows[0];
      lineas = (await pool.query(
        `SELECT * FROM commission_cut_lines WHERE cut_id = $1 ORDER BY total_mxn DESC`, [cutId])).rows
        .map(r => ({ advisorName: r.advisor_name, own: Number(r.own_mxn), override: Number(r.override_mxn),
                     total: Number(r.total_mxn), guides: r.guides_count, detalle: r.detalle || [], subs: r.subs || [] }));
    } else {
      // Vista previa: aún no existe el corte, se calcula al vuelo.
      const def = periodoPorDefecto();
      const from = rangoValido(req.query.from) ? String(req.query.from) : def.from;
      const to = rangoValido(req.query.to) ? String(req.query.to) : def.to;
      const prev = await calcularCorte(from, to);
      cab = { period_start: from, period_end: to, total_mxn: prev.total };
      lineas = prev.lineas;
    }

    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();

    // Resumen: lo que se le paga a cada quien.
    const resumen = [
      ['CORTE DE COMISIONES'],
      ['Periodo', `${fechaCorta(cab.period_start)} al ${fechaCorta(cab.period_end)}`],
      ['Asesores a pagar', lineas.length],
      ['Total del corte', Number(cab.total_mxn)],
      [],
      ['Asesor', 'Guías', 'Comisión propia', 'Override de subasesores', 'TOTAL A PAGAR'],
      ...lineas.map(l => [l.advisorName, l.guides, l.own, l.override, l.total]),
      [],
      ['', '', '', 'TOTAL', Number(cab.total_mxn)],
    ];
    const wsR = XLSX.utils.aoa_to_sheet(resumen);
    wsR['!cols'] = [{ wch: 32 }, { wch: 8 }, { wch: 16 }, { wch: 24 }, { wch: 16 }];
    XLSX.utils.book_append_sheet(wb, wsR, 'Resumen');

    // Una pestaña por asesor. El nombre de pestaña de Excel no admite más de 31
    // caracteres ni : \ / ? * [ ], y no puede repetirse.
    const usados = new Set<string>();
    for (const l of lineas) {
      let nombre = String(l.advisorName || 'Asesor').replace(/[:\\/?*[\]]/g, ' ').slice(0, 28).trim() || 'Asesor';
      let n = nombre, i = 2;
      while (usados.has(n.toLowerCase())) { n = `${nombre.slice(0, 25)} ${i++}`; }
      usados.add(n.toLowerCase());

      const filas: any[][] = [
        [`CORTE DE COMISIONES · ${l.advisorName}`],
        ['Periodo', `${fechaCorta(cab.period_start)} al ${fechaCorta(cab.period_end)}`],
        [],
        ['Comisión propia', l.own],
        ['Override de subasesores', l.override],
        ['TOTAL A PAGAR', l.total],
        [],
      ];
      if ((l.subs || []).length > 0) {
        filas.push(['LO QUE DEBES DISPERSAR A TUS SUBASESORES']);
        filas.push(['Subasesor', 'Guías', 'Le corresponde']);
        for (const s of l.subs) filas.push([s.name, s.guias, s.monto]);
        filas.push([]);
      }
      filas.push(['DETALLE GUÍA POR GUÍA']);
      filas.push(['Fecha', 'Servicio', 'Tracking', 'Cliente', 'N° Cliente', 'Monto base', 'Tasa %', 'Comisión', 'Concepto']);
      for (const d of l.detalle) {
        filas.push([
          fechaCorta(d.fecha), SERVICIOS[d.servicio] || d.servicio || '', d.tracking || '',
          d.cliente || '', d.clienteBox || '', d.montoBase, d.tasa,
          d.comision, d.tipo === 'override' ? `Override de ${d.subAsesor || 'subasesor'}` : 'Comisión propia',
        ]);
      }
      const ws = XLSX.utils.aoa_to_sheet(filas);
      ws['!cols'] = [{ wch: 14 }, { wch: 14 }, { wch: 24 }, { wch: 28 }, { wch: 12 }, { wch: 14 }, { wch: 8 }, { wch: 14 }, { wch: 26 }];
      XLSX.utils.book_append_sheet(wb, ws, n);
    }

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const archivo = `corte-comisiones-${cab.period_start}-a-${cab.period_end}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${archivo}"`);
    res.send(buf);
  } catch (e: any) {
    console.error('[cortes] excel:', e);
    res.status(500).json({ error: 'No se pudo generar el Excel' });
  }
};

/** GET /api/admin/commissions/cuts — histórico para el panel. */
export const listarCortes = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureEsquema();
    const r = await pool.query(
      `SELECT c.id, c.period_start, c.period_end, c.total_mxn, c.advisor_count, c.created_at,
              u.full_name AS created_by_name
         FROM commission_cuts c LEFT JOIN users u ON u.id = c.created_by
        ORDER BY c.id DESC LIMIT 60`);
    res.json({ success: true, cortes: r.rows });
  } catch (e: any) {
    console.error('[cortes] listar:', e);
    res.status(500).json({ error: 'No se pudieron cargar los cortes' });
  }
};

/**
 * Registra como PAGADAS un conjunto suelto de comisiones, dejando exactamente el
 * mismo rastro que un corte: registro en el historial, línea por asesor con su
 * propio y su override, cut_id en cada comisión y aviso al asesor.
 *
 * Existe porque "Marcar como Pagadas" solo hacía un UPDATE de status: sin
 * historial, sin notificación y sin contabilizar override. Se pagaron $15,941.66
 * asi el 03-sep y no quedó constancia de nada.
 *
 * Ojo con lo que SÍ y NO puede cubrir: el override de un líder no vive en sus
 * filas, vive en las de sus subasesores. Si sólo se marcan las filas del líder,
 * su override NO se liquida —no hay dónde anotarlo— y se devuelve en
 * `overrideNoCubierto` para que la pantalla lo advierta antes de confirmar.
 */
export async function registrarComisionesPagadas(
  commissionIds: number[],
  adminId: number | null,
  notes?: string | null
): Promise<{ cutId: number; total: number; lineas: any[]; comisiones: number; arrastradas: any[]; overrideNoCubierto: any[] }> {
  await ensureEsquema();
  const client = await pool.connect();
  try {
    // Solo las que siguen cobrables: si otra sesión ya las marcó, no se tocan
    // ni se cuentan dos veces.
    const filas = await client.query(
      `SELECT ac.id, ac.advisor_id, ac.advisor_name, ac.leader_id, ac.leader_name,
              ac.service_type, ac.tracking, ac.client_name, cu.box_id AS client_box,
              ac.payment_amount_mxn, ac.commission_rate_pct, ac.commission_amount_mxn,
              COALESCE(ac.leader_override_amount, 0) AS leader_override_amount,
              ac.created_at
         FROM advisor_commissions ac
         LEFT JOIN users cu ON cu.id = ac.client_id
        WHERE ac.id = ANY($1::int[])
          AND ac.status = 'pending'
          AND COALESCE(ac.awaiting_client_payment, FALSE) = FALSE
        ORDER BY ac.advisor_name, ac.created_at`,
      [commissionIds]
    );
    if (filas.rows.length === 0) {
      throw new Error('Ninguna de las comisiones seleccionadas sigue pendiente de pago');
    }

    // 🔗 Expansión del override. El override de un líder NO vive en sus filas,
    // vive en las de sus subasesores; si sólo se marcan las del líder, su
    // override queda pendiente y se le puede pagar dos veces. Así que al marcar
    // las filas de un líder se arrastran también las de sus subasesores que le
    // generan override. Eso liquida al líder Y al subasesor a la vez, que es lo
    // correcto: los dos cobran de la MISMA venta y siempre se pagan juntos
    // (es justo lo que hace el corte cuando ambas caen en la semana).
    const seleccionados = new Set<number>(filas.rows.map((r: any) => Number(r.advisor_id)));
    const yaIncluidas = new Set<number>(filas.rows.map((r: any) => Number(r.id)));
    const extra = await client.query(
      `SELECT ac.id, ac.advisor_id, ac.advisor_name, ac.leader_id, ac.leader_name,
              ac.service_type, ac.tracking, ac.client_name, cu.box_id AS client_box,
              ac.payment_amount_mxn, ac.commission_rate_pct, ac.commission_amount_mxn,
              COALESCE(ac.leader_override_amount, 0) AS leader_override_amount,
              ac.created_at
         FROM advisor_commissions ac
         LEFT JOIN users cu ON cu.id = ac.client_id
        WHERE ac.leader_id = ANY($1::int[])
          AND ac.status = 'pending'
          AND COALESCE(ac.awaiting_client_payment, FALSE) = FALSE
          AND COALESCE(ac.penalized, false) = false
          AND COALESCE(ac.leader_override_amount, 0) > 0
          AND NOT (ac.id = ANY($2::int[]))`,
      [[...seleccionados], [...yaIncluidas]]
    );
    const arrastradas = extra.rows.map((r: any) => ({
      tracking: r.tracking, subAsesor: r.advisor_name, lider: r.leader_name,
      propio: Number(r.commission_amount_mxn) || 0,
      override: Number(r.leader_override_amount) || 0,
    }));
    filas.rows.push(...extra.rows);

    const porAsesor = new Map<number, any>();
    const nueva = (id: number, nombre: string) => ({
      advisorId: id, advisorName: nombre, own: 0, override: 0, guides: 0, detalle: [] as any[], subs: {} as any,
    });
    for (const r of filas.rows) {
      const aid = Number(r.advisor_id);
      if (!porAsesor.has(aid)) porAsesor.set(aid, nueva(aid, r.advisor_name || '—'));
      const l = porAsesor.get(aid);
      const monto = Number(r.commission_amount_mxn) || 0;
      l.own += monto; l.guides += 1;
      l.detalle.push({
        id: r.id, fecha: r.created_at, servicio: r.service_type, tracking: r.tracking,
        cliente: r.client_name, clienteBox: r.client_box,
        montoBase: Number(r.payment_amount_mxn) || 0, tasa: Number(r.commission_rate_pct) || 0,
        comision: monto, tipo: 'propia',
      });
      // El override de estas filas le toca al líder de quien las hizo.
      const ov = Number(r.leader_override_amount) || 0;
      const lid = r.leader_id ? Number(r.leader_id) : null;
      if (lid && ov > 0) {
        if (!porAsesor.has(lid)) porAsesor.set(lid, nueva(lid, r.leader_name || '—'));
        const jefe = porAsesor.get(lid);
        jefe.override += ov;
        jefe.detalle.push({
          id: r.id, fecha: r.created_at, servicio: r.service_type, tracking: r.tracking,
          cliente: r.client_name, clienteBox: r.client_box, montoBase: Number(r.payment_amount_mxn) || 0,
          tasa: 0, comision: ov, tipo: 'override', subAsesor: r.advisor_name,
        });
        const sub = jefe.subs[aid] || { name: r.advisor_name || '—', monto: 0, guias: 0 };
        sub.monto += ov; sub.guias += 1; jefe.subs[aid] = sub;
      }
    }
    const lineas = [...porAsesor.values()].map(l => ({ ...l, total: l.own + l.override }));
    const total = lineas.reduce((a, l) => a + l.total, 0);
    const ids = filas.rows.map(r => Number(r.id));
    const fechas = filas.rows.map(r => new Date(r.created_at).toISOString().slice(0, 10)).sort();

    await client.query('BEGIN');
    const cab = await client.query(
      `INSERT INTO commission_cuts (period_start, period_end, total_mxn, advisor_count, created_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [fechas[0], fechas[fechas.length - 1], total, lineas.length, adminId]
    );
    const cutId = Number(cab.rows[0].id);
    for (const l of lineas) {
      await client.query(
        `INSERT INTO commission_cut_lines (cut_id, advisor_id, advisor_name, own_mxn, override_mxn, total_mxn, guides_count, detalle, subs)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)`,
        [cutId, l.advisorId, l.advisorName, l.own, l.override, l.total, l.guides,
         JSON.stringify(l.detalle), JSON.stringify(l.subs)]
      );
    }
    await client.query(
      `UPDATE advisor_commissions
          SET status = 'paid', paid_to_advisor_at = NOW(), paid_by_admin_id = $2,
              payment_notes = COALESCE($3, payment_notes), cut_id = $4, updated_at = NOW()
        WHERE id = ANY($1::int[])`,
      [ids, adminId, notes || null, cutId]
    );
    await client.query('COMMIT');

    // Override que estos asesores tienen pendiente y que ESTE pago no cubre,
    // porque vive en filas de sus subasesores que no se marcaron.
    const pendiente = await client.query(
      `SELECT ac.leader_id AS advisor_id, MAX(ac.leader_name) AS advisor_name,
              SUM(ac.leader_override_amount)::numeric(12,2) AS monto, COUNT(*)::int AS partidas
         FROM advisor_commissions ac
        WHERE ac.leader_id = ANY($1::int[])
          AND ac.status = 'pending'
          AND COALESCE(ac.awaiting_client_payment, FALSE) = FALSE
          AND COALESCE(ac.penalized, false) = false
          AND COALESCE(ac.leader_override_amount, 0) > 0
        GROUP BY ac.leader_id`,
      [lineas.map(l => l.advisorId)]
    );

    const fmt = (n: number) => `$${n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    for (const l of lineas) {
      const cuerpo = l.override > 0
        ? `Te pagamos ${fmt(l.total)}: ${fmt(l.own)} de tus ${l.guides} guías y ${fmt(l.override)} de override por tus subasesores. Entra a Mis Comisiones › Historial para ver el detalle.`
        : `Te pagamos ${fmt(l.total)} por ${l.guides} guías. Entra a Mis Comisiones › Historial para ver el detalle.`;
      try {
        const { createCustomNotification } = await import('./notificationController');
        await createCustomNotification(
          l.advisorId, `💰 Pago de comisiones · ${fmt(l.total)}`, cuerpo,
          'payment', 'cash-check', { type: 'commission_cut', cut_id: String(cutId), screen: 'AdvisorCommissions' }, '/comisiones'
        );
      } catch (e: any) { console.warn('[pago-comisiones] in-app:', e?.message); }
      try {
        const { sendPushToUsers } = await import('./pushService');
        await sendPushToUsers([l.advisorId], {
          title: `💰 Pago de comisiones · ${fmt(l.total)}`,
          body: cuerpo,
          data: { type: 'commission_cut', cut_id: String(cutId), screen: 'AdvisorCommissions' },
        });
      } catch (e: any) { console.warn('[pago-comisiones] push:', e?.message); }
    }

    return {
      cutId, total, lineas, comisiones: ids.length, arrastradas,
      overrideNoCubierto: pendiente.rows.map(r => ({
        advisorId: Number(r.advisor_id), advisorName: r.advisor_name,
        monto: Number(r.monto), partidas: Number(r.partidas),
      })),
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Periodo del corte EN CURSO: el viernes que ya arrancó y el jueves que viene.
 * Es el que se le va a pagar al asesor en el siguiente corte.
 */
export function periodoEnCurso(hoy = new Date()): { from: string; to: string } {
  const d = hoyEnMonterrey(hoy);   // misma razón que en periodoPorDefecto
  const dia = d.getUTCDay();                 // 0=dom … 5=vie
  const desdeViernes = ((dia - 5) + 7) % 7;  // días transcurridos desde el viernes
  const viernes = new Date(d); viernes.setUTCDate(d.getUTCDate() - desdeViernes);
  const jueves = new Date(viernes); jueves.setUTCDate(viernes.getUTCDate() + 6);
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  return { from: iso(viernes), to: iso(jueves) };
}

/**
 * GET /api/advisor/next-cut — lo que el asesor lleva acumulado y COBRABLE en la
 * semana en curso, o sea lo que va a salir en el próximo corte. Es el dato que
 * el asesor mira, no el acumulado histórico.
 */
export const proximoCorte = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureEsquema();
    const uid = Number((req as any).user?.userId);
    const { from, to } = periodoEnCurso();
    const corte = await calcularCorte(from, to);
    const mia = corte.lineas.find(l => l.advisorId === uid);
    res.json({
      success: true,
      from, to,
      total: mia?.total || 0,
      propia: mia?.own || 0,
      override: mia?.override || 0,
      guias: mia?.guides || 0,
      subs: mia?.subs || [],
    });
  } catch (e: any) {
    console.error('[cortes] proximoCorte:', e);
    res.status(500).json({ error: 'No se pudo calcular tu próximo corte' });
  }
};

/** GET /api/advisor/commission-cuts — los cortes que ha recibido el asesor. */
export const misCortes = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureEsquema();
    const uid = (req as any).user?.userId;
    const r = await pool.query(
      `SELECT l.id, l.cut_id, l.own_mxn, l.override_mxn, l.total_mxn, l.guides_count,
              l.detalle, l.subs, c.period_start, c.period_end, c.created_at
         FROM commission_cut_lines l JOIN commission_cuts c ON c.id = l.cut_id
        WHERE l.advisor_id = $1
        ORDER BY c.id DESC LIMIT 40`, [uid]);
    res.json({
      success: true,
      cortes: r.rows.map(x => ({
        id: x.id, cutId: x.cut_id,
        desde: x.period_start, hasta: x.period_end, fecha: x.created_at,
        propia: Number(x.own_mxn), override: Number(x.override_mxn), total: Number(x.total_mxn),
        guias: x.guides_count, detalle: x.detalle || [], subs: x.subs || [],
      })),
    });
  } catch (e: any) {
    console.error('[cortes] misCortes:', e);
    res.status(500).json({ error: 'No se pudieron cargar tus cortes' });
  }
};

/** GET /api/advisor/commission-cuts/:cutId/pdf — comprobante del corte. */
export const pdfMiCorte = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureEsquema();
    const uid = (req as any).user?.userId;
    const cutId = parseInt(String(req.params.cutId));
    const r = await pool.query(
      `SELECT l.*, c.period_start, c.period_end, c.created_at, u.full_name AS asesor
         FROM commission_cut_lines l
         JOIN commission_cuts c ON c.id = l.cut_id
         LEFT JOIN users u ON u.id = l.advisor_id
        WHERE l.cut_id = $1 AND l.advisor_id = $2`, [cutId, uid]);
    if (r.rows.length === 0) return res.status(404).json({ error: 'Corte no encontrado' });
    const l = r.rows[0];

    const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const normal = await doc.embedFont(StandardFonts.Helvetica);
    const negrita = await doc.embedFont(StandardFonts.HelveticaBold);
    const NARANJA = rgb(0.94, 0.35, 0.16);
    const GRIS = rgb(0.42, 0.45, 0.5);

    let page = doc.addPage([595, 842]);   // A4
    let y = 790;
    const M = 45;
    const nuevaPagina = () => { page = doc.addPage([595, 842]); y = 790; };
    const linea = (txt: string, opts: { x?: number; size?: number; bold?: boolean; color?: any } = {}) => {
      if (y < 60) nuevaPagina();
      page.drawText(txt, { x: opts.x ?? M, y, size: opts.size ?? 10, font: opts.bold ? negrita : normal, color: opts.color ?? rgb(0.1, 0.1, 0.1) });
    };
    const mx = (n: number) => `$${Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    linea('COMPROBANTE DE CORTE DE COMISIONES', { size: 16, bold: true, color: NARANJA }); y -= 24;
    linea(String(l.asesor || l.advisor_name || ''), { size: 12, bold: true }); y -= 16;
    linea(`Periodo: ${fechaCorta(l.period_start)} al ${fechaCorta(l.period_end)}`, { size: 10, color: GRIS }); y -= 14;
    linea(`Corte #${cutId} · generado el ${fechaCorta(l.created_at)}`, { size: 10, color: GRIS }); y -= 26;

    linea('Comisión propia', { bold: true }); linea(mx(l.own_mxn), { x: 440 }); y -= 16;
    linea('Override de subasesores', { bold: true }); linea(mx(l.override_mxn), { x: 440 }); y -= 16;
    linea('TOTAL A PAGAR', { bold: true, size: 12, color: NARANJA });
    linea(mx(l.total_mxn), { x: 440, bold: true, size: 12, color: NARANJA }); y -= 28;

    const subs: any[] = Array.isArray(l.subs) ? l.subs : [];
    if (subs.length > 0) {
      linea('LO QUE DEBES DISPERSAR A TUS SUBASESORES', { bold: true, size: 10 }); y -= 16;
      for (const s of subs) {
        linea(`${s.name} · ${s.guias} guías`, { size: 9, color: GRIS });
        linea(mx(s.monto), { x: 440, size: 9 }); y -= 13;
      }
      y -= 12;
    }

    linea('DETALLE GUÍA POR GUÍA', { bold: true, size: 10 }); y -= 15;
    linea('Fecha', { size: 8, bold: true, color: GRIS });
    linea('Servicio', { x: 105, size: 8, bold: true, color: GRIS });
    linea('Tracking', { x: 180, size: 8, bold: true, color: GRIS });
    linea('Cliente', { x: 330, size: 8, bold: true, color: GRIS });
    linea('Comisión', { x: 480, size: 8, bold: true, color: GRIS });
    y -= 12;
    const detalle: any[] = Array.isArray(l.detalle) ? l.detalle : [];
    for (const d of detalle) {
      linea(fechaCorta(d.fecha), { size: 8 });
      linea(String(SERVICIOS[d.servicio] || d.servicio || '').slice(0, 14), { x: 105, size: 8 });
      linea(String(d.tracking || '').slice(0, 26), { x: 180, size: 8 });
      linea(String(d.clienteBox || d.cliente || '').slice(0, 22), { x: 330, size: 8 });
      linea(mx(d.comision), { x: 480, size: 8 });
      y -= 11;
    }

    const bytes = await doc.save();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="corte-${cutId}.pdf"`);
    res.send(Buffer.from(bytes));
  } catch (e: any) {
    console.error('[cortes] pdf:', e);
    res.status(500).json({ error: 'No se pudo generar el PDF' });
  }
};
