// Bitácora de cambios por orden y por guía (tarea 1245).
//
// Qué resuelve: hoy los cambios de dinero (total, flete sellado, tarifa, estado
// de pago, ajustes) se hacían a mano y el único rastro era el comentario que la
// persona dejara en una tarea. La bitácora deja el rastro EN el registro: quién
// cambió qué, cuándo y de cuánto a cuánto.
//
// Dos fuentes, unidas al consultar:
//   1) Lo que YA se registraba: guias_ajustes_financieros (cargos extra,
//      descuentos y el flete capturado a mano como "Costo de envío nacional" de
//      las tareas 1128/1209/1218). Trae autor (autorizado_por) y fecha. Se
//      muestra retroactivo, sin backfill.
//   2) Lo nuevo, hacia adelante: la tabla bitacora_cambios, que este helper llena
//      en los puntos donde cambia el dinero o el estado (total de la orden,
//      estado de pago, etc.).
//
// Forward-only: no se reescriben registros viejos; la bitácora nueva aplica a los
// cambios que ocurran de aquí en adelante.

import { pool } from './db';

export async function ensureBitacoraTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bitacora_cambios (
      id            SERIAL PRIMARY KEY,
      entidad       TEXT NOT NULL,            -- 'orden' | 'guia'
      orden_ref     TEXT,                     -- payment_reference de la orden
      guia_tracking TEXT,                     -- tracking de la guía (si aplica)
      campo         TEXT NOT NULL,            -- total | flete | tarifa | estado_pago | sucursal | asignacion | costo_sellado | recosteo
      valor_antes   TEXT,
      valor_despues TEXT,
      moneda        TEXT DEFAULT 'MXN',
      actor_id      INTEGER,
      actor_nombre  TEXT,
      origen        TEXT,                     -- orden-asesor | ajuste-manual | cambio-estado | recosteo | sellado-auto ...
      motivo        TEXT,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_bitacora_orden ON bitacora_cambios (orden_ref)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_bitacora_guia ON bitacora_cambios (guia_tracking)`);
}

let tablaLista = false;
async function asegurar(): Promise<void> {
  if (tablaLista) return;
  try { await ensureBitacoraTable(); tablaLista = true; } catch (e: any) {
    console.warn('[bitacora] no pude asegurar la tabla:', e?.message);
  }
}

export interface CambioBitacora {
  entidad: 'orden' | 'guia';
  ordenRef?: string | null;
  guiaTracking?: string | null;
  campo: string;
  valorAntes?: string | number | null;
  valorDespues?: string | number | null;
  moneda?: string;
  actorId?: number | null;
  actorNombre?: string | null;
  origen?: string | null;
  motivo?: string | null;
}

/**
 * Registra un cambio en la bitácora. Best-effort: nunca lanza al llamador — un
 * problema de bitácora no debe tumbar la operación que la generó. Si antes y
 * después son iguales, no registra nada.
 */
export async function registrarCambio(c: CambioBitacora): Promise<void> {
  try {
    const antes = c.valorAntes == null ? null : String(c.valorAntes);
    const despues = c.valorDespues == null ? null : String(c.valorDespues);
    if (antes === despues) return;
    await asegurar();
    let actorNombre = c.actorNombre || null;
    if (!actorNombre && c.actorId) {
      try {
        const u = await pool.query('SELECT full_name FROM users WHERE id=$1', [c.actorId]);
        actorNombre = u.rows[0]?.full_name || null;
      } catch { /* sin nombre */ }
    }
    await pool.query(
      `INSERT INTO bitacora_cambios
         (entidad, orden_ref, guia_tracking, campo, valor_antes, valor_despues, moneda, actor_id, actor_nombre, origen, motivo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [c.entidad, c.ordenRef || null, c.guiaTracking || null, c.campo, antes, despues,
       c.moneda || 'MXN', c.actorId || null, actorNombre, c.origen || null, c.motivo || null],
    );
  } catch (e: any) {
    console.warn('[bitacora] no pude registrar el cambio:', e?.message);
  }
}

// GET /api/admin/bitacora?orden_ref=RO-... | ?guia=US-...
// Devuelve la bitácora unida (cambios nuevos + ajustes históricos) ordenada por fecha desc.
export async function consultarBitacora(req: any, res: any): Promise<void> {
  try {
    await asegurar();
    const ordenRef = req.query.orden_ref ? String(req.query.orden_ref).trim() : '';
    const guia = req.query.guia ? String(req.query.guia).trim() : '';
    if (!ordenRef && !guia) { res.status(400).json({ error: 'Falta orden_ref o guia' }); return; }

    // Guías de la orden (para traer sus ajustes y cambios por guía).
    let trackings: string[] = [];
    if (ordenRef) {
      const o = await pool.query(
        `SELECT package_ids FROM pobox_payments WHERE payment_reference = $1 ORDER BY created_at DESC LIMIT 1`,
        [ordenRef]);
      const ids = (o.rows[0]?.package_ids || []).map((n: any) => Number(n)).filter((n: number) => Number.isFinite(n) && n > 0);
      if (ids.length) {
        const t = await pool.query(
          `SELECT tracking_internal FROM packages WHERE id = ANY($1::int[]) OR master_id = ANY($1::int[])`, [ids]);
        trackings = t.rows.map((r: any) => r.tracking_internal).filter(Boolean);
      }
    }
    if (guia) trackings.push(guia);
    trackings = Array.from(new Set(trackings));

    // 1) Cambios nuevos (bitacora_cambios).
    const b = await pool.query(
      `SELECT 'cambio' AS fuente, campo, valor_antes, valor_despues, moneda,
              actor_id, actor_nombre, origen, motivo, created_at AS fecha, guia_tracking
         FROM bitacora_cambios
        WHERE ($1 <> '' AND orden_ref = $1)
           OR ($2::text[] IS NOT NULL AND guia_tracking = ANY($2::text[]))`,
      [ordenRef, trackings.length ? trackings : null]);

    // 2) Ajustes históricos (cargos extra / descuentos / flete manual).
    let ajustes: any[] = [];
    if (trackings.length || ordenRef) {
      const a = await pool.query(
        `SELECT 'ajuste' AS fuente,
                CASE WHEN aj.tipo='descuento' THEN 'descuento' ELSE 'cargo_extra' END AS campo,
                NULL::text AS valor_antes,
                (CASE WHEN aj.tipo='descuento' THEN '-' ELSE '+' END ||
                   to_char(aj.monto, 'FM999999990.00') || ' ' || COALESCE(aj.moneda,'MXN')) AS valor_despues,
                COALESCE(aj.moneda,'MXN') AS moneda,
                aj.autorizado_por AS actor_id,
                u.full_name AS actor_nombre,
                'ajuste-manual' AS origen,
                COALESCE(aj.concepto,'') || CASE WHEN aj.notas IS NOT NULL THEN ' — ' || aj.notas ELSE '' END AS motivo,
                aj.fecha_registro AS fecha,
                aj.guia_tracking
           FROM guias_ajustes_financieros aj
           LEFT JOIN users u ON u.id = aj.autorizado_por
          WHERE aj.activo = TRUE
            AND ( ($1 <> '' AND aj.payment_reference = $1)
               OR ($2::text[] IS NOT NULL AND aj.guia_tracking = ANY($2::text[])) )`,
        [ordenRef, trackings.length ? trackings : null]);
      ajustes = a.rows;
    }

    const todo = [...b.rows, ...ajustes].sort(
      (x, y) => new Date(y.fecha).getTime() - new Date(x.fecha).getTime());

    res.json({ success: true, orden_ref: ordenRef || null, guias: trackings, movimientos: todo });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Error al consultar la bitácora' });
  }
}
