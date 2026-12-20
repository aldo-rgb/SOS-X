// ============================================================================
// DISPUTAS DE PESO CON MOJIE (proveedor China) — tarea 1259
// ============================================================================
// Cuando el peso cobrable de nuestro sistema no coincide con el de Mojie, el
// equipo de Centro de Soporte levanta una DISPUTA (desde el ticket) para llevar
// el control y reclamarle al proveedor. Esto NO mueve dinero del cliente: es el
// registro y seguimiento de la diferencia frente a Mojie. El abono o ajuste al
// cliente, si procede, se decide aparte (dirección).
//
// Flujo de estados:
//   abierta → en_revision → reclamada_proveedor → resuelta | rechazada
// ============================================================================
import { Response } from 'express';
import { pool } from './db';
import { AuthRequest } from './authController';

const ESTADOS = ['abierta', 'en_revision', 'reclamada_proveedor', 'resuelta', 'rechazada'];

let tablaLista = false;
async function ensureTabla(): Promise<void> {
  if (tablaLista) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mojie_weight_disputes (
      id                 SERIAL PRIMARY KEY,
      ticket_id          INTEGER,
      ticket_folio       TEXT,
      guia               TEXT NOT NULL,
      cliente            TEXT,
      client_id          INTEGER,
      ctns               INTEGER,
      peso_sistema       NUMERIC(12,2),
      peso_mojie         NUMERIC(12,2),
      diferencia_kg      NUMERIC(12,2),
      monto_estimado_mxn NUMERIC(14,2),
      moneda             TEXT DEFAULT 'MXN',
      estado             TEXT NOT NULL DEFAULT 'abierta',
      nota               TEXT,
      resolucion         TEXT,
      created_by         INTEGER,
      created_by_nombre  TEXT,
      resuelto_por       INTEGER,
      resuelto_nombre    TEXT,
      resuelto_at        TIMESTAMPTZ,
      created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`).catch(() => {});
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_mojie_disputes_estado ON mojie_weight_disputes(estado)`).catch(() => {});
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_mojie_disputes_ticket ON mojie_weight_disputes(ticket_id)`).catch(() => {});
  tablaLista = true;
}

const num = (v: any): number | null => (v != null && v !== '' && Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null);

// ----------------------------------------------------------------------------
// POST /api/support/mojie-disputes — levantar una disputa (desde el ticket)
// Body: { ticket_id?, ticket_folio?, guia, cliente?, client_id?, ctns?,
//         peso_sistema?, peso_mojie?, monto_estimado_mxn?, moneda?, nota? }
// ----------------------------------------------------------------------------
export const crearDisputaMojie = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    await ensureTabla();
    const b = req.body || {};
    const guia = String(b.guia || '').trim();
    if (!guia) return res.status(400).json({ error: 'Escribe la guía en disputa.' });
    const pesoSistema = num(b.peso_sistema);
    const pesoMojie = num(b.peso_mojie);
    const diferencia = (pesoSistema != null && pesoMojie != null)
      ? Math.round((pesoSistema - pesoMojie) * 100) / 100 : null;
    const uid = Number((req as any).user?.userId || (req as any).user?.id) || null;
    const nombre = String((req as any).user?.full_name || (req as any).user?.name || '').trim() || null;

    const r = await pool.query(
      `INSERT INTO mojie_weight_disputes
         (ticket_id, ticket_folio, guia, cliente, client_id, ctns, peso_sistema, peso_mojie,
          diferencia_kg, monto_estimado_mxn, moneda, nota, created_by, created_by_nombre)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING id`,
      [
        b.ticket_id ? Number(b.ticket_id) : null,
        String(b.ticket_folio || '').trim() || null,
        guia,
        String(b.cliente || '').trim() || null,
        b.client_id ? Number(b.client_id) : null,
        b.ctns != null && Number(b.ctns) > 0 ? Math.floor(Number(b.ctns)) : null,
        pesoSistema, pesoMojie, diferencia,
        num(b.monto_estimado_mxn),
        ['MXN', 'USD'].includes(String(b.moneda || '').toUpperCase()) ? String(b.moneda).toUpperCase() : 'MXN',
        String(b.nota || '').trim() || null,
        uid, nombre,
      ]
    );
    return res.json({ success: true, id: r.rows[0].id });
  } catch (e: any) {
    console.error('[mojie-disputes crear]', e?.message);
    return res.status(500).json({ error: 'No pude levantar la disputa.' });
  }
};

// ----------------------------------------------------------------------------
// GET /api/support/mojie-disputes?estado=  — lista + totales por estado
// ----------------------------------------------------------------------------
export const listarDisputasMojie = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    await ensureTabla();
    const estado = ESTADOS.includes(String(req.query.estado || '')) ? String(req.query.estado) : null;
    const r = await pool.query(
      `SELECT id, ticket_id, ticket_folio, guia, cliente, client_id, ctns,
              peso_sistema, peso_mojie, diferencia_kg, monto_estimado_mxn, moneda,
              estado, nota, resolucion, created_by_nombre, resuelto_nombre,
              TO_CHAR(created_at AT TIME ZONE 'America/Monterrey', 'YYYY-MM-DD HH24:MI') AS creada,
              TO_CHAR(resuelto_at AT TIME ZONE 'America/Monterrey', 'YYYY-MM-DD HH24:MI') AS resuelta
         FROM mojie_weight_disputes
        ${estado ? 'WHERE estado = $1' : ''}
        ORDER BY created_at DESC
        LIMIT 500`,
      estado ? [estado] : []);
    // Contadores por estado y diferencia acumulada abierta (lo que se reclama).
    const resumen = await pool.query(
      `SELECT estado, COUNT(*)::int AS n,
              COALESCE(SUM(diferencia_kg), 0)::numeric AS kg,
              COALESCE(SUM(monto_estimado_mxn), 0)::numeric AS monto
         FROM mojie_weight_disputes GROUP BY estado`);
    return res.json({ success: true, disputas: r.rows, resumen: resumen.rows });
  } catch (e: any) {
    console.error('[mojie-disputes listar]', e?.message);
    return res.status(500).json({ error: 'No pude listar las disputas.' });
  }
};

// ----------------------------------------------------------------------------
// PATCH /api/support/mojie-disputes/:id — avanzar estado / editar datos
// Body: { estado?, resolucion?, peso_sistema?, peso_mojie?, monto_estimado_mxn?, nota? }
// ----------------------------------------------------------------------------
export const actualizarDisputaMojie = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    await ensureTabla();
    const id = Number(req.params.id);
    if (!id) return res.status(400).json({ error: 'id inválido' });
    const b = req.body || {};
    const uid = Number((req as any).user?.userId || (req as any).user?.id) || null;
    const nombre = String((req as any).user?.full_name || (req as any).user?.name || '').trim() || null;

    const sets: string[] = [];
    const vals: any[] = [];
    const push = (col: string, v: any) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };

    if (b.estado !== undefined) {
      const estado = String(b.estado);
      if (!ESTADOS.includes(estado)) return res.status(400).json({ error: 'Estado inválido.' });
      push('estado', estado);
      if (['resuelta', 'rechazada'].includes(estado)) {
        push('resuelto_por', uid); push('resuelto_nombre', nombre);
        sets.push('resuelto_at = NOW()');
      }
    }
    if (b.resolucion !== undefined) push('resolucion', String(b.resolucion || '').trim() || null);
    if (b.nota !== undefined) push('nota', String(b.nota || '').trim() || null);
    if (b.peso_sistema !== undefined) push('peso_sistema', num(b.peso_sistema));
    if (b.peso_mojie !== undefined) push('peso_mojie', num(b.peso_mojie));
    if (b.monto_estimado_mxn !== undefined) push('monto_estimado_mxn', num(b.monto_estimado_mxn));
    // Recalcular la diferencia si tocaron algún peso.
    if (b.peso_sistema !== undefined || b.peso_mojie !== undefined) {
      const cur = await pool.query(`SELECT peso_sistema, peso_mojie FROM mojie_weight_disputes WHERE id=$1`, [id]);
      const ps = b.peso_sistema !== undefined ? num(b.peso_sistema) : (cur.rows[0]?.peso_sistema != null ? Number(cur.rows[0].peso_sistema) : null);
      const pm = b.peso_mojie !== undefined ? num(b.peso_mojie) : (cur.rows[0]?.peso_mojie != null ? Number(cur.rows[0].peso_mojie) : null);
      push('diferencia_kg', (ps != null && pm != null) ? Math.round((ps - pm) * 100) / 100 : null);
    }
    if (sets.length === 0) return res.status(400).json({ error: 'Nada que actualizar.' });
    sets.push('updated_at = NOW()');
    vals.push(id);
    await pool.query(`UPDATE mojie_weight_disputes SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
    return res.json({ success: true, id });
  } catch (e: any) {
    console.error('[mojie-disputes actualizar]', e?.message);
    return res.status(500).json({ error: 'No pude actualizar la disputa.' });
  }
};
