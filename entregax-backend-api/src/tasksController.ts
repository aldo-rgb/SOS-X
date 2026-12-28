// ============================================================
// MÓDULO TAREAS (EntregaX) — Fase 1 · controlador
// Capa de responsabilidad estilo Asana conectada a la operación.
// Gestión: super_admin / admin / director (+ líder dentro de su tablero).
// Asignado: ve y cierra lo suyo, palomea checklist, comenta.
// Ver propuestas/tareas-diseno.html.
// ============================================================
import { Request, Response } from 'express';
import { pool, asegurarColumna } from './db';
import { uploadToS3WithSignedUrl, getSignedUrlForKey, signS3UrlIfNeeded } from './s3Service';
import { emitTaskEventIfExternal, emitTaskDeleted, ingestExternalAttachment } from './syncService';
import { normalizarImagen } from './imagenNormalizar';
import { BOARD_ERROR_SISTEMA, validarCierreErrorSistema, esGerenciaODireccion } from './erroresSistema';

const authUserId = (req: Request): number | null => {
  const u = (req as any).user;
  return Number(u?.userId ?? u?.id) || null;
};
const authRole = (req: Request): string =>
  String((req as any).user?.role || '').toLowerCase();

// Marca de "última lectura" por usuario/tarea, para contar comentarios sin leer.
let taskReadsReady = false;
async function ensureTaskReadsTable() {
  if (taskReadsReady) return;
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS task_reads (
      task_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
      last_read_at TIMESTAMPTZ DEFAULT NOW(), PRIMARY KEY (task_id, user_id))`);
    taskReadsReady = true;
  } catch (e) { console.error('ensureTaskReadsTable:', e); }
}

const MANAGER_ROLES = ['super_admin', 'admin', 'director'];
const isManager = (req: Request): boolean => MANAGER_ROLES.includes(authRole(req));

const EISENHOWER = ['fuego', 'estrella', 'delegar', 'eliminar'];
const XPAY_SEGURO = ['verde', 'amarillo', 'rojo'];

// Checklist estándar del "Filtro de Cierre" (Flujo de Ventas). Se agrega
// automáticamente a las tareas del funnel para que el gate bloquee el cierre.
const FILTRO_CIERRE_CHECKLIST = [
  'Contacté al prospecto (llamada / WhatsApp)',
  'Ofrecí X-Pay (pago seguro a proveedor)',
  'Ofrecí el Seguro GEX (Garantía Extendida)',
  'Envié la cotización formal (PDF)',
  'Confirmé datos fiscales / dirección de entrega',
  'Cliente confirmó y realizó pago o anticipo',
];
async function seedChecklist(taskId: number, items: string[]): Promise<void> {
  for (let k = 0; k < items.length; k++) {
    try { await pool.query(`INSERT INTO task_subtasks (task_id, body, sort_order) VALUES ($1,$2,$3)`, [taskId, items[k], k]); }
    catch (e: any) { console.warn('[tasks] seedChecklist:', e?.message); }
  }
}

// Bitácora inmutable (no crítica: si falla, no rompe la acción).
async function logActivity(taskId: number, actorId: number | null, action: string, meta: any = {}): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO task_activity (task_id, actor_id, action, meta) VALUES ($1,$2,$3,$4::jsonb)`,
      [taskId, actorId, action, JSON.stringify(meta || {})]
    );
  } catch (e: any) { console.warn('[tasks] logActivity:', e?.message); }
  // Aviso a ZAIA si la tarea es para Aldo y no puede esperar (zaiaAvisos.ts).
  // Con unos segundos de gracia: quien crea la tarea todavía le liga el folio
  // CJD o los adjuntos justo después de este registro.
  if (action === 'created' || action === 'assigned') {
    setTimeout(() => {
      import('./zaiaAvisos')
        .then(m => m.avisarZaiaTarea(taskId, action === 'created' ? 'creada' : 'asignada'))
        .catch(() => {});
    }, 3000);
  }
}

// notificationType: 'task_new' (default) | 'task_comment' | 'task_completed'.
// Cada uno es configurable en el panel "Sonidos de Notificaciones".
async function notify(userId: number | null, title: string, message: string, data: any = {}, notificationType: string = 'task_new'): Promise<void> {
  if (!userId) return;

  // El NÚMERO de tarea va en el texto, no solo en el dato de navegación.
  // Todas estas notificaciones ya llevaban task_id por dentro para poder abrir
  // la tarea al tocarlas, pero en pantalla solo se leía el título: quien recibía
  // "Te asignaron una tarea · Revisar guías" tenía que entrar a buscarla para
  // saber cuál era, y en una lista de avisos dos tareas parecidas no se
  // distinguen. Se antepone una sola vez y en un solo lugar, para que ninguna
  // notificación de tarea se quede sin él.
  const idTarea = Number(data?.task_id) || 0;
  if (idTarea > 0 && !String(message).includes(`#${idTarea}`)) {
    message = `#${idTarea} · ${message}`;
  }

  // Completadas que no encargó él: van al resumen de las 6 pm (resumenCompletadas.ts).
  if (notificationType === 'task_completed' && data?.task_id) {
    const { guardarCompletadaEnResumen } = await import('./resumenCompletadas');
    if (await guardarCompletadaEnResumen(Number(userId), Number(data.task_id), title)) return;
  }
  try {
    const { createCustomNotification } = require('./notificationController');
    await createCustomNotification(userId, title, message, 'info', 'checkbox', data, '/tareas');
  } catch { /* opcional */ }
  try {
    const { sendPushToUsers, filterRecipientsForPush } = await import('./pushService');
    // El push de tarea asignada / respuesta a comentarios solo se envía en horario
    // laboral (10:10am–6pm) — salvo admins/super_admins, que reciben siempre (24/7,
    // incluidos fines de semana). El in-app ya quedó creado arriba.
    const workHoursGated = notificationType === 'task_new' || notificationType === 'task_comment';
    const recipients = await filterRecipientsForPush([userId], workHoursGated);
    if (recipients.length) {
      await sendPushToUsers(recipients, { title, body: message, data: { screen: 'MyTasks', ...data }, notificationType });
    }
  } catch { /* opcional */ }
}

// 🔗 Activa/asigna la tarjeta de un LEAD en "Flujo de Ventas" → Nuevos
//    Prospectos, para el asesor asignado. Idempotente por lead (linked_id).
//    Si ya existe tarjeta del lead → la reasigna y reabre. No lanza.
export async function upsertSalesLeadTask(opts: {
  leadKey: string; advisorId: number; leadName?: string; leadPhone?: string | null; actorId?: number | null;
}): Promise<void> {
  try {
    const { leadKey, advisorId } = opts;
    const leadPhone = (opts.leadPhone || '').trim() || null;
    if (!leadKey || !advisorId) return;
    const board = await pool.query(`SELECT id FROM task_boards WHERE board_key='flujo_operativo' AND is_active=TRUE LIMIT 1`);
    const boardId = board.rows[0]?.id;
    if (!boardId) return;
    const col = await pool.query(
      `SELECT id FROM task_columns WHERE board_id=$1 AND col_key='nuevos_prospectos' ORDER BY sort_order LIMIT 1`, [boardId]);
    const columnId = col.rows[0]?.id || null;
    const name = String(opts.leadName || '').trim() || 'prospecto';
    const title = `Atender prospecto — ${name}`;
    const actor = opts.actorId || advisorId;
    // ¿Ya hay tarjeta para este lead? (idempotente por linked_id)
    const existing = await pool.query(
      `SELECT id, assignee_id FROM tasks
        WHERE board_id=$1 AND linked_type='lead' AND linked_id=$2 AND status<>'cancelled'
        ORDER BY id DESC LIMIT 1`, [boardId, leadKey]);
    if (existing.rows[0]) {
      const tid = existing.rows[0].id;
      await pool.query(
        `UPDATE tasks SET assignee_id=$2, status='open', completed_at=NULL,
                contact_phone=COALESCE(NULLIF($3,''), contact_phone), updated_at=NOW() WHERE id=$1`,
        [tid, advisorId, leadPhone]);
      await logActivity(tid, actor, 'assigned', { via: 'lead_assign', leadKey, assignee_id: advisorId });
      await notify(advisorId, '📥 Prospecto reasignado', title, { task_id: tid });
      return;
    }
    const ins = await pool.query(
      // requiere_confirmacion=FALSE: la tarjeta del prospecto es la propia
      // chamba del asesor, no un encargo. Cuando la cierra, se cierra — sin
      // dejarla esperando el visto bueno de quien asigno el lead, que no tiene
      // nada que revisar.
      `INSERT INTO tasks (board_id, column_id, title, assignee_id, eisenhower, linked_type, linked_id, contact_phone, created_by, requiere_confirmacion)
       VALUES ($1,$2,$3,$4,'estrella','lead',$5,$6,$7,FALSE) RETURNING id`,
      [boardId, columnId, title, advisorId, leadKey, leadPhone, actor]);
    const tid = ins.rows[0]?.id;
    if (tid) {
      await seedChecklist(tid, FILTRO_CIERRE_CHECKLIST); // checklist del Filtro de Cierre
      await logActivity(tid, actor, 'created', { via: 'lead_assign', leadKey, assignee_id: advisorId });
      await notify(advisorId, '📥 Nuevo prospecto asignado', title, { task_id: tid });
    }
  } catch (e: any) { console.warn('[tasks] upsertSalesLeadTask:', e?.message); }
}

// Devuelve (creándola si falta) la sección "Algún día" del tablero, donde
// caen las tareas "No importante y no urgente" (eisenhower='eliminar').
async function getOrCreateSomedaySection(boardId: number): Promise<number | null> {
  try {
    const ex = await pool.query(`SELECT id FROM task_sections WHERE board_id=$1 AND is_someday=TRUE ORDER BY id LIMIT 1`, [boardId]);
    if (ex.rows[0]) return ex.rows[0].id;
    const ins = await pool.query(
      `INSERT INTO task_sections (board_id, name, sort_order, is_someday) VALUES ($1,'Algún día',999,TRUE) RETURNING id`, [boardId]);
    return ins.rows[0]?.id || null;
  } catch (e: any) { console.warn('[tasks] getOrCreateSomedaySection:', e?.message); return null; }
}

// ¿Puede GESTIONAR este tablero? (manager global o líder del tablero)
async function canManageBoard(req: Request, boardId: number): Promise<boolean> {
  if (isManager(req)) return true;
  const uid = authUserId(req);
  if (!uid) return false;
  const r = await pool.query(`SELECT 1 FROM task_boards WHERE id = $1 AND lead_user_id = $2`, [boardId, uid]);
  return r.rows.length > 0;
}

// ¿Puede editar/gestionar ESTA tarea? Gerencia y el líder del tablero siempre.
// Además, QUIEN LA CREÓ, en cualquier tablero: la levantó, sabe para qué es y
// tiene que poder redirigirla.
//
// Antes eso solo valía en el tablero "personales", así que un asesor que
// levantaba una tarea en Ventas no podía ni cambiarle el responsable. Christian
// González lo reportó por Cajito: "no puedo reasignar o editar el responsable o
// participantes" (CJD-2026-0031). Son 122 tareas en tableros de equipo cuyo
// creador no las podía tocar; 62 de él.
//
// El mensaje de error ya decía "o el dueño de la tarea puede editarla": el texto
// prometía lo correcto y el código no lo cumplía.
//
// Esto NO abre el borrado —deleteTask tiene su propia regla— ni deja a nadie
// editar tareas ajenas. En el tablero personal sigue valiendo también el
// asignado, porque ahí la tarea es suya aunque se la haya puesto otro.
async function canEditTask(req: Request, task: { board_id: number; created_by?: number; assignee_id?: number }): Promise<boolean> {
  if (await canManageBoard(req, task.board_id)) return true;
  const uid = authUserId(req);
  if (!uid) return false;
  if (task.created_by != null && Number(task.created_by) === Number(uid)) return true;
  const bk = await pool.query(`SELECT board_key FROM task_boards WHERE id = $1`, [task.board_id]);
  if (bk.rows[0]?.board_key === 'personales' && Number(task.assignee_id) === Number(uid)) return true;
  return false;
}

// Devuelve (creando si falta) el tablero "Tareas Personales".
async function getOrCreatePersonalBoard(): Promise<number | null> {
  try {
    // Si ya existe un tablero personal (activo o no), reutilízalo. Si está
    // inactivo (p.ej. lo desactivaron por error), reactívalo en lugar de intentar
    // insertar un duplicado (board_key='personales' es único → el insert fallaría).
    const ex = await pool.query(`SELECT id, is_active FROM task_boards WHERE board_key='personales' ORDER BY id LIMIT 1`);
    if (ex.rows[0]) {
      if (ex.rows[0].is_active === false) {
        await pool.query(`UPDATE task_boards SET is_active=TRUE, updated_at=NOW() WHERE id=$1`, [ex.rows[0].id]);
      }
      return ex.rows[0].id;
    }
    const ins = await pool.query(`INSERT INTO task_boards (board_key, name, board_type) VALUES ('personales','Tareas Personales','personal') RETURNING id`);
    const bid = ins.rows[0]?.id;
    if (bid) {
      const cols = [['pendiente','📌 Pendiente',1,'#1D6FB8',false],['en_proceso','⚙️ En proceso',2,'#B07206',false],['hecho','✅ Hecho',3,'#2E7D46',true]];
      for (const c of cols) await pool.query(`INSERT INTO task_columns (board_id, col_key, name, sort_order, color, is_done) VALUES ($1,$2,$3,$4,$5,$6)`, [bid, c[0], c[1], c[2], c[3], c[4]]);
    }
    return bid || null;
  } catch (e: any) { console.warn('[tasks] getOrCreatePersonalBoard:', e?.message); return null; }
}

// Tablero dedicado para tareas que involucran a Grupo Rino (app externa). Toda
// tarea creada por o asignada a un usuario de Grupo Rino vive aquí.
export async function getOrCreateGrupoRinoBoard(): Promise<number | null> {
  try {
    const ex = await pool.query(`SELECT id, is_active FROM task_boards WHERE board_key='grupo_rino' ORDER BY id LIMIT 1`);
    if (ex.rows[0]) {
      if (ex.rows[0].is_active === false) await pool.query(`UPDATE task_boards SET is_active=TRUE, updated_at=NOW() WHERE id=$1`, [ex.rows[0].id]);
      return ex.rows[0].id;
    }
    const ins = await pool.query(
      `INSERT INTO task_boards (board_key, name, board_type) VALUES ('grupo_rino','Grupo Rino','department') RETURNING id`);
    const bid = ins.rows[0]?.id;
    if (bid) {
      const cols = [['nueva','🆕 Nueva',1,'#1D6FB8',false],['en_proceso','⚙️ En proceso',2,'#B07206',false],['hecho','✅ Hecho',3,'#2E7D46',true]];
      for (const c of cols) await pool.query(`INSERT INTO task_columns (board_id, col_key, name, sort_order, color, is_done) VALUES ($1,$2,$3,$4,$5,$6)`, [bid, c[0], c[1], c[2], c[3], c[4]]);
    }
    return bid || null;
  } catch (e: any) { console.warn('[tasks] getOrCreateGrupoRinoBoard:', e?.message); return null; }
}

// ¿Alguno de estos usuarios (responsable/involucrados) es de Grupo Rino?
async function involvesGrupoRino(userIds: Array<number | null | undefined>): Promise<boolean> {
  const ids = userIds.map(n => Number(n)).filter(n => Number.isFinite(n) && n > 0);
  if (ids.length === 0) return false;
  const r = await pool.query(
    `SELECT 1 FROM users WHERE id = ANY($1::int[]) AND source_app = 'grupo_rino' LIMIT 1`, [ids]);
  return r.rows.length > 0;
}

// Crea una tarea asignada a un usuario (reutilizable desde otros módulos, p.ej.
// convertir la "declaración de meta" de un asesor en tarea). Devuelve el task_id.
export async function createAssignedTaskInternal(opts: {
  creatorId: number; assigneeId: number; title: string; description?: string | null; dueAt?: string | null; eisenhower?: string; notifyAssignee?: boolean; boardId?: number;
  // Título del aviso al responsable. Por default el de metas.
  notifyTitle?: string;
  // La levantó Cajito solo, no una persona. El creatorId sigue siendo el de un
  // super admin —hace falta para los permisos y para que alguien pueda
  // confirmarla—, pero en pantalla debe decir Cajito.
  porCajito?: boolean;
}): Promise<number | null> {
  try {
    // Tablero destino: el indicado (ej. "Error de Sistema") o el personal por default.
    let boardId: number | null = null;
    if (opts.boardId) {
      const b = await pool.query(`SELECT id FROM task_boards WHERE id = $1 AND is_active = TRUE`, [opts.boardId]);
      boardId = b.rows[0]?.id || null;
    }
    if (!boardId) boardId = await getOrCreatePersonalBoard();
    if (!boardId) return null;
    const col = await pool.query(`SELECT id FROM task_columns WHERE board_id=$1 ORDER BY sort_order LIMIT 1`, [boardId]);
    const columnId = col.rows[0]?.id || null;
    const eis = ['fuego', 'estrella', 'delegar', 'eliminar'].includes(String(opts.eisenhower)) ? opts.eisenhower : 'estrella';
    await asegurarColumna('tasks', 'creada_por_cajito', 'BOOLEAN DEFAULT FALSE');
    const r = await pool.query(
      `INSERT INTO tasks (board_id, column_id, title, description, assignee_id, due_at, eisenhower, created_by, creada_por_cajito)
       VALUES ($1,$2,$3,$4,$5,$6,$8,$7,$9) RETURNING id`,
      [boardId, columnId, String(opts.title).trim(), opts.description || null, opts.assigneeId, opts.dueAt || null, opts.creatorId, eis,
       opts.porCajito === true]);
    const taskId = r.rows[0]?.id;
    if (!taskId) return null;
    const parts = Array.from(new Set<number>([opts.creatorId, opts.assigneeId].filter(Boolean)));
    for (const p of parts) await pool.query(`INSERT INTO task_participants (task_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [taskId, p]);
    await logActivity(taskId, opts.creatorId, 'created', { title: opts.title, from: 'meta' });
    if (opts.notifyAssignee !== false && Number(opts.assigneeId) !== Number(opts.creatorId)) {
      await notify(opts.assigneeId, opts.notifyTitle || '🎯 Meta / tarea asignada', String(opts.title), { task_id: taskId }, 'task_new');
    }
    return taskId;
  } catch (e: any) { console.warn('[tasks] createAssignedTaskInternal:', e?.message); return null; }
}

// ─── TABLEROS ───────────────────────────────────────────────
export const listBoards = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    // Manager ve todos; líder ve el operativo + los suyos.
    const boards = await pool.query(
      isManager(req)
        ? `SELECT b.*, u.full_name AS lead_name FROM task_boards b
             LEFT JOIN users u ON u.id = b.lead_user_id
            WHERE b.is_active = TRUE ORDER BY (b.board_type='operativo') DESC, b.id`
        : `SELECT b.*, u.full_name AS lead_name FROM task_boards b
             LEFT JOIN users u ON u.id = b.lead_user_id
            WHERE b.is_active = TRUE AND (b.board_type='operativo' OR b.lead_user_id = $1)
            ORDER BY (b.board_type='operativo') DESC, b.id`,
      isManager(req) ? [] : [uid]
    );
    const cols = await pool.query(`SELECT * FROM task_columns ORDER BY board_id, sort_order`);
    const byBoard: Record<number, any[]> = {};
    for (const c of cols.rows) (byBoard[c.board_id] ||= []).push(c);
    const secs = await pool.query(`SELECT * FROM task_sections ORDER BY board_id, sort_order, id`);
    const secsByBoard: Record<number, any[]> = {};
    for (const s of secs.rows) (secsByBoard[s.board_id] ||= []).push(s);
    res.json({ boards: boards.rows.map((b: any) => ({ ...b, columns: byBoard[b.id] || [], sections: secsByBoard[b.id] || [] })) });
  } catch (e: any) {
    console.error('[tasks] listBoards:', e); res.status(500).json({ error: 'Error al listar tableros' });
  }
};

// Categorías para crear tareas desde "Mis Tareas": todos los tableros activos
// EXCEPTO el Flujo de Ventas (se despacha automático). Disponible a cualquier
// empleado (no clientes).
export const listCategories = async (req: Request, res: Response): Promise<any> => {
  try {
    if (authRole(req) === 'client') return res.status(403).json({ error: 'No disponible' });
    const r = await pool.query(
      `SELECT id, name, board_key, board_type FROM task_boards
        WHERE is_active = TRUE AND COALESCE(board_key,'') <> 'flujo_operativo'
        ORDER BY (board_key='personales') DESC, name`);
    // Subsecciones (no "Algún día") por tablero, para el selector al crear tarea.
    const secs = await pool.query(
      `SELECT id, board_id, name FROM task_sections
        WHERE COALESCE(is_someday,FALSE)=FALSE ORDER BY board_id, sort_order, id`);
    const byBoard: Record<number, any[]> = {};
    for (const s of secs.rows) (byBoard[s.board_id] ||= []).push({ id: s.id, name: s.name });
    const categories = r.rows.map((c: any) => ({ ...c, sections: byBoard[c.id] || [] }));
    res.json({ categories });
  } catch (e: any) {
    console.error('[tasks] listCategories:', e); res.status(500).json({ error: 'Error al listar categorías' });
  }
};

// ─── TABLEROS: crear (departamento con flujo Nueva→Proceso→Terminado) ──
export const createBoard = async (req: Request, res: Response): Promise<any> => {
  try {
    if (!isManager(req)) return res.status(403).json({ error: 'Solo gerencia puede crear tableros' });
    const uid = authUserId(req);
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'El nombre del tablero es obligatorio' });
    const leadId = req.body?.lead_user_id ? parseInt(String(req.body.lead_user_id)) : null;
    // board_type 'department': flujo simple con control de tiempo.
    const bRes = await pool.query(
      `INSERT INTO task_boards (board_key, name, board_type, lead_user_id, created_by)
       VALUES (NULL, $1, 'department', $2, $3) RETURNING *`,
      [name, leadId, uid]
    );
    const board = bRes.rows[0];
    // Columnas por defecto del flujo de departamento.
    const cols = [
      { key: 'nueva',      name: '📥 Nueva tarea', ord: 1, color: '#1D6FB8', done: false },
      { key: 'en_proceso', name: '⚙️ En proceso',  ord: 2, color: '#B07206', done: false },
      { key: 'terminado',  name: '✅ Terminado',   ord: 3, color: '#2E7D46', done: true  },
    ];
    for (const c of cols) {
      await pool.query(
        `INSERT INTO task_columns (board_id, col_key, name, sort_order, color, is_done)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [board.id, c.key, c.name, c.ord, c.color, c.done]
      );
    }
    // Toda flujo nace con la sección "Algún día" (para 'no importante/no urgente').
    await getOrCreateSomedaySection(board.id);
    const colRows = await pool.query(`SELECT * FROM task_columns WHERE board_id = $1 ORDER BY sort_order`, [board.id]);
    res.json({ board: { ...board, columns: colRows.rows } });
  } catch (e: any) {
    console.error('[tasks] createBoard:', e); res.status(500).json({ error: 'Error al crear tablero' });
  }
};

// ─── SUB-SECCIONES: crear (categoría dentro del tablero, ej. App/Web) ──
export const createSection = async (req: Request, res: Response): Promise<any> => {
  try {
    const boardId = parseInt(String(req.params.id));
    if (!(await canManageBoard(req, boardId))) return res.status(403).json({ error: 'Sin permiso para este tablero' });
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'El nombre de la sub-sección es obligatorio' });
    const ord = (await pool.query(`SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM task_sections WHERE board_id = $1`, [boardId])).rows[0]?.n || 1;
    const r = await pool.query(
      `INSERT INTO task_sections (board_id, name, sort_order) VALUES ($1,$2,$3) RETURNING *`,
      [boardId, name, ord]);
    res.json({ section: r.rows[0] });
  } catch (e: any) {
    console.error('[tasks] createSection:', e); res.status(500).json({ error: 'Error al crear sub-sección' });
  }
};

// ─── SUB-SECCIONES: eliminar (las tareas quedan sin sub-sección) ──
export const deleteSection = async (req: Request, res: Response): Promise<any> => {
  try {
    const id = parseInt(String(req.params.id));
    const s = await pool.query(`SELECT board_id, is_someday FROM task_sections WHERE id = $1`, [id]);
    if (s.rows.length === 0) return res.status(404).json({ error: 'Sub-sección no encontrada' });
    if (s.rows[0].is_someday) return res.status(400).json({ error: 'La sección "Algún día" no se puede eliminar' });
    if (!(await canManageBoard(req, s.rows[0].board_id))) return res.status(403).json({ error: 'Sin permiso' });
    await pool.query(`DELETE FROM task_sections WHERE id = $1`, [id]); // tasks.section_id → NULL (ON DELETE SET NULL)
    res.json({ success: true });
  } catch (e: any) {
    console.error('[tasks] deleteSection:', e); res.status(500).json({ error: 'Error al eliminar sub-sección' });
  }
};

// ─── MIS TAREAS: crear tarea personal (cualquier empleado) ──
// Cualquier usuario NO cliente puede crear una tarea en el tablero
// "Tareas Personales" y asignarla a un usuario específico (o a sí mismo).
export const createPersonalTask = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    if (!uid) return res.status(401).json({ error: 'No autenticado' });
    if (authRole(req) === 'client') return res.status(403).json({ error: 'No disponible' });
    const b = req.body || {};
    if (!String(b.title || '').trim()) return res.status(400).json({ error: 'El título es obligatorio' });
    // Categoría (tablero de flujo). Se admite cualquier tablero activo EXCEPTO el
    // Flujo de Ventas (automático). Sin categoría → Tareas Personales.
    let boardId: number | null = null;
    if (b.board_id) {
      const bd = await pool.query(
        `SELECT id FROM task_boards WHERE id = $1 AND is_active = TRUE AND COALESCE(board_key,'') <> 'flujo_operativo'`,
        [parseInt(String(b.board_id))]);
      boardId = bd.rows[0]?.id || null;
      if (!boardId) return res.status(400).json({ error: 'Categoría no válida' });
    } else {
      boardId = await getOrCreatePersonalBoard();
    }
    if (!boardId) return res.status(500).json({ error: 'Tablero no disponible' });
    const col = await pool.query(`SELECT id FROM task_columns WHERE board_id = $1 ORDER BY sort_order LIMIT 1`, [boardId]);
    let columnId = col.rows[0]?.id || null;
    // Sub-sección (opcional): debe pertenecer al tablero elegido.
    let sectionId: number | null = null;
    if (b.section_id) {
      const sec = await pool.query(`SELECT id FROM task_sections WHERE id=$1 AND board_id=$2`, [parseInt(String(b.section_id)), boardId]);
      sectionId = sec.rows[0]?.id || null;
    }
    const eisenhower = EISENHOWER.includes(b.eisenhower) ? b.eisenhower : 'estrella';
    // Fecha deseada obligatoria, igual que en el alta del tablero. Sus dos
    // consumidores (Mis Tareas en web y CreateTaskModal en la app) ya la exigen
    // en pantalla; aquí queda la regla de verdad. Las tareas automáticas y las
    // programadas no pasan por este endpoint.
    if (!b.due_at) return res.status(400).json({ error: 'La fecha deseada es obligatoria' });
    // Involucrados: el creador SIEMPRE + los seleccionados. Compat: assignee_id único.
    const extra: number[] = Array.isArray(b.involved_ids)
      ? b.involved_ids.map((x: any) => parseInt(String(x))).filter((n: number) => Number.isFinite(n) && n > 0) : [];
    const explicitAssignee = b.assignee_id ? parseInt(String(b.assignee_id)) : 0;
    if (explicitAssignee > 0) extra.push(explicitAssignee);
    const participants = Array.from(new Set<number>([uid, ...extra]));
    // Responsable principal: el elegido explícitamente; si no vino, el PRIMER
    // involucrado distinto del creador; y si no hay involucrados, el creador.
    const firstNonCreator = extra.find((x) => x !== uid);
    const primaryAssignee = explicitAssignee > 0 ? explicitAssignee : (firstNonCreator || uid);
    // 🔗 Grupo Rino: si el responsable o algún involucrado es un usuario externo,
    // la tarea SIEMPRE se crea en el tablero "Grupo Rino" (sin importar la categoría).
    if (await involvesGrupoRino([primaryAssignee, ...participants])) {
      const rinoBoard = await getOrCreateGrupoRinoBoard();
      if (rinoBoard) {
        boardId = rinoBoard;
        const rc = await pool.query(`SELECT id FROM task_columns WHERE board_id=$1 ORDER BY sort_order LIMIT 1`, [boardId]);
        columnId = rc.rows[0]?.id || null;
        sectionId = null;
      }
    }
    // Anti doble-envío: si el mismo usuario creó una tarea idéntica (mismo título
    // + tablero) en los últimos 20 s, devolvemos esa en lugar de duplicar.
    const dup = await pool.query(
      `SELECT id FROM tasks WHERE created_by = $1 AND title = $2
         AND COALESCE(board_id,0) = COALESCE($3,0) AND created_at > NOW() - INTERVAL '20 seconds'
       ORDER BY id DESC LIMIT 1`,
      [uid, String(b.title).trim(), boardId]);
    if (dup.rows[0]) return res.json({ task: { id: dup.rows[0].id }, duplicate: true });
    const r = await pool.query(
      `INSERT INTO tasks (board_id, column_id, section_id, title, description, assignee_id, due_at, eisenhower, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [boardId, columnId, sectionId, String(b.title).trim(), b.description || null, primaryAssignee, b.due_at || null, eisenhower, uid]);
    const task = r.rows[0];
    for (const p of participants) {
      await pool.query(`INSERT INTO task_participants (task_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [task.id, p]);
    }
    if (Array.isArray(b.subtasks)) {
      for (let k = 0; k < b.subtasks.length; k++) {
        const s = b.subtasks[k];
        if (!String(s?.body || '').trim()) continue;
        await pool.query(`INSERT INTO task_subtasks (task_id, body, sort_order) VALUES ($1,$2,$3)`, [task.id, String(s.body).trim(), k]);
      }
    }
    await logActivity(task.id, uid, 'created', { title: task.title, personal: true, participants });
    for (const p of participants) {
      if (Number(p) !== Number(uid)) await notify(p, '📋 Te involucraron en una tarea', task.title, { task_id: task.id });
    }
    emitTaskEventIfExternal('task.created', Number(task.id), uid).catch(() => {});
    res.json({ task });
  } catch (e: any) {
    console.error('[tasks] createPersonalTask:', e); res.status(500).json({ error: 'Error al crear la tarea' });
  }
};

// ─── TAREAS PROGRAMADAS (futuras / recurrentes) ─────────────
// Responsable explícito de la programación (columna añadida después del módulo).
let schedAssigneeReady = false;
async function ensureScheduleAssignee() {
  if (schedAssigneeReady) return;
  try {
    await pool.query(`ALTER TABLE task_schedules ADD COLUMN IF NOT EXISTS assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL`);
    schedAssigneeReady = true;
  } catch (e: any) { console.warn('ensureScheduleAssignee:', e?.message); }
}

// Crea una tarea personal a partir de una programación.
async function createTaskFromSchedule(sch: any): Promise<number | null> {
  try {
    // Usa la categoría (tablero) elegida al programar; si no, Tareas Personales.
    let boardId: number | null = null;
    if (sch.board_id) {
      const bd = await pool.query(`SELECT id FROM task_boards WHERE id=$1 AND is_active=TRUE`, [sch.board_id]);
      boardId = bd.rows[0]?.id || null;
    }
    if (!boardId) boardId = await getOrCreatePersonalBoard();
    if (!boardId) return null;
    const col = await pool.query(`SELECT id FROM task_columns WHERE board_id=$1 ORDER BY sort_order LIMIT 1`, [boardId]);
    let columnId = col.rows[0]?.id || null;
    // Sub-sección de la programación (si aplica al tablero destino).
    let sectionId: number | null = null;
    if (sch.section_id) {
      const sec = await pool.query(`SELECT id FROM task_sections WHERE id=$1 AND board_id=$2`, [sch.section_id, boardId]);
      sectionId = sec.rows[0]?.id || null;
    }
    const creator = sch.created_by;
    const extra: number[] = Array.isArray(sch.involved_ids) ? sch.involved_ids.map((x: any) => parseInt(String(x))).filter(Boolean) : [];
    // Responsable: el elegido al programar; si no se guardó ninguno, el primer
    // involucrado distinto del creador; y si no hay involucrados, el creador.
    const explicit = parseInt(String(sch.assignee_id || 0)) || 0;
    const primary = explicit > 0 ? explicit : (extra.find(x => Number(x) !== Number(creator)) || creator);
    const participants = Array.from(new Set<number>([creator, ...extra, primary].filter(Boolean)));
    const eis = EISENHOWER.includes(sch.eisenhower) ? sch.eisenhower : 'estrella';
    // 🔗 Grupo Rino: si el responsable o algún involucrado es externo, la tarea
    // va al tablero "Grupo Rino" (igual que en la creación manual).
    if (await involvesGrupoRino(participants)) {
      const rinoBoard = await getOrCreateGrupoRinoBoard();
      if (rinoBoard) {
        boardId = rinoBoard;
        const rc = await pool.query(`SELECT id FROM task_columns WHERE board_id=$1 ORDER BY sort_order LIMIT 1`, [boardId]);
        columnId = rc.rows[0]?.id || null;
        sectionId = null;
      }
    }
    const r = await pool.query(
      `INSERT INTO tasks (board_id, column_id, section_id, title, description, assignee_id, due_at, eisenhower, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [boardId, columnId, sectionId, sch.title, sch.description || null, primary, sch.next_run_at, eis, creator]);
    const taskId = r.rows[0]?.id;
    for (const p of participants) await pool.query(`INSERT INTO task_participants (task_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [taskId, p]);
    if (taskId) {
      await logActivity(taskId, creator, 'created', { title: sch.title, scheduled: true });
      // El checklist de la programación se siembra en CADA tarea generada: si no,
      // la recurrente nacía vacía y había que capturar los pasos a mano cada vez.
      const pasos = Array.isArray(sch.subtasks)
        ? sch.subtasks.map((x: any) => String(x?.body ?? x ?? '').trim()).filter(Boolean)
        : [];
      if (pasos.length) await seedChecklist(taskId, pasos);
      for (const p of participants) if (Number(p) !== Number(creator)) await notify(p, '📅 Tarea programada asignada', sch.title, { task_id: taskId });
      emitTaskEventIfExternal('task.created', Number(taskId), creator).catch(() => {});
    }
    return taskId || null;
  } catch (e: any) { console.warn('[tasks] createTaskFromSchedule:', e?.message); return null; }
}

// Fecha del día-de-semana ordinal de un mes (en UTC, como opera el servidor).
// weekday: 0=domingo..6=sábado (getUTCDay). ordinal: 1..4, o -1 = último.
function nthWeekdayUTC(year: number, monthIdx: number, weekday: number, ordinal: number): Date {
  if (ordinal === -1) {
    const last = new Date(Date.UTC(year, monthIdx + 1, 0)); // último día del mes
    const off = (last.getUTCDay() - weekday + 7) % 7;
    return new Date(Date.UTC(year, monthIdx, last.getUTCDate() - off));
  }
  const first = new Date(Date.UTC(year, monthIdx, 1));
  const off = (weekday - first.getUTCDay() + 7) % 7;
  return new Date(Date.UTC(year, monthIdx, 1 + off + (ordinal - 1) * 7));
}
// Próxima ocurrencia (> after) del día-de-semana ordinal a cierta hora UTC.
function nextMonthlyWeekday(ordinal: number, weekday: number, hour: number, minute: number, after: Date): Date | null {
  let y = after.getUTCFullYear(), m = after.getUTCMonth();
  for (let i = 0; i < 4; i++) {
    const cand = nthWeekdayUTC(y, m, weekday, ordinal);
    cand.setUTCHours(hour, minute, 0, 0);
    if (cand.getTime() > after.getTime()) return cand;
    m++; if (m > 11) { m = 0; y++; }
  }
  return null;
}

// Cron: materializa las programaciones vencidas y reprograma las recurrentes.
export async function runDueTaskSchedules(): Promise<void> {
  try {
    await ensureScheduleAssignee();
    await ensureScheduleChecklist();
    const due = await pool.query(`SELECT * FROM task_schedules WHERE active = TRUE AND next_run_at <= NOW() ORDER BY next_run_at LIMIT 200`);
    for (const sch of due.rows) {
      const taskId = await createTaskFromSchedule(sch);
      if (sch.recurrence === 'none') {
        await pool.query(`UPDATE task_schedules SET active = FALSE, last_task_id = $2 WHERE id = $1`, [sch.id, taskId]);
      } else if (sch.recurrence === 'monthly_weekday') {
        // "Primer lunes / último viernes del mes": calcula la siguiente ocurrencia
        // conservando la hora UTC de la ejecución previa.
        const prev = new Date(sch.next_run_at);
        const next = nextMonthlyWeekday(Number(sch.recur_ordinal), Number(sch.recur_weekday), prev.getUTCHours(), prev.getUTCMinutes(), new Date());
        await pool.query(`UPDATE task_schedules SET last_task_id = $2, next_run_at = $3 WHERE id = $1`,
          [sch.id, taskId, next ? next.toISOString() : null]);
        if (!next) await pool.query(`UPDATE task_schedules SET active = FALSE WHERE id = $1`, [sch.id]);
      } else {
        const step = sch.recurrence === 'daily' ? `interval '1 day'`
          : sch.recurrence === 'weekly' ? `interval '7 days'`
          : sch.recurrence === 'yearly' ? `interval '1 year'`
          : `interval '1 month'`;
        // Avanza next_run_at hasta quedar en el futuro (evita ráfagas si el cron se atrasó).
        await pool.query(
          `UPDATE task_schedules
              SET last_task_id = $2,
                  next_run_at = (
                    SELECT MAX(ts) FROM (
                      SELECT generate_series(next_run_at, NOW() + ${step}, ${step}) AS ts
                    ) g WHERE ts > NOW()
                  )
            WHERE id = $1`, [sch.id, taskId]);
      }
    }
    if (due.rows.length) console.log(`[tasks] programadas: ${due.rows.length} tarea(s) generadas`);
  } catch (e: any) { console.warn('[tasks] runDueTaskSchedules:', e?.message); }
}

/**
 * Checklist de una programación.
 *
 * task_schedules no guardaba subtareas, así que una tarea recurrente nacía
 * siempre con el checklist vacío y había que capturarlo a mano cada vez que se
 * generaba. Se guarda como JSONB y se siembra en cada ejecución.
 */
async function ensureScheduleChecklist(): Promise<void> {
  await pool.query(`ALTER TABLE task_schedules ADD COLUMN IF NOT EXISTS subtasks JSONB DEFAULT '[]'::jsonb`).catch(() => {});
}

export const createSchedule = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureScheduleChecklist();
    const uid = authUserId(req);
    if (!uid || authRole(req) === 'client') return res.status(403).json({ error: 'No disponible' });
    const b = req.body || {};
    if (!String(b.title || '').trim()) return res.status(400).json({ error: 'El título es obligatorio' });
    await ensureScheduleAssignee();
    const rec = ['none', 'daily', 'weekly', 'monthly', 'monthly_weekday', 'yearly'].includes(b.recurrence) ? b.recurrence : 'none';
    const eis = EISENHOWER.includes(b.eisenhower) ? b.eisenhower : 'estrella';
    const involved: number[] = Array.isArray(b.involved_ids) ? b.involved_ids.map((x: any) => parseInt(String(x))).filter(Boolean) : [];
    // Responsable de las tareas que genere la programación. Si no viene, el
    // primer involucrado distinto del creador; si no hay, el creador.
    const explicitAssignee = b.assignee_id ? parseInt(String(b.assignee_id)) : 0;
    const assigneeId = explicitAssignee > 0 ? explicitAssignee : (involved.find(x => Number(x) !== Number(uid)) || uid);
    if (!involved.includes(assigneeId)) involved.push(assigneeId);

    let firstRun: string | Date = b.first_run_at;
    let ordinal: number | null = null, weekday: number | null = null;
    if (rec === 'monthly_weekday') {
      ordinal = parseInt(String(b.recur_ordinal));   // 1..4 o -1 (último)
      weekday = parseInt(String(b.recur_weekday));    // 0=domingo..6=sábado
      const hour = Number.isFinite(parseInt(String(b.hour))) ? parseInt(String(b.hour)) : 9;
      const minute = Number.isFinite(parseInt(String(b.minute))) ? parseInt(String(b.minute)) : 0;
      if (![1, 2, 3, 4, -1].includes(ordinal) || !(weekday >= 0 && weekday <= 6)) {
        return res.status(400).json({ error: 'Configura el día ordinal y el día de la semana' });
      }
      const next = nextMonthlyWeekday(ordinal, weekday, hour, minute, new Date());
      if (!next) return res.status(400).json({ error: 'No se pudo calcular la fecha' });
      firstRun = next.toISOString();
    } else if (!firstRun) {
      return res.status(400).json({ error: 'Falta la fecha programada' });
    }

    // Categoría (tablero de flujo). Cualquier tablero activo salvo Flujo de Ventas.
    let boardId: number | null = null;
    if (b.board_id) {
      const bd = await pool.query(
        `SELECT id FROM task_boards WHERE id=$1 AND is_active=TRUE AND COALESCE(board_key,'')<>'flujo_operativo'`,
        [parseInt(String(b.board_id))]);
      boardId = bd.rows[0]?.id || null;
      if (!boardId) return res.status(400).json({ error: 'Categoría no válida' });
    }
    let sectionId: number | null = null;
    if (b.section_id && boardId) {
      const sec = await pool.query(`SELECT id FROM task_sections WHERE id=$1 AND board_id=$2`, [parseInt(String(b.section_id)), boardId]);
      sectionId = sec.rows[0]?.id || null;
    }
    const r = await pool.query(
      `INSERT INTO task_schedules (title, description, eisenhower, created_by, involved_ids, next_run_at, recurrence, recur_ordinal, recur_weekday, board_id, section_id, assignee_id, subtasks)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13::jsonb) RETURNING *`,
      [String(b.title).trim(), b.description || null, eis, uid, JSON.stringify(involved), firstRun, rec, ordinal, weekday, boardId, sectionId, assigneeId,
       JSON.stringify(
         (Array.isArray(b.subtasks) ? b.subtasks : [])
           .map((x: any) => String(x?.body ?? x ?? '').trim())
           .filter(Boolean)
       )]);
    res.json({ schedule: r.rows[0] });
  } catch (e: any) {
    console.error('[tasks] createSchedule:', e); res.status(500).json({ error: 'Error al programar la tarea' });
  }
};

export const listSchedules = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    await ensureScheduleAssignee();
    const r = await pool.query(
      `SELECT s.*, u.full_name AS assignee_name
         FROM task_schedules s
         LEFT JOIN users u ON u.id = s.assignee_id
        WHERE s.created_by = $1 AND s.active = TRUE
        ORDER BY s.next_run_at`, [uid]);
    res.json({ schedules: r.rows });
  } catch (e: any) {
    console.error('[tasks] listSchedules:', e); res.status(500).json({ error: 'Error al listar programadas' });
  }
};

/**
 * PUT /api/tasks/schedules/:id
 *
 * Editar una programación. Antes solo se podía crear o borrar: cambiar la hora,
 * el responsable o el título obligaba a borrar y volver a capturar todo, y con
 * eso se perdía el historial de la programación.
 *
 * Solo se tocan los campos que vengan en el cuerpo; lo demás queda igual.
 */
export const updateSchedule = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureScheduleChecklist();
    const uid = authUserId(req);
    const id = parseInt(String(req.params.id));
    if (!id) return res.status(400).json({ error: 'Programación inválida' });
    const b = req.body || {};

    const actual = (await pool.query(`SELECT * FROM task_schedules WHERE id = $1`, [id])).rows[0];
    if (!actual) return res.status(404).json({ error: 'Programación no encontrada' });
    if (Number(actual.created_by) !== Number(uid) && !isManager(req)) {
      return res.status(403).json({ error: 'Solo quien la creó (o un gerente) puede editarla' });
    }

    const campos: string[] = [];
    const vals: any[] = [];
    const set = (col: string, val: any) => { vals.push(val); campos.push(`${col} = $${vals.length}`); };

    if (typeof b.title === 'string' && b.title.trim()) set('title', b.title.trim());
    if ('description' in b) set('description', b.description || null);
    if (EISENHOWER.includes(b.eisenhower)) set('eisenhower', b.eisenhower);
    if (Array.isArray(b.involved_ids)) {
      set('involved_ids', JSON.stringify(b.involved_ids.map((x: any) => parseInt(String(x))).filter(Boolean)));
      campos[campos.length - 1] = `involved_ids = $${vals.length}::jsonb`;
    }
    if ('assignee_id' in b) set('assignee_id', parseInt(String(b.assignee_id)) || null);
    if ('board_id' in b) set('board_id', b.board_id ? parseInt(String(b.board_id)) : null);
    if ('section_id' in b) set('section_id', b.section_id ? parseInt(String(b.section_id)) : null);
    if (['none', 'daily', 'weekly', 'monthly', 'monthly_weekday', 'yearly'].includes(b.recurrence)) {
      set('recurrence', b.recurrence);
    }
    if ('recur_ordinal' in b) set('recur_ordinal', b.recur_ordinal != null ? parseInt(String(b.recur_ordinal)) : null);
    if ('recur_weekday' in b) set('recur_weekday', b.recur_weekday != null ? parseInt(String(b.recur_weekday)) : null);
    // La próxima corrida se mueve solo si la mandan: cambiar el título no debe
    // reprogramar una tarea que ya estaba por dispararse.
    if (b.next_run_at) set('next_run_at', b.next_run_at);
    if (Array.isArray(b.subtasks)) {
      vals.push(JSON.stringify(b.subtasks.map((x: any) => String(x?.body ?? x ?? '').trim()).filter(Boolean)));
      campos.push(`subtasks = $${vals.length}::jsonb`);
    }
    if ('active' in b) set('active', b.active !== false);

    if (campos.length === 0) return res.json({ schedule: actual, sin_cambios: true });

    vals.push(id);
    const r = await pool.query(
      `UPDATE task_schedules SET ${campos.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
    res.json({ schedule: r.rows[0] });
  } catch (e: any) {
    console.error('[tasks] updateSchedule:', e); res.status(500).json({ error: 'Error al editar la programación' });
  }
};

export const deleteSchedule = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const id = parseInt(String(req.params.id));
    await pool.query(`UPDATE task_schedules SET active = FALSE WHERE id = $1 AND (created_by = $2 OR $3)`, [id, uid, isManager(req)]);
    res.json({ success: true });
  } catch (e: any) {
    console.error('[tasks] deleteSchedule:', e); res.status(500).json({ error: 'Error al eliminar programada' });
  }
};

// ─── MIS TAREAS: usuarios asignables (no clientes, activos) ──
export const getAssignableUsers = async (req: Request, res: Response): Promise<any> => {
  try {
    if (authRole(req) === 'client') return res.status(403).json({ error: 'No disponible' });
    // Tiempo PROMEDIO de resolución (creación → término) de las tareas cerradas
    // del usuario, en segundos — como estimado de respuesta.
    const r = await pool.query(
      `SELECT u.id, u.full_name, u.role, u.source_app, u.external_id, u.profile_photo_url,
              (SELECT AVG(EXTRACT(EPOCH FROM (t.completed_at - t.created_at)))
                 FROM tasks t WHERE t.assignee_id = u.id AND t.completed_at IS NOT NULL) AS avg_resolution_seconds
         FROM users u
        WHERE u.role <> 'client' AND COALESCE(u.is_active,true)=true
          AND LOWER(TRIM(u.full_name)) <> 'administrador entregax'
          -- Los admin/super_admin de Grupo Rino son cuentas de sistema: no se asignan.
          AND NOT (u.source_app = 'grupo_rino' AND LOWER(COALESCE(u.external_role,'')) IN ('super_admin','admin','administrador'))
        ORDER BY (u.source_app IS NOT NULL), u.full_name`);
    // 🔁 Frecuentes: a quién asigno más tareas (responsable o involucrado). Para
    // mostrar botones rápidos de "usuarios frecuentes" en el selector.
    const uid = authUserId(req);
    let frequent: number[] = [];
    if (uid) {
      const fr = await pool.query(
        `SELECT x.uid, COUNT(*)::int AS n FROM (
            SELECT assignee_id AS uid FROM tasks WHERE created_by = $1 AND assignee_id IS NOT NULL AND assignee_id <> $1
            UNION ALL
            SELECT tp.user_id AS uid FROM tasks t JOIN task_participants tp ON tp.task_id = t.id
             WHERE t.created_by = $1 AND tp.user_id <> $1
         ) x
         GROUP BY x.uid ORDER BY n DESC, x.uid LIMIT 8`, [uid]);
      frequent = fr.rows.map((r0: any) => Number(r0.uid)).filter(Boolean);
    }
    res.json({ users: r.rows, frequent });
  } catch (e: any) {
    console.error('[tasks] getAssignableUsers:', e); res.status(500).json({ error: 'Error al obtener usuarios' });
  }
};

// ─── VISTA GLOBAL DE EQUIPO: TODAS las tareas (tarjeta compacta por tarea) ──
// Cada tarea con: título, status (incl. detenida), barra de avance (checklist),
// responsable e involucrados (con foto). Estilo grid compacto tipo Comisiones.
export const getTeamTasks = async (req: Request, res: Response): Promise<any> => {
  try {
    if (authRole(req) === 'client') return res.status(403).json({ error: 'No disponible' });
    const showDone = String(req.query.all || '') === 'true'; // ?all=true incluye terminadas
    const STALLED = `(t.status='open' AND t.started_at IS NOT NULL AND GREATEST(
        t.updated_at, t.started_at,
        COALESCE((SELECT MAX(created_at) FROM task_comments cc WHERE cc.task_id = t.id), t.started_at),
        COALESCE((SELECT MAX(created_at) FROM task_activity aa WHERE aa.task_id = t.id), t.started_at)
      ) < NOW() - INTERVAL '3 days')`;
    const r = await pool.query(`
      SELECT t.id, t.title, t.status, t.eisenhower, t.due_at, t.started_at, t.commitment_date,
             t.assignee_id, t.created_by, t.board_id, t.description,
             b.name AS board_name, b.board_key,
             au.full_name AS assignee_name, au.profile_photo_url AS assignee_photo,
             (SELECT COUNT(*) FROM task_subtasks s WHERE s.task_id = t.id)::int AS subtasks_total,
             (SELECT COUNT(*) FROM task_subtasks s WHERE s.task_id = t.id AND s.done)::int AS subtasks_done,
             (SELECT COUNT(*) FROM task_participants tp WHERE tp.task_id = t.id)::int AS participants_count,
             (SELECT json_agg(json_build_object('name', u2.full_name, 'photo', u2.profile_photo_url)
                       ORDER BY (u2.id = t.assignee_id) DESC, u2.full_name)
                FROM task_participants tp JOIN users u2 ON u2.id = tp.user_id WHERE tp.task_id = t.id) AS participant_avatars,
             ${STALLED} AS stalled,
             (t.due_at IS NOT NULL AND t.status='open' AND t.due_at < NOW()) AS overdue
        FROM tasks t
        JOIN task_boards b ON b.id = t.board_id
        LEFT JOIN users au ON au.id = t.assignee_id
       WHERE t.status <> 'cancelled'
         AND COALESCE(b.board_key,'') <> 'personales'  -- las tareas personales NO son de equipo
         ${showDone ? '' : `AND t.status <> 'completed'`}
       ORDER BY ${STALLED} DESC,
                (t.status='open' AND t.started_at IS NOT NULL) DESC,
                (t.eisenhower='fuego') DESC,
                t.due_at NULLS LAST, t.id DESC
       LIMIT 500`);
    res.json({ tasks: r.rows });
  } catch (e: any) {
    console.error('[tasks] getTeamTasks:', e); res.status(500).json({ error: 'Error al obtener tareas del equipo' });
  }
};

// ─── TABLEROS: responsables elegibles (por rol y/o usuarios) ──
// Resuelve QUÉ usuarios pueden ser responsables en este tablero.
// Config del tablero: assignable_roles + assignable_user_ids.
//   - ambos vacíos → todos los usuarios activos (comportamiento previo).
//   - si hay config → usuarios activos con ese rol O en la lista.
export const getBoardAssignees = async (req: Request, res: Response): Promise<any> => {
  try {
    const boardId = parseInt(String(req.params.id));
    const b = await pool.query(`SELECT assignable_roles, assignable_user_ids FROM task_boards WHERE id = $1`, [boardId]);
    if (b.rows.length === 0) return res.status(404).json({ error: 'Tablero no encontrado' });
    const roles: string[] = Array.isArray(b.rows[0].assignable_roles) ? b.rows[0].assignable_roles : [];
    const userIds: number[] = Array.isArray(b.rows[0].assignable_user_ids) ? b.rows[0].assignable_user_ids : [];
    // Tiempo PROMEDIO de resolución del usuario (creación → término) sobre sus
    // tareas ya cerradas, en segundos. Base para el desempeño. Se excluye el
    // usuario de sistema "Administrador EntregaX".
    const avgSelect = `(SELECT AVG(EXTRACT(EPOCH FROM (t.completed_at - t.created_at)))
                          FROM tasks t
                         WHERE t.assignee_id = u.id AND t.completed_at IS NOT NULL) AS avg_resolution_seconds`;
    let r;
    if (roles.length === 0 && userIds.length === 0) {
      r = await pool.query(
        `SELECT u.id, u.full_name, u.role, ${avgSelect}
           FROM users u
          WHERE COALESCE(u.is_active,true)=true AND LOWER(TRIM(u.full_name)) <> 'administrador entregax'
          ORDER BY u.full_name`);
    } else {
      r = await pool.query(
        `SELECT u.id, u.full_name, u.role, ${avgSelect}
           FROM users u
          WHERE COALESCE(u.is_active,true)=true AND LOWER(TRIM(u.full_name)) <> 'administrador entregax'
            AND (u.role = ANY($1::text[]) OR u.id = ANY($2::int[]))
          ORDER BY u.full_name`,
        [roles, userIds]);
    }
    res.json({ users: r.rows, config: { roles, user_ids: userIds } });
  } catch (e: any) {
    console.error('[tasks] getBoardAssignees:', e); res.status(500).json({ error: 'Error al obtener responsables' });
  }
};

// ─── TABLEROS: configurar responsables elegibles (gerencia) ──
export const setBoardAssignees = async (req: Request, res: Response): Promise<any> => {
  try {
    if (!isManager(req)) return res.status(403).json({ error: 'Solo gerencia puede configurar responsables' });
    const boardId = parseInt(String(req.params.id));
    const roles = Array.isArray(req.body?.roles)
      ? req.body.roles.filter((x: any) => typeof x === 'string' && x.trim()).map((x: string) => x.trim()) : [];
    const userIds = Array.isArray(req.body?.user_ids)
      ? req.body.user_ids.map((x: any) => parseInt(String(x))).filter((n: number) => Number.isFinite(n) && n > 0) : [];
    const upd = await pool.query(
      `UPDATE task_boards SET assignable_roles = $2::jsonb, assignable_user_ids = $3::jsonb, updated_at = NOW()
        WHERE id = $1 RETURNING id`,
      [boardId, JSON.stringify(roles), JSON.stringify(userIds)]);
    if (upd.rows.length === 0) return res.status(404).json({ error: 'Tablero no encontrado' });
    res.json({ success: true, config: { roles, user_ids: userIds } });
  } catch (e: any) {
    console.error('[tasks] setBoardAssignees:', e); res.status(500).json({ error: 'Error al configurar responsables' });
  }
};

// ─── TABLEROS: eliminar (soft-delete). No el operativo. ─────
export const deleteBoard = async (req: Request, res: Response): Promise<any> => {
  try {
    if (authRole(req) !== 'super_admin') return res.status(403).json({ error: 'Solo super_admin puede eliminar tableros' });
    const id = parseInt(String(req.params.id));
    const b = await pool.query(`SELECT board_type FROM task_boards WHERE id = $1`, [id]);
    if (b.rows.length === 0) return res.status(404).json({ error: 'Tablero no encontrado' });
    if (b.rows[0].board_type === 'operativo') return res.status(400).json({ error: 'No se puede eliminar el tablero operativo' });
    await pool.query(`UPDATE task_boards SET is_active = FALSE, updated_at = NOW() WHERE id = $1`, [id]);
    res.json({ success: true });
  } catch (e: any) {
    console.error('[tasks] deleteBoard:', e); res.status(500).json({ error: 'Error al eliminar tablero' });
  }
};

// ─── TAREAS: lista de un tablero ────────────────────────────
export const listTasks = async (req: Request, res: Response): Promise<any> => {
  try {
    const boardId = parseInt(String(req.query.board_id || '')) || null;
    if (!boardId) return res.status(400).json({ error: 'board_id requerido' });
    const conds: string[] = ['t.board_id = $1']; const params: any[] = [boardId]; let i = 2;
    const { column_id, assignee_id, eisenhower, status } = req.query;
    if (column_id) { conds.push(`t.column_id = $${i++}`); params.push(column_id); }
    if (assignee_id) { conds.push(`t.assignee_id = $${i++}`); params.push(assignee_id); }
    if (eisenhower) { conds.push(`t.eisenhower = $${i++}`); params.push(eisenhower); }
    conds.push(status ? `t.status = $${i++}` : `t.status <> 'cancelled'`);
    if (status) params.push(status);

    const r = await pool.query(`
      SELECT t.*, u.full_name AS assignee_name,
             (SELECT COUNT(*) FROM task_subtasks s WHERE s.task_id = t.id)::int AS subtasks_total,
             (SELECT COUNT(*) FROM task_subtasks s WHERE s.task_id = t.id AND s.done)::int AS subtasks_done,
             (SELECT COUNT(*) FROM task_comments c WHERE c.task_id = t.id)::int AS comments,
             (SELECT COUNT(*) FROM task_participants tp WHERE tp.task_id = t.id)::int AS participants_count,
             (SELECT array_agg(u2.full_name ORDER BY u2.full_name) FROM task_participants tp JOIN users u2 ON u2.id = tp.user_id WHERE tp.task_id = t.id) AS participant_names,
             -- Los ids, en el MISMO orden que los nombres. Hacen falta para
             -- filtrar el tablero por persona sin comparar nombres escritos a
             -- mano, que es como se acaban perdiendo las tareas de alguien.
             (SELECT array_agg(u2.id ORDER BY u2.full_name) FROM task_participants tp JOIN users u2 ON u2.id = tp.user_id WHERE tp.task_id = t.id) AS participant_ids,
             (SELECT json_agg(json_build_object('name', u2.full_name, 'photo', u2.profile_photo_url) ORDER BY (u2.id = t.assignee_id) DESC, u2.full_name) FROM task_participants tp JOIN users u2 ON u2.id = tp.user_id WHERE tp.task_id = t.id) AS participant_avatars,
             (t.due_at IS NOT NULL AND t.status='open' AND t.due_at < NOW()) AS overdue,
             -- 🛑 DETENIDA: en curso y >3 días sin movimiento (cambios/comentarios/actividad).
             (t.status='open' AND t.started_at IS NOT NULL AND GREATEST(
                t.updated_at, t.started_at,
                COALESCE((SELECT MAX(created_at) FROM task_comments cc WHERE cc.task_id = t.id), t.started_at),
                COALESCE((SELECT MAX(created_at) FROM task_activity aa WHERE aa.task_id = t.id), t.started_at)
              ) < NOW() - INTERVAL '3 days') AS stalled
        FROM tasks t
        LEFT JOIN users u ON u.id = t.assignee_id
       WHERE ${conds.join(' AND ')}
       ORDER BY t.column_id, t.completed_at DESC NULLS LAST, t.priority DESC, t.due_at NULLS LAST, t.id DESC`, params);
    res.json({ tasks: r.rows });
  } catch (e: any) {
    console.error('[tasks] listTasks:', e); res.status(500).json({ error: 'Error al listar tareas' });
  }
};

// ─── TAREAS: búsqueda GLOBAL cruzando todos los tableros ────
// Usada por la barra de búsqueda del web/app para decirle al usuario "también
// hay coincidencias en otros tableros". Se devuelve una vista ligera para
// pintar chips clickeables (id, título, tablero, sección, responsable, prioridad).
export const searchTasks = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    if (!uid) return res.status(401).json({ error: 'No autenticado' });
    const raw = String(req.query.q || '').trim();
    if (raw.length < 2) return res.json({ tasks: [] });
    // Quita acentos y normaliza en el lado del cliente Postgres con unaccent()
    // no disponible por default → usamos ILIKE + LOWER y aceptamos que el
    // usuario escriba sin acentos (los pattern maps se hacen abajo en el JS).
    // Para que "cotizacion" encuentre "cotización" hacemos dos variantes.
    const q = raw.toLowerCase();
    const patterns = [q, q.replace(/a/g, 'á').replace(/e/g, 'é').replace(/i/g, 'í').replace(/o/g, 'ó').replace(/u/g, 'ú')];
    const distinct = Array.from(new Set(patterns));
    const like = (idx: number) => `%${distinct[idx]}%`;

    // Excluimos canceladas. No restringimos por rol/tablero — al llegar desde el
    // web/app el frontend ya sabe qué tableros mostrar; si no pueden abrir, ya
    // hay guards al hacer click.
    const params: any[] = [];
    const wheres: string[] = [];
    for (let i = 0; i < distinct.length; i++) {
      params.push(`%${distinct[i]}%`);
      const p = `$${params.length}`;
      wheres.push(`(LOWER(t.title) LIKE ${p} OR LOWER(COALESCE(t.description,'')) LIKE ${p}
        OR LOWER(COALESCE(b.name,'')) LIKE ${p}
        OR LOWER(COALESCE(au.full_name,'')) LIKE ${p}
        OR LOWER(COALESCE(s.name,'')) LIKE ${p})`);
    }

    const r = await pool.query(`
      SELECT t.id, t.title, t.status, t.eisenhower, t.board_id, t.column_id, t.section_id,
             t.due_at, t.completed_at, t.assignee_id,
             b.name AS board_name, b.board_key,
             col.name AS column_name, col.is_done AS column_is_done,
             s.name AS section_name,
             au.full_name AS assignee_name
        FROM tasks t
        JOIN task_boards b ON b.id = t.board_id
        LEFT JOIN task_columns col ON col.id = t.column_id
        LEFT JOIN task_sections s ON s.id = t.section_id
        LEFT JOIN users au ON au.id = t.assignee_id
       WHERE t.status <> 'cancelled'
         AND (${wheres.join(' OR ')})
       ORDER BY (t.status = 'open') DESC, t.updated_at DESC NULLS LAST, t.id DESC
       LIMIT 60`, params);
    // También devolvemos el conteo por tablero para pintar "[Desarrollo (3)]"
    const byBoard: Record<number, { board_id: number; board_name: string; board_key: string | null; count: number }> = {};
    for (const t of r.rows) {
      const bid = Number(t.board_id);
      if (!byBoard[bid]) byBoard[bid] = { board_id: bid, board_name: t.board_name, board_key: t.board_key, count: 0 };
      byBoard[bid].count += 1;
    }
    res.json({ tasks: r.rows, boards: Object.values(byBoard) });
  } catch (e: any) {
    console.error('[tasks] searchTasks:', e); res.status(500).json({ error: 'Error al buscar tareas' });
  }
};

// ─── TAREAS: las que esperan MI confirmación ────────────────
// Cuando el responsable termina una tarea que YO asigné, no se cierra sola:
// queda en 'awaiting_confirmation' hasta que la reviso. El aviso in-app que se
// manda en ese momento se pierde entre decenas de notificaciones de tickets, y
// una vez marcado como leído ya no vuelve a aparecer aunque la tarea siga
// parada. Esto devuelve ESTADO, no notificaciones: el indicador vive mientras
// la tarea siga pendiente y desaparece solo cuando se confirma.
export const awaitingMyConfirmation = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    if (!uid) return res.status(401).json({ error: 'No autenticado' });
    const r = await pool.query(
      `SELECT t.id, t.title, t.eisenhower, t.board_id,
              au.full_name AS assignee_name,
              COALESCE(
                (SELECT MAX(a.created_at) FROM task_activity a
                  WHERE a.task_id = t.id AND a.action = 'awaiting_confirmation'),
                t.updated_at
              ) AS awaiting_since
         FROM tasks t
         LEFT JOIN users au ON au.id = t.assignee_id
        WHERE t.status = 'awaiting_confirmation'
          AND t.created_by = $1
          AND COALESCE(t.assignee_id, 0) <> $1
        ORDER BY awaiting_since ASC NULLS LAST`,
      [uid]
    );
    res.json({ count: r.rows.length, tasks: r.rows });
  } catch (e: any) {
    console.error('[tasks] awaitingMyConfirmation:', e);
    res.status(500).json({ error: 'Error al obtener tareas por confirmar' });
  }
};

// ─── TAREAS: mis tareas (app) ───────────────────────────────
export const myTasks = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    if (!uid) return res.status(401).json({ error: 'No autenticado' });
    // ?all=true incluye las completadas (historial); por defecto solo abiertas.
    // ?q=texto busca. Buscar SIEMPRE alcanza las terminadas: quien escribe
    // "bbva" quiere encontrar esa tarea, no solo si sigue abierta.
    const q = String(req.query.q || '').trim();
    const buscando = q.length > 0;
    const includeAll = buscando || String(req.query.all || '') === 'true';
    // Las tareas en espera de confirmación siguen siendo "pendientes" (aún no se
    // cierran): deben aparecer en la lista hasta que quien asignó las confirme.
    //
    // Y una tarea TERMINADA se le queda a sus involucrados hasta que la abran.
    // Antes desaparecía en el instante en que se cerraba y el involucrado nunca
    // se enteraba del desenlace: de ahí el "se me desapareció" (tarea 670, la
    // reportó Juan Segura). No es un caso raro — 353 de 583 tareas completadas
    // se cerraron de un golpe, sin pasar por 'esperando confirmación', y 263 de
    // ésas tenían involucrados. El caso más común ni siquiera admite
    // confirmación: en 244 cierres el creador y el responsable son la misma
    // persona, así que no hay a quién esperar.
    //
    // Se limpia sola: en cuanto el involucrado la abre, task_reads se actualiza
    // y la tarea sale de su lista. No hace falta un plazo ni un botón.
    //
    // El corte de fecha es para no revivir el pasado: sin él reaparecerían 745
    // tareas ya cerradas (377 solo para una persona), porque nadie ha "leído"
    // una terminada nunca. Solo aplica a lo que se cierre de aquí en adelante.
    const CIERRES_VISIBLES_DESDE = '2026-09-24';
    const cierreSinVerCond = `(
      t.status = 'completed'
      AND t.completed_at IS NOT NULL
      AND t.completed_at >= TIMESTAMP '${CIERRES_VISIBLES_DESDE}'
      AND EXISTS (SELECT 1 FROM task_participants tp WHERE tp.task_id = t.id AND tp.user_id = $1)
      AND COALESCE((SELECT tr.last_read_at FROM task_reads tr
                     WHERE tr.task_id = t.id AND tr.user_id = $1), TIMESTAMPTZ '1970-01-01') < t.completed_at
    )`;
    const statusCond = includeAll
      ? `t.status <> 'cancelled'`
      : `(t.status IN ('open','awaiting_confirmation') OR ${cierreSinVerCond})`;

    // El super admin busca en TODAS las tareas del equipo; los demás, solo entre
    // las suyas. Fuera de una búsqueda nadie ve tareas ajenas: el alcance amplio
    // se abre únicamente cuando hay algo que buscar.
    const rol = String((req as any).user?.role || '').toLowerCase();
    const verTodo = buscando && rol === 'super_admin';
    const dueñoCond = verTodo ? 'TRUE' : `(t.assignee_id = $1
              OR EXISTS (SELECT 1 FROM task_participants tp WHERE tp.task_id = t.id AND tp.user_id = $1)
              -- Quien ASIGNÓ la tarea debe verla cuando el responsable ya
              -- terminó y falta solo su confirmación, aunque no se haya
              -- agregado como participante: si no, la tarea queda parada sin
              -- que aparezca en la lista de nadie.
              OR (t.created_by = $1 AND t.status = 'awaiting_confirmation'))`;

    // Busca en título, descripción, folio y nombre del responsable — que es como
    // la gente recuerda una tarea: "la de bbva", "#392", "la de Alan".
    const params: any[] = [uid];
    let buscaCond = '';
    if (buscando) {
      params.push(`%${q}%`);          // texto libre
      const iLike = params.length;
      params.push(q.replace(/^#/, '')); // folio exacto: "#392" y "392" llegan igual
      const iFolio = params.length;
      buscaCond = ` AND (t.title ILIKE $${iLike}
                         OR COALESCE(t.description,'') ILIKE $${iLike}
                         OR COALESCE(au.full_name,'') ILIKE $${iLike}
                         OR t.id::text = $${iFolio})`;
    }
    await ensureTaskReadsTable();
    const r = await pool.query(`
      SELECT t.*, b.name AS board_name, b.board_key, col.name AS column_name, col.is_done AS column_is_done,
             au.full_name AS assignee_name,
             au.profile_photo_url AS assignee_photo,
             -- Quien la creó. Las tareas que levanta Cajito solo (el juez de
             -- tickets) salían firmadas por el super admin cuyo id usa por
             -- dentro, así que decían "Asignada por: Aldo Campos" sin que Aldo
             -- hubiera hecho nada. El id se conserva para los permisos —alguien
             -- tiene que poder confirmarla—, pero el nombre dice la verdad.
             CASE WHEN COALESCE(t.creada_por_cajito, FALSE) THEN 'Cajito'
                  ELSE cu.full_name END AS created_by_name,
             -- Comentarios de OTROS creados después de que este usuario leyó la tarea.
             (SELECT COUNT(*) FROM task_comments cc
                WHERE cc.task_id = t.id AND cc.author_id <> $1
                  AND cc.created_at > COALESCE((SELECT last_read_at FROM task_reads tr WHERE tr.task_id = t.id AND tr.user_id = $1), TIMESTAMPTZ '1970-01-01'))::int AS unread_count,
             -- De esos, cuántos te mencionan con @. Un comentario donde te
             -- nombran no pesa lo mismo que uno donde solo estabas de copia,
             -- y hasta ahora los dos se veían con el mismo globito.
             (SELECT COUNT(*) FROM task_comments cc
                WHERE cc.task_id = t.id AND cc.author_id <> $1
                  AND cc.mentions @> to_jsonb($1::int)
                  AND cc.created_at > COALESCE((SELECT last_read_at FROM task_reads tr WHERE tr.task_id = t.id AND tr.user_id = $1), TIMESTAMPTZ '1970-01-01'))::int AS mention_count,
             -- Se terminó y este involucrado todavía no la ha abierto. La
             -- pantalla la deja a la vista y la marca como terminada, en vez de
             -- que se esfume sin que se entere (tarea 670).
             ${cierreSinVerCond} AS cierre_sin_ver,
             (SELECT COUNT(*) FROM task_subtasks s WHERE s.task_id = t.id)::int AS subtasks_total,
             (SELECT COUNT(*) FROM task_subtasks s WHERE s.task_id = t.id AND s.done)::int AS subtasks_done,
             (SELECT COUNT(*) FROM task_participants tp WHERE tp.task_id = t.id)::int AS participants_count,
             -- Responsable (assignee) primero; luego el resto por nombre.
             (SELECT array_agg(u2.full_name ORDER BY (u2.id = t.assignee_id) DESC, u2.full_name) FROM task_participants tp JOIN users u2 ON u2.id = tp.user_id WHERE tp.task_id = t.id) AS participant_names,
             -- Avatares (nombre + foto) en el MISMO orden que participant_names.
             (SELECT json_agg(json_build_object('name', u2.full_name, 'photo', u2.profile_photo_url) ORDER BY (u2.id = t.assignee_id) DESC, u2.full_name) FROM task_participants tp JOIN users u2 ON u2.id = tp.user_id WHERE tp.task_id = t.id) AS participant_avatars,
             -- Último comentario y actividad efectiva (MAX de comentarios y updated_at).
             (SELECT MAX(created_at) FROM task_comments cc WHERE cc.task_id = t.id) AS last_comment_at,
             -- ¿Te contestaron y te toca responder? En espera, alguien más comentó
             -- DESPUÉS de que pasó a espera, y tú no has contestado después. Eso ya
             -- no es "esperar a otro": te está esperando a ti. No basta con "el
             -- último comentario es de otro": las "Error localizado" traen el
             -- comentario de quien las levantó desde el inicio, y se colarían todas.
             (t.status = 'awaiting_confirmation' AND EXISTS (
                SELECT 1 FROM task_comments cc
                 WHERE cc.task_id = t.id AND cc.author_id <> $1
                   AND cc.created_at > COALESCE((SELECT MAX(a.created_at) FROM task_activity a WHERE a.task_id = t.id AND a.action = 'awaiting_confirmation'), t.updated_at)
                   AND NOT EXISTS (SELECT 1 FROM task_comments c2 WHERE c2.task_id = t.id AND c2.author_id = $1 AND c2.created_at > cc.created_at))) AS espera_tu_respuesta,
             GREATEST(
               t.updated_at,
               t.created_at,
               COALESCE((SELECT MAX(created_at) FROM task_comments cc WHERE cc.task_id = t.id), t.created_at)
             ) AS last_activity_at,
             (t.due_at IS NOT NULL AND t.status='open' AND t.due_at < NOW()) AS overdue,
             -- 🛑 DETENIDA: en curso (open + started_at) y >3 días SIN movimiento
             -- (ni cambios/updated_at, ni comentarios, ni actividad registrada).
             (t.status='open' AND t.started_at IS NOT NULL AND GREATEST(
                t.updated_at, t.started_at,
                COALESCE((SELECT MAX(created_at) FROM task_comments cc WHERE cc.task_id = t.id), t.started_at),
                COALESCE((SELECT MAX(created_at) FROM task_activity aa WHERE aa.task_id = t.id), t.started_at)
              ) < NOW() - INTERVAL '3 days') AS stalled
        FROM tasks t
        JOIN task_boards b ON b.id = t.board_id
        LEFT JOIN task_columns col ON col.id = t.column_id
        LEFT JOIN users au ON au.id = t.assignee_id
        LEFT JOIN users cu ON cu.id = t.created_by
       WHERE ${dueñoCond}
         AND ${statusCond}${buscaCond}
       ORDER BY (t.status='open') DESC,
                -- Las tareas con comentarios más recientes (o actividad reciente) suben.
                GREATEST(
                  t.updated_at,
                  t.created_at,
                  COALESCE((SELECT MAX(created_at) FROM task_comments cc WHERE cc.task_id = t.id), t.created_at)
                ) DESC NULLS LAST,
                (t.eisenhower='fuego') DESC, t.due_at NULLS LAST, t.id DESC`, params);
    // Eventos del calendario que ocurren HOY (hora Monterrey) donde el usuario es
    // creador o involucrado → aparecen en Mis Tareas ese día. Se evalúa el día en
    // tz local; start_at/end_at son timestamp-naive en UTC.
    let events: any[] = [];
    try {
      const evRes = await pool.query(`
        SELECT e.id, e.title, e.description, e.location, e.all_day,
               to_char(e.start_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS start_at,
               to_char(e.end_at,   'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS end_at
          FROM calendar_events e
         WHERE (e.created_by = $1 OR EXISTS (SELECT 1 FROM calendar_event_participants p WHERE p.event_id = e.id AND p.user_id = $1))
           AND (e.start_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Monterrey')::date
                 <= (NOW() AT TIME ZONE 'America/Monterrey')::date
           AND (COALESCE(e.end_at, e.start_at) AT TIME ZONE 'UTC' AT TIME ZONE 'America/Monterrey')::date
                 >= (NOW() AT TIME ZONE 'America/Monterrey')::date
         ORDER BY e.start_at ASC`, [uid]);
      events = evRes.rows;
    } catch { /* calendar_events puede no existir aún */ }
    res.json({ tasks: r.rows, events });
  } catch (e: any) {
    console.error('[tasks] myTasks:', e); res.status(500).json({ error: 'Error al obtener mis tareas' });
  }
};

// ─── TAREAS: detalle ────────────────────────────────────────
export const getTask = async (req: Request, res: Response): Promise<any> => {
  try {
    const id = parseInt(String(req.params.id));
    const t = await pool.query(`
      SELECT t.*, u.full_name AS assignee_name, u.referral_code AS assignee_referral_code,
             -- Quien la creó. Las tareas que levanta Cajito solo (el juez de
             -- tickets) salían firmadas por el super admin cuyo id usa por
             -- dentro, así que decían "Asignada por: Aldo Campos" sin que Aldo
             -- hubiera hecho nada. El id se conserva para los permisos —alguien
             -- tiene que poder confirmarla—, pero el nombre dice la verdad.
             CASE WHEN COALESCE(t.creada_por_cajito, FALSE) THEN 'Cajito'
                  ELSE cu.full_name END AS created_by_name,
             fc.full_name AS forced_close_name, col.name AS column_name,
             bd.board_key AS board_key, bd.name AS board_name,
             vb.full_name AS verificado_nombre,
             (SELECT COUNT(*) FROM task_activity a WHERE a.task_id = t.id AND a.action = 'reopened')::int AS veces_reabierta
        FROM tasks t
        LEFT JOIN users u ON u.id = t.assignee_id
        LEFT JOIN users cu ON cu.id = t.created_by
        LEFT JOIN users fc ON fc.id = t.forced_close_by
        LEFT JOIN users vb ON vb.id = t.verificado_por
        LEFT JOIN task_columns col ON col.id = t.column_id
        LEFT JOIN task_boards bd ON bd.id = t.board_id
       WHERE t.id = $1`, [id]);
    if (t.rows.length === 0) return res.status(404).json({ error: 'Tarea no encontrada' });
    const subs = await pool.query(
      `SELECT s.*, u.full_name AS done_by_name, au.full_name AS assignee_name
         FROM task_subtasks s LEFT JOIN users u ON u.id = s.done_by
         LEFT JOIN users au ON au.id = s.assignee_id
        WHERE s.task_id = $1 ORDER BY s.sort_order, s.id`, [id]);
    await ensureCitasComentario();
    // Se trae tambien lo citado (comentario o foto) ya resuelto, para pintar el
    // bloque gris de arriba sin que el front tenga que ir a buscarlo.
    const commentRows = await pool.query(
      `SELECT c.*, u.full_name AS author_name,
              qc.body            AS cita_body,
              qc.attachment_url  AS cita_adjunto,
              qu.full_name       AS cita_autor,
              qa.file_name       AS cita_archivo_nombre,
              qa.file_key        AS cita_archivo_key,
              qau.full_name      AS cita_archivo_autor
         FROM task_comments c
         LEFT JOIN users u ON u.id = c.author_id
         LEFT JOIN task_comments qc ON qc.id = c.reply_to_comment_id
         LEFT JOIN users qu ON qu.id = qc.author_id
         LEFT JOIN task_attachments qa ON qa.id = c.reply_to_attachment_id
         LEFT JOIN users qau ON qau.id = qa.uploaded_by
        WHERE c.task_id = $1 ORDER BY c.created_at ASC`, [id]);
    // El archivo de un comentario se guarda como key de S3 (bucket privado), así
    // que hay que firmarlo para poder mostrar la miniatura. Si es una URL
    // externa —de Grupo Rino, por ejemplo— se deja tal cual.
    const firmar = async (v: any): Promise<string | null> => {
      if (!v) return null;
      try {
        return /^https?:\/\//i.test(String(v))
          ? await signS3UrlIfNeeded(v, 6 * 3600)
          : await getSignedUrlForKey(v, 6 * 3600);
      } catch { return null; }
    };
    const comments = {
      rows: await Promise.all(commentRows.rows.map(async (c: any) => {
        const attachment_url = c.attachment_url ? (await firmar(c.attachment_url)) || c.attachment_url : null;
        // Lo citado, en una sola forma para el front: de quien es, que decia y
        // —si aplica— la miniatura.
        let reply: any = null;
        if (c.reply_to_comment_id) {
          reply = {
            tipo: 'comentario', id: c.reply_to_comment_id,
            autor: c.cita_autor || '—',
            texto: c.cita_body || '',
            url: await firmar(c.cita_adjunto),
            file_name: null,
          };
        } else if (c.reply_to_attachment_id) {
          reply = {
            tipo: 'archivo', id: c.reply_to_attachment_id,
            autor: c.cita_archivo_autor || '—',
            texto: '',
            url: await firmar(c.cita_archivo_key),
            file_name: c.cita_archivo_nombre || 'archivo',
          };
        }
        const { cita_body, cita_adjunto, cita_autor, cita_archivo_nombre, cita_archivo_key, cita_archivo_autor, ...limpio } = c;
        return { ...limpio, attachment_url, reply };
      })),
    };
    const activity = await pool.query(
      `SELECT a.*, u.full_name AS actor_name FROM task_activity a
         LEFT JOIN users u ON u.id = a.actor_id WHERE a.task_id = $1 ORDER BY a.created_at DESC LIMIT 50`, [id]);
    // Adjuntos (fotos): re-firmar la URL de S3 para poder mostrarlas.
    const attRows = await pool.query(
      `SELECT at.*, u.full_name AS uploaded_by_name FROM task_attachments at
         LEFT JOIN users u ON u.id = at.uploaded_by WHERE at.task_id = $1 ORDER BY at.id DESC`, [id]);
    const attachments = await Promise.all(attRows.rows.map(async (a: any) => {
      let url: string | null = null;
      // Si el file_key es una URL http (adjunto copiado de un ticket), se firma si es
      // de nuestro bucket privado (signS3UrlIfNeeded) o se deja igual si es externa.
      // Si es una key de S3, se firma directo.
      try {
        if (/^https?:\/\//i.test(String(a.file_key || ''))) url = await signS3UrlIfNeeded(a.file_key, 6 * 3600);
        else url = await getSignedUrlForKey(a.file_key, 6 * 3600);
      } catch { /* ignore */ }
      return { id: a.id, file_name: a.file_name, uploaded_by: a.uploaded_by, uploaded_by_name: a.uploaded_by_name, created_at: a.created_at, url };
    }));
    // Involucrados (participantes) de la tarea.
    const parts = await pool.query(
      `SELECT tp.user_id AS id, u.full_name FROM task_participants tp JOIN users u ON u.id = tp.user_id WHERE tp.task_id = $1 ORDER BY u.full_name`, [id]);
    const canEdit = await canEditTask(req, t.rows[0]);
    // Marcar la tarea como leída por este usuario (para el contador de no leídos).
    const readerId = authUserId(req);
    if (readerId) {
      await ensureTaskReadsTable();
      await pool.query(
        `INSERT INTO task_reads (task_id, user_id, last_read_at) VALUES ($1,$2,NOW())
         ON CONFLICT (task_id, user_id) DO UPDATE SET last_read_at = NOW()`, [id, readerId]
      ).catch(() => {});
    }
    res.json({ task: t.rows[0], subtasks: subs.rows, comments: comments.rows, activity: activity.rows, attachments, participants: parts.rows, can_edit: canEdit });
  } catch (e: any) {
    console.error('[tasks] getTask:', e); res.status(500).json({ error: 'Error al obtener tarea' });
  }
};

// ─── TAREAS: crear ──────────────────────────────────────────
/**
 * Avisa por WhatsApp al RESPONSABLE de una tarea recién asignada.
 *
 * Solo al responsable —no a los involucrados— y solo si está marcado en
 * Tareas → Avisos por WhatsApp. La columna arranca en FALSE a propósito: es un
 * canal intrusivo, el equipo ya recibe push y aviso in-app, y quien lo quiera
 * se prende uno por uno.
 *
 * Nunca tumba la creación de la tarea: si falla, se anota y ya.
 */
async function avisarWhatsAppResponsable(
  assigneeId: number | null | undefined,
  creadorId: number | null | undefined,
  titulo: string,
  dueAt?: string | null,
  tareaId?: number,
  eisenhower?: string | null
): Promise<void> {
  try {
    if (!assigneeId) return;
    // Asignarse una tarea a uno mismo no amerita un WhatsApp.
    if (creadorId && Number(assigneeId) === Number(creadorId)) return;

    await pool.query(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS notif_tarea_whatsapp BOOLEAN DEFAULT FALSE`
    ).catch(() => {});

    const r = await pool.query(
      `SELECT u.full_name, u.phone, COALESCE(u.notif_tarea_whatsapp, FALSE) AS activo,
              (SELECT full_name FROM users WHERE id = $2) AS creador
         FROM users u WHERE u.id = $1`,
      [assigneeId, creadorId ?? null]
    );
    const u = r.rows[0];
    if (!u?.activo) return;
    if (!u.phone) {
      console.warn(`[tareas] ${u.full_name} tiene el aviso por WhatsApp prendido pero no tiene teléfono.`);
      return;
    }

    const fecha = dueAt
      ? new Date(dueAt).toLocaleDateString('es-MX', {
          timeZone: 'America/Monterrey', day: '2-digit', month: 'long', year: 'numeric',
        })
      : 'sin fecha';

    const { sendTareaAsignada } = await import('./whatsappService');
    await sendTareaAsignada(u.phone, u.full_name, titulo, u.creador || 'EntregaX', fecha, tareaId, eisenhower);
    console.log(`[tareas] WhatsApp de tarea enviado a ${u.full_name}`);
  } catch (e: any) {
    console.error('[tareas] avisarWhatsAppResponsable:', e?.message);
  }
}

export const createTask = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const b = req.body || {};
    let boardId = parseInt(String(b.board_id));
    if (!boardId) return res.status(400).json({ error: 'board_id requerido' });
    if (!(await canManageBoard(req, boardId))) return res.status(403).json({ error: 'Sin permiso para este tablero' });
    if (!String(b.title || '').trim()) return res.status(400).json({ error: 'El título es obligatorio (usa un verbo de acción)' });
    const eisenhower = EISENHOWER.includes(b.eisenhower) ? b.eisenhower : null;
    if (!eisenhower) return res.status(400).json({ error: 'La categoría (Matriz de Prioridad) es obligatoria' });
    // Fecha deseada obligatoria: sin ella la tarea no tiene contra qué medirse ni
    // aparece como vencida. Este endpoint lo consume solo el alta del tablero
    // (TareasPage); las tareas automáticas de tickets entran por
    // createAssignedTaskInternal, que inserta directo y no pasa por aquí.
    if (!b.due_at) return res.status(400).json({ error: 'La fecha deseada es obligatoria' });
    // 🔗 Grupo Rino: si el responsable o algún involucrado es un usuario externo,
    // la tarea SIEMPRE se crea en el tablero "Grupo Rino" (ignora el tablero elegido).
    let forcedRino = false;
    {
      const involvedRaw = Array.isArray(b.involved_ids)
        ? b.involved_ids.map((x: any) => parseInt(String(x))).filter((n: number) => Number.isFinite(n) && n > 0) : [];
      const assigneeId = b.assignee_id ? parseInt(String(b.assignee_id)) : 0;
      if (await involvesGrupoRino([assigneeId, ...involvedRaw])) {
        const rinoBoard = await getOrCreateGrupoRinoBoard();
        if (rinoBoard) { boardId = rinoBoard; forcedRino = true; }
      }
    }
    // Columna inicial: la indicada, o la primera del tablero (forzado Rino → primera).
    let columnId = (!forcedRino && b.column_id) ? parseInt(String(b.column_id)) : null;
    if (!columnId) {
      const c = await pool.query(`SELECT id FROM task_columns WHERE board_id = $1 ORDER BY sort_order LIMIT 1`, [boardId]);
      columnId = c.rows[0]?.id || null;
    }
    // Regla "Algún día": prioridad 'eliminar' (no importante/no urgente) se
    // auto-asigna a la sección Algún día del tablero, sin importar lo elegido.
    let sectionId = (!forcedRino && b.section_id) ? parseInt(String(b.section_id)) : null;
    if (eisenhower === 'eliminar') { sectionId = await getOrCreateSomedaySection(boardId); }
    // ── Anti-duplicado por doble envío ─────────────────────────────────
    // El botón "Crear" del panel no se bloqueaba mientras la petición estaba en
    // vuelo, así que un doble clic mandaba dos POST idénticos y nacían dos
    // tareas gemelas (las 346 y 347 se crearon con 23 ms de diferencia).
    //
    // El candado de asesoría serializa las peticiones que comparten
    // creador+tablero+título, así que dos llamadas simultáneas no pueden pasar
    // ambas por el chequeo: la segunda espera, ve la tarea de la primera y la
    // devuelve en vez de insertar otra. Se libera solo al terminar la
    // transacción.
    const tituloLimpio = String(b.title).trim();
    const db = await pool.connect();
    let task: any;
    try {
      await db.query('BEGIN');
      await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`,
        [`task:${uid}:${boardId}:${tituloLimpio.toLowerCase()}`]);

      const gemela = await db.query(
        `SELECT * FROM tasks
          WHERE created_by = $1 AND board_id = $2
            AND LOWER(TRIM(title)) = LOWER($3)
            AND COALESCE(description, '') = COALESCE($4, '')
            AND status <> 'cancelled'
            AND created_at > NOW() - INTERVAL '60 seconds'
          ORDER BY id ASC LIMIT 1`,
        [uid, boardId, tituloLimpio.toLowerCase(), b.description || null]
      );
      if (gemela.rows.length > 0) {
        await db.query('COMMIT');
        console.log(`🚫 [tasks] doble envío descartado: "${tituloLimpio}" ya existe como #${gemela.rows[0].id}`);
        // 200 con la tarea original: para el frontend el alta fue exitosa y los
        // adjuntos que suba después van a parar a la tarea buena.
        return res.json({ task: gemela.rows[0], duplicate: true });
      }

      const r = await db.query(`
        INSERT INTO tasks (board_id, column_id, section_id, title, description, assignee_id, due_at, eisenhower,
                           xpay_seguro, linked_type, linked_id, priority, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [boardId, columnId, sectionId, tituloLimpio, b.description || null, b.assignee_id || null,
         b.due_at || null, eisenhower, XPAY_SEGURO.includes(b.xpay_seguro) ? b.xpay_seguro : null,
         b.linked_type || null, b.linked_id || null, parseInt(String(b.priority || 0)) || 0, uid]);
      await db.query('COMMIT');
      task = r.rows[0];
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      db.release();
    }
    // Subtareas (checklist) opcionales al crear.
    if (Array.isArray(b.subtasks)) {
      for (let k = 0; k < b.subtasks.length; k++) {
        const s = b.subtasks[k];
        if (!String(s?.body || '').trim()) continue;
        await pool.query(
          `INSERT INTO task_subtasks (task_id, body, requires_photo, assignee_id, sort_order)
           VALUES ($1,$2,$3,$4,$5)`,
          [task.id, String(s.body).trim(), !!s.requires_photo, s.assignee_id || null, k]);
      }
    }
    // Flujo de Ventas: si no se mandó checklist y no es "Algún día", agregar
    // automáticamente el checklist del Filtro de Cierre (para que el gate aplique).
    if (!Array.isArray(b.subtasks) && eisenhower !== 'eliminar') {
      try {
        const bk = await pool.query(`SELECT board_key FROM task_boards WHERE id = $1`, [boardId]);
        if (bk.rows[0]?.board_key === 'flujo_operativo') await seedChecklist(task.id, FILTRO_CIERRE_CHECKLIST);
      } catch (e: any) { console.warn('[tasks] seed filtro cierre:', e?.message); }
    }
    // Involucrados (responsables): creador + asignado + los seleccionados.
    const extra: number[] = Array.isArray(b.involved_ids)
      ? b.involved_ids.map((x: any) => parseInt(String(x))).filter((n: number) => Number.isFinite(n) && n > 0) : [];
    const participants = Array.from(new Set<number>([...(uid ? [uid] : []), ...(task.assignee_id ? [Number(task.assignee_id)] : []), ...extra].filter(Boolean)));
    for (const p of participants) {
      await pool.query(`INSERT INTO task_participants (task_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [task.id, p]);
    }
    await logActivity(task.id, uid, 'created', { title: task.title });
    if (task.assignee_id) {
      await notify(task.assignee_id, '📋 Nueva tarea asignada', task.title, { task_id: task.id });
      avisarWhatsAppResponsable(task.assignee_id, uid, task.title, task.due_at, task.id, task.eisenhower).catch(() => {});
    }
    for (const p of extra) if (Number(p) !== Number(uid) && Number(p) !== Number(task.assignee_id)) await notify(p, '📋 Te involucraron en una tarea', task.title, { task_id: task.id });
    emitTaskEventIfExternal('task.created', Number(task.id), uid).catch(() => {});
    res.json({ task });
  } catch (e: any) {
    console.error('[tasks] createTask:', e); res.status(500).json({ error: 'Error al crear tarea' });
  }
};

// ─── TAREAS: actualizar (mover columna, reasignar, editar) ──
export const updateTask = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const id = parseInt(String(req.params.id));
    const cur = await pool.query(`SELECT * FROM tasks WHERE id = $1`, [id]);
    if (cur.rows.length === 0) return res.status(404).json({ error: 'Tarea no encontrada' });
    const task = cur.rows[0];
    if (!(await canEditTask(req, task))) return res.status(403).json({ error: 'Solo gerencia, el líder del tablero o el dueño de la tarea puede editarla' });

    const b = req.body || {};
    const sets: string[] = []; const params: any[] = []; let i = 1;
    const set = (col: string, val: any) => { sets.push(`${col} = $${i++}`); params.push(val); };

    if (b.title !== undefined && String(b.title).trim()) set('title', String(b.title).trim());
    if (b.description !== undefined) set('description', b.description);
    if (b.assignee_id !== undefined) set('assignee_id', b.assignee_id || null);
    if (b.due_at !== undefined) set('due_at', b.due_at || null);
    // Fecha/hora objetivo (compromiso) — se captura al poner "En proceso".
    if (b.commitment_date !== undefined) set('commitment_date', b.commitment_date || null);
    if (b.eisenhower !== undefined && EISENHOWER.includes(b.eisenhower)) set('eisenhower', b.eisenhower);
    if (b.xpay_seguro !== undefined) set('xpay_seguro', XPAY_SEGURO.includes(b.xpay_seguro) ? b.xpay_seguro : null);
    if (b.linked_type !== undefined) set('linked_type', b.linked_type || null);
    if (b.linked_id !== undefined) set('linked_id', b.linked_id || null);
    if (b.section_id !== undefined) set('section_id', b.section_id ? parseInt(String(b.section_id)) : null);
    if (b.priority !== undefined) set('priority', parseInt(String(b.priority)) || 0);
    // Error de Sistema: impacto en pesos / familia / verificación (tareas 1248 y 1246).
    if (b.impacto_mxn !== undefined) set('impacto_mxn', (b.impacto_mxn === null || b.impacto_mxn === '') ? null : Number(b.impacto_mxn));
    if (b.impacto_tipo !== undefined) set('impacto_tipo', ['no_cobrado', 'cobrado_de_mas', 'en_riesgo', 'sin_impacto', 'por_determinar'].includes(b.impacto_tipo) ? b.impacto_tipo : null);
    if (b.impacto_guias !== undefined) set('impacto_guias', (b.impacto_guias === null || b.impacto_guias === '') ? null : (parseInt(String(b.impacto_guias)) || null));
    if (b.familia_error !== undefined) set('familia_error', b.familia_error ? String(b.familia_error).trim() : null);
    if (b.verificacion !== undefined) set('verificacion', b.verificacion ? String(b.verificacion) : null);
    if (b.verificacion_ref !== undefined) set('verificacion_ref', b.verificacion_ref ? String(b.verificacion_ref).trim() : null);

    // Cambiar de categoría (tablero). board_id falsy → "Sin categoría" = Tareas
    // Personales. Al mover, se ubica en la 1a columna del tablero destino y se
    // limpia la sub-sección (pertenece al tablero anterior).
    if (b.board_id !== undefined) {
      let target: number | null = null;
      if (b.board_id) {
        const bd = await pool.query(`SELECT id FROM task_boards WHERE id=$1 AND is_active=TRUE AND COALESCE(board_key,'')<>'flujo_operativo'`, [parseInt(String(b.board_id))]);
        target = bd.rows[0]?.id || null;
        if (!target) return res.status(400).json({ error: 'Categoría no válida' });
      } else {
        target = await getOrCreatePersonalBoard();
      }
      if (target && Number(target) !== Number(task.board_id)) {
        const firstCol = (await pool.query(`SELECT id FROM task_columns WHERE board_id=$1 ORDER BY sort_order LIMIT 1`, [target])).rows[0]?.id || null;
        set('board_id', target);
        if (firstCol) set('column_id', firstCol);
        set('section_id', null);
        await logActivity(id, uid, 'moved_board', { board_id: target });
      }
    }

    // Mover de columna: si la columna DESTINO exige checklist para AVANZAR desde
    // el Filtro de Cierre, validar. (Regla: no avanzas de una columna con
    // gate_checklist sin completar el checklist.)
    if (b.column_id !== undefined && Number(b.column_id) !== Number(task.column_id)) {
      const fromCol = task.column_id
        ? (await pool.query(`SELECT gate_checklist, sort_order, is_done FROM task_columns WHERE id = $1`, [task.column_id])).rows[0]
        : null;
      const toCol = (await pool.query(`SELECT sort_order, is_done, auto_assign_role FROM task_columns WHERE id = $1`, [Number(b.column_id)])).rows[0];
      const advancing = fromCol && toCol && Number(toCol.sort_order) > Number(fromCol.sort_order);
      if (fromCol?.gate_checklist && advancing) {
        const pend = await pool.query(`SELECT COUNT(*)::int AS n FROM task_subtasks WHERE task_id = $1 AND done = FALSE`, [id]);
        if ((pend.rows[0]?.n || 0) > 0) {
          return res.status(400).json({ error: 'No puedes avanzar esta tarjeta sin completar el checklist del Filtro de Cierre.' });
        }
      }
      set('column_id', Number(b.column_id));
      // 🏁 Columna terminal (is_done): mover aquí CIERRA la tarea y sella el
      //    tiempo (completed_at). Sacarla de la columna terminal la reabre.
      if (toCol?.is_done && task.status !== 'completed') {
        set('status', 'completed');
        set('completed_at', new Date().toISOString());
        await logActivity(id, uid, 'completed', { via: 'move_to_done' });
      } else if (fromCol?.is_done && !toCol?.is_done && task.status === 'completed') {
        set('status', 'open');
        set('completed_at', null);
        await logActivity(id, uid, 'reopened', {});
      }
      // Al entrar a una columna intermedia (no la primera, no terminal) = "En
      // proceso": sellar started_at (si no estaba) para medir el tiempo en proceso.
      // Sin límite de cuántas tareas puede tener el usuario en proceso a la vez.
      if (toCol && !toCol.is_done) {
        const minOrd = (await pool.query(`SELECT MIN(sort_order) AS m FROM task_columns WHERE board_id = $1`, [task.board_id])).rows[0]?.m;
        if (minOrd != null && Number(toCol.sort_order) > Number(minOrd) && !task.started_at) {
          set('started_at', new Date().toISOString());
        }
      }
      // Auto-reasignación por ROL al entrar a la columna destino.
      const destRole = toCol?.auto_assign_role;
      if (destRole && b.assignee_id === undefined) {
        const cand = await pool.query(
          `SELECT id FROM users WHERE role = $1 AND COALESCE(is_active,true)=true ORDER BY id LIMIT 1`, [destRole]);
        if (cand.rows[0]) { set('assignee_id', cand.rows[0].id); }
      }
      await logActivity(id, uid, 'moved', { to_column: Number(b.column_id) });
    }

    // Cambiar SOLO la lista de involucrados no toca ninguna columna de `tasks`,
    // así que `sets` queda vacío. Con el return seco de antes, la petición se
    // iba por aquí y los involucrados no se tocaban nunca: contestaba 200 con la
    // tarea intacta, sin un error que delatara que no se había hecho nada.
    //
    // En pantalla casi no se notaba porque el picker manda también el
    // assignee_id actual, y eso llenaba `sets`. Pero cuando la tarea NO tiene
    // responsable, el front manda `assignee_id: undefined` —no lo manda—, así
    // que ahí editar involucrados era un no-op silencioso. Se encontró al
    // exponer los involucrados por la API de ZAIA, donde el campo viaja solo.
    if (sets.length === 0 && !Array.isArray(b.involved_ids)) return res.json({ task });
    let updated: any = task;
    if (sets.length > 0) {
      set('updated_at', new Date().toISOString());
      params.push(id);
      const r = await pool.query(`UPDATE tasks SET ${sets.join(', ')} WHERE id = $${i} RETURNING *`, params);
      updated = r.rows[0];
    }
    // Participantes: en tableros NO personales, mirror del asignado (al reasignar,
    // el anterior deja de "estar involucrado"). SOLO si NO se mandan involved_ids
    // explícitos (en ese caso, la lista de involucrados es la fuente de verdad).
    if (b.assignee_id !== undefined && !Array.isArray(b.involved_ids)) {
      const bk = await pool.query(`SELECT board_key FROM task_boards WHERE id = $1`, [updated.board_id]);
      if (bk.rows[0]?.board_key !== 'personales') {
        await pool.query(`DELETE FROM task_participants WHERE task_id = $1`, [id]);
        if (updated.assignee_id) await pool.query(`INSERT INTO task_participants (task_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, updated.assignee_id]);
      }
    }
    // Regla "Algún día": si la prioridad pasa a 'eliminar' → mover a esa sección;
    // si deja de ser 'eliminar' y estaba en Algún día → sacarla.
    if (b.eisenhower !== undefined && EISENHOWER.includes(b.eisenhower)) {
      if (b.eisenhower === 'eliminar') {
        const sid = await getOrCreateSomedaySection(updated.board_id);
        if (sid) { await pool.query(`UPDATE tasks SET section_id=$2, updated_at=NOW() WHERE id=$1`, [id, sid]); updated.section_id = sid; }
      } else {
        await pool.query(
          `UPDATE tasks SET section_id=NULL, updated_at=NOW()
            WHERE id=$1 AND section_id IN (SELECT id FROM task_sections WHERE board_id=$2 AND is_someday=TRUE)`,
          [id, updated.board_id]);
      }
    }
    if (b.assignee_id !== undefined && Number(b.assignee_id) && Number(b.assignee_id) !== Number(task.assignee_id)) {
      await logActivity(id, uid, 'assigned', { assignee_id: updated.assignee_id });
      await notify(updated.assignee_id, '📋 Te asignaron una tarea', updated.title, { task_id: id });
    }
    // Editar involucrados (cualquier tablero): reemplaza la lista de participantes.
    // El creador SIEMPRE queda incluido. El responsable es el assignee_id explícito
    // (si se mandó) o, en su defecto, el primer involucrado extra.
    if (Array.isArray(b.involved_ids)) {
      const extra: number[] = b.involved_ids.map((x: any) => parseInt(String(x))).filter((n: number) => Number.isFinite(n) && n > 0);
      const creator = Number(updated.created_by) || Number(uid) || 0;
      const explicitAssignee = b.assignee_id !== undefined ? (Number(b.assignee_id) || 0) : 0;
      const primary: number = explicitAssignee || (extra[0] ?? creator);
      const participants = Array.from(new Set<number>([creator, primary, ...extra].filter((n): n is number => typeof n === 'number' && n > 0)));
      const prev = (await pool.query(`SELECT user_id FROM task_participants WHERE task_id=$1`, [id])).rows.map((r: any) => Number(r.user_id));
      await pool.query(`DELETE FROM task_participants WHERE task_id = $1`, [id]);
      for (const p of participants) await pool.query(`INSERT INTO task_participants (task_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, p]);
      if (primary && Number(updated.assignee_id) !== primary) {
        await pool.query(`UPDATE tasks SET assignee_id=$2, updated_at=NOW() WHERE id=$1`, [id, primary]);
        updated.assignee_id = primary;
      }
      for (const p of participants) if (p !== creator && !prev.includes(p)) await notify(p, '📋 Te involucraron en una tarea', updated.title, { task_id: id }, 'task_new');
      await logActivity(id, uid, 'participants_updated', { participants, assignee: primary });
    }
    // Quitar el responsable emite su propio evento. Del otro lado, "le quitamos
    // el responsable a propósito" y "el responsable que mandaron no existe aquí"
    // se veían idénticos —los dos como "Sin asignar"—, y son cosas distintas:
    // una es una decisión que hay que respetar y la otra un error que corregir.
    // Una tarea así quedó huérfana tres semanas sin que nadie la notara.
    const quedoSinResponsable = b.assignee_id !== undefined && !b.assignee_id && !!task.assignee_id;
    emitTaskEventIfExternal(quedoSinResponsable ? 'task.unassigned' : 'task.updated', id, uid).catch(() => {});
    res.json({ task: updated });
  } catch (e: any) {
    console.error('[tasks] updateTask:', e); res.status(500).json({ error: 'Error al actualizar tarea' });
  }
};

// ─── TAREAS: completar (con gate de checklist) ──────────────
export const completeTask = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const id = parseInt(String(req.params.id));
    const cur = await pool.query(`SELECT * FROM tasks WHERE id = $1`, [id]);
    if (cur.rows.length === 0) return res.status(404).json({ error: 'Tarea no encontrada' });
    const task = cur.rows[0];
    const mgr = await canManageBoard(req, task.board_id);
    // El asignado o cualquier involucrado puede cerrar SU tarea.
    const isParticipant = (await pool.query(`SELECT 1 FROM task_participants WHERE task_id=$1 AND user_id=$2`, [id, uid])).rows.length > 0;
    if (!mgr && Number(task.assignee_id) !== Number(uid) && !isParticipant) {
      return res.status(403).json({ error: 'Solo un involucrado o gerencia puede cerrar la tarea' });
    }

    // ── Doble confirmación ───────────────────────────────────────────────
    // Si el responsable y el que creó la tarea son distintos, la tarea NO se
    // cierra directamente al terminarla el responsable: pasa a
    // 'awaiting_confirmation' y solo el creador (o gerencia) la marca como
    // completada. Si son la misma persona, o si la termina el propio creador,
    // se cierra en un solo paso como siempre.
    const creatorId = Number(task.created_by) || 0;
    const assigneeId = Number(task.assignee_id) || 0;
    const isCreator = creatorId > 0 && Number(uid) === creatorId;
    const isAssignee = assigneeId > 0 && Number(uid) === assigneeId;
    const alreadyAwaiting = String(task.status || '') === 'awaiting_confirmation';

    // Bypass explícito (por ejemplo, cierre automático desde el ticket): se salta
    // el paso intermedio de espera y va derecho a 'completed'.
    const skipAwaiting = String((req as any)?.body?.skip_double_confirm || '') === 'true' || (req as any)?.body?.skip_double_confirm === true;

    // REGLA: solo QUIEN ASIGNÓ la tarea (creador) puede marcarla como COMPLETADA.
    // El responsable y los involucrados solo pueden mandarla a "esperando
    // confirmación"; el creador la cierra en un segundo paso. Gerencia que NO sea
    // el responsable puede confirmar como apoyo (override), pero un
    // responsable/involucrado (aunque sea gerente) NUNCA auto-aprueba su trabajo.
    // Hay tareas que no piden confirmacion aunque el responsable y quien
    // asigno sean distintos: las que genera el sistema como carga de trabajo
    // propia (la tarjeta de un prospecto). Ahi el responsable cierra y ya.
    const pideConfirmacion = task.requiere_confirmacion !== false;
    const canFinalize = isCreator || (mgr && !isAssignee) || !pideConfirmacion;
    // Si hay un creador conocido y quien cierra no puede finalizar → a espera.
    const goingToAwaiting = creatorId > 0 && !alreadyAwaiting && !canFinalize && !skipAwaiting;

    // Avisa (push 'task_completed') a los involucrados, al responsable y a QUIEN
    // ASIGNÓ la tarea (created_by), excepto a quien la cerró. Así el que la asignó
    // siempre se entera cuando el responsable la termina.
    const notifyCompleted = async () => {
      try {
        const who = (await pool.query(`SELECT full_name FROM users WHERE id=$1`, [uid])).rows[0]?.full_name || 'Alguien';
        const inv = await pool.query(
          `SELECT user_id FROM task_participants WHERE task_id=$1
           UNION SELECT assignee_id FROM tasks WHERE id=$1 AND assignee_id IS NOT NULL
           UNION SELECT created_by FROM tasks WHERE id=$1 AND created_by IS NOT NULL`, [id]);
        const done = new Set<number>();
        for (const row of inv.rows) {
          const p = Number(row.user_id);
          if (!p || p === uid || done.has(p)) continue;
          done.add(p);
          await notify(p, `✅ ${who} completó "${task.title}"`, task.title, { task_id: id }, 'task_completed');
        }
      } catch { /* opcional */ }
    };

    // Notifica al creador cuando el responsable manda la tarea a
    // 'awaiting_confirmation' para que la revise y la marque como completada.
    const notifyAwaitingConfirmation = async () => {
      if (!creatorId || creatorId === Number(uid)) return;
      try {
        const who = (await pool.query(`SELECT full_name FROM users WHERE id=$1`, [uid])).rows[0]?.full_name || 'El responsable';
        await notify(
          creatorId,
          `👀 ${who} terminó "${task.title}" — confirma para cerrarla`,
          task.title,
          { task_id: id, awaiting_confirmation: true },
          'task_awaiting_confirmation'
        );
      } catch { /* opcional */ }
    };

    // Si la tarea nació de "Reportar error" (su título arranca con el folio),
    // al completarla se avisa AL CLIENTE en el mismo ticket que ya fue corregido.
    // Solo ESCRIBE la respuesta en el ticket (sin notificación push/in-app).
    // ⚠️ NO cambiamos el status del ticket: el soporte técnico debe leer la
    // corrección, decidir si el cliente confirma que ya funciona y cerrar
    // ellos mismos el ticket (o pedir más contexto). Antes se ponía en
    // 'waiting_client' y desaparecía de su cola sin que lo revisaran.
    /**
     * Cierra también la duda de Cajito que originó la tarea.
     *
     * La sincronía existía en un solo sentido: descartar la duda en el panel de
     * Cajito cierra su tarea, pero cerrar la tarea no tocaba la duda. Como todos
     * trabajan desde el tablero, las dudas quedaban pendientes para siempre: 13
     * de las 14 pendientes tenían su tarea ya cerrada.
     *
     * Y no era solo ruido en una lista. El índice único de dudas pendientes es
     * (pregunta_norm, motivo), así que una duda zombi BLOQUEA que se registre
     * una nueva con la misma pregunta: si alguien volvía a preguntar lo mismo,
     * en vez de levantar tarea solo le sumaba una a `veces` de una duda que
     * nadie iba a mirar.
     *
     * Se marca 'descartada' y no 'resuelto' a propósito: cerrar la tarea no es
     * haberle enseñado nada a Cajito. Enseñarle sigue siendo el otro botón.
     */
    const cerrarDudaDeCajito = async () => {
      try {
        const r = await pool.query(
          `UPDATE cajito_gaps
              SET estado = 'descartada', resolved_at = NOW(), resolved_by = $2
            WHERE task_id = $1 AND estado = 'pendiente'
            RETURNING folio`,
          [id, uid]
        );
        if (r.rowCount) console.log(`[tasks] duda ${r.rows[0].folio} cerrada junto con la tarea ${id}`);
      } catch (e: any) {
        // Nunca impedir el cierre de la tarea por no poder cerrar la duda.
        console.warn('[tasks] no se pudo cerrar la duda de Cajito:', e?.message);
      }
    };

    const notifyTicketFixed = async () => {
      try {
        // El titulo de estas tareas ARRANCA con el folio y ya no trae el
        // prefijo "Error localizado" (tarea 873). Se ancla al inicio a
        // proposito: es lo que distingue una tarea de error de las otras que
        // tambien llevan folio —"Consulta a Juan Carlos TKT-…", "Retraso
        // TKT-…", "Ticket de servicio con inconformidad TKT-…"—, que NO deben
        // escribirle al cliente que su error ya se corrigio.
        const m = String(task.title || '').match(/^(TKT-[A-Za-z0-9]+-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)/i);
        if (!m) return;
        const folio = m[1];
        const tk = await pool.query(`SELECT id FROM support_tickets WHERE ticket_folio = $1 LIMIT 1`, [folio]);
        if (tk.rows.length === 0) return;
        const ticketId = Number(tk.rows[0].id);
        const msg = '✅ El error ya fue corregido. Por favor intenta de nuevo la operación; si el problema persiste, avísanos por este mismo ticket.';
        await pool.query(
          `INSERT INTO ticket_messages (ticket_id, sender_type, message, is_internal) VALUES ($1, 'agent', $2, FALSE)`,
          [ticketId, msg]
        );
        // Solo tocamos updated_at para que el ticket suba de posición en la
        // bandeja de Soporte Técnico — el status queda intacto.
        await pool.query(`UPDATE support_tickets SET updated_at=NOW() WHERE id=$1`, [ticketId]);
      } catch (e) { console.error('[tasks] notifyTicketFixed:', e); }
    };

    // ── Verificación obligatoria para cerrar tareas de Error de Sistema (1246) ──
    // Solo este tablero. Si esta llamada va a COMPLETAR la tarea (no mandarla a
    // espera), exige verificación (folio + qué se verificó) o un cierre forzado
    // de Gerencia/Dirección con motivo. Quien resolvió no se verifica a sí mismo.
    // No bloquea ningún envío/orden/guía: solo el cierre de la tarea en el tablero.
    if (Number(task.board_id) === BOARD_ERROR_SISTEMA && !goingToAwaiting) {
      const v = await validarCierreErrorSistema({
        taskId: id, assigneeId, uid: Number(uid) || 0, role: (req as any).user?.role, body: req.body || {},
      });
      // Banderas para que la UI pueda ofrecer el cierre forzado a Gerencia/
      // Dirección (super_admin incluido) en vez de solo mostrar el error: ahí
      // es donde "Mis Tareas" se quedaba sin salida.
      if (v.error) return res.status(v.httpStatus || 400).json({
        error: v.error,
        es_error_sistema: true,
        // Si falta el impacto, la UI debe pedir capturarlo (no ofrecer cierre
        // forzado: forzar tampoco cierra sin impacto). Si es la verificación lo
        // que falta, Gerencia/Dirección sí puede forzar con motivo.
        needs_impact: v.needsImpact === true,
        needs_verification: v.needsImpact !== true,
        can_force: v.needsImpact !== true && esGerenciaODireccion((req as any).user?.role),
      });
    }

    // Al cerrar, mover a la columna terminal (is_done) del tablero si existe.
    const doneCol = (await pool.query(`SELECT id FROM task_columns WHERE board_id=$1 AND is_done=TRUE ORDER BY sort_order LIMIT 1`, [task.board_id])).rows[0]?.id || null;
    const colSet = doneCol ? `column_id=${Number(doneCol)},` : '';
    const pend = await pool.query(`SELECT COUNT(*)::int AS n FROM task_subtasks WHERE task_id = $1 AND done = FALSE`, [id]);
    const pending = pend.rows[0]?.n || 0;
    if (pending > 0) {
      // Bloqueo: solo gerencia puede forzar, con motivo obligatorio.
      const reason = String(req.body?.forced_reason || '').trim();
      if (!mgr) return res.status(400).json({ error: `Faltan ${pending} subtarea(s) del checklist por completar.` });
      if (!reason) return res.status(400).json({ error: 'Para forzar el cierre con subtareas pendientes, indica el motivo.' });
      await pool.query(
        `UPDATE tasks SET status='completed', completed_at=NOW(), ${colSet} forced_close_by=$2, forced_reason=$3, updated_at=NOW() WHERE id=$1`,
        [id, uid, reason]);
      await logActivity(id, uid, 'forced_close', { pending, reason });
      await notifyCompleted();
      await notifyTicketFixed();
      await cerrarDudaDeCajito();
      // El cierre forzado también es un cierre. Sin este aviso la tarea se
      // quedaba abierta para siempre del lado de Grupo Rino: aquí terminada,
      // allá pendiente y sin que nadie supiera por qué. Es la misma salida que
      // usan las otras dos rutas, solo que esta retornaba antes de emitir.
      emitTaskEventIfExternal('task.completed', id, uid).catch(() => {});
      return res.json({ success: true, forced: true, awaiting_confirmation: false });
    }

    if (goingToAwaiting) {
      // El responsable terminó su parte pero el creador es otro: dejamos la
      // tarea en espera de confirmación (no se cierra ni se mueve a la columna
      // terminal aún — sigue visible como pendiente para el creador).
      await pool.query(
        `UPDATE tasks SET status='awaiting_confirmation', updated_at=NOW() WHERE id=$1`,
        [id]
      );
      await logActivity(id, uid, 'awaiting_confirmation', { by_assignee: assigneeId === Number(uid) });
      await notifyAwaitingConfirmation();
      emitTaskEventIfExternal('task.awaiting_confirmation', id, uid).catch(() => {});
      return res.json({ success: true, forced: false, awaiting_confirmation: true });
    }

    // Confirmación (paso final). Quien asignó la tarea (o gerencia no-responsable)
    // la confirma directo. Un involucrado SÍ puede forzar el cierre sin la
    // revisión de quien asignó, pero solo con confirmación explícita
    // (force_confirm) — el frontend muestra la pregunta doble.
    if (alreadyAwaiting && !canFinalize) {
      const forceConfirm = req.body?.force_confirm === true || String(req.body?.force_confirm) === 'true';
      if (!forceConfirm) {
        return res.status(409).json({
          needs_force_confirm: true,
          message: 'Esta tarea está en espera de confirmación de quien la asignó. ¿Deseas marcarla como completada sin su revisión?',
        });
      }
    }
    await pool.query(`UPDATE tasks SET status='completed', completed_at=NOW(), ${colSet} updated_at=NOW() WHERE id=$1`, [id]);
    await logActivity(id, uid, alreadyAwaiting ? 'confirmed' : 'completed', alreadyAwaiting ? { from: 'awaiting_confirmation' } : {});
    await notifyCompleted();
    await notifyTicketFixed();
    await cerrarDudaDeCajito();
    emitTaskEventIfExternal('task.completed', id, uid).catch(() => {});
    res.json({ success: true, forced: false, awaiting_confirmation: false });
  } catch (e: any) {
    console.error('[tasks] completeTask:', e); res.status(500).json({ error: 'Error al completar tarea' });
  }
};

// ─── TAREAS: REABRIR (regresar una tarea completada a pendiente) ──
/**
 * POST /api/tasks/:id/cancel — cancelar una tarea.
 *
 * No existía: cancelar no se podía desde ningún lado, así que lo que ya no se
 * iba a hacer se cerraba como "completada" y quedaba contando como trabajo
 * hecho en los reportes. Cancelar no es terminar.
 *
 * El MOTIVO es obligatorio: una tarea que desaparece sin decir por qué deja a
 * quien la pidió sin saber si se hizo, si se descartó o si se perdió.
 *
 * Solo quien la asignó o gerencia. El responsable no cancela su propia tarea,
 * igual que no se auto-aprueba el trabajo.
 */
export const cancelTask = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const id = parseInt(String(req.params.id));
    const cur = await pool.query(`SELECT * FROM tasks WHERE id = $1`, [id]);
    if (cur.rows.length === 0) return res.status(404).json({ error: 'Tarea no encontrada' });
    const task = cur.rows[0];
    if (task.status === 'cancelled') return res.json({ success: true, already_cancelled: true });

    const esQuienAsigno = Number(task.created_by) === Number(uid);
    const mgr = await canManageBoard(req, task.board_id);
    if (!esQuienAsigno && !mgr) {
      return res.status(403).json({ error: 'Solo quien asignó la tarea o gerencia puede cancelarla' });
    }
    const motivo = String(req.body?.motivo || req.body?.reason || '').trim();
    if (motivo.length < 5) {
      return res.status(400).json({ error: 'Di por qué se cancela: quien la pidió necesita saber que se descartó y no que se perdió.' });
    }

    await pool.query(`INSERT INTO task_comments (task_id, author_id, body) VALUES ($1,$2,$3)`,
      [id, uid, `Cancelada: ${motivo}`]).catch(() => {});
    await pool.query(`UPDATE tasks SET status='cancelled', updated_at=NOW() WHERE id=$1`, [id]);
    await logActivity(id, uid, 'cancelled', { motivo });

    if (task.assignee_id && Number(task.assignee_id) !== Number(uid)) {
      await notify(Number(task.assignee_id), '🚫 Cancelaron una tarea',
        `"${task.title}" se canceló: ${motivo}`, { task_id: id }, 'task_new');
    }
    // Y se le avisa a Grupo Rino como CANCELADA, no como terminada.
    emitTaskEventIfExternal('task.cancelled', id, uid).catch(() => {});
    res.json({ success: true, cancelled: true });
  } catch (e: any) {
    console.error('[tasks] cancelTask:', e?.message);
    res.status(500).json({ error: 'No se pudo cancelar la tarea' });
  }
};

export const reopenTask = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const id = parseInt(String(req.params.id));
    const cur = await pool.query(`SELECT * FROM tasks WHERE id = $1`, [id]);
    if (cur.rows.length === 0) return res.status(404).json({ error: 'Tarea no encontrada' });
    const task = cur.rows[0];
    const mgr = await canManageBoard(req, task.board_id);
    const isParticipant = (await pool.query(`SELECT 1 FROM task_participants WHERE task_id=$1 AND user_id=$2`, [id, uid])).rows.length > 0;
    if (!mgr && Number(task.assignee_id) !== Number(uid) && !isParticipant) {
      return res.status(403).json({ error: 'Solo un involucrado o gerencia puede reabrir la tarea' });
    }
    // 'awaiting_confirmation' también se puede devolver: es el caso de "esto no
    // quedó, regrésala". Antes la única forma de sacarla de ahí era comentar,
    // que era justo lo que la reabría de más.
    const devolviendo = task.status === 'awaiting_confirmation';
    if (task.status !== 'completed' && !devolviendo) return res.json({ success: true, already_open: true });
    // Error de Sistema (1246): la reapertura pide motivo y se cuenta. Se guarda en
    // el historial para el contador "Reabierta N veces" y el escalamiento.
    const esErrorSist = Number(task.board_id) === BOARD_ERROR_SISTEMA;
    const motivoReapertura = String(req.body?.motivo || '').trim();
    if (esErrorSist && !devolviendo && !motivoReapertura) {
      return res.status(400).json({ error: 'Indica el motivo de la reapertura (por qué el error volvió o no quedó).' });
    }
    // Mover a la primera columna NO terminal del tablero y limpiar el cierre.
    const openCol = (await pool.query(`SELECT id FROM task_columns WHERE board_id=$1 AND COALESCE(is_done,false)=false ORDER BY sort_order LIMIT 1`, [task.board_id])).rows[0]?.id || null;
    const colSet = openCol ? `column_id=${Number(openCol)},` : '';
    // Al devolver se reanuda el conteo: la tarea vuelve a estar por empezar.
    const resetTiempo = devolviendo ? 'started_at=NULL, commitment_date=NULL,' : '';
    await pool.query(`UPDATE tasks SET status='open', completed_at=NULL, ${resetTiempo} ${colSet} updated_at=NOW() WHERE id=$1`, [id]);
    if (devolviendo) {
      // Al responsable sí hay que avisarle: para él la tarea ya estaba cerrada.
      const a = Number(task.assignee_id);
      if (a && a !== Number(uid)) {
        const quien = (await pool.query(`SELECT full_name FROM users WHERE id=$1`, [uid])).rows[0]?.full_name || 'El solicitante';
        await notify(a, '↩️ Te regresaron una tarea',
          `${quien} devolvió "${task.title}" a pendientes.`, { task_id: id }, 'task');
      }
    }
    await logActivity(id, uid, 'reopened', motivoReapertura ? { reason: motivoReapertura } : {});
    emitTaskEventIfExternal('task.reopened', id, uid).catch(() => {});
    // Escalamiento (1246): si la FAMILIA de este error ya acumula más de 2
    // reaperturas, se avisa a Dirección. Rara vez se dispara; no bloquea nada.
    if (esErrorSist && task.familia_error) {
      try {
        const fam = await pool.query(
          `SELECT COUNT(*)::int AS n FROM task_activity a JOIN tasks t ON t.id=a.task_id
            WHERE t.board_id=$1 AND a.action='reopened' AND TRIM(LOWER(t.familia_error))=TRIM(LOWER($2))`,
          [BOARD_ERROR_SISTEMA, String(task.familia_error)]);
        if ((fam.rows[0]?.n || 0) > 2) {
          const dirs = await pool.query(`SELECT id FROM users WHERE role IN ('director','super_admin')`);
          for (const d of dirs.rows) {
            await notify(Number(d.id), '⚠️ Familia de error reabierta >2 veces',
              `"${task.familia_error}" ya acumula ${fam.rows[0].n} reaperturas. Última: "${task.title}".`,
              { task_id: id }, 'task').catch(() => {});
          }
        }
      } catch { /* el escalamiento nunca impide reabrir */ }
    }
    res.json({ success: true });
  } catch (e: any) {
    console.error('[tasks] reopenTask:', e); res.status(500).json({ error: 'Error al reabrir la tarea' });
  }
};

// ─── TAREAS: poner EN PROCESO (marca inicio + fecha compromiso) ──
// Guarda started_at (inicio real) y commitment_date (compromiso de término,
// por defecto la fecha deseada). Mueve a la columna "En proceso" si existe.
// Base para KPIs: tiempo para iniciar, tiempo en proceso, a tiempo vs tarde.
export const startTask = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const id = parseInt(String(req.params.id));
    const cur = await pool.query(`SELECT * FROM tasks WHERE id = $1`, [id]);
    if (cur.rows.length === 0) return res.status(404).json({ error: 'Tarea no encontrada' });
    const task = cur.rows[0];
    const mgr = await canManageBoard(req, task.board_id);
    const isParticipant = (await pool.query(`SELECT 1 FROM task_participants WHERE task_id=$1 AND user_id=$2`, [id, uid])).rows.length > 0;
    if (!mgr && Number(task.assignee_id) !== Number(uid) && !isParticipant) {
      return res.status(403).json({ error: 'Solo un involucrado o gerencia puede iniciar la tarea' });
    }
    if (task.status === 'completed') return res.status(400).json({ error: 'La tarea ya está completada' });

    // Recomendación (NO bloqueo): lo ideal es terminar la tarea en proceso antes
    // de iniciar otra. Si ya hay una y no se confirmó (force), respondemos 409
    // con needs_confirm SOLO para que el frontend muestre el consejo; el usuario
    // puede iniciar de todos modos (force=true) y ambas quedan en proceso.
    // Una tarea está "en proceso" si está abierta, iniciada y en una columna
    // intermedia (no la primera ni la terminal).
    const inProc = await pool.query(
      `SELECT t.id, t.title FROM tasks t
         JOIN task_columns c ON c.id = t.column_id
        WHERE t.id <> $1 AND t.status = 'open' AND t.started_at IS NOT NULL AND t.completed_at IS NULL
          AND c.is_done = FALSE
          AND c.sort_order > (SELECT MIN(sort_order) FROM task_columns WHERE board_id = t.board_id)
          AND t.assignee_id = $2`,
      [id, uid]);
    if (inProc.rows.length > 0 && req.body?.force !== true) {
      return res.status(409).json({ needs_confirm: true, current: { id: inProc.rows[0].id, title: inProc.rows[0].title } });
    }
    // Con force=true no se toca la otra tarea: se permite tener más de una en
    // proceso (la puntuación penaliza dejar en proceso lo ya terminado).

    // Fecha compromiso: la enviada, o la fecha deseada (due_at) por defecto.
    const commitment = req.body?.commitment_date || task.due_at || null;
    // Columna "En proceso": la que no es primera ni terminal (is_done). Fallback: 2a.
    const proc = (await pool.query(
      `SELECT id FROM task_columns WHERE board_id=$1 AND is_done=FALSE
        ORDER BY sort_order OFFSET 1 LIMIT 1`, [task.board_id])).rows[0]?.id || null;
    const colSet = proc ? `column_id=${Number(proc)},` : '';
    await pool.query(
      `UPDATE tasks SET ${colSet}
              started_at = COALESCE(started_at, NOW()),
              commitment_date = $2,
              updated_at = NOW()
        WHERE id = $1`,
      [id, commitment]);
    await logActivity(id, uid, 'started', { commitment_date: commitment });
    emitTaskEventIfExternal('task.started', id, uid).catch(() => {});
    res.json({ success: true });
  } catch (e: any) {
    console.error('[tasks] startTask:', e); res.status(500).json({ error: 'Error al poner en proceso' });
  }
};

export const deleteTask = async (req: Request, res: Response): Promise<any> => {
  try {
    const id = parseInt(String(req.params.id));
    const cur = await pool.query(`SELECT board_id FROM tasks WHERE id = $1`, [id]);
    if (cur.rows.length === 0) return res.status(404).json({ error: 'Tarea no encontrada' });
    if (!(await canManageBoard(req, cur.rows[0].board_id))) return res.status(403).json({ error: 'Sin permiso' });
    // El aviso se encola ANTES del DELETE: después ya no hay de dónde sacar el
    // título, y sin aviso la tarea se queda abierta y asignada para siempre del
    // lado de Grupo Rino.
    await emitTaskDeleted(id, (req as any).user?.userId || null).catch(() => {});
    await pool.query(`DELETE FROM tasks WHERE id = $1`, [id]);
    res.json({ success: true });
  } catch (e: any) {
    console.error('[tasks] deleteTask:', e); res.status(500).json({ error: 'Error al eliminar tarea' });
  }
};

// ─── ADJUNTOS (fotos) ───────────────────────────────────────
export const addTaskAttachment = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const id = parseInt(String(req.params.id));
    const file = (req as any).file;
    if (!file || !file.buffer) return res.status(400).json({ error: 'Falta el archivo' });
    const t = await pool.query(`SELECT id FROM tasks WHERE id = $1`, [id]);
    if (t.rows.length === 0) return res.status(404).json({ error: 'Tarea no encontrada' });
    // Las fotos de iPhone llegan en .heic y ningún navegador las pinta: se
    // convierten a JPEG antes de guardarlas.
    const norm = await normalizarImagen(file.buffer, String(file.originalname || 'foto'), file.mimetype);
    const orig = norm.fileName.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 60);
    // Mismo archivo, misma tarea, mismo minuto → es el reintento de un doble
    // envío (el alta sube las fotos una por una después de crear la tarea).
    // Se devuelve el adjunto que ya existe en vez de duplicar la imagen.
    const yaEsta = await pool.query(
      `SELECT id, file_key, file_name, created_at FROM task_attachments
        WHERE task_id = $1 AND file_name = $2 AND uploaded_by = $3
          AND created_at > NOW() - INTERVAL '60 seconds'
        ORDER BY id ASC LIMIT 1`,
      [id, orig, uid]
    );
    if (yaEsta.rows.length > 0) {
      const a = yaEsta.rows[0];
      console.log(`🚫 [tasks] adjunto duplicado descartado: "${orig}" ya está en la tarea ${id} como #${a.id}`);
      let urlPrev: string | null = null;
      try { urlPrev = await getSignedUrlForKey(a.file_key, 6 * 3600); } catch { /* ignore */ }
      return res.json({ attachment: { id: a.id, file_name: a.file_name, url: urlPrev, created_at: a.created_at }, duplicate: true });
    }
    const key = `task-attachments/task-${id}-${Date.now()}-${orig}`;
    await uploadToS3WithSignedUrl(norm.buffer, key, norm.contentType || 'image/jpeg', 6 * 3600);
    const r = await pool.query(
      `INSERT INTO task_attachments (task_id, file_key, file_name, uploaded_by) VALUES ($1,$2,$3,$4) RETURNING id, created_at`,
      [id, key, orig, uid]);
    let url: string | null = null;
    try { url = await getSignedUrlForKey(key, 6 * 3600); } catch { /* ignore */ }
    await logActivity(id, uid, 'attachment_added', { file_name: orig });
    // Grupo Rino no se enteraba de las imágenes: no había evento al subirlas.
    emitTaskEventIfExternal('task.attachment_added', id, uid, {
      attachment: { id: r.rows[0].id, file_name: orig, created_at: r.rows[0].created_at },
    }).catch(() => {});
    res.json({ attachment: { id: r.rows[0].id, file_name: orig, url, created_at: r.rows[0].created_at } });
  } catch (e: any) {
    console.error('[tasks] addTaskAttachment:', e); res.status(500).json({ error: 'Error al subir el archivo' });
  }
};

export const deleteTaskAttachment = async (req: Request, res: Response): Promise<any> => {
  try {
    const attId = parseInt(String(req.params.attId));
    const a = await pool.query(
      `SELECT at.uploaded_by, t.board_id FROM task_attachments at JOIN tasks t ON t.id = at.task_id WHERE at.id = $1`, [attId]);
    if (a.rows.length === 0) return res.status(404).json({ error: 'Adjunto no encontrado' });
    const mgr = await canManageBoard(req, a.rows[0].board_id);
    if (!mgr && Number(a.rows[0].uploaded_by) !== Number(authUserId(req))) {
      return res.status(403).json({ error: 'Solo quien la subió o gerencia puede eliminarla' });
    }
    await pool.query(`DELETE FROM task_attachments WHERE id = $1`, [attId]);
    res.json({ success: true });
  } catch (e: any) {
    console.error('[tasks] deleteTaskAttachment:', e); res.status(500).json({ error: 'Error al eliminar el adjunto' });
  }
};

// ─── SUBTAREAS ──────────────────────────────────────────────
export const addSubtask = async (req: Request, res: Response): Promise<any> => {
  try {
    const taskId = parseInt(String(req.params.id));
    const t = await pool.query(`SELECT board_id, created_by, assignee_id FROM tasks WHERE id = $1`, [taskId]);
    if (t.rows.length === 0) return res.status(404).json({ error: 'Tarea no encontrada' });
    if (!(await canEditTask(req, t.rows[0]))) return res.status(403).json({ error: 'Sin permiso' });
    const b = req.body || {};
    if (!String(b.body || '').trim()) return res.status(400).json({ error: 'Texto de la subtarea requerido' });
    const ord = (await pool.query(`SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM task_subtasks WHERE task_id=$1`, [taskId])).rows[0].n;
    const r = await pool.query(
      `INSERT INTO task_subtasks (task_id, body, requires_photo, assignee_id, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [taskId, String(b.body).trim(), !!b.requires_photo, b.assignee_id || null, ord]);
    res.json({ subtask: r.rows[0] });
  } catch (e: any) {
    console.error('[tasks] addSubtask:', e); res.status(500).json({ error: 'Error al agregar subtarea' });
  }
};

// Palomear / despalomear subtarea (con evidencia si la exige).
export const toggleSubtask = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const subId = parseInt(String(req.params.subId));
    const s = await pool.query(
      `SELECT s.*, t.board_id, t.assignee_id AS task_assignee FROM task_subtasks s JOIN tasks t ON t.id = s.task_id WHERE s.id = $1`, [subId]);
    if (s.rows.length === 0) return res.status(404).json({ error: 'Subtarea no encontrada' });
    const sub = s.rows[0];
    const mgr = await canManageBoard(req, sub.board_id);
    if (!mgr && Number(sub.task_assignee) !== Number(uid) && Number(sub.assignee_id) !== Number(uid)) {
      return res.status(403).json({ error: 'Solo el responsable o gerencia puede marcar esta subtarea' });
    }
    const done = req.body?.done !== undefined ? !!req.body.done : !sub.done;
    const evidenceUrl = req.body?.evidence_url || sub.evidence_url || null;
    if (done && sub.requires_photo && !evidenceUrl) {
      return res.status(400).json({ error: 'Esta subtarea requiere subir una foto/evidencia antes de palomearla.' });
    }
    const r = await pool.query(
      `UPDATE task_subtasks SET done=$2, done_by=$3, done_at=$4, evidence_url=$5 WHERE id=$1 RETURNING *`,
      [subId, done, done ? uid : null, done ? new Date().toISOString() : null, evidenceUrl]);
    await logActivity(sub.task_id, uid, done ? 'subtask_done' : 'subtask_undone', { subtask: subId });
    res.json({ subtask: r.rows[0] });
  } catch (e: any) {
    console.error('[tasks] toggleSubtask:', e); res.status(500).json({ error: 'Error al actualizar subtarea' });
  }
};

export const deleteSubtask = async (req: Request, res: Response): Promise<any> => {
  try {
    const subId = parseInt(String(req.params.subId));
    const s = await pool.query(`SELECT t.board_id, t.created_by, t.assignee_id, s.task_id FROM task_subtasks s JOIN tasks t ON t.id=s.task_id WHERE s.id=$1`, [subId]);
    if (s.rows.length === 0) return res.status(404).json({ error: 'Subtarea no encontrada' });
    if (!(await canEditTask(req, s.rows[0]))) return res.status(403).json({ error: 'Sin permiso' });
    await pool.query(`DELETE FROM task_subtasks WHERE id = $1`, [subId]);
    res.json({ success: true });
  } catch (e: any) {
    console.error('[tasks] deleteSubtask:', e); res.status(500).json({ error: 'Error al eliminar subtarea' });
  }
};

// ─── COMENTARIOS (rastro oficial + @menciones) ──────────────
// Responder citando: a otro comentario o a una foto de la tarea, como en
// WhatsApp. Sin esto, en una tarea con 5 fotos no habia forma de decir "hablo
// de ESTA" y el hilo se perdia.
let citasReady = false;
async function ensureCitasComentario() {
  if (citasReady) return;
  try {
    await pool.query(`ALTER TABLE task_comments
      ADD COLUMN IF NOT EXISTS reply_to_comment_id INTEGER REFERENCES task_comments(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS reply_to_attachment_id INTEGER REFERENCES task_attachments(id) ON DELETE SET NULL`);
    // Los archivos que Cajito copia solo del ticket se guardaban con el id del
    // super admin cuyo usuario usa por dentro, así que en la tarea decían
    // "subió: Aldo Campos" sin que Aldo hubiera tocado nada. El id se conserva
    // para los permisos; la marca es para que el nombre diga la verdad, igual
    // que ya se hacía con el autor de la tarea.
    await pool.query(`ALTER TABLE task_attachments
      ADD COLUMN IF NOT EXISTS por_cajito BOOLEAN NOT NULL DEFAULT FALSE`);
    citasReady = true;
  } catch (e: any) { console.warn('ensureCitasComentario:', e?.message); }
}

export const addComment = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const taskId = parseInt(String(req.params.id));
    const t = await pool.query(`SELECT board_id, title, assignee_id, created_by, status FROM tasks WHERE id = $1`, [taskId]);
    if (t.rows.length === 0) return res.status(404).json({ error: 'Tarea no encontrada' });
    const b = req.body || {};
    // El comentario puede traer archivo (el botón "+" de la app, estilo
    // WhatsApp). Con archivo, el texto deja de ser obligatorio: mandar una foto
    // sola es un comentario válido.
    const archivo = (req as any).file;
    if (!String(b.body || '').trim() && !archivo && !b.attachment_url) {
      return res.status(400).json({ error: 'Comentario vacío' });
    }
    // multipart manda todo como texto: las menciones vienen en un JSON.
    const mentions: number[] = Array.isArray(b.mentions)
      ? b.mentions.map((x: any) => Number(x)).filter(Boolean)
      : (() => { try { return JSON.parse(String(b.mentions || '[]')).map((x: any) => Number(x)).filter(Boolean); } catch { return []; } })();

    let adjunto: string | null = b.attachment_url || null;
    if (archivo?.buffer) {
      // Misma normalización que los adjuntos de tarea: las fotos de iPhone
      // llegan en .heic y ningún navegador las pinta.
      const norm = await normalizarImagen(archivo.buffer, String(archivo.originalname || 'foto'), archivo.mimetype);
      const orig = norm.fileName.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 60);
      const key = `task-comments/task-${taskId}-${Date.now()}-${orig}`;
      await uploadToS3WithSignedUrl(norm.buffer, key, norm.contentType || 'image/jpeg', 6 * 3600);
      adjunto = key;   // se firma al leer, en getTask
    }

    await ensureCitasComentario();
    const citaComentario = Number(b.reply_to_comment_id) > 0 ? Number(b.reply_to_comment_id) : null;
    const citaArchivo = Number(b.reply_to_attachment_id) > 0 ? Number(b.reply_to_attachment_id) : null;

    // ── Doble envío ──────────────────────────────────────────────────────────
    // Un toque repetido en enviar —o una conexión que reintenta— publicaba el
    // mismo comentario dos veces. Van 24 pares repetidos, 20 de ellos en menos
    // de 5 segundos; a la tarea 128 le cayeron siete copias del mismo texto.
    //
    // Nadie escribe y manda el MISMO texto dos veces en medio minuto: si llega
    // repetido, es la pantalla, no la persona. Se devuelve el que ya existe y el
    // front sigue igual, sin ver un error.
    //
    // Solo aplica al texto: un comentario con archivo puede repetir texto vacío
    // legítimamente (dos fotos seguidas), y ahí el adjunto los distingue.
    const textoComentario = String(b.body || '').trim();
    if (textoComentario && !adjunto) {
      const repetido = await pool.query(
        `SELECT * FROM task_comments
          WHERE task_id = $1 AND author_id = $2
            AND TRIM(COALESCE(body, '')) = $3
            AND created_at > NOW() - INTERVAL '30 seconds'
          ORDER BY id DESC LIMIT 1`,
        [taskId, uid, textoComentario]
      );
      if (repetido.rows.length > 0) {
        console.warn(`[tasks] comentario duplicado frenado en la tarea ${taskId} (usuario ${uid}).`);
        return res.json({ comment: repetido.rows[0], reopened: false, duplicadoEvitado: true });
      }
    }

    const r = await pool.query(
      `INSERT INTO task_comments (task_id, author_id, body, mentions, attachment_url, reply_to_comment_id, reply_to_attachment_id)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7) RETURNING *`,
      [taskId, uid, String(b.body || '').trim(), JSON.stringify(mentions), adjunto, citaComentario, citaArchivo]);
    await logActivity(taskId, uid, 'comment', {});
    // Comentar NO reabre la tarea.
    //
    // Antes, cualquier comentario sobre una tarea EN ESPERA la regresaba a
    // pendientes. En la práctica la mayoría de los comentarios en ese punto son
    // acuses —"Enterada", "ok", "lo reviso"— y cada uno le devolvía al
    // responsable una tarea que ya había terminado y que no pedía nada de él.
    // Reabrir es una decisión, no un efecto secundario de hablar: quien tiene
    // que confirmar la devuelve con el botón, y mientras tanto el comentario se
    // ve igual por el contador de no leídos.
    const reopenedFromAwaiting = false;

    // ── Pero un comentario en una tarea YA CERRADA sí tiene que avisar ──────
    //
    // En la 649 Ángel escribió cuatro veces diciendo que el cliente seguía sin
    // poder, y no se enteró nadie: los comentarios solo notifican a quien se
    // menciona con @, y una tarea cerrada tampoco aparece en la lista de nadie.
    // El reporte se quedó dentro de una tarjeta que ya nadie iba a abrir.
    //
    // No se reabre sola, y es a propósito: de 22 comentarios escritos después
    // de cerrar una tarea, 9 son acuses ("gracias", "Enterado, confirmo").
    // Reabrir con cualquiera de ellos devolvería a pendientes tareas que nadie
    // pidió revivir. Se avisa a quien la hizo y a quien la pidió, y ellos
    // deciden con el botón de Reabrir, que ya existe.
    const tarea = t.rows[0] || {};
    if (String(tarea.status || '') === 'completed') {
      const destinos = new Set<number>();
      if (Number(tarea.assignee_id)) destinos.add(Number(tarea.assignee_id));
      if (Number(tarea.created_by)) destinos.add(Number(tarea.created_by));
      destinos.delete(Number(uid));
      const quien = (await pool.query(`SELECT full_name FROM users WHERE id = $1`, [uid])).rows[0]?.full_name || 'Alguien';
      for (const d of destinos) {
        await notify(d, `💬 ${quien} escribió en una tarea que ya cerraste`,
          `"${String(tarea.title || '').slice(0, 60)}" · ${String(b.body || '').trim().slice(0, 80)}`,
          { task_id: taskId, comentario_en_cerrada: true }, 'task_comment').catch(() => {});
      }
    }
    // Notificar SOLO a los mencionados con @ (push en horario laboral + in-app siempre).
    // Los demás involucrados se enteran por el badge de "comentarios sin leer".
    const author = (await pool.query(`SELECT full_name FROM users WHERE id = $1`, [uid])).rows[0]?.full_name || 'Alguien';
    const preview = String(b.body).trim().slice(0, 90);
    const notified = new Set<number>();
    for (const m of mentions) {
      if (m && m !== uid && !notified.has(m)) {
        await notify(m, `💬 ${author} te mencionó en una tarea`, preview, { task_id: taskId }, 'task_comment');
        notified.add(m);
      }
    }
    // El comentario viaja DENTRO del evento: antes se mandaba solo la foto de la
    // tarea y del otro lado no llegaba el texto.
    emitTaskEventIfExternal('task.comment_added', taskId, uid, {
      comment: {
        id: r.rows[0].id,
        body: r.rows[0].body,
        author_id: uid,
        author_name: author,
        attachment_url: r.rows[0].attachment_url || null,
        created_at: r.rows[0].created_at,
      },
    }).catch(() => {});
    res.json({ comment: r.rows[0], reopened: reopenedFromAwaiting });
  } catch (e: any) {
    console.error('[tasks] addComment:', e); res.status(500).json({ error: 'Error al comentar' });
  }
};

// PATCH /api/tasks/:id/comments/:commentId — editar comentario (solo el autor).
// Marca edited_at para mostrar «editado» + fecha.
export const editComment = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const taskId = parseInt(String(req.params.id));
    const commentId = parseInt(String(req.params.commentId));
    const b = req.body || {};
    const body = String(b.body || '').trim();
    if (!body) return res.status(400).json({ error: 'Comentario vacío' });
    const cur = await pool.query(`SELECT author_id FROM task_comments WHERE id = $1 AND task_id = $2`, [commentId, taskId]);
    if (cur.rows.length === 0) return res.status(404).json({ error: 'Comentario no encontrado' });
    if (Number(cur.rows[0].author_id) !== Number(uid)) return res.status(403).json({ error: 'Solo el autor puede editar su comentario' });
    const r = await pool.query(
      `UPDATE task_comments SET body = $1, edited_at = NOW() WHERE id = $2 RETURNING *`,
      [body, commentId]);
    res.json({ comment: r.rows[0] });
  } catch (e: any) {
    console.error('[tasks] editComment:', e); res.status(500).json({ error: 'Error al editar comentario' });
  }
};

// DELETE /api/tasks/:id/comments/:commentId — borrar comentario (solo el autor).
export const deleteComment = async (req: Request, res: Response): Promise<any> => {
  try {
    const uid = authUserId(req);
    const taskId = parseInt(String(req.params.id));
    const commentId = parseInt(String(req.params.commentId));
    const cur = await pool.query(`SELECT author_id FROM task_comments WHERE id = $1 AND task_id = $2`, [commentId, taskId]);
    if (cur.rows.length === 0) return res.status(404).json({ error: 'Comentario no encontrado' });
    if (Number(cur.rows[0].author_id) !== Number(uid)) return res.status(403).json({ error: 'Solo el autor puede borrar su comentario' });
    await pool.query(`DELETE FROM task_comments WHERE id = $1`, [commentId]);
    res.json({ ok: true });
  } catch (e: any) {
    console.error('[tasks] deleteComment:', e); res.status(500).json({ error: 'Error al borrar comentario' });
  }
};

// ============================================================
// SINCRONIZACIÓN — aplicar un evento de tarea que llega de la app externa
// (Grupo Rino) vía webhook. Reusa notify/logActivity. NO re-emite hacia afuera
// (el emit de salida vive solo en los handlers HTTP), evitando bucles de eco.
// actorId es el id LOCAL del usuario externo (fila users con source_app).
// ============================================================
export async function applyInboundTaskEvent(opts: {
  taskId: number; event: string; actorId: number | null; body?: any;
}): Promise<{ ok: boolean; error?: string }> {
  const { taskId, event, actorId } = opts;
  const cur = await pool.query(`SELECT * FROM tasks WHERE id = $1`, [taskId]);
  if (cur.rows.length === 0) return { ok: false, error: 'Tarea no encontrada' };
  const task = cur.rows[0];
  const firstColId = async (): Promise<number | null> =>
    (await pool.query(`SELECT id FROM task_columns WHERE board_id=$1 ORDER BY sort_order LIMIT 1`, [task.board_id])).rows[0]?.id || null;
  const doneColId = async (): Promise<number | null> =>
    (await pool.query(`SELECT id FROM task_columns WHERE board_id=$1 AND is_done=TRUE ORDER BY sort_order LIMIT 1`, [task.board_id])).rows[0]?.id || null;

  const notifyStakeholders = async (title: string, message: string, type: string, extra: any = {}) => {
    try {
      const rows = (await pool.query(
        `SELECT user_id FROM task_participants WHERE task_id=$1
         UNION SELECT assignee_id FROM tasks WHERE id=$1 AND assignee_id IS NOT NULL
         UNION SELECT created_by FROM tasks WHERE id=$1 AND created_by IS NOT NULL`, [taskId])).rows;
      const done = new Set<number>();
      for (const r of rows) {
        const p = Number(r.user_id);
        if (!p || p === Number(actorId) || done.has(p)) continue;
        done.add(p);
        await notify(p, title, message, { task_id: taskId, ...extra }, type);
      }
    } catch { /* opcional */ }
  };

  switch (event) {
    // Cancelada allá → cancelada aquí. Antes no existía este evento y una
    // cancelación llegaba como task.completed forzado: la tarea quedaba
    // contando como trabajo hecho en los reportes de los dos lados. Cancelar no
    // es terminar. No se tocan checklists ni nada de dinero: solo el estado.
    case 'task.cancelled': {
      if (task.status === 'cancelled') break;
      await pool.query(`UPDATE tasks SET status='cancelled', updated_at=NOW() WHERE id=$1`, [taskId]);
      const motivo = String(opts.body?.motivo || opts.body?.reason || '').trim();
      if (motivo) {
        await pool.query(`INSERT INTO task_comments (task_id, author_id, body) VALUES ($1,$2,$3)`,
          [taskId, actorId, `Cancelada: ${motivo}`]).catch(() => {});
      }
      await logActivity(taskId, actorId, 'cancelled', { via: 'sync', motivo: motivo || null });
      if (task.assignee_id && Number(task.assignee_id) !== Number(actorId)) {
        await notify(Number(task.assignee_id), '🚫 Cancelaron una tarea',
          `"${task.title}" se canceló${motivo ? `: ${motivo}` : ''}.`, { task_id: taskId }, 'task_new');
      }
      break;
    }
    // Movimientos de checklist de Grupo Rino. Su checklist no se refleja aquí
    // —son sus subtareas, no las nuestras—, así que en vez de perderlos se
    // anotan como comentario en la tarea. Antes se contestaba 200 y se tiraban:
    // ellos gastaban cola para que nuestro log escribiera "evento no manejado".
    case 'checklist.terminado':
    case 'checklist.cancelado':
    case 'checklist.reasignado': {
      const b = opts.body || {};
      const que = String(b.titulo || b.title || b.descripcion || b.checklist?.titulo || '').trim();
      const accion = event === 'checklist.terminado' ? 'terminó'
                   : event === 'checklist.cancelado' ? 'canceló' : 'reasignó';
      const extra = String(b.responsable || b.asignado_a || b.assignee_name || '').trim();
      await pool.query(`INSERT INTO task_comments (task_id, author_id, body) VALUES ($1,$2,$3)`,
        [taskId, actorId,
         `Checklist de Grupo Rino: se ${accion}${que ? ` "${que}"` : ' un punto'}` +
         `${extra ? ` (${extra})` : ''}.`]).catch(() => {});
      await logActivity(taskId, actorId, 'comment', { via: 'sync', checklist: event });
      break;
    }
    case 'task.started': {
      await pool.query(`UPDATE tasks SET started_at=COALESCE(started_at,NOW()), updated_at=NOW() WHERE id=$1`, [taskId]);
      await logActivity(taskId, actorId, 'started', { via: 'sync' });
      break;
    }
    case 'task.awaiting_confirmation': {
      await pool.query(`UPDATE tasks SET status='awaiting_confirmation', updated_at=NOW() WHERE id=$1`, [taskId]);
      await logActivity(taskId, actorId, 'awaiting_confirmation', { via: 'sync' });
      if (task.created_by && Number(task.created_by) !== Number(actorId)) {
        await notify(Number(task.created_by), `👀 Terminaron "${task.title}" — confirma para cerrarla`,
          task.title, { task_id: taskId, awaiting_confirmation: true }, 'task_awaiting_confirmation');
      }
      break;
    }
    case 'task.completed': {
      // Que la terminen del otro lado NO la cierra si la tarea pide
      // confirmación: pasa a 'awaiting_confirmation' y la cierra quien la pidió,
      // igual que cuando la termina un responsable de aquí.
      //
      // Iba directo a 'completed' e ignoraba `requiere_confirmacion`. Juan
      // levantó la 698, Rino la marcó terminada y la tarea se cerró sola sin
      // preguntarle: "se me cerró sola y no me pidió confirmación para cerrar",
      // y encima el problema seguía sin resolverse. El sincronizado se estaba
      // saltando la regla que respeta nuestro propio flujo.
      //
      // Si quien la creó es quien la terminó, o si no pide confirmación, se
      // cierra de una como antes.
      const pideConfirmacion = task.requiere_confirmacion !== false;
      const creatorId = Number(task.created_by) || 0;
      const laTerminoSuCreador = creatorId > 0 && Number(actorId) === creatorId;
      const aEspera = pideConfirmacion && creatorId > 0 && !laTerminoSuCreador
                      && String(task.status || '') !== 'awaiting_confirmation';

      if (aEspera) {
        await pool.query(
          `UPDATE tasks SET status='awaiting_confirmation', updated_at=NOW() WHERE id=$1`, [taskId]);
        await logActivity(taskId, actorId, 'awaiting_confirmation', { via: 'sync' });
        await notify(creatorId, '🔔 Terminaron una tarea tuya',
          `"${task.title}" se marcó como terminada en Grupo Rino. Revísala y confírmala si ya quedó.`,
          { task_id: taskId }, 'task_completed');
        break;
      }

      const dc = await doneColId();
      await pool.query(
        `UPDATE tasks SET status='completed', completed_at=NOW(), ${dc ? `column_id=${Number(dc)},` : ''} updated_at=NOW() WHERE id=$1`, [taskId]);
      await logActivity(taskId, actorId, 'completed', { via: 'sync' });
      await notifyStakeholders(`✅ Completaron "${task.title}"`, task.title, 'task_completed');
      break;
    }
    case 'task.reopened': {
      const fc = await firstColId();
      await pool.query(
        `UPDATE tasks SET status='open', started_at=NULL, completed_at=NULL, commitment_date=NULL, ${fc ? `column_id=${Number(fc)},` : ''} updated_at=NOW() WHERE id=$1`, [taskId]);
      await logActivity(taskId, actorId, 'reopened', { via: 'sync' });
      break;
    }
    // Adjunto que ellos suben: se descarga a nuestro S3 y queda como adjunto
    // normal de la tarea. Si no se puede bajar (host no permitido, enlace
    // caído), al menos queda el enlace en el hilo en vez de perderse.
    case 'task.attachment_added': {
      const a = opts.body || {};
      const nombre = String(a.file_name || 'archivo').trim();
      const enlace = String(a.download_url || a.url || '').trim();
      if (!enlace) return { ok: false, error: 'Falta la URL del adjunto' };
      const guardado = await ingestExternalAttachment(taskId, enlace, nombre, actorId);
      await pool.query(
        `INSERT INTO task_comments (task_id, author_id, body, mentions, attachment_url)
         VALUES ($1,$2,$3,'[]'::jsonb,$4)`,
        [taskId, actorId, `📎 ${nombre}`, guardado ? null : enlace]);
      await logActivity(taskId, actorId, 'attachment_added', { file_name: nombre, via: 'sync', descargado: !!guardado });
      break;
    }
    case 'task.comment_added': {
      const body = String(opts.body?.body || '').trim();
      // El adjunto no siempre viene en `attachment_url`. Grupo Rino mandó el
      // comprobante de un depósito de $400,000 con `attachment_url` en null y
      // el archivo en otro campo, así que la foto se ignoró en silencio y la
      // tarea quedó sin comprobante (tarea 698). Se aceptan los nombres que
      // usan de su lado en vez de exigir uno solo.
      const b = opts.body || {};
      const adjunto = String(
        b.attachment_url || b.image_url || b.attachment_download_url ||
        b.download_url || b.attachment_path || b.file_url || ''
      ).trim();
      if (!body && !adjunto) return { ok: false, error: 'Comentario vacío' };
      // Si el comentario trae imagen, se baja igual que un adjunto suelto: antes
      // se ignoraba el campo y la foto se quedaba de su lado.
      let urlComentario: string | null = null;
      if (adjunto) {
        const nombreAdj = String(b.file_name || b.attachment_name || 'comprobante').trim() || 'comprobante';
        const g = await ingestExternalAttachment(taskId, adjunto, nombreAdj, actorId);
        if (!g) urlComentario = adjunto;
      }
      await pool.query(
        `INSERT INTO task_comments (task_id, author_id, body, mentions, attachment_url) VALUES ($1,$2,$3,'[]'::jsonb,$4)`,
        [taskId, actorId, body || '📎 imagen', urlComentario]);
      await logActivity(taskId, actorId, 'comment', { via: 'sync' });
      if (String(task.status) === 'awaiting_confirmation') {
        const fc = await firstColId();
        await pool.query(
          `UPDATE tasks SET status='open', started_at=NULL, commitment_date=NULL, ${fc ? `column_id=${Number(fc)},` : ''} updated_at=NOW() WHERE id=$1`, [taskId]);
        await logActivity(taskId, actorId, 'reopened', { reason: 'comment', via: 'sync' });
      }
      break;
    }
    default:
      return { ok: false, error: `Evento no soportado: ${event}` };
  }
  return { ok: true };
}
