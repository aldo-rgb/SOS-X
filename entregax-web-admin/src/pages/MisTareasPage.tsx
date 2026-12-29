// ============================================================
// MisTareasPage — "Mis Tareas" para TODOS los empleados.
// Muestra las tareas asignadas al usuario (de cualquier tablero) y permite
// crear tareas personales y asignarlas a usuarios específicos.
// Vistas: Lista y Matriz Eisenhower.
// ============================================================
import { useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';
import {
  Box, Typography, Button, IconButton, Chip, Dialog, DialogTitle, DialogContent,
  DialogActions, TextField, MenuItem, Menu, Select, FormControl, InputLabel, CircularProgress,
  Avatar, Divider, Checkbox, Snackbar, Alert, LinearProgress, ToggleButton, ToggleButtonGroup, Tooltip,
  Autocomplete, Paper, InputAdornment, Accordion, AccordionSummary, AccordionDetails,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import RefreshIcon from '@mui/icons-material/Refresh';
import ReplayIcon from '@mui/icons-material/Replay';
import CloseIcon from '@mui/icons-material/Close';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import SendIcon from '@mui/icons-material/Send';
import AlternateEmailIcon from '@mui/icons-material/AlternateEmail';
import ChecklistIcon from '@mui/icons-material/Checklist';
import ViewListIcon from '@mui/icons-material/ViewList';
import GridViewIcon from '@mui/icons-material/GridView';
import GroupsIcon from '@mui/icons-material/Groups';
import AccessTimeIcon from '@mui/icons-material/AccessTime';
import ScheduleIcon from '@mui/icons-material/Schedule';
import EditIcon from '@mui/icons-material/Edit';
import DeleteIcon from '@mui/icons-material/Delete';
import CheckIcon from '@mui/icons-material/Check';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import SearchIcon from '@mui/icons-material/Search';
import ReplyIcon from '@mui/icons-material/Reply';
import ComentarioAdjunto from '../components/ComentarioAdjunto';
import VideosAdjuntos from '../components/VideosAdjuntos';
import { useSoltarArchivos, estiloZonaSoltar } from '../hooks/useSoltarArchivos';

const API_URL = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : 'http://localhost:3001/api';
const getToken = () => localStorage.getItem('token') || '';
const H = () => ({ headers: { Authorization: `Bearer ${getToken()}` } });
const ME = (() => { try { return JSON.parse(localStorage.getItem('user') || '{}'); } catch { return {}; } })();
const MY_ID = Number(ME?.id) || 0;
// La vista de Equipo enseña el trabajo de TODA la empresa: prospectos, tickets
// y tareas de cualquiera. Es información de mando, así que se limita a
// Dirección y administración. Lo destapó una cuenta de mostrador —el operador
// de TCG, que es un tercero— viendo el tablero completo.
const ROLES_CON_EQUIPO = ['super_admin', 'admin', 'director'];
const PUEDE_VER_EQUIPO = ROLES_CON_EQUIPO.includes(String(ME?.role || '').toLowerCase());

// Cuando una tarea queda "en espera de confirmación" deja de ser trabajo del
// responsable y pasa a serlo de quien la asignó: le toca revisarla y cerrarla.
// La etiqueta lo dice para que no se lea como "ya no es mía".
const esperaMiConfirmacion = (t: any): boolean =>
  t?.status === 'awaiting_confirmation' && Number(t?.created_by) === MY_ID;
// ¿Me toca a MÍ? Abierta y soy responsable, o en espera y la asigné yo. Es la
// misma regla de la app (esPendienteDeMi). Los números de la matriz contaban
// cada tarjeta del cuadrante, y así las que esperan confirmación de otra
// persona sumaban como urgentes de quien ya las terminó: 9 donde tocaban 2.
// En espera también te toca si te contestaron y no has respondido
// (espera_tu_respuesta, calculado en /tasks/mine).
const esPendienteDeMi = (t: any): boolean =>
  t?.status === 'awaiting_confirmation' ? (Number(t?.created_by) === MY_ID || t?.espera_tu_respuesta === true)
  : t?.status === 'open' ? Number(t?.assignee_id) === MY_ID
  : false;
const etiquetaEspera = (t: any, larga = false): string =>
  esperaMiConfirmacion(t)
    ? (larga ? '⏳ Esperando TU confirmación' : '⏳ Esperando tu confirmación')
    : (larga ? '⏳ En espera de confirmación' : '⏳ En espera');
// Alias de visualización en la sección de Tareas: Aldo Campos (Super Admin) se
// muestra como "Sistemas".
const displayTaskName = (name?: string | null): string => (String(name || '').trim() === 'Aldo Campos' ? 'Sistemas' : String(name || ''));

const RECUR_LABEL: Record<string, string> = { none: 'Una vez', daily: 'Diaria', weekly: 'Semanal', monthly: 'Mensual', monthly_weekday: 'Mensual (día de semana)', yearly: 'Anual' };
const ORDINAL_LABEL: Record<number, string> = { 1: 'Primer', 2: 'Segundo', 3: 'Tercer', 4: 'Cuarto', [-1]: 'Último' };
const WEEKDAY_LABEL = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const schedLabel = (s: any): string => s.recurrence === 'monthly_weekday' && s.recur_ordinal != null
  ? `${ORDINAL_LABEL[s.recur_ordinal] || ''} ${WEEKDAY_LABEL[s.recur_weekday] || ''} del mes`.trim()
  : (RECUR_LABEL[s.recurrence] || 'Una vez');

// Adjuntos: fotos + documentos (PDF, Excel, Word, CSV, texto).
const ACCEPT_FILES = [
  // Imágenes
  'image/*',
  // PDF
  '.pdf', 'application/pdf',
  // Word
  '.doc', '.docx',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  // Excel
  '.xls', '.xlsx', '.csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  // PowerPoint
  '.ppt', '.pptx',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  // Texto plano / RTF
  '.txt', '.rtf',
  'text/plain',
  'application/rtf',
].join(',');
const isImg = (name?: string): boolean => /\.(jpe?g|png|gif|webp|heic|heif|bmp)$/i.test(String(name || ''));
const fileIcon = (name?: string): string => {
  const n = String(name || '').toLowerCase();
  if (/\.pdf$/.test(n)) return '📄';
  if (/\.(xls|xlsx|csv)$/.test(n)) return '📊';
  if (/\.(doc|docx)$/.test(n)) return '📝';
  return '📎';
};

const EIS: Record<string, { label: string; short: string; color: string; bg: string }> = {
  fuego:    { label: '🔥 Urgente e importante',       short: '🔥 Urgente',           color: '#C0392B', bg: '#F9E5E2' },
  estrella: { label: '⭐ Importante y no urgente',    short: '⭐ Importante',         color: '#2E7D46', bg: '#E4F1E8' },
  delegar:  { label: '🔄 Urgente y no importante',    short: '🔄 Atención', color: '#B07206', bg: '#F7ECD5' },
  eliminar: { label: '🗑️ No importante y no urgente', short: '🗑️ Algún día',         color: '#5A6472', bg: '#ECEEF0' },
};
const QUADRANTS: Array<{ key: string; title: string; color: string; bg: string }> = [
  { key: 'fuego',    title: 'Importante y urgente',       color: '#C0392B', bg: '#FCEDEA' },
  { key: 'estrella', title: 'Importante y no urgente',    color: '#2E7D46', bg: '#ECF6EF' },
  { key: 'delegar',  title: 'Urgente y no importante',    color: '#B07206', bg: '#FAF3E4' },
  { key: 'eliminar', title: 'No importante y no urgente', color: '#5A6472', bg: '#F1F3F5' },
];

// Prioridades ofrecidas al CREAR una tarea nueva. Se acotan a las dos que la
// operación usa de verdad; 'delegar' y 'eliminar' siguen existiendo en EIS y en
// la matriz para pintar las tareas que ya las tienen, y para editarlas.
const EIS_ALTA = ['fuego', 'estrella'] as const;
// Compromiso de atención que se muestra junto a la prioridad AL CREAR, para que
// quien la captura sepa qué está pidiendo. No se toca EIS: ese label también
// pinta los chips de las tarjetas y ahí sería ruido.
const EIS_ALTA_NOTA: Record<string, string> = { fuego: '24 hrs' };
const fmtDur = (ms: number): string => {
  if (!isFinite(ms) || ms < 0) return '—';
  const min = Math.floor(ms / 60000);
  if (min < 1) return '<1m'; if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60), mm = min % 60;
  if (h < 24) return `${h}h ${mm}m`;
  const d = Math.floor(h / 24), hh = h % 24; return `${d}d ${hh}h`;
};

// Paleta de colores para autores de comentarios (estilo WhatsApp). Cada usuario
// obtiene un color estable a partir de su id — así en un hilo con varios
// participantes no se confunden entre sí (antes salían todos en morado).
const AUTHOR_COLOR_PALETTE = [
  '#1976D2', '#7B1FA2', '#2E7D32', '#EF6C00', '#C2185B',
  '#00838F', '#5D4037', '#455A64', '#AD1457', '#0288D1',
  '#388E3C', '#F57C00', '#5E35B1', '#00695C', '#BF360C',
];
const authorColor = (id?: number | string | null, name?: string | null): string => {
  const key = String(id ?? name ?? '').trim();
  if (!key) return AUTHOR_COLOR_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return AUTHOR_COLOR_PALETTE[hash % AUTHOR_COLOR_PALETTE.length];
};
// Milisegundos HÁBILES entre dos momentos: solo cuenta el horario laboral
// 10:30–18:30 (hora de México, UTC−6 fijo) de lunes a viernes. No cuenta
// noches ni fines de semana. Se usa para el "tiempo en curso" de las tareas.
const MX_OFFSET_MS = 6 * 3600 * 1000; // México sin horario de verano (UTC−6)
const BIZ_START_MS = (10 * 60 + 30) * 60000; // 10:30
const BIZ_END_MS = (18 * 60 + 30) * 60000;   // 18:30
const businessMs = (startMs: number, endMs: number): number => {
  if (!isFinite(startMs) || !isFinite(endMs) || endMs <= startMs) return 0;
  // Desplazar a "hora local MX" para usar métodos UTC como si fueran locales.
  const s = startMs - MX_OFFSET_MS;
  const e = endMs - MX_OFFSET_MS;
  const first = new Date(s);
  let day = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate());
  let total = 0;
  for (; day <= e; day += 86400000) {
    const dow = new Date(day).getUTCDay(); // 0=dom … 6=sáb
    if (dow === 0 || dow === 6) continue;
    const winStart = day + BIZ_START_MS;
    const winEnd = day + BIZ_END_MS;
    const ov = Math.min(e, winEnd) - Math.max(s, winStart);
    if (ov > 0) total += ov;
  }
  return total;
};
const taskTime = (t: any) => {
  if (!t?.created_at) return null;
  const start = new Date(t.created_at).getTime();
  // En espera de confirmación el reloj se CONGELA (en el momento en que se mandó
  // a espera = updated_at). Se reanuda si un comentario la regresa a pendientes.
  const awaiting = t.status === 'awaiting_confirmation';
  const end = t.completed_at ? new Date(t.completed_at).getTime()
    : (awaiting && t.updated_at ? new Date(t.updated_at).getTime() : Date.now());
  return { done: !!t.completed_at, paused: awaiting, ms: businessMs(start, end) };
};
const ACT_LABEL: Record<string, string> = {
  created: '📌 Creó la tarea', assigned: '👤 Reasignó la tarea', moved: '➡️ Movió de columna',
  started: '▶️ Puso en proceso', completed: '✅ Completó la tarea', forced_close: '🔓 Forzó el cierre', reopened: '↩️ Reabrió la tarea',
  comment: '💬 Comentó', subtask_done: '☑️ Palomeó una subtarea', subtask_undone: '⬜ Despalomeó una subtarea',
  attachment_added: '📷 Agregó una foto',
  // Estas seis salían crudas, en inglés y con guiones bajos, en el historial
  // que lee el equipo: 448 renglones diciendo "participants_updated".
  participants_updated: '👥 Cambió los involucrados',
  awaiting_confirmation: '⏳ Terminó y espera confirmación',
  confirmed: '✅ Confirmó el cierre',
  moved_board: '🗂️ Cambió de categoría',
  reverted_to_pending: '↩️ Regresó a pendientes',
  cancelled: '🚫 Canceló la tarea',
};
const actLabel = (a: any): string => ACT_LABEL[a.action] || a.action;

// Folio de ticket de soporte (TKT-2026-1919, TKT-ACQ-123-456, …). Se usa para
// convertir en hipervínculo la referencia dentro del título/descripción de las
// tareas que nacen de "Reportar error" (su título arranca con el folio).
const TICKET_FOLIO_RE = /TKT-[A-Za-z0-9]+-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g;
const openTicketByFolio = (folio: string) => {
  // Navega al Centro de Soporte y abre el ticket (App.tsx escucha este evento).
  window.dispatchEvent(new CustomEvent('branch-manager-quick-nav', {
    detail: { action: 'service_tickets', ticketFolio: folio },
  }));
};
// Renderiza `text` dejando los folios TKT-… como enlaces al ticket.
const LinkifyTickets = ({ text, onNavigate }: { text?: string | null; onNavigate?: () => void }) => {
  const src = String(text || '');
  const parts: any[] = [];
  const re = new RegExp(TICKET_FOLIO_RE.source, 'g');
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) parts.push(src.slice(last, m.index));
    const folio = m[0];
    parts.push(
      <Box component="span" key={`${m.index}-${folio}`} role="link" tabIndex={0}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); openTicketByFolio(folio); onNavigate?.(); }}
        sx={{ color: '#D6521C', fontWeight: 800, textDecoration: 'underline', cursor: 'pointer', '&:hover': { color: '#B23F12' } }}>
        {folio}
      </Box>
    );
    last = m.index + folio.length;
  }
  if (last < src.length) parts.push(src.slice(last));
  return <>{parts}</>;
};

interface Task {
  id: number; title: string; description?: string; eisenhower: string; status: string;
  started_at?: string; updated_at?: string;
  due_at?: string; created_at?: string; completed_at?: string; assignee_name?: string; assignee_id?: number; board_id?: number;
  board_name?: string; board_key?: string; column_name?: string; subtasks_total?: number; subtasks_done?: number; overdue?: boolean;
  participants_count?: number; participant_names?: string[] | null; unread_count?: number; mention_count?: number;
  assignee_photo?: string | null; participant_avatars?: Array<{ name: string; photo?: string | null }> | null;
  created_by?: number; created_by_name?: string;
  stalled?: boolean;
}
interface UserOpt { id: number; full_name: string; role?: string; avg_resolution_seconds?: number | null; profile_photo_url?: string | null; }
// Iniciales para avatares (fallback cuando no hay foto). Módulo-scope: usable en InvolvedPicker.
const initials = (n?: string) => (n || '?').split(' ').map(x => x[0]).slice(0, 2).join('').toUpperCase();
const avgLabel = (u: UserOpt): string => {
  const s = u.avg_resolution_seconds != null ? Number(u.avg_resolution_seconds) : null;
  return s && s > 0 ? `⏱ ${fmtDur(s * 1000)} prom.` : '⏱ sin datos';
};
// Etiqueta legible del tipo de usuario (para agrupar el buscador).
const ROLE_LABEL: Record<string, string> = {
  super_admin: 'Administración', admin: 'Administración', director: 'Dirección', finanzas: 'Finanzas',
  accountant: 'Contabilidad', abogado: 'Legal', branch_manager: 'Operación CEDIS', operaciones: 'Operaciones',
  warehouse_ops: 'Bodega', counter_staff: 'Mostrador', customer_service: 'Servicio a cliente',
  soporte_tecnico: 'Soporte técnico', advisor: 'Asesores', sub_advisor: 'Sub-asesores',
  repartidor: 'Repartidores', monitoreo: 'Monitoreo',
  external_partner: 'Grupo Rino', // usuarios sincronizados desde la app de Grupo Rino
};
const roleGroup = (r?: string): string => ROLE_LABEL[String(r || '')] || (r ? r : 'Otros');
// Orden de grupos en el selector de involucrados (los no listados van al final).
const GROUP_ORDER = ['Administración', 'Dirección', 'Servicio a cliente', 'Operación CEDIS', 'Contabilidad', 'Grupo Rino', 'Bodega', 'Monitoreo', 'Repartidores', 'Mostrador'];
const groupRank = (g: string): number => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? GROUP_ORDER.length : i; };
// Grupos que NO se muestran en el selector de involucrados.
const HIDDEN_GROUPS = new Set<string>(['Legal']);
const isPickableGroup = (r?: string): boolean => !HIDDEN_GROUPS.has(roleGroup(r));

// Selector reutilizable de "Involucrados" (buscador agrupado por tipo).
// `fixedId` = usuario que SIEMPRE queda incluido (por defecto el usuario actual;
// al editar, el creador de la tarea). `fixedLabel` = etiqueta del chip fijo.
function InvolvedPicker({ users, involvedIds, setInvolvedIds, fixedId = MY_ID, fixedLabel = 'Yo', frequent = [] }: {
  users: UserOpt[]; involvedIds: number[]; setInvolvedIds: (v: number[]) => void; fixedId?: number; fixedLabel?: string; frequent?: number[];
}) {
  // Usuarios elegibles: excluye el fijo y los grupos ocultos (Legal).
  const pickable = (u: UserOpt) => u.id !== fixedId && isPickableGroup(u.role);
  // Grupos presentes, en el orden definido (GROUP_ORDER; el resto al final por nombre).
  const groups = Array.from(new Set(users.filter(pickable).map(u => roleGroup(u.role))))
    .sort((a, b) => groupRank(a) - groupRank(b) || a.localeCompare(b));
  const [groupsAnchor, setGroupsAnchor] = useState<null | HTMLElement>(null);
  const addGroup = (group: string) => {
    const ids = users
      .filter(u => pickable(u) && (group === '__ALL__' || roleGroup(u.role) === group))
      .map(u => u.id);
    setInvolvedIds(Array.from(new Set([...involvedIds, ...(fixedId ? [fixedId] : []), ...ids])));
    setGroupsAnchor(null);
  };
  const toggleUser = (id: number) => {
    const has = involvedIds.includes(id);
    const next = has ? involvedIds.filter(x => x !== id) : [...involvedIds, id];
    setInvolvedIds(Array.from(new Set([...(fixedId ? [fixedId] : []), ...next])));
  };
  // Usuarios frecuentes (a quién asigno más): botones rápidos. Solo los que existen
  // en la lista de asignables y no son el usuario fijo.
  const freqUsers = frequent
    .map(id => users.find(u => u.id === id))
    .filter((u): u is UserOpt => !!u && u.id !== fixedId)
    .slice(0, 8);
  return (
    <Box sx={{ mt: 1.5 }}>
      <Autocomplete
        multiple size="small" disableCloseOnSelect
        options={[...users].filter(pickable)
          .sort((a, b) => groupRank(roleGroup(a.role)) - groupRank(roleGroup(b.role)) || roleGroup(a.role).localeCompare(roleGroup(b.role)) || a.full_name.localeCompare(b.full_name))}
        value={users.filter(u => u.id !== fixedId && involvedIds.includes(u.id))}
        onChange={(_, val) => setInvolvedIds([...(fixedId ? [fixedId] : []), ...val.map(u => u.id)])}
        groupBy={(u) => roleGroup(u.role)}
        getOptionLabel={(u) => u.full_name}
        isOptionEqualToValue={(a, b) => a.id === b.id}
        filterOptions={(opts, { inputValue }) => {
          const q = inputValue.trim().toLowerCase();
          return q ? opts.filter(u => u.full_name.toLowerCase().includes(q) || roleGroup(u.role).toLowerCase().includes(q)) : opts;
        }}
        renderOption={(props, u) => (
          <li {...props} key={u.id}>
            <Checkbox size="small" checked={involvedIds.includes(u.id)} sx={{ mr: 1, p: 0.5 }} />
            <Avatar src={u.profile_photo_url || undefined} sx={{ width: 26, height: 26, fontSize: 11, mr: 1, bgcolor: '#5E35B1' }}>{initials(u.full_name)}</Avatar>
            <Box>
              <Typography variant="body2">{u.full_name}</Typography>
              <Typography variant="caption" color="text.secondary">{avgLabel(u)}</Typography>
            </Box>
          </li>
        )}
        renderTags={(value, getTagProps) => [
          <Chip key="me" label={fixedLabel} size="small" sx={{ bgcolor: '#EDE7F6', color: '#5E35B1', fontWeight: 700 }} />,
          ...value.map((u, i) => { const { key, ...tp } = getTagProps({ index: i }) as any; return <Chip key={u.id} {...tp} label={u.full_name} size="small" />; }),
        ]}
        renderInput={(params) => <TextField {...params} label="Involucrados" placeholder="Buscar por nombre o tipo…" />}
      />
      {/* Menú desplegable "Grupos" + usuarios frecuentes */}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 1, alignItems: 'center' }}>
        <Button size="small" variant="outlined" endIcon={<ArrowDropDownIcon />}
          onClick={(e) => setGroupsAnchor(e.currentTarget)}
          sx={{ textTransform: 'none', fontWeight: 700, color: '#D6521C', borderColor: '#F0B79A', bgcolor: '#FFF3EC' }}>
          👥 Grupos
        </Button>
        <Menu anchorEl={groupsAnchor} open={!!groupsAnchor} onClose={() => setGroupsAnchor(null)}>
          <MenuItem onClick={() => addGroup('__ALL__')} sx={{ fontWeight: 700, color: '#D6521C' }}>
            👥 Todos los empleados
          </MenuItem>
          <Divider />
          {groups.map(g => (
            <MenuItem key={g} onClick={() => addGroup(g)}>+ {g}</MenuItem>
          ))}
        </Menu>
        {/* Usuarios frecuentes: botón rápido para agregar/quitar */}
        {freqUsers.map(u => {
          const on = involvedIds.includes(u.id);
          return (
            <Chip key={u.id} size="small" label={u.full_name}
              avatar={<Avatar src={u.profile_photo_url || undefined}>{initials(u.full_name)}</Avatar>}
              onClick={() => toggleUser(u.id)}
              variant={on ? 'filled' : 'outlined'}
              sx={on
                ? { bgcolor: '#EDE7F6', color: '#5E35B1', fontWeight: 700 }
                : { fontWeight: 600, borderColor: '#ddd' }} />
          );
        })}
      </Box>
    </Box>
  );
}

export default function MisTareasPage() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [eventDetail, setEventDetail] = useState<any | null>(null);
  const [users, setUsers] = useState<UserOpt[]>([]);
  const [frequent, setFrequent] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<'list' | 'matrix' | 'team'>('list');
  // Vista de equipo: TODAS las tareas (grid compacto con avance/status/involucrados).
  const [teamTasks, setTeamTasks] = useState<Task[]>([]);
  // Filtro por estado en la vista de equipo. Los contadores ya estaban ahi pero
  // eran solo informativos: se ve "Detenidas: 2" y no habia forma de ver cuales.
  // null = sin filtro; volver a hacer click en el mismo chip lo quita.
  const [teamEstado, setTeamEstado] = useState<string | null>(null);
  const [teamShowDone, setTeamShowDone] = useState(false);
  const [teamLoading, setTeamLoading] = useState(false);
  // Vista global (todas en las que estoy involucrado) vs solo mis tareas
  // (responsable, con comentarios sin leer, o esperando mi confirmación).
  const [globalView, setGlobalView] = useState(false);
  const [showDone, setShowDone] = useState(false);
  // Ya no se consulta el puesto del organigrama. Servia para decidir si a un
  // asesor le tocaba poder involucrar gente —solo el Gerente de Ventas— y con
  // eso se le escondia el selector al resto. Ahora el alta muestra todo a
  // todos, asi que sobraba el estado, el efecto y una llamada HTTP en cada
  // carga (tarea 875).
  // "Ocultar en espera": apagado por omisión, así que al entrar se ven TODAS,
  // incluidas las que esperan la confirmación de otra persona. Quien no las
  // quiera ver las apaga; antes era al revés y había que descubrir el botón
  // para encontrar tareas que creías perdidas (tarea 670). Las que esperan TU
  // confirmación nunca se ocultan —son trabajo tuyo—, ni las que traen
  // comentarios sin leer.
  const [hideEspera, setHideEspera] = useState(false);
  // Tareas personales ocultas en horario laboral (10am–7pm); toggle apagado por
  // default cada vez que se entra a la pantalla (no se persiste).
  const [showPersonal, setShowPersonal] = useState(false);
  // Filtro por categoría (tablero). 'all' = todas.
  const [catFilter, setCatFilter] = useState<number | 'all'>('all');
  // 🔍 Bandeja de búsqueda de texto: filtra por título, descripción, categoría,
  // responsable, involucrados o id (T-XXX). Se normaliza sin acentos para
  // que "cotizacion" encuentre "cotización", etc.
  const [searchText, setSearchText] = useState('');
  // Se consulta al servidor con retraso para no pegarle en cada tecla.
  const [debouncedQ, setDebouncedQ] = useState('');
  const [snack, setSnack] = useState<{ open: boolean; msg: string; sev: 'success' | 'error' }>({ open: false, msg: '', sev: 'success' });
  const notify = (msg: string, sev: 'success' | 'error' = 'success') => setSnack({ open: true, msg, sev });

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState<any>({ title: '', description: '', eisenhower: '', due_at: '' });
  const [creating, setCreating] = useState(false); // anti doble-envío
  const [involvedIds, setInvolvedIds] = useState<number[]>(MY_ID ? [MY_ID] : []);
  // Responsable principal de la nueva tarea. Se pide OBLIGATORIO cuando el
  // creador involucra a alguien más (además de sí mismo). Debe ser uno de los
  // involucrados. 0 = sin elegir.
  const [newAssigneeId, setNewAssigneeId] = useState<number>(0);
  const [newPhotos, setNewPhotos] = useState<File[]>([]);
  // Soltar archivos sobre la caja de adjuntos de la nueva tarea (tarea 516).
  const { arrastrando: arrastrandoNueva, props: propsSoltarNueva } = useSoltarArchivos(
    (archivos) => setNewPhotos(prev => [...prev, ...archivos])
  );
  const [detailId, setDetailId] = useState<number | null>(null);
  const [categories, setCategories] = useState<Array<{ id: number; name: string; board_key?: string; sections?: Array<{ id: number; name: string }> }>>([]);
  const [catId, setCatId] = useState<number | ''>(''); // '' = sin elegir (obligatorio); 0 = Personal
  const [catSection, setCatSection] = useState<number | ''>(''); // subsección elegida
  const [newSubtasks, setNewSubtasks] = useState<string[]>([]); // checklist al crear
  const [subInput, setSubInput] = useState('');

  // Auto-limpia el responsable si ya no está entre los involucrados (p. ej. lo
  // quitó del picker). Auto-selecciona al primer involucrado distinto de "yo"
  // apenas aparece uno para no obligar al usuario a un clic extra — pero el
  // creador sigue teniendo que confirmarlo o cambiarlo antes de enviar.
  useEffect(() => {
    const others = involvedIds.filter(id => id && id !== MY_ID);
    if (newAssigneeId && !involvedIds.includes(newAssigneeId)) setNewAssigneeId(0);
    else if (!newAssigneeId && others.length > 0) setNewAssigneeId(others[0]);
    else if (others.length === 0 && newAssigneeId !== 0) setNewAssigneeId(0);
  }, [involvedIds, newAssigneeId]);

  // Vista de equipo: cargar TODAS las tareas al activarla o cambiar el toggle de terminadas.
  useEffect(() => {
    if (view !== 'team') return;
    setTeamLoading(true);
    axios.get(`${API_URL}/tasks/team${teamShowDone ? '?all=true' : ''}`, H())
      .then(r => setTeamTasks(r.data?.tasks || []))
      .catch(() => setTeamTasks([]))
      .finally(() => setTeamLoading(false));
  }, [view, teamShowDone]);

  // Programar tareas (futuras / recurrentes).
  const [schedOpen, setSchedOpen] = useState(false);
  const [schedForm, setSchedForm] = useState<any>({ title: '', description: '', eisenhower: 'estrella', first_run_at: '', recurrence: 'none' });
  const [schedInvolved, setSchedInvolved] = useState<number[]>(MY_ID ? [MY_ID] : []);
  // Responsable de las tareas que genere la programación. Obligatorio cuando se
  // involucra a alguien más que el creador. 0 = sin elegir.
  const [schedAssignee, setSchedAssignee] = useState<number>(0);
  const [schedules, setSchedules] = useState<any[]>([]);

  // Mismo comportamiento que en "Nueva tarea": autoselecciona al primer
  // involucrado distinto de "yo" y se limpia si lo quitan del picker.
  useEffect(() => {
    const others = schedInvolved.filter(id => id && id !== MY_ID);
    if (schedAssignee && !schedInvolved.includes(schedAssignee)) setSchedAssignee(0);
    else if (!schedAssignee && others.length > 0) setSchedAssignee(others[0]);
    else if (others.length === 0 && schedAssignee !== 0) setSchedAssignee(0);
  }, [schedInvolved, schedAssignee]);

  const load = useCallback(async () => {
    try {
      // Traemos SIEMPRE todas (all=true) para que la búsqueda pueda encontrar
      // completadas aunque "Ver completadas" esté apagado. En la vista normal
      // filtramos las 'completed' del lado cliente cuando showDone=false.
      //
      // Al buscar se manda ?q=: el backend amplía el alcance —todas las del
      // equipo si eres super admin, las propias para el resto— porque el pool
      // local solo tiene las tuyas y una tarea de otro nunca aparecería.
      const qs = debouncedQ ? `?q=${encodeURIComponent(debouncedQ)}` : '?all=true';
      const r = await axios.get(`${API_URL}/tasks/mine${qs}`, H());
      setTasks(r.data?.tasks || []);
      setEvents(r.data?.events || []);
    } catch { notify('No se pudieron cargar las tareas', 'error'); }
    finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQ]);
  useEffect(() => { load(); }, [load]);

  // Rebote del buscador: al escribir se vuelve a consultar con ?q=, que es lo
  // que amplía el alcance más allá del pool local.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(searchText.trim()), 350);
    return () => clearTimeout(t);
  }, [searchText]);

  // Drag & drop en la Matriz Eisenhower: arrastrar una tarjeta a otro cuadrante
  // cambia su prioridad (eisenhower). Actualización optimista para respuesta inmediata.
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const moveTaskToQuadrant = async (taskId: number, eis: string) => {
    const cur = tasks.find(t => t.id === taskId);
    if (!cur || cur.eisenhower === eis) return;
    setTasks(prev => prev.map(t => t.id === taskId ? { ...t, eisenhower: eis } : t));
    try { await axios.put(`${API_URL}/tasks/${taskId}`, { eisenhower: eis }, H()); }
    catch { notify('No se pudo mover la tarea', 'error'); load(); }
  };

  // Abrir una tarea específica al llegar desde una notificación:
  //  • localStorage 'pending_open_task_id' → recién montado (venías de otra sección).
  //  • evento 'open-task-detail' → ya estabas en Mis Tareas.
  useEffect(() => {
    const pending = localStorage.getItem('pending_open_task_id');
    if (pending) { setDetailId(parseInt(pending)); localStorage.removeItem('pending_open_task_id'); }
    const h = (e: Event) => {
      const id = (e as CustomEvent<{ taskId: number }>).detail?.taskId;
      if (id) setDetailId(id);
    };
    window.addEventListener('open-task-detail', h as EventListener);
    return () => window.removeEventListener('open-task-detail', h as EventListener);
  }, []);
  useEffect(() => {
    axios.get(`${API_URL}/tasks/assignable-users`, H())
      .then(r => { setUsers(r.data?.users || []); setFrequent(r.data?.frequent || []); }).catch(() => {});
    axios.get(`${API_URL}/tasks/categories`, H())
      .then(r => {
        // Excluye el tablero personal: se representa como "Sin categoría".
        const cats = (r.data?.categories || []).filter((c: any) => c.board_key !== 'personales');
        setCategories(cats);
      }).catch(() => {});
  }, []);

  const createTask = async () => {
    if (!form.title.trim()) return notify('El título es obligatorio', 'error');
    if (catId === '' || catId === null || catId === undefined) return notify('Selecciona una categoría', 'error');
    if (!form.eisenhower) return notify('Selecciona la prioridad', 'error');
    if (!form.due_at) return notify('Selecciona la fecha deseada', 'error');
    // Si el creador involucró a alguien más (aparte de "yo"), el responsable
    // es obligatorio y tiene que ser uno de los involucrados.
    const others = involvedIds.filter(id => id && id !== MY_ID);
    if (others.length > 0) {
      if (!newAssigneeId) return notify('Selecciona un responsable para la tarea', 'error');
      if (!involvedIds.includes(newAssigneeId)) return notify('El responsable debe estar entre los involucrados', 'error');
    }
    if (creating) return; // anti doble-click
    setCreating(true);
    try {
      const res = await axios.post(`${API_URL}/tasks/personal`, {
        title: form.title.trim(), description: form.description || null,
        eisenhower: form.eisenhower, involved_ids: involvedIds, due_at: form.due_at || null,
        board_id: catId || null, // 0/'' = Sin categoría → Tareas Personales
        section_id: catSection || null,
        subtasks: newSubtasks.filter(s => s.trim()).map(body => ({ body: body.trim() })),
        // Solo mandamos assignee_id cuando aplicó el picker (evita que el
        // backend sobreescriba su default cuando la tarea es 100% personal).
        ...(others.length > 0 && newAssigneeId ? { assignee_id: newAssigneeId } : {}),
      }, H());
      const newId = res.data?.task?.id;
      if (newId && newPhotos.length) {
        for (const f of newPhotos) {
          const fd = new FormData(); fd.append('photo', f);
          try { await axios.post(`${API_URL}/tasks/${newId}/attachments`, fd, { headers: { ...H().headers, 'Content-Type': 'multipart/form-data' } }); } catch { /* continúa */ }
        }
      }
      setCreateOpen(false);
      setForm({ title: '', description: '', eisenhower: '', due_at: '' });
      setCatId(''); setCatSection('');
      setInvolvedIds(MY_ID ? [MY_ID] : []); setNewAssigneeId(0); setNewPhotos([]);
      setNewSubtasks([]); setSubInput('');
      notify('Tarea creada');
      load();
    } catch (e: any) { notify(e?.response?.data?.error || 'Error al crear', 'error'); }
    finally { setCreating(false); }
  };

  const loadSchedules = useCallback(async () => {
    try { const r = await axios.get(`${API_URL}/tasks/schedules`, H()); setSchedules(r.data?.schedules || []); }
    catch { /* opcional */ }
  }, []);
  const emptySched = { title: '', description: '', eisenhower: 'estrella', first_run_at: '', recurrence: 'none', recur_ordinal: 1, recur_weekday: 1, time: '09:00', board_id: 0 as number, section_id: '' as number | '' };
  const openSchedule = () => {
    setSchedForm({ ...emptySched, board_id: 0 }); // 0 = Sin categoría
    setSchedInvolved(MY_ID ? [MY_ID] : []);
    setSchedAssignee(0);
    setSchedOpen(true); loadSchedules();
  };
  const createSchedule = async () => {
    if (!schedForm.title.trim()) return notify('El título es obligatorio', 'error');
    const isWeekday = schedForm.recurrence === 'monthly_weekday';
    // La fecha es obligatoria SIEMPRE: de ella salen la hora y, en "día de la
    // semana", la ocurrencia dentro del mes.
    if (!schedForm.first_run_at) return notify('Elige la fecha y hora de la primera tarea', 'error');
    const schedOthers = schedInvolved.filter(id => id && id !== MY_ID);
    if (schedOthers.length > 0 && !schedAssignee) return notify('Selecciona quién será el responsable', 'error');
    try {
      // De la fecha elegida se derivan hora y ocurrencia: si eliges el 3er lunes,
      // la programación queda "cada 3er lunes del mes". Así el usuario solo pica
      // una fecha en vez de llenar ordinal + día + hora por separado.
      const fecha = new Date(schedForm.first_run_at);
      const hh = fecha.getHours(), mm = fecha.getMinutes();
      const diaMes = fecha.getDate();
      const ordinalCalculado = diaMes > 28 ? -1 : Math.ceil(diaMes / 7); // >28 → "último"
      const weekdayCalculado = fecha.getDay();
      await axios.post(`${API_URL}/tasks/schedules`, {
        title: schedForm.title.trim(), description: schedForm.description || null,
        eisenhower: schedForm.eisenhower, involved_ids: schedInvolved, board_id: schedForm.board_id || null, section_id: schedForm.section_id || null,
        recurrence: schedForm.recurrence,
        // Igual que en "Nueva tarea": solo mandamos responsable cuando aplicó el
        // picker (si estoy solo, el backend me deja a mí como responsable).
        ...(schedOthers.length > 0 && schedAssignee ? { assignee_id: schedAssignee } : {}),
        ...(isWeekday
          ? {
              recur_ordinal: ordinalCalculado,
              recur_weekday: schedForm.recur_weekday ?? weekdayCalculado,
              hour: hh, minute: mm,
            }
          : { first_run_at: schedForm.first_run_at }),
      }, H());
      setSchedForm({ ...emptySched });
      setSchedInvolved(MY_ID ? [MY_ID] : []);
      setSchedAssignee(0);
      notify('Programación creada'); loadSchedules(); load();
    } catch (e: any) { notify(e?.response?.data?.error || 'Error al programar', 'error'); }
  };
  const deleteSchedule = async (id: number) => {
    try { await axios.delete(`${API_URL}/tasks/schedules/${id}`, H()); notify('Programación eliminada'); loadSchedules(); }
    catch { notify('No se pudo eliminar', 'error'); }
  };

  const renderCard = (t: Task) => {
    const eis = EIS[t.eisenhower];
    const tt = taskTime(t);
    const done = t.status === 'completed';
    // "Tareas Personales" solo cuando le toca al creador sin extras; si hay más
    // involucrados → "Tareas Asignadas".
    const boardLabel = t.board_key === 'personales'
      ? ((t.participants_count || 0) > 1 ? 'Tareas Asignadas' : 'Tareas Personales')
      : t.board_name;
    const colLabel = done ? null : t.column_name; // no mostrar "Pendiente" si ya está completada
    // Avatares (nombre + foto) del backend; fallback a solo-nombres si no vienen.
    const involved: Array<{ name: string; photo?: string | null }> =
      ((t.participant_avatars && t.participant_avatars.length ? t.participant_avatars
        : (t.participant_names || []).map((n: string) => ({ name: n, photo: null })))
      ).filter((x: any) => x && x.name);
    return (
      <Box key={t.id} onClick={() => setDetailId(t.id)}
        sx={{ bgcolor: '#fff', borderRadius: 1.5, p: 1.25, cursor: 'pointer', border: '1px solid #E8DFD3',
          '&:hover': { boxShadow: 2 }, borderLeft: t.overdue ? '3px solid #C0392B' : '1px solid #E8DFD3', opacity: done ? 0.7 : 1 }}>
        <Box sx={{ display: 'flex', gap: 0.5, mb: 0.5, flexWrap: 'wrap' }}>
          <Chip label={eis?.short || t.eisenhower} size="small" sx={{ height: 20, fontSize: 11, bgcolor: eis?.bg, color: eis?.color, fontWeight: 700 }} />
          {done && <Chip label="✅ Completada" size="small" color="success" sx={{ height: 20, fontSize: 11 }} />}
          {t.status === 'awaiting_confirmation' && <Chip label={etiquetaEspera(t)} size="small" sx={{ height: 20, fontSize: 11, bgcolor: esperaMiConfirmacion(t) ? '#FDE7C7' : '#FBE9D0', color: esperaMiConfirmacion(t) ? '#8A4B00' : '#B07206', fontWeight: 700 }} />}
          {t.stalled && <Tooltip title="En curso +3 días sin movimiento (comenta o avanza para reactivar)"><Chip label="🛑 Detenida" size="small" sx={{ height: 20, fontSize: 11, bgcolor: '#3A3A3A', color: '#fff', fontWeight: 700 }} /></Tooltip>}
          {/* Que te mencionen no es lo mismo que estar de copia: la mención
              lleva tu nombre y un aro que la separa del globo normal. */}
          {(t.mention_count || 0) > 0
            ? <Chip label={`@ ${t.mention_count} te mencionaron`} size="small"
                sx={{ height: 20, fontSize: 11, bgcolor: '#5E35B1', color: '#fff', fontWeight: 800,
                      boxShadow: '0 0 0 2px rgba(94,53,177,0.28)' }} />
            : (t.unread_count || 0) > 0 && <Chip label={`💬 ${t.unread_count} sin leer`} size="small" sx={{ height: 20, fontSize: 11, bgcolor: '#E53935', color: '#fff', fontWeight: 700 }} />}
          {(t as any).cierre_sin_ver === true && (
            <Chip label="✅ Terminada · ábrela para quitarla" size="small"
              sx={{ height: 20, fontSize: 11, bgcolor: '#2E7D46', color: '#fff', fontWeight: 700 }} />
          )}
        </Box>
        <Typography fontSize={13.5} fontWeight={600} sx={{ lineHeight: 1.3, textDecoration: done ? 'line-through' : 'none' }}>
          {/* Número de tarea visible para poder referenciarla en tickets y chats. */}
          <Box component="span" sx={{ color: '#8A8A8A', fontWeight: 800, mr: 0.5, textDecoration: 'none' }}>#{t.id}</Box>
          {t.title}
        </Typography>
        {(boardLabel || colLabel) && (
          <Typography fontSize={11} color="text.secondary" sx={{ mt: 0.25 }}>🗂️ {boardLabel}{colLabel ? ` · ${colLabel}` : ''}</Typography>
        )}
        {involved.length > 1 && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.5, flexWrap: 'wrap' }}>
            {involved.map((p, i) => (
              <Tooltip key={i} title={i === 0 ? `${displayTaskName(p.name)} · Responsable` : displayTaskName(p.name)}>
                <Avatar src={p.photo || undefined} sx={{ width: 22, height: 22, fontSize: 10, bgcolor: i === 0 ? '#D6521C' : '#5E35B1', border: i === 0 ? '2px solid #B07206' : 'none', fontWeight: i === 0 ? 800 : 400 }}>{initials(displayTaskName(p.name))}</Avatar>
              </Tooltip>
            ))}
            <Typography fontSize={11} color="text.secondary">{involved.length} involucrados</Typography>
          </Box>
        )}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.75 }}>
          {involved.length <= 1 && t.assignee_name && <Tooltip title={displayTaskName(t.assignee_name)}><Avatar src={t.assignee_photo || undefined} sx={{ width: 22, height: 22, fontSize: 10, bgcolor: '#D6521C' }}>{initials(displayTaskName(t.assignee_name))}</Avatar></Tooltip>}
          <Box sx={{ flex: 1 }} />
          {(t.subtasks_total || 0) > 0 && (
            <Typography fontSize={11} color={t.subtasks_done === t.subtasks_total ? 'success.main' : 'text.secondary'}>☑ {t.subtasks_done}/{t.subtasks_total}</Typography>
          )}
          {t.due_at && <Typography fontSize={11} color={t.overdue ? 'error.main' : 'text.secondary'}>{new Date(t.due_at).toLocaleDateString('es-MX', { day: '2-digit', month: 'short' })}</Typography>}
        </Box>
        {tt && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.4, mt: 0.5 }}>
            <AccessTimeIcon sx={{ fontSize: 13, color: tt.done ? '#2E7D46' : '#8A8A8A' }} />
            <Typography fontSize={11} color={tt.done ? 'success.main' : 'text.secondary'}>{tt.done ? `Resuelta en ${fmtDur(tt.ms)}` : `${fmtDur(tt.ms)} en curso`}</Typography>
          </Box>
        )}
      </Box>
    );
  };

  // Tarjeta compacta para la Matriz Eisenhower (los 4 cuadrantes caben en una pantalla).
  const renderMatrixCard = (t: Task) => {
    const done = t.status === 'completed';
    const mia = Number(t.assignee_id) === MY_ID && !done;
    // Lo que TE TOCA A TI: misma regla que el contador del cuadrante. Se pinta
    // en ambar para separarlo de las que solo esperan confirmacion de otro.
    const pend = esPendienteDeMi(t) && !done;
    const boardLabel = t.board_key === 'personales'
      ? ((t.participants_count || 0) > 1 ? 'Asignadas' : 'Personal')
      : t.board_name;
    // Involucrados (responsable primero) con foto/iniciales, versión compacta.
    const mInvolved: Array<{ name: string; photo?: string | null }> =
      ((t.participant_avatars && t.participant_avatars.length ? t.participant_avatars
        : (t.participant_names || []).map((n: string) => ({ name: n, photo: null })))
      ).filter((x: any) => x && x.name);
    const mShown = mInvolved.slice(0, 4);
    const mExtra = mInvolved.length - mShown.length;
    return (
      <Box key={t.id} onClick={() => setDetailId(t.id)}
        draggable
        onDragStart={e => { e.dataTransfer.setData('text/plain', String(t.id)); e.dataTransfer.effectAllowed = 'move'; }}
        sx={{ bgcolor: pend ? '#FFF4DF' : (mia ? '#F5F8FF' : '#fff'), borderRadius: 1, px: 0.75, py: 0.5, cursor: 'grab',
          border: pend ? '1px solid #F0C070' : '1px solid #E8DFD3',
          borderLeft: t.overdue ? '3px solid #C0392B' : (pend ? '4px solid #E08600' : (mia ? '3px solid #1D4ED8' : '1px solid #E8DFD3')),
          boxShadow: pend ? '0 0 0 2px rgba(224,134,0,0.22)' : 'none',
          '&:hover': { boxShadow: pend ? '0 0 0 2px rgba(224,134,0,0.38)' : 1 }, '&:active': { cursor: 'grabbing' }, opacity: done ? 0.6 : 1 }}>
        {/* Franja azul + etiqueta: de un vistazo se separa lo que respondes tú
            de lo que solo estás siguiendo. */}
        {pend ? (
          <Typography sx={{ fontSize: 8.5, fontWeight: 900, color: '#B35A00', letterSpacing: '.3px', mb: 0.15 }}>
            ⏳ TE TOCA A TI
          </Typography>
        ) : mia && (
          <Typography sx={{ fontSize: 8.5, fontWeight: 900, color: '#1D4ED8', letterSpacing: '.3px', mb: 0.15 }}>
            👤 TU RESPONSABILIDAD
          </Typography>
        )}
        <Typography fontSize={12} fontWeight={600} sx={{ lineHeight: 1.25, textDecoration: done ? 'line-through' : 'none', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
          {/* Número de tarea visible para poder referenciarla en tickets y chats. */}
          <Box component="span" sx={{ color: '#8A8A8A', fontWeight: 800, mr: 0.4, textDecoration: 'none' }}>#{t.id}</Box>
          {t.title}
        </Typography>
        {t.status === 'awaiting_confirmation' && <Chip label={etiquetaEspera(t)} size="small" sx={{ height: 16, fontSize: 9.5, mt: 0.25, mr: 0.5, bgcolor: esperaMiConfirmacion(t) ? '#FDE7C7' : '#FBE9D0', color: esperaMiConfirmacion(t) ? '#8A4B00' : '#B07206', fontWeight: 700, '& .MuiChip-label': { px: 0.6 } }} />}
        {t.stalled && <Chip label="🛑 Detenida" size="small" sx={{ height: 16, fontSize: 9.5, mt: 0.25, mr: 0.5, bgcolor: '#3A3A3A', color: '#fff', fontWeight: 700, '& .MuiChip-label': { px: 0.6 } }} />}
        {(t.mention_count || 0) > 0
          ? <Chip label={`@${t.mention_count}`} size="small" sx={{ height: 16, fontSize: 9.5, mt: 0.25, bgcolor: '#5E35B1', color: '#fff', fontWeight: 800, boxShadow: '0 0 0 2px rgba(94,53,177,0.30)', '& .MuiChip-label': { px: 0.6 } }} />
          : (t.unread_count || 0) > 0 && <Chip label={`💬 ${t.unread_count}`} size="small" sx={{ height: 16, fontSize: 9.5, mt: 0.25, bgcolor: '#E53935', color: '#fff', fontWeight: 700, '& .MuiChip-label': { px: 0.6 } }} />}
        {mShown.length > 0 && (
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 0.4 }}>
            {mShown.map((p, i) => (
              <Tooltip key={i} title={i === 0 ? `${displayTaskName(p.name)} · Responsable` : displayTaskName(p.name)}>
                <Avatar src={p.photo || undefined}
                  sx={{ width: 18, height: 18, fontSize: 8.5, ml: i === 0 ? 0 : '-5px', border: '1.5px solid #fff',
                    bgcolor: i === 0 ? '#D6521C' : '#5E35B1', fontWeight: 700, zIndex: mShown.length - i }}>
                  {initials(displayTaskName(p.name))}
                </Avatar>
              </Tooltip>
            ))}
            {mExtra > 0 && <Typography fontSize={9.5} color="text.secondary" sx={{ ml: 0.5 }}>+{mExtra}</Typography>}
          </Box>
        )}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.25 }}>
          {boardLabel && <Typography fontSize={10} color="text.secondary" noWrap sx={{ flex: 1, minWidth: 0 }}>🗂️ {boardLabel}</Typography>}
          {(t.subtasks_total || 0) > 0 && <Typography fontSize={10} color={t.subtasks_done === t.subtasks_total ? 'success.main' : 'text.secondary'}>☑{t.subtasks_done}/{t.subtasks_total}</Typography>}
          {t.due_at && <Typography fontSize={10} color={t.overdue ? 'error.main' : 'text.secondary'}>{new Date(t.due_at).toLocaleDateString('es-MX', { day: '2-digit', month: 'short' })}</Typography>}
        </Box>
      </Box>
    );
  };

  // Estado visible de una tarea (para la vista Equipo).
  const taskState = (t: Task): { key: string; label: string; bg: string; color: string; pct: number } => {
    if (t.status === 'completed') return { key: 'terminada', label: '✅ Terminada', bg: '#E6F4EA', color: '#1E7D34', pct: 100 };
    if (t.status === 'awaiting_confirmation') return esperaMiConfirmacion(t)
      ? { key: 'espera', label: '⏳ Esperando tu confirmación', bg: '#FDE7C7', color: '#8A4B00', pct: 85 }
      : { key: 'espera', label: '⏳ En espera', bg: '#FBE9D0', color: '#B07206', pct: 85 };
    if (t.stalled) return { key: 'detenida', label: '🛑 Detenida', bg: '#3A3A3A', color: '#fff', pct: 45 };
    if (t.started_at) return { key: 'proceso', label: '⚙️ En proceso', bg: '#E3F0FB', color: '#1565C0', pct: 45 };
    return { key: 'nueva', label: '🆕 Nueva', bg: '#EEEEEE', color: '#555', pct: 0 };
  };
  // Fila COMPACTA para la vista de EQUIPO (una línea: status · título · avance · involucrados).
  const renderTeamCard = (t: Task) => {
    const st = taskState(t);
    const pct = (t.subtasks_total || 0) > 0 ? Math.round(((t.subtasks_done || 0) / (t.subtasks_total || 1)) * 100) : st.pct;
    const barColor = st.key === 'detenida' ? '#C0392B' : (st.key === 'terminada' ? '#2E7D46' : (st.key === 'proceso' ? '#1565C0' : '#B0752C'));
    const inv: Array<{ name: string; photo?: string | null }> =
      ((t.participant_avatars && t.participant_avatars.length ? t.participant_avatars
        : (t.assignee_name ? [{ name: t.assignee_name, photo: t.assignee_photo || null }] : []))).filter((x: any) => x && x.name);
    const shown = inv.slice(0, 3); const extra = inv.length - shown.length;
    const dot = st.key === 'detenida' ? '#3A3A3A' : barColor;
    return (
      <Tooltip key={t.id} title={`${st.label.replace(/^[^ ]+ /, '')} · 🗂️ ${t.board_name}${t.overdue ? ' · ⏰ Vencida' : ''}`} disableInteractive>
        <Box onClick={() => setDetailId(t.id)}
          sx={{ display: 'flex', alignItems: 'center', gap: 0.75, px: 0.75, py: 0.4, cursor: 'pointer',
            bgcolor: '#fff', border: '1px solid #ECE4D8', borderRadius: 0.75, borderLeft: `3px solid ${dot}`,
            minWidth: 0, '&:hover': { bgcolor: '#FBF8F4' } }}>
          {/* punto de estado */}
          <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: dot, flex: '0 0 auto' }} />
          {/* título */}
          <Typography fontSize={12} fontWeight={600} noWrap sx={{ flex: 1, minWidth: 0, lineHeight: 1.2 }}>{t.title}</Typography>
          {/* avance mini */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.4, flex: '0 0 auto' }}>
            <Box sx={{ width: 34, height: 5, borderRadius: 3, bgcolor: '#EFEAE2', overflow: 'hidden' }}>
              <Box sx={{ width: `${pct}%`, height: '100%', bgcolor: barColor }} />
            </Box>
            <Typography fontSize={9.5} fontWeight={700} color="text.secondary" sx={{ minWidth: 26, textAlign: 'right' }}>
              {(t.subtasks_total || 0) > 0 ? `${t.subtasks_done}/${t.subtasks_total}` : `${pct}%`}
            </Typography>
          </Box>
          {/* involucrados */}
          {shown.length > 0 && (
            <Box sx={{ display: 'flex', alignItems: 'center', flex: '0 0 auto' }}>
              {shown.map((p, i) => (
                <Avatar key={i} src={p.photo || undefined} title={displayTaskName(p.name)}
                  sx={{ width: 17, height: 17, fontSize: 8, ml: i === 0 ? 0 : '-5px', border: '1.5px solid #fff', bgcolor: i === 0 ? '#D6521C' : '#5E35B1', fontWeight: 700, zIndex: shown.length - i }}>
                  {initials(displayTaskName(p.name))}
                </Avatar>
              ))}
              {extra > 0 && <Typography fontSize={9} color="text.secondary" sx={{ ml: 0.4 }}>+{extra}</Typography>}
            </Box>
          )}
        </Box>
      </Tooltip>
    );
  };

  // Tarea "personal" = tablero personal sin más involucrados (se muestra como "Personal").
  const isPersonalTask = (t: Task) => t.board_key === 'personales' && (t.participants_count || 0) <= 1;
  const nowHour = new Date().getHours();
  const isWorkHours = nowHour >= 10 && nowHour < 19; // 10am–7pm
  const hidePersonal = isWorkHours && !showPersonal;
  // Filtro de texto: quita acentos y compara en minúsculas contra
  // título, descripción, categoría (board), sección, responsable, involucrados y ID.
  const stripAccents = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const norm = (s: any) => stripAccents(String(s ?? '')).toLowerCase();
  const q = norm(searchText).trim();
  // Base: si NO hay búsqueda respetamos showDone (ocultamos completadas).
  // Cuando hay búsqueda dejamos todas (para poder encontrar terminadas).
  const dbSource = (showDone || q.length >= 2) ? tasks : tasks.filter(t => t.status !== 'completed');
  const personalOk = hidePersonal ? dbSource.filter(t => !isPersonalTask(t)) : dbSource;
  // Opciones de categoría presentes en las tareas (tablero).
  const boardOptions = Array.from(
    new Map(tasks.filter(t => t.board_id).map(t => [Number(t.board_id), t.board_name || 'Sin categoría'])).entries()
  ).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  const catTasks = catFilter === 'all' ? personalOk : personalOk.filter(t => Number(t.board_id) === catFilter);
  // "Solo mis tareas": soy responsable, o hay comentarios sin leer, o está en
  // espera de MI confirmación (yo la asigné). En global se muestran todas las
  // que /tasks/mine devuelve (donde estoy involucrado).
  const isMine = (t: Task) => Number(t.assignee_id) === MY_ID
  // Y una tarea que YO levanté, aunque se la haya asignado a alguien más.
  // Sin esto, quien pide algo lo ve desaparecer en el acto: Christian creó las
  // tareas 818 y 819 a las 22:18:24, se las asignó a Aldo, y SEIS SEGUNDOS
  // después preguntó por qué no las veía (CJD-2026-0041). El backend sí se las
  // devolvía; este filtro las escondía. Es la tercera vez con la misma persona
  // y la misma sensación de "se me desapareció" (tareas 670 y 740).
    || Number((t as any).created_by) === MY_ID
    || (t.unread_count || 0) > 0
    // Se terminó una tarea donde estoy involucrado y aún no la abro: se queda a
    // la vista hasta que la vea. Antes se esfumaba al cerrarse (tarea 670).
    || (t as any).cierre_sin_ver === true
    // Una tarea en espera de confirmación se le muestra a TODOS sus
    // involucrados, no solo a quien la asignó. Es el tramo en el que el trabajo
    // ya se hizo pero todavía no se cierra, y es justo cuando el involucrado
    // quiere verla (tarea 670).
    || t.status === 'awaiting_confirmation'
    || (t as any).espera_tu_respuesta === true;
  // Buscando no se oculta nada: igual que con las completadas, la búsqueda
  // tiene que encontrar todo.
  // Las que esperan la confirmación de ALGUIEN MÁS. Las que esperan la tuya no
  // entran aquí: ésas son trabajo tuyo y esconderlas sería volver a lo de antes.
  const esperaAOtro = (t: Task) =>
    t.status === 'awaiting_confirmation'
    && Number((t as any).created_by) !== MY_ID
    && (t.unread_count || 0) === 0
    && (t as any).espera_tu_respuesta !== true;
  // Por omisión se ven todas. El botón "Ocultar en espera" es opt-in: antes era
  // al revés y había que descubrirlo para ver tus propias tareas (tarea 670).
  // Buscando no se oculta nada: la búsqueda tiene que encontrar todo.
  const mineTasks = globalView
    ? catTasks
    : catTasks.filter(t => isMine(t) && (!hideEspera || q.length >= 2 || !esperaAOtro(t)));
  const matchesSearch = (t: Task) => {
    if (!q) return true;
    const parts: string[] = [
      String(t.id),
      `t-${t.id}`,
      t.title || '',
      t.description || '',
      t.board_name || '',
      (t as any).section_name || '',
      t.assignee_name || '',
      ...((t.participant_names as string[] | null | undefined) || []),
    ];
    return parts.some(p => norm(p).includes(q));
  };
  // Cuando hay búsqueda, buscamos en TODAS las tareas del pool (/tasks/mine ya
  // devuelve las que soy responsable + participante). Si no hay búsqueda,
  // aplicamos el filtro "Solo mis tareas" (isMine). Los demás filtros
  // (categoría, personal, completadas) siempre se respetan porque forman
  // parte de personalOk/catTasks.
  const searchPool = q.length >= 2 ? catTasks : mineTasks;
  const visibleTasks = searchPool.filter(matchesSearch);
  // 🔎 "También encontrado en…": tareas que HACEN match pero que quedaron fuera
  // porque el usuario tiene la categoría filtrada o "personales" oculto.
  // Se calcula sobre el pool completo (tasks) para poder saltar a esas.
  const hiddenMatches = q.length >= 2 ? tasks.filter(t => matchesSearch(t) && !visibleTasks.some(v => v.id === t.id)) : [];
  // Un chip por tarea oculta con la razón de por qué está oculta (para dar contexto).
  const reasonFor = (t: Task): string => {
    if (t.status === 'completed' && !showDone) return 'Terminada';
    if (isPersonalTask(t) && hidePersonal) return 'Personal (oculta en horario)';
    if (catFilter !== 'all' && Number(t.board_id) !== catFilter) return `Categoría: ${t.board_name || '—'}`;
    return 'Oculta por filtros';
  };
  // Al hacer click abrimos la tarea Y ajustamos filtros para que quede visible.
  const openHidden = (t: Task) => {
    if (t.status === 'completed' && !showDone) setShowDone(true);
    if (isPersonalTask(t) && hidePersonal) setShowPersonal(true);
    if (catFilter !== 'all' && Number(t.board_id) !== catFilter) setCatFilter('all');
    setDetailId(t.id);
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1, flexWrap: 'wrap', gap: 1 }}>
        <Box>
          <Typography variant="h5" fontWeight={800} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <ChecklistIcon sx={{ color: '#D6521C' }} /> Mis Tareas
          </Typography>
          <Typography variant="body2" color="text.secondary">Tus tareas asignadas. Crea tareas y asígnalas a quien corresponda.</Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button variant="outlined" startIcon={<ScheduleIcon />} onClick={openSchedule} sx={{ color: '#B07206', borderColor: '#B07206', '&:hover': { borderColor: '#8a5a05', bgcolor: 'rgba(176,114,6,0.06)' } }}>Programar tarea</Button>
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => { setInvolvedIds(MY_ID ? [MY_ID] : []); setCatId(''); setCatSection(''); setCreateOpen(true); }} sx={{ bgcolor: '#D6521C', '&:hover': { bgcolor: '#B23F12' } }}>Nueva tarea</Button>
          <Button variant="outlined" startIcon={<RefreshIcon />} onClick={load}>Actualizar</Button>
        </Box>
      </Box>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 2, flexWrap: 'wrap' }}>
        <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v) => v && setView(v)}>
          <ToggleButton value="list" sx={{ textTransform: 'none', gap: 0.5 }}><ViewListIcon sx={{ fontSize: 18 }} /> Lista</ToggleButton>
          <ToggleButton value="matrix" sx={{ textTransform: 'none', gap: 0.5 }}><GridViewIcon sx={{ fontSize: 18 }} /> Matriz Eisenhower</ToggleButton>
          {PUEDE_VER_EQUIPO && (
            <ToggleButton value="team" sx={{ textTransform: 'none', gap: 0.5 }}><GroupsIcon sx={{ fontSize: 18 }} /> Equipo</ToggleButton>
          )}
        </ToggleButtonGroup>
        {/* El botón dice en qué estado ESTÁ, no solo cómo se llama el filtro.
            Con la etiqueta fija "Solo mis tareas" nadie adivinaba que al
            apagarlo aparecían las tareas donde uno solo está involucrado —las
            que otro es responsable y tú sigues—, así que se daban por perdidas.
            El endpoint ya las devuelve; solo estaban escondidas detrás de un
            botón que no lo decía. */}
        <Tooltip title={!globalView
          ? 'Solo donde eres el responsable. Da clic para incluir también las tareas donde estás involucrado.'
          : 'Incluye las tareas donde estás involucrado aunque otro sea el responsable.'}>
          <Button
            size="small"
            variant={!globalView ? 'contained' : 'outlined'}
            onClick={() => setGlobalView(v => !v)}
            startIcon={<span>{!globalView ? '👤' : '👥'}</span>}
            sx={{ textTransform: 'none', ...(!globalView
              ? { bgcolor: '#5E35B1', '&:hover': { bgcolor: '#4a2a8f' } }
              : { borderColor: '#5E35B1', color: '#5E35B1' }) }}
          >
            {!globalView ? 'Solo mis tareas' : 'Mías + involucradas'}
          </Button>
        </Tooltip>
        <Button
          size="small"
          variant={showDone ? 'contained' : 'outlined'}
          onClick={() => setShowDone(v => !v)}
          startIcon={<span>✅</span>}
          sx={{ textTransform: 'none', ...(showDone
            ? { bgcolor: '#2E7D46', '&:hover': { bgcolor: '#256B3B' } }
            : { borderColor: '#2E7D46', color: '#2E7D46' }) }}
        >
          Ver completadas
        </Button>
        <Button
          size="small"
          variant={hideEspera ? 'contained' : 'outlined'}
          onClick={() => setHideEspera(v => !v)}
          startIcon={<span>⏳</span>}
          sx={{ textTransform: 'none', ...(hideEspera
            ? { bgcolor: '#C77800', '&:hover': { bgcolor: '#A86500' } }
            : { borderColor: '#C77800', color: '#C77800' }) }}
        >
          Ocultar en espera
        </Button>
        {isWorkHours && (
          <Button
            size="small"
            variant={showPersonal ? 'contained' : 'outlined'}
            onClick={() => setShowPersonal(v => !v)}
            startIcon={<span>🏠</span>}
            sx={{ textTransform: 'none', ...(showPersonal
              ? { bgcolor: '#B07206', '&:hover': { bgcolor: '#8a5a05' } }
              : { borderColor: '#B07206', color: '#B07206' }) }}
          >
            Mostrar personales
          </Button>
        )}
        <FormControl size="small" sx={{ minWidth: 180 }}>
          <InputLabel>Categoría</InputLabel>
          <Select label="Categoría" value={catFilter} onChange={e => setCatFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
            <MenuItem value="all">Todas las categorías</MenuItem>
            {boardOptions.map(b => <MenuItem key={b.id} value={b.id}>{b.name}</MenuItem>)}
          </Select>
        </FormControl>
        {/* 🔍 Buscador de tareas por texto (título, descripción, categoría,
            responsable, involucrados, ID). Filtro de cliente sobre visibleTasks. */}
        <TextField
          size="small"
          placeholder="Buscar tarea…"
          value={searchText}
          onChange={e => setSearchText(e.target.value)}
          sx={{ minWidth: 240, flex: 1, maxWidth: 380 }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon sx={{ fontSize: 18, color: '#666' }} />
              </InputAdornment>
            ),
            endAdornment: searchText ? (
              <InputAdornment position="end">
                <IconButton size="small" onClick={() => setSearchText('')} aria-label="Limpiar búsqueda">
                  <CloseIcon sx={{ fontSize: 16 }} />
                </IconButton>
              </InputAdornment>
            ) : undefined,
          }}
        />
      </Box>

      {/* 🔎 Coincidencias ocultas por los filtros activos (categoría/mías/etc).
          Chips clickeables que ajustan el filtro y abren la tarea. */}
      {hiddenMatches.length > 0 && (
        <Alert severity="info" icon={<SearchIcon fontSize="small" />} sx={{ mb: 1.5, '& .MuiAlert-message': { width: '100%' } }}>
          <Typography fontSize={12.5} fontWeight={700} sx={{ mb: 0.5 }}>
            También encontrado en {hiddenMatches.length} tarea{hiddenMatches.length === 1 ? '' : 's'} oculta{hiddenMatches.length === 1 ? '' : 's'} por los filtros actuales:
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 0.5 }}>
            {hiddenMatches.slice(0, 12).map(t => (
              <Tooltip key={t.id} title={reasonFor(t)} arrow>
                <Chip
                  size="small"
                  label={(t.title || '').length > 42 ? (t.title || '').slice(0, 40) + '…' : (t.title || '—')}
                  onClick={() => openHidden(t)}
                  sx={{
                    fontWeight: 600, fontSize: 11.5, cursor: 'pointer',
                    bgcolor: t.status === 'completed' ? '#E4F1E8' : '#FBE6D8',
                    color: t.status === 'completed' ? '#2E7D46' : '#B23F12',
                    '&:hover': { bgcolor: t.status === 'completed' ? '#C8E6C9' : '#F5D3B8' },
                  }}
                />
              </Tooltip>
            ))}
            {hiddenMatches.length > 12 && (
              <Chip size="small" label={`+${hiddenMatches.length - 12}`} sx={{ fontWeight: 700, fontSize: 11.5, bgcolor: '#EEE' }} />
            )}
          </Box>
        </Alert>
      )}

      {/* Eventos del calendario de HOY (para el usuario involucrado) */}
      {events.length > 0 && (
        <Box sx={{ mb: 2 }}>
          <Typography sx={{ fontWeight: 800, fontSize: 14, mb: 1, color: '#1565C0' }}>
            📅 Hoy tienes {events.length} evento{events.length === 1 ? '' : 's'}
          </Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', lg: '1fr 1fr 1fr' }, gap: 1.5 }}>
            {events.map(ev => (
              <Paper key={ev.id} onClick={() => setEventDetail(ev)}
                sx={{ p: 1.5, borderRadius: 2, borderLeft: '4px solid #1565C0', cursor: 'pointer', bgcolor: '#F5F9FF', '&:hover': { boxShadow: 2 } }}>
                <Typography sx={{ fontWeight: 700, fontSize: 14 }} noWrap>{ev.title}</Typography>
                <Typography variant="caption" color="text.secondary">
                  🕒 {ev.all_day ? 'Todo el día' : new Date(ev.start_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}
                  {ev.location ? ` · 📍 ${ev.location}` : ''}
                </Typography>
              </Paper>
            ))}
          </Box>
        </Box>
      )}

      {view === 'team' && PUEDE_VER_EQUIPO ? (
        (() => {
          // Aplica los MISMOS filtros de la página: categoría (tablero) + búsqueda.
          const teamFiltered = teamTasks.filter(t =>
            (catFilter === 'all' || Number(t.board_id) === catFilter) && matchesSearch(t));
          const counts = {
            nueva: teamFiltered.filter(t => taskState(t).key === 'nueva').length,
            proceso: teamFiltered.filter(t => taskState(t).key === 'proceso').length,
            espera: teamFiltered.filter(t => taskState(t).key === 'espera').length,
            detenida: teamFiltered.filter(t => taskState(t).key === 'detenida').length,
            terminada: teamFiltered.filter(t => taskState(t).key === 'terminada').length,
          };
          // [clave, etiqueta, conteo, fondo, color]. La clave es la misma que
          // devuelve taskState, para que el filtro no dependa del texto.
          const chips: Array<[string, string, number, string, string]> = [
            ['nueva',     '🆕 Nuevas',      counts.nueva,     '#EEEEEE', '#555'],
            ['proceso',   '⚙️ En proceso',  counts.proceso,   '#E3F0FB', '#1565C0'],
            ['espera',    '⏳ En espera',   counts.espera,    '#FBE9D0', '#B07206'],
            ['detenida',  '🛑 Detenidas',   counts.detenida,  '#3A3A3A', '#fff'],
            ['terminada', '✅ Terminadas',  counts.terminada, '#E6F4EA', '#1E7D34'],
          ];
          // Lo que se pinta: si hay un estado elegido, solo ese.
          const teamVisible = teamEstado
            ? teamFiltered.filter(t => taskState(t).key === teamEstado)
            : teamFiltered;
          return (
            <Box>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: 2 }}>
                {chips.map(([key, lbl, n, bg, col]) => {
                  const activo = teamEstado === key;
                  return (
                    <Chip
                      key={key}
                      label={`${lbl}: ${n}`}
                      size="small"
                      onClick={() => {
                        // Las terminadas no vienen del backend si el boton de
                        // abajo esta apagado, asi que ese chip marcaria 0 y al
                        // filtrarlo no saldria nada. Se prenden solas.
                        if (key === 'terminada' && !activo && !teamShowDone) setTeamShowDone(true);
                        setTeamEstado(activo ? null : key);
                      }}
                      sx={{
                        bgcolor: bg, color: col, fontWeight: 800, cursor: 'pointer',
                        // El elegido se marca con borde y sombra; los demas se
                        // atenuan para que se vea cual esta mandando.
                        border: activo ? `2px solid ${col === '#fff' ? '#fff' : col}` : '2px solid transparent',
                        boxShadow: activo ? '0 0 0 2px rgba(0,0,0,0.12)' : 'none',
                        opacity: teamEstado && !activo ? 0.5 : 1,
                        '&:hover': { bgcolor: bg, opacity: 1 },
                      }}
                    />
                  );
                })}
                {teamEstado && (
                  <Chip
                    label="Quitar filtro ✕"
                    size="small"
                    onClick={() => setTeamEstado(null)}
                    sx={{ bgcolor: '#fff', border: '1px dashed #999', color: '#555', fontWeight: 700, cursor: 'pointer' }}
                  />
                )}
                <Box sx={{ flex: 1 }} />
                <Button size="small" variant={teamShowDone ? 'contained' : 'outlined'} onClick={() => setTeamShowDone(v => !v)}
                  sx={teamShowDone ? { bgcolor: '#2E7D46', '&:hover': { bgcolor: '#256b3b' } } : { color: '#2E7D46', borderColor: '#2E7D46' }}>
                  {/* Estaba al reves: con teamShowDone=true las terminadas SI
                      se muestran, y el boton decia "Ocultando terminadas". */}
                  {teamShowDone ? 'Mostrando terminadas ✓' : 'Mostrar terminadas'}
                </Button>
              </Box>
              {teamLoading ? (
                <Box sx={{ textAlign: 'center', mt: 6 }}><CircularProgress /></Box>
              ) : teamVisible.length === 0 ? (
                <Alert severity="info">
                  No hay tareas del equipo que mostrar
                  {teamEstado
                    ? ` en "${chips.find(c => c[0] === teamEstado)?.[1] ?? teamEstado}"`
                    : (catFilter !== 'all' || searchText ? ' con este filtro' : '')}.
                </Alert>
              ) : (
                <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', lg: '1fr 1fr 1fr', xl: '1fr 1fr 1fr 1fr' }, gap: 0.6 }}>
                  {teamVisible.map(renderTeamCard)}
                </Box>
              )}
            </Box>
          );
        })()
      ) : loading ? (
        <Box sx={{ textAlign: 'center', mt: 8 }}><CircularProgress /></Box>
      ) : tasks.length === 0 && events.length === 0 ? (
        /* Buscando, el mensaje NO puede ser "no tienes pendientes 🎉".
           Juan le pidió a Ricardo revisar la tarea 670; Ricardo la buscó por
           número, no está entre sus involucrados y la app le contestó que no
           tenía pendientes. Los dos concluyeron que la tarea se había
           "desaparecido" y que el arreglo de visibilidad no servía, cuando lo
           que pasaba es que esa tarea no era suya. Un felicitación cuando el
           usuario está buscando algo concreto miente sobre lo que ocurrió. */
        searchText.trim() ? (
          <Alert severity="info">
            No encontré ninguna tarea tuya que coincida con «{searchText.trim()}».
            Si alguien te pidió revisarla, pídele que te agregue como involucrado:
            solo se ven las tareas propias o en las que participas.
          </Alert>
        ) : (
          <Alert severity="success">No tienes tareas pendientes 🎉</Alert>
        )
      ) : visibleTasks.length === 0 ? (
        personalOk.length === 0 && hidePersonal ? (
          <Alert severity="info" action={<Button size="small" color="inherit" onClick={() => setShowPersonal(true)}>Mostrar personales</Button>}>
            Tus tareas personales están ocultas durante el horario laboral (10am–7pm).
          </Alert>
        ) : (
          <Alert severity="info" action={<Button size="small" color="inherit" onClick={() => setCatFilter('all')}>Ver todas</Button>}>
            No hay tareas en esta categoría.
          </Alert>
        )
      ) : view === 'matrix' ? (
        // 2×2 fijo a la altura de la pantalla; cada cuadrante hace scroll interno.
        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gridTemplateRows: '1fr 1fr', gap: 1, height: 'calc(100vh - 210px)', minHeight: 440 }}>
          {QUADRANTS.map(q => {
            // Matriz Eisenhower: SOLO tareas donde el usuario es el responsable (assignee),
            // no en las que solo está involucrado.
            // Matriz: donde soy responsable + con comentarios sin leer (para notar respuestas pendientes).
            // Rango de orden (menor = más arriba): sin leer primero; luego las que
            // están en espera y ME toca confirmar (soy quien la asignó); luego lo
            // normal; y al fondo las en espera donde YO soy el que espera.
            const rank = (t: Task) => {
              if ((t.unread_count || 0) > 0) return 0;
              const iAssigned = Number((t as any).created_by) === MY_ID;
              // Si te contestaron, te está esperando: sube junto a las que confirmas.
              if (t.status === 'awaiting_confirmation') return (iAssigned || (t as any).espera_tu_respuesta) ? 1 : 3;
              return 2;
            };
            // Orden del cuadrante:
            //   1. Lo que ESPERA ALGO DE TI: comentarios sin leer primero, luego
            //      las que están en espera de que TÚ confirmes. Antes esto era el
            //      último criterio y la fecha de vencimiento lo tapaba: un
            //      comentario nuevo podía quedar hasta el fondo del cuadrante.
            //   2. Dentro de cada grupo, lo que vence primero.
            //   3. Las que no tienen fecha, al final de su grupo.
            // Las que están en espera de que confirme ALGUIEN MÁS siguen hasta
            // abajo (rank 3): ya las trabajaste, no compiten por tu atención.
            const vence = (t: Task) => (t.due_at ? new Date(t.due_at).getTime() : Number.POSITIVE_INFINITY);
            // De lo que RESPONDES TÚ va siempre arriba: en el cuadrante se
            // mezclaban tus tareas con aquellas donde solo estás involucrado y
            // la fecha decidía, así que una tuya podía quedar debajo de varias
            // que solo sigues. Solo lo sin leer pesa más, porque eso es alguien
            // esperando tu respuesta.
            const esMia = (t: Task) => Number(t.assignee_id) === MY_ID;
            const qt = visibleTasks.filter(t => t.eisenhower === q.key)
              .sort((a, b) => {
                if (rank(a) !== rank(b)) return rank(a) - rank(b);
                const mia = Number(esMia(b)) - Number(esMia(a));
                if (mia !== 0) return mia;
                return vence(a) - vence(b);
              });
            const over = dragOverKey === q.key;
            return (
              <Box key={q.key}
                onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dragOverKey !== q.key) setDragOverKey(q.key); }}
                onDragLeave={() => setDragOverKey(k => (k === q.key ? null : k))}
                onDrop={e => { e.preventDefault(); setDragOverKey(null); const id = Number(e.dataTransfer.getData('text/plain')); if (id) moveTaskToQuadrant(id, q.key); }}
                sx={{ bgcolor: q.bg, borderRadius: 2, borderTop: `3px solid ${q.color}`, display: 'flex', flexDirection: 'column', overflow: 'hidden',
                  outline: over ? `2px dashed ${q.color}` : 'none', outlineOffset: -2, transition: 'outline .12s' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1, py: 0.6, flexShrink: 0 }}>
                  <Typography fontWeight={800} fontSize={12.5} sx={{ flex: 1, color: q.color, lineHeight: 1.1 }} noWrap>{q.title}</Typography>
                  {/* Cuenta lo que TE TOCA; las tarjetas en espera de otra persona se
                      siguen viendo abajo, pero no suman. */}
                  <Chip label={qt.filter(esPendienteDeMi).length} size="small" sx={{ height: 18, fontSize: 11 }} />
                </Box>
                <Box sx={{ flex: 1, overflowY: 'auto', px: 0.75, pb: 0.75, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                  {qt.length === 0 ? <Typography fontSize={11} color="text.disabled" sx={{ py: 1, textAlign: 'center' }}>—</Typography> : qt.map(renderMatrixCard)}
                </Box>
              </Box>
            );
          })}
        </Box>
      ) : (
        // Lista por estado en 4 columnas, cada una con su propio orden.
        (() => {
          const ms = (s?: string) => (s ? new Date(s).getTime() : 0);
          // Dentro de cada columna, lo que espera algo de ti sube: primero los
          // comentarios sin leer, luego las que TÚ debes confirmar.
          const pendienteDeTi = (t: Task) => {
            if ((t.unread_count || 0) > 0) return 0;
            if (t.status === 'awaiting_confirmation' && Number((t as any).created_by) === MY_ID) return 1;
            return 2;
          };
          const conPendientesArriba = (orden: (a: Task, b: Task) => number) => (a: Task, b: Task) => {
            const pa = pendienteDeTi(a), pb = pendienteDeTi(b);
            if (pa !== pb) return pa - pb;
            return orden(a, b);
          };
          // Nueva: abierta y sin iniciar → la más nueva arriba.
          const nueva = visibleTasks.filter(t => t.status === 'open' && !t.started_at)
            .sort(conPendientesArriba((a, b) => ms(b.created_at) - ms(a.created_at)));
          // En proceso: abierta e iniciada → la más VIEJA puesta en proceso arriba.
          const proceso = visibleTasks.filter(t => t.status === 'open' && !!t.started_at)
            .sort(conPendientesArriba((a, b) => ms(a.started_at) - ms(b.started_at)));
          // En espera: la más RECIENTE puesta en espera va abajo (vieja arriba).
          const espera = visibleTasks.filter(t => t.status === 'awaiting_confirmation')
            .sort(conPendientesArriba((a, b) => ms(a.updated_at) - ms(b.updated_at)));
          // Terminadas: en orden de terminadas (más reciente arriba).
          const terminadas = visibleTasks.filter(t => t.status === 'completed')
            .sort((a, b) => ms(b.completed_at) - ms(a.completed_at));
          const cols = [
            { key: 'nueva', title: '🆕 Nueva', color: '#1D6FB8', bg: '#EAF3FB', tasks: nueva },
            { key: 'proceso', title: '⚙️ En proceso', color: '#B07206', bg: '#FBF3E5', tasks: proceso },
            { key: 'espera', title: '⏳ En espera de confirmación', color: '#C77800', bg: '#FBE9D0', tasks: espera },
            { key: 'done', title: '✅ Terminadas', color: '#2E7D46', bg: '#E9F5EE', tasks: terminadas },
          ];
          return (
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', lg: 'repeat(4, 1fr)' }, gap: 1, height: 'calc(100vh - 210px)', minHeight: 440 }}>
              {cols.map(c => (
                <Box key={c.key} sx={{ bgcolor: c.bg, borderRadius: 2, borderTop: `3px solid ${c.color}`, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1, py: 0.6, flexShrink: 0 }}>
                    <Typography fontWeight={800} fontSize={12.5} sx={{ flex: 1, color: c.color, lineHeight: 1.1 }} noWrap>{c.title}</Typography>
                    <Chip label={c.tasks.length} size="small" sx={{ height: 18, fontSize: 11 }} />
                  </Box>
                  <Box sx={{ flex: 1, overflowY: 'auto', px: 0.75, pb: 0.75, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                    {c.tasks.length === 0 ? <Typography fontSize={11} color="text.disabled" sx={{ py: 1, textAlign: 'center' }}>—</Typography> : c.tasks.map(renderCard)}
                  </Box>
                </Box>
              ))}
            </Box>
          );
        })()
      )}

      {/* Detalle de evento (desde Mis Tareas) */}
      <Dialog open={!!eventDetail} onClose={() => setEventDetail(null)} maxWidth="xs" fullWidth>
        {eventDetail && (
          <>
            <DialogTitle sx={{ fontWeight: 800, color: '#1565C0' }}>📅 {eventDetail.title}</DialogTitle>
            <DialogContent>
              <Typography variant="body2" color="text.secondary">
                🕒 {eventDetail.all_day ? 'Todo el día' : `${new Date(eventDetail.start_at).toLocaleString('es-MX')}${eventDetail.end_at ? ' – ' + new Date(eventDetail.end_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }) : ''}`}
              </Typography>
              {eventDetail.location && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>📍 {eventDetail.location}</Typography>}
              {/* Mismo caso que la descripcion de una tarea: se respeta como se escribio. */}
              {eventDetail.description && <Typography variant="body2" sx={{ mt: 1, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{eventDetail.description}</Typography>}
            </DialogContent>
            <DialogActions><Button onClick={() => setEventDetail(null)}>Cerrar</Button></DialogActions>
          </>
        )}
      </Dialog>

      {/* Crear tarea personal */}
      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 800 }}>Nueva tarea</DialogTitle>
        <DialogContent>
          <TextField autoFocus fullWidth label="Título (usa un verbo de acción)" margin="dense"
            value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
          <FormControl fullWidth size="small" sx={{ mt: 1.5 }} required error={catId === ''}>
            <InputLabel shrink>Categoría (flujo) *</InputLabel>
            <Select label="Categoría (flujo) *" notched value={catId} displayEmpty onChange={e => { setCatId(Number(e.target.value)); setCatSection(''); }}>
              <MenuItem value="" disabled><em>Selecciona una categoría…</em></MenuItem>
              <MenuItem value={0}>Personal</MenuItem>
              {categories.map(c => <MenuItem key={c.id} value={c.id}>{c.name}</MenuItem>)}
            </Select>
          </FormControl>
          {(() => {
            const secs = categories.find(c => c.id === catId)?.sections || [];
            return secs.length > 0 ? (
              <FormControl fullWidth size="small" sx={{ mt: 1.5 }}>
                <InputLabel>Sub-sección</InputLabel>
                <Select label="Sub-sección" value={catSection} onChange={e => setCatSection(String(e.target.value) === '' ? '' : Number(e.target.value))}>
                  <MenuItem value="">Sin sub-sección</MenuItem>
                  {secs.map(s => <MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>)}
                </Select>
              </FormControl>
            ) : null;
          })()}
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            «Personal» solo aparece en tu panel personal de Mis Tareas. Con otra categoría, la tarea aparece en ese flujo.
          </Typography>
          <TextField fullWidth label="Descripción" margin="dense" multiline rows={2}
            value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
          <Box sx={{ display: 'flex', gap: 1.5, mt: 1 }}>
            <FormControl fullWidth size="small" required error={!form.eisenhower}>
              <InputLabel shrink>Prioridad (Eisenhower) *</InputLabel>
              <Select label="Prioridad (Eisenhower) *" notched value={form.eisenhower} displayEmpty onChange={e => setForm({ ...form, eisenhower: e.target.value })}>
                <MenuItem value="" disabled><em>Selecciona la prioridad…</em></MenuItem>
                {EIS_ALTA.map((k) => <MenuItem key={k} value={k}>{EIS[k].label}{EIS_ALTA_NOTA[k] ? ` (${EIS_ALTA_NOTA[k]})` : ''}</MenuItem>)}
              </Select>
            </FormControl>
            <TextField fullWidth size="small" required type="datetime-local" label="Fecha deseada *" InputLabelProps={{ shrink: true }}
              error={!form.due_at}
              value={form.due_at} onChange={e => setForm({ ...form, due_at: e.target.value })} />
          </Box>
          {/* Antes esto se le ocultaba al asesor, asi que creaba la tarea pelona
              y tenia que entrar despues a configurarla. El backend no
              restringe nada de esto por rol —la lista de asignables la decide
              la configuracion del tablero, no quien pregunta—, asi que no
              habia nada que proteger (tarea 875). */}
          <InvolvedPicker users={users} involvedIds={involvedIds} setInvolvedIds={setInvolvedIds} frequent={frequent} />
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            Busca y agrega a varias personas (agrupadas por tipo). Tú siempre quedas incluido.
          </Typography>

          {/* Responsable — visible SOLO cuando hay al menos un involucrado
              distinto del creador. Obligatorio antes de crear la tarea. */}
          {involvedIds.filter(id => id && id !== MY_ID).length > 0 && (
            <FormControl fullWidth size="small" sx={{ mt: 1.5 }} required error={!newAssigneeId}>
              <InputLabel>Responsable *</InputLabel>
              <Select
                label="Responsable *"
                value={newAssigneeId || ''}
                onChange={e => setNewAssigneeId(Number(e.target.value))}
              >
                {involvedIds
                  .map(id => users.find(u => u.id === id))
                  .filter((u): u is UserOpt => !!u)
                  .map(u => (
                    <MenuItem key={u.id} value={u.id}>
                      {u.full_name}{u.id === MY_ID ? ' (yo)' : ''}
                    </MenuItem>
                  ))}
              </Select>
              <Typography variant="caption" color={newAssigneeId ? 'text.secondary' : 'error'} sx={{ mt: 0.5 }}>
                {newAssigneeId
                  ? 'Debe ser una persona involucrada. Si nadie es responsable, la tarea puede quedar en el aire.'
                  : 'Selecciona un responsable de la tarea.'}
              </Typography>
            </FormControl>
          )}

          {/* Checklist (subtareas) */}
          <Box sx={{ mt: 2 }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.5 }}>
              <ChecklistIcon fontSize="small" sx={{ color: '#D6521C' }} /> Checklist
            </Typography>
            <Box sx={{ display: 'flex', gap: 1 }}>
              <TextField fullWidth size="small" placeholder="Agregar punto del checklist…"
                value={subInput} onChange={e => setSubInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && subInput.trim()) { e.preventDefault(); setNewSubtasks(prev => [...prev, subInput.trim()]); setSubInput(''); } }} />
              <Button variant="outlined" size="small" onClick={() => { if (subInput.trim()) { setNewSubtasks(prev => [...prev, subInput.trim()]); setSubInput(''); } }}
                sx={{ whiteSpace: 'nowrap', borderColor: '#D6521C', color: '#D6521C' }}>Agregar</Button>
            </Box>
            {newSubtasks.length > 0 && (
              <Box sx={{ mt: 1 }}>
                {newSubtasks.map((s, idx) => (
                  <Box key={idx} sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 0.5, borderBottom: '1px solid #f0f0f0' }}>
                    <Typography variant="body2" sx={{ flex: 1 }}>☐ {s}</Typography>
                    <Button size="small" color="error" sx={{ minWidth: 0 }} onClick={() => setNewSubtasks(prev => prev.filter((_, i) => i !== idx))}>Quitar</Button>
                  </Box>
                ))}
              </Box>
            )}
          </Box>

          {/* Archivos adjuntos (fotos, PDF, Excel…). Tambien se pueden soltar
              encima, sin abrir el explorador (tarea 516). */}
          <Box sx={{ mt: 2, p: 1, ...estiloZonaSoltar(arrastrandoNueva) }} {...propsSoltarNueva}>
            <Button component="label" size="small" startIcon={<AttachFileIcon />} sx={{ textTransform: 'none' }}>
              Agregar archivos (fotos, PDF, Word, Excel, PowerPoint)
              <input hidden type="file" accept={ACCEPT_FILES} multiple
                onChange={e => { const fs = Array.from(e.target.files || []); if (fs.length) setNewPhotos(prev => [...prev, ...fs]); (e.target as HTMLInputElement).value = ''; }} />
            </Button>
            {newPhotos.length > 0 && (
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
                {newPhotos.map((f, idx) => (
                  <Box key={idx} sx={{ position: 'relative' }}>
                    {isImg(f.name) ? (
                      <Box component="img" src={URL.createObjectURL(f)} alt={f.name}
                        sx={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 1, border: '1px solid #ddd' }} />
                    ) : (
                      <Box sx={{ width: 120, height: 64, borderRadius: 1, border: '1px solid #ddd', p: 0.75, display: 'flex', flexDirection: 'column', justifyContent: 'center', bgcolor: '#FAFAFA' }}>
                        <Typography sx={{ fontSize: 20, lineHeight: 1 }}>{fileIcon(f.name)}</Typography>
                        <Typography variant="caption" noWrap title={f.name}>{f.name}</Typography>
                      </Box>
                    )}
                    <IconButton size="small" onClick={() => setNewPhotos(prev => prev.filter((_, i) => i !== idx))}
                      sx={{ position: 'absolute', top: -8, right: -8, bgcolor: '#fff', boxShadow: 1, p: 0.2, '&:hover': { bgcolor: '#fff' } }}>
                      <CloseIcon sx={{ fontSize: 14 }} />
                    </IconButton>
                  </Box>
                ))}
              </Box>
            )}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setCreateOpen(false); setNewPhotos([]); }}>Cancelar</Button>
          {(() => {
            const needsAssignee = involvedIds.filter(id => id && id !== MY_ID).length > 0;
            const disableCrear = creating || !form.title.trim() || catId === '' || !form.eisenhower || !form.due_at || (needsAssignee && !newAssigneeId);
            return (
              <Button
                variant="contained"
                onClick={createTask}
                disabled={disableCrear}
                startIcon={creating ? <CircularProgress size={16} sx={{ color: '#fff' }} /> : undefined}
                sx={{ bgcolor: '#D6521C', '&:hover': { bgcolor: '#B23F12' } }}
              >
                {creating ? 'Creando…' : 'Crear'}
              </Button>
            );
          })()}
        </DialogActions>
      </Dialog>

      {/* Programar tarea (futura / recurrente) */}
      <Dialog open={schedOpen} onClose={() => setSchedOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 1 }}>
          <ScheduleIcon sx={{ color: '#B07206' }} /> Programar tarea
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            La tarea se creará automáticamente en la fecha y hora que elijas. Si es recurrente, se volverá a generar en cada ciclo.
          </Typography>
          <TextField autoFocus fullWidth label="Título (usa un verbo de acción)" margin="dense"
            value={schedForm.title} onChange={e => setSchedForm({ ...schedForm, title: e.target.value })} />
          <FormControl fullWidth size="small" sx={{ mt: 1.5 }}>
            <InputLabel>Categoría (flujo)</InputLabel>
            <Select label="Categoría (flujo)" value={schedForm.board_id} onChange={e => setSchedForm({ ...schedForm, board_id: Number(e.target.value), section_id: '' })}>
              <MenuItem value={0}>Sin categoría (personal)</MenuItem>
              {categories.map(c => <MenuItem key={c.id} value={c.id}>{c.name}</MenuItem>)}
            </Select>
          </FormControl>
          {(() => {
            const secs = categories.find(c => c.id === schedForm.board_id)?.sections || [];
            return secs.length > 0 ? (
              <FormControl fullWidth size="small" sx={{ mt: 1.5 }}>
                <InputLabel>Sub-sección</InputLabel>
                <Select label="Sub-sección" value={schedForm.section_id ?? ''} onChange={e => setSchedForm({ ...schedForm, section_id: String(e.target.value) === '' ? '' : Number(e.target.value) })}>
                  <MenuItem value="">Sin sub-sección</MenuItem>
                  {secs.map(s => <MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>)}
                </Select>
              </FormControl>
            ) : null;
          })()}
          <TextField fullWidth label="Descripción" margin="dense" multiline rows={2}
            value={schedForm.description} onChange={e => setSchedForm({ ...schedForm, description: e.target.value })} />
          <Box sx={{ display: 'flex', gap: 1.5, mt: 1 }}>
            <FormControl fullWidth size="small">
              <InputLabel>Prioridad (Eisenhower)</InputLabel>
              <Select label="Prioridad (Eisenhower)" value={schedForm.eisenhower} onChange={e => setSchedForm({ ...schedForm, eisenhower: e.target.value })}>
                {Object.entries(EIS).map(([k, v]) => <MenuItem key={k} value={k}>{v.label}</MenuItem>)}
              </Select>
            </FormControl>
            <FormControl fullWidth size="small">
              <InputLabel>Repetir</InputLabel>
              <Select label="Repetir" value={schedForm.recurrence} onChange={e => setSchedForm({ ...schedForm, recurrence: e.target.value })}>
                <MenuItem value="none">Una vez</MenuItem>
                <MenuItem value="daily">Diaria</MenuItem>
                <MenuItem value="weekly">Semanal</MenuItem>
                <MenuItem value="monthly">Mensual (mismo día)</MenuItem>
                <MenuItem value="monthly_weekday">Mensual (día de la semana)</MenuItem>
                <MenuItem value="yearly">Anual</MenuItem>
              </Select>
            </FormControl>
          </Box>
          {schedForm.recurrence === 'monthly_weekday' ? (
            <Box sx={{ display: 'flex', gap: 1.5, mt: 1.5 }}>
              <FormControl fullWidth size="small">
                <InputLabel>Día</InputLabel>
                <Select label="Día" value={schedForm.recur_weekday} onChange={e => setSchedForm({ ...schedForm, recur_weekday: e.target.value })}>
                  {['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'].map((d, i) => <MenuItem key={i} value={i}>{d}</MenuItem>)}
                </Select>
              </FormControl>
            </Box>
          ) : null}
          {/* La fecha manda: de ella salen la hora y, en "día de la semana", la
              ocurrencia (si eliges el 3er lunes, se repite cada 3er lunes). */}
          <TextField fullWidth size="small" type="datetime-local" label="Primera ejecución *" InputLabelProps={{ shrink: true }} sx={{ mt: 1.5 }}
            error={!schedForm.first_run_at}
            value={schedForm.first_run_at} onChange={e => setSchedForm({ ...schedForm, first_run_at: e.target.value })} />
          <InvolvedPicker users={users} involvedIds={schedInvolved} setInvolvedIds={setSchedInvolved} frequent={frequent} />
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            Busca y agrega a varias personas (agrupadas por tipo). Tú siempre quedas incluido.
          </Typography>

          {/* Responsable — visible SOLO cuando involucras a alguien más. Cada
              tarea que genere la programación queda a cargo de esta persona. */}
          {schedInvolved.filter(id => id && id !== MY_ID).length > 0 && (
            <FormControl fullWidth size="small" sx={{ mt: 1.5 }} required error={!schedAssignee}>
              <InputLabel>Responsable *</InputLabel>
              <Select label="Responsable *" value={schedAssignee || ''} onChange={e => setSchedAssignee(Number(e.target.value))}>
                {schedInvolved
                  .map(id => users.find(u => u.id === id))
                  .filter((u): u is UserOpt => !!u)
                  .map(u => (
                    <MenuItem key={u.id} value={u.id}>
                      {u.full_name}{u.id === MY_ID ? ' (yo)' : ''}
                    </MenuItem>
                  ))}
              </Select>
              <Typography variant="caption" color={schedAssignee ? 'text.secondary' : 'error'} sx={{ mt: 0.5 }}>
                {schedAssignee
                  ? 'Cada tarea que genere esta programación quedará a cargo de esta persona.'
                  : 'Selecciona un responsable de la tarea programada.'}
              </Typography>
            </FormControl>
          )}

          {schedules.length > 0 && (
            <Box sx={{ mt: 2.5 }}>
              <Typography variant="subtitle2" fontWeight={800} sx={{ mb: 0.5 }}>Programaciones activas</Typography>
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                {schedules.map(s => (
                  <Box key={s.id} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, p: 1, border: '1px solid #eee', borderRadius: 1 }}>
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="body2" fontWeight={700} noWrap>{s.title}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {schedLabel(s)} · próxima: {s.next_run_at ? new Date(s.next_run_at).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' }) : '—'}
                        {s.assignee_name ? ` · ${Number(s.assignee_id) === MY_ID ? 'Yo' : displayTaskName(s.assignee_name)}` : ''}
                      </Typography>
                    </Box>
                    <IconButton size="small" onClick={() => deleteSchedule(s.id)}><CloseIcon sx={{ fontSize: 18 }} /></IconButton>
                  </Box>
                ))}
              </Box>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSchedOpen(false)}>Cerrar</Button>
          <Button variant="contained" onClick={createSchedule} sx={{ bgcolor: '#B07206', '&:hover': { bgcolor: '#8a5a05' } }}>Programar</Button>
        </DialogActions>
      </Dialog>

      {/* Al cerrar se recarga, aunque no se haya cambiado nada: abrir una tarea
          terminada registra que la viste, y eso es lo que la quita de la lista. */}
      {detailId && <TaskDetail id={detailId} onClose={() => { setDetailId(null); load(); }} onChanged={load} notify={notify} />}

      <Snackbar open={snack.open} autoHideDuration={4000} onClose={() => setSnack({ ...snack, open: false })} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}>
        <Alert severity={snack.sev} onClose={() => setSnack({ ...snack, open: false })}>{snack.msg}</Alert>
      </Snackbar>
    </Box>
  );
}

function TaskDetail({ id, onClose, onChanged, notify }: any) {
  const [data, setData] = useState<any>(null);
  const [comment, setComment] = useState('');
  // Menciones: la app ya tenía selector, la web no. Aquí se escribía "@Neida"
  // como texto plano y el comentario se mandaba SIN mentions, así que a Neida
  // nunca le llegaba nada: parecía que la habías avisado y no.
  const [mentions, setMentions] = useState<{ id: number; name: string }[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [newSub, setNewSub] = useState('');
  const [busy, setBusy] = useState(false);
  // Bandera específica del envío de comentario: deshabilita el botón y muestra spinner
  // mientras la petición POST está en curso para evitar envíos múltiples.
  const [sendingComment, setSendingComment] = useState(false);
  const [editing, setEditing] = useState(false);
  const [edit, setEdit] = useState<any>({ title: '', description: '', eisenhower: 'estrella', due_at: '' });
  const [editInvolved, setEditInvolved] = useState<number[]>([]);
  const [editAssignee, setEditAssignee] = useState<number>(0); // responsable principal
  const [editCat, setEditCat] = useState<number>(0); // 0 = Sin categoría
  const [cats, setCats] = useState<Array<{ id: number; name: string; board_key?: string }>>([]);
  const [users, setUsers] = useState<UserOpt[]>([]);
  const [frequent, setFrequent] = useState<number[]>([]);
  const [delAttId, setDelAttId] = useState<number | null>(null); // confirmar borrar archivo
  const [forceConfirmOpen, setForceConfirmOpen] = useState(false); // pregunta doble: completar en espera sin revisión
  // Error de Sistema (1248): captura de impacto obligatorio al cerrar y
  // registro de la decisión de recuperación (solo Dirección).
  const [impactOpen, setImpactOpen] = useState(false);
  const [impactForm, setImpactForm] = useState<any>({ impacto_tipo: 'no_cobrado', impacto_mxn: '', impacto_guias: '', familia_error: '', familia_otro: '' });
  const [recOpen, setRecOpen] = useState(false);
  const [recForm, setRecForm] = useState<any>({ recuperacion_decision: 'recuperar', recuperado_mxn: '', condonado_mxn: '', recuperacion_nota: '' });
  const [familias, setFamilias] = useState<string[]>([]);

  const reload = useCallback(async () => {
    try { const r = await axios.get(`${API_URL}/tasks/${id}`, H()); setData(r.data); } catch { /* */ }
  }, [id]);
  useEffect(() => { reload(); }, [reload]);

  // Catálogo de familias de error (lista fija + "otro"). Solo se carga una vez.
  useEffect(() => {
    if (familias.length) return;
    axios.get(`${API_URL}/tasks/error-sistema/catalogo`, H())
      .then(r => setFamilias(r.data?.familias || []))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cargar usuarios y categorías cuando el detalle es editable (para los selects inline).
  useEffect(() => {
    if (!data?.can_edit) return;
    if (users.length === 0) axios.get(`${API_URL}/tasks/assignable-users`, H()).then(r => { setUsers(r.data?.users || []); setFrequent(r.data?.frequent || []); }).catch(() => {});
    if (cats.length === 0) axios.get(`${API_URL}/tasks/categories`, H()).then(r => setCats((r.data?.categories || []).filter((c: any) => c.board_key !== 'personales'))).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.can_edit]);

  // Guarda un cambio parcial (prioridad, categoría, responsable, involucrados) sin modo edición.
  // "dirty" es solo para la sensación de guardado: cuando el usuario cambia algo
  // (que ya se guarda solo), el botón "Poner en proceso" se vuelve "Guardar".
  const [dirty, setDirty] = useState(false);
  const patch = async (payload: any) => {
    setBusy(true);
    try { await axios.put(`${API_URL}/tasks/${id}`, payload, H()); await reload(); onChanged(); setDirty(true); }
    catch (e: any) { notify(e?.response?.data?.error || 'No se pudo actualizar', 'error'); }
    finally { setBusy(false); }
  };

  const t = data?.task;
  const subs = data?.subtasks || [];
  const pending = subs.filter((s: any) => !s.done).length;
  const tt = t ? taskTime(t) : null;
  // Datos para edición inline en el detalle.
  const partIds: number[] = (data?.participants || []).map((p: any) => Number(p.id));
  const nameById = new Map<number, string>();
  (data?.participants || []).forEach((p: any) => nameById.set(Number(p.id), p.full_name));
  if (t?.created_by) nameById.set(Number(t.created_by), t.created_by_name || 'Creador');
  users.forEach(u => { if (!nameById.has(u.id)) nameById.set(u.id, u.full_name); });
  const nameOf = (uid2: number) => nameById.get(uid2) || `#${uid2}`;
  const respOptions = Array.from(new Set<number>([...(t?.created_by ? [Number(t.created_by)] : []), ...partIds, Number(t?.assignee_id) || 0].filter(Boolean)));
  const curCat = t?.board_key === 'personales' ? 0 : (Number(t?.board_id) || 0);
  const canInline = !!data?.can_edit && !editing && t?.status !== 'completed';

  const toggleSub = async (s: any) => {
    try { await axios.put(`${API_URL}/tasks/subtasks/${s.id}`, { done: !s.done }, H()); reload(); onChanged(); }
    catch (e: any) { notify(e?.response?.data?.error || 'Error', 'error'); }
  };
  const addSub = async () => {
    if (!newSub.trim()) return;
    try { await axios.post(`${API_URL}/tasks/${id}/subtasks`, { body: newSub.trim() }, H()); setNewSub(''); reload(); onChanged(); }
    catch (e: any) { notify(e?.response?.data?.error || 'No se pudo agregar', 'error'); }
  };
  const complete = async (force = false) => {
    if (pending > 0) { notify(`Completa el checklist antes de terminar (${pending} pendiente${pending === 1 ? '' : 's'}).`, 'error'); return; }
    setBusy(true);
    try {
      const res = await axios.post(`${API_URL}/tasks/${id}/complete`, force ? { force_confirm: true } : {}, H());
      // El backend responde con awaiting_confirmation=true cuando el
      // responsable termina una tarea que creó otra persona: queda en espera
      // de que el creador confirme. En ese caso NO cerramos el diálogo — el
      // creador la marca desde su propia acción.
      if (res.data?.awaiting_confirmation) {
        notify('Tarea marcada como terminada · esperando confirmación de quien la asignó', 'success');
        reload();
        onChanged();
      } else {
        notify('Tarea completada');
        onChanged();
        onClose();
      }
    } catch (e: any) {
      // Pregunta doble: la tarea ya está en espera y quien la cierra no es quien
      // la asignó → confirmar el cierre sin su revisión.
      if (e?.response?.status === 409 && e?.response?.data?.needs_force_confirm) {
        setBusy(false);
        setForceConfirmOpen(true); // abre el diálogo con diseño
        return;
      }
      // Error de Sistema sin verificación (1246): Gerencia/Dirección —super_admin
      // incluido— sí puede cerrarla, con un motivo que queda en bitácora. Antes
      // esta pantalla solo mostraba el error y dejaba a Dirección sin salida.
      const d = e?.response?.data || {};
      // Error de Sistema (1248): falta el impacto en pesos. Abrimos el diálogo
      // para capturarlo (tipo + monto + guías + familia) y reintentar el cierre.
      if (d.needs_impact) {
        setBusy(false);
        setImpactForm({
          impacto_tipo: t?.impacto_tipo && t.impacto_tipo !== 'por_determinar' ? t.impacto_tipo : 'no_cobrado',
          impacto_mxn: t?.impacto_mxn != null ? String(t.impacto_mxn) : '',
          impacto_guias: t?.impacto_guias != null ? String(t.impacto_guias) : '',
          familia_error: t?.familia_error && familias.includes(t.familia_error) ? t.familia_error : (t?.familia_error ? 'otro' : ''),
          familia_otro: t?.familia_error && !familias.includes(t.familia_error) ? t.familia_error : '',
        });
        setImpactOpen(true);
        return;
      }
      if (d.es_error_sistema && d.can_force && !force) {
        setBusy(false);
        const motivo = window.prompt('Esta tarea de Error de Sistema no tiene la verificación (folio de guía/orden nueva). Como Dirección puedes cerrarla igual; el cierre forzado queda registrado. Escribe el motivo:') || '';
        if (!motivo.trim()) { notify('Se necesita el motivo para el cierre forzado', 'error'); return; }
        setBusy(true);
        try {
          await axios.post(`${API_URL}/tasks/${id}/complete`, { force_close_sin_verificacion: true, forced_reason: motivo.trim() }, H());
          notify('Tarea cerrada · cierre forzado registrado');
          onChanged();
          onClose();
        } catch (e2: any) {
          notify(e2?.response?.data?.error || 'No se pudo cerrar', 'error');
        } finally { setBusy(false); }
        return;
      }
      notify(d.error || 'No se pudo completar', 'error');
    }
    finally { setBusy(false); }
  };
  // Captura de impacto + cierre (1248). Envía los campos de impacto junto con el
  // complete; el backend los persiste y valida. 'sin_impacto' no pide monto.
  const submitImpact = async () => {
    const tipo = impactForm.impacto_tipo;
    const familia = impactForm.familia_error === 'otro' ? String(impactForm.familia_otro || '').trim() : impactForm.familia_error;
    if (!familia) { notify('Elige la familia del error', 'error'); return; }
    if (tipo !== 'sin_impacto') {
      const monto = Number(impactForm.impacto_mxn);
      const guias = parseInt(String(impactForm.impacto_guias), 10);
      if (!(monto > 0) || !(guias > 0)) { notify('Captura monto y número de guías (o marca "sin impacto económico")', 'error'); return; }
    }
    setBusy(true);
    try {
      const payload: any = {
        impacto_tipo: tipo,
        impacto_mxn: tipo === 'sin_impacto' ? null : Number(impactForm.impacto_mxn),
        impacto_guias: tipo === 'sin_impacto' ? null : parseInt(String(impactForm.impacto_guias), 10),
        familia_error: familia,
      };
      const res = await axios.post(`${API_URL}/tasks/${id}/complete`, payload, H());
      setImpactOpen(false);
      if (res.data?.awaiting_confirmation) {
        notify('Tarea marcada como terminada · esperando confirmación de quien la asignó', 'success');
        reload(); onChanged();
      } else { notify('Tarea completada'); onChanged(); onClose(); }
    } catch (e: any) {
      const d = e?.response?.data || {};
      // Si tras capturar el impacto aún falta la verificación, Dirección puede forzar.
      if (d.es_error_sistema && d.can_force) {
        setImpactOpen(false);
        const motivo = window.prompt('Falta la verificación (folio de guía/orden nueva). Como Dirección puedes cerrarla igual; queda registrado. Motivo:') || '';
        if (!motivo.trim()) { notify('Se necesita el motivo', 'error'); setBusy(false); return; }
        try {
          await axios.post(`${API_URL}/tasks/${id}/complete`, { ...( {
            impacto_tipo: impactForm.impacto_tipo,
            impacto_mxn: impactForm.impacto_tipo === 'sin_impacto' ? null : Number(impactForm.impacto_mxn),
            impacto_guias: impactForm.impacto_tipo === 'sin_impacto' ? null : parseInt(String(impactForm.impacto_guias), 10),
            familia_error: familia,
          }), force_close_sin_verificacion: true, forced_reason: motivo.trim() }, H());
          notify('Tarea cerrada · cierre forzado registrado'); onChanged(); onClose();
        } catch (e2: any) { notify(e2?.response?.data?.error || 'No se pudo cerrar', 'error'); }
        finally { setBusy(false); }
        return;
      }
      notify(d.error || 'No se pudo completar', 'error');
    } finally { setBusy(false); }
  };

  // Registrar la decisión de recuperación (1248 punto 2) — solo Dirección.
  const submitRecuperacion = async () => {
    setBusy(true);
    try {
      await axios.post(`${API_URL}/tasks/${id}/recuperacion`, {
        recuperacion_decision: recForm.recuperacion_decision,
        recuperado_mxn: recForm.recuperado_mxn === '' ? null : Number(recForm.recuperado_mxn),
        condonado_mxn: recForm.condonado_mxn === '' ? null : Number(recForm.condonado_mxn),
        recuperacion_nota: recForm.recuperacion_nota || null,
      }, H());
      setRecOpen(false); notify('Decisión de recuperación registrada'); reload(); onChanged();
    } catch (e: any) { notify(e?.response?.data?.error || 'No se pudo registrar', 'error'); }
    finally { setBusy(false); }
  };

  // Cierre forzado PROACTIVO para Dirección en tareas de Error de Sistema, sin
  // depender de que el backend devuelva las banderas en el error (eso dejaba a
  // Dirección sin salida si algo del round-trip fallaba). No bloquea ningún
  // envío/orden/guía: solo cierra la tarea del tablero y registra quién y por qué.
  const forzarCierre = async () => {
    const motivo = window.prompt('Cierre forzado (Dirección) de una tarea de Error de Sistema sin verificación. Queda registrado quién y por qué. Escribe el motivo:') || '';
    if (!motivo.trim()) { notify('Se necesita el motivo para el cierre forzado', 'error'); return; }
    setBusy(true);
    try {
      await axios.post(`${API_URL}/tasks/${id}/complete`, { force_close_sin_verificacion: true, forced_reason: motivo.trim() }, H());
      notify('Tarea cerrada · cierre forzado registrado');
      onChanged();
      onClose();
    } catch (e: any) {
      notify(e?.response?.data?.error || 'No se pudo cerrar', 'error');
    } finally { setBusy(false); }
  };
  const reopen = async () => {
    // Error de Sistema (1246): reabrir pide motivo (por qué el error volvió). Solo
    // cuando la tarea ya estaba completada; devolver desde "en espera" no lo pide.
    let motivo: string | undefined;
    if (t?.board_name === 'Error de Sistema' && t?.status === 'completed') {
      const m = window.prompt('Motivo de la reapertura (por qué el error volvió o no quedó):') || '';
      if (!m.trim()) { notify('Se necesita el motivo para reabrir', 'error'); return; }
      motivo = m.trim();
    }
    setBusy(true);
    try {
      await axios.post(`${API_URL}/tasks/${id}/reopen`, motivo ? { motivo } : {}, H());
      notify('Tarea reabierta');
      reload();
      onChanged();
    } catch (e: any) { notify(e?.response?.data?.error || 'No se pudo reabrir', 'error'); }
    finally { setBusy(false); }
  };
  const addComment = async (): Promise<boolean> => {
    if (!comment.trim() || sendingComment) return false;
    setSendingComment(true);
    // Solo van las menciones que siguen escritas: si borras el "@Nombre" del
    // texto, no se le avisa a esa persona.
    const activeMentions = mentions.filter(m => comment.includes(`@${m.name}`)).map(m => m.id);
    try {
      await axios.post(`${API_URL}/tasks/${id}/comments`, { body: comment.trim(), mentions: activeMentions, ...citaCampos() }, H());
      setComment(''); setMentions([]); setMentionQuery(null); setCitando(null);
      reload(); onChanged(); /* comentar ya no reabre la tarea: devolver es un botón aparte */
      return true;
    }
    catch { notify('Error al comentar', 'error'); return false; }
    finally { setSendingComment(false); }
  };

  // Contestar y dar por terminada casi siempre van juntas; separarlas obliga a
  // mandar el comentario y volver a buscar el botón. Si el comentario NO se
  // guarda tampoco se completa: cerrar la tarea perdiendo lo que la persona
  // acababa de escribir es el peor final posible.
  const guardarYCompletar = async () => {
    const ok = await addComment();
    if (ok) await complete(false);
  };

  /**
   * Manda el archivo COMO COMENTARIO, igual que el "+" de la app: aparece en la
   * conversación, en su lugar cronológico y con vista previa, en vez de irse a
   * la lista de archivos donde se pierde el contexto.
   *
   * Lo que ya estaba escrito viaja como pie de foto.
   */
  const adjuntarEnComentario = async (file: File | null | undefined) => {
    if (!file || sendingComment) return;
    setSendingComment(true);
    try {
      const fd = new FormData();
      fd.append('photo', file);
      if (comment.trim()) fd.append('body', comment.trim());
      const activas = mentions.filter(m => comment.includes(`@${m.name}`)).map(m => m.id);
      if (activas.length) fd.append('mentions', JSON.stringify(activas));
      const cita = citaCampos() as any;
      if (cita.reply_to_comment_id) fd.append('reply_to_comment_id', String(cita.reply_to_comment_id));
      if (cita.reply_to_attachment_id) fd.append('reply_to_attachment_id', String(cita.reply_to_attachment_id));
      await axios.post(`${API_URL}/tasks/${id}/comments`, fd, {
        headers: { ...H().headers, 'Content-Type': 'multipart/form-data' },
      });
      setComment(''); setMentions([]); setMentionQuery(null); setCitando(null); reload(); onChanged();
    } catch { notify('No se pudo enviar el archivo', 'error'); }
    finally { setSendingComment(false); }
  };
  /**
   * Mensaje o foto que se esta citando al responder. Sin esto, en una tarea con
   * varias fotos no habia forma de decir "hablo de ESTA" y el hilo se perdia.
   */
  const [citando, setCitando] = useState<null | { tipo: 'comentario' | 'archivo'; id: number; autor: string; texto: string; url?: string | null; file_name?: string | null }>(null);
  /**
   * Al citar hay que bajar al compositor y dejar el cursor listo: quedarse
   * arriba obligaba a buscar el campo y darle click para poder escribir.
   */
  const campoComentario = useRef<HTMLInputElement | null>(null);
  const irAEscribir = () => setTimeout(() => {
    campoComentario.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    campoComentario.current?.focus();
  }, 60);
  const citaCampos = () => citando
    ? (citando.tipo === 'comentario' ? { reply_to_comment_id: citando.id } : { reply_to_attachment_id: citando.id })
    : {};
  const [histAbierto, setHistAbierto] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [editingText, setEditingText] = useState('');
  const saveEditComment = async () => {
    if (!editingText.trim() || editingCommentId == null) return;
    try {
      await axios.patch(`${API_URL}/tasks/${id}/comments/${editingCommentId}`, { body: editingText.trim() }, H());
      setEditingCommentId(null); setEditingText(''); reload(); onChanged();
    } catch { notify('Error al editar comentario', 'error'); }
  };
  const deleteComment = async (commentId: number) => {
    if (!window.confirm('¿Borrar este comentario?')) return;
    try { await axios.delete(`${API_URL}/tasks/${id}/comments/${commentId}`, H()); reload(); onChanged(); }
    catch { notify('Error al borrar comentario', 'error'); }
  };
  // Soltar archivos sobre la tarea abierta los adjunta (tarea 516).
  const { arrastrando: arrastrandoTarea, props: propsSoltarTarea } = useSoltarArchivos(
    (archivos) => uploadPhotos(archivos)
  );
  const uploadPhotos = async (files: FileList | File[] | null) => {
    if (!files || !files.length) return;
    try {
      for (const f of Array.from(files)) {
        const fd = new FormData(); fd.append('photo', f);
        await axios.post(`${API_URL}/tasks/${id}/attachments`, fd, { headers: { ...H().headers, 'Content-Type': 'multipart/form-data' } });
      }
      notify('Archivo(s) agregado(s)'); reload();
    } catch (e: any) { notify(e?.response?.data?.error || 'No se pudo subir el archivo', 'error'); }
  };
  const confirmDeletePhoto = async () => {
    if (delAttId == null) return;
    try { await axios.delete(`${API_URL}/tasks/attachments/${delAttId}`, H()); setDelAttId(null); reload(); notify('Archivo eliminado'); }
    catch (e: any) { notify(e?.response?.data?.error || 'No se pudo eliminar', 'error'); setDelAttId(null); }
  };
  const fmtDate = (iso?: string) => { try { return iso ? new Date(iso).toLocaleString('es-MX') : '—'; } catch { return '—'; } };
  // ISO → 'YYYY-MM-DDTHH:mm' para el input datetime-local (hora local).
  const toLocalInput = (iso?: string) => {
    if (!iso) return '';
    try { const d = new Date(iso); const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    } catch { return ''; }
  };
  const durTxt = (a?: string, b?: string) => {
    if (!a || !b) return null;
    return fmtDur(businessMs(new Date(a).getTime(), new Date(b).getTime()));
  };
  const openEdit = () => {
    setEdit({ title: t.title || '', description: t.description || '', eisenhower: t.eisenhower || 'estrella', due_at: toLocalInput(t.due_at) });
    // Categoría actual: 0 (Sin categoría) si es tablero personal.
    setEditCat(t.board_key === 'personales' ? 0 : (Number(t.board_id) || 0));
    // Involucrados actuales (participantes). El creador siempre queda incluido.
    const parts = (data.participants || []).map((p: any) => Number(p.id));
    setEditInvolved(parts.length ? parts : (t.created_by ? [Number(t.created_by)] : []));
    setEditAssignee(Number(t.assignee_id) || 0); // responsable actual
    if (users.length === 0) axios.get(`${API_URL}/tasks/assignable-users`, H()).then(r => { setUsers(r.data?.users || []); setFrequent(r.data?.frequent || []); }).catch(() => {});
    if (cats.length === 0) axios.get(`${API_URL}/tasks/categories`, H()).then(r => setCats((r.data?.categories || []).filter((c: any) => c.board_key !== 'personales'))).catch(() => {});
    setEditing(true);
  };
  const saveEdit = async () => {
    if (!edit.title.trim()) { notify('El título es obligatorio', 'error'); return; }
    setBusy(true);
    try {
      // El responsable debe estar entre los involucrados.
      const involved = Array.from(new Set<number>([...editInvolved, ...(editAssignee ? [editAssignee] : [])]));
      const payload: any = {
        title: edit.title.trim(), description: edit.description || null,
        eisenhower: edit.eisenhower, due_at: edit.due_at || null,
        board_id: editCat || null, // 0 = Sin categoría (personal)
        involved_ids: involved,
        ...(editAssignee ? { assignee_id: editAssignee } : {}),
      };
      await axios.put(`${API_URL}/tasks/${id}`, payload, H());
      setEditing(false); notify('Tarea actualizada'); reload(); onChanged();
    } catch (e: any) { notify(e?.response?.data?.error || 'No se pudo editar', 'error'); }
    finally { setBusy(false); }
  };

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      {!t ? <DialogContent><CircularProgress /></DialogContent> : (
        <>
          <DialogTitle sx={{ pr: 6 }}>
            <Box sx={{ display: 'flex', gap: 0.5, mb: 0.5 }}>
              <Chip label={EIS[t.eisenhower]?.short} size="small" sx={{ height: 20, bgcolor: EIS[t.eisenhower]?.bg, color: EIS[t.eisenhower]?.color, fontWeight: 700 }} />
              {t.status === 'completed' && <Chip label="✅ Completada" size="small" color="success" />}
              {t.status === 'awaiting_confirmation' && <Chip label={etiquetaEspera(t, true)} size="small" sx={{ bgcolor: esperaMiConfirmacion(t) ? '#FDE7C7' : '#FBE9D0', color: esperaMiConfirmacion(t) ? '#8A4B00' : '#B07206', fontWeight: 700 }} />}
            </Box>
            <Typography fontWeight={800} fontSize={17}>
              <Box component="span" sx={{ color: '#8A8A8A', mr: 0.6 }}>#{t.id}</Box>
              <LinkifyTickets text={t.title} onNavigate={onClose} />
            </Typography>
            {data.can_edit && !editing && t.status !== 'completed' && (
              <IconButton onClick={openEdit} title="Editar" sx={{ position: 'absolute', right: 44, top: 8, color: '#D6521C' }}><EditIcon /></IconButton>
            )}
            <IconButton onClick={onClose} sx={{ position: 'absolute', right: 8, top: 8 }}><CloseIcon /></IconButton>
          </DialogTitle>
          <DialogContent dividers sx={estiloZonaSoltar(arrastrandoTarea)} {...propsSoltarTarea}>
            {arrastrandoTarea && (
              <Typography sx={{ textAlign: 'center', color: '#F05A28', fontWeight: 700, py: 1 }}>
                Suelta aquí para adjuntar a la tarea
              </Typography>
            )}
            {editing ? (
              <Box sx={{ mb: 2, p: 1.5, bgcolor: '#FFF9F5', border: '1px solid #F3D9CC', borderRadius: 1.5 }}>
                <TextField fullWidth size="small" label="Título" margin="dense"
                  value={edit.title} onChange={e => setEdit({ ...edit, title: e.target.value })} />
                <TextField fullWidth size="small" label="Descripción" margin="dense" multiline rows={2}
                  value={edit.description} onChange={e => setEdit({ ...edit, description: e.target.value })} />
                <Box sx={{ display: 'flex', gap: 1.5, mt: 1 }}>
                  <FormControl fullWidth size="small">
                    <InputLabel>Prioridad (Eisenhower)</InputLabel>
                    <Select label="Prioridad (Eisenhower)" value={edit.eisenhower} onChange={e => setEdit({ ...edit, eisenhower: e.target.value })}>
                      {Object.entries(EIS).map(([k, v]) => <MenuItem key={k} value={k}>{v.label}</MenuItem>)}
                    </Select>
                  </FormControl>
                  <TextField fullWidth size="small" type="datetime-local" label="Fecha deseada" InputLabelProps={{ shrink: true }}
                    value={edit.due_at} onChange={e => setEdit({ ...edit, due_at: e.target.value })} />
                </Box>
                <FormControl fullWidth size="small" sx={{ mt: 1.5 }}>
                  <InputLabel>Categoría (flujo)</InputLabel>
                  <Select label="Categoría (flujo)" value={editCat} onChange={e => setEditCat(Number(e.target.value))}>
                    <MenuItem value={0}>Sin categoría (personal)</MenuItem>
                    {cats.map(c => <MenuItem key={c.id} value={c.id}>{c.name}</MenuItem>)}
                  </Select>
                </FormControl>
                <InvolvedPicker users={users} involvedIds={editInvolved} setInvolvedIds={setEditInvolved}
                  fixedId={Number(t.created_by) || undefined} fixedLabel={t.created_by_name || 'Creador'} frequent={frequent} />
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                  El creador siempre queda incluido. Agrega a quien deba participar.
                </Typography>
                <FormControl fullWidth size="small" sx={{ mt: 1.5 }}>
                  <InputLabel>Responsable principal</InputLabel>
                  <Select label="Responsable principal" value={editAssignee || ''} onChange={e => setEditAssignee(Number(e.target.value))}>
                    {(() => {
                      // Opciones: el creador + los involucrados (nombres desde users).
                      const ids = Array.from(new Set<number>([...(t.created_by ? [Number(t.created_by)] : []), ...editInvolved, ...(editAssignee ? [editAssignee] : [])]));
                      return ids.map(uid2 => {
                        const u = users.find(x => x.id === uid2);
                        const name = u?.full_name || (uid2 === Number(t.created_by) ? (t.created_by_name || 'Creador') : `#${uid2}`);
                        return <MenuItem key={uid2} value={uid2}>{name}</MenuItem>;
                      });
                    })()}
                  </Select>
                </FormControl>
                <Box sx={{ display: 'flex', gap: 1, mt: 1.5, justifyContent: 'flex-end' }}>
                  <Button size="small" onClick={() => setEditing(false)} disabled={busy}>Cancelar</Button>
                  <Button size="small" variant="contained" onClick={saveEdit} disabled={busy} sx={{ bgcolor: '#D6521C', '&:hover': { bgcolor: '#B23F12' } }}>Guardar</Button>
                </Box>
              </Box>
            ) : (
              t.description && <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5, whiteSpace: 'pre-wrap' }}><LinkifyTickets text={t.description} onNavigate={onClose} /></Typography>
            )}
            {!editing && (canInline ? (
              // ── Edición inline: prioridad, categoría, responsable, involucrados ──
              //
              // Plegada, igual que en la app. Abierta empujaba hacia abajo lo que
              // uno viene a ver —la descripción, los comentarios y el botón de
              // terminar—, y en el 90% de las veces que se abre una tarea no se
              // viene a cambiar el responsable. El encabezado dice lo elegido,
              // así que no hay que desplegar para consultarlo.
              <Accordion disableGutters elevation={0}
                sx={{ mb: 1.5, bgcolor: '#FBF8F4', border: '1px solid #ECE4D8', borderRadius: 1.5,
                      '&:before': { display: 'none' } }}>
                <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" fontWeight={700}>Prioridad, categoría y responsable</Typography>
                    <Typography variant="caption" color="text.secondary" noWrap>
                      {(EIS as any)[t.eisenhower]?.label || '—'}
                      {' · '}{cats.find((c: any) => c.id === curCat)?.name || 'Personal'}
                      {' · '}{displayTaskName(t.assignee_name) || '—'}
                      {partIds.length > 1 ? ` · ${partIds.length} involucrados` : ''}
                    </Typography>
                  </Box>
                </AccordionSummary>
                <AccordionDetails sx={{ pt: 0 }}>
                <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.25 }}>
                  <FormControl size="small" fullWidth>
                    <InputLabel>Prioridad</InputLabel>
                    <Select label="Prioridad" value={t.eisenhower} disabled={busy} onChange={e => patch({ eisenhower: e.target.value })}>
                      {Object.entries(EIS).map(([k, v]) => <MenuItem key={k} value={k}>{v.label}</MenuItem>)}
                    </Select>
                  </FormControl>
                  <FormControl size="small" fullWidth>
                    <InputLabel>Categoría</InputLabel>
                    <Select label="Categoría" value={curCat} disabled={busy} onChange={e => patch({ board_id: Number(e.target.value) || null })}>
                      <MenuItem value={0}>Sin categoría (personal)</MenuItem>
                      {cats.map(c => <MenuItem key={c.id} value={c.id}>{c.name}</MenuItem>)}
                    </Select>
                  </FormControl>
                  <FormControl size="small" fullWidth>
                    <InputLabel>Responsable</InputLabel>
                    <Select label="Responsable" value={Number(t.assignee_id) || ''} disabled={busy}
                      onChange={e => { const nid = Number(e.target.value); patch({ assignee_id: nid, involved_ids: Array.from(new Set<number>([...partIds, nid])) }); }}>
                      {respOptions.map(uid2 => <MenuItem key={uid2} value={uid2}>{nameOf(uid2)}</MenuItem>)}
                    </Select>
                  </FormControl>
                  <Box sx={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 0.25 }}>
                    {t.created_by_name && <Typography variant="caption" color="text.secondary"><b>Asignada por:</b> {displayTaskName(t.created_by_name)}</Typography>}
                    {t.due_at && <Typography variant="caption" color={t.overdue ? 'error.main' : 'text.secondary'}><b>Fecha deseada:</b> {fmtDate(t.due_at)}</Typography>}
                  </Box>
                </Box>
                <InvolvedPicker users={users} involvedIds={partIds}
                  setInvolvedIds={(ids: number[]) => patch({ involved_ids: ids, assignee_id: Number(t.assignee_id) || undefined })}
                  fixedId={Number(t.created_by) || undefined} fixedLabel={t.created_by_name || 'Creador'} frequent={frequent} />
                </AccordionDetails>
              </Accordion>
            ) : (
              <>
                <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', mb: 1.5 }}>
                  <Typography variant="body2"><b>Responsable:</b> {displayTaskName(t.assignee_name) || "—"}</Typography>
                  {t.created_by_name && <Typography variant="body2"><b>Asignada por:</b> {displayTaskName(t.created_by_name)}</Typography>}
                  {t.due_at && <Typography variant="body2" color={t.overdue ? 'error.main' : 'inherit'}><b>Fecha deseada:</b> {fmtDate(t.due_at)}</Typography>}
                </Box>
                {(data.participants || []).length > 0 && (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap', mb: 1.5 }}>
                    <Typography variant="body2" fontWeight={700}>Involucrados:</Typography>
                    {(data.participants || []).map((p: any) => (
                      <Chip key={p.id} label={p.full_name} size="small" sx={{ bgcolor: '#EDE7F6', color: '#5E35B1', fontWeight: 600 }} />
                    ))}
                  </Box>
                )}
              </>
            ))}
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mb: 2, p: 1.25, bgcolor: '#F7F4EF', borderRadius: 1.5, border: '1px solid #ECE4D8' }}>
              <Typography variant="body2"><b>Creada:</b> {fmtDate(t.created_at)}</Typography>
              {t.started_at && <Typography variant="body2"><b>En proceso desde:</b> {fmtDate(t.started_at)}</Typography>}
              {t.commitment_date && <Typography variant="body2"><b>Fecha compromiso:</b> {fmtDate(t.commitment_date)}</Typography>}
              {t.completed_at && <Typography variant="body2"><b>Terminada:</b> {fmtDate(t.completed_at)}</Typography>}
              {/* KPIs de tiempo */}
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 0.5 }}>
                {t.started_at && durTxt(t.created_at, t.started_at) && (
                  <Chip size="small" label={`⏳ Tardó ${durTxt(t.created_at, t.started_at)} en iniciar`} sx={{ fontWeight: 600 }} />
                )}
                {t.started_at && (
                  <Chip size="small" color={t.completed_at ? 'success' : 'warning'}
                    label={`⚙️ En proceso ${durTxt(t.started_at, t.completed_at || new Date().toISOString())}`} sx={{ fontWeight: 600 }} />
                )}
                {tt && <Chip size="small" icon={<AccessTimeIcon />} color={tt.done ? 'success' : 'default'}
                  label={tt.done ? `Total: ${fmtDur(tt.ms)}` : `${fmtDur(tt.ms)} transcurrido`} sx={{ fontWeight: 700 }} />}
                {t.completed_at && t.commitment_date && (
                  new Date(t.completed_at).getTime() <= new Date(t.commitment_date).getTime()
                    ? <Chip size="small" color="success" label="✅ A tiempo" sx={{ fontWeight: 700 }} />
                    : <Chip size="small" color="error" label="⚠️ Fuera de compromiso" sx={{ fontWeight: 700 }} />
                )}
              </Box>
            </Box>

            <Typography fontWeight={800} fontSize={14} sx={{ mb: 0.5 }}>Checklist {subs.length > 0 && `(${subs.length - pending}/${subs.length})`}</Typography>
            {subs.length > 0 && <LinearProgress variant="determinate" value={subs.length ? ((subs.length - pending) / subs.length) * 100 : 0} sx={{ mb: 1, borderRadius: 1 }} />}
            {subs.length === 0 ? <Typography variant="caption" color="text.secondary">Sin subtareas todavía.</Typography> :
              subs.map((s: any) => (
                <Box key={s.id} sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, py: 0.25 }}>
                  <Checkbox size="small" checked={!!s.done} onChange={() => toggleSub(s)} disabled={t.status === 'completed'} sx={{ p: 0.5 }} />
                  <Typography variant="body2" sx={{ flex: 1, textDecoration: s.done ? 'line-through' : 'none', color: s.done ? 'text.disabled' : 'text.primary' }}>{s.body}</Typography>
                </Box>
              ))}
            {t.status !== 'completed' && (
              <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
                <TextField fullWidth size="small" placeholder="Nueva subtarea…" value={newSub} onChange={e => setNewSub(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addSub(); }} />
                <Button variant="outlined" size="small" onClick={addSub} disabled={!newSub.trim()} sx={{ textTransform: 'none', borderColor: '#D6521C', color: '#D6521C' }}>Agregar</Button>
              </Box>
            )}

            <Divider sx={{ my: 2 }} />
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
              <Typography fontWeight={800} fontSize={14}>Conversación</Typography>
              <Button component="label" size="small" startIcon={<AttachFileIcon />} sx={{ textTransform: 'none' }}>
                Agregar archivo
                <input hidden type="file" accept={ACCEPT_FILES} multiple onChange={e => uploadPhotos(e.target.files)} />
              </Button>
            </Box>
            {/* Videos con su tira de cuadros, aparte del hilo: un video corto
                genera hasta 12 cuadros y sueltos sepultarían la conversación. */}
            <VideosAdjuntos scope="task" refId={data.id} />

            {(data.comments || []).length === 0 && (data.attachments || []).length === 0 && (
              <Typography variant="caption" color="text.secondary">Sin comentarios todavía.</Typography>
            )}
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
              {/* Comentarios y archivos en un solo hilo, por hora. Las fotos que
                  llegan con el ticket ya no se quedan en una bandeja aparte:
                  aparecen donde toca en la conversación. El video y sus cuadros
                  se excluyen: ya salen arriba agrupados. */}
              {([
                ...((data.comments || []) as any[]).map((c: any) => ({ tipo: 'c' as const, at: c.created_at, dato: c })),
                ...((data.attachments || []) as any[])
                  .filter((a: any) => !a.parent_id && !String(a.mime_type || '').startsWith('video/'))
                  .map((a: any) => ({ tipo: 'a' as const, at: a.created_at, dato: a })),
              ]).sort((x, y) => new Date(x.at || 0).getTime() - new Date(y.at || 0).getTime()).map(item => {
                const esArchivo = item.tipo === 'a';
                const d = item.dato;
                const autorId = esArchivo ? d.uploaded_by : d.author_id;
                // Un archivo que copió Cajito lleva el id de un super admin para
                // los permisos, pero no lo subió esa persona: el nombre lo dice.
                const porCajito = esArchivo && (d as any).por_cajito === true;
                const autorNombre = porCajito ? 'Cajito' : (esArchivo ? d.uploaded_by_name : d.author_name);
                const mine = !porCajito && MY_ID > 0 && Number(autorId) === Number(MY_ID);
                const nameColor = authorColor(autorId, autorNombre);
                const responder = () => {
                  setCitando(esArchivo
                    ? { tipo: 'archivo', id: d.id, autor: autorNombre || '—', texto: '', url: d.url, file_name: d.file_name }
                    : { tipo: 'comentario', id: d.id, autor: autorNombre || '—', texto: d.body || '', url: d.attachment_url });
                  irAEscribir();
                };
                return (
                  <Box key={`${item.tipo}-${d.id}`} id={`hilo-${item.tipo}-${d.id}`}
                    sx={{ display: 'flex', justifyContent: mine ? 'flex-end' : 'flex-start', '&:hover .accHilo': { opacity: 1 } }}>
                    <Box sx={{
                      maxWidth: '78%',
                      px: 1.25, py: 0.75,
                      borderRadius: 2,
                      borderTopRightRadius: mine ? 0.5 : 2,
                      borderTopLeftRadius: mine ? 2 : 0.5,
                      bgcolor: mine ? '#DCF8C6' : '#F1F0F0',
                    }}>
                      {!mine && (
                        <Typography sx={{ fontSize: 11.5, fontWeight: 800, color: nameColor, mb: 0.25 }}>
                          {autorNombre || '—'}
                        </Typography>
                      )}

                      {/* Lo que se está citando: se puede clickear para saltar al original. */}
                      {!esArchivo && !!d.reply && (
                        <Box onClick={() => {
                            const el = document.getElementById(d.reply.tipo === 'archivo' ? `hilo-a-${d.reply.id}` : `hilo-c-${d.reply.id}`);
                            el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                          }}
                          sx={{ display: 'flex', gap: 1, alignItems: 'center', cursor: 'pointer', mb: 0.5, p: 0.75,
                                borderLeft: '3px solid #D6521C', borderRadius: 1, bgcolor: 'rgba(0,0,0,0.05)' }}>
                          <Box sx={{ minWidth: 0, flex: 1 }}>
                            <Typography sx={{ fontSize: 11, fontWeight: 800, color: '#D6521C' }}>{d.reply.autor}</Typography>
                            <Typography noWrap sx={{ fontSize: 11.5, color: '#555' }}>
                              {d.reply.tipo === 'archivo'
                                ? `${isImg(d.reply.file_name) ? '📷 Foto' : `${fileIcon(d.reply.file_name)} ${d.reply.file_name}`}`
                                : (d.reply.texto || (d.reply.url ? '📷 Foto' : '—'))}
                            </Typography>
                          </Box>
                          {!!d.reply.url && isImg(d.reply.file_name || d.reply.url || '') && (
                            <Box component="img" src={d.reply.url} alt="" sx={{ width: 38, height: 38, objectFit: 'cover', borderRadius: 0.75 }} />
                          )}
                        </Box>
                      )}

                      {esArchivo ? (
                        <a href={d.url || '#'} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>
                          {isImg(d.file_name) ? (
                            <Box component="img" src={d.url} alt={d.file_name || 'foto'}
                              sx={{ maxWidth: 220, maxHeight: 220, borderRadius: 1, display: 'block' }} />
                          ) : (
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 0.5 }}>
                              <Typography sx={{ fontSize: 26, lineHeight: 1 }}>{fileIcon(d.file_name)}</Typography>
                              <Box sx={{ minWidth: 0 }}>
                                <Typography variant="body2" noWrap title={d.file_name} sx={{ maxWidth: 220 }}>{d.file_name}</Typography>
                                <Typography variant="caption" color="primary">Abrir</Typography>
                              </Box>
                            </Box>
                          )}
                        </a>
                      ) : editingCommentId === d.id ? (
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 220 }}>
                          <TextField
                            fullWidth size="small" multiline autoFocus
                            value={editingText}
                            onChange={e => setEditingText(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveEditComment(); } }}
                            sx={{ bgcolor: '#fff', borderRadius: 1 }}
                          />
                          <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end' }}>
                            <IconButton size="small" onClick={() => { setEditingCommentId(null); setEditingText(''); }} title="Cancelar"><CloseIcon fontSize="small" /></IconButton>
                            <IconButton size="small" color="primary" onClick={saveEditComment} disabled={!editingText.trim()} title="Guardar"><CheckIcon fontSize="small" /></IconButton>
                          </Box>
                        </Box>
                      ) : (
                        <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', color: mine ? '#0B3D1E' : '#1a1a1a' }}>
                          {d.body}
                        </Typography>
                      )}
                      {/* Un comentario puede traer archivo (los de Grupo Rino
                          llegan asi). Sin esto el comentario decia "Adjunto un
                          archivo" y no habia archivo por ningun lado. */}
                      {!esArchivo && !!d.attachment_url && <ComentarioAdjunto url={d.attachment_url} />}
                      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 0.5, mt: 0.25 }}>
                        <IconButton className="accHilo" size="small" sx={{ p: 0.25, color: '#5E35B1', opacity: 0.35 }}
                          onClick={responder} title="Responder a esto">
                          <ReplyIcon sx={{ fontSize: 15 }} />
                        </IconButton>
                        {esArchivo ? (
                          <IconButton className="accHilo" size="small" sx={{ p: 0.25, color: '#C0392B', opacity: 0.35 }}
                            onClick={() => setDelAttId(d.id)} title="Eliminar archivo"><DeleteIcon sx={{ fontSize: 15 }} /></IconButton>
                        ) : mine && editingCommentId !== d.id && (
                          <>
                            <IconButton size="small" sx={{ p: 0.25, color: '#3A7D53' }} onClick={() => { setEditingCommentId(d.id); setEditingText(d.body); }} title="Editar"><EditIcon sx={{ fontSize: 14 }} /></IconButton>
                            <IconButton size="small" sx={{ p: 0.25, color: '#C0392B' }} onClick={() => deleteComment(d.id)} title="Borrar"><DeleteIcon sx={{ fontSize: 14 }} /></IconButton>
                          </>
                        )}
                        <Typography sx={{ fontSize: 10.5, color: mine ? '#3A7D53' : '#9AA0A6' }}>
                          {!esArchivo && d.edited_at ? `editado · ${fmtDate(d.edited_at)}` : fmtDate(d.created_at)}
                        </Typography>
                      </Box>
                    </Box>
                  </Box>
                );
              })}
            </Box>
            {/* Selector de @menciones: los involucrados de la tarea. */}
            {mentionQuery !== null && (() => {
              const q = mentionQuery.toLowerCase();
              const opts = ((data?.participants || []) as any[])
                .filter(p => Number(p.id) !== MY_ID && String(p.full_name || '').toLowerCase().includes(q))
                .slice(0, 6);
              if (opts.length === 0) return null;
              return (
                <Paper variant="outlined" sx={{ mt: 1, borderColor: '#D1C4E9', overflow: 'hidden' }}>
                  {opts.map((p: any) => (
                    <Box key={p.id}
                      onClick={() => {
                        // Se sustituye el "@loQueIbaEscribiendo" por el nombre completo.
                        setComment(prev => prev.replace(/@[^@\s]*$/, `@${p.full_name} `));
                        setMentions(prev => prev.some(x => x.id === Number(p.id)) ? prev : [...prev, { id: Number(p.id), name: p.full_name }]);
                        setMentionQuery(null);
                      }}
                      sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 1, cursor: 'pointer',
                            '&:hover': { bgcolor: 'rgba(94,53,177,0.08)' } }}>
                      <AlternateEmailIcon sx={{ fontSize: 15, color: '#5E35B1' }} />
                      <Typography variant="body2" fontWeight={600}>{p.full_name}</Typography>
                    </Box>
                  ))}
                </Paper>
              );
            })()}
            {/* A quién le estás contestando, visible mientras escribes. */}
            {!!citando && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1.5, p: 1,
                         borderLeft: '3px solid #D6521C', borderRadius: 1, bgcolor: '#FFF3EC' }}>
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Typography sx={{ fontSize: 11, fontWeight: 800, color: '#D6521C' }}>
                    Respondiendo a {citando.autor}
                  </Typography>
                  <Typography noWrap sx={{ fontSize: 12, color: '#555' }}>
                    {citando.tipo === 'archivo'
                      ? (isImg(citando.file_name || '') ? '📷 Foto' : `${fileIcon(citando.file_name || '')} ${citando.file_name}`)
                      : (citando.texto || (citando.url ? '📷 Foto' : '—'))}
                  </Typography>
                </Box>
                {!!citando.url && isImg(citando.file_name || citando.url || '') && (
                  <Box component="img" src={citando.url} alt="" sx={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 0.75 }} />
                )}
                <IconButton size="small" onClick={() => setCitando(null)} title="Quitar la cita">
                  <CloseIcon sx={{ fontSize: 16 }} />
                </IconButton>
              </Box>
            )}
            <Box sx={{ display: 'flex', gap: 1, mt: 1.5, alignItems: 'flex-end' }}>
              {/* "+" a la IZQUIERDA del campo, como en WhatsApp: el archivo se
                  manda dentro del comentario y sale en la conversación. */}
              <input type="file" id={`adj-com-${id}`} style={{ display: 'none' }}
                onChange={e => { adjuntarEnComentario(e.target.files?.[0]); e.target.value = ''; }} />
              <Tooltip title="Adjuntar foto o archivo al comentario">
                <span>
                  <IconButton disabled={sendingComment}
                    onClick={() => document.getElementById(`adj-com-${id}`)?.click()}
                    sx={{ color: '#F05A28', border: '1px solid #F0B79A', bgcolor: '#FFF3EC' }}>
                    <AddIcon />
                  </IconButton>
                </span>
              </Tooltip>
              <TextField
                fullWidth
                size="small"
                multiline
                maxRows={6}
                inputRef={campoComentario}
                placeholder={sendingComment ? 'Enviando comentario…' : 'Deja un comentario…  (@ para mencionar · Shift+Enter = salto de línea)'}
                value={comment}
                onChange={e => {
                  const v = e.target.value;
                  setComment(v);
                  // Se abre el selector mientras se escribe después de una @ y
                  // se cierra en cuanto hay un espacio o se borra la arroba.
                  const m = /@([^@\s]*)$/.exec(v);
                  setMentionQuery(m ? m[1] : null);
                }}
                onKeyDown={e => {
                  if (e.key === 'Escape') { setMentionQuery(null); return; }
                  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!sendingComment) addComment(); }
                }}
                disabled={sendingComment}
              />
              <IconButton color="primary" onClick={addComment} disabled={sendingComment || !comment.trim()}>
                {sendingComment ? <CircularProgress size={18} /> : <SendIcon />}
              </IconButton>
            </Box>

            <Divider sx={{ my: 2 }} />
            {/* Plegado a los 2 últimos movimientos: el historial crece con cada
                comentario y empujaba fuera de la vista lo que sí se lee. */}
            {(() => {
              const acts = (data.activity || []) as any[];
              const visibles = histAbierto ? acts : acts.slice(0, 2);
              return (
                <>
                  <Box onClick={() => acts.length > 2 && setHistAbierto(v => !v)}
                    sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 1, cursor: acts.length > 2 ? 'pointer' : 'default' }}>
                    <Typography fontWeight={800} fontSize={14}>Historial de la tarea</Typography>
                    {acts.length > 2 && (
                      <>
                        <ExpandMoreIcon sx={{ fontSize: 18, color: '#5F6368', transform: histAbierto ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }} />
                        <Typography variant="caption" color="text.secondary">
                          {histAbierto ? 'ocultar' : `ver los ${acts.length}`}
                        </Typography>
                      </>
                    )}
                  </Box>
                  {acts.length === 0 ? (
                    <Typography variant="caption" color="text.secondary">Sin actividad.</Typography>
                  ) : (
                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                      {visibles.map((a: any) => (
                        <Box key={a.id} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
                          <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: a.action === 'completed' ? '#2E7D46' : '#D6521C', mt: 0.75, flex: 'none' }} />
                          <Box sx={{ flex: 1 }}>
                            <Typography variant="body2">{actLabel(a)}</Typography>
                            <Typography variant="caption" color="text.secondary">{a.actor_name || '—'} · {fmtDate(a.created_at)}</Typography>
                          </Box>
                        </Box>
                      ))}
                      {!histAbierto && acts.length > 2 && (
                        <Button size="small" onClick={() => setHistAbierto(true)} sx={{ alignSelf: 'flex-start', textTransform: 'none' }}>
                          Ver los {acts.length - 2} movimientos anteriores
                        </Button>
                      )}
                    </Box>
                  )}
                </>
              );
            })()}
          </DialogContent>
          <DialogActions>
            {/* Sensación de guardado: al cambiar algo (que ya se guarda solo), el
                botón de terminar se convierte en "Guardar". */}
            {dirty && t.status !== 'completed' && (
              <Button variant="contained" startIcon={<CheckCircleIcon />} disabled={busy}
                onClick={() => { setDirty(false); notify('✓ Cambios guardados'); }}
                sx={{ bgcolor: '#2E7D46', '&:hover': { bgcolor: '#25683a' } }}>
                Guardar
              </Button>
            )}
            {/* Ya no hay paso de "Poner en proceso": se termina directo. El
                botón solo aparecía con la tarea iniciada, y por eso todos la
                iniciaban y la terminaban en el mismo momento —la mediana entre
                una cosa y otra era de 6 segundos—. Era un trámite, no un dato. */}
            {!dirty && t.status !== 'completed' && (() => {
              // ── Doble confirmación ──
              // Si el creador y el responsable son distintos, el responsable
              // manda la tarea a "Esperando confirmación" y solo el creador
              // (o gerencia) la cierra en un segundo paso.
              const creatorId = Number(t.created_by) || 0;
              const assigneeId = Number(t.assignee_id) || 0;
              const iAmCreator = creatorId > 0 && creatorId === MY_ID;
              const canManageTask = !!data?.can_edit;
              const differentCreator = creatorId > 0 && assigneeId > 0 && creatorId !== assigneeId;
              const isAwaiting = t.status === 'awaiting_confirmation';

              if (isAwaiting) {
                const canConfirm = iAmCreator || canManageTask;
                return (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    <Chip size="small"
                      label={iAmCreator ? '⏳ Esperando TU confirmación · revísala y ciérrala' : '⏳ En espera de confirmación de quien la asignó'}
                      sx={{ bgcolor: iAmCreator ? '#FDE7C7' : '#FBE9D0', color: iAmCreator ? '#8A4B00' : '#B07206', fontWeight: 700 }} />
                    <Button variant="contained" color={canConfirm ? 'success' : 'warning'} startIcon={<CheckCircleIcon />}
                      onClick={() => complete(false)} disabled={busy || pending > 0}>
                      {pending > 0 ? `Completa el checklist (${pending})` : (canConfirm ? 'Confirmar y cerrar' : 'Completar (en espera)')}
                    </Button>
                    {/* Devolver: antes esto se lograba comentando, y por eso un
                        "Enterada" le regresaba la tarea al responsable. Ahora
                        regresar es una decisión con su propio botón. */}
                    {canConfirm && (
                      <Button variant="outlined" startIcon={<ReplayIcon />} disabled={busy}
                        onClick={() => { if (window.confirm('¿No quedó? La tarea vuelve a pendientes del responsable y se reanuda el conteo de tiempo.')) reopen(); }}
                        sx={{ borderColor: '#B07206', color: '#B07206' }}>
                        Devolver a pendientes
                      </Button>
                    )}
                  </Box>
                );
              }

              const label = differentCreator && !iAmCreator
                ? (pending > 0 ? `Completa el checklist (${pending})` : 'Marcar terminada')
                : (pending > 0 ? `Completa el checklist (${pending})` : 'Completar');

              // Con un comentario escrito aparecen las DOS salidas: guardar solo
              // el comentario, o guardarlo y cerrar la tarea de una vez.
              if (comment.trim() && pending === 0) {
                return (
                  <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    <Button variant="outlined" startIcon={<SendIcon />} disabled={busy || sendingComment}
                      onClick={() => { addComment(); }}>
                      Guardar
                    </Button>
                    <Button variant="contained" color="success" startIcon={<CheckCircleIcon />}
                      disabled={busy || sendingComment} onClick={guardarYCompletar}>
                      {differentCreator && !iAmCreator ? 'Guardar y terminar' : 'Guardar y completar'}
                    </Button>
                  </Box>
                );
              }

              return (
                <Button variant="contained" color="success" startIcon={<CheckCircleIcon />} onClick={() => complete(false)} disabled={busy || pending > 0}>
                  {label}
                </Button>
              );
            })()}
            {t.status === 'completed' && (data.can_edit || Number(t.assignee_id) === MY_ID || (data.participants || []).some((p: any) => Number(p.id) === MY_ID)) && (
              <Button variant="outlined" startIcon={<RefreshIcon />} onClick={reopen} disabled={busy}
                sx={{ borderColor: '#B07206', color: '#B07206' }}>
                Reabrir
              </Button>
            )}
            {PUEDE_VER_EQUIPO && t.board_name === 'Error de Sistema' && !t.creada_por_cajito && t.status !== 'completed' && (
              <Button variant="text" color="error" disabled={busy} onClick={forzarCierre} sx={{ fontWeight: 700 }}>
                Cerrar sin verificación (Dirección)
              </Button>
            )}
            {PUEDE_VER_EQUIPO && t.board_name === 'Error de Sistema' && !t.creada_por_cajito && (
              <Button variant="text" disabled={busy} onClick={() => {
                setRecForm({
                  recuperacion_decision: t.recuperacion_decision || 'recuperar',
                  recuperado_mxn: t.recuperado_mxn != null ? String(t.recuperado_mxn) : '',
                  condonado_mxn: t.condonado_mxn != null ? String(t.condonado_mxn) : '',
                  recuperacion_nota: t.recuperacion_nota || '',
                });
                setRecOpen(true);
              }} sx={{ fontWeight: 700, color: '#1E7D34' }}>
                Recuperación
              </Button>
            )}
            <Button onClick={onClose}>Cerrar</Button>
          </DialogActions>

          {/* Pregunta doble: completar una tarea en espera sin la revisión de quien la asignó */}
          <Dialog open={forceConfirmOpen} onClose={() => setForceConfirmOpen(false)} maxWidth="xs" fullWidth
            PaperProps={{ sx: { borderRadius: 3, overflow: 'hidden' } }}>
            <Box sx={{ bgcolor: '#FBE9D0', px: 3, pt: 2.5, pb: 2, display: 'flex', alignItems: 'center', gap: 1.2 }}>
              <Box sx={{ width: 40, height: 40, borderRadius: '50%', bgcolor: '#B07206', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
                <span style={{ fontSize: 20 }}>⏳</span>
              </Box>
              <Typography sx={{ fontWeight: 800, fontSize: '1.05rem', color: '#7a4f04' }}>En espera de confirmación</Typography>
            </Box>
            <DialogContent sx={{ pt: 2.5 }}>
              <Typography variant="body2" sx={{ color: 'text.primary' }}>
                Esta tarea está esperando que <b>quien la asignó</b> la revise y la cierre.
              </Typography>
              <Typography variant="body2" sx={{ mt: 1, color: 'text.secondary' }}>
                ¿Seguro que deseas marcarla como <b>COMPLETADA</b> sin su revisión?
              </Typography>
            </DialogContent>
            <DialogActions sx={{ px: 3, pb: 2.5 }}>
              <Button onClick={() => setForceConfirmOpen(false)} sx={{ color: 'text.secondary' }}>Cancelar</Button>
              <Button variant="contained" onClick={() => { setForceConfirmOpen(false); complete(true); }}
                sx={{ bgcolor: '#2E7D46', '&:hover': { bgcolor: '#25683a' }, fontWeight: 700 }}>
                Sí, completar
              </Button>
            </DialogActions>
          </Dialog>

          {/* Impacto en pesos obligatorio para cerrar (Error de Sistema · 1248) */}
          <Dialog open={impactOpen} onClose={() => setImpactOpen(false)} maxWidth="xs" fullWidth
            PaperProps={{ sx: { borderRadius: 3, overflow: 'hidden' } }}>
            <Box sx={{ bgcolor: '#FDECEA', px: 3, pt: 2.5, pb: 2 }}>
              <Typography sx={{ fontWeight: 800, fontSize: '1.05rem', color: '#B23F12' }}>Impacto del error</Typography>
              <Typography variant="caption" sx={{ color: '#7a4f04' }}>Obligatorio para cerrar. Si aún no lo sabes, deja la tarea abierta.</Typography>
            </Box>
            <DialogContent sx={{ pt: 2.5, display: 'flex', flexDirection: 'column', gap: 1.6 }}>
              <FormControl size="small" fullWidth>
                <InputLabel>Tipo de impacto</InputLabel>
                <Select label="Tipo de impacto" value={impactForm.impacto_tipo}
                  onChange={e => setImpactForm({ ...impactForm, impacto_tipo: e.target.value })}>
                  <MenuItem value="no_cobrado">No cobrado (dejamos de percibir)</MenuItem>
                  <MenuItem value="cobrado_de_mas">Cobrado de más (al cliente)</MenuItem>
                  <MenuItem value="en_riesgo">En riesgo (detectado antes de cobrar)</MenuItem>
                  <MenuItem value="sin_impacto">Sin impacto económico</MenuItem>
                </Select>
              </FormControl>
              {impactForm.impacto_tipo !== 'sin_impacto' && (
                <Box sx={{ display: 'flex', gap: 1.2 }}>
                  <TextField size="small" label="Monto (MXN)" type="number" fullWidth
                    value={impactForm.impacto_mxn} onChange={e => setImpactForm({ ...impactForm, impacto_mxn: e.target.value })} />
                  <TextField size="small" label="N° de guías/órdenes" type="number" fullWidth
                    value={impactForm.impacto_guias} onChange={e => setImpactForm({ ...impactForm, impacto_guias: e.target.value })} />
                </Box>
              )}
              <FormControl size="small" fullWidth>
                <InputLabel>Familia del error</InputLabel>
                <Select label="Familia del error" value={impactForm.familia_error}
                  onChange={e => setImpactForm({ ...impactForm, familia_error: e.target.value })}>
                  {familias.map(f => <MenuItem key={f} value={f}>{f}</MenuItem>)}
                </Select>
              </FormControl>
              {impactForm.familia_error === 'otro' && (
                <TextField size="small" label="¿Cuál familia?" fullWidth
                  value={impactForm.familia_otro} onChange={e => setImpactForm({ ...impactForm, familia_otro: e.target.value })} />
              )}
            </DialogContent>
            <DialogActions sx={{ px: 3, pb: 2.5 }}>
              <Button onClick={() => setImpactOpen(false)} sx={{ color: 'text.secondary' }}>Cancelar</Button>
              <Button variant="contained" onClick={submitImpact} disabled={busy}
                sx={{ bgcolor: '#2E7D46', '&:hover': { bgcolor: '#25683a' }, fontWeight: 700 }}>
                Guardar y cerrar
              </Button>
            </DialogActions>
          </Dialog>

          {/* Decisión de recuperación (Error de Sistema · 1248, solo Dirección) */}
          <Dialog open={recOpen} onClose={() => setRecOpen(false)} maxWidth="xs" fullWidth
            PaperProps={{ sx: { borderRadius: 3, overflow: 'hidden' } }}>
            <Box sx={{ bgcolor: '#E6F4EA', px: 3, pt: 2.5, pb: 2 }}>
              <Typography sx={{ fontWeight: 800, fontSize: '1.05rem', color: '#1E7D34' }}>Recuperación</Typography>
              <Typography variant="caption" sx={{ color: '#2E7D46' }}>Queda registrado quién decidió y cuándo.</Typography>
            </Box>
            <DialogContent sx={{ pt: 2.5, display: 'flex', flexDirection: 'column', gap: 1.6 }}>
              <FormControl size="small" fullWidth>
                <InputLabel>Decisión</InputLabel>
                <Select label="Decisión" value={recForm.recuperacion_decision}
                  onChange={e => setRecForm({ ...recForm, recuperacion_decision: e.target.value })}>
                  <MenuItem value="recuperar">Recuperar</MenuItem>
                  <MenuItem value="condonar">Condonar</MenuItem>
                  <MenuItem value="pendiente">Pendiente de decisión</MenuItem>
                </Select>
              </FormControl>
              <Box sx={{ display: 'flex', gap: 1.2 }}>
                <TextField size="small" label="Recuperado (MXN)" type="number" fullWidth
                  value={recForm.recuperado_mxn} onChange={e => setRecForm({ ...recForm, recuperado_mxn: e.target.value })} />
                <TextField size="small" label="Condonado (MXN)" type="number" fullWidth
                  value={recForm.condonado_mxn} onChange={e => setRecForm({ ...recForm, condonado_mxn: e.target.value })} />
              </Box>
              <TextField size="small" label="Nota (opcional)" fullWidth multiline minRows={2}
                value={recForm.recuperacion_nota} onChange={e => setRecForm({ ...recForm, recuperacion_nota: e.target.value })} />
            </DialogContent>
            <DialogActions sx={{ px: 3, pb: 2.5 }}>
              <Button onClick={() => setRecOpen(false)} sx={{ color: 'text.secondary' }}>Cancelar</Button>
              <Button variant="contained" onClick={submitRecuperacion} disabled={busy}
                sx={{ bgcolor: '#2E7D46', '&:hover': { bgcolor: '#25683a' }, fontWeight: 700 }}>
                Registrar
              </Button>
            </DialogActions>
          </Dialog>

          {/* Confirmar eliminar archivo (con diseño, no window.confirm) */}
          <Dialog open={delAttId != null} onClose={() => setDelAttId(null)} maxWidth="xs" fullWidth>
            <DialogTitle sx={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 1 }}>
              <AttachFileIcon sx={{ color: '#C0392B' }} /> Eliminar archivo
            </DialogTitle>
            <DialogContent>
              <Typography variant="body2" color="text.secondary">
                ¿Seguro que quieres eliminar este archivo? Esta acción no se puede deshacer.
              </Typography>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setDelAttId(null)}>Cancelar</Button>
              <Button variant="contained" color="error" onClick={confirmDeletePhoto}>Eliminar</Button>
            </DialogActions>
          </Dialog>
        </>
      )}
    </Dialog>
  );
}
