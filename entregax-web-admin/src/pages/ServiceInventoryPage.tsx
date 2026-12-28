import { useState, useCallback, useEffect, useRef, Fragment } from 'react';
import {
  Box, Typography, Paper, Table, TableHead, TableRow, TableCell, TableBody,
  Chip, CircularProgress, TextField, Button, ToggleButtonGroup, ToggleButton,
  TablePagination, InputAdornment, Tooltip, IconButton, LinearProgress,
  Select, MenuItem, FormControl, InputLabel, Checkbox, Snackbar, Alert,
  Dialog, DialogTitle, DialogContent, DialogActions,
} from '@mui/material';
import MonetizationOnIcon from '@mui/icons-material/MonetizationOn';
import SearchIcon from '@mui/icons-material/Search';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import RefreshIcon from '@mui/icons-material/Refresh';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked';
import LocalShippingIcon from '@mui/icons-material/LocalShipping';
import SyncIcon from '@mui/icons-material/Sync';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import EditIcon from '@mui/icons-material/Edit';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import api from '../services/api';

const ORANGE = '#F05A28';
const EX_CACHE_TTL = 2 * 60 * 60 * 1000; // 2 horas

const SERVICES = [
  { key: 'tdi_aereo',   label: 'TDI Aéreo',        emoji: '✈️',  color: '#1565C0' },
  { key: 'tdi_express', label: 'TDI Express',       emoji: '🚀',  color: '#7B1FA2' },
  { key: 'maritimo',    label: 'Marítimo China',    emoji: '🚢',  color: '#00695C' },
  { key: 'pobox_usa',   label: 'PO Box USA',        emoji: '🇺🇸', color: '#BF360C' },
  { key: 'dhl',         label: 'DHL Monterrey',     emoji: '📦',  color: '#F9A825' },
];

// Días naturales de "Max Time Arrival" (MTA) por tipo de servicio. Se usan
// para calcular la fecha límite de arribo = fecha ingreso + N días.
const SERVICE_MTA_DAYS: Record<string, number> = {
  maritimo:    60,
  tdi_aereo:   15,
  tdi_express: 10,
  pobox_usa:   10,
  dhl:          3,
};

const STATUS_LABELS: Record<string, { label: string; color: string; bg: string }> = {
  received:              { label: 'Recibido',              color: '#1565C0', bg: '#E3F2FD' },
  received_china:        { label: 'Recibido en China',     color: '#E65100', bg: '#FFF3E0' },
  received_mty:          { label: 'Recibido en MTY',       color: '#2E7D32', bg: '#E8F5E9' },
  in_transit:            { label: 'En Tránsito',           color: '#6A1B9A', bg: '#F3E5F5' },
  out_for_delivery:      { label: 'En Ruta de Entrega',    color: '#EF6C00', bg: '#FFF3E0' },
  shipped:               { label: 'Enviado',               color: '#0277BD', bg: '#E1F5FE' },
  delivered:             { label: 'Entregado',             color: '#2E7D32', bg: '#E8F5E9' },
  returned_to_warehouse: { label: 'Devuelto a Bodega',     color: '#B71C1C', bg: '#FFEBEE' },
};

const MARITIME_STATUS_LABELS: Record<string, { label: string; color: string; bg: string }> = {
  received_china:  { label: 'Recibido en China',   color: '#E65100', bg: '#FFF3E0' },
  in_transit:      { label: 'En Tránsito',          color: '#6A1B9A', bg: '#F3E5F5' },
  customs_mx:      { label: 'Aduana MX',            color: '#7B1FA2', bg: '#F3E5F5' },
  customs_cleared: { label: 'Aduana Liberada',      color: '#1565C0', bg: '#E3F2FD' },
  received_mty:    { label: 'Recibido en MTY',      color: '#2E7D32', bg: '#E8F5E9' },
  received_cdmx:   { label: 'Recibido en CDMX',    color: '#2E7D32', bg: '#E8F5E9' },
  out_for_delivery:{ label: 'En Ruta de Entrega',   color: '#EF6C00', bg: '#FFF3E0' },
  delivered:       { label: 'Entregado',            color: '#2E7D32', bg: '#E8F5E9' },
  pending_api:     { label: 'Pendiente API',        color: '#9E9E9E', bg: '#F5F5F5' },
};

// TDI Aéreo: el flujo llega a CEDIS CDMX (no a Monterrey). Mapa de estatus
// propio para no mostrar "Recibido en MTY" en este servicio.
const AIR_STATUS_LABELS: Record<string, { label: string; color: string; bg: string }> = {
  received_china:        { label: 'Recibido en China',      color: '#E65100', bg: '#FFF3E0' },
  shipped:               { label: 'Enviado',                color: '#0277BD', bg: '#E1F5FE' },
  in_transit:            { label: 'En Tránsito',            color: '#6A1B9A', bg: '#F3E5F5' },
  received_cdmx:         { label: 'Recibido en CEDIS CDMX', color: '#2E7D32', bg: '#E8F5E9' },
  out_for_delivery:      { label: 'En Ruta de Entrega',     color: '#EF6C00', bg: '#FFF3E0' },
  delivered:             { label: 'Entregado',              color: '#2E7D32', bg: '#E8F5E9' },
  returned_to_warehouse: { label: 'Devuelto a Bodega',      color: '#B71C1C', bg: '#FFEBEE' },
};

interface PackageRow {
  guia: string;
  guia_corta?: string;
  guia_origen?: string;
  guia_origen_carrier?: string;
  received_at: string;
  updated_at?: string;
  status: string;
  box_id?: string;
  cliente_nombre?: string;
  paqueteria?: string;
  guia_salida?: string;
  costing_paid?: boolean;
  has_instructions?: boolean;
  has_delivery_address?: boolean;
  guia_us_saved?: string;
  pkg_id?: number;
  master_id?: number | null;
  base_guia?: string;
  children?: PackageRow[];
  costo_venta_usd?: string | number | null;
  costo_venta_mxn?: string | number | null;
  tarifa_nivel?: number | null;
  tipo_cambio?: string | number | null;
}

interface DireccionEntregax {
  quienrecibe?: string;
  calle?: string;
  numeroext?: string;
  colonia?: string;
  cp?: string;
  estado?: string;
  pais?: string;
}

interface EntregaxRow {
  state: 'idle' | 'loading' | 'done' | 'notfound' | 'error';
  hasPago?: boolean;
  hasInstrucciones?: boolean;
  guiaSalida?: string;
  guiaIngreso?: string;
  paqueteria?: string;
  lastStatus?: string;
  direccionEntrega?: DireccionEntregax;
}

// Helpers para extraer campos del waybill/historial de EntregaX. El API marítimo
// usa nombres distintos (estado_actual / descripcion / evento) y a veces devuelve
// guiasalida='1' como flag booleano en vez de un tracking real.
const pickStatus = (d: any): string | undefined => {
  const wb: any = d?.waybill || {};
  const hist: any[] = Array.isArray(d?.historial) ? d.historial : [];
  const lastH: any = hist.length > 0 ? hist[hist.length - 1] : null;
  const candidates: any[] = [
    // Texto derivado por el backend (marítimo) tiene prioridad
    wb.estado_texto, wb.descripcion_estado,
    wb.estado, wb.estado_actual, wb.status, wb.descripcion, wb.estado_descripcion,
    wb.ultimo_estado, wb.last_status,
    lastH?.estado, lastH?.estado_actual, lastH?.status, lastH?.descripcion, lastH?.evento, lastH?.mensaje,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() && c.trim() !== '0' && c.trim() !== '1') return c.trim();
  }
  return undefined;
};
const pickGuiaSalida = (d: any): string | undefined => {
  const wb: any = d?.waybill || {};
  const raw = wb.guiasalida || wb.guia_salida || wb.tracking_salida;
  if (!raw) return undefined;
  const s = String(raw).trim();
  // Marítimo devuelve '1' como flag booleano → ignorar (no es un tracking real)
  if (!s || s === '0' || s === '1' || s.toLowerCase() === 'true' || s.toLowerCase() === 'false') return undefined;
  return s;
};

// ── Cache localStorage de datos EntregaX (24h TTL) ──
// CACHE_VERSION: bump cuando cambie el shape de EntregaxRow para invalidar entradas viejas.
const EX_CACHE_VERSION = 'v2';
function readExCache(service: string): Record<string, { data: EntregaxRow; ts: number }> {
  try { return JSON.parse(localStorage.getItem(`ex_cache_${EX_CACHE_VERSION}_${service}`) || '{}'); } catch { return {}; }
}
function getCachedEx(service: string, guia: string): EntregaxRow | null {
  const cache = readExCache(service);
  const entry = cache[guia];
  if (!entry || Date.now() - entry.ts > EX_CACHE_TTL) return null;
  return entry.data;
}
function setCachedEx(service: string, guia: string, data: EntregaxRow) {
  try {
    const cache = readExCache(service);
    const now = Date.now();
    (Object.keys(cache) as string[]).forEach(k => { if (now - cache[k].ts > EX_CACHE_TTL) delete cache[k]; });
    cache[guia] = { data, ts: now };
    localStorage.setItem(`ex_cache_${EX_CACHE_VERSION}_${service}`, JSON.stringify(cache));
  } catch {}
}
function removeCachedEx(service: string, guia: string) {
  try {
    const cache = readExCache(service);
    delete cache[guia];
    localStorage.setItem(`ex_cache_${EX_CACHE_VERSION}_${service}`, JSON.stringify(cache));
  } catch {}
}

// Cache para usGuias PO Box (permanente, se borra solo cuando cambia)
function readUsCache(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem('us_guias_cache') || '{}'); } catch { return {}; }
}
function setCachedUs(guia: string, guia_unica: string) {
  try {
    const cache = readUsCache();
    cache[guia] = guia_unica;
    localStorage.setItem('us_guias_cache', JSON.stringify(cache));
  } catch {}
}

export default function ServiceInventoryPage() {
  const [service, setService] = useState('tdi_aereo');
  const [rows, setRows] = useState<PackageRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  // Por que no se pudo cargar el inventario. Antes el error se tragaba y la
  // tabla quedaba en "Sin resultados": un 403 por permisos se veia igual que un
  // servicio vacio, y nadie —ni quien lo usa ni quien lo arregla— tenia como
  // notar la diferencia (tarea 925).
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [syncFilter, setSyncFilter] = useState<'' | 'synced' | 'needs_sync' | 'not_found'>('');
  const [instrFilter, setInstrFilter] = useState<'' | 'with' | 'without'>('');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(50);
  const [exData, setExData] = useState<Record<string, EntregaxRow>>({});
  const [exFetching, setExFetching] = useState(false);
  const [exProgress, setExProgress] = useState(0);
  const fetchAbortRef = useRef(false);
  const [syncState, setSyncState] = useState<Record<string, 'idle' | 'syncing' | 'done' | 'error'>>({});
  const [syncErrors, setSyncErrors] = useState<Record<string, string>>({});
  const [usGuias, setUsGuias] = useState<Record<string, { state: 'idle'|'loading'|'done'|'notfound'|'error'; guia_unica?: string }>>({});
  const [usFetching, setUsFetching] = useState(false);
  const [usProgress, setUsProgress] = useState(0);
  const usAbortRef = useRef(false);
  const [editingUsGuias, setEditingUsGuias] = useState<Set<string>>(new Set());
  const [manualUsInputs, setManualUsInputs] = useState<Record<string, string>>({});
  const [expandedMasters, setExpandedMasters] = useState<Set<string>>(new Set());
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncAllProgress, setSyncAllProgress] = useState({ done: 0, total: 0 });
  const [selectedGuias, setSelectedGuias] = useState<Set<string>>(new Set());
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' | 'info' }>({ open: false, message: '', severity: 'success' });
  const isSuperAdmin = (() => { try { return JSON.parse(localStorage.getItem('user') || '{}').role === 'super_admin'; } catch { return false; } })();
  // El admin (dueño) también puede marcar/desmarcar pago e instrucción en el panel.
  // La edición del precio de venta PO Box sigue siendo solo de super_admin.
  const canMarkPaid = (() => { try { const r = JSON.parse(localStorage.getItem('user') || '{}').role; return r === 'super_admin' || r === 'admin'; } catch { return false; } })();

  // Modo sincronización: Soporte Técnico entra solo a decirle al sistema qué
  // guías viejas ya se pagaron y salieron en el sistema anterior. Ve Marítimo,
  // TDI Aéreo y DHL, y su única acción es marcar entregado o enviado. Esto es lo que
  // se VE; el candado de verdad está en el backend, porque su nivel de rol ya
  // le alcanza para llamar a estas rutas aunque aquí se le escondan los botones.
  const modoSincronizacion = (() => {
    try { return JSON.parse(localStorage.getItem('user') || '{}').role === 'soporte_tecnico'; } catch { return false; }
  })();
  // DHL se suma por las guías que los asesores mandaron mientras se terminaba
  // de liberar el servicio en la app: salieron, pero nunca se marcaron como
  // enviadas y siguen apareciendo pendientes (tarea 925).
  const SERVICIOS_SINCRONIZABLES = ['tdi_aereo', 'tdi_express', 'maritimo', 'dhl'];
  const serviciosVisibles = modoSincronizacion
    ? SERVICES.filter(s => SERVICIOS_SINCRONIZABLES.includes(s.key))
    : SERVICES;

  // Edición manual del costo de venta PO Box (solo super admin). Guarda el id de
  // la guía que se está editando y el valor tecleado, para no re-renderizar toda
  // la tabla en cada tecla.
  const [editingCosto, setEditingCosto] = useState<number | null>(null);
  const [costoInput, setCostoInput] = useState('');
  const [savingCosto, setSavingCosto] = useState(false);
  // Comentarios por guía (tarea 1280): China crea guías por error y las borra de
  // MOJIE; aquí se deja un registro fechado para confirmar si existen.
  const [notesGuia, setNotesGuia] = useState<string | null>(null);
  const [notesList, setNotesList] = useState<Array<{ id: number; notes: string; created_at: string; autor: string }>>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesInput, setNotesInput] = useState('');
  const [notesSaving, setNotesSaving] = useState(false);

  const openNotes = useCallback(async (guia: string) => {
    setNotesGuia(guia);
    setNotesInput('');
    setNotesList([]);
    setNotesLoading(true);
    try {
      const res = await api.get(`/packages/by-guia/${encodeURIComponent(guia)}/notas`);
      setNotesList(res.data?.notas || []);
    } catch (e: any) {
      setSnackbar({ open: true, message: e.response?.data?.error || 'No se pudieron cargar los comentarios', severity: 'error' });
    } finally {
      setNotesLoading(false);
    }
  }, []);

  const addNote = useCallback(async () => {
    const guia = notesGuia;
    const nota = notesInput.trim();
    if (!guia || !nota) return;
    setNotesSaving(true);
    try {
      await api.post(`/packages/by-guia/${encodeURIComponent(guia)}/notas`, { nota });
      setNotesInput('');
      const res = await api.get(`/packages/by-guia/${encodeURIComponent(guia)}/notas`);
      setNotesList(res.data?.notas || []);
      setSnackbar({ open: true, message: 'Comentario agregado', severity: 'success' });
    } catch (e: any) {
      setSnackbar({ open: true, message: e.response?.data?.error || 'No se pudo agregar el comentario', severity: 'error' });
    } finally {
      setNotesSaving(false);
    }
  }, [notesGuia, notesInput]);

  // Filas sin pkg_id (DHL/marítimo viven en otras tablas) → usar sync-from-entregax
  // que enruta por servicio, en vez de /admin/packages/:id.
  const matchRow = (row: PackageRow, r: PackageRow) => r.pkg_id ? row.pkg_id === r.pkg_id : row.guia === r.guia;

  const startEditCosto = (r: PackageRow) => {
    setEditingCosto(r.pkg_id ?? null);
    const actual = r.costo_venta_usd == null ? '' : String(parseFloat(String(r.costo_venta_usd)) || '');
    setCostoInput(actual);
  };

  const cancelEditCosto = () => { setEditingCosto(null); setCostoInput(''); };

  const handleSaveCosto = async (r: PackageRow) => {
    if (!r.pkg_id) return;
    const val = parseFloat(costoInput);
    if (!Number.isFinite(val) || val < 0) {
      setSnackbar({ open: true, message: 'Escribe un monto válido en USD', severity: 'error' });
      return;
    }
    setSavingCosto(true);
    try {
      const resp = await api.patch(`/admin/packages/${r.pkg_id}/pobox-costo`, { venta_usd: val });
      const mxn = resp.data?.venta_mxn;
      setRows(prev => prev.map(row => row.pkg_id === r.pkg_id
        ? { ...row, costo_venta_usd: val, costo_venta_mxn: mxn ?? row.costo_venta_mxn }
        : row));
      setSnackbar({ open: true, message: `💵 ${r.guia}: $${val.toFixed(2)} USD${mxn ? ` ($${Number(mxn).toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN)` : ''}`, severity: 'success' });
      cancelEditCosto();
    } catch (e: any) {
      setSnackbar({ open: true, message: e.response?.data?.error || 'Error al guardar el costo', severity: 'error' });
    } finally {
      setSavingCosto(false);
    }
  };

  const handleMarkPaid = async (r: PackageRow) => {
    try {
      if (r.pkg_id) await api.patch(`/admin/packages/${r.pkg_id}/mark-paid-manual`);
      else await api.post('/packages/sync-from-entregax', { guia: r.guia, service, hasPago: true, hasInstrucciones: false });
      setRows(prev => prev.map(row => matchRow(row, r) ? { ...row, costing_paid: true } : row));
      setSnackbar({ open: true, message: `✅ ${r.guia} marcado como pagado`, severity: 'success' });
    } catch (e: any) {
      setSnackbar({ open: true, message: e.response?.data?.error || 'Error al marcar como pagado', severity: 'error' });
    }
  };

  const handleUnmarkPaid = async (r: PackageRow) => {
    if (!r.pkg_id) { setSnackbar({ open: true, message: 'Desmarcar pago no está disponible para este servicio', severity: 'info' }); return; }
    try {
      await api.patch(`/admin/packages/${r.pkg_id}/unmark-paid-manual`);
      setRows(prev => prev.map(row => row.pkg_id === r.pkg_id ? { ...row, costing_paid: false } : row));
      setSnackbar({ open: true, message: `↩️ Pago de ${r.guia} desmarcado`, severity: 'info' });
    } catch (e: any) {
      setSnackbar({ open: true, message: e.response?.data?.error || 'Error al desmarcar pago', severity: 'error' });
    }
  };

  const handleMarkInstruccion = async (r: PackageRow) => {
    try {
      if (r.pkg_id) await api.patch(`/admin/packages/${r.pkg_id}/mark-instructions-manual`);
      else await api.post('/packages/sync-from-entregax', { guia: r.guia, service, hasPago: false, hasInstrucciones: true });
      setRows(prev => prev.map(row => matchRow(row, r) ? { ...row, has_instructions: true } : row));
      setSnackbar({ open: true, message: `✅ ${r.guia} marcado con instrucción`, severity: 'success' });
    } catch (e: any) {
      setSnackbar({ open: true, message: e.response?.data?.error || 'Error al marcar instrucción', severity: 'error' });
    }
  };

  const fmt = (d?: string | null) =>
    d ? new Date(d).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '—';

  // Celda MTA (Max Time Arrival): fecha máxima de arribo = received_at + N días
  // naturales según el servicio. Muestra chip verde si aún hay tiempo, naranja
  // si faltan ≤3 días y rojo si ya se venció.
  const mtaCell = (receivedAt?: string | null, small = false) => {
    const days = SERVICE_MTA_DAYS[service];
    if (!days || !receivedAt) {
      return <TableCell><Typography variant="caption" color="text.disabled">—</Typography></TableCell>;
    }
    const start = new Date(receivedAt);
    if (Number.isNaN(start.getTime())) {
      return <TableCell><Typography variant="caption" color="text.disabled">—</Typography></TableCell>;
    }
    const deadline = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
    const diffDays = Math.floor((deadline.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
    const overdue = diffDays < 0;
    const soon = !overdue && diffDays <= 3;
    const color = overdue ? '#B71C1C' : soon ? '#EF6C00' : '#2E7D32';
    const bg    = overdue ? '#FFEBEE' : soon ? '#FFF3E0' : '#E8F5E9';
    const label = deadline.toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: '2-digit' });
    const tip = overdue
      ? `Vencido hace ${Math.abs(diffDays)} día(s) · MTA base ${days} días`
      : `Faltan ${diffDays} día(s) · MTA base ${days} días desde ingreso`;
    return (
      <TableCell>
        <Tooltip title={tip}>
          <Chip
            size="small"
            label={label}
            sx={{ bgcolor: bg, color, fontWeight: 600, fontSize: small ? '0.6rem' : '0.65rem', height: small ? 18 : 20 }}
          />
        </Tooltip>
      </TableCell>
    );
  };

  const activeStatusLabels =
    service === 'maritimo' ? MARITIME_STATUS_LABELS :
    service === 'tdi_aereo' ? AIR_STATUS_LABELS :
    STATUS_LABELS;
  const statusChip = (s: string) => {
    const meta = activeStatusLabels[s] || STATUS_LABELS[s] || { label: s, color: '#555', bg: '#eee' };
    return <Chip label={meta.label} size="small" sx={{ bgcolor: meta.bg, color: meta.color, fontWeight: 600, fontSize: '0.7rem' }} />;
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // Cuando hay filtro de Estado EntregaX activo, cargar TODAS las guías (sin paginación)
      // para que el filtro client-side aplique sobre el total y no solo la página actual
      const useAllRows = !!syncFilter || !!instrFilter;
      const r = await api.get('/packages/service-inventory', {
        params: {
          service,
          limit: useAllRows ? 5000 : rowsPerPage,
          offset: useAllRows ? 0 : page * rowsPerPage,
          search: search || undefined,
          date_from: dateFrom || undefined,
          date_to: dateTo || undefined,
          status: statusFilter || undefined,
        },
      });
      setRows(r.data.rows || []);
      setTotal(r.data.total || 0);
      setLoadError('');
    } catch (e: any) {
      setRows([]); setTotal(0);
      setLoadError(e?.response?.data?.error || e?.message || 'No se pudo cargar el inventario.');
    }
    finally { setLoading(false); }
  }, [service, page, rowsPerPage, search, dateFrom, dateTo, statusFilter, syncFilter, instrFilter]);

  // Service change: reset todo
  useEffect(() => {
    setPage(0);
    setStatusFilter('');
    setSyncFilter('');
    setInstrFilter('');
    setExData({});
    setSyncState({});
    setUsGuias({});
    setExpandedMasters(new Set());
    setSelectedGuias(new Set());
  }, [service]);

  // Recargar cuando cambian los parámetros de carga
  useEffect(() => { load(); }, [load]);

  // ── Acciones masivas sobre la selección ──
  const [bulkStatusOpen, setBulkStatusOpen] = useState(false);
  const [bulkStatusVal, setBulkStatusVal] = useState('');
  const [bulkPaidOpen, setBulkPaidOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  const getSelectedRows = () => rows.filter((r: any) => selectedGuias.has(r.guia));

  // Aplica un cambio (status o pago) a cada guía seleccionada vía sync-from-entregax,
  // que enruta por servicio (marítimo → maritime_orders, resto → packages).
  const applyBulkChange = async (payloadExtra: Record<string, any>, doneMsg: (ok: number, total: number) => string) => {
    const sel = getSelectedRows();
    if (sel.length === 0) return;
    setBulkBusy(true);
    let ok = 0;
    for (const r of sel) {
      try {
        await api.post('/packages/sync-from-entregax', { guia: r.guia, service, hasPago: false, hasInstrucciones: false, ...payloadExtra });
        ok++;
      } catch { /* continuar con las demás */ }
    }
    setBulkBusy(false);
    setBulkStatusOpen(false);
    setSelectedGuias(new Set());
    setSnackbar({ open: true, message: doneMsg(ok, sel.length), severity: ok === sel.length ? 'success' : 'error' });
    await load();
  };

  const applyBulkStatus = () => {
    if (!bulkStatusVal) return;
    applyBulkChange({ newStatus: bulkStatusVal }, (ok, t) => `Status actualizado en ${ok}/${t} guías`);
  };
  const confirmBulkPaid = async () => {
    setBulkPaidOpen(false);
    await applyBulkChange({ hasPago: true }, (ok, t) => `${ok}/${t} guía(s) marcadas como pagadas`);
  };

  // Restaurar datos EntregaX desde caché cuando llegan nuevas filas
  useEffect(() => {
    if (rows.length === 0) return;
    const restored: Record<string, EntregaxRow> = {};
    rows.forEach(r => {
      const cached = getCachedEx(service, r.guia);
      if (cached) restored[r.guia] = cached;
    });
    if (Object.keys(restored).length > 0) {
      setExData(prev => {
        const next = { ...prev };
        Object.entries(restored).forEach(([k, v]) => {
          if (!next[k] || next[k].state === 'idle') next[k] = v;
        });
        return next;
      });
    }
  }, [rows, service]);

  // Pre-popular usGuias desde guia_us_saved y localStorage (PO Box)
  useEffect(() => {
    if (service !== 'pobox_usa') return;
    const fromDb: Record<string, { state: 'done'; guia_unica: string }> = {};
    const fromCache = readUsCache();
    rows.forEach(r => {
      const saved = r.guia_us_saved || fromCache[r.guia];
      if (saved) fromDb[r.guia] = { state: 'done', guia_unica: saved };
    });
    if (Object.keys(fromDb).length > 0) setUsGuias(prev => ({ ...fromDb, ...prev }));
  }, [rows, service]);

  // Mapea status de EntregaX a nuestro valor interno
  const mapExStatusToInternal = (ex: EntregaxRow): string | undefined => {
    const ls = (ex.lastStatus || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (ls.includes('entregado') || ls.includes('delivered')) return 'delivered';
    if (ls.includes('en ruta') || ls.includes('en camino') || ls.includes('reparto') || ls.includes('out_for_delivery')) {
      // Marítimo: "En reparto" se interpreta como ENTREGADO (es el último estado
      // que reporta EntregaX para la entrega local marítima; no llega un
      // "Entregado" posterior).
      return service === 'maritimo' ? 'delivered' : 'out_for_delivery';
    }
    const pak = (ex.paqueteria || '').toLowerCase();
    const isLocalDelivery = pak.includes('local') || pak.includes('nacional') || pak.startsWith('entregax');
    const isSent = ls.includes('enviado') || ls.includes('shipped') || ls.includes('sent');
    // Entregax Nacional (repartidor local) enviado = entregado al cliente final
    if (isLocalDelivery && isSent) return 'delivered';
    // Paquete Express enviado = sale hacia paquetería externa
    if (!isLocalDelivery && (ex.guiaSalida || isSent)) return 'shipped';
    // Recibido en CEDIS (almacén central) — EntregaX puede decir "Recibido en Cedis CDMX"
    // o "Recibido en CEDIS Monterrey". Detectar la ciudad para elegir received_cdmx/received_mty.
    if (ls.includes('recibido') && (ls.includes('cedis') || ls.includes('almacen') || ls.includes('bodega'))) {
      if (ls.includes('mty') || ls.includes('monterrey')) return 'received_mty';
      // por defecto CDMX (cubre "Recibido en Cedis CDMX" y "Recibido en Cedis")
      return 'received_cdmx';
    }
    if (ls.includes('transito') || ls.includes('transit') || ls.includes('aduana') || ls.includes('liberacion')) return 'in_transit';
    return undefined;
  };

  const normalizeCarrier = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, '');

  const carriersMatch = (a?: string | null, b?: string | null): boolean => {
    if (!a || !b) return true;
    const na = normalizeCarrier(a);
    const nb = normalizeCarrier(b);
    if (na === nb) return true;
    const minLen = Math.min(na.length, nb.length, 6);
    if (minLen < 3) return true;
    return na.includes(nb.slice(0, minLen)) || nb.includes(na.slice(0, minLen));
  };

  const getExMismatches = (row: PackageRow, ex: EntregaxRow | undefined): string[] => {
    if (!ex || ex.state !== 'done') return [];
    const issues: string[] = [];
    if (row.paqueteria && ex.paqueteria && !carriersMatch(row.paqueteria, ex.paqueteria))
      issues.push(`Paquetería: nuestro="${row.paqueteria}" EntregaX="${ex.paqueteria}"`);
    if (row.guia_salida && ex.guiaSalida &&
        row.guia_salida.trim().toUpperCase() !== ex.guiaSalida.trim().toUpperCase())
      issues.push(`Guía salida: nuestro="${row.guia_salida}" EntregaX="${ex.guiaSalida}"`);
    return issues;
  };

  const needsSync = (row: PackageRow, ex: EntregaxRow | undefined): boolean => {
    if (!ex || ex.state !== 'done') return false;
    // Marítimo: instrucciones en EntregaX pero no en nuestro sistema
    if (service === 'maritimo' && !!ex.hasInstrucciones && !row.has_instructions) return true;
    if (!!ex.hasPago && !row.costing_paid) return true;
    if (ex.guiaSalida && ex.guiaSalida.trim().toUpperCase() !== (row.guia_salida || '').trim().toUpperCase()) return true;
    // Solo inyectar dirección si: EntregaX tiene datos físicos, el paquete no tiene address_id,
    // y el status aún lo requiere (recibido en alguna etapa, no enviado/entregado)
    const canInjectAddr = ['received', 'received_china', 'received_mty', 'received_cdmx'].includes(row.status);
    if (!!ex.hasInstrucciones && !!ex.direccionEntrega && !row.has_delivery_address && canInjectAddr) return true;
    // Paquetería diferente → siempre actualizar (ej. DHL en nuestro sistema pero EntregaX dice Local)
    if (ex.paqueteria && ex.paqueteria.toUpperCase() !== (row.paqueteria || '').toUpperCase()) return true;
    const mappedStatus = mapExStatusToInternal(ex);
    if (mappedStatus && mappedStatus !== row.status) return true;
    return false;
  };

  const syncRow = async (row: PackageRow) => {
    const ex = exData[row.guia];
    if (!ex || ex.state !== 'done') return;
    setSyncState(prev => ({ ...prev, [row.guia]: 'syncing' }));
    const hasGuiaSalida = !!ex.guiaSalida;
    const canInjectAddr = ['received', 'received_china', 'received_mty', 'received_cdmx'].includes(row.status);
    // Marítimo: marcar instrucciones confirmadas sin inyectar dirección
    const maritimeMarkInstr = service === 'maritimo' && !!ex.hasInstrucciones && !row.has_instructions;
    const shouldInjectInstrucciones = maritimeMarkInstr || (!!ex.hasInstrucciones && !!ex.direccionEntrega && !row.has_delivery_address && canInjectAddr);
    const mappedStatus = mapExStatusToInternal(ex);
    // El status solo debe cambiar al valor real que reporta EntregaX (mappedStatus).
    // No forzar 'delivered' por la mera presencia de Pago+Inst en marítimo.
    const newStatus = mappedStatus && mappedStatus !== row.status ? mappedStatus : undefined;
    try {
      await api.post('/packages/sync-from-entregax', {
        guia: row.guia, service,
        hasPago: ex.hasPago && !row.costing_paid,
        hasInstrucciones: shouldInjectInstrucciones,
        paqueteria: (ex.paqueteria && ex.paqueteria.toUpperCase() !== (row.paqueteria || '').toUpperCase())
          ? ex.paqueteria
          : (!row.has_instructions ? ex.paqueteria : undefined),
        guia_salida: hasGuiaSalida ? ex.guiaSalida : undefined,
        direccion_entrega: shouldInjectInstrucciones ? ex.direccionEntrega : undefined,
        newStatus,
      });
      setRows(prev => prev.map(r => {
        if (r.guia !== row.guia) return r;
        const newPaqueteria = (ex.paqueteria && ex.paqueteria.toUpperCase() !== (r.paqueteria || '').toUpperCase())
          ? ex.paqueteria
          : (r.has_instructions ? r.paqueteria : (ex.paqueteria || r.paqueteria));
        const newGuiaSalida = ex.guiaSalida || r.guia_salida;
        const newCostingPaid = r.costing_paid || (ex.hasPago ?? false);
        const newHasInst = r.has_instructions || shouldInjectInstrucciones || hasGuiaSalida || maritimeMarkInstr;
        const newHasAddr = r.has_delivery_address || shouldInjectInstrucciones;
        // El backend actualiza tanto el master como las hijas (child_no LIKE 'guia-%'),
        // asi que reflejamos los mismos cambios en cada hija para evitar estado stale.
        const updatedChildren = Array.isArray((r as any).children)
          ? (r as any).children.map((c: any) => ({
              ...c,
              costing_paid: c.costing_paid || (ex.hasPago ?? false),
              has_instructions: c.has_instructions || shouldInjectInstrucciones || hasGuiaSalida || maritimeMarkInstr,
              paqueteria: newPaqueteria,
              guia_salida: newGuiaSalida,
              status: newStatus || c.status,
            }))
          : (r as any).children;
        return {
          ...r,
          costing_paid: newCostingPaid,
          has_instructions: newHasInst,
          has_delivery_address: newHasAddr,
          paqueteria: newPaqueteria,
          guia_salida: newGuiaSalida,
          status: newStatus || r.status,
          children: updatedChildren,
        };
      }));
      // Invalidar cache para forzar re-fetch fresco en el próximo Actualizar EntregaX
      removeCachedEx(service, row.guia);
      setExData(prev => { const next = { ...prev }; delete next[row.guia]; return next; });
      setSyncState(prev => ({ ...prev, [row.guia]: 'done' }));
      setTimeout(() => setSyncState(prev => prev[row.guia] === 'done' ? { ...prev, [row.guia]: 'idle' } : prev), 3000);
    } catch (err: any) {
      const msg = err?.response?.data?.error || err?.message || 'Error desconocido';
      setSyncErrors(prev => ({ ...prev, [row.guia]: msg }));
      setSyncState(prev => ({ ...prev, [row.guia]: 'error' }));
    }
  };

  const syncAll = async () => {
    const toSync = displayRows.filter(r => {
      const ex = exData[r.guia];
      return selectedGuias.has(r.guia) && ex?.state === 'done' && needsSync(r, ex) && (syncState[r.guia] || 'idle') === 'idle';
    });
    if (toSync.length === 0) return;
    setSyncingAll(true);
    setSyncAllProgress({ done: 0, total: toSync.length });
    for (let i = 0; i < toSync.length; i++) {
      await syncRow(toSync[i]);
      setSyncAllProgress({ done: i + 1, total: toSync.length });
    }
    setSyncingAll(false);
  };

  const fetchGuiaUS = useCallback(async () => {
    if (service !== 'pobox_usa' || rows.length === 0) return;
    usAbortRef.current = false;
    setUsFetching(true);
    setUsProgress(0);
    const entries = rows
      .filter(r => r.guia_origen && !r.guia_us_saved && !usGuias[r.guia]?.guia_unica)
      .map(r => ({ storeKey: r.guia, queryKey: r.guia_origen! }));
    if (entries.length === 0) { setUsFetching(false); return; }
    const BATCH = 5;
    let done = 0;
    for (let i = 0; i < entries.length; i += BATCH) {
      if (usAbortRef.current) break;
      const batch = entries.slice(i, i + BATCH);
      setUsGuias(prev => { const next = { ...prev }; batch.forEach(e => { next[e.storeKey] = { state: 'loading' }; }); return next; });
      await Promise.all(batch.map(async ({ storeKey, queryKey }) => {
        try {
          const res = await api.get(`/national/payment-query/${encodeURIComponent(queryKey)}`).catch((err: any) => ({ data: null, _notfound: err?.response?.status === 404 } as any));
          const d = res?.data?.status === 'success' ? res.data.data : null;
          const derivedGuia = d?.guia_unica || d?.waybill?.guia_unica || d?.guias?.[0]?.guia_unica;
          if (derivedGuia) {
            setUsGuias(prev => ({ ...prev, [storeKey]: { state: 'done', guia_unica: derivedGuia } }));
            setCachedUs(storeKey, derivedGuia);
            api.post('/packages/save-guia-us', { tracking_internal: storeKey, guia_unica: derivedGuia }).catch(() => {});
          } else if (d) {
            // Datos de EntregaX encontrados pero sin guia_unica asignada — no es error
            setUsGuias(prev => ({ ...prev, [storeKey]: { state: 'notfound' } }));
          } else {
            setUsGuias(prev => ({ ...prev, [storeKey]: { state: res?._notfound ? 'notfound' : 'error' } }));
          }
        } catch { setUsGuias(prev => ({ ...prev, [storeKey]: { state: 'error' } })); }
      }));
      done += batch.length;
      setUsProgress(Math.round((done / entries.length) * 100));
    }
    setUsFetching(false);
  }, [rows, service, usGuias]);

  const handleManualUsGuia = async (storeKey: string) => {
    const guia_unica = (manualUsInputs[storeKey] || '').trim();
    if (!guia_unica) return;
    setEditingUsGuias(prev => { const next = new Set(prev); next.delete(storeKey); return next; });
    setUsGuias(prev => ({ ...prev, [storeKey]: { state: 'done', guia_unica } }));
    setCachedUs(storeKey, guia_unica);
    api.post('/packages/save-guia-us', { tracking_internal: storeKey, guia_unica }).catch(() => {});
    // Consultar inmediatamente con la guia manual
    setExData(prev => ({ ...prev, [storeKey]: { state: 'loading' } }));
    try {
      const res = await api.get(`/national/payment-query/${encodeURIComponent(guia_unica)}`).catch((err: any) => ({ data: null, _notfound: err?.response?.status === 404 } as any));
      const d = res?.data?.status === 'success' ? res.data.data : null;
      if (d) {
        const foundGuia = d.guia_unica || d.waybill?.guia_unica || d.guias?.[0]?.guia_unica || guia_unica;
        const exEntry: EntregaxRow = {
          state: 'done',
          hasPago: (d.pagos || []).length > 0 || d.waybill?.pagado === '1',
          hasInstrucciones: !!d.waybill,
          guiaSalida: pickGuiaSalida(d),
          guiaIngreso: foundGuia,
          paqueteria: d.waybill?.paqueteria && d.waybill.paqueteria !== '0' ? d.waybill.paqueteria : undefined,
          lastStatus: pickStatus(d),
          direccionEntrega: d.waybill?.direccion_entrega || undefined,
        };
        setExData(prev => ({ ...prev, [storeKey]: exEntry }));
        setCachedEx(service, storeKey, exEntry);
      } else {
        setExData(prev => ({ ...prev, [storeKey]: { state: res?._notfound ? 'notfound' : 'error' } }));
      }
    } catch { setExData(prev => ({ ...prev, [storeKey]: { state: 'error' } })); }
  };

  const fetchEntregax = useCallback(async () => {
    if (rows.length === 0) return;
    fetchAbortRef.current = false;
    setExFetching(true);
    setExProgress(0);

    // Para PO Box: mapa local de guia_unica (estado + nuevos hallazgos en esta sesión)
    const localUsGuias: Record<string, string> = {};
    if (service === 'pobox_usa') {
      rows.forEach(r => {
        const known = usGuias[r.guia]?.guia_unica;
        if (known) localUsGuias[r.guia] = known;
      });
    }

    const entries: { storeKey: string; queryKey: string; isPoBox: boolean; guia_origen?: string }[] = rows
      .filter(r => {
        if (!r.guia) return false;
        // PO Box: solo consultar si tenemos guia_unica (US-120-...) O guia_origen (carrier tracking)
        // Nunca usar nuestro formato interno (US-XXXXXXXXXX) pues sistemaentregax.com no lo reconoce
        if (service === 'pobox_usa') return !!(localUsGuias[r.guia] || r.guia_origen);
        return true;
      })
      .map(r => {
        let queryKey = r.guia;
        let isPoBox = false;
        if (service === 'tdi_aereo' && r.children && r.children.length > 0) {
          queryKey = r.children[0].guia;
        } else if (service === 'pobox_usa') {
          isPoBox = true;
          // Prioridad: guia_unica (US-120-...) > carrier tracking (1Z..., 4888...)
          queryKey = localUsGuias[r.guia] || r.guia_origen!;
        }
        return { storeKey: r.guia, queryKey, isPoBox, guia_origen: r.guia_origen };
      });
    const BATCH = 5;
    let done = 0;
    for (let i = 0; i < entries.length; i += BATCH) {
      if (fetchAbortRef.current) break;
      const batch = entries.slice(i, i + BATCH);
      setExData(prev => { const next = { ...prev }; batch.forEach(e => { next[e.storeKey] = { state: 'loading' }; }); return next; });
      await Promise.all(batch.map(async ({ storeKey, queryKey, isPoBox }) => {
        try {
          const queryFn = async (key: string) => {
            const r = await api.get(`/national/payment-query/${encodeURIComponent(key)}`).catch((err: any) => ({ data: null, _notfound: err?.response?.status === 404 } as any));
            return { d: r?.data?.status === 'success' ? r.data.data : null, notfound: r?._notfound ?? false };
          };

          let { d, notfound } = await queryFn(queryKey);

          // PO Box: si encontramos guia_unica pero sin waybill, reintentar con guia_unica
          if (isPoBox && d) {
            const foundGuiaUnica = d.guia_unica || d.waybill?.guia_unica || d.guias?.[0]?.guia_unica;
            if (foundGuiaUnica && !localUsGuias[storeKey]) {
              // Guardar guia_unica encontrada para uso futuro
              localUsGuias[storeKey] = foundGuiaUnica;
              setUsGuias(prev => ({ ...prev, [storeKey]: { state: 'done', guia_unica: foundGuiaUnica } }));
              setCachedUs(storeKey, foundGuiaUnica);
              api.post('/packages/save-guia-us', { tracking_internal: storeKey, guia_unica: foundGuiaUnica }).catch(() => {});
            }
            // Si la query fue con guia_origen (no con guia_unica) y no hay waybill, reintentar con guia_unica
            if (!d.waybill && foundGuiaUnica && queryKey !== foundGuiaUnica) {
              const retry = await queryFn(foundGuiaUnica);
              if (retry.d) { d = retry.d; notfound = retry.notfound; }
            }
          }

          if (d) {
            const guiaUnica = d.guia_unica || d.waybill?.guia_unica || d.guias?.[0]?.guia_unica || undefined;
            // PO Box: guardar guia_unica si aún no está guardada
            if (isPoBox && guiaUnica && !localUsGuias[storeKey]) {
              localUsGuias[storeKey] = guiaUnica;
              setUsGuias(prev => ({ ...prev, [storeKey]: { state: 'done', guia_unica: guiaUnica } }));
              setCachedUs(storeKey, guiaUnica);
              api.post('/packages/save-guia-us', { tracking_internal: storeKey, guia_unica: guiaUnica }).catch(() => {});
            }
            const exEntry: EntregaxRow = {
              state: 'done',
              hasPago: (d.pagos || []).length > 0 || d.waybill?.pagado === '1',
              hasInstrucciones: !!d.waybill,
              guiaSalida: pickGuiaSalida(d),
              guiaIngreso: guiaUnica,
              paqueteria: d.waybill?.paqueteria && d.waybill.paqueteria !== '0' ? d.waybill.paqueteria : undefined,
              lastStatus: pickStatus(d),
              direccionEntrega: d.waybill?.direccion_entrega || undefined,
            };
            setExData(prev => ({ ...prev, [storeKey]: exEntry }));
            setCachedEx(service, storeKey, exEntry);
          } else {
            const exEntry: EntregaxRow = { state: notfound ? 'notfound' : 'error' };
            setExData(prev => ({ ...prev, [storeKey]: exEntry }));
            if (notfound) setCachedEx(service, storeKey, exEntry);
          }
        } catch { setExData(prev => ({ ...prev, [storeKey]: { state: 'error' } })); }
      }));
      done += batch.length;
      setExProgress(Math.round((done / entries.length) * 100));
    }
    setExFetching(false);
  }, [rows, service, usGuias]);

  // ── Celdas EntregaX + Sync ──
  const renderExCells = (r: PackageRow) => {
    const ex = exData[r.guia];
    const exColSpan = 3;
    if (!ex || ex.state === 'idle') return <TableCell align="center" colSpan={exColSpan}><Typography variant="caption" color="text.disabled">—</Typography></TableCell>;
    if (ex.state === 'loading') return <TableCell align="center" colSpan={exColSpan}><CircularProgress size={14} /></TableCell>;
    if (ex.state === 'notfound') return <TableCell align="center" colSpan={exColSpan}><Typography variant="caption" sx={{ color: '#B71C1C', fontSize: '0.65rem' }}>No encontrada</Typography></TableCell>;
    if (ex.state === 'error') return <TableCell align="center" colSpan={exColSpan}><Typography variant="caption" color="error">Sin datos</Typography></TableCell>;
    const mismatches = getExMismatches(r, ex);
    const hasMismatch = mismatches.length > 0;
    const desynced = needsSync(r, ex);
    const sState = syncState[r.guia] || 'idle';
    return (
      <>
        <TableCell align="center">
          <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5 }}>
            <Tooltip title={hasMismatch ? `⚠️ ${mismatches.join(' | ')}` : ex.hasPago ? 'Pago en EntregaX' : 'Sin pago en EntregaX'}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
                {hasMismatch ? <CheckCircleIcon sx={{ fontSize: 16, color: '#F9A825' }} /> : ex.hasPago ? <CheckCircleIcon sx={{ fontSize: 16, color: '#2E7D32' }} /> : <RadioButtonUncheckedIcon sx={{ fontSize: 16, color: '#BDBDBD' }} />}
                <Typography variant="caption" sx={{ color: hasMismatch ? '#F9A825' : ex.hasPago ? '#2E7D32' : '#9E9E9E', fontSize: '0.65rem' }}>{hasMismatch ? '⚠️' : ''}Pago</Typography>
              </Box>
            </Tooltip>
            <Tooltip title={
              ex.hasInstrucciones && ex.direccionEntrega
                ? 'Con instrucciones y dirección de entrega'
                : ex.hasInstrucciones
                  ? 'Con instrucciones · sin dirección (pendiente en EntregaX)'
                  : 'Sin instrucciones en EntregaX'
            }>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
                {ex.hasInstrucciones && ex.direccionEntrega
                  ? <CheckCircleIcon sx={{ fontSize: 16, color: hasMismatch ? '#F9A825' : '#1565C0' }} />
                  : ex.hasInstrucciones
                    ? <CheckCircleIcon sx={{ fontSize: 16, color: '#F9A825' }} />
                    : <RadioButtonUncheckedIcon sx={{ fontSize: 16, color: '#BDBDBD' }} />}
                <Typography variant="caption" sx={{
                  color: hasMismatch ? '#F9A825' : ex.hasInstrucciones && ex.direccionEntrega ? '#1565C0' : ex.hasInstrucciones ? '#F9A825' : '#9E9E9E',
                  fontSize: '0.65rem'
                }}>Inst.</Typography>
              </Box>
            </Tooltip>
            {ex.paqueteria && <Typography variant="caption" sx={{ fontSize: '0.6rem', color: hasMismatch ? '#F9A825' : '#555', fontWeight: 600 }}>{ex.paqueteria}</Typography>}
          </Box>
        </TableCell>
        <TableCell>
          {ex.guiaSalida ? (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <Chip label="🚚 Enviado" size="small" sx={{ bgcolor: '#E8F5E9', color: '#2E7D32', fontWeight: 700, fontSize: '0.65rem' }} />
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
                <Typography variant="caption" fontFamily="monospace" sx={{ fontSize: '0.65rem' }}>{ex.guiaSalida}</Typography>
                <Tooltip title="Copiar"><IconButton size="small" onClick={() => navigator.clipboard.writeText(ex.guiaSalida!)}><ContentCopyIcon sx={{ fontSize: 11 }} /></IconButton></Tooltip>
              </Box>
            </Box>
          ) : ex.lastStatus ? (
            <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem' }}>{ex.lastStatus}</Typography>
          ) : <Typography variant="caption" color="text.disabled">—</Typography>}
        </TableCell>
        <TableCell align="center">
          {sState === 'syncing' ? (
            <CircularProgress size={16} />
          ) : sState === 'done' ? (
            <Chip label="✅ Sincronizado" size="small" sx={{ bgcolor: '#E8F5E9', color: '#2E7D32', fontWeight: 700, fontSize: '0.65rem' }} />
          ) : sState === 'error' ? (
            <Tooltip title={syncErrors[r.guia] || 'Error al sincronizar'}>
              <Button
                size="small" variant="text"
                onClick={() => { setSyncState(prev => ({ ...prev, [r.guia]: 'idle' })); syncRow(r); }}
                sx={{ fontSize: '0.62rem', py: 0.25, px: 0.5, color: 'error.main', minWidth: 0 }}
              >
                ⚠ Reintentar
              </Button>
            </Tooltip>
          ) : desynced && !modoSincronizacion ? (
            <Tooltip title="EntregaX tiene datos más actualizados">
              <Button
                size="small" variant="outlined"
                onClick={() => syncRow(r)}
                startIcon={<SyncIcon sx={{ fontSize: 13 }} />}
                sx={{ fontSize: '0.62rem', py: 0.25, px: 0.75, borderColor: '#F05A28', color: '#F05A28', '&:hover': { bgcolor: '#FFF3E0' } }}
              >
                Sincronizar
              </Button>
            </Tooltip>
          ) : (
            <Chip label="✅ Sync" size="small" sx={{ bgcolor: '#E8F5E9', color: '#2E7D32', fontWeight: 600, fontSize: '0.62rem' }} />
          )}
        </TableCell>
      </>
    );
  };

  const renderPagoInst = (paid: boolean | undefined, hasInst: boolean | undefined, small = false, row?: PackageRow) => (
    <TableCell align="center">
      <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5 }}>
        <Tooltip title={canMarkPaid && row ? (paid ? 'Pago registrado — click para desmarcar' : 'Click para marcar como pagado') : (paid ? 'Pago registrado' : 'Sin pago registrado')}>
          <Box
            onClick={canMarkPaid && row ? () => paid ? handleUnmarkPaid(row) : handleMarkPaid(row) : undefined}
            sx={{ display: 'flex', alignItems: 'center', gap: 0.25, cursor: canMarkPaid && row ? 'pointer' : 'default', borderRadius: 1, px: 0.25, '&:hover': canMarkPaid && row ? { bgcolor: paid ? '#FFEBEE' : '#E8F5E9' } : {} }}
          >
            {paid ? <CheckCircleIcon sx={{ fontSize: small ? 14 : 16, color: '#2E7D32' }} /> : <RadioButtonUncheckedIcon sx={{ fontSize: small ? 14 : 16, color: canMarkPaid && row ? '#F05A28' : '#BDBDBD' }} />}
            <Typography variant="caption" sx={{ color: paid ? '#2E7D32' : canMarkPaid && row ? '#F05A28' : '#9E9E9E', fontSize: small ? '0.6rem' : '0.65rem', lineHeight: 1 }}>Pago</Typography>
          </Box>
        </Tooltip>
        <Tooltip title={hasInst ? 'Con instrucciones de envío' : canMarkPaid && row && !hasInst ? 'Click para marcar etiqueta impresa' : 'Sin instrucciones'}>
          <Box
            onClick={canMarkPaid && row && !hasInst ? () => handleMarkInstruccion(row) : undefined}
            sx={{ display: 'flex', alignItems: 'center', gap: 0.25, cursor: canMarkPaid && row && !hasInst ? 'pointer' : 'default', borderRadius: 1, px: 0.25, '&:hover': canMarkPaid && row && !hasInst ? { bgcolor: '#E3F2FD' } : {} }}
          >
            {hasInst ? <CheckCircleIcon sx={{ fontSize: small ? 14 : 16, color: '#1565C0' }} /> : <RadioButtonUncheckedIcon sx={{ fontSize: small ? 14 : 16, color: canMarkPaid && row ? '#1976D2' : '#BDBDBD' }} />}
            <Typography variant="caption" sx={{ color: hasInst ? '#1565C0' : canMarkPaid && row ? '#1976D2' : '#9E9E9E', fontSize: small ? '0.6rem' : '0.65rem', lineHeight: 1 }}>Inst.</Typography>
          </Box>
        </Tooltip>
      </Box>
    </TableCell>
  );

  // ── Celda COSTO (solo PO Box) ──
  // Muestra el precio de venta al cliente. El super admin puede corregirlo a
  // mano: se captura en USD y el backend deriva el MXN con el TC de la guía.
  const showCostoCol = service === 'pobox_usa';

  const renderCostoCell = (r: PackageRow) => {
    if (!showCostoCol) return null;

    const usd = r.costo_venta_usd == null ? null : parseFloat(String(r.costo_venta_usd));
    const mxn = r.costo_venta_mxn == null ? null : parseFloat(String(r.costo_venta_mxn));
    const enCero = usd == null || usd === 0;
    const editable = isSuperAdmin && !!r.pkg_id && !r.costing_paid;
    const editando = editingCosto != null && editingCosto === r.pkg_id;

    if (editando) {
      return (
        <TableCell sx={{ minWidth: 150 }} onClick={e => e.stopPropagation()}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
            <TextField
              autoFocus size="small" value={costoInput} disabled={savingCosto}
              onChange={e => setCostoInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') handleSaveCosto(r);
                if (e.key === 'Escape') cancelEditCosto();
              }}
              InputProps={{ startAdornment: <InputAdornment position="start">$</InputAdornment> }}
              sx={{ width: 96, '& input': { fontSize: '0.78rem', py: 0.5 } }}
            />
            <Tooltip title="Guardar (Enter)">
              <span>
                <IconButton size="small" disabled={savingCosto} onClick={() => handleSaveCosto(r)}>
                  {savingCosto ? <CircularProgress size={13} /> : <CheckIcon sx={{ fontSize: 16, color: '#2E7D32' }} />}
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title="Cancelar (Esc)">
              <span>
                <IconButton size="small" disabled={savingCosto} onClick={cancelEditCosto}>
                  <CloseIcon sx={{ fontSize: 16, color: '#B71C1C' }} />
                </IconButton>
              </span>
            </Tooltip>
          </Box>
        </TableCell>
      );
    }

    return (
      <TableCell sx={{ minWidth: 120 }}>
        <Box
          onClick={editable ? () => startEditCosto(r) : undefined}
          sx={{
            display: 'inline-flex', flexDirection: 'column', borderRadius: 1, px: 0.5, py: 0.25,
            cursor: editable ? 'pointer' : 'default',
            '&:hover': editable ? { bgcolor: '#FFF3E0' } : {},
          }}
        >
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.4 }}>
            <Typography
              variant="body2"
              fontWeight={700}
              sx={{ fontSize: '0.8rem', color: enCero ? '#C62828' : '#1B5E20' }}
            >
              {enCero ? 'SIN COSTO' : `$${usd!.toFixed(2)}`}
            </Typography>
            {!enCero && <Typography variant="caption" sx={{ color: '#757575', fontSize: '0.6rem' }}>USD</Typography>}
            {editable && <EditIcon sx={{ fontSize: 12, color: '#F05A28' }} />}
          </Box>
          {mxn != null && mxn > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.62rem' }}>
              ${mxn.toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN
              {r.tarifa_nivel ? ` · N${r.tarifa_nivel}` : ''}
            </Typography>
          )}
          {enCero && (
            <Typography variant="caption" sx={{ color: '#C62828', fontSize: '0.6rem' }}>
              {editable ? 'Click para corregir' : 'Revisar cotización'}
            </Typography>
          )}
        </Box>
      </TableCell>
    );
  };

  // ── Fila genérica (no TDI master) ──
  const renderFlatRow = (r: PackageRow, i: number) => (
    <TableRow key={i} hover selected={selectedGuias.has(r.guia)}>
      <TableCell sx={{ p: 0.5, width: 44 }}>
        <Checkbox size="small" checked={selectedGuias.has(r.guia)}
          onChange={() => setSelectedGuias(prev => { const n = new Set(prev); n.has(r.guia) ? n.delete(r.guia) : n.add(r.guia); return n; })}
          sx={{ p: 0.5 }}
        />
      </TableCell>
      <TableCell>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Typography variant="body2" fontWeight={700} fontFamily="monospace">{r.guia || '—'}</Typography>
          {r.guia && <Tooltip title="Copiar"><IconButton size="small" onClick={() => navigator.clipboard.writeText(r.guia)}><ContentCopyIcon sx={{ fontSize: 13 }} /></IconButton></Tooltip>}
          {r.guia && <Tooltip title="Comentarios"><IconButton size="small" onClick={() => openNotes(r.guia)}><ChatBubbleOutlineIcon sx={{ fontSize: 13 }} /></IconButton></Tooltip>}
        </Box>
        {r.guia_corta && r.guia_corta !== r.guia && <Typography variant="caption" color="text.secondary" fontFamily="monospace">{r.guia_corta}</Typography>}
      </TableCell>
      {service !== 'maritimo' && (
        <TableCell>
          {r.guia_origen
            ? <><Typography variant="caption" fontFamily="monospace" color="text.secondary" display="block">{r.guia_origen}</Typography>
                {r.guia_origen_carrier && <Typography variant="caption" sx={{ color: '#888', fontSize: '0.65rem' }}>{r.guia_origen_carrier}</Typography>}</>
            : <Typography variant="caption" color="text.disabled">—</Typography>}
        </TableCell>
      )}
      <TableCell>
        <Typography variant="body2" fontWeight={600}>{r.box_id || '—'}</Typography>
        {r.cliente_nombre && <Typography variant="caption" color="text.secondary" display="block">{r.cliente_nombre}</Typography>}
      </TableCell>
      {(service === 'tdi_aereo' || service === 'tdi_express' || service === 'pobox_usa' || service === 'dhl') && (
        <TableCell>
          {r.paqueteria ? <Typography variant="caption" fontWeight={600}>{r.paqueteria}</Typography> : <Typography variant="caption" color="text.disabled">—</Typography>}
        </TableCell>
      )}
      {(service === 'tdi_aereo' || service === 'tdi_express' || service === 'pobox_usa' || service === 'dhl') && (
        <TableCell>
          {r.guia_salida
            ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Typography variant="caption" fontFamily="monospace">{r.guia_salida}</Typography>
                <Tooltip title="Copiar"><IconButton size="small" onClick={() => navigator.clipboard.writeText(r.guia_salida!)}><ContentCopyIcon sx={{ fontSize: 11 }} /></IconButton></Tooltip>
              </Box>
            : <Typography variant="caption" color="text.disabled">—</Typography>}
        </TableCell>
      )}
      {renderCostoCell(r)}
      <TableCell><Typography variant="caption">{fmt(r.received_at)}</Typography></TableCell>
      {mtaCell(r.received_at)}
      <TableCell><Typography variant="caption" color="text.secondary">{fmt(r.updated_at)}</Typography></TableCell>
      <TableCell>{statusChip(r.status)}</TableCell>
      {renderPagoInst(r.costing_paid, r.has_instructions, false, r)}
      {renderExCells(r)}
      {service === 'pobox_usa' && (() => {
        const us = usGuias[r.guia];
        const isEditing = editingUsGuias.has(r.guia);
        return (
          <TableCell>
            {us?.state === 'loading' ? <CircularProgress size={12} sx={{ color: '#7B1FA2' }} />
            : us?.guia_unica && !isEditing ? (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.3 }}>
                <Typography variant="caption" fontFamily="monospace" sx={{ fontSize: '0.7rem', color: '#7B1FA2', fontWeight: 600 }}>{us.guia_unica}</Typography>
                <Tooltip title="Copiar"><IconButton size="small" onClick={() => navigator.clipboard.writeText(us.guia_unica!)}><ContentCopyIcon sx={{ fontSize: 11 }} /></IconButton></Tooltip>
                <Tooltip title="Editar guía US">
                  <IconButton size="small" onClick={() => { setManualUsInputs(prev => ({ ...prev, [r.guia]: us.guia_unica! })); setEditingUsGuias(prev => new Set([...prev, r.guia])); }}>
                    <EditIcon sx={{ fontSize: 11, color: '#7B1FA2' }} />
                  </IconButton>
                </Tooltip>
              </Box>
            ) : us?.state === 'error' ? <Typography variant="caption" color="error" sx={{ fontSize: '0.65rem' }}>Error</Typography>
            : isEditing ? (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.3 }}>
                <TextField
                  autoFocus
                  size="small"
                  variant="outlined"
                  placeholder="US-120-..."
                  value={manualUsInputs[r.guia] || ''}
                  onChange={e => setManualUsInputs(prev => ({ ...prev, [r.guia]: e.target.value }))}
                  onKeyDown={e => {
                    if (e.key === 'Enter') handleManualUsGuia(r.guia);
                    if (e.key === 'Escape') setEditingUsGuias(prev => { const next = new Set(prev); next.delete(r.guia); return next; });
                  }}
                  inputProps={{ style: { fontSize: '0.68rem', fontFamily: 'monospace', padding: '2px 6px', width: 120 } }}
                />
                <Tooltip title="Guardar y consultar">
                  <IconButton size="small" onClick={() => handleManualUsGuia(r.guia)}>
                    <CheckIcon sx={{ fontSize: 13, color: '#2E7D32' }} />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Cancelar">
                  <IconButton size="small" onClick={() => setEditingUsGuias(prev => { const next = new Set(prev); next.delete(r.guia); return next; })}>
                    <CloseIcon sx={{ fontSize: 13, color: '#B71C1C' }} />
                  </IconButton>
                </Tooltip>
              </Box>
            ) : (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.3 }}>
                <Typography variant="caption" color="text.disabled">—</Typography>
                <Tooltip title="Agregar guía US manualmente">
                  <IconButton size="small" onClick={() => setEditingUsGuias(prev => new Set([...prev, r.guia]))}>
                    <EditIcon sx={{ fontSize: 12, color: '#7B1FA2' }} />
                  </IconButton>
                </Tooltip>
              </Box>
            )}
          </TableCell>
        );
      })()}
    </TableRow>
  );

  // ── Filas TDI Aéreo con grupos master/hijos ──
  const renderTdiRows = (displayRows: PackageRow[]) => displayRows.map((r, i) => {
    const children = r.children ?? [];
    const isMasterRow = children.length > 0;
    const isExpanded = expandedMasters.has(r.guia);
    const toggleExpand = () => setExpandedMasters(prev => {
      const next = new Set(prev);
      if (next.has(r.guia)) next.delete(r.guia); else next.add(r.guia);
      return next;
    });
    return (
      <Fragment key={r.guia || i}>
        <TableRow
          hover
          selected={selectedGuias.has(r.guia)}
          sx={isMasterRow ? { bgcolor: '#EDE7F6', cursor: 'pointer' } : undefined}
          onClick={isMasterRow ? toggleExpand : undefined}
        >
          <TableCell sx={{ p: 0.5, width: 44 }} onClick={e => e.stopPropagation()}>
            <Checkbox size="small" checked={selectedGuias.has(r.guia)}
              onChange={() => setSelectedGuias(prev => { const n = new Set(prev); n.has(r.guia) ? n.delete(r.guia) : n.add(r.guia); return n; })}
              sx={{ p: 0.5 }}
            />
          </TableCell>
          <TableCell>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              {isMasterRow && (
                <IconButton size="small" onClick={e => { e.stopPropagation(); toggleExpand(); }} sx={{ p: 0.25 }}>
                  {isExpanded ? <KeyboardArrowUpIcon sx={{ fontSize: 18, color: '#7B1FA2' }} /> : <KeyboardArrowDownIcon sx={{ fontSize: 18, color: '#7B1FA2' }} />}
                </IconButton>
              )}
              <Typography variant="body2" fontWeight={700} fontFamily="monospace" sx={{ fontSize: isMasterRow ? '0.88rem' : '0.82rem' }}>
                {r.guia || '—'}
              </Typography>
              {r.guia && <Tooltip title="Copiar"><IconButton size="small" onClick={e => { e.stopPropagation(); navigator.clipboard.writeText(r.guia); }}><ContentCopyIcon sx={{ fontSize: 13 }} /></IconButton></Tooltip>}
              {r.guia && <Tooltip title="Comentarios"><IconButton size="small" onClick={e => { e.stopPropagation(); openNotes(r.guia); }}><ChatBubbleOutlineIcon sx={{ fontSize: 13 }} /></IconButton></Tooltip>}
              {isMasterRow && <Chip label={`${children.length} piez.`} size="small" sx={{ fontSize: '0.62rem', bgcolor: '#7B1FA2', color: '#fff', fontWeight: 700, height: 18 }} />}
            </Box>
            {r.guia_corta && r.guia_corta !== r.guia && <Typography variant="caption" color="text.secondary" fontFamily="monospace">{r.guia_corta}</Typography>}
          </TableCell>
          <TableCell>{r.guia_origen ? <Typography variant="caption" fontFamily="monospace" color="text.secondary">{r.guia_origen}</Typography> : <Typography variant="caption" color="text.disabled">—</Typography>}</TableCell>
          <TableCell>
            <Typography variant="body2" fontWeight={600}>{r.box_id || '—'}</Typography>
            {r.cliente_nombre && <Typography variant="caption" color="text.secondary" display="block">{r.cliente_nombre}</Typography>}
          </TableCell>
          <TableCell>{r.paqueteria ? <Typography variant="caption" fontWeight={600}>{r.paqueteria}</Typography> : <Typography variant="caption" color="text.disabled">—</Typography>}</TableCell>
          <TableCell>
            {r.guia_salida
              ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <Typography variant="caption" fontFamily="monospace">{r.guia_salida}</Typography>
                  <Tooltip title="Copiar"><IconButton size="small" onClick={e => { e.stopPropagation(); navigator.clipboard.writeText(r.guia_salida!); }}><ContentCopyIcon sx={{ fontSize: 11 }} /></IconButton></Tooltip>
                </Box>
              : <Typography variant="caption" color="text.disabled">—</Typography>}
          </TableCell>
          {renderCostoCell(r)}
          <TableCell><Typography variant="caption">{fmt(r.received_at)}</Typography></TableCell>
          {mtaCell(r.received_at)}
          <TableCell><Typography variant="caption" color="text.secondary">{fmt(r.updated_at)}</Typography></TableCell>
          <TableCell>{statusChip(r.status)}</TableCell>
          {renderPagoInst(r.costing_paid, r.has_instructions, false, r)}
          {renderExCells(r)}
        </TableRow>
        {isMasterRow && children.map((child, ci) => (
          <TableRow key={`child-${ci}`} sx={{ display: isExpanded ? undefined : 'none', bgcolor: '#FAFAFA', '& td': { borderBottom: '1px dashed #E0E0E0', py: '4px' } }}>
            <TableCell sx={{ pl: 5 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Typography variant="caption" sx={{ color: '#BDBDBD' }}>↳</Typography>
                <Typography variant="body2" fontFamily="monospace" sx={{ color: '#555', fontSize: '0.78rem', fontWeight: 600 }}>{child.guia}</Typography>
                <Tooltip title="Copiar"><IconButton size="small" onClick={() => navigator.clipboard.writeText(child.guia)}><ContentCopyIcon sx={{ fontSize: 11 }} /></IconButton></Tooltip>
              </Box>
            </TableCell>
            <TableCell><Typography variant="caption" color="text.disabled" sx={{ fontSize: '0.65rem' }}>↑</Typography></TableCell>
            <TableCell><Typography variant="caption" color="text.disabled" sx={{ fontSize: '0.65rem' }}>↑</Typography></TableCell>
            <TableCell>{child.paqueteria ? <Typography variant="caption">{child.paqueteria}</Typography> : <Typography variant="caption" color="text.disabled">—</Typography>}</TableCell>
            <TableCell>
              {child.guia_salida
                ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                    <Typography variant="caption" fontFamily="monospace" sx={{ fontSize: '0.72rem' }}>{child.guia_salida}</Typography>
                    <Tooltip title="Copiar"><IconButton size="small" onClick={() => navigator.clipboard.writeText(child.guia_salida!)}><ContentCopyIcon sx={{ fontSize: 10 }} /></IconButton></Tooltip>
                  </Box>
                : <Typography variant="caption" color="text.disabled">—</Typography>}
            </TableCell>
            {renderCostoCell(child)}
            <TableCell><Typography variant="caption" sx={{ fontSize: '0.7rem' }}>{fmt(child.received_at)}</Typography></TableCell>
            {mtaCell(child.received_at, true)}
            <TableCell><Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem' }}>{fmt(child.updated_at)}</Typography></TableCell>
            <TableCell>{statusChip(child.status)}</TableCell>
            {renderPagoInst(r.costing_paid, r.has_instructions, true, r)}
            <TableCell colSpan={3} />
          </TableRow>
        ))}
      </Fragment>
    );
  });

  // ── Aplicar filtros client-side ──
  const displayRows = rows.filter(r => {
    if (syncFilter) {
      const ex = exData[r.guia];
      if (syncFilter === 'synced' && !(ex?.state === 'done' && !needsSync(r, ex))) return false;
      if (syncFilter === 'needs_sync' && !(ex?.state === 'done' && needsSync(r, ex))) return false;
      if (syncFilter === 'not_found' && ex?.state !== 'notfound') return false;
    }
    if (instrFilter === 'with' && !r.has_instructions && !r.has_delivery_address) return false;
    if (instrFilter === 'without' && (r.has_instructions || r.has_delivery_address)) return false;
    return true;
  });

  const exConsultedCount = rows.filter(r => exData[r.guia] && exData[r.guia].state !== 'idle' && exData[r.guia].state !== 'loading').length;

  return (
    <Box>
      <Typography variant="h6" fontWeight={700} gutterBottom>
        📦 Inventario por Tipo de Servicio
      </Typography>

      <ToggleButtonGroup
        value={service} exclusive onChange={(_, v) => v && setService(v)}
        sx={{ mb: 2, flexWrap: 'wrap', gap: 0.5 }} size="small"
      >
        {serviciosVisibles.map(s => (
          <ToggleButton key={s.key} value={s.key} sx={{ borderRadius: '20px !important', px: 2, '&.Mui-selected': { bgcolor: s.color, color: '#fff', '&:hover': { bgcolor: s.color } } }}>
            <span style={{ marginRight: 6 }}>{s.emoji}</span>{s.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>

      <Paper variant="outlined" sx={{ p: 1.5, mb: 2, borderRadius: 2 }}>
        <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'center' }}>
          <TextField
            size="small" placeholder="Buscar guía, origen, cliente..." value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && load()}
            sx={{ minWidth: 240 }}
            InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }}
          />
          <TextField size="small" label="Desde" type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} InputLabelProps={{ shrink: true }} />
          <TextField size="small" label="Hasta" type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} InputLabelProps={{ shrink: true }} />

          {/* Filtro Status (server-side) */}
          <FormControl size="small" sx={{ minWidth: 165 }}>
            <InputLabel>Último Status</InputLabel>
            <Select label="Último Status" value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setPage(0); }}>
              <MenuItem value=""><em>Todos</em></MenuItem>
              {Object.entries(activeStatusLabels).map(([key, meta]) => (
                <MenuItem key={key} value={key}>
                  <Chip label={meta.label} size="small" sx={{ bgcolor: meta.bg, color: meta.color, fontWeight: 600, fontSize: '0.7rem', cursor: 'pointer' }} />
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          {/* Filtro Sync (client-side sobre exData cargado) */}
          <FormControl size="small" sx={{ minWidth: 180 }}>
            <InputLabel>Estado EntregaX</InputLabel>
            <Select label="Estado EntregaX" value={syncFilter} onChange={e => setSyncFilter(e.target.value as typeof syncFilter)}>
              <MenuItem value=""><em>Todos</em></MenuItem>
              <MenuItem value="synced"><Chip label="✅ Sincronizadas" size="small" sx={{ bgcolor: '#E8F5E9', color: '#2E7D32', fontWeight: 600, fontSize: '0.7rem', cursor: 'pointer' }} /></MenuItem>
              <MenuItem value="needs_sync"><Chip label="🔄 Por sincronizar" size="small" sx={{ bgcolor: '#FFF3E0', color: '#E65100', fontWeight: 600, fontSize: '0.7rem', cursor: 'pointer' }} /></MenuItem>
              <MenuItem value="not_found"><Chip label="❌ No encontradas" size="small" sx={{ bgcolor: '#FFEBEE', color: '#B71C1C', fontWeight: 600, fontSize: '0.7rem', cursor: 'pointer' }} /></MenuItem>
            </Select>
          </FormControl>

          <Button variant="contained" size="small" onClick={() => { setPage(0); load(); }} startIcon={<SearchIcon />} sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: '#d44e22' } }}>
            Filtrar
          </Button>
          <Tooltip title="Recargar">
            <IconButton size="small" onClick={load}><RefreshIcon fontSize="small" /></IconButton>
          </Tooltip>

          {service === 'pobox_usa' && (() => {
            const pending = rows.filter(r => r.guia_origen && !r.guia_us_saved && !usGuias[r.guia]?.guia_unica).length;
            return (
              <Button variant="outlined" size="small"
                onClick={() => { if (usFetching) { usAbortRef.current = true; } else { fetchGuiaUS(); } }}
                startIcon={usFetching ? <CircularProgress size={14} /> : <LocalShippingIcon fontSize="small" />}
                sx={{ borderColor: '#7B1FA2', color: '#7B1FA2', '&:hover': { bgcolor: '#F3E5F5' }, whiteSpace: 'nowrap' }}
              >
                {usFetching ? `Guia US ${usProgress}%` : pending > 0 ? `Consultar Guia US (${pending})` : 'Guia US ✓ al día'}
              </Button>
            );
          })()}

          <Button variant="outlined" size="small"
            onClick={() => { if (exFetching) { fetchAbortRef.current = true; } else { fetchEntregax(); } }}
            startIcon={exFetching ? <CircularProgress size={14} /> : <LocalShippingIcon fontSize="small" />}
            sx={{ borderColor: '#1565C0', color: '#1565C0', '&:hover': { bgcolor: '#E3F2FD' }, whiteSpace: 'nowrap' }}
          >
            {exFetching ? `EntregaX ${exProgress}%` : exConsultedCount > 0 ? `Actualizar EntregaX (${exConsultedCount}/${rows.length})` : 'Consultar EntregaX'}
          </Button>

          {(() => {
            if (modoSincronizacion) return null;
            const pendingSync = displayRows.filter(r => { const ex = exData[r.guia]; return selectedGuias.has(r.guia) && ex?.state === 'done' && needsSync(r, ex); }).length;
            if (pendingSync === 0) return null;
            return (
              <Button variant="outlined" size="small"
                onClick={syncAll}
                disabled={syncingAll || exFetching}
                startIcon={syncingAll ? <CircularProgress size={14} /> : <SyncIcon fontSize="small" />}
                sx={{ borderColor: '#E65100', color: '#E65100', '&:hover': { bgcolor: '#FFF3E0' }, whiteSpace: 'nowrap' }}
              >
                {syncingAll ? `Sincronizando… ${syncAllProgress.done}/${syncAllProgress.total}` : `Sincronizar Todo (${pendingSync})`}
              </Button>
            );
          })()}

          {selectedGuias.size > 0 && (
            <>
              <Button variant="contained" size="small"
                onClick={() => { setBulkStatusVal(''); setBulkStatusOpen(true); }}
                disabled={bulkBusy}
                startIcon={bulkBusy ? <CircularProgress size={14} color="inherit" /> : <SyncIcon fontSize="small" />}
                sx={{ bgcolor: '#5E35B1', '&:hover': { bgcolor: '#4527A0' }, whiteSpace: 'nowrap' }}
              >
                {modoSincronizacion
                  ? `Marcar entregado o enviado (${selectedGuias.size})`
                  : `Cambiar status (${selectedGuias.size})`}
              </Button>
              {/* En modo sincronización el pago no es una acción aparte: va junto
                  con el status, porque la guía ya se cobró en el sistema anterior. */}
              {/* Marcar pagado sin que entre dinero es facultad de super_admin,
                  igual que la ruta individual. El backend ya lo exige. */}
              {!modoSincronizacion && isSuperAdmin && (
                <Button variant="contained" size="small"
                  onClick={() => setBulkPaidOpen(true)}
                  disabled={bulkBusy}
                  startIcon={<MonetizationOnIcon fontSize="small" />}
                  sx={{ bgcolor: '#2E7D32', '&:hover': { bgcolor: '#1B5E20' }, whiteSpace: 'nowrap' }}
                >
                  Marcar pagado ({selectedGuias.size})
                </Button>
              )}
            </>
          )}

          <Box sx={{ ml: 'auto', textAlign: 'right' }}>
            <Typography variant="caption" color="text.secondary" display="block">
              {loading ? 'Cargando…' : `${total.toLocaleString()} ${service === 'tdi_aereo' && !search ? 'envíos' : 'guías'}`}
            </Typography>
            {syncFilter && (
              <Typography variant="caption" sx={{ color: '#E65100', fontSize: '0.65rem' }}>
                Filtro EntregaX: {displayRows.length} de {total} guías totales
              </Typography>
            )}
          </Box>
        </Box>
      </Paper>

      {usFetching && (
        <Box sx={{ mb: 1 }}>
          <LinearProgress variant="determinate" value={usProgress} sx={{ height: 4, borderRadius: 2, bgcolor: '#F3E5F5', '& .MuiLinearProgress-bar': { bgcolor: '#7B1FA2' } }} />
          <Typography variant="caption" color="text.secondary">Consultando Guia US… {usProgress}%</Typography>
        </Box>
      )}
      {exFetching && (
        <Box sx={{ mb: 1 }}>
          <LinearProgress variant="determinate" value={exProgress} sx={{ height: 4, borderRadius: 2, bgcolor: '#E3F2FD', '& .MuiLinearProgress-bar': { bgcolor: '#1565C0' } }} />
          <Typography variant="caption" color="text.secondary">Consultando EntregaX… {exProgress}%</Typography>
        </Box>
      )}

      {loadError && (
        <Alert severity="error" sx={{ mb: 1 }} onClose={() => setLoadError('')}>
          {loadError}
        </Alert>
      )}

      <Paper variant="outlined" sx={{ borderRadius: 2 }}>
        <Table size="small" stickyHeader>
          <TableHead>
            <TableRow>
              <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700, width: 44, p: 0.5 }}>
                {(() => {
                  const guias = displayRows.map(r => r.guia);
                  const allSel = guias.length > 0 && guias.every(g => selectedGuias.has(g));
                  const someSel = guias.some(g => selectedGuias.has(g));
                  return (
                    <Tooltip title={allSel ? 'Deseleccionar todo' : 'Seleccionar todo'}>
                      <Checkbox size="small" checked={allSel} indeterminate={someSel && !allSel}
                        onChange={() => setSelectedGuias(allSel ? new Set() : new Set(guias))}
                        sx={{ color: '#fff', '&.Mui-checked,&.MuiCheckbox-indeterminate': { color: '#bbb' }, p: 0.5 }}
                      />
                    </Tooltip>
                  );
                })()}
              </TableCell>
              <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700 }}>GUÍA</TableCell>
              {service !== 'maritimo' && <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700 }}>{service === 'dhl' ? 'GUÍA HIJA' : 'GUÍA ORIGEN'}</TableCell>}
              <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700 }}>CLIENTE</TableCell>
              {(service === 'tdi_aereo' || service === 'tdi_express' || service === 'pobox_usa' || service === 'dhl') && <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700 }}>PAQUETERÍA</TableCell>}
              {(service === 'tdi_aereo' || service === 'tdi_express' || service === 'pobox_usa' || service === 'dhl') && <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700 }}>GUÍA SALIDA</TableCell>}
              {showCostoCol && (
                <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700 }}>
                  <Tooltip title={isSuperAdmin ? 'Costo de venta al cliente. Click en el monto para corregirlo.' : 'Costo de venta al cliente'}>
                    <span>COSTO</span>
                  </Tooltip>
                </TableCell>
              )}
              <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700 }}>FECHA INGRESO</TableCell>
              <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700 }}>
                <Tooltip title={`MTA — Max Time Arrival (${SERVICE_MTA_DAYS[service] ?? '—'} días naturales desde ingreso)`}>
                  <span>MTA</span>
                </Tooltip>
              </TableCell>
              <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700 }}>ÚLTIMO MOVIMIENTO</TableCell>
              <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700 }}>ÚLTIMO STATUS</TableCell>
              <TableCell sx={{ bgcolor: '#111', color: '#fff', fontWeight: 700 }} align="center">
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 0.5 }}>
                  PAGO / INST.
                  {service !== 'pobox_usa' && service !== 'dhl' && (
                    <Tooltip title={instrFilter === 'without' ? 'Mostrando: Sin instrucciones' : instrFilter === 'with' ? 'Mostrando: Con instrucciones' : 'Filtrar por instrucciones'}>
                      <Box
                        component="span"
                        onClick={() => setInstrFilter(prev => prev === '' ? 'without' : prev === 'without' ? 'with' : '')}
                        sx={{ cursor: 'pointer', fontSize: '0.65rem', bgcolor: instrFilter === 'without' ? '#EF5350' : instrFilter === 'with' ? '#66BB6A' : '#444', color: '#fff', borderRadius: 1, px: 0.75, py: 0.25, userSelect: 'none', whiteSpace: 'nowrap' }}
                      >
                        {instrFilter === 'without' ? 'Sin inst.' : instrFilter === 'with' ? 'Con inst.' : 'Todas'}
                      </Box>
                    </Tooltip>
                  )}
                </Box>
              </TableCell>
              <TableCell sx={{ bgcolor: '#1565C0', color: '#fff', fontWeight: 700 }} align="center">ENTREGAX</TableCell>
              <TableCell sx={{ bgcolor: '#1565C0', color: '#fff', fontWeight: 700 }}>STATUS ENTREGAX</TableCell>
              {service === 'pobox_usa' && <TableCell sx={{ bgcolor: '#7B1FA2', color: '#fff', fontWeight: 700 }}>GUÍA US</TableCell>}
              <TableCell sx={{ bgcolor: '#2E7D32', color: '#fff', fontWeight: 700 }} align="center">SINC.</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow><TableCell colSpan={showCostoCol ? 14 : 13} align="center" sx={{ py: 4 }}><CircularProgress size={28} /></TableCell></TableRow>
            ) : displayRows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={showCostoCol ? 14 : 13} align="center" sx={{ py: 4, color: '#999' }}>
                  {loadError
                    ? loadError
                    : syncFilter
                      ? 'Sin resultados para este filtro. Consulta EntregaX para ver el estado de sincronización.'
                      : 'Sin resultados'}
                </TableCell>
              </TableRow>
            ) : service === 'tdi_aereo' ? (
              renderTdiRows(displayRows)
            ) : (
              displayRows.map((r, i) => renderFlatRow(r, i))
            )}
          </TableBody>
        </Table>
        {!syncFilter && (
          <TablePagination
            component="div"
            count={total}
            page={page}
            rowsPerPage={rowsPerPage}
            onPageChange={(_, p) => setPage(p)}
            onRowsPerPageChange={e => { setRowsPerPage(parseInt(e.target.value)); setPage(0); }}
            rowsPerPageOptions={[25, 50, 100, 200]}
            labelRowsPerPage="Filas:"
            labelDisplayedRows={({ from, to, count }) => `${from}–${to} de ${count}`}
          />
        )}
      </Paper>
      {/* Marcar como pagado (confirmación) */}
      <Dialog open={bulkPaidOpen} onClose={() => !bulkBusy && setBulkPaidOpen(false)} maxWidth="xs" fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, bgcolor: '#2E7D32', color: '#fff', py: 2 }}>
          <MonetizationOnIcon /> Marcar como pagado
        </DialogTitle>
        <DialogContent sx={{ pt: 3 }}>
          <Typography variant="body1">
            ¿Marcar <strong>{selectedGuias.size}</strong> guía(s) como <strong>pagada(s)</strong>?
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
            Se registrará el pago del costeo en las guías seleccionadas.
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setBulkPaidOpen(false)} disabled={bulkBusy} sx={{ color: '#555' }}>Cancelar</Button>
          <Button variant="contained" onClick={confirmBulkPaid} disabled={bulkBusy}
            startIcon={bulkBusy ? <CircularProgress size={16} color="inherit" /> : <MonetizationOnIcon fontSize="small" />}
            sx={{ bgcolor: '#2E7D32', '&:hover': { bgcolor: '#1B5E20' } }}>
            {bulkBusy ? 'Marcando…' : 'Sí, marcar pagado'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Cambiar status de la selección */}
      <Dialog open={bulkStatusOpen} onClose={() => !bulkBusy && setBulkStatusOpen(false)} maxWidth="xs" fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, bgcolor: '#5E35B1', color: '#fff', py: 2 }}>
          <SyncIcon /> Cambiar status · {selectedGuias.size} guía(s)
        </DialogTitle>
        <DialogContent>
          <FormControl fullWidth size="small" sx={{ mt: 3 }}>
            <InputLabel>Nuevo status</InputLabel>
            <Select label="Nuevo status" value={bulkStatusVal} onChange={(e) => setBulkStatusVal(String(e.target.value))}>
              {Object.entries(activeStatusLabels)
                .filter(([key]) => !modoSincronizacion || key === 'delivered' || key === 'shipped')
                .map(([key, meta]: [string, any]) => (
                  <MenuItem key={key} value={key}>{meta.label}</MenuItem>
                ))}
            </Select>
          </FormControl>
          {modoSincronizacion && (
            <Typography variant="caption" sx={{ display: 'block', mt: 2, color: '#E65100' }}>
              Estas guías se van a marcar también como <b>pagadas</b>, porque ya se cobraron
              en el sistema anterior. No generan comisión ni se cuentan como ingreso.
            </Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setBulkStatusOpen(false)} disabled={bulkBusy}>Cancelar</Button>
          <Button variant="contained" onClick={applyBulkStatus} disabled={bulkBusy || !bulkStatusVal}
            sx={{ bgcolor: '#5E35B1', '&:hover': { bgcolor: '#4527A0' } }}>
            {bulkBusy ? <CircularProgress size={18} color="inherit" /> : 'Aplicar'}
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar open={snackbar.open} autoHideDuration={3500} onClose={() => setSnackbar(s => ({ ...s, open: false }))} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={snackbar.severity} onClose={() => setSnackbar(s => ({ ...s, open: false }))} sx={{ width: '100%' }}>{snackbar.message}</Alert>
      </Snackbar>

      {/* Comentarios por guía (tarea 1280) */}
      <Dialog open={notesGuia !== null} onClose={() => !notesSaving && setNotesGuia(null)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <ChatBubbleOutlineIcon fontSize="small" /> Comentarios · <span style={{ fontFamily: 'monospace' }}>{notesGuia}</span>
        </DialogTitle>
        <DialogContent dividers>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, mb: 2 }}>
            <TextField
              label="Agregar comentario" multiline minRows={2} fullWidth size="small"
              placeholder="Ej.: China confirma que esta guía fue creada por error y no existe en MOJIE."
              value={notesInput} onChange={e => setNotesInput(e.target.value)} disabled={notesSaving}
            />
            <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="contained" size="small" onClick={addNote} disabled={notesSaving || !notesInput.trim()}>
                {notesSaving ? 'Guardando…' : 'Agregar'}
              </Button>
            </Box>
          </Box>
          {notesLoading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}><CircularProgress size={22} /></Box>
          ) : notesList.length === 0 ? (
            <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>Sin comentarios todavía.</Typography>
          ) : (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              {notesList.map(n => (
                <Paper key={n.id} variant="outlined" sx={{ p: 1 }}>
                  <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{n.notes}</Typography>
                  <Typography variant="caption" color="text.secondary">{n.autor} · {fmt(n.created_at)}</Typography>
                </Paper>
              ))}
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setNotesGuia(null)} disabled={notesSaving}>Cerrar</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
