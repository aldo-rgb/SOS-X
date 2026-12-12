// Vigilante de tareas urgentes e importantes de Juan Segura (admin).
//
// Qué hace: da el soporte de datos para que el agente recurrente (rutina en la
// nube) procese automáticamente las tareas urgentes+importantes (eisenhower
// 'fuego') que crea Juan Segura, le pregunte EN la tarea cuando tenga una duda,
// le avise por WhatsApp que hay algo pendiente de su respuesta, y retome la tarea
// en cuanto él conteste.
//
// Este módulo NO decide ni cambia nada del negocio: solo detecta qué tareas hay
// que procesar o retomar, registra las preguntas pendientes y manda el aviso.
// El procesamiento lo hace el agente (Claude), con las mismas reglas de siempre
// (arregla y sube; las dudas de dinero/proceso se preguntan).

import { pool } from './db';

// Juan Segura, admin que solicita las tareas (confirmado por Aldo, 11-dic-2026).
export const JUAN_SEGURA_ID = 62;
// El teléfono NO se hardcodea (es dato personal): se lee de users al momento de avisar.
// El autor con el que Claude/Cajito comenta en las tareas.
export const CLAUDE_AUTHOR_ID = 3;
// Tableros de desarrollo / error de sistema donde viven las tareas que se procesan.
export const BOARDS_VIGILADOS = [4, 30];

export async function ensureVigilanteTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vigilante_pendientes (
      id                   SERIAL PRIMARY KEY,
      task_id              INTEGER NOT NULL,
      pregunta_comment_id  INTEGER,
      pregunta_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      notified_at          TIMESTAMPTZ,
      answered_at          TIMESTAMPTZ,
      resumed_at           TIMESTAMPTZ,
      UNIQUE (task_id, pregunta_comment_id)
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_vigilante_task ON vigilante_pendientes (task_id)`);
}

export interface TareaVigilada {
  id: number;
  title: string;
  eisenhower: string | null;
  board_id: number | null;
  created_at: string;
}

/**
 * Tareas NUEVAS de Juan Segura por procesar: urgentes+importantes (fuego), de los
 * tableros vigilados, que siguen abiertas y que Claude (autor 3) aún no ha tocado
 * (sin ningún comentario suyo). Se acota a las creadas en los últimos `dias` para
 * no procesar historia vieja en el primer arranque.
 */
export async function tareasNuevasDeJS(dias = 7, limit = 20): Promise<TareaVigilada[]> {
  await ensureVigilanteTable();
  const r = await pool.query(
    `SELECT t.id, t.title, t.eisenhower, t.board_id, t.created_at
       FROM tasks t
      WHERE t.eisenhower = 'fuego'
        AND t.created_by = $1
        AND t.board_id = ANY($2::int[])
        AND t.status NOT IN ('completed','cancelled','awaiting_confirmation')
        AND t.created_at > NOW() - ($3 || ' days')::interval
        -- Excluir los reportes AUTOMÁTICOS de retraso de ticket: no son una
        -- solicitud de desarrollo de Juan Segura, los genera el sistema y los
        -- atiende Servicio a Cliente.
        AND t.title NOT ILIKE 'Retraso %'
        AND COALESCE(t.description,'') NOT ILIKE '%Reporte de retraso%'
        AND NOT EXISTS (
          SELECT 1 FROM task_comments c WHERE c.task_id = t.id AND c.author_id = $4
        )
      ORDER BY t.created_at ASC
      LIMIT $5`,
    [JUAN_SEGURA_ID, BOARDS_VIGILADOS, String(dias), CLAUDE_AUTHOR_ID, limit]);
  return r.rows;
}

/** Registra que Claude dejó una pregunta pendiente en una tarea. */
export async function registrarPregunta(taskId: number, preguntaCommentId: number | null): Promise<void> {
  await ensureVigilanteTable();
  await pool.query(
    `INSERT INTO vigilante_pendientes (task_id, pregunta_comment_id, pregunta_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (task_id, pregunta_comment_id) DO NOTHING`,
    [taskId, preguntaCommentId]);
}

/**
 * Tareas donde Claude dejó una pregunta y Juan Segura YA respondió (comentó
 * después de la pregunta) y aún no se han retomado. Marca answered_at y las
 * devuelve para que el agente las continúe.
 */
export async function tareasConRespuestaDeJS(): Promise<Array<{ task_id: number; pendiente_id: number; respuesta: string | null }>> {
  await ensureVigilanteTable();
  // Una tarea tiene respuesta pendiente de atender cuando Juan Segura comentó
  // DESPUÉS del último comentario de Claude (autor 3). Así se detecta cada vuelta
  // de la conversación: tras responderle, su siguiente comentario vuelve a ser más
  // nuevo que el mío y se detecta otra vez. NO se usa resumed_at para esto: antes,
  // al marcar "retomada" se dejaban de ver sus respuestas nuevas (bug 1244).
  const r = await pool.query(
    `SELECT DISTINCT ON (vp.task_id) vp.task_id, vp.id AS pendiente_id,
            js.body AS respuesta
       FROM vigilante_pendientes vp
       JOIN LATERAL (
         SELECT c.body, c.created_at
           FROM task_comments c
          WHERE c.task_id = vp.task_id AND c.author_id = $1
            AND c.created_at > COALESCE(
                  (SELECT MAX(cl.created_at) FROM task_comments cl
                    WHERE cl.task_id = vp.task_id AND cl.author_id = $2),
                  vp.pregunta_at)
          ORDER BY c.created_at DESC
          LIMIT 1
       ) js ON TRUE
      ORDER BY vp.task_id, vp.id DESC`,
    [JUAN_SEGURA_ID, CLAUDE_AUTHOR_ID]);
  // Marca answered_at para seguimiento (no afecta la detección).
  const ids = r.rows.map((x: any) => x.pendiente_id);
  if (ids.length) {
    await pool.query(`UPDATE vigilante_pendientes SET answered_at = NOW(), resumed_at = NULL WHERE id = ANY($1::int[])`, [ids]);
  }
  return r.rows;
}

/**
 * Tareas que Juan Segura REABRIÓ comentando: tareas de los tableros vigilados
 * donde Claude (autor 3) ya trabajó (dejó algún comentario) y Juan Segura comentó
 * DESPUÉS del último comentario de Claude. Cubre el hueco de
 * tareasConRespuestaDeJS, que solo ve tareas con una pregunta registrada: cuando
 * Claude cerró una tarea en awaiting_confirmation (sin pregunta) y Juan Segura
 * contesta "sigue mal", antes el vigilante no se enteraba (pasó en 1242/1243/1244).
 *
 * Excluye las que YA tienen un pendiente activo (esas las ve
 * tareasConRespuestaDeJS) para no duplicar. No filtra por status: una tarea en
 * awaiting_confirmation o reabierta igual se detecta. Devuelve su último
 * comentario de Juan Segura para que el agente decida si confirma o reabre.
 */
export async function tareasReabiertasPorJS(dias = 14, limit = 20): Promise<Array<{ task_id: number; title: string; respuesta: string | null; respuesta_at: string }>> {
  await ensureVigilanteTable();
  const r = await pool.query(
    `SELECT t.id AS task_id, t.title, js.body AS respuesta, js.created_at AS respuesta_at
       FROM tasks t
       JOIN LATERAL (
         SELECT c.body, c.created_at
           FROM task_comments c
          WHERE c.task_id = t.id AND c.author_id = $1
          ORDER BY c.created_at DESC
          LIMIT 1
       ) js ON TRUE
      WHERE t.board_id = ANY($2::int[])
        AND t.created_by = $1
        -- Solo urgentes+importantes: el mandato del vigilante es 'fuego'. Sin esto
        -- aparecían discusiones de negocio en tareas 'estrella' (p.ej. definir una
        -- promoción) que no son solicitudes de desarrollo para el agente.
        AND t.eisenhower = 'fuego'
        AND t.status NOT IN ('completed','cancelled')
        AND t.updated_at > NOW() - ($3 || ' days')::interval
        -- Claude ya trabajó la tarea (dejó al menos un comentario)...
        AND EXISTS (SELECT 1 FROM task_comments cc WHERE cc.task_id = t.id AND cc.author_id = $4)
        -- ...y Juan Segura comentó DESPUÉS del último comentario de Claude.
        AND js.created_at > (SELECT MAX(cl.created_at) FROM task_comments cl
                              WHERE cl.task_id = t.id AND cl.author_id = $4)
        -- No duplicar con las que ya tienen una pregunta registrada activa.
        AND NOT EXISTS (SELECT 1 FROM vigilante_pendientes vp
                         WHERE vp.task_id = t.id AND vp.resumed_at IS NULL AND vp.answered_at IS NULL)
      ORDER BY js.created_at ASC
      LIMIT $5`,
    [JUAN_SEGURA_ID, BOARDS_VIGILADOS, String(dias), CLAUDE_AUTHOR_ID, limit]);
  return r.rows;
}

/** Marca una pregunta pendiente como ya retomada por el agente. */
export async function marcarRetomada(taskId: number): Promise<void> {
  await ensureVigilanteTable();
  await pool.query(
    `UPDATE vigilante_pendientes SET resumed_at = NOW() WHERE task_id = $1 AND resumed_at IS NULL`, [taskId]);
}

/** Preguntas aún sin responder (para el reporte del vigilante). */
export async function preguntasEsperando(): Promise<Array<{ task_id: number; pregunta_at: string; notified_at: string | null }>> {
  await ensureVigilanteTable();
  const r = await pool.query(
    `SELECT vp.task_id, vp.pregunta_at, vp.notified_at
       FROM vigilante_pendientes vp
      WHERE vp.answered_at IS NULL AND vp.resumed_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM task_comments c
           WHERE c.task_id = vp.task_id AND c.author_id = $1 AND c.created_at > vp.pregunta_at)
      ORDER BY vp.pregunta_at ASC`,
    [JUAN_SEGURA_ID]);
  return r.rows;
}

/**
 * Avisa a Juan Segura, POR AHORA solo con notificación IN-APP (la campana), que
 * tiene algo pendiente de su respuesta en una tarea. La notificación lleva a la
 * tarea. Marca notified_at para no repetir el aviso de la misma pregunta.
 *
 * (El aviso por WhatsApp quedó para después, por decisión de Aldo: por ahora solo
 * notificaciones de la app.)
 */
export async function notificarJuanSegura(taskId: number, titulo: string, motivo = 'Tienes una pregunta por responder'): Promise<{ ok: boolean; error?: string }> {
  try {
    await ensureVigilanteTable();
    const tituloCorto = String(titulo || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const { createCustomNotification } = await import('./notificationController');
    await createCustomNotification(
      JUAN_SEGURA_ID,
      `❓ Tarea #${taskId} espera tu respuesta`,
      `${motivo}: ${tituloCorto}. El vigilante seguirá con la tarea en cuanto respondas aquí.`,
      'info',
      'help-circle',
      { screen: 'TaskDetail', task_id: taskId },
      `/tarea/${taskId}`,
    );
    await pool.query(
      `UPDATE vigilante_pendientes SET notified_at = NOW()
        WHERE task_id = $1 AND notified_at IS NULL`, [taskId]);
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Error al notificar in-app' };
  }
}

/**
 * Avisa a Juan Segura (in-app) que una tarea suya YA SE RESOLVIÓ y está lista
 * para su confirmación. Se llama cuando el vigilante termina de procesar una
 * tarea (nueva o retomada tras su respuesta).
 */
export async function notificarResueltaJuanSegura(taskId: number, titulo: string, resumen = 'Ya quedó resuelta, revísala y confírmala'): Promise<{ ok: boolean; error?: string }> {
  try {
    const tituloCorto = String(titulo || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const { createCustomNotification } = await import('./notificationController');
    await createCustomNotification(
      JUAN_SEGURA_ID,
      `✅ Tarea #${taskId} resuelta`,
      `${tituloCorto}. ${resumen}.`,
      'success',
      'check-circle',
      { screen: 'TaskDetail', task_id: taskId },
      `/tarea/${taskId}`,
    );
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Error al notificar in-app' };
  }
}
