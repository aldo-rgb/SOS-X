// Tareas de Error de Sistema: impacto en pesos, familia de error y verificación
// (tareas 1248 y 1246).
//
// Esta primera entrega es la BASE segura y aditiva:
//   • Columnas nuevas en `tasks` (nullable, no rompen nada).
//   • Resumen mensual por familia de error con el monto de impacto (1248).
//   • Conteo de reaperturas por familia, leído de task_activity (1246).
//
// El bloqueo de cierre sin verificación/impacto y los campos en la UI quedan
// pendientes de la decisión de proceso de Aldo (preguntas dejadas en las tareas
// 1246 y 1248): dureza del bloqueo, taxonomía de familias y dónde viven los
// campos. Un bloqueo sin formulario donde capturarlos rompería el cierre.

import { pool } from './db';

// Tablero "Error de Sistema".
export const BOARD_ERROR_SISTEMA = 30;

export async function ensureErrorColumns(): Promise<void> {
  // ADD COLUMN IF NOT EXISTS: aditivo y nullable.
  const cols = [
    `impacto_mxn NUMERIC(14,2)`,
    `impacto_tipo TEXT`,          // 'no_cobrado' | 'cobrado_de_mas' | 'en_riesgo'
    `impacto_guias INTEGER`,
    `familia_error TEXT`,
    `verificacion TEXT`,
    `verificacion_ref TEXT`,
    `verificado_por INTEGER`,     // quién confirmó la verificación (≠ quien resolvió)
    `verificado_at TIMESTAMPTZ`,
  ];
  for (const c of cols) {
    const nombre = c.split(' ')[0];
    try {
      await pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS ${c}`);
    } catch (e: any) {
      console.warn(`[errores-sistema] no pude agregar columna ${nombre}:`, e?.message);
    }
  }
}

// GET /api/tasks/error-sistema/resumen?month=YYYY-MM  (1248)
// Resumen mensual por familia de error con el monto de impacto.
export async function resumenImpactoErrores(req: any, res: any): Promise<void> {
  try {
    await ensureErrorColumns();
    const month = String(req.query.month || '').match(/^\d{4}-\d{2}$/)
      ? String(req.query.month)
      : new Date().toISOString().slice(0, 7);
    const desde = `${month}-01`;
    const r = await pool.query(
      `SELECT COALESCE(NULLIF(TRIM(familia_error), ''), '(sin familia)') AS familia,
              COUNT(*)::int AS tareas,
              COALESCE(SUM(impacto_mxn), 0)::numeric(14,2) AS monto_total,
              COALESCE(SUM(impacto_guias), 0)::int AS guias,
              COALESCE(SUM(impacto_mxn) FILTER (WHERE impacto_tipo = 'no_cobrado'), 0)::numeric(14,2) AS no_cobrado,
              COALESCE(SUM(impacto_mxn) FILTER (WHERE impacto_tipo = 'cobrado_de_mas'), 0)::numeric(14,2) AS cobrado_de_mas,
              COALESCE(SUM(impacto_mxn) FILTER (WHERE impacto_tipo = 'en_riesgo'), 0)::numeric(14,2) AS en_riesgo
         FROM tasks
        WHERE board_id = $1
          AND created_at >= $2::date
          AND created_at < ($2::date + INTERVAL '1 month')
        GROUP BY 1
        ORDER BY monto_total DESC`,
      [BOARD_ERROR_SISTEMA, desde]);
    const total = r.rows.reduce((s: number, x: any) => s + Number(x.monto_total || 0), 0);
    res.json({ success: true, month, total: Math.round(total * 100) / 100, familias: r.rows });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Error al generar el resumen de impacto' });
  }
}

// Cuántas veces se ha reabierto UNA tarea (desde task_activity).
export async function contarReaperturas(taskId: number): Promise<number> {
  try {
    const r = await pool.query(
      `SELECT COUNT(*)::int AS n FROM task_activity WHERE task_id = $1 AND action = 'reopened'`, [taskId]);
    return r.rows[0]?.n || 0;
  } catch { return 0; }
}

// Roles que son Gerencia/Dirección (únicos que pueden forzar el cierre sin
// verificación, decisión de JS en 1246 c2540).
export function esGerenciaODireccion(role: any): boolean {
  return ['super_admin', 'admin', 'director'].includes(String(role || '').toLowerCase());
}

// Validación de cierre de una tarea de Error de Sistema (1246). Se llama SOLO
// cuando la llamada va a dejar la tarea en 'completed' (no en espera) y el
// tablero es Error de Sistema. Dos caminos:
//   • Con verificación: exige texto (qué se verificó) + referencia (folio de
//     orden/guía nueva posterior a la corrección) —opción b de JS— y que quien
//     confirma NO sea quien resolvió (el responsable/asignado). Persiste la
//     verificación y deja registrado verificado_por/at.
//   • Cierre forzado: única salida sin verificación; solo Gerencia/Dirección y
//     con motivo. Registra forced_close_by/forced_reason.
// Devuelve { error } con status HTTP si está bloqueado; si pasa, ya persistió lo
// que corresponde y el caller solo cambia el status a 'completed'.
export async function validarCierreErrorSistema(opts: {
  taskId: number; assigneeId: number; uid: number; role: any; body: any;
}): Promise<{ error?: string; httpStatus?: number; forced?: boolean }> {
  const { taskId, assigneeId, uid, role, body } = opts;
  const forced = body?.force_close_sin_verificacion === true || String(body?.force_close_sin_verificacion) === 'true';

  if (forced) {
    if (!esGerenciaODireccion(role)) {
      return { httpStatus: 403, error: 'El cierre forzado sin verificación solo lo puede hacer Gerencia/Dirección.' };
    }
    const motivo = String(body?.forced_reason || '').trim();
    if (!motivo) return { httpStatus: 400, error: 'Para el cierre forzado sin verificación, indica el motivo.' };
    await pool.query(
      `UPDATE tasks SET forced_close_by = $2, forced_reason = $3, updated_at = NOW() WHERE id = $1`,
      [taskId, uid, motivo]);
    return { forced: true };
  }

  // Con verificación: texto + referencia. Se aceptan del body (y si no, de lo ya
  // guardado en la tarea por la UI de edición).
  const cur = await pool.query(`SELECT verificacion, verificacion_ref FROM tasks WHERE id = $1`, [taskId]);
  const texto = String(body?.verificacion ?? cur.rows[0]?.verificacion ?? '').trim();
  const ref = String(body?.verificacion_ref ?? cur.rows[0]?.verificacion_ref ?? '').trim();
  if (!texto || !ref) {
    return {
      httpStatus: 400,
      error: 'Para cerrar una tarea de Error de Sistema necesitas la verificación: el folio de una orden o guía NUEVA posterior a la corrección y una línea de qué se verificó. Si no la tienes, Gerencia/Dirección puede hacer un cierre forzado con motivo.',
    };
  }
  // Quien resolvió (el responsable/asignado) no se verifica a sí mismo.
  if (assigneeId && Number(uid) === Number(assigneeId)) {
    return {
      httpStatus: 400,
      error: 'Quien resolvió la tarea no puede verificarla: la confirma el reportante u otro verificador de Gerencia/Dirección.',
    };
  }
  await pool.query(
    `UPDATE tasks SET verificacion = $2, verificacion_ref = $3, verificado_por = $4, verificado_at = NOW(), updated_at = NOW() WHERE id = $1`,
    [taskId, texto, ref, uid]);
  return {};
}

// GET /api/tasks/error-sistema/reaperturas  (1246)
// Conteo de reaperturas por familia de error (desde task_activity).
export async function reaperturasPorFamilia(req: any, res: any): Promise<void> {
  try {
    await ensureErrorColumns();
    const r = await pool.query(
      `SELECT COALESCE(NULLIF(TRIM(t.familia_error), ''), '(sin familia)') AS familia,
              COUNT(*)::int AS reaperturas,
              COUNT(DISTINCT t.id)::int AS tareas_reabiertas
         FROM task_activity a
         JOIN tasks t ON t.id = a.task_id
        WHERE t.board_id = $1
          AND a.action = 'reopened'
        GROUP BY 1
        ORDER BY reaperturas DESC`,
      [BOARD_ERROR_SISTEMA]);
    res.json({ success: true, familias: r.rows });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Error al contar reaperturas' });
  }
}
