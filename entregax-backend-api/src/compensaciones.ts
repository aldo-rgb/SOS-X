// ============================================================
// Guías compensadas (tarea 1282)
//
// Una guía "compensada" es la que EntregaX decide absorber —por un problema,
// un retraso, una pérdida— y NO se le cobra al cliente. Antes no había dónde
// registrarlo: la guía quedaba pendiente de pago para siempre o alguien le
// borraba el costo a mano, sin rastro de quién ni por qué.
//
// Aquí se marca con una bandera + motivo + quién y cuándo. El costo ORIGINAL
// se conserva en la fila (para reclamarlo al proveedor); lo que cambia es que
// `totalCanonicoDeOrden` la excluye del cobro. Marcar es decisión de Dirección.
// Solo aplica a guías que NO se han cobrado: lo ya cobrado no se toca (si ya
// se pagó, la compensación va como saldo a favor, por otro flujo).
// ============================================================
import { Request, Response } from 'express';
import { pool } from './db';

const ROLES_COMPENSAR = ['super_admin', 'admin', 'director'];

const authUserId = (req: Request): number | null => {
  const u = (req as any).user;
  return u?.userId ?? u?.id ?? null;
};
const authUserRole = (req: Request): string => String((req as any).user?.role || '');

export async function ensureCompensacionColumns(): Promise<void> {
  await pool.query(`
    ALTER TABLE packages
      ADD COLUMN IF NOT EXISTS compensada BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS compensada_motivo TEXT,
      ADD COLUMN IF NOT EXISTS compensada_por INTEGER,
      ADD COLUMN IF NOT EXISTS compensada_at TIMESTAMPTZ
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_packages_compensada ON packages (compensada) WHERE compensada = TRUE`);
}

// ¿La guía ya se cobró? Si sí, NO se puede compensar (no se mueve dinero ya
// cobrado). Se revisa el propio payment_status y si vive en una orden pagada.
async function guiaYaCobrada(pkgId: number): Promise<boolean> {
  const r = await pool.query(
    `SELECT 1
       FROM packages p
      WHERE p.id = $1
        AND (
          LOWER(COALESCE(p.payment_status,'')) = 'paid'
          OR EXISTS (
            SELECT 1 FROM pobox_payments o
             WHERE o.status = 'paid'
               AND o.package_ids @> to_jsonb(ARRAY[COALESCE(p.master_id, p.id)]))
        )
      LIMIT 1`,
    [pkgId]
  );
  return (r.rowCount ?? 0) > 0;
}

// Núcleo: marca una guía (ya resuelta a su fila) como compensada.
async function marcarCompensada(req: Request, res: Response, pkgId: number, motivo: string): Promise<any> {
  if (!motivo) return res.status(400).json({ error: 'Escribe el motivo de la compensación.' });
  const g = await pool.query(
    `SELECT id, tracking_internal, compensada FROM packages WHERE id = $1`, [pkgId]);
  if (g.rows.length === 0) return res.status(404).json({ error: 'La guía no existe.' });
  if (g.rows[0].compensada) return res.status(409).json({ error: 'Esa guía ya está marcada como compensada.' });
  if (await guiaYaCobrada(pkgId)) {
    return res.status(409).json({
      error: 'Esta guía ya fue cobrada. No se compensa (no se mueve dinero ya cobrado); '
           + 'si procede, abónale saldo a favor al cliente.',
    });
  }
  const uid = authUserId(req);
  await pool.query(
    `UPDATE packages
        SET compensada = TRUE, compensada_motivo = $2, compensada_por = $3,
            compensada_at = NOW(), updated_at = NOW()
      WHERE id = $1`,
    [pkgId, motivo.slice(0, 1000), uid]
  );
  return res.json({
    success: true,
    message: `Guía ${g.rows[0].tracking_internal} marcada como compensada. Sale del cobro.`,
  });
}

/** POST /api/admin/packages/:id/compensar  { motivo } */
export const compensarGuia = async (req: Request, res: Response): Promise<any> => {
  try {
    if (!ROLES_COMPENSAR.includes(authUserRole(req))) {
      return res.status(403).json({ error: 'Solo Dirección puede compensar una guía.' });
    }
    const pkgId = Number(req.params.id);
    const motivo = String((req.body?.motivo ?? '')).trim();
    if (!Number.isFinite(pkgId) || pkgId <= 0) return res.status(400).json({ error: 'Guía inválida.' });
    return await marcarCompensada(req, res, pkgId, motivo);
  } catch (e: any) {
    console.error('[compensar] error:', e?.message);
    return res.status(500).json({ error: 'No se pudo compensar la guía.' });
  }
};

/** POST /api/admin/packages/compensar-por-guia  { tracking, motivo } */
export const compensarPorGuia = async (req: Request, res: Response): Promise<any> => {
  try {
    if (!ROLES_COMPENSAR.includes(authUserRole(req))) {
      return res.status(403).json({ error: 'Solo Dirección puede compensar una guía.' });
    }
    const tracking = String((req.body?.tracking ?? '')).trim();
    const motivo = String((req.body?.motivo ?? '')).trim();
    if (!tracking) return res.status(400).json({ error: 'Escribe el número de guía.' });
    const g = await pool.query(
      `SELECT id FROM packages
        WHERE UPPER(tracking_internal) = UPPER($1) OR UPPER(COALESCE(tracking_provider,'')) = UPPER($1)
        LIMIT 1`, [tracking]);
    if (g.rows.length === 0) return res.status(404).json({ error: `No encontré la guía ${tracking}.` });
    return await marcarCompensada(req, res, Number(g.rows[0].id), motivo);
  } catch (e: any) {
    console.error('[compensarPorGuia] error:', e?.message);
    return res.status(500).json({ error: 'No se pudo compensar la guía.' });
  }
};

/** POST /api/admin/packages/:id/descompensar */
export const descompensarGuia = async (req: Request, res: Response): Promise<any> => {
  try {
    if (!ROLES_COMPENSAR.includes(authUserRole(req))) {
      return res.status(403).json({ error: 'Solo Dirección puede revertir una compensación.' });
    }
    const pkgId = Number(req.params.id);
    if (!Number.isFinite(pkgId) || pkgId <= 0) return res.status(400).json({ error: 'Guía inválida.' });
    const g = await pool.query(`SELECT id, tracking_internal, compensada FROM packages WHERE id = $1`, [pkgId]);
    if (g.rows.length === 0) return res.status(404).json({ error: 'La guía no existe.' });
    if (!g.rows[0].compensada) return res.status(409).json({ error: 'Esa guía no está compensada.' });

    await pool.query(
      `UPDATE packages
          SET compensada = FALSE, compensada_motivo = NULL, compensada_por = NULL,
              compensada_at = NULL, updated_at = NOW()
        WHERE id = $1`, [pkgId]);
    return res.json({ success: true, message: `Compensación revertida: ${g.rows[0].tracking_internal} vuelve al cobro.` });
  } catch (e: any) {
    console.error('[descompensar] error:', e?.message);
    return res.status(500).json({ error: 'No se pudo revertir la compensación.' });
  }
};

/** GET /api/admin/packages/compensadas */
export const listarCompensadas = async (_req: Request, res: Response): Promise<any> => {
  try {
    const r = await pool.query(
      `SELECT p.id, p.tracking_internal, p.service_type, p.status, p.compensada_motivo,
              p.compensada_at, p.compensada_por,
              COALESCE(NULLIF(p.pobox_service_cost,0), NULLIF(p.assigned_cost_mxn,0),
                       NULLIF(p.air_sale_price,0), 0)::numeric AS costo_estimado,
              u.full_name AS cliente, u.box_id AS casillero,
              qp.full_name AS compensada_por_nombre
         FROM packages p
         LEFT JOIN users u  ON u.id = p.user_id
         LEFT JOIN users qp ON qp.id = p.compensada_por
        WHERE p.compensada = TRUE
        ORDER BY p.compensada_at DESC NULLS LAST
        LIMIT 500`
    );
    const total = r.rows.reduce((s: number, x: any) => s + (Number(x.costo_estimado) || 0), 0);
    return res.json({ compensadas: r.rows, count: r.rows.length, costo_absorbido_estimado: Math.round(total * 100) / 100 });
  } catch (e: any) {
    console.error('[listarCompensadas] error:', e?.message);
    return res.status(500).json({ error: 'No se pudieron listar las guías compensadas.' });
  }
};
