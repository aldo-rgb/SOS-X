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

// Tipos de impacto válidos. 'sin_impacto' y 'por_determinar' permiten crear la
// tarea; 'por_determinar' NO permite cerrarla (decisión de Aldo 1248).
export const IMPACTO_TIPOS = ['no_cobrado', 'cobrado_de_mas', 'en_riesgo', 'sin_impacto', 'por_determinar'];

// Familias de error: lista fija + "otro" con texto libre (decisión de Aldo
// 1248). El valor 'otro' se guarda junto con el texto libre en familia_error.
export const FAMILIAS_ERROR = [
  'costo de envio no generado',
  'total que no cuadra entre vistas',
  'recepcion sin registro',
  'comision mal calculada',
  'facturacion',
  'otro',
];

// Decisiones de recuperación.
export const RECUPERACION_DECISIONES = ['recuperar', 'condonar', 'pendiente'];

export async function ensureErrorColumns(): Promise<void> {
  // ADD COLUMN IF NOT EXISTS: aditivo y nullable.
  const cols = [
    `impacto_mxn NUMERIC(14,2)`,
    `impacto_tipo TEXT`,          // ver IMPACTO_TIPOS
    `impacto_guias INTEGER`,
    `familia_error TEXT`,
    `verificacion TEXT`,
    `verificacion_ref TEXT`,
    `verificado_por INTEGER`,     // quién confirmó la verificación (≠ quien resolvió)
    `verificado_at TIMESTAMPTZ`,
    // Recuperación (1248 punto 2): cuánto se recuperó / condonó y la decisión
    // registrada (quién y cuándo). Lo pendiente de decisión no desaparece del
    // resumen hasta que se registra la decisión.
    `recuperado_mxn NUMERIC(14,2)`,
    `condonado_mxn NUMERIC(14,2)`,
    `recuperacion_decision TEXT`, // ver RECUPERACION_DECISIONES
    `recuperacion_nota TEXT`,
    `recuperacion_por INTEGER`,
    `recuperacion_at TIMESTAMPTZ`,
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

// GET /api/tasks/error-sistema/catalogo  (1248)
// Catálogo para la UI: familias fijas + tipos de impacto + decisiones.
export async function catalogoErrores(_req: any, res: any): Promise<void> {
  res.json({
    success: true,
    familias: FAMILIAS_ERROR,
    impacto_tipos: IMPACTO_TIPOS,
    recuperacion_decisiones: RECUPERACION_DECISIONES,
  });
}

// GET /api/tasks/error-sistema/resumen?month=YYYY-MM  (1248)
//   o  ?quarter=YYYY-Q  (acumulado trimestral, p.ej. 2026-4)
// Resumen por familia de error con impacto y recuperación. Incluye reaperturas.
export async function resumenImpactoErrores(req: any, res: any): Promise<void> {
  try {
    await ensureErrorColumns();
    // Rango: trimestre tiene prioridad sobre mes.
    let desde: string; let intervalo: string; let periodo: string; let modo: string;
    const qm = String(req.query.quarter || '').match(/^(\d{4})-([1-4])$/);
    if (qm) {
      const y = Number(qm[1]); const q = Number(qm[2]);
      const mes = (q - 1) * 3 + 1;
      desde = `${y}-${String(mes).padStart(2, '0')}-01`;
      intervalo = '3 months'; periodo = `${y}-Q${q}`; modo = 'trimestre';
    } else {
      const month = String(req.query.month || '').match(/^\d{4}-\d{2}$/)
        ? String(req.query.month)
        : new Date().toISOString().slice(0, 7);
      desde = `${month}-01`; intervalo = '1 month'; periodo = month; modo = 'mes';
    }
    const r = await pool.query(
      `WITH t AS (
         SELECT * FROM tasks
          WHERE board_id = $1
            AND created_at >= $2::date
            AND created_at < ($2::date + $3::interval)
       ),
       reab AS (
         SELECT TRIM(LOWER(COALESCE(NULLIF(TRIM(t.familia_error),''),'(sin familia)'))) AS fam,
                COUNT(*)::int AS reaperturas
           FROM task_activity a JOIN t ON t.id = a.task_id
          WHERE a.action = 'reopened'
          GROUP BY 1
       )
       SELECT COALESCE(NULLIF(TRIM(t.familia_error), ''), '(sin familia)') AS familia,
              COUNT(*)::int AS tareas,
              COALESCE(SUM(t.impacto_mxn), 0)::numeric(14,2) AS monto_total,
              COALESCE(SUM(t.impacto_guias), 0)::int AS guias,
              COALESCE(SUM(t.impacto_mxn) FILTER (WHERE t.impacto_tipo = 'no_cobrado'), 0)::numeric(14,2) AS no_cobrado,
              COALESCE(SUM(t.impacto_mxn) FILTER (WHERE t.impacto_tipo = 'cobrado_de_mas'), 0)::numeric(14,2) AS cobrado_de_mas,
              COALESCE(SUM(t.impacto_mxn) FILTER (WHERE t.impacto_tipo = 'en_riesgo'), 0)::numeric(14,2) AS en_riesgo,
              COALESCE(SUM(t.recuperado_mxn), 0)::numeric(14,2) AS recuperado,
              COALESCE(SUM(t.condonado_mxn), 0)::numeric(14,2) AS condonado,
              COALESCE(SUM(t.impacto_mxn) FILTER (
                 WHERE t.impacto_tipo IN ('no_cobrado','cobrado_de_mas','en_riesgo')
                   AND COALESCE(t.recuperacion_decision,'pendiente') = 'pendiente'
              ), 0)::numeric(14,2) AS pendiente_decision,
              COALESCE(MAX(reab.reaperturas), 0)::int AS reaperturas
         FROM t
         LEFT JOIN reab ON reab.fam = TRIM(LOWER(COALESCE(NULLIF(TRIM(t.familia_error),''),'(sin familia)')))
        GROUP BY 1
        ORDER BY monto_total DESC`,
      [BOARD_ERROR_SISTEMA, desde, intervalo]);
    const num = (k: string) => r.rows.reduce((s: number, x: any) => s + Number(x[k] || 0), 0);
    const totales = {
      monto_total: Math.round(num('monto_total') * 100) / 100,
      no_cobrado: Math.round(num('no_cobrado') * 100) / 100,
      cobrado_de_mas: Math.round(num('cobrado_de_mas') * 100) / 100,
      en_riesgo: Math.round(num('en_riesgo') * 100) / 100,
      recuperado: Math.round(num('recuperado') * 100) / 100,
      condonado: Math.round(num('condonado') * 100) / 100,
      pendiente_decision: Math.round(num('pendiente_decision') * 100) / 100,
    };
    res.json({ success: true, modo, periodo, month: periodo, total: totales.monto_total, totales, familias: r.rows });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Error al generar el resumen de impacto' });
  }
}

// POST /api/tasks/:id/recuperacion  (1248 punto 2) — solo Gerencia/Dirección.
// Registra cuánto se recuperó / condonó y la decisión (quién y cuándo). Lo
// pendiente de decisión no sale del resumen hasta que se registra la decisión.
export async function registrarRecuperacion(req: any, res: any): Promise<void> {
  try {
    await ensureErrorColumns();
    const role = req?.user?.role;
    if (!esGerenciaODireccion(role)) {
      return res.status(403).json({ error: 'Solo Gerencia/Dirección registra la decisión de recuperación.' });
    }
    const uid = Number(req?.user?.id || req?.user?.userId || 0);
    const taskId = parseInt(String(req.params.id), 10);
    const t = await pool.query(`SELECT board_id FROM tasks WHERE id=$1`, [taskId]);
    if (t.rows.length === 0) return res.status(404).json({ error: 'Tarea no encontrada' });
    if (Number(t.rows[0].board_id) !== BOARD_ERROR_SISTEMA) {
      return res.status(400).json({ error: 'La recuperación solo aplica a tareas de Error de Sistema.' });
    }
    const b = req.body || {};
    const decision = String(b.recuperacion_decision || '').trim();
    if (!RECUPERACION_DECISIONES.includes(decision)) {
      return res.status(400).json({ error: 'Decisión inválida: recuperar, condonar o pendiente.' });
    }
    const recuperado = (b.recuperado_mxn === null || b.recuperado_mxn === '' || b.recuperado_mxn === undefined) ? null : Number(b.recuperado_mxn);
    const condonado = (b.condonado_mxn === null || b.condonado_mxn === '' || b.condonado_mxn === undefined) ? null : Number(b.condonado_mxn);
    const nota = b.recuperacion_nota ? String(b.recuperacion_nota).trim() : null;
    await pool.query(
      `UPDATE tasks SET recuperacion_decision=$2, recuperado_mxn=$3, condonado_mxn=$4,
              recuperacion_nota=$5, recuperacion_por=$6, recuperacion_at=NOW(), updated_at=NOW()
         WHERE id=$1`,
      [taskId, decision, recuperado, condonado, nota, uid || null]);
    try {
      await pool.query(
        `INSERT INTO task_activity (task_id, actor_id, action, meta) VALUES ($1,$2,'recuperacion',$3::jsonb)`,
        [taskId, uid || null, JSON.stringify({ decision, recuperado, condonado })]);
    } catch { /* task_activity opcional */ }
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Error al registrar la recuperación' });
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
}): Promise<{ error?: string; httpStatus?: number; forced?: boolean; needsImpact?: boolean }> {
  const { taskId, assigneeId, uid, role, body } = opts;

  // ── Exención: tareas creadas por Cajito ──
  // Las abre Cajito solo, al llegar el ticket; nadie "apretó el botón" para
  // asignarlas. Pedirles la ceremonia completa (impacto + folio de verificación)
  // es fricción sobre algo que no nació de una acción humana. Por decisión de
  // Dirección, estas se cierran sin verificación ni captura de impacto.
  const cajRow = await pool.query(
    `SELECT COALESCE(creada_por_cajito, FALSE) AS cajito FROM tasks WHERE id = $1`, [taskId]);
  if (cajRow.rows[0]?.cajito === true) return {};

  const forced = body?.force_close_sin_verificacion === true || String(body?.force_close_sin_verificacion) === 'true';

  // ── Impacto obligatorio para cerrar (1248, decisión de Aldo) ──
  // Aplica SIEMPRE, también al cierre forzado: el impacto nunca se pierde. Se
  // acepta del body o de lo ya guardado. 'por_determinar' deja crear pero NO
  // cerrar. 'sin_impacto' es una respuesta válida (no exige monto ni guías).
  const impRow = await pool.query(
    `SELECT impacto_tipo, impacto_mxn, impacto_guias FROM tasks WHERE id = $1`, [taskId]);
  const tipo = String(body?.impacto_tipo ?? impRow.rows[0]?.impacto_tipo ?? '').trim();
  const montoRaw = body?.impacto_mxn ?? impRow.rows[0]?.impacto_mxn;
  const guiasRaw = body?.impacto_guias ?? impRow.rows[0]?.impacto_guias;
  if (!tipo || tipo === 'por_determinar') {
    return {
      httpStatus: 400,
      needsImpact: true,
      error: 'Para cerrar una tarea de Error de Sistema primero captura el impacto en pesos: tipo (no cobrado, cobrado de más, en riesgo o sin impacto económico), monto y número de guías. Si aún no lo conoces, la tarea queda en "por determinar" y no se puede cerrar hasta validarlo.',
    };
  }
  if (tipo !== 'sin_impacto') {
    const monto = Number(montoRaw);
    const guias = parseInt(String(guiasRaw ?? ''), 10);
    if (!(monto > 0) || !(guias > 0)) {
      return {
        httpStatus: 400,
        needsImpact: true,
        error: 'El impacto necesita monto en pesos y número de guías/órdenes afectadas (o marca "sin impacto económico").',
      };
    }
  }
  // Persistir el impacto que venga en el body (si la UI lo manda en el cierre).
  if (body?.impacto_tipo !== undefined) {
    const t = IMPACTO_TIPOS.includes(tipo) ? tipo : null;
    const m = (tipo === 'sin_impacto' || montoRaw === null || montoRaw === '' || montoRaw === undefined) ? null : Number(montoRaw);
    const g = (tipo === 'sin_impacto' || guiasRaw === null || guiasRaw === '' || guiasRaw === undefined) ? null : (parseInt(String(guiasRaw), 10) || null);
    await pool.query(
      `UPDATE tasks SET impacto_tipo=$2, impacto_mxn=$3, impacto_guias=$4, updated_at=NOW() WHERE id=$1`,
      [taskId, t, m, g]);
  }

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
