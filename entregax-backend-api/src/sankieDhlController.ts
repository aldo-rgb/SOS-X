// ============================================================================
// GUÍAS EXTRA DHL DE SANKIE — REGISTRO DE LO QUE LE DEBEMOS (tarea 974)
// ============================================================================
// Sankie (China) manda guías EXTRA por DHL. Hoy eso se lleva por correo. Esta
// captura mueve ese paso al sistema con UN SOLO propósito: saber cuánto dinero
// le debemos a Sankie. Son guías de captura LIBRE —se teclea el número de guía
// DHL, no se busca en el sistema y NO tienen relación con las guías TDX—.
//
// Por cada guía se registra, como dice el borrador validado con Leidy:
//   - Número de guía DHL, número de cajas y costo por caja (lo que Sankie
//     cobra en origen → lo que le debemos).
//   - El SUPUESTO de cobro con que llega:
//       1  Todo pagado en China (EntregaX no cobra; sale libre).
//       2  Flete pagado en China (se cobra solo liberación/impuestos/envío nal).
//       3  Cobrar todo: China indica un monto CERRADO a cobrar al cliente.
//
// Lo que le debemos a Sankie = costo por caja × número de cajas. El panel suma
// el total por moneda. Esto NO genera cobros al cliente ni mueve crédito: es
// solo el registro de la deuda con Sankie. Exclusivo del mostrador de Sankie
// (china@entregax.com).
// ============================================================================
import { Response } from 'express';
import { pool } from './db';
import { AuthRequest } from './authController';

const EMAIL_SANKIE = 'china@entregax.com';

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
    CREATE TABLE IF NOT EXISTS sankie_dhl_deuda (
      id                    SERIAL PRIMARY KEY,
      guia_dhl              TEXT NOT NULL,
      num_cajas             INTEGER,
      costo_por_caja        NUMERIC(12,2),
      moneda_costo          TEXT DEFAULT 'USD',
      debemos_sankie        NUMERIC(12,2),
      supuesto              SMALLINT NOT NULL CHECK (supuesto IN (1, 2, 3)),
      monto_cobrar_cliente  NUMERIC(12,2),
      moneda_cobro          TEXT DEFAULT 'USD',
      cliente               TEXT,
      nota                  TEXT,
      saldada               BOOLEAN NOT NULL DEFAULT FALSE,
      set_by                INTEGER,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`).catch(() => {});
  tablaLista = true;
};

const money = (v: any): number | null => (v != null && Number(v) > 0 ? Math.round(Number(v) * 100) / 100 : null);
const moneda = (v: any): string => (['USD', 'MXN'].includes(String(v || '').toUpperCase()) ? String(v).toUpperCase() : 'USD');

// ============================================================================
// POST /api/sankie/dhl-deuda  — registrar una guía extra DHL
// Body: { guia_dhl, num_cajas?, costo_por_caja?, moneda_costo?, supuesto (1|2|3),
//         monto_cobrar_cliente?, moneda_cobro?, cliente?, nota? }
// ============================================================================
export const crearGuiaDhlSankie = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    if (!guard(req, res)) return;
    await ensureTabla();
    const b = req.body || {};
    const guia = String(b.guia_dhl || '').trim();
    if (!guia) return res.status(400).json({ error: 'Escribe el número de guía DHL.' });
    const supuesto = Number(b.supuesto);
    if (![1, 2, 3].includes(supuesto)) {
      return res.status(400).json({ error: 'Elige un supuesto válido: 1, 2 o 3.' });
    }
    const numCajas = b.num_cajas != null && Number(b.num_cajas) > 0 ? Math.floor(Number(b.num_cajas)) : null;
    const costoCaja = money(b.costo_por_caja);
    const monedaCosto = moneda(b.moneda_costo);
    // Lo que le debemos a Sankie: costo por caja × cajas (si vienen ambos).
    const debemos = costoCaja != null && numCajas != null ? Math.round(costoCaja * numCajas * 100) / 100 : costoCaja;

    // El supuesto 3 es un monto cerrado a cobrar al cliente.
    let montoCobrar: number | null = null;
    let monedaCobro: string | null = null;
    if (supuesto === 3) {
      montoCobrar = money(b.monto_cobrar_cliente);
      if (montoCobrar == null) {
        return res.status(400).json({ error: 'El supuesto 3 (cobrar todo) necesita el monto total a cobrar al cliente.' });
      }
      monedaCobro = moneda(b.moneda_cobro);
    }
    const quien = Number((req as any).user?.userId || (req as any).user?.id) || null;

    const r = await pool.query(
      `INSERT INTO sankie_dhl_deuda
         (guia_dhl, num_cajas, costo_por_caja, moneda_costo, debemos_sankie, supuesto,
          monto_cobrar_cliente, moneda_cobro, cliente, nota, set_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING id`,
      [guia, numCajas, costoCaja, monedaCosto, debemos, supuesto,
       montoCobrar, monedaCobro, String(b.cliente || '').trim() || null, String(b.nota || '').trim() || null, quien]
    );
    return res.json({
      success: true,
      id: r.rows[0].id,
      guia_dhl: guia,
      supuesto,
      debemos_sankie: debemos,
      moneda_costo: monedaCosto,
      mensaje: debemos != null
        ? `Guía registrada. Le debemos a Sankie ${monedaCosto} ${debemos.toFixed(2)} por esta guía.`
        : 'Guía registrada.',
    });
  } catch (e: any) {
    console.error('[sankie-dhl crear]', e?.message);
    return res.status(500).json({ error: 'No pude registrar la guía.' });
  }
};

// ============================================================================
// GET /api/sankie/dhl-deuda  — listado + total de lo que le debemos a Sankie
// ============================================================================
export const listarGuiasDhlSankie = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    if (!guard(req, res)) return;
    await ensureTabla();
    const r = await pool.query(
      `SELECT id, guia_dhl, num_cajas, costo_por_caja, moneda_costo, debemos_sankie,
              supuesto, monto_cobrar_cliente, moneda_cobro, cliente, nota, saldada,
              TO_CHAR(created_at AT TIME ZONE 'America/Monterrey', 'YYYY-MM-DD HH24:MI') AS registrado
         FROM sankie_dhl_deuda
        ORDER BY created_at DESC
        LIMIT 200`);
    // Total de lo que le debemos a Sankie, por moneda, sin contar las saldadas.
    const tot = await pool.query(
      `SELECT moneda_costo AS moneda, COALESCE(SUM(debemos_sankie), 0)::numeric AS total, COUNT(*)::int AS guias
         FROM sankie_dhl_deuda
        WHERE saldada = FALSE AND debemos_sankie IS NOT NULL
        GROUP BY moneda_costo
        ORDER BY moneda_costo`);
    return res.json({ success: true, guias: r.rows, totales: tot.rows });
  } catch (e: any) {
    console.error('[sankie-dhl listar]', e?.message);
    return res.status(500).json({ error: 'No pude listar las guías.' });
  }
};

// ============================================================================
// PATCH /api/sankie/dhl-deuda/:id/saldada  — marcar/desmarcar como saldada
// Body: { saldada: boolean }
// ============================================================================
export const marcarSaldadaDhlSankie = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    if (!guard(req, res)) return;
    await ensureTabla();
    const id = Number(req.params.id);
    if (!id) return res.status(400).json({ error: 'id inválido' });
    const saldada = req.body?.saldada === true;
    await pool.query(`UPDATE sankie_dhl_deuda SET saldada = $2, updated_at = NOW() WHERE id = $1`, [id, saldada]);
    return res.json({ success: true, id, saldada });
  } catch (e: any) {
    console.error('[sankie-dhl saldada]', e?.message);
    return res.status(500).json({ error: 'No pude actualizar.' });
  }
};
