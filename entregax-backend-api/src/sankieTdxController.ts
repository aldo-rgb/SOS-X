// ============================================================================
// CAPTURA OPERATIVA DE SUPUESTO DE COBRO — SANKIE / TDI EXPRESS (tarea 974)
// ============================================================================
// Hoy la operación de Sankie (China) se maneja por correo: China avisa que
// envió una guía y EntregaX la procesa a mano. Esta captura mueve ese paso al
// sistema: sobre una guía TDX (TDI Express) ya existente, Sankie registra con
// qué SUPUESTO DE COBRO llega, para que la operación procese según la
// instrucción en vez de deducirla del correo.
//
//   Supuesto 1 — Todo pagado en China: EntregaX no cobra; sale libre.
//   Supuesto 2 — Flete pagado en China: se cobra solo la parte de México
//                (liberación, impuestos y envío nacional).
//   Supuesto 3 — Cobrar todo: China indica un monto CERRADO que ya incluye
//                todo; ese es el total a cobrar al cliente.
//
// ALCANCE (confirmado con Aldo, 10-dic-2026): SOLO la captura operativa. No
// genera cobros ni mueve crédito aquí; la parte financiera (abonar el monto
// autorizado tras la compulsa de Debit Notes al crédito de Sankie, S105) es una
// fase posterior. Exclusivo del mostrador de Sankie: china@entregax.com.
// ============================================================================
import { Response } from 'express';
import { pool } from './db';
import { AuthRequest } from './authController';

// El único mostrador autorizado para esta captura. Se deja como constante para
// que "exclusivo de este mostrador" sea explícito y fácil de cambiar.
const EMAIL_SANKIE = 'china@entregax.com';

/** ¿Quien pide es el mostrador de Sankie (o super_admin, para soporte)? */
export const esMostradorSankie = (req: AuthRequest): boolean => {
  const email = String((req as any).user?.email || '').toLowerCase();
  const role = String((req as any).user?.role || '').toLowerCase();
  return email === EMAIL_SANKIE || role === 'super_admin';
};

const guard = (req: AuthRequest, res: Response): boolean => {
  if (!esMostradorSankie(req)) {
    res.status(403).json({ error: 'Esta herramienta es exclusiva del mostrador de Sankie.' });
    return false;
  }
  return true;
};

let tablaLista = false;
const ensureTabla = async (): Promise<void> => {
  if (tablaLista) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tdx_sankie_cobro (
      package_id        INTEGER PRIMARY KEY,
      tracking_internal TEXT,
      supuesto          SMALLINT NOT NULL CHECK (supuesto IN (1, 2, 3)),
      monto_cobrar      NUMERIC(12,2),
      moneda            TEXT DEFAULT 'USD',
      costo_por_caja    NUMERIC(12,2),
      notas             TEXT,
      set_by            INTEGER,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`).catch(() => {});
  tablaLista = true;
};

// El número de guía se teclea o se escanea: normaliza espacios y mayúsculas, y
// acepta tanto el master (TDX-…) como una caja hija (TDX-…-0001) resolviendo a
// su master.
const limpiarTracking = (t: string): string => String(t || '').trim().replace(/\s+/g, '').toUpperCase();

/** Busca la guía TDX (master) y el supuesto ya capturado, si hay. */
const buscarMasterTdx = async (tracking: string) => {
  const t = limpiarTracking(tracking);
  const base = t.replace(/-\d{3,4}$/, ''); // TDX-xxxx-0001 -> TDX-xxxx
  const r = await pool.query(
    `SELECT m.id, m.tracking_internal, m.box_id, m.status::text AS status,
            m.total_boxes, m.weight, m.user_id,
            u.full_name AS cliente, u.box_id AS cliente_box_id
       FROM packages m
       LEFT JOIN users u ON u.id = m.user_id
      WHERE m.air_source = 'tdi_express'
        AND (m.is_master = TRUE OR m.master_id IS NULL)
        AND (UPPER(m.tracking_internal) = $1 OR UPPER(m.tracking_internal) = $2)
      LIMIT 1`,
    [t, base]
  );
  return r.rows[0] || null;
};

// ============================================================================
// GET /api/sankie/tdx/:tracking  — buscar una guía TDX y su supuesto
// ============================================================================
export const lookupTdxGuia = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    if (!guard(req, res)) return;
    await ensureTabla();
    const master = await buscarMasterTdx(String(req.params.tracking || ''));
    if (!master) {
      return res.json({ found: false, nota: 'No encontré una guía TDX (TDI Express) con ese número.' });
    }
    const cobro = await pool.query(
      `SELECT supuesto, monto_cobrar, moneda, costo_por_caja, notas, updated_at
         FROM tdx_sankie_cobro WHERE package_id = $1`, [master.id]);
    return res.json({ found: true, guia: master, supuesto_actual: cobro.rows[0] || null });
  } catch (e: any) {
    console.error('[sankie-tdx lookup]', e?.message);
    return res.status(500).json({ error: 'No pude buscar la guía TDX.' });
  }
};

// ============================================================================
// POST /api/sankie/tdx-supuesto  — guardar/actualizar el supuesto de una guía
// Body: { tracking, supuesto (1|2|3), monto_cobrar?, moneda?, costo_por_caja?, notas? }
// ============================================================================
export const guardarSupuestoTdx = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    if (!guard(req, res)) return;
    await ensureTabla();
    const b = req.body || {};
    const supuesto = Number(b.supuesto);
    if (![1, 2, 3].includes(supuesto)) {
      return res.status(400).json({ error: 'Elige un supuesto válido: 1, 2 o 3.' });
    }
    const master = await buscarMasterTdx(String(b.tracking || ''));
    if (!master) {
      return res.status(404).json({ error: 'No encontré una guía TDX con ese número.' });
    }
    // El supuesto 3 es un monto cerrado: sin monto no hay nada que cobrar.
    let monto: number | null = null;
    let moneda: string | null = null;
    if (supuesto === 3) {
      monto = Number(b.monto_cobrar);
      if (!(monto > 0)) {
        return res.status(400).json({ error: 'El supuesto 3 (cobrar todo) necesita el monto total a cobrar.' });
      }
      moneda = ['USD', 'MXN'].includes(String(b.moneda || '').toUpperCase())
        ? String(b.moneda).toUpperCase() : 'USD';
    }
    const costoCaja = b.costo_por_caja != null && Number(b.costo_por_caja) > 0 ? Number(b.costo_por_caja) : null;
    const notas = String(b.notas || '').trim() || null;
    const quien = Number((req as any).user?.userId || (req as any).user?.id) || null;

    await pool.query(
      `INSERT INTO tdx_sankie_cobro
         (package_id, tracking_internal, supuesto, monto_cobrar, moneda, costo_por_caja, notas, set_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (package_id) DO UPDATE SET
         supuesto = EXCLUDED.supuesto,
         monto_cobrar = EXCLUDED.monto_cobrar,
         moneda = EXCLUDED.moneda,
         costo_por_caja = EXCLUDED.costo_por_caja,
         notas = EXCLUDED.notas,
         set_by = EXCLUDED.set_by,
         updated_at = NOW()`,
      [master.id, master.tracking_internal, supuesto, monto, moneda, costoCaja, notas, quien]
    );
    return res.json({
      success: true,
      guia: master.tracking_internal,
      supuesto,
      monto_cobrar: monto,
      moneda,
      mensaje: supuesto === 1
        ? 'Registrado: todo pagado en China. EntregaX no cobra.'
        : supuesto === 2
          ? 'Registrado: flete pagado en China. Se cobra solo la parte de México.'
          : `Registrado: cobrar todo, ${moneda} ${monto?.toFixed(2)} (monto cerrado).`,
    });
  } catch (e: any) {
    console.error('[sankie-tdx guardar]', e?.message);
    return res.status(500).json({ error: 'No pude guardar el supuesto.' });
  }
};

// ============================================================================
// GET /api/sankie/tdx-supuestos  — últimas guías capturadas con su supuesto
// ============================================================================
export const listarSupuestosTdx = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    if (!guard(req, res)) return;
    await ensureTabla();
    const r = await pool.query(
      `SELECT c.tracking_internal, c.supuesto, c.monto_cobrar, c.moneda, c.notas,
              TO_CHAR(c.updated_at AT TIME ZONE 'America/Monterrey', 'YYYY-MM-DD HH24:MI') AS actualizado,
              p.box_id, p.status::text AS status, u.full_name AS cliente
         FROM tdx_sankie_cobro c
         LEFT JOIN packages p ON p.id = c.package_id
         LEFT JOIN users u ON u.id = p.user_id
        ORDER BY c.updated_at DESC
        LIMIT 50`);
    return res.json({ success: true, capturas: r.rows });
  } catch (e: any) {
    console.error('[sankie-tdx listar]', e?.message);
    return res.status(500).json({ error: 'No pude listar las capturas.' });
  }
};
