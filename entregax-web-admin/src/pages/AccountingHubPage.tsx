import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Box, Typography, Paper, Grid, Card, CardContent, CardActionArea, Avatar,
  Button, Chip, CircularProgress, Alert, Tabs, Tab, Table, TableContainer, TableHead, TableRow, TableCell,
  TableBody, IconButton, TextField, InputAdornment, Menu, MenuItem, Divider, Tooltip,
  Dialog, DialogTitle, DialogContent, DialogActions, FormControl, InputLabel, Select,
  FormControlLabel, Switch, Stack, Snackbar, Stepper, Step, StepLabel, Autocomplete,
} from '@mui/material';
import ApartmentIcon from '@mui/icons-material/Apartment';
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import PendingActionsIcon from '@mui/icons-material/PendingActions';
import CancelIcon from '@mui/icons-material/Cancel';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import PictureAsPdfIcon from '@mui/icons-material/PictureAsPdf';
import CodeIcon from '@mui/icons-material/Code';
import SearchIcon from '@mui/icons-material/Search';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import Inventory2Icon from '@mui/icons-material/Inventory2';
import CategoryIcon from '@mui/icons-material/Category';
import AddIcon from '@mui/icons-material/Add';
import EditIcon from '@mui/icons-material/Edit';
import DeleteIcon from '@mui/icons-material/Delete';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import MoveToInboxIcon from '@mui/icons-material/MoveToInbox';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import AccountBalanceIcon from '@mui/icons-material/AccountBalance';
import ContactsIcon from '@mui/icons-material/Contacts';
import ReplayIcon from '@mui/icons-material/Replay';
import ReembolsosPaypalTab from '../components/ReembolsosPaypalTab';
import LiquidacionesPaypalTab from '../components/LiquidacionesPaypalTab';
import SyncIcon from '@mui/icons-material/Sync';
import AddLinkIcon from '@mui/icons-material/AddLink';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import TrendingDownIcon from '@mui/icons-material/TrendingDown';
import PaidIcon from '@mui/icons-material/Paid';
import ThumbUpIcon from '@mui/icons-material/ThumbUp';
import ThumbDownIcon from '@mui/icons-material/ThumbDown';
import RefreshIcon from '@mui/icons-material/Refresh';
import DoNotDisturbAltIcon from '@mui/icons-material/DoNotDisturbAlt';
import ArchiveIcon from '@mui/icons-material/Archive';
import ReceiptIcon from '@mui/icons-material/Receipt';
import EmailIcon from '@mui/icons-material/Email';
import SaveIcon from '@mui/icons-material/Save';
import LockIcon from '@mui/icons-material/Lock';
import LockOpenIcon from '@mui/icons-material/LockOpen';
import axios from 'axios';
import SyncfyRefreshButton from '../components/SyncfyRefreshButton';
import { useSoltarArchivos } from '../hooks/useSoltarArchivos';

const ORANGE = '#F05A28';
const BLACK = '#111111';
const RED = '#D32F2F';

const API_URL = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : 'http://localhost:3001/api';

const api = axios.create({ baseURL: API_URL });
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

const fmt = (n: number) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(n || 0);
const fmtDate = (d: string) => {
  if (!d) return '—';
  const s = String(d).substring(0, 10); // YYYY-MM-DD — avoid UTC offset shifting the day
  const [y, mo, day] = s.split('-').map(Number);
  return new Date(y, mo - 1, day).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' });
};

interface Emitter {
  id: number;
  alias: string;
  rfc: string;
  business_name: string;
  fiscal_regime?: string;
  zip_code?: string;
  logo_url?: string | null;
  service_types?: string[];
  perms: { can_view: boolean; can_emit_invoice: boolean; can_cancel_invoice: boolean };
}

const SERVICE_LABELS: Record<string, string> = {
  POBOX_USA: 'PO Box USA',
  AIR_CHN_MX: 'Aéreo China',
  AIR_CHN: 'Aéreo China',
  SEA_CHN_MX: 'Marítimo',
  AA_DHL: 'DHL',
  DHL_MTY: 'DHL',
  CAJO: 'CAJO',
  FEDEX: 'FedEx',
};

export default function AccountingHubPage() {
  const [emitters, setEmitters] = useState<Emitter[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedEmitter, setSelectedEmitter] = useState<Emitter | null>(null);
  const [switchAnchor, setSwitchAnchor] = useState<HTMLElement | null>(null);
  const [showCounterMgr, setShowCounterMgr] = useState(false);
  const currentRole = (() => { try { return JSON.parse(localStorage.getItem('user') || '{}').role || ''; } catch { return ''; } })();
  const isAdmin = ['super_admin', 'admin', 'director'].includes(currentRole);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const res = await api.get('/accounting/my-emitters');
        const list: Emitter[] = res.data.emitters || [];
        setEmitters(list);
        // Preselección desde el widget del dashboard (deep-link por empresa).
        const preId = localStorage.getItem('accounting_preselect_emitter');
        if (preId) {
          localStorage.removeItem('accounting_preselect_emitter');
          const match = list.find(e => String(e.id) === String(preId));
          if (match) setSelectedEmitter(match);
        }
      } catch (e: any) {
        console.error('load emitters:', e?.response?.data || e.message);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  if (loading) {
    return (
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 400 }}>
        <CircularProgress sx={{ color: ORANGE }} />
      </Box>
    );
  }

  // Gateway: selección de empresa
  if (!selectedEmitter) {
    return (
      <Box sx={{ maxWidth: 1100, mx: 'auto', py: 4 }}>
        <Box sx={{ textAlign: 'center', mb: 4 }}>
          <Typography variant="h4" fontWeight="bold" sx={{ color: BLACK, mb: 1 }}>
            Portal Contable
          </Typography>
          <Typography variant="h6" color="text.secondary">
            ¿Qué entidad deseas gestionar hoy?
          </Typography>
          {isAdmin && (
            <Button
              variant="outlined"
              size="small"
              startIcon={<AddIcon />}
              onClick={() => setShowCounterMgr(true)}
              sx={{ mt: 2, borderColor: ORANGE, color: ORANGE, '&:hover': { bgcolor: '#fff5f0', borderColor: ORANGE } }}
            >
              Gestionar accesos de contadores
            </Button>
          )}
        </Box>
        {isAdmin && showCounterMgr && (
          <CounterAccessManager emitters={emitters} onClose={() => setShowCounterMgr(false)} />
        )}

        {emitters.length === 0 ? (
          <Alert severity="warning" sx={{ mt: 3 }}>
            No tienes empresas asignadas. Contacta a un administrador para que te otorgue permisos.
          </Alert>
        ) : (
          <Grid container spacing={3} justifyContent="center">
            {emitters.map((e) => (
              <Grid size={{ xs: 12, sm: 6, md: 4 }} key={e.id}>
                <Card sx={{ border: `2px solid #e5e7eb`, borderRadius: 3, transition: 'all 0.2s',
                  '&:hover': { borderColor: ORANGE, transform: 'translateY(-4px)', boxShadow: '0 8px 24px rgba(240,90,40,0.2)' }
                }}>
                  <CardActionArea onClick={() => setSelectedEmitter(e)} sx={{ p: 2.5 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 2 }}>
                      {e.logo_url ? (
                        <Avatar src={e.logo_url} sx={{ width: 64, height: 64, bgcolor: '#fff', border: `2px solid ${ORANGE}` }} />
                      ) : (
                        <Avatar sx={{ width: 64, height: 64, bgcolor: ORANGE, color: 'white' }}>
                          <ApartmentIcon sx={{ fontSize: 36 }} />
                        </Avatar>
                      )}
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography variant="h6" fontWeight="bold" noWrap sx={{ color: BLACK }}>{e.alias}</Typography>
                        <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block' }}>
                          {e.business_name}
                        </Typography>
                      </Box>
                    </Box>
                    <Divider />
                    <Box sx={{ mt: 1.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Chip label={e.rfc} size="small" sx={{ fontFamily: 'monospace', bgcolor: '#fafafa', border: `1px solid #e5e7eb` }} />
                      <Box sx={{ display: 'flex', gap: 0.5 }}>
                        {e.perms.can_view && <Tooltip title="Puede ver"><CheckCircleIcon sx={{ fontSize: 18, color: ORANGE }} /></Tooltip>}
                        {e.perms.can_emit_invoice && <Tooltip title="Puede emitir"><ReceiptLongIcon sx={{ fontSize: 18, color: ORANGE }} /></Tooltip>}
                        {e.perms.can_cancel_invoice && <Tooltip title="Puede cancelar"><CancelIcon sx={{ fontSize: 18, color: RED }} /></Tooltip>}
                      </Box>
                    </Box>
                    <Box sx={{ mt: 1.5, display: 'flex', flexWrap: 'wrap', gap: 0.5, minHeight: 24 }}>
                      {(e.service_types && e.service_types.length > 0) ? (
                        e.service_types.map((st) => (
                          <Chip
                            key={st}
                            label={SERVICE_LABELS[st] || st}
                            size="small"
                            variant="outlined"
                            sx={{
                              height: 22,
                              fontSize: '0.7rem',
                              borderColor: ORANGE,
                              color: ORANGE,
                              bgcolor: 'rgba(240,90,40,0.06)',
                              '& .MuiChip-label': { px: 1 },
                            }}
                          />
                        ))
                      ) : (
                        <Typography variant="caption" sx={{ color: '#9ca3af', fontStyle: 'italic' }}>
                          Sin servicios asignados
                        </Typography>
                      )}
                    </Box>
                  </CardActionArea>
                </Card>
              </Grid>
            ))}
          </Grid>
        )}
      </Box>
    );
  }

  // Vista de empresa seleccionada
  return (
    <Box sx={{ maxWidth: 1400, mx: 'auto' }}>
      {/* Header con switch */}
      <Paper sx={{ p: 2, mb: 2, borderRadius: 2, display: 'flex', alignItems: 'center', gap: 2, bgcolor: BLACK, color: 'white' }}>
        <IconButton onClick={() => setSelectedEmitter(null)} sx={{ color: 'white' }}>
          <ArrowBackIcon />
        </IconButton>
        <Avatar sx={{ bgcolor: ORANGE, width: 44, height: 44 }}>
          <ApartmentIcon />
        </Avatar>
        <Box sx={{ flex: 1 }}>
          <Typography variant="subtitle1" fontWeight="bold">{selectedEmitter.alias}</Typography>
          <Typography variant="caption" sx={{ opacity: 0.8 }}>
            {selectedEmitter.business_name} · {selectedEmitter.rfc}
          </Typography>
        </Box>
        <Button
          size="small"
          variant="outlined"
          startIcon={<SwapHorizIcon />}
          onClick={(e) => setSwitchAnchor(e.currentTarget)}
          sx={{ color: 'white', borderColor: 'rgba(255,255,255,0.4)', textTransform: 'none', '&:hover': { borderColor: ORANGE, bgcolor: 'rgba(240,90,40,0.15)' } }}
        >
          Cambiar empresa
        </Button>
        <Menu anchorEl={switchAnchor} open={!!switchAnchor} onClose={() => setSwitchAnchor(null)}>
          {emitters.filter(e => e.id !== selectedEmitter.id).map(e => (
            <MenuItem key={e.id} onClick={() => { setSelectedEmitter(e); setSwitchAnchor(null); }}>
              <Avatar sx={{ width: 28, height: 28, bgcolor: ORANGE, mr: 1.5 }}><ApartmentIcon sx={{ fontSize: 18 }} /></Avatar>
              <Box>
                <Typography variant="body2" fontWeight="bold">{e.alias}</Typography>
                <Typography variant="caption" color="text.secondary">{e.rfc}</Typography>
              </Box>
            </MenuItem>
          ))}
          {emitters.length === 1 && (
            <MenuItem disabled>
              <Typography variant="caption" color="text.secondary">No tienes otras empresas</Typography>
            </MenuItem>
          )}
        </Menu>
      </Paper>

      <EmitterDashboard emitter={selectedEmitter} />
    </Box>
  );
}

// ============ DASHBOARD por Empresa ============
function EmitterDashboard({ emitter }: { emitter: Emitter }) {
  const [tab, setTab] = useState(0);
  const [summary, setSummary] = useState<any>(null);
  const [loadingSummary, setLoadingSummary] = useState(true);

  useEffect(() => {
    const load = async () => {
      setLoadingSummary(true);
      try {
        const res = await api.get(`/accounting/${emitter.id}/summary`);
        setSummary(res.data);
      } catch (e: any) {
        console.error('summary:', e?.response?.data || e.message);
      } finally {
        setLoadingSummary(false);
      }
    };
    load();
  }, [emitter.id]);

  return (
    <Box>
      {/* KPIs */}
      <Grid container spacing={2} sx={{ mb: 2 }}>
        <Grid size={{ xs: 6, md: 3 }}>
          <KpiCard color={ORANGE} label="Facturas Activas" value={loadingSummary ? '…' : String(summary?.stats?.invoices_active || 0)} icon={<ReceiptLongIcon />} />
        </Grid>
        <Grid size={{ xs: 6, md: 3 }}>
          <KpiCard color={BLACK} label="Monto Facturado" value={loadingSummary ? '…' : fmt(summary?.stats?.invoice_amount_active || 0)} icon={<CheckCircleIcon />} />
        </Grid>
        <Grid size={{ xs: 6, md: 3 }}>
          <KpiCard color={RED} label="Canceladas" value={loadingSummary ? '…' : String(summary?.stats?.invoices_canceled || 0)} icon={<CancelIcon />} />
        </Grid>
        <Grid size={{ xs: 6, md: 3 }}>
          <KpiCard color={ORANGE} label="Pendientes timbrar" value={loadingSummary ? '…' : String(summary?.stats?.pending_to_stamp || 0)} icon={<PendingActionsIcon />} />
        </Grid>
      </Grid>

      {/* Tabs de módulos */}
      <Paper sx={{ borderRadius: 2, overflow: 'hidden' }}>
        <Tabs
          value={tab}
          onChange={(_, v) => setTab(v)}
          variant="scrollable"
          scrollButtons="auto"
          allowScrollButtonsMobile
          sx={{
            bgcolor: '#fafafa',
            borderBottom: '1px solid #e5e7eb',
            '& .MuiTab-root': { textTransform: 'none', fontWeight: 600, color: BLACK },
            '& .Mui-selected': { color: `${ORANGE} !important` },
            '& .MuiTabs-indicator': { bgcolor: ORANGE, height: 3 },
            '& .MuiTabs-scrollButtons.Mui-disabled': { opacity: 0.3 },
          }}
        >
          <Tab label="Facturas Emitidas" icon={<ReceiptLongIcon />} iconPosition="start" />
          <Tab label="Pendientes por Timbrar" icon={<PendingActionsIcon />} iconPosition="start" />
          <Tab label="Inventarios" icon={<Inventory2Icon />} iconPosition="start" />
          <Tab label="Facturas Recibidas" icon={<MoveToInboxIcon />} iconPosition="start" />
          <Tab label="Cuentas por Pagar" icon={<PaidIcon />} iconPosition="start" />
          <Tab label="Movimientos Banco" icon={<AccountBalanceIcon />} iconPosition="start" />
          <Tab label="Directorio Fiscal" icon={<ContactsIcon />} iconPosition="start" />
          <Tab label="Reembolsos PayPal" icon={<ReplayIcon />} iconPosition="start" />
          {/* De quien es el dinero que PayPal deposita en bulto (tarea 1012). */}
          <Tab label="Cobros PayPal" icon={<PaidIcon />} iconPosition="start" />
        </Tabs>

        <Box sx={{ p: 2 }}>
          {tab === 0 && <InvoicesTab emitter={emitter} />}
          {tab === 1 && <PendingStampTab emitter={emitter} />}
          {tab === 2 && <InventoryTab emitter={emitter} />}
          {tab === 3 && <ReceivedInvoicesTab emitter={emitter} />}
          {tab === 4 && <AccountsPayableTab emitter={emitter} />}
          {tab === 5 && <BankMovementsTab emitter={emitter} />}
          {tab === 6 && <DirectorioFiscalTab />}
          {tab === 7 && <ReembolsosPaypalTab />}
          {tab === 8 && <LiquidacionesPaypalTab />}
        </Box>
      </Paper>
    </Box>
  );
}

function KpiCard({ color, label, value, icon }: { color: string; label: string; value: string; icon: React.ReactNode }) {
  return (
    <Card sx={{ borderRadius: 2, borderLeft: `4px solid ${color}` }}>
      <CardContent sx={{ display: 'flex', alignItems: 'center', gap: 2, p: 2, '&:last-child': { pb: 2 } }}>
        <Avatar sx={{ bgcolor: color, width: 44, height: 44 }}>{icon}</Avatar>
        <Box>
          <Typography variant="caption" color="text.secondary">{label}</Typography>
          <Typography variant="h6" fontWeight="bold" sx={{ color: BLACK, lineHeight: 1.2 }}>{value}</Typography>
        </Box>
      </CardContent>
    </Card>
  );
}

// ============ Facturas Emitidas ============
function InvoicesTab({ emitter }: { emitter: Emitter }) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'valid' | 'canceled'>('all');
  const [search, setSearch] = useState('');
  const [newOpen, setNewOpen] = useState(false);
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' | 'info' | 'warning' }>({ open: false, message: '', severity: 'info' });
  const currentRole = (() => {
    try { return JSON.parse(localStorage.getItem('user') || '{}')?.role || ''; } catch { return ''; }
  })();
  const isSuperAdmin = currentRole === 'super_admin';
  const [confirmDelete, setConfirmDelete] = useState<{ open: boolean; row: any | null; loading: boolean }>({ open: false, row: null, loading: false });
  const [cancelDialog, setCancelDialog] = useState<{ open: boolean; row: any | null; motive: string; folioSust: string; loading: boolean }>({ open: false, row: null, motive: '02', folioSust: '', loading: false });
  const [resendDialog, setResendDialog] = useState<{ open: boolean; row: any | null; email: string; saveBilling: boolean; loading: boolean }>({ open: false, row: null, email: '', saveBilling: false, loading: false });

  const doDelete = async () => {
    if (!confirmDelete.row) return;
    setConfirmDelete(s => ({ ...s, loading: true }));
    try {
      await api.delete(`/accounting/${emitter.id}/invoices/${confirmDelete.row.id}`);
      setSnackbar({ open: true, message: 'Registro eliminado', severity: 'success' });
      setConfirmDelete({ open: false, row: null, loading: false });
      load();
    } catch (e: any) {
      setSnackbar({ open: true, message: e?.response?.data?.error || 'Error al eliminar', severity: 'error' });
      setConfirmDelete(s => ({ ...s, loading: false }));
    }
  };

  const satStatusLabel = (s?: string) => {
    switch ((s || '').toLowerCase()) {
      case 'active': case 'valid': case 'vigente': return { txt: 'Vigente', sev: 'success' as const };
      case 'cancelled': case 'canceled': case 'cancelado': return { txt: 'Cancelada', sev: 'error' as const };
      case 'pending_cancellation': return { txt: 'Pendiente de cancelación', sev: 'warning' as const };
      case 'rejected_cancellation': return { txt: 'Cancelación rechazada', sev: 'warning' as const };
      case 'unknown': return { txt: 'No disponible (plan Facturama no permite consulta SAT)', sev: 'info' as const };
      default: return { txt: s || 'Desconocido', sev: 'info' as const };
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const params: any = {};
      if (statusFilter !== 'all') params.status = statusFilter;
      if (search.trim()) params.search = search.trim();
      const res = await api.get(`/accounting/${emitter.id}/invoices`, { params });
      setRows(res.data.invoices || []);
    } catch (e: any) {
      console.error('invoices:', e?.response?.data || e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [emitter.id, statusFilter]); // eslint-disable-line

  const downloadInvoiceFile = async (row: any, type: 'pdf' | 'xml') => {
    try {
      const resp = await api.get(`/accounting/${emitter.id}/invoices/${row.id}/file`, {
        params: { type },
        responseType: 'blob',
      });
      const blob = new Blob([resp.data], {
        type: type === 'pdf' ? 'application/pdf' : 'application/xml',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${row.uuid_sat || row.facturama_id || row.id}.${type}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e: any) {
      alert(e?.response?.data?.message || e?.response?.data?.error || 'Error descargando archivo');
    }
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, flexWrap: 'wrap' }}>
        <TextField
          size="small"
          placeholder="Buscar folio, orden de pago, monto, UUID, RFC o razón social…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && load()}
          sx={{ minWidth: 280 }}
          InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }}
        />
        <Button variant="contained" onClick={load} sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK }, textTransform: 'none' }}>Buscar</Button>
        <Box sx={{ flex: 1 }} />
        <Chip label="Todas" size="small" onClick={() => setStatusFilter('all')} color={statusFilter === 'all' ? 'default' : undefined} sx={{ bgcolor: statusFilter === 'all' ? BLACK : undefined, color: statusFilter === 'all' ? 'white' : undefined }} />
        <Chip label="Vigentes" size="small" onClick={() => setStatusFilter('valid')} sx={{ bgcolor: statusFilter === 'valid' ? ORANGE : undefined, color: statusFilter === 'valid' ? 'white' : undefined }} />
        <Chip label="Canceladas" size="small" onClick={() => setStatusFilter('canceled')} sx={{ bgcolor: statusFilter === 'canceled' ? RED : undefined, color: statusFilter === 'canceled' ? 'white' : undefined }} />
        <Tooltip title={emitter.perms.can_emit_invoice ? 'Crear factura desde cero' : 'Sin permiso para emitir en esta empresa'}>
          <span>
            <Button
              startIcon={<AddIcon />}
              variant="contained"
              size="small"
              disabled={!emitter.perms.can_emit_invoice}
              onClick={() => setNewOpen(true)}
              sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK }, textTransform: 'none', ml: 1 }}
            >
              Nueva Factura
            </Button>
          </span>
        </Tooltip>
      </Box>

      {loading ? (
        <Box sx={{ py: 6, textAlign: 'center' }}><CircularProgress sx={{ color: ORANGE }} /></Box>
      ) : rows.length === 0 ? (
        <Alert severity="info">No hay facturas con los filtros actuales.</Alert>
      ) : (
        <TableContainer sx={{ overflowX: 'auto', maxWidth: '100%' }}>
        <Table size="small" sx={{ minWidth: 1180 }}>
          <TableHead>
            <TableRow>
              <TableCell>Folio</TableCell>
              <TableCell>N° Cliente</TableCell>
              <TableCell>Cliente</TableCell>
              <TableCell>Correo</TableCell>
              <TableCell>RFC</TableCell>
              <TableCell>UUID</TableCell>
              <TableCell align="right">Total</TableCell>
              <TableCell>Orden</TableCell>
              <TableCell>Fecha del pago</TableCell>
              <TableCell>Estado</TableCell>
              <TableCell>Fecha factura</TableCell>
              {/* Las acciones se quedan pegadas a la derecha: con la tabla ancha
                  se salían de la pantalla y no se podían descargar las facturas
                  (Leonardo, 17-sep-2026). */}
              <TableCell align="center" sx={{ position: 'sticky', right: 0, zIndex: 3, bgcolor: 'background.paper', boxShadow: '-6px 0 6px -6px rgba(0,0,0,0.2)' }}>Acciones</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map(r => (
              <TableRow key={r.id} hover>
                <TableCell sx={{ fontFamily: 'monospace', fontWeight: 'bold' }}>{r.serie || ''}{r.folio || '—'}</TableCell>
                <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>
                  {r.cliente_box_id || (r.cliente_id ? `#${r.cliente_id}` : <span style={{ color: '#999' }}>—</span>)}
                </TableCell>
                <TableCell>{r.receptor_razon_social || r.cliente_nombre || '—'}</TableCell>
                <TableCell sx={{ fontSize: '0.8rem', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {r.cliente_email
                    ? <Tooltip title={r.cliente_email}><span>{r.cliente_email}</span></Tooltip>
                    : <span style={{ color: '#999' }}>—</span>}
                </TableCell>
                <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}>{r.receptor_rfc}</TableCell>
                <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.7rem', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  <Tooltip title={r.uuid_sat || ''}><span>{r.uuid_sat?.slice(0, 8) || '—'}…</span></Tooltip>
                </TableCell>
                <TableCell align="right" sx={{ fontWeight: 'bold' }}>{fmt(parseFloat(r.total))}</TableCell>
                {/* Qué pago se facturó (tarea 581): orden, liga al comprobante y
                    fecha real del pago —la del depósito, no la de cuando se subió—. */}
                <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                  {r.orden_referencia ? (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                      <span>{r.orden_referencia}</span>
                      {r.comprobante_link && (
                        <Tooltip title="Ver el pago que se facturó">
                          <IconButton size="small" component="a" href={r.comprobante_link} target="_blank" rel="noopener noreferrer">
                            <ReceiptLongIcon fontSize="small" sx={{ color: ORANGE }} />
                          </IconButton>
                        </Tooltip>
                      )}
                    </Box>
                  ) : (
                    <Tooltip title="Factura manual o global: no está ligada a una orden">
                      <span style={{ color: '#999' }}>Global</span>
                    </Tooltip>
                  )}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                  {r.fecha_pago ? fmtDate(r.fecha_pago + 'T12:00:00') : <span style={{ color: '#999' }}>—</span>}
                </TableCell>
                <TableCell>
                  {(r.status === 'canceled' || r.canceled_at) ? (
                    <Chip label="Cancelada" size="small" sx={{ bgcolor: RED, color: 'white' }} />
                  ) : (
                    <Chip label="Vigente" size="small" sx={{ bgcolor: ORANGE, color: 'white' }} />
                  )}
                </TableCell>
                <TableCell>{fmtDate(r.created_at)}</TableCell>
                <TableCell align="center" sx={{ position: 'sticky', right: 0, zIndex: 2, bgcolor: 'background.paper', boxShadow: '-6px 0 6px -6px rgba(0,0,0,0.2)' }}>
                  <Tooltip title={r.facturama_id ? 'Descargar PDF' : 'Sin archivo en Facturama (CFDI no timbrado)'}>
                    <span>
                      <IconButton size="small" disabled={!r.facturama_id} onClick={() => downloadInvoiceFile(r, 'pdf')}>
                        <PictureAsPdfIcon fontSize="small" sx={{ color: r.facturama_id ? RED : '#bbb' }} />
                      </IconButton>
                    </span>
                  </Tooltip>
                  <Tooltip title={r.facturama_id ? 'Descargar XML' : 'Sin archivo en Facturama (CFDI no timbrado)'}>
                    <span>
                      <IconButton size="small" disabled={!r.facturama_id} onClick={() => downloadInvoiceFile(r, 'xml')}>
                        <CodeIcon fontSize="small" sx={{ color: r.facturama_id ? BLACK : '#bbb' }} />
                      </IconButton>
                    </span>
                  </Tooltip>
                  <Tooltip title="Refrescar estatus SAT">
                    <IconButton size="small" onClick={async () => {
                      try {
                        const res = await api.get(`/admin/invoices/${r.id}/cancellation-status`, { params: { source: 'emitidas' } });
                        const info = satStatusLabel(res.data.sat_status);
                        setSnackbar({ open: true, message: `Estatus SAT: ${info.txt} · BD: ${res.data.db_status || '—'}`, severity: info.sev });
                        load();
                      } catch (e: any) {
                        setSnackbar({ open: true, message: e?.response?.data?.error || 'Error consultando SAT', severity: 'error' });
                      }
                    }}>
                      <RefreshIcon fontSize="small" sx={{ color: ORANGE }} />
                    </IconButton>
                  </Tooltip>
                  {r.facturama_id && (
                    <Tooltip title="Reenviar factura por email">
                      <IconButton size="small" onClick={() => setResendDialog({ open: true, row: r, email: r.billing_email || r.cliente_email || '', saveBilling: false, loading: false })}>
                        <EmailIcon fontSize="small" sx={{ color: ORANGE }} />
                      </IconButton>
                    </Tooltip>
                  )}
                  {(r.status !== 'canceled' && !r.canceled_at) && (r.facturama_id || r.uuid_sat) && (
                    <Tooltip title="Cancelar CFDI ante el SAT">
                      <IconButton size="small" onClick={() => setCancelDialog({ open: true, row: r, motive: '02', folioSust: '', loading: false })}>
                        <CancelIcon fontSize="small" sx={{ color: RED }} />
                      </IconButton>
                    </Tooltip>
                  )}
                  {isSuperAdmin && !r.facturama_id && !r.uuid_sat && (
                    <Tooltip title="Eliminar fila fantasma (CFDI no timbrado) — sólo super admin">
                      <IconButton size="small" onClick={() => setConfirmDelete({ open: true, row: r, loading: false })}>
                        <DeleteIcon fontSize="small" sx={{ color: RED }} />
                      </IconButton>
                    </Tooltip>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        </TableContainer>
      )}
      <NewInvoiceDialog open={newOpen} emitter={emitter} onClose={() => setNewOpen(false)} onCreated={load} />

      {/* Confirmación bonita para eliminar factura fantasma */}
      <Dialog
        open={confirmDelete.open}
        onClose={() => !confirmDelete.loading && setConfirmDelete({ open: false, row: null, loading: false })}
        PaperProps={{
          sx: {
            borderRadius: 3,
            overflow: 'hidden',
            minWidth: 420,
            boxShadow: '0 24px 60px rgba(0,0,0,0.25)',
          },
        }}
      >
        <Box sx={{
          bgcolor: BLACK,
          color: 'white',
          px: 3, py: 2.5,
          display: 'flex', alignItems: 'center', gap: 1.5,
          borderBottom: `4px solid ${ORANGE}`,
        }}>
          <Box sx={{
            width: 44, height: 44, borderRadius: '50%',
            bgcolor: `${ORANGE}22`, color: ORANGE,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            border: `2px solid ${ORANGE}`,
          }}>
            <WarningAmberIcon />
          </Box>
          <Box>
            <Typography sx={{ fontWeight: 800, fontSize: '1.05rem', lineHeight: 1.2 }}>
              Eliminar registro
            </Typography>
            <Typography sx={{ fontSize: '0.75rem', opacity: 0.7 }}>
              Acción restringida a super admin
            </Typography>
          </Box>
        </Box>
        <DialogContent sx={{ px: 3, pt: 3, pb: 1 }}>
          <Typography sx={{ fontSize: '0.95rem', color: '#333', mb: 1.5 }}>
            Esta factura <strong>no quedó timbrada</strong> en el SAT (sin UUID ni ID de Facturama).
            Se eliminará del registro contable y se revertirá el stock asociado.
          </Typography>
          {confirmDelete.row && (
            <Box sx={{
              bgcolor: '#FAFAFA',
              border: '1px solid #EEE',
              borderRadius: 2,
              p: 1.5,
              fontSize: '0.8rem',
              display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 1.5, rowGap: 0.5,
            }}>
              <Box sx={{ color: '#888' }}>Folio</Box>
              <Box sx={{ fontFamily: 'monospace', fontWeight: 700 }}>
                {confirmDelete.row.serie || ''}{confirmDelete.row.folio || '—'}
              </Box>
              <Box sx={{ color: '#888' }}>Cliente</Box>
              <Box>{confirmDelete.row.receptor_razon_social || confirmDelete.row.cliente_nombre || '—'}</Box>
              <Box sx={{ color: '#888' }}>Total</Box>
              <Box sx={{ fontWeight: 700, color: BLACK }}>{fmt(parseFloat(confirmDelete.row.total))}</Box>
            </Box>
          )}
          <Typography sx={{ fontSize: '0.78rem', color: RED, mt: 2, display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <WarningAmberIcon sx={{ fontSize: 16 }} /> Esta acción es irreversible.
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5, pt: 1 }}>
          <Button
            onClick={() => setConfirmDelete({ open: false, row: null, loading: false })}
            disabled={confirmDelete.loading}
            sx={{ textTransform: 'none', color: '#555', fontWeight: 600 }}
          >
            Cancelar
          </Button>
          <Button
            onClick={doDelete}
            disabled={confirmDelete.loading}
            variant="contained"
            startIcon={confirmDelete.loading ? <CircularProgress size={16} sx={{ color: 'white' }} /> : <DeleteIcon />}
            sx={{
              textTransform: 'none',
              fontWeight: 700,
              bgcolor: RED,
              boxShadow: 'none',
              '&:hover': { bgcolor: BLACK },
              px: 2.5,
            }}
          >
            {confirmDelete.loading ? 'Eliminando…' : 'Sí, eliminar'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog de reenvío de CFDI por email */}
      <Dialog open={resendDialog.open} onClose={() => !resendDialog.loading && setResendDialog(s => ({ ...s, open: false }))} maxWidth="xs" fullWidth>
        <Box sx={{ px: 3, py: 2.5, display: 'flex', alignItems: 'center', gap: 1.5, borderBottom: `4px solid ${ORANGE}` }}>
          <Box sx={{ width: 44, height: 44, borderRadius: '50%', bgcolor: `${ORANGE}22`, color: ORANGE, display: 'flex', alignItems: 'center', justifyContent: 'center', border: `2px solid ${ORANGE}` }}>
            <EmailIcon />
          </Box>
          <Box>
            <Typography sx={{ fontWeight: 800, fontSize: '1.05rem', lineHeight: 1.2 }}>Reenviar factura por email</Typography>
            {resendDialog.row && (
              <Typography sx={{ fontSize: '0.75rem', opacity: 0.7, fontFamily: 'monospace' }}>
                {resendDialog.row.serie || ''}{resendDialog.row.folio} · {resendDialog.row.receptor_rfc}
              </Typography>
            )}
          </Box>
        </Box>
        <DialogContent sx={{ px: 3, pt: 3, pb: 1 }}>
          <TextField
            fullWidth
            size="small"
            label="Correo de destino"
            type="email"
            value={resendDialog.email}
            onChange={e => setResendDialog(s => ({ ...s, email: e.target.value }))}
            disabled={resendDialog.loading}
            autoFocus
            helperText={
              resendDialog.row?.billing_email && resendDialog.row.billing_email !== resendDialog.row.cliente_email
                ? `Correo de facturación guardado: ${resendDialog.row.billing_email}`
                : resendDialog.row?.cliente_email
                  ? `Correo del cliente: ${resendDialog.row.cliente_email}`
                  : undefined
            }
          />
          {resendDialog.row?.cliente_id && (
            <Box
              onClick={() => !resendDialog.loading && setResendDialog(s => ({ ...s, saveBilling: !s.saveBilling }))}
              sx={{
                mt: 2, display: 'flex', alignItems: 'flex-start', gap: 1.5,
                p: 1.5, borderRadius: 1.5, cursor: 'pointer',
                border: `2px solid ${resendDialog.saveBilling ? ORANGE : '#E0E0E0'}`,
                bgcolor: resendDialog.saveBilling ? `${ORANGE}0A` : 'transparent',
                transition: 'all 0.15s',
              }}
            >
              <Box sx={{
                mt: '2px', width: 18, height: 18, borderRadius: '3px', flexShrink: 0,
                border: `2px solid ${resendDialog.saveBilling ? ORANGE : '#BDBDBD'}`,
                bgcolor: resendDialog.saveBilling ? ORANGE : 'transparent',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                {resendDialog.saveBilling && <SaveIcon sx={{ fontSize: 12, color: 'white' }} />}
              </Box>
              <Box>
                <Typography sx={{ fontSize: '0.85rem', fontWeight: 700, color: BLACK, lineHeight: 1.3 }}>
                  Guardar como correo de facturación
                </Typography>
                <Typography sx={{ fontSize: '0.75rem', color: '#666', mt: 0.3 }}>
                  Las próximas facturas de este cliente se enviarán a este correo.
                  No modifica su correo de acceso.
                </Typography>
              </Box>
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5, pt: 1 }}>
          <Button onClick={() => setResendDialog(s => ({ ...s, open: false }))} disabled={resendDialog.loading} sx={{ textTransform: 'none', color: '#555', fontWeight: 600 }}>
            Cancelar
          </Button>
          <Button
            variant="contained"
            disabled={resendDialog.loading || !resendDialog.email.includes('@')}
            startIcon={resendDialog.loading ? <CircularProgress size={16} sx={{ color: 'white' }} /> : <EmailIcon />}
            sx={{ textTransform: 'none', fontWeight: 700, bgcolor: ORANGE, boxShadow: 'none', '&:hover': { bgcolor: BLACK }, px: 2.5 }}
            onClick={async () => {
              if (!resendDialog.row) return;
              setResendDialog(s => ({ ...s, loading: true }));
              try {
                await api.post(`/accounting/${emitter.id}/invoices/${resendDialog.row.id}/resend-email`, {
                  email: resendDialog.email.trim(),
                  save_billing_email: resendDialog.saveBilling,
                });
                setResendDialog({ open: false, row: null, email: '', saveBilling: false, loading: false });
                setSnackbar({ open: true, message: `Factura enviada a ${resendDialog.email.trim()}`, severity: 'success' });
              } catch (e: any) {
                setResendDialog(s => ({ ...s, loading: false }));
                setSnackbar({ open: true, message: e?.response?.data?.error || 'Error al reenviar', severity: 'error' });
              }
            }}
          >
            {resendDialog.loading ? 'Enviando…' : 'Enviar'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog de cancelación CFDI */}
      <Dialog open={cancelDialog.open} onClose={() => !cancelDialog.loading && setCancelDialog(s => ({ ...s, open: false }))} maxWidth="xs" fullWidth>
        <Box sx={{ px: 3, py: 2.5, display: 'flex', alignItems: 'center', gap: 1.5, borderBottom: `4px solid ${RED}` }}>
          <Box sx={{ width: 44, height: 44, borderRadius: '50%', bgcolor: `${RED}22`, color: RED, display: 'flex', alignItems: 'center', justifyContent: 'center', border: `2px solid ${RED}` }}>
            <CancelIcon />
          </Box>
          <Box>
            <Typography sx={{ fontWeight: 800, fontSize: '1.05rem', lineHeight: 1.2 }}>Cancelar CFDI ante el SAT</Typography>
            {cancelDialog.row && (
              <Typography sx={{ fontSize: '0.75rem', opacity: 0.7, fontFamily: 'monospace' }}>
                {cancelDialog.row.serie || ''}{cancelDialog.row.folio || cancelDialog.row.uuid_sat?.slice(0, 8)}
              </Typography>
            )}
          </Box>
        </Box>
        <DialogContent sx={{ px: 3, pt: 3, pb: 1 }}>
          <Typography sx={{ fontSize: '0.85rem', fontWeight: 600, mb: 1.5 }}>Motivo de cancelación SAT</Typography>
          <Box component="div" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {[
              { code: '01', label: 'Emitido con errores con relación' },
              { code: '02', label: 'Emitido con errores sin relación' },
              { code: '03', label: 'No se llevó a cabo la operación' },
              { code: '04', label: 'Operación nominativa relacionada en factura global' },
            ].map(({ code, label }) => (
              <Box
                key={code}
                onClick={() => !cancelDialog.loading && setCancelDialog(s => ({ ...s, motive: code }))}
                sx={{
                  display: 'flex', alignItems: 'center', gap: 1.5, p: 1.25,
                  borderRadius: 1.5, cursor: 'pointer',
                  border: `2px solid ${cancelDialog.motive === code ? RED : '#E0E0E0'}`,
                  bgcolor: cancelDialog.motive === code ? `${RED}0A` : 'transparent',
                  transition: 'all 0.15s',
                }}
              >
                <Box sx={{
                  width: 18, height: 18, borderRadius: '50%', flexShrink: 0,
                  border: `2px solid ${cancelDialog.motive === code ? RED : '#BDBDBD'}`,
                  bgcolor: cancelDialog.motive === code ? RED : 'transparent',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  {cancelDialog.motive === code && <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: 'white' }} />}
                </Box>
                <Box>
                  <Typography sx={{ fontSize: '0.78rem', fontWeight: 700, color: BLACK }}>{code}</Typography>
                  <Typography sx={{ fontSize: '0.78rem', color: '#555' }}>{label}</Typography>
                </Box>
              </Box>
            ))}
          </Box>
          {cancelDialog.motive === '01' && (
            <TextField
              fullWidth size="small" label="UUID de la factura sustituta *" sx={{ mt: 2 }}
              value={cancelDialog.folioSust}
              onChange={(e) => setCancelDialog(s => ({ ...s, folioSust: e.target.value }))}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              disabled={cancelDialog.loading}
            />
          )}
          <Typography sx={{ fontSize: '0.78rem', color: RED, mt: 2, display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <WarningAmberIcon sx={{ fontSize: 16 }} /> Esta acción es irreversible.
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5, pt: 1 }}>
          <Button onClick={() => setCancelDialog(s => ({ ...s, open: false }))} disabled={cancelDialog.loading} sx={{ textTransform: 'none', color: '#555', fontWeight: 600 }}>
            No cancelar
          </Button>
          <Button
            variant="contained"
            disabled={cancelDialog.loading || (cancelDialog.motive === '01' && !cancelDialog.folioSust.trim())}
            startIcon={cancelDialog.loading ? <CircularProgress size={16} sx={{ color: 'white' }} /> : <CancelIcon />}
            sx={{ textTransform: 'none', fontWeight: 700, bgcolor: RED, boxShadow: 'none', '&:hover': { bgcolor: BLACK }, px: 2.5 }}
            onClick={async () => {
              if (!cancelDialog.row) return;
              setCancelDialog(s => ({ ...s, loading: true }));
              try {
                await api.post(`/accounting/${emitter.id}/invoices/${cancelDialog.row.id}/cancel`, {
                  motive: cancelDialog.motive,
                  folio_sustitucion: cancelDialog.motive === '01' ? cancelDialog.folioSust.trim() : undefined,
                });
                setCancelDialog({ open: false, row: null, motive: '02', folioSust: '', loading: false });
                setSnackbar({ open: true, message: 'Solicitud de cancelación enviada al SAT', severity: 'success' });
                load();
              } catch (e: any) {
                setCancelDialog(s => ({ ...s, loading: false }));
                setSnackbar({ open: true, message: e?.response?.data?.details?.Message || e?.response?.data?.error || 'Error al cancelar', severity: 'error' });
              }
            }}
          >
            {cancelDialog.loading ? 'Cancelando…' : 'Sí, cancelar CFDI'}
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={snackbar.open}
        autoHideDuration={5000}
        onClose={() => setSnackbar(s => ({ ...s, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert
          onClose={() => setSnackbar(s => ({ ...s, open: false }))}
          severity={snackbar.severity}
          variant="filled"
          sx={{ width: '100%' }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}

// ============ Catálogos SAT (subset usable) ============
const USO_CFDI_OPTIONS: { code: string; label: string }[] = [
  { code: 'G01', label: 'G01 - Adquisición de mercancías' },
  { code: 'G02', label: 'G02 - Devoluciones, descuentos o bonificaciones' },
  { code: 'G03', label: 'G03 - Gastos en general' },
  { code: 'I01', label: 'I01 - Construcciones' },
  { code: 'I02', label: 'I02 - Mobiliario y equipo de oficina' },
  { code: 'I04', label: 'I04 - Equipo de cómputo y accesorios' },
  { code: 'I06', label: 'I06 - Comunicaciones telefónicas' },
  { code: 'I08', label: 'I08 - Otra maquinaria y equipo' },
  { code: 'D01', label: 'D01 - Honorarios médicos, dentales y hospitalarios' },
  { code: 'P01', label: 'P01 - Por definir' },
  { code: 'S01', label: 'S01 - Sin efectos fiscales' },
  { code: 'CP01', label: 'CP01 - Pagos' },
];

// Matriz oficial SAT: Uso CFDI permitido por régimen fiscal del receptor.
// Fuente: catálogos SAT 2022+. Si el régimen no está en la matriz, se permite todo.
const USO_CFDI_BY_REGIMEN: Record<string, string[]> = {
  '601': ['G01', 'G02', 'G03', 'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08', 'CP01', 'S01'],
  '603': ['G01', 'G02', 'G03', 'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08', 'CP01', 'S01'],
  '605': ['CP01', 'S01', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10'],
  '606': ['G01', 'G02', 'G03', 'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'CP01', 'S01'],
  '607': ['CP01', 'S01', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10'],
  '608': ['G01', 'G02', 'G03', 'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'CP01', 'S01'],
  '610': ['G01', 'G02', 'G03', 'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08', 'CP01', 'S01'],
  '611': ['CP01', 'S01', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10'],
  '612': ['G01', 'G02', 'G03', 'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'CP01', 'S01'],
  '614': ['CP01', 'S01', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10'],
  '615': ['CP01', 'S01'],
  '616': ['CP01', 'S01'],
  '621': ['G01', 'G02', 'G03', 'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'CP01', 'S01'],
  '622': ['G01', 'G02', 'G03', 'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'CP01', 'S01'],
  '625': ['G01', 'G02', 'G03', 'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'CP01', 'S01'],
  '626': ['G01', 'G02', 'G03', 'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'CP01', 'S01'],
};

function filterUsoCfdiByRegimen(regimen?: string) {
  const allowed = regimen ? USO_CFDI_BY_REGIMEN[regimen] : undefined;
  if (!allowed) return USO_CFDI_OPTIONS;
  return USO_CFDI_OPTIONS.filter(o => allowed.includes(o.code));
}

function pickFallbackUsoCfdi(regimen?: string): string {
  const allowed = regimen ? USO_CFDI_BY_REGIMEN[regimen] : undefined;
  if (!allowed || allowed.length === 0) return 'G03';
  if (allowed.includes('G03')) return 'G03';
  if (allowed.includes('S01')) return 'S01';
  if (allowed.includes('CP01')) return 'CP01';
  return allowed[0];
}

const REGIMEN_FISCAL_OPTIONS: { code: string; label: string }[] = [
  { code: '601', label: '601 - General de Ley Personas Morales' },
  { code: '603', label: '603 - Personas Morales con Fines no Lucrativos' },
  { code: '605', label: '605 - Sueldos y Salarios e Ingresos Asimilados a Salarios' },
  { code: '606', label: '606 - Arrendamiento' },
  { code: '608', label: '608 - Demás ingresos' },
  { code: '610', label: '610 - Residentes en el Extranjero sin Establecimiento Permanente en México' },
  { code: '611', label: '611 - Ingresos por Dividendos (socios y accionistas)' },
  { code: '612', label: '612 - Personas Físicas con Actividades Empresariales y Profesionales' },
  { code: '614', label: '614 - Ingresos por intereses' },
  { code: '615', label: '615 - Régimen de los ingresos por obtención de premios' },
  { code: '616', label: '616 - Sin obligaciones fiscales' },
  { code: '621', label: '621 - Incorporación Fiscal' },
  { code: '622', label: '622 - Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras' },
  { code: '625', label: '625 - Régimen de las Actividades Empresariales con ingresos a través de Plataformas Tecnológicas' },
  { code: '626', label: '626 - Régimen Simplificado de Confianza' },
];

const PAYMENT_FORM_OPTIONS: { code: string; label: string }[] = [
  { code: '01', label: '01 - Efectivo' },
  { code: '02', label: '02 - Cheque nominativo' },
  { code: '03', label: '03 - Transferencia electrónica de fondos' },
  { code: '04', label: '04 - Tarjeta de crédito' },
  { code: '05', label: '05 - Monedero electrónico' },
  { code: '28', label: '28 - Tarjeta de débito' },
  { code: '99', label: '99 - Por definir' },
];

const UNIT_OPTIONS: { code: string; label: string }[] = [
  { code: 'E48', label: 'E48 - Unidad de servicio' },
  { code: 'H87', label: 'H87 - Pieza' },
  { code: 'KGM', label: 'KGM - Kilogramo' },
  { code: 'LTR', label: 'LTR - Litro' },
  { code: 'MTR', label: 'MTR - Metro' },
  { code: 'XBX', label: 'XBX - Caja' },
  { code: 'ACT', label: 'ACT - Actividad' },
  { code: 'HUR', label: 'HUR - Hora' },
];

const IVA_RATE_OPTIONS = [
  { value: 0, label: '0%' },
  { value: 0.08, label: '8% (frontera)' },
  { value: 0.16, label: '16%' },
];
const IVA_RETENTION_OPTIONS = [
  { value: 0, label: 'Sin retención' },
  { value: 0.10666667, label: 'IVA 10.6667% (2/3)' },
  { value: 0.04, label: 'IVA 4%' },
];
const ISR_RETENTION_OPTIONS = [
  { value: 0, label: 'Sin retención' },
  { value: 0.10, label: 'ISR 10%' },
  { value: 0.0125, label: 'ISR 1.25%' },
];

type ManualItem = {
  uid: string;
  product_id?: number | null;
  description: string;
  quantity: number;
  unit_price: number;
  sat_clave_prod_serv: string;
  sat_clave_unidad: string;
  no_identificacion?: string;
  iva_rate: number;
  iva_retention_rate: number;
  isr_retention_rate: number;
  discount: number;
};

function newEmptyItem(): ManualItem {
  return {
    uid: Math.random().toString(36).slice(2),
    product_id: null,
    description: '',
    quantity: 1,
    unit_price: 0,
    sat_clave_prod_serv: '',
    sat_clave_unidad: 'E48',
    no_identificacion: '',
    iva_rate: 0.16,
    iva_retention_rate: 0,
    isr_retention_rate: 0,
    discount: 0,
  };
}


// Convierte un error crudo de Facturama / backend en un objeto presentable.
function formatInvoiceError(raw?: string | null): { headline: string; issues: { field: string; message: string }[] } {
  if (!raw) return { headline: 'Ocurrió un error al timbrar la factura.', issues: [] };
  const text = String(raw).trim();

  // Diccionario campo -> etiqueta amigable en español.
  const FIELD_LABELS: Record<string, string> = {
    'cfdiToCreate.Folio': 'Folio',
    'cfdiToCreate.Serie': 'Serie',
    'cfdiToCreate.PaymentForm': 'Forma de pago',
    'cfdiToCreate.PaymentMethod': 'Método de pago',
    'cfdiToCreate.Currency': 'Moneda',
    'cfdiToCreate.Date': 'Fecha',
    'cfdiToCreate.Receiver': 'Receptor',
    'cfdiToCreate.Receiver.Rfc': 'RFC del receptor',
    'cfdiToCreate.Receiver.Name': 'Razón social del receptor',
    'cfdiToCreate.Receiver.FiscalRegime': 'Régimen fiscal del receptor',
    'cfdiToCreate.Receiver.TaxZipCode': 'Código postal fiscal del receptor',
    'cfdiToCreate.Receiver.CfdiUse': 'Uso de CFDI',
    'cfdiToCreate.Items': 'Conceptos',
    'cfdiToCreate.Items.Quantity': 'Cantidad del concepto',
    'cfdiToCreate.Items.UnitPrice': 'Precio unitario',
    'cfdiToCreate.Items.ProductCode': 'Clave SAT del producto',
    'cfdiToCreate.Items.UnitCode': 'Clave SAT de unidad',
    'cfdiToCreate.Items.Description': 'Descripción del concepto',
  };

  // Separar headline del listado por el primer guion largo "—".
  let headline = 'No se pudo emitir la factura.';
  let rest = text;
  const dashIdx = text.indexOf('—');
  if (dashIdx > -1) {
    headline = text.slice(0, dashIdx).trim().replace(/\.$/, '') + '.';
    rest = text.slice(dashIdx + 1).trim();
  }

  // Cada validación viene separada por " | ".
  const chunks = rest.split('|').map(s => s.trim()).filter(Boolean);
  const issues = chunks.map(c => {
    const m = c.match(/^([\w.]+)\s*:\s*(.+)$/);
    if (m) {
      const rawField = m[1];
      const label = FIELD_LABELS[rawField] || rawField.split('.').pop() || rawField;
      let msg = m[2].trim();
      // Traducir frase común de Facturama.
      msg = msg.replace(/The (\w+) field is required\.?/i, 'Este campo es obligatorio.');
      return { field: label, message: msg };
    }
    return { field: 'Error', message: c };
  });

  return { headline, issues };
}

function NewInvoiceDialog({ open, emitter, onClose, onCreated, prefill }: {
  open: boolean; emitter: Emitter; onClose: () => void; onCreated: () => void;
  prefill?: {
    payment_id?: number;
    reference?: string;
    amount?: number;
    receptor?: { rfc?: string; razon_social?: string; regimen_fiscal?: string; cp?: string; uso_cfdi?: string; email?: string; user_id?: number | null };
  };
}) {
  const [step, setStep] = useState(0);

  // Receptor
  const [clientQuery, setClientQuery] = useState('');
  const [guardandoDirectorio, setGuardandoDirectorio] = useState(false);
  const [avisoDirectorio, setAvisoDirectorio] = useState<string | null>(null);
  const [clientOptions, setClientOptions] = useState<any[]>([]);
  const [selectedClient, setSelectedClient] = useState<any | null>(null);
  const [receptor, setReceptor] = useState({
    rfc: '', razon_social: '', regimen_fiscal: '616', cp: '', uso_cfdi: 'G03', email: '', user_id: null as number | null,
  });

  // Conceptos
  const [items, setItems] = useState<ManualItem[]>([newEmptyItem()]);
  const [products, setProducts] = useState<any[]>([]);

  // Pago
  const [paymentForm, setPaymentForm] = useState('03');
  const [paymentMethod, setPaymentMethod] = useState<'PUE' | 'PPD'>('PUE');
  const [currency, setCurrency] = useState('MXN');
  const [, setSerie] = useState('');
  const [folio, setFolio] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [err, setErr] = useState<string | null>(null);
  const [showUsoWarning, setShowUsoWarning] = useState(false);

  // Reset al abrir
  useEffect(() => {
    if (!open) return;
    setStep(0);
    setClientQuery(''); setClientOptions([]); setSelectedClient(null);
    // Receptor: usar prefill si viene de Pendientes por Timbrar
    const pr = prefill?.receptor;
    if (pr) {
      const rfcUpper = (pr.rfc || '').toUpperCase();
      const regimen = pr.regimen_fiscal || '616';
      // RFC público general → S01
      let inferredUso = rfcUpper === 'XAXX010101000' ? 'S01' : (pr.uso_cfdi || 'G03');
      let hasIncompatibility = false;
      // Regímenes de personas físicas con restricciones: usar S01 si el uso guardado es G03
      // Solo cambiar a S01 si el régimen realmente NO admite G03 según el catálogo
      // del SAT (USO_CFDI_BY_REGIMEN). NO inventar restricciones: 612/606/608/621/625
      // SÍ permiten G03.
      const usosDelRegimen = USO_CFDI_BY_REGIMEN[regimen];
      if (inferredUso === 'G03' && usosDelRegimen && !usosDelRegimen.includes('G03')) {
        inferredUso = 'S01'; // Sin efectos fiscales (más seguro)
        hasIncompatibility = true;
      }
      setReceptor({
        rfc: pr.rfc || '',
        razon_social: pr.razon_social || '',
        regimen_fiscal: regimen,
        cp: pr.cp || '',
        uso_cfdi: inferredUso,
        email: pr.email || '',
        user_id: pr.user_id ?? null,
      });
      setShowUsoWarning(hasIncompatibility);
    } else {
      setReceptor({ rfc: '', razon_social: '', regimen_fiscal: '616', cp: '', uso_cfdi: 'G03', email: '', user_id: null });
      setShowUsoWarning(false);
    }
    // Items: si hay prefill con monto, crear un concepto inicial con la referencia y el monto.
    if (prefill?.amount && prefill.amount > 0) {
      const it = newEmptyItem();
      it.description = `Servicio de logística PO Box${prefill.reference ? ` - Ref: ${prefill.reference}` : ''}`;
      it.quantity = 1;
      // ⚠️ prefill.amount es el TOTAL pagado/depositado (IVA INCLUIDO). El form
      // suma el IVA sobre el unit_price, así que el unit_price debe ser el NETO
      // (monto / 1.16) para que neto + 16% IVA = total del depósito. Antes se
      // pasaba el bruto y se facturaba de más (bruto × 1.16).
      it.unit_price = Math.round((Number(prefill.amount) / 1.16) * 100) / 100;
      it.sat_clave_prod_serv = '78101803';
      it.sat_clave_unidad = 'E48';
      it.iva_rate = 0.16;
      setItems([it]);
    } else {
      setItems([newEmptyItem()]);
    }
    setPaymentForm('03'); setPaymentMethod('PUE'); setCurrency('MXN');
    // Serie: Facturama exige que la serie exista registrada en la sucursal.
    // La dejamos vacía para que Facturama use la serie/folio por defecto del emisor.
    setSerie('');
    setFolio(''); setErr(null);
    // Cargar catálogo de productos
    (async () => {
      try {
        const r = await api.get(`/accounting/${emitter.id}/products`, { params: { limit: 200 } });
        setProducts(r.data.products || []);
      } catch { setProducts([]); }
    })();
  }, [open, emitter.id, prefill]);

  // Búsqueda de clientes (debounced)
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(async () => {
      try {
        const r = await api.get(`/accounting/${emitter.id}/fiscal-clients`, { params: { search: clientQuery } });
        setClientOptions(r.data.clients || []);
      } catch { setClientOptions([]); }
    }, 250);
    return () => clearTimeout(t);
  }, [clientQuery, emitter.id, open]);

  const applyClient = (c: any | null) => {
    setSelectedClient(c);
    if (c) {
      const rfcUpper = (c.rfc || '').toUpperCase();
      const regimen = c.regimen_fiscal || '616';
      let inferredUso = rfcUpper === 'XAXX010101000' ? 'S01' : (c.uso_cfdi || 'G03');
      let hasIncompatibility = false;
      // Regímenes de personas físicas: usar S01 en lugar de G03
      // Solo cambiar a S01 si el régimen realmente NO admite G03 según el catálogo
      // del SAT (USO_CFDI_BY_REGIMEN). NO inventar restricciones: 612/606/608/621/625
      // SÍ permiten G03.
      const usosDelRegimen = USO_CFDI_BY_REGIMEN[regimen];
      if (inferredUso === 'G03' && usosDelRegimen && !usosDelRegimen.includes('G03')) {
        inferredUso = 'S01';
        hasIncompatibility = true;
      }
      setReceptor({
        rfc: c.rfc || '',
        razon_social: c.razon_social || c.full_name || '',
        regimen_fiscal: regimen,
        cp: c.cp || '',
        uso_cfdi: inferredUso,
        email: c.email || '',
        user_id: c.id || null,
      });
      setShowUsoWarning(hasIncompatibility);
    }
  };

  const setItem = (uid: string, patch: Partial<ManualItem>) => {
    setItems((prev) => prev.map((it) => (it.uid === uid ? { ...it, ...patch } : it)));
  };
  const addItem = () => setItems((prev) => [...prev, newEmptyItem()]);
  const removeItem = (uid: string) => setItems((prev) => prev.length > 1 ? prev.filter((it) => it.uid !== uid) : prev);
  const applyProduct = (uid: string, p: any | null) => {
    if (!p) { setItem(uid, { product_id: null }); return; }
    setItem(uid, {
      product_id: p.id,
      description: p.description || '',
      unit_price: parseFloat(p.unit_price) || 0,
      sat_clave_prod_serv: p.sat_clave_prod_serv || '',
      sat_clave_unidad: p.sat_clave_unidad || 'E48',
      no_identificacion: p.sku || '',
      iva_rate: typeof p.tax_rate === 'string' ? parseFloat(p.tax_rate) : (p.tax_rate ?? 0.16),
    });
  };

  // Totales
  const totals = items.reduce((acc, it) => {
    const sub = Math.max(0, (Number(it.quantity) || 0) * (Number(it.unit_price) || 0) - (Number(it.discount) || 0));
    const iva = sub * (Number(it.iva_rate) || 0);
    const ivaRet = sub * (Number(it.iva_retention_rate) || 0);
    const isrRet = sub * (Number(it.isr_retention_rate) || 0);
    acc.subtotal += sub;
    acc.iva += iva;
    acc.retenciones += ivaRet + isrRet;
    return acc;
  }, { subtotal: 0, iva: 0, retenciones: 0 });
  const total = totals.subtotal + totals.iva - totals.retenciones;

  // Validaciones para avanzar de paso
  const receptorValid =
    /^[A-ZÑ&]{3,4}\d{6}[A-Z\d]{3}$/i.test(receptor.rfc.trim()) &&
    !!receptor.razon_social.trim() &&
    !!receptor.regimen_fiscal &&
    /^\d{5}$/.test(receptor.cp.trim()) &&
    !!receptor.uso_cfdi;
  const itemsValid = items.length > 0 && items.every((it) =>
    !!it.description.trim() && !!it.sat_clave_prod_serv.trim() && Number(it.quantity) > 0 && Number(it.unit_price) >= 0
  );

  const submit = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setErr(null);
    setSubmitting(true);
    try {
      const payload = {
        receptor: {
          rfc: receptor.rfc.toUpperCase().trim(),
          razon_social: receptor.razon_social.trim(),
          regimen_fiscal: receptor.regimen_fiscal,
          cp: receptor.cp.trim(),
          uso_cfdi: receptor.uso_cfdi,
          email: receptor.email.trim() || undefined,
          user_id: receptor.user_id,
        },
        items: items.map((it) => ({
          product_id: it.product_id || undefined,
          description: it.description.trim(),
          quantity: Number(it.quantity),
          unit_price: Number(it.unit_price),
          sat_clave_prod_serv: it.sat_clave_prod_serv.trim(),
          sat_clave_unidad: it.sat_clave_unidad || 'E48',
          no_identificacion: it.no_identificacion?.trim() || undefined,
          discount: Number(it.discount) || 0,
          iva_rate: Number(it.iva_rate) || 0,
          iva_retention_rate: Number(it.iva_retention_rate) || 0,
          isr_retention_rate: Number(it.isr_retention_rate) || 0,
        })),
        payment_form: paymentForm,
        payment_method: paymentMethod,
        currency,
        // serie omitida: Facturama usa la serie configurada en la sucursal del emisor
        folio: folio.trim() ? Number(folio) : undefined,
        link_pobox_payment_id: prefill?.payment_id || undefined,
      };
      const r = await api.post(`/accounting/${emitter.id}/invoices/manual`, payload);
      if (r.data?.success) {
        onCreated();
        onClose();
      }
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.response?.data?.error || e?.message || 'Error desconocido al emitir la factura. Revisa los logs.';
      setErr(msg);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <>
      <Dialog open={open} onClose={submitting ? undefined : onClose} maxWidth="lg" fullWidth>
      <DialogTitle sx={{ bgcolor: BLACK, color: 'white' }}>
        Nueva Factura — {emitter.alias || emitter.business_name}
        <Typography variant="caption" sx={{ display: 'block', opacity: 0.8 }}>{emitter.rfc}</Typography>
      </DialogTitle>
      <DialogContent sx={{ pt: 3 }}>
        <Stepper activeStep={step} sx={{ mb: 3 }}>
          <Step><StepLabel>Receptor</StepLabel></Step>
          <Step><StepLabel>Conceptos y pago</StepLabel></Step>
        </Stepper>

        {err && (() => {
          const { headline, issues } = formatInvoiceError(err);
          return (
            <Box sx={{ mb: 2, borderRadius: 2, border: `1px solid ${RED}33`, bgcolor: `${RED}0A`, overflow: 'hidden' }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, px: 2, py: 1.25, borderLeft: `4px solid ${RED}`, bgcolor: `${RED}15` }}>
                <WarningAmberIcon sx={{ color: RED }} />
                <Box sx={{ flex: 1 }}>
                  <Typography sx={{ fontWeight: 700, color: RED, fontSize: '0.95rem' }}>No se pudo emitir la factura</Typography>
                  <Typography sx={{ fontSize: '0.8rem', color: '#666' }}>{headline}</Typography>
                </Box>
                <IconButton size="small" onClick={() => setErr(null)} aria-label="cerrar">
                  <CancelIcon fontSize="small" sx={{ color: '#999' }} />
                </IconButton>
              </Box>
              {issues.length > 0 && (
                <Box sx={{ px: 2.5, py: 1.5 }}>
                  <Typography sx={{ fontSize: '0.78rem', color: '#555', fontWeight: 600, mb: 0.75 }}>Revisa los siguientes campos:</Typography>
                  <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                    {issues.map((it, i) => (
                      <Box component="li" key={i} sx={{ fontSize: '0.85rem', color: '#333', mb: 0.5 }}>
                        <strong style={{ color: BLACK }}>{it.field}:</strong> {it.message}
                      </Box>
                    ))}
                  </Box>
                </Box>
              )}
            </Box>
          );
        })()}

        {step === 0 && (
          <Stack spacing={2}>
            <Autocomplete
              options={clientOptions}
              value={selectedClient}
              onChange={(_, v) => applyClient(v)}
              onInputChange={(_, v) => setClientQuery(v)}
              getOptionLabel={(o) => `${o.box_id ? `[${o.box_id}] ` : ''}${o.razon_social || o.full_name || ''} (${o.rfc})`}
              isOptionEqualToValue={(a, b) => (a.key || a.id) === (b.key || b.id)}
              renderInput={(p) => <TextField {...p} size="small" label="Buscar en el directorio fiscal (RFC, razón social, cliente o casillero)" />}
              noOptionsText="No está en el directorio — captúralo abajo y guárdalo"
            />
            <Divider><Chip label="Datos fiscales del receptor" size="small" /></Divider>
            {/* Alta directa desde la facturación: lo que se captura aquí se
                guarda en el directorio para que la próxima vez sólo se busque
                (tarea 582). */}
            <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: -1 }}>
              <Button
                size="small" startIcon={<SaveIcon fontSize="small" />}
                disabled={!receptorValid || guardandoDirectorio}
                onClick={async () => {
                  setGuardandoDirectorio(true);
                  try {
                    const r = await api.post('/accounting/directorio-fiscal', {
                      razon_social: receptor.razon_social,
                      rfc: receptor.rfc,
                      codigo_postal: receptor.cp,
                      regimen_fiscal: receptor.regimen_fiscal,
                      uso_cfdi: receptor.uso_cfdi,
                      email: receptor.email,
                      user_id: receptor.user_id || null,
                    });
                    setAvisoDirectorio(r.data?.id ? 'Guardado en el directorio fiscal' : 'Guardado');
                  } catch (e: any) {
                    setAvisoDirectorio(e?.response?.data?.error || 'No se pudo guardar en el directorio');
                  } finally { setGuardandoDirectorio(false); }
                }}
                sx={{ textTransform: 'none', color: ORANGE }}
              >
                {guardandoDirectorio ? 'Guardando…' : 'Guardar en el directorio fiscal'}
              </Button>
            </Box>
            {avisoDirectorio && (
              <Alert severity={/no se pudo|ya está/i.test(avisoDirectorio) ? 'warning' : 'success'}
                onClose={() => setAvisoDirectorio(null)} sx={{ mt: -1 }}>
                {avisoDirectorio}
              </Alert>
            )}
            <Grid container spacing={2}>
              <Grid size={{ xs: 12, md: 4 }}>
                <TextField fullWidth size="small" label="RFC *" value={receptor.rfc}
                  onChange={(e) => setReceptor({ ...receptor, rfc: e.target.value.toUpperCase() })}
                  inputProps={{ style: { fontFamily: 'monospace' }, maxLength: 13 }}
                />
              </Grid>
              <Grid size={{ xs: 12, md: 8 }}>
                <TextField fullWidth size="small" label="Razón social *" value={receptor.razon_social}
                  onChange={(e) => setReceptor({ ...receptor, razon_social: e.target.value })} />
              </Grid>
              <Grid size={{ xs: 12, md: 6 }}>
                <FormControl fullWidth size="small">
                  <InputLabel>Régimen fiscal *</InputLabel>
                  <Select label="Régimen fiscal *" value={receptor.regimen_fiscal}
                    onChange={(e) => {
                      const newRegimen = String(e.target.value);
                      const allowed = USO_CFDI_BY_REGIMEN[newRegimen];
                      const currentUso = receptor.uso_cfdi;
                      const needsFix = allowed && !allowed.includes(currentUso);
                      setReceptor({
                        ...receptor,
                        regimen_fiscal: newRegimen,
                        uso_cfdi: needsFix ? pickFallbackUsoCfdi(newRegimen) : currentUso,
                      });
                      if (needsFix) setShowUsoWarning(true);
                    }}>
                    {REGIMEN_FISCAL_OPTIONS.map((o) => <MenuItem key={o.code} value={o.code}>{o.label}</MenuItem>)}
                  </Select>
                </FormControl>
              </Grid>
              <Grid size={{ xs: 12, md: 3 }}>
                <TextField fullWidth size="small" label="CP receptor *" value={receptor.cp}
                  onChange={(e) => setReceptor({ ...receptor, cp: e.target.value.replace(/\D/g, '').slice(0, 5) })} />
              </Grid>
              <Grid size={{ xs: 12, md: 3 }}>
                <FormControl fullWidth size="small">
                  <InputLabel>Uso CFDI *</InputLabel>
                  <Select label="Uso CFDI *" value={receptor.uso_cfdi}
                    onChange={(e) => setReceptor({ ...receptor, uso_cfdi: String(e.target.value) })}>
                    {filterUsoCfdiByRegimen(receptor.regimen_fiscal).map((o) => <MenuItem key={o.code} value={o.code}>{o.label}</MenuItem>)}
                  </Select>
                </FormControl>
              </Grid>
              <Grid size={{ xs: 12 }}>
                <TextField fullWidth size="small" label="Email (opcional, para envío del CFDI)" value={receptor.email}
                  onChange={(e) => setReceptor({ ...receptor, email: e.target.value })} />
              </Grid>
            </Grid>
          </Stack>
        )}

        {step === 1 && (
          <Stack spacing={2}>
            <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>Conceptos</Typography>
            {items.map((it, idx) => (
              <Paper key={it.uid} variant="outlined" sx={{ p: 2 }}>
                <Stack spacing={1.5}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <Typography variant="caption" sx={{ fontWeight: 700 }}>Concepto #{idx + 1}</Typography>
                    <Box sx={{ flex: 1 }} />
                    <IconButton size="small" disabled={items.length <= 1} onClick={() => removeItem(it.uid)}>
                      <DeleteIcon fontSize="small" sx={{ color: items.length <= 1 ? 'grey.400' : RED }} />
                    </IconButton>
                  </Box>
                  <Autocomplete
                    options={products}
                    value={products.find((p) => p.id === it.product_id) || null}
                    onChange={(_, v) => applyProduct(it.uid, v)}
                    getOptionLabel={(o) => `${o.sku ? `[${o.sku}] ` : ''}${o.description} — ${fmt(parseFloat(o.unit_price) || 0)}`}
                    isOptionEqualToValue={(a, b) => a.id === b.id}
                    renderInput={(p) => <TextField {...p} size="small" label="Buscar en inventario (opcional)" />}
                    noOptionsText="Sin productos — captura manualmente abajo"
                  />
                  <Grid container spacing={1.5}>
                    <Grid size={{ xs: 12, md: 6 }}>
                      <TextField fullWidth size="small" label="Descripción *" value={it.description}
                        onChange={(e) => setItem(it.uid, { description: e.target.value })} />
                    </Grid>
                    <Grid size={{ xs: 6, md: 3 }}>
                      <TextField fullWidth size="small" label="Clave SAT prod/serv *" value={it.sat_clave_prod_serv}
                        onChange={(e) => setItem(it.uid, { sat_clave_prod_serv: e.target.value })}
                        inputProps={{ style: { fontFamily: 'monospace' }, maxLength: 8 }} />
                    </Grid>
                    <Grid size={{ xs: 6, md: 3 }}>
                      <FormControl fullWidth size="small">
                        <InputLabel>Unidad</InputLabel>
                        <Select label="Unidad" value={it.sat_clave_unidad}
                          onChange={(e) => setItem(it.uid, { sat_clave_unidad: String(e.target.value) })}>
                          {UNIT_OPTIONS.map((u) => <MenuItem key={u.code} value={u.code}>{u.label}</MenuItem>)}
                        </Select>
                      </FormControl>
                    </Grid>
                    <Grid size={{ xs: 4, md: 2 }}>
                      <TextField fullWidth size="small" type="number" label="Cantidad *" value={it.quantity}
                        onChange={(e) => setItem(it.uid, { quantity: Number(e.target.value) })}
                        inputProps={{ min: 0, step: '0.01' }} />
                    </Grid>
                    <Grid size={{ xs: 4, md: 2 }}>
                      <TextField fullWidth size="small" type="number" label="Precio unitario *" value={it.unit_price}
                        onChange={(e) => setItem(it.uid, { unit_price: Number(e.target.value) })}
                        inputProps={{ min: 0, step: '0.01' }} />
                    </Grid>
                    <Grid size={{ xs: 4, md: 2 }}>
                      <TextField fullWidth size="small" type="number" label="Descuento" value={it.discount}
                        onChange={(e) => setItem(it.uid, { discount: Number(e.target.value) })}
                        inputProps={{ min: 0, step: '0.01' }} />
                    </Grid>
                    <Grid size={{ xs: 12, md: 2 }}>
                      <FormControl fullWidth size="small">
                        <InputLabel>IVA</InputLabel>
                        <Select label="IVA" value={it.iva_rate}
                          onChange={(e) => setItem(it.uid, { iva_rate: Number(e.target.value) })}>
                          {IVA_RATE_OPTIONS.map((o) => <MenuItem key={o.value} value={o.value}>{o.label}</MenuItem>)}
                        </Select>
                      </FormControl>
                    </Grid>
                    <Grid size={{ xs: 6, md: 2 }}>
                      <FormControl fullWidth size="small">
                        <InputLabel>Ret. IVA</InputLabel>
                        <Select label="Ret. IVA" value={it.iva_retention_rate}
                          onChange={(e) => setItem(it.uid, { iva_retention_rate: Number(e.target.value) })}>
                          {IVA_RETENTION_OPTIONS.map((o) => <MenuItem key={o.value} value={o.value}>{o.label}</MenuItem>)}
                        </Select>
                      </FormControl>
                    </Grid>
                    <Grid size={{ xs: 6, md: 2 }}>
                      <FormControl fullWidth size="small">
                        <InputLabel>Ret. ISR</InputLabel>
                        <Select label="Ret. ISR" value={it.isr_retention_rate}
                          onChange={(e) => setItem(it.uid, { isr_retention_rate: Number(e.target.value) })}>
                          {ISR_RETENTION_OPTIONS.map((o) => <MenuItem key={o.value} value={o.value}>{o.label}</MenuItem>)}
                        </Select>
                      </FormControl>
                    </Grid>
                  </Grid>
                  <Box sx={{ display: 'flex', justifyContent: 'flex-end', fontSize: '0.85rem', color: 'text.secondary' }}>
                    Importe: <b style={{ marginLeft: 6 }}>
                      {fmt(Math.max(0, (Number(it.quantity) || 0) * (Number(it.unit_price) || 0) - (Number(it.discount) || 0)))}
                    </b>
                  </Box>
                </Stack>
              </Paper>
            ))}
            <Box>
              <Button startIcon={<AddIcon />} onClick={addItem} sx={{ textTransform: 'none', color: ORANGE }}>
                Agregar concepto
              </Button>
            </Box>

            <Divider><Chip label="Datos de pago" size="small" /></Divider>
            <Grid container spacing={2}>
              <Grid size={{ xs: 12, md: 4 }}>
                <FormControl fullWidth size="small">
                  <InputLabel>Forma de pago</InputLabel>
                  <Select label="Forma de pago" value={paymentForm} onChange={(e) => setPaymentForm(String(e.target.value))}>
                    {PAYMENT_FORM_OPTIONS.map((o) => <MenuItem key={o.code} value={o.code}>{o.label}</MenuItem>)}
                  </Select>
                </FormControl>
              </Grid>
              <Grid size={{ xs: 6, md: 2 }}>
                <FormControl fullWidth size="small">
                  <InputLabel>Método</InputLabel>
                  <Select label="Método" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as 'PUE' | 'PPD')}>
                    <MenuItem value="PUE">PUE (Pago en una exhibición)</MenuItem>
                    <MenuItem value="PPD">PPD (Pago en parcialidades)</MenuItem>
                  </Select>
                </FormControl>
              </Grid>
              <Grid size={{ xs: 6, md: 2 }}>
                <FormControl fullWidth size="small">
                  <InputLabel>Moneda</InputLabel>
                  <Select label="Moneda" value={currency} onChange={(e) => setCurrency(String(e.target.value))}>
                    <MenuItem value="MXN">MXN</MenuItem>
                    <MenuItem value="USD">USD</MenuItem>
                    <MenuItem value="EUR">EUR</MenuItem>
                  </Select>
                </FormControl>
              </Grid>
              <Grid size={{ xs: 6, md: 4 }}>
                <TextField fullWidth size="small" type="number" label="Folio" value={folio}
                  onChange={(e) => setFolio(e.target.value)}
                  placeholder="Auto"
                  helperText="Vacío = siguiente consecutivo de Facturama"
                  InputLabelProps={{ shrink: true }}
                />
              </Grid>
            </Grid>

            <Paper variant="outlined" sx={{ p: 2, bgcolor: '#fafafa' }}>
              <Stack spacing={0.5}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Subtotal</span><b>{fmt(totals.subtotal)}</b>
                </Box>
                <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>IVA</span><b>{fmt(totals.iva)}</b>
                </Box>
                {totals.retenciones > 0 && (
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', color: RED }}>
                    <span>Retenciones</span><b>−{fmt(totals.retenciones)}</b>
                  </Box>
                )}
                <Divider />
                <Box sx={{ display: 'flex', justifyContent: 'space-between', fontSize: '1.1rem' }}>
                  <b>Total</b><b style={{ color: ORANGE }}>{fmt(total)}</b>
                </Box>
              </Stack>
            </Paper>
          </Stack>
        )}

      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={submitting}>Cancelar</Button>
        {step === 1 && <Button onClick={() => setStep(0)} disabled={submitting}>Atrás</Button>}
        {step === 0 && (
          <Button variant="contained"
            sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK } }}
            disabled={!receptorValid}
            onClick={() => setStep(1)}>
            Siguiente
          </Button>
        )}
        {step === 1 && (
          <Button variant="contained"
            sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK } }}
            disabled={!itemsValid || submitting}
            onClick={submit}>
            {submitting ? 'Timbrando…' : `Emitir CFDI · ${fmt(total)}`}
          </Button>
        )}
      </DialogActions>
    </Dialog>

    {/* Modal de advertencia: Incompatibilidad uso CFDI / régimen fiscal */}
    <Dialog open={showUsoWarning} onClose={() => setShowUsoWarning(false)} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ bgcolor: '#f59e0b', color: 'white', display: 'flex', alignItems: 'center', gap: 1 }}>
        <Box component="span" sx={{ fontSize: '1.5rem' }}>⚠️</Box>
        Advertencia: Incompatibilidad detectada
      </DialogTitle>
      <DialogContent sx={{ pt: 3 }}>
        <Typography variant="body1" sx={{ mb: 2 }}>
          <strong>La clave G03 (Gastos en general)</strong> no es compatible con el <strong>régimen {receptor.regimen_fiscal}</strong> según el catálogo del SAT.
        </Typography>
        <Typography variant="body2" sx={{ mb: 2, color: 'text.secondary' }}>
          Se ha cambiado automáticamente a <strong>S01 (Sin efectos fiscales)</strong> para evitar errores de validación.
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Por favor notifica a servicio al cliente para que actualice los datos fiscales del receptor.
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setShowUsoWarning(false)} sx={{ color: 'text.secondary' }}>
          Entendido
        </Button>
        <Button
          variant="contained"
          onClick={() => {
            setShowUsoWarning(false);
            // Aquí puedes agregar lógica para notificar automáticamente si lo deseas
          }}
          sx={{ bgcolor: '#f59e0b', '&:hover': { bgcolor: '#d97706' } }}
        >
          Notificar a servicio al cliente
        </Button>
      </DialogActions>
    </Dialog>
    </>
  );
}

// =======================================================================
// INVENTARIOS
// =======================================================================
function InventoryTab({ emitter }: { emitter: Emitter }) {
  const [subTab, setSubTab] = useState(0);
  return (
    <Box>
      <Tabs
        value={subTab}
        onChange={(_, v) => setSubTab(v)}
        sx={{
          mb: 2,
          minHeight: 40,
          '& .MuiTab-root': { textTransform: 'none', fontWeight: 600, minHeight: 40, color: BLACK },
          '& .Mui-selected': { color: `${ORANGE} !important` },
          '& .MuiTabs-indicator': { bgcolor: ORANGE },
        }}
      >
        <Tab label="Productos" icon={<Inventory2Icon fontSize="small" />} iconPosition="start" />
        <Tab label="Categorías" icon={<CategoryIcon fontSize="small" />} iconPosition="start" />
      </Tabs>
      {subTab === 0 && <ProductsSection emitter={emitter} />}
      {subTab === 1 && <CategoriesSection emitter={emitter} />}
    </Box>
  );
}

function CategoriesSection({ emitter }: { emitter: Emitter }) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState<{ open: boolean; row: any | null }>({ open: false, row: null });

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.get(`/accounting/${emitter.id}/categories`);
      setRows(res.data.categories || []);
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, [emitter.id]); // eslint-disable-line

  const save = async (data: any) => {
    if (dialog.row?.id) {
      await api.put(`/accounting/${emitter.id}/categories/${dialog.row.id}`, data);
    } else {
      await api.post(`/accounting/${emitter.id}/categories`, data);
    }
    setDialog({ open: false, row: null });
    load();
  };

  const remove = async (id: number) => {
    if (!confirm('¿Eliminar categoría?')) return;
    await api.delete(`/accounting/${emitter.id}/categories/${id}`);
    load();
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', mb: 2 }}>
        <Typography variant="subtitle2" sx={{ flex: 1, color: BLACK }}>Categorías de producto/servicio</Typography>
        <Button startIcon={<AddIcon />} variant="contained" size="small" onClick={() => setDialog({ open: true, row: null })} sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK }, textTransform: 'none' }}>Nueva categoría</Button>
      </Box>

      {loading ? <Box sx={{ py: 4, textAlign: 'center' }}><CircularProgress sx={{ color: ORANGE }} /></Box> :
        rows.length === 0 ? <Alert severity="info">Aún no hay categorías. Crea la primera para organizar tu inventario.</Alert> : (
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Nombre</TableCell>
                <TableCell>Clave SAT</TableCell>
                <TableCell>Unidad</TableCell>
                <TableCell align="right">IVA</TableCell>
                <TableCell align="right">Productos</TableCell>
                <TableCell align="center">Acciones</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id} hover>
                  <TableCell>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      {r.color && <Box sx={{ width: 12, height: 12, bgcolor: r.color, borderRadius: '50%' }} />}
                      <Typography variant="body2" fontWeight="bold">{r.name}</Typography>
                    </Box>
                    {r.description && <Typography variant="caption" color="text.secondary">{r.description}</Typography>}
                  </TableCell>
                  <TableCell sx={{ fontFamily: 'monospace' }}>{r.sat_clave_prod_serv || '—'}</TableCell>
                  <TableCell sx={{ fontFamily: 'monospace' }}>{r.sat_clave_unidad}</TableCell>
                  <TableCell align="right">{(parseFloat(r.default_tax_rate) * 100).toFixed(0)}%</TableCell>
                  <TableCell align="right">{r.product_count}</TableCell>
                  <TableCell align="center">
                    <IconButton size="small" onClick={() => setDialog({ open: true, row: r })}><EditIcon fontSize="small" /></IconButton>
                    <IconButton size="small" onClick={() => remove(r.id)}><DeleteIcon fontSize="small" sx={{ color: RED }} /></IconButton>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

      <CategoryDialog open={dialog.open} row={dialog.row} onClose={() => setDialog({ open: false, row: null })} onSave={save} />
    </Box>
  );
}

function CategoryDialog({ open, row, onClose, onSave }: any) {
  const [form, setForm] = useState<any>({});
  useEffect(() => {
    setForm(row || { name: '', description: '', sat_clave_prod_serv: '', sat_clave_unidad: 'H87', default_tax_rate: 0.16, color: '#F05A28' });
  }, [row, open]);
  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ bgcolor: BLACK, color: 'white' }}>{row ? 'Editar categoría' : 'Nueva categoría'}</DialogTitle>
      <DialogContent sx={{ pt: 3 }}>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <TextField label="Nombre *" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} fullWidth size="small" />
          <TextField label="Descripción" value={form.description || ''} onChange={(e) => setForm({ ...form, description: e.target.value })} fullWidth size="small" multiline rows={2} />
          <Stack direction="row" spacing={2}>
            <TextField label="Clave SAT ProdServ" value={form.sat_clave_prod_serv || ''} onChange={(e) => setForm({ ...form, sat_clave_prod_serv: e.target.value })} size="small" sx={{ flex: 1 }} helperText="Ej: 78101800" />
            <TextField label="Clave Unidad SAT" value={form.sat_clave_unidad || 'H87'} onChange={(e) => setForm({ ...form, sat_clave_unidad: e.target.value })} size="small" sx={{ width: 140 }} helperText="Ej: H87 (Pieza)" />
          </Stack>
          <Stack direction="row" spacing={2}>
            <TextField label="IVA (decimal)" type="number" inputProps={{ step: 0.01, min: 0, max: 1 }} value={form.default_tax_rate ?? 0.16} onChange={(e) => setForm({ ...form, default_tax_rate: parseFloat(e.target.value) })} size="small" sx={{ flex: 1 }} helperText="0.16 = 16%" />
            <TextField label="Color" type="color" value={form.color || '#F05A28'} onChange={(e) => setForm({ ...form, color: e.target.value })} size="small" sx={{ width: 120 }} />
          </Stack>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancelar</Button>
        <Button variant="contained" sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK } }} onClick={() => onSave(form)} disabled={!form.name}>Guardar</Button>
      </DialogActions>
    </Dialog>
  );
}

function ProductsSection({ emitter }: { emitter: Emitter }) {
  const [rows, setRows] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<string>('all');
  const [lowStock, setLowStock] = useState(false);
  const [dialog, setDialog] = useState<{ open: boolean; row: any | null }>({ open: false, row: null });
  const [stockDialog, setStockDialog] = useState<{ open: boolean; row: any | null }>({ open: false, row: null });

  const load = async () => {
    setLoading(true);
    try {
      const params: any = {};
      if (search.trim()) params.search = search.trim();
      if (catFilter !== 'all') params.category_id = catFilter;
      if (lowStock) params.low_stock = 'true';
      const [pr, cr] = await Promise.all([
        api.get(`/accounting/${emitter.id}/products`, { params }),
        api.get(`/accounting/${emitter.id}/categories`),
      ]);
      setRows(pr.data.products || []);
      setCategories(cr.data.categories || []);
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, [emitter.id, catFilter, lowStock]); // eslint-disable-line

  const save = async (data: any) => {
    if (dialog.row?.id) await api.put(`/accounting/${emitter.id}/products/${dialog.row.id}`, data);
    else await api.post(`/accounting/${emitter.id}/products`, data);
    setDialog({ open: false, row: null });
    load();
  };

  const remove = async (id: number) => {
    if (!confirm('¿Eliminar producto del catálogo?')) return;
    await api.delete(`/accounting/${emitter.id}/products/${id}`);
    load();
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, flexWrap: 'wrap' }}>
        <TextField size="small" placeholder="Buscar SKU, descripción, clave SAT…" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load()}
          sx={{ minWidth: 280 }} InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }} />
        <FormControl size="small" sx={{ minWidth: 180 }}>
          <InputLabel>Categoría</InputLabel>
          <Select label="Categoría" value={catFilter} onChange={(e) => setCatFilter(String(e.target.value))}>
            <MenuItem value="all">Todas</MenuItem>
            {categories.map((c) => <MenuItem key={c.id} value={c.id}>{c.name}</MenuItem>)}
          </Select>
        </FormControl>
        <FormControlLabel control={<Switch size="small" checked={lowStock} onChange={(e) => setLowStock(e.target.checked)} />} label="Stock bajo" />
        <Button variant="contained" size="small" onClick={load} sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK }, textTransform: 'none' }}>Buscar</Button>
        <Box sx={{ flex: 1 }} />
        <Button startIcon={<AddIcon />} variant="contained" onClick={() => setDialog({ open: true, row: null })} sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK }, textTransform: 'none' }}>Nuevo producto</Button>
      </Box>

      {loading ? <Box sx={{ py: 4, textAlign: 'center' }}><CircularProgress sx={{ color: ORANGE }} /></Box> :
        rows.length === 0 ? <Alert severity="info">No hay productos con los filtros actuales. Crea el primero o importa desde una factura recibida.</Alert> : (
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>SKU</TableCell>
                <TableCell>Descripción</TableCell>
                <TableCell>Categoría</TableCell>
                <TableCell>Clave SAT</TableCell>
                <TableCell align="right">Precio</TableCell>
                <TableCell align="right">IVA</TableCell>
                <TableCell align="right">Stock</TableCell>
                <TableCell align="center">Acciones</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((r) => {
                const low = parseFloat(r.stock_qty) <= parseFloat(r.min_stock || 0) && parseFloat(r.min_stock || 0) > 0;
                return (
                  <TableRow key={r.id} hover>
                    <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>{r.sku || '—'}</TableCell>
                    <TableCell>
                      <Typography variant="body2" fontWeight="bold">{r.description}</Typography>
                      {r.is_service && <Chip label="Servicio" size="small" variant="outlined" sx={{ height: 18, fontSize: '0.65rem' }} />}
                    </TableCell>
                    <TableCell>
                      {r.category_name ? <Chip label={r.category_name} size="small" sx={{ bgcolor: r.category_color || '#e5e7eb', color: r.category_color ? 'white' : BLACK }} /> : '—'}
                    </TableCell>
                    <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}>{r.sat_clave_prod_serv}</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 'bold' }}>{fmt(parseFloat(r.unit_price))}</TableCell>
                    <TableCell align="right">{(parseFloat(r.tax_rate) * 100).toFixed(0)}%</TableCell>
                    <TableCell align="right">
                      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 0.5 }}>
                        {low && <Tooltip title="Stock bajo"><WarningAmberIcon fontSize="small" sx={{ color: RED }} /></Tooltip>}
                        <Typography variant="body2" fontWeight="bold" sx={{ color: low ? RED : BLACK }}>{parseFloat(r.stock_qty).toFixed(r.is_service ? 0 : 2)}</Typography>
                      </Box>
                    </TableCell>
                    <TableCell align="center">
                      <Tooltip title="Movimiento de stock">
                        <IconButton size="small" onClick={() => setStockDialog({ open: true, row: r })}><Inventory2Icon fontSize="small" sx={{ color: ORANGE }} /></IconButton>
                      </Tooltip>
                      <IconButton size="small" onClick={() => setDialog({ open: true, row: r })}><EditIcon fontSize="small" /></IconButton>
                      <IconButton size="small" onClick={() => remove(r.id)}><DeleteIcon fontSize="small" sx={{ color: RED }} /></IconButton>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}

      <ProductDialog open={dialog.open} row={dialog.row} categories={categories} onClose={() => setDialog({ open: false, row: null })} onSave={save} />
      <StockAdjustDialog open={stockDialog.open} row={stockDialog.row} emitterId={emitter.id} onClose={() => setStockDialog({ open: false, row: null })} onSaved={load} />
    </Box>
  );
}

function ProductDialog({ open, row, categories, onClose, onSave }: any) {
  const [form, setForm] = useState<any>({});
  useEffect(() => {
    setForm(row || {
      category_id: '', sku: '', description: '', sat_clave_prod_serv: '',
      sat_clave_unidad: 'H87', unit_measure: 'Pieza', unit_price: 0, currency: 'MXN',
      tax_rate: 0.16, tax_included: false, stock_qty: 0, min_stock: 0,
      barcode: '', is_service: false, notes: ''
    });
  }, [row, open]);

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle sx={{ bgcolor: BLACK, color: 'white' }}>{row ? 'Editar producto' : 'Nuevo producto / servicio'}</DialogTitle>
      <DialogContent sx={{ pt: 3 }}>
        <Grid container spacing={2} sx={{ mt: 0 }}>
          <Grid size={{ xs: 12, md: 8 }}>
            <TextField label="Descripción *" value={form.description || ''} onChange={(e) => setForm({ ...form, description: e.target.value })} fullWidth size="small" />
          </Grid>
          <Grid size={{ xs: 12, md: 4 }}>
            <TextField label="SKU / Código" value={form.sku || ''} onChange={(e) => setForm({ ...form, sku: e.target.value })} fullWidth size="small" />
          </Grid>
          <Grid size={{ xs: 12, md: 6 }}>
            <FormControl size="small" fullWidth>
              <InputLabel>Categoría</InputLabel>
              <Select label="Categoría" value={form.category_id || ''} onChange={(e) => {
                const cat = categories.find((c: any) => c.id === e.target.value);
                setForm({
                  ...form,
                  category_id: e.target.value,
                  sat_clave_prod_serv: form.sat_clave_prod_serv || cat?.sat_clave_prod_serv || '',
                  sat_clave_unidad: form.sat_clave_unidad || cat?.sat_clave_unidad || 'H87',
                  tax_rate: form.tax_rate ?? cat?.default_tax_rate ?? 0.16,
                });
              }}>
                <MenuItem value=""><em>Sin categoría</em></MenuItem>
                {categories.map((c: any) => <MenuItem key={c.id} value={c.id}>{c.name}</MenuItem>)}
              </Select>
            </FormControl>
          </Grid>
          <Grid size={{ xs: 6, md: 3 }}>
            <TextField label="Clave SAT ProdServ *" value={form.sat_clave_prod_serv || ''} onChange={(e) => setForm({ ...form, sat_clave_prod_serv: e.target.value })} fullWidth size="small" helperText="Ej: 78101800" />
          </Grid>
          <Grid size={{ xs: 6, md: 3 }}>
            <TextField label="Clave Unidad SAT *" value={form.sat_clave_unidad || 'H87'} onChange={(e) => setForm({ ...form, sat_clave_unidad: e.target.value })} fullWidth size="small" helperText="Ej: H87" />
          </Grid>

          <Grid size={{ xs: 6, md: 3 }}>
            <TextField label="Unidad (visual)" value={form.unit_measure || 'Pieza'} onChange={(e) => setForm({ ...form, unit_measure: e.target.value })} fullWidth size="small" />
          </Grid>
          <Grid size={{ xs: 6, md: 3 }}>
            <TextField label="Precio unitario" type="number" inputProps={{ step: 0.01 }} value={form.unit_price ?? 0} onChange={(e) => setForm({ ...form, unit_price: parseFloat(e.target.value) })} fullWidth size="small" />
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <FormControl size="small" fullWidth>
              <InputLabel>Moneda</InputLabel>
              <Select label="Moneda" value={form.currency || 'MXN'} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                <MenuItem value="MXN">MXN</MenuItem>
                <MenuItem value="USD">USD</MenuItem>
              </Select>
            </FormControl>
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField label="IVA" type="number" inputProps={{ step: 0.01, min: 0, max: 1 }} value={form.tax_rate ?? 0.16} onChange={(e) => setForm({ ...form, tax_rate: parseFloat(e.target.value) })} fullWidth size="small" helperText="0.16 = 16%" />
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <FormControlLabel control={<Switch checked={!!form.tax_included} onChange={(e) => setForm({ ...form, tax_included: e.target.checked })} />} label="IVA incl." />
          </Grid>

          <Grid size={{ xs: 6, md: 3 }}>
            <TextField label="Stock inicial" type="number" inputProps={{ step: 0.01 }} value={form.stock_qty ?? 0} onChange={(e) => setForm({ ...form, stock_qty: parseFloat(e.target.value) })} fullWidth size="small" disabled={!!row} helperText={row ? 'Usa movimiento de stock' : ''} />
          </Grid>
          <Grid size={{ xs: 6, md: 3 }}>
            <TextField label="Stock mínimo" type="number" inputProps={{ step: 0.01 }} value={form.min_stock ?? 0} onChange={(e) => setForm({ ...form, min_stock: parseFloat(e.target.value) })} fullWidth size="small" />
          </Grid>
          <Grid size={{ xs: 12, md: 4 }}>
            <TextField label="Código de barras" value={form.barcode || ''} onChange={(e) => setForm({ ...form, barcode: e.target.value })} fullWidth size="small" />
          </Grid>
          <Grid size={{ xs: 12, md: 2 }}>
            <FormControlLabel control={<Switch checked={!!form.is_service} onChange={(e) => setForm({ ...form, is_service: e.target.checked })} />} label="Servicio" />
          </Grid>
          <Grid size={{ xs: 12 }}>
            <TextField label="Notas" value={form.notes || ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} fullWidth size="small" multiline rows={2} />
          </Grid>
        </Grid>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancelar</Button>
        <Button variant="contained" sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK } }} onClick={() => onSave(form)} disabled={!form.description || !form.sat_clave_prod_serv}>Guardar</Button>
      </DialogActions>
    </Dialog>
  );
}

function StockAdjustDialog({ open, row, emitterId, onClose, onSaved }: any) {
  const [type, setType] = useState<'in' | 'out' | 'adjust'>('in');
  const [qty, setQty] = useState<string>('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (open) { setType('in'); setQty(''); setReason(''); } }, [open]);

  const save = async () => {
    if (!qty) return;
    setSaving(true);
    try {
      await api.post(`/accounting/${emitterId}/products/${row.id}/stock`, {
        movement_type: type, quantity: parseFloat(qty), reason
      });
      onSaved();
      onClose();
    } finally { setSaving(false); }
  };

  if (!row) return null;
  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ bgcolor: BLACK, color: 'white' }}>Movimiento de inventario</DialogTitle>
      <DialogContent sx={{ pt: 3 }}>
        <Typography variant="body2" sx={{ mb: 2 }}>{row.description} · Stock actual: <b>{parseFloat(row.stock_qty).toFixed(2)}</b></Typography>
        <Stack spacing={2}>
          <FormControl size="small" fullWidth>
            <InputLabel>Tipo</InputLabel>
            <Select label="Tipo" value={type} onChange={(e) => setType(e.target.value as any)}>
              <MenuItem value="in">Entrada (sumar)</MenuItem>
              <MenuItem value="out">Salida (restar)</MenuItem>
              <MenuItem value="adjust">Ajuste (fijar cantidad)</MenuItem>
            </Select>
          </FormControl>
          <TextField label="Cantidad" type="number" inputProps={{ step: 0.01 }} value={qty} onChange={(e) => setQty(e.target.value)} size="small" fullWidth />
          <TextField label="Motivo" value={reason} onChange={(e) => setReason(e.target.value)} size="small" fullWidth multiline rows={2} />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancelar</Button>
        <Button variant="contained" sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK } }} onClick={save} disabled={saving || !qty}>Aplicar</Button>
      </DialogActions>
    </Dialog>
  );
}

// =======================================================================
// FACTURAS RECIBIDAS
// =======================================================================
function ReceivedInvoicesTab({ emitter }: { emitter: Emitter }) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [detail, setDetail] = useState<any | null>(null);

  // Confirm dialog + snackbar (reemplazo de window.confirm/alert nativos)
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    severity?: 'warning' | 'danger' | 'info';
    onConfirm?: () => void | Promise<void>;
  }>({ open: false, title: '', message: '' });
  const [snack, setSnack] = useState<{ open: boolean; severity: 'success' | 'error' | 'info' | 'warning'; message: string }>({ open: false, severity: 'info', message: '' });
  const askConfirm = (opts: Omit<typeof confirmState, 'open'>) => setConfirmState({ ...opts, open: true });
  const notify = (severity: 'success' | 'error' | 'info' | 'warning', message: string) => setSnack({ open: true, severity, message });

  const load = async () => {
    setLoading(true);
    try {
      const params: any = {};
      if (search.trim()) params.search = search.trim();
      const res = await api.get(`/accounting/${emitter.id}/received-invoices`, { params });
      setRows(res.data.invoices || []);
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, [emitter.id]); // eslint-disable-line

  const remove = async (id: number) => {
    askConfirm({
      title: 'Eliminar factura recibida',
      message: 'Se revertirá el inventario importado de esta factura. Esta acción no se puede deshacer.',
      confirmLabel: 'Eliminar',
      severity: 'danger',
      onConfirm: async () => {
        try {
          await api.delete(`/accounting/${emitter.id}/received-invoices/${id}`);
          notify('success', 'Factura eliminada.');
          load();
        } catch (e: any) {
          notify('error', e?.response?.data?.error || e?.message || 'Error al eliminar la factura');
        }
      },
    });
  };

  const [importingId, setImportingId] = useState<number | null>(null);
  const importToInventory = async (row: any) => {
    if (row.tipo_comprobante !== 'I') {
      notify('warning', 'Sólo se puede importar inventario de CFDI tipo Ingreso (I).');
      return;
    }
    askConfirm({
      title: 'Importar conceptos al inventario',
      message: `¿Importar al inventario los conceptos de la factura ${row.serie || ''}${row.folio || row.id}? Se crearán o sumarán productos según el XML.`,
      confirmLabel: 'Importar',
      severity: 'warning',
      onConfirm: async () => {
        setImportingId(row.id);
        try {
          const res = await api.post(`/accounting/${emitter.id}/received-invoices/${row.id}/import-inventory`);
          const { imported_items, skipped_items, total_items } = res.data || {};
          notify(
            'success',
            `Importación completada: ${imported_items}/${total_items} conceptos al inventario${skipped_items ? ` (${skipped_items} omitidos)` : ''}.`
          );
          load();
        } catch (e: any) {
          notify('error', e?.response?.data?.error || e?.response?.data?.message || 'Error al importar al inventario');
        } finally {
          setImportingId(null);
        }
      },
    });
  };

  const openDetail = async (id: number) => {
    const res = await api.get(`/accounting/${emitter.id}/received-invoices/${id}`);
    setDetail({ ...res.data.invoice, items: res.data.items });
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, flexWrap: 'wrap' }}>
        <TextField size="small" placeholder="Buscar UUID, RFC emisor, folio…" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load()}
          sx={{ minWidth: 300 }} InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }} />
        <Button variant="contained" size="small" onClick={load} sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK }, textTransform: 'none' }}>Buscar</Button>
        <Box sx={{ flex: 1 }} />
        <Button startIcon={<UploadFileIcon />} variant="contained" onClick={() => setUploadOpen(true)} sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK }, textTransform: 'none' }}>Subir XML</Button>
      </Box>

      <Alert severity="info" sx={{ mb: 2 }}>
        Sube el XML del CFDI recibido de tu proveedor. El sistema extrae los datos y puede <b>cargar automáticamente el inventario</b> si la factura es de tipo Ingreso.
      </Alert>

      {loading ? <Box sx={{ py: 4, textAlign: 'center' }}><CircularProgress sx={{ color: ORANGE }} /></Box> :
        rows.length === 0 ? <Alert severity="info">Aún no has cargado facturas recibidas.</Alert> : (
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Folio</TableCell>
                <TableCell>Proveedor</TableCell>
                <TableCell>UUID</TableCell>
                <TableCell>Fecha</TableCell>
                <TableCell align="right">Total</TableCell>
                <TableCell>Tipo</TableCell>
                <TableCell>Inventario</TableCell>
                <TableCell align="center">Acciones</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id} hover style={{ cursor: 'pointer' }} onClick={() => openDetail(r.id)}>
                  <TableCell sx={{ fontFamily: 'monospace', fontWeight: 'bold' }}>{r.serie || ''}{r.folio || '—'}</TableCell>
                  <TableCell>
                    <Typography variant="body2" fontWeight="bold">{r.emisor_nombre || '—'}</Typography>
                    <Typography variant="caption" sx={{ fontFamily: 'monospace' }}>{r.emisor_rfc}</Typography>
                  </TableCell>
                  <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.7rem' }}>
                    <Tooltip title={r.uuid_sat || ''}><span>{r.uuid_sat?.slice(0, 8)}…</span></Tooltip>
                  </TableCell>
                  <TableCell>{fmtDate(r.fecha_emision)}</TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold' }}>{fmt(parseFloat(r.total))}</TableCell>
                  <TableCell>
                    <Chip label={r.tipo_comprobante || '—'} size="small" variant="outlined" />
                  </TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    {r.inventory_imported ? (
                      <Chip icon={<CheckCircleIcon />} label="Importado" size="small" sx={{ bgcolor: ORANGE, color: 'white' }} />
                    ) : r.tipo_comprobante !== 'I' ? (
                      <Tooltip title="Sólo se puede importar inventario desde CFDI tipo Ingreso (I)">
                        <Chip label="No aplica" size="small" variant="outlined" />
                      </Tooltip>
                    ) : (
                      <Button
                        size="small"
                        variant="outlined"
                        disabled={importingId === r.id}
                        onClick={() => importToInventory(r)}
                        sx={{ textTransform: 'none', borderColor: ORANGE, color: ORANGE, '&:hover': { borderColor: BLACK, color: BLACK } }}
                      >
                        {importingId === r.id ? 'Importando…' : 'Importar a inventario'}
                      </Button>
                    )}
                  </TableCell>
                  <TableCell align="center" onClick={(e) => e.stopPropagation()}>
                    <IconButton size="small" onClick={() => remove(r.id)}><DeleteIcon fontSize="small" sx={{ color: RED }} /></IconButton>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

      <UploadXmlDialog open={uploadOpen} emitterId={emitter.id} onClose={() => setUploadOpen(false)} onUploaded={load} />
      <ReceivedInvoiceDetailDialog invoice={detail} onClose={() => setDetail(null)} />

      {/* Confirm dialog estilizado */}
      <Dialog
        open={confirmState.open}
        onClose={() => setConfirmState((s) => ({ ...s, open: false }))}
        maxWidth="xs"
        fullWidth
        PaperProps={{ sx: { borderRadius: 3, overflow: 'hidden' } }}
      >
        <Box sx={{
          bgcolor: confirmState.severity === 'danger' ? RED : confirmState.severity === 'warning' ? ORANGE : BLACK,
          color: 'white',
          px: 3, py: 2,
          display: 'flex', alignItems: 'center', gap: 1.5,
        }}>
          {confirmState.severity === 'danger' ? <DeleteIcon /> : <WarningAmberIcon />}
          <Typography variant="h6" fontWeight={700}>{confirmState.title}</Typography>
        </Box>
        <DialogContent sx={{ pt: 3, pb: 2 }}>
          <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.6 }}>
            {confirmState.message}
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
          <Button onClick={() => setConfirmState((s) => ({ ...s, open: false }))} sx={{ textTransform: 'none', color: 'text.secondary' }}>
            Cancelar
          </Button>
          <Button
            variant="contained"
            onClick={async () => {
              const fn = confirmState.onConfirm;
              setConfirmState((s) => ({ ...s, open: false }));
              if (fn) await fn();
            }}
            sx={{
              textTransform: 'none',
              fontWeight: 700,
              bgcolor: confirmState.severity === 'danger' ? RED : ORANGE,
              '&:hover': { bgcolor: BLACK },
            }}
          >
            {confirmState.confirmLabel || 'Confirmar'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Snackbar para notificaciones */}
      <Snackbar
        open={snack.open}
        autoHideDuration={5000}
        onClose={() => setSnack((s) => ({ ...s, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert
          severity={snack.severity}
          variant="filled"
          onClose={() => setSnack((s) => ({ ...s, open: false }))}
          sx={{ fontWeight: 600, boxShadow: 3 }}
        >
          {snack.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}

function UploadXmlDialog({ open, emitterId, onClose, onUploaded }: any) {
  const [file, setFile] = useState<File | null>(null);
  const [importInv, setImportInv] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // La caja ya decía "Haz clic o arrastra" pero soltar el XML no hacía nada:
  // el navegador lo abría en otra pestaña (tarea 516).
  const { arrastrando: arrastrandoXml, props: propsSoltarXml } = useSoltarArchivos(
    (archivos) => setFile(archivos[0]),
    { soloUno: true }
  );

  useEffect(() => { if (open) { setFile(null); setErr(null); setImportInv(false); } }, [open]);

  const upload = async () => {
    if (!file) return;
    setSaving(true); setErr(null);
    try {
      const text = await file.text();
      const res = await api.post(`/accounting/${emitterId}/received-invoices/upload`, {
        xml_content: text, xml_filename: file.name, import_inventory: importInv
      });
      if (res.data?.success) {
        onUploaded();
        onClose();
      }
    } catch (e: any) {
      setErr(e?.response?.data?.error || e?.response?.data?.message || e.message);
    } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ bgcolor: BLACK, color: 'white' }}>Subir CFDI (XML)</DialogTitle>
      <DialogContent sx={{ pt: 3 }}>
        <Stack spacing={2}>
          <Box
            onClick={() => inputRef.current?.click()}
            {...propsSoltarXml}
            sx={{ border: `2px dashed ${ORANGE}`, borderRadius: 2, p: 4, textAlign: 'center', cursor: 'pointer', bgcolor: arrastrandoXml ? '#ffe3d3' : '#fff8f5', '&:hover': { bgcolor: '#fff0e8' } }}
          >
            <UploadFileIcon sx={{ fontSize: 48, color: ORANGE, mb: 1 }} />
            <Typography variant="body2" fontWeight="bold">{file ? file.name : 'Haz clic o arrastra el archivo .xml del CFDI'}</Typography>
            <Typography variant="caption" color="text.secondary">Solo XML timbrado por el SAT (Facturama, Contpaqi, etc.)</Typography>
            <input ref={inputRef} type="file" accept=".xml,text/xml,application/xml" hidden onChange={(e) => setFile(e.target.files?.[0] || null)} />
          </Box>
          <FormControlLabel control={<Switch checked={importInv} onChange={(e) => setImportInv(e.target.checked)} />} label="Cargar conceptos al inventario automáticamente (solo tipo Ingreso)" />
          {err && <Alert severity="error">{err}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancelar</Button>
        <Button variant="contained" sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK } }} disabled={!file || saving} onClick={upload}>
          {saving ? 'Procesando…' : 'Subir y procesar'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function ReceivedInvoiceDetailDialog({ invoice, onClose }: any) {
  if (!invoice) return null;
  return (
    <Dialog open={!!invoice} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle sx={{ bgcolor: BLACK, color: 'white' }}>
        CFDI {invoice.serie || ''}{invoice.folio || '—'}
        <Typography variant="caption" sx={{ display: 'block', opacity: 0.8 }}>{invoice.uuid_sat}</Typography>
      </DialogTitle>
      <DialogContent sx={{ pt: 3 }}>
        <Grid container spacing={2} sx={{ mb: 2 }}>
          <Grid size={{ xs: 12, md: 6 }}>
            <Typography variant="caption" color="text.secondary">Emisor</Typography>
            <Typography variant="body2" fontWeight="bold">{invoice.emisor_nombre}</Typography>
            <Typography variant="caption" sx={{ fontFamily: 'monospace' }}>{invoice.emisor_rfc}</Typography>
          </Grid>
          <Grid size={{ xs: 12, md: 6 }}>
            <Typography variant="caption" color="text.secondary">Receptor</Typography>
            <Typography variant="body2" fontWeight="bold">{invoice.receptor_nombre}</Typography>
            <Typography variant="caption" sx={{ fontFamily: 'monospace' }}>{invoice.receptor_rfc}</Typography>
          </Grid>
          <Grid size={{ xs: 6, md: 3 }}><Typography variant="caption" color="text.secondary">Subtotal</Typography><Typography fontWeight="bold">{fmt(parseFloat(invoice.subtotal))}</Typography></Grid>
          <Grid size={{ xs: 6, md: 3 }}><Typography variant="caption" color="text.secondary">IVA</Typography><Typography fontWeight="bold">{fmt(parseFloat(invoice.iva))}</Typography></Grid>
          <Grid size={{ xs: 6, md: 3 }}><Typography variant="caption" color="text.secondary">Total</Typography><Typography fontWeight="bold" sx={{ color: ORANGE }}>{fmt(parseFloat(invoice.total))}</Typography></Grid>
          <Grid size={{ xs: 6, md: 3 }}><Typography variant="caption" color="text.secondary">Fecha</Typography><Typography>{fmtDate(invoice.fecha_emision)}</Typography></Grid>
        </Grid>

        <Divider sx={{ my: 2 }} />
        <Typography variant="subtitle2" sx={{ mb: 1 }}>Conceptos</Typography>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Clave SAT</TableCell>
              <TableCell>Descripción</TableCell>
              <TableCell align="right">Cant.</TableCell>
              <TableCell align="right">P.U.</TableCell>
              <TableCell align="right">Importe</TableCell>
              <TableCell>Producto</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {(invoice.items || []).map((it: any) => (
              <TableRow key={it.id}>
                <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}>{it.sat_clave_prod_serv}</TableCell>
                <TableCell>{it.description}</TableCell>
                <TableCell align="right">{parseFloat(it.quantity).toFixed(2)}</TableCell>
                <TableCell align="right">{fmt(parseFloat(it.unit_price))}</TableCell>
                <TableCell align="right" sx={{ fontWeight: 'bold' }}>{fmt(parseFloat(it.amount))}</TableCell>
                <TableCell>
                  {it.matched_product_id ? (
                    <Chip icon={<CheckCircleIcon />} label={it.matched_sku || it.matched_description?.substring(0, 20) || 'Vinculado'} size="small" sx={{ bgcolor: ORANGE, color: 'white' }} />
                  ) : (
                    <Chip label="Sin vincular" size="small" variant="outlined" />
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cerrar</Button>
      </DialogActions>
    </Dialog>
  );
}
// ============ Pendientes por Timbrar ============
function PendingStampTab({ emitter }: { emitter: Emitter }) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [prefill, setPrefill] = useState<any | null>(null);
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' | 'warning' }>({ open: false, message: '', severity: 'success' });
  const [voucherDialog, setVoucherDialog] = useState<{ open: boolean; loading: boolean; reference: string; vouchers: any[] } | null>(null);
  const currentRole = (() => { try { return JSON.parse(localStorage.getItem('user') || '{}')?.role || ''; } catch { return ''; } })();
  const isSuperAdmin = currentRole === 'super_admin';
  // La facturación automática la puede cambiar el Contador y roles superiores.
  const canToggleAutoInv = ['super_admin', 'admin', 'director', 'accountant'].includes(currentRole);

  // Facturación automática (timbrado inmediato). OFF = los pagos van a Pendientes
  // por Timbrar. Se controla con el toggle de abajo (solo super_admin).
  const [autoInv, setAutoInv] = useState<boolean | null>(null);
  const [autoInvSaving, setAutoInvSaving] = useState(false);
  // Toggle EXCLUSIVO de PayPal (global). Se apaga solo 3 días antes del fin de
  // mes y se enciende el día 1 (cron); también editable manualmente aquí.
  const [autoInvPaypal, setAutoInvPaypal] = useState<boolean | null>(null);
  const [autoInvPaypalSaving, setAutoInvPaypalSaving] = useState(false);

  const loadAutoInv = async () => {
    try {
      // Estado POR EMPRESA (master ∧ por-empresa) del emisor actual.
      const res = await api.get(`/accounting/${emitter.id}/auto-invoice-status`);
      setAutoInv(res.data?.enabled !== false);
    } catch { setAutoInv(null); }
  };

  const loadAutoInvPaypal = async () => {
    try {
      const res = await api.get('/accounting/paypal-auto-invoice-status');
      setAutoInvPaypal(res.data?.enabled !== false);
    } catch { setAutoInvPaypal(null); }
  };
  const toggleAutoInvoicePaypal = async (enabled: boolean) => {
    const prev = autoInvPaypal;
    setAutoInvPaypal(enabled);
    setAutoInvPaypalSaving(true);
    try {
      await api.post('/admin/system/facturas-paypal-toggle', { enabled });
      setSnackbar({ open: true, message: enabled ? '✅ Facturación automática PayPal ACTIVADA' : '🔴 Facturación automática PayPal DESACTIVADA', severity: enabled ? 'success' : 'warning' });
    } catch (e: any) {
      setAutoInvPaypal(prev);
      setSnackbar({ open: true, message: e?.response?.data?.error || 'No se pudo cambiar la facturación PayPal', severity: 'error' });
    } finally {
      setAutoInvPaypalSaving(false);
    }
  };

  const toggleAutoInvoice = async (enabled: boolean) => {
    const prev = autoInv;
    setAutoInv(enabled);
    setAutoInvSaving(true);
    try {
      // Toggle POR EMPRESA: solo afecta a este emisor, no a todas las empresas.
      await api.post('/admin/system/facturas-toggle', { emitterId: emitter.id, enabled });
      setSnackbar({ open: true, message: enabled ? `✅ Facturación automática ACTIVADA · ${emitter.alias || 'esta empresa'}` : `🔴 Facturación automática DESACTIVADA · ${emitter.alias || 'esta empresa'}`, severity: enabled ? 'success' : 'warning' });
      load();
    } catch (e: any) {
      setAutoInv(prev);
      setSnackbar({ open: true, message: e?.response?.data?.error || 'No se pudo cambiar la facturación automática', severity: 'error' });
    } finally {
      setAutoInvSaving(false);
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.get(`/accounting/${emitter.id}/pending-stamp`);
      setRows(res.data.pending || []);
    } catch (e: any) {
      console.error('pending:', e?.response?.data || e.message);
    } finally {
      setLoading(false);
    }
  };

  // Ver el/los comprobante(s) de pago que subió el cliente.
  /**
   * Le pide al cliente su constancia actualizada. Deja el aviso en la app y,
   * si tiene teléfono, abre WhatsApp con el texto listo: el aviso in-app puede
   * tardar días en leerse y esto detiene una factura.
   */
  const pedirConstanciaAlCliente = async (r: any) => {
    try {
      const res = await api.post(`/accounting/${emitter.id}/pending-stamp/${r.id}/request-constancia`);
      if (res.data?.whatsapp_url) window.open(res.data.whatsapp_url, '_blank');
      // El aviso va al asesor; solo cae al cliente si no tiene uno asignado.
      const quien = res.data?.destinatario_nombre || 'el destinatario';
      const rol = res.data?.destinatario === 'asesor' ? 'asesor' : 'cliente';
      setSnackbar({ open: true, severity: 'success',
        message: res.data?.whatsapp_url
          ? `Aviso enviado a ${quien} (${rol}). Se abrió WhatsApp con el mensaje listo.`
          : `Aviso enviado a ${quien} (${rol}), pero no tiene teléfono registrado.` });
      load();
    } catch (e: any) {
      setSnackbar({ open: true, severity: 'error',
        message: e?.response?.data?.error || 'No se pudo solicitar la constancia' });
    }
  };

  const openVouchers = async (r: any) => {
    setVoucherDialog({ open: true, loading: true, reference: r.payment_reference, vouchers: [] });
    try {
      const res = await api.get(`/admin/vouchers/order/${r.id}`);
      setVoucherDialog({ open: true, loading: false, reference: r.payment_reference, vouchers: res.data.vouchers || [] });
    } catch (e: any) {
      setVoucherDialog(null);
      setSnackbar({ open: true, message: e?.response?.data?.error || 'No se pudo cargar el comprobante', severity: 'error' });
    }
  };

  useEffect(() => { load(); loadAutoInv(); loadAutoInvPaypal(); }, [emitter.id]); // eslint-disable-line

  return (
    <Box>
      {/* Toggle de facturación automática (timbrado inmediato) */}
      <Paper variant="outlined" sx={{ p: 1.5, mb: 2, borderRadius: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, borderColor: autoInv ? 'rgba(46,125,50,0.4)' : 'rgba(240,90,40,0.4)', bgcolor: autoInv ? 'rgba(46,125,50,0.05)' : 'rgba(240,90,40,0.05)' }}>
        <Box>
          <Typography variant="body2" fontWeight={700}>
            🧾 Facturación automática · {emitter.alias || 'Empresa'} {autoInv === null ? '' : autoInv ? '· ACTIVADA' : '· DESACTIVADA'}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {autoInv
              ? 'Los pagos con factura se timbran automáticamente al completarse.'
              : 'Los pagos con factura NO se timbran solos; quedan aquí en Pendientes por Timbrar.'}
          </Typography>
        </Box>
        <FormControlLabel
          control={
            <Switch
              checked={!!autoInv}
              disabled={!canToggleAutoInv || autoInv === null || autoInvSaving}
              onChange={(e) => toggleAutoInvoice(e.target.checked)}
              color="success"
            />
          }
          label={autoInvSaving ? 'Guardando…' : (autoInv ? 'Activada' : 'Desactivada')}
          sx={{ m: 0 }}
        />
      </Paper>

      {/* Toggle EXCLUSIVO de facturación automática PayPal (global) */}
      <Paper variant="outlined" sx={{ p: 1.5, mb: 2, borderRadius: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, borderColor: autoInvPaypal ? 'rgba(46,125,50,0.4)' : 'rgba(240,90,40,0.4)', bgcolor: autoInvPaypal ? 'rgba(46,125,50,0.05)' : 'rgba(240,90,40,0.05)' }}>
        <Box>
          <Typography variant="body2" fontWeight={700}>
            💳 Facturación automática PayPal {autoInvPaypal === null ? '' : autoInvPaypal ? '· ACTIVADA' : '· DESACTIVADA'}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {autoInvPaypal
              ? 'Los pagos por PayPal se timbran automáticamente. Se apaga solo 3 días antes del fin de mes y se enciende el día 1.'
              : 'Los pagos por PayPal NO se timbran solos; quedan en Pendientes por Timbrar. Se reactiva solo el día 1 del mes.'}
          </Typography>
        </Box>
        <FormControlLabel
          control={
            <Switch
              checked={!!autoInvPaypal}
              disabled={!canToggleAutoInv || autoInvPaypal === null || autoInvPaypalSaving}
              onChange={(e) => toggleAutoInvoicePaypal(e.target.checked)}
              color="success"
            />
          }
          label={autoInvPaypalSaving ? 'Guardando…' : (autoInvPaypal ? 'Activada' : 'Desactivada')}
          sx={{ m: 0 }}
        />
      </Paper>
      {!canToggleAutoInv && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5, ml: 0.5 }}>
          No tienes permiso para cambiar la facturación automática.
        </Typography>
      )}

      <Alert severity="info" sx={{ mb: 2 }}>
        Estos son pagos completados en los que el cliente solicitó factura pero aún no se ha timbrado el CFDI.
        Emite manualmente la factura desde aquí.
      </Alert>

      {loading ? (
        <Box sx={{ py: 6, textAlign: 'center' }}><CircularProgress sx={{ color: ORANGE }} /></Box>
      ) : rows.length === 0 ? (
        <Alert severity="success">🎉 No hay pagos pendientes por timbrar.</Alert>
      ) : (
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Referencia</TableCell>
              <TableCell>Cliente</TableCell>
              <TableCell>RFC</TableCell>
              <TableCell align="right">Monto</TableCell>
              <TableCell>Método</TableCell>
              <TableCell>Pagado</TableCell>
              <TableCell>Estado</TableCell>
              <TableCell align="center">Acciones</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map(r => (
              <TableRow key={r.id} hover>
                <TableCell sx={{ fontFamily: 'monospace', fontWeight: 'bold', color: ORANGE }}>{r.payment_reference}</TableCell>
                <TableCell>
                  <Box>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.full_name || r.email || '—'}</Typography>
                    {r.box_id && (
                      <Typography variant="caption" sx={{ color: '#64748B' }}>
                        {r.box_id}
                      </Typography>
                    )}
                  </Box>
                </TableCell>
                <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}>{r.rfc || '—'}</TableCell>
                <TableCell align="right" sx={{ fontWeight: 'bold' }}>{fmt(parseFloat(r.amount))}</TableCell>
                <TableCell><Chip label={r.payment_method || '—'} size="small" variant="outlined" /></TableCell>
                <TableCell>{fmtDate(r.paid_at)}</TableCell>
                <TableCell sx={{ maxWidth: 260 }}>
                  {r.factura_error ? (() => {
                    // El motivo se lee sin tener que pasar el mouse: antes solo
                    // decía "Error" y el texto del PAC vivía en el tooltip, así
                    // que nadie sabía si el problema era del cliente o nuestro.
                    const info = formatInvoiceError(r.factura_error);
                    const motivo = info.issues[0]?.message || info.headline;
                    const pedirConstancia = /receptor|regimen|régimen|nombre|c[oó]digo postal|rfc/i.test(motivo);
                    return (
                      <>
                        <Tooltip title={r.factura_error}>
                          <Chip label="Error" size="small" sx={{ bgcolor: RED, color: 'white' }} />
                        </Tooltip>
                        <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary', lineHeight: 1.3 }}>
                          {motivo}
                        </Typography>
                        {/* Solo cuando el rechazo es por datos fiscales que ya no
                            coinciden con el SAT: ahí el único camino es que el
                            cliente mande su constancia al día. */}
                        {pedirConstancia && (
                          <Button size="small" variant="outlined" sx={{ mt: 0.5, fontSize: 11, py: 0.2 }}
                            onClick={() => pedirConstanciaAlCliente(r)}>
                            Pedir constancia
                          </Button>
                        )}
                      </>
                    );
                  })() : (
                    <Chip label="Pendiente" size="small" sx={{ bgcolor: ORANGE, color: 'white' }} />
                  )}
                </TableCell>
                <TableCell align="center">
                  <Box sx={{ display: 'flex', gap: 1, justifyContent: 'center', alignItems: 'center' }}>
                    {r.voucher_count > 0 && (
                      <Tooltip title={`Ver comprobante de pago del cliente (${r.voucher_count})`}>
                        <IconButton size="small" onClick={() => openVouchers(r)} sx={{ color: '#1565C0' }}>
                          <ReceiptIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    )}
                    <Button
                      size="small"
                      variant="contained"
                      disabled={!emitter.perms.can_emit_invoice}
                      onClick={() => {
                        setPrefill({
                          payment_id: r.id,
                          reference: r.payment_reference,
                          amount: parseFloat(r.amount),
                          receptor: {
                            rfc: r.rfc || '',
                            razon_social: r.razon_social || r.full_name || '',
                            regimen_fiscal: r.regimen_fiscal || undefined,
                            cp: r.cp || undefined,
                            uso_cfdi: r.uso_cfdi || undefined,
                            email: r.email || '',
                            user_id: r.user_id || null,
                          },
                        });
                      }}
                      sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK }, textTransform: 'none' }}
                    >
                      Emitir CFDI
                    </Button>
                    {/* Cliente con datos fiscales equivocados que no quiere factura:
                        se timbra a público en general en vez de quedarse atorado en
                        pendientes (tarea 543). El RFC genérico obliga al SAT a usar
                        régimen 616, uso S01, razón social "PÚBLICO EN GENERAL" y el CP
                        del emisor; de eso ya se encarga el servidor al timbrar. */}
                    <Tooltip title="Timbrar a PÚBLICO EN GENERAL (RFC genérico XAXX010101000). Úsalo cuando el cliente no quiere factura o sus datos fiscales están mal.">
                      <span>
                        <Button
                          size="small"
                          variant="outlined"
                          disabled={!emitter.perms.can_emit_invoice}
                          onClick={() => {
                            if (!window.confirm(`¿Timbrar ${r.payment_reference} a PÚBLICO EN GENERAL?\n\nLa factura NO saldrá a nombre de ${r.razon_social || r.full_name || 'el cliente'}, y el cliente no la podrá deducir.`)) return;
                            setPrefill({
                              payment_id: r.id,
                              reference: r.payment_reference,
                              amount: parseFloat(r.amount),
                              receptor: {
                                rfc: 'XAXX010101000',
                                razon_social: 'PÚBLICO EN GENERAL',
                                regimen_fiscal: '616',
                                // Con RFC genérico el SAT exige que el CP del receptor
                                // sea el del emisor; el servidor lo fuerza igual, pero
                                // el formulario pide uno para habilitar el botón.
                                cp: /^\d{5}$/.test(String(emitter.zip_code || '')) ? emitter.zip_code : undefined,
                                uso_cfdi: 'S01',
                                email: r.email || '',
                                user_id: r.user_id || null,
                              },
                            });
                          }}
                          sx={{ borderColor: ORANGE, color: ORANGE, textTransform: 'none', whiteSpace: 'nowrap' }}
                        >
                          Público en general
                        </Button>
                      </span>
                    </Tooltip>
                    {isSuperAdmin && (
                      <Tooltip title="Descartar — quitar de Pendientes sin facturar (solo super admin)">
                        <IconButton
                          size="small"
                          onClick={async () => {
                            if (!window.confirm(`¿Descartar la factura pendiente de ${r.payment_reference}?\n\nSe quitará de Pendientes por Timbrar SIN emitir CFDI. Úsalo solo si no se va a facturar.`)) return;
                            try {
                              await api.post(`/accounting/${emitter.id}/pending-stamp/${r.id}/archive`);
                              setRows(prev => prev.filter(row => row.id !== r.id));
                              setSnackbar({ open: true, message: 'Factura pendiente descartada', severity: 'success' });
                            } catch (e: any) {
                              setSnackbar({ open: true, message: e?.response?.data?.error || 'Error al descartar', severity: 'error' });
                            }
                          }}
                          sx={{ color: '#9E9E9E', '&:hover': { color: '#C62828' } }}
                        >
                          <ArchiveIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    )}
                  </Box>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {/* Diálogo de configuración de factura desde un pago pendiente */}
      <NewInvoiceDialog
        open={!!prefill}
        emitter={emitter}
        onClose={() => setPrefill(null)}
        onCreated={() => { setPrefill(null); load(); }}
        prefill={prefill || undefined}
      />

      {/* Comprobante(s) de pago subido(s) por el cliente */}
      <Dialog open={!!voucherDialog?.open} onClose={() => setVoucherDialog(null)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ bgcolor: '#1565C0', color: 'white' }}>
          🧾 Comprobante de pago — {voucherDialog?.reference}
        </DialogTitle>
        <DialogContent sx={{ pt: 2, mt: 1 }}>
          {voucherDialog?.loading ? (
            <Box sx={{ textAlign: 'center', py: 4 }}><CircularProgress /></Box>
          ) : (voucherDialog?.vouchers || []).length === 0 ? (
            <Alert severity="info">El cliente no ha subido comprobante para este pago.</Alert>
          ) : (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {voucherDialog!.vouchers.map((v: any, idx: number) => {
                const isPdf = String(v.file_type || '').toLowerCase() === 'pdf' || String(v.file_url || '').toLowerCase().includes('.pdf');
                return (
                  <Paper key={v.id || idx} variant="outlined" sx={{ p: 1.5, borderRadius: 2 }}>
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                      <Typography variant="caption" color="text.secondary">
                        Comprobante {idx + 1}{v.created_at ? ` · ${fmtDate(v.created_at)}` : ''}
                      </Typography>
                      {v.declared_amount != null && (
                        <Chip size="small" label={`Declarado: ${fmt(parseFloat(v.declared_amount))}`} />
                      )}
                    </Box>
                    {isPdf ? (
                      <Button variant="outlined" fullWidth startIcon={<PictureAsPdfIcon />} onClick={() => window.open(v.file_url, '_blank')}>
                        Abrir comprobante (PDF)
                      </Button>
                    ) : (
                      <Box
                        component="img"
                        src={v.file_url}
                        alt={`Comprobante ${idx + 1}`}
                        sx={{ width: '100%', maxHeight: 420, objectFit: 'contain', bgcolor: '#f5f5f5', borderRadius: 1, cursor: 'pointer' }}
                        onClick={() => window.open(v.file_url, '_blank')}
                      />
                    )}
                  </Paper>
                );
              })}
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setVoucherDialog(null)}>Cerrar</Button>
        </DialogActions>
      </Dialog>
      <Snackbar open={snackbar.open} autoHideDuration={4000} onClose={() => setSnackbar(s => ({ ...s, open: false }))} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}>
        <Alert onClose={() => setSnackbar(s => ({ ...s, open: false }))} severity={snackbar.severity} variant="filled" sx={{ width: '100%' }}>{snackbar.message}</Alert>
      </Snackbar>
    </Box>
  );
}

// ============================================================
// MOVIMIENTOS BANCO (Belvo)
// ============================================================
function BankMovementsTab({ emitter }: { emitter: Emitter }) {
  const [loading, setLoading] = useState(true);
  const [movs, setMovs] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [links, setLinks] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [syncfyModalOpen, setSyncfyModalOpen] = useState(false);

  // Rutea el resultado de una sincronización Syncfy a un aviso verde (éxito/info)
  // o rojo (error real). Clave: si el conector reportó un aviso transitorio
  // (ej. BBVA "Error Interno") PERO sí bajaron movimientos, NO es un error.
  const applySyncResult = (
    { new_count, matched_count, credential_warning }: { new_count?: number; matched_count?: number; credential_warning?: string },
    zeroMsg?: string
  ) => {
    const nuevos = new_count ?? 0;
    if (credential_warning && nuevos > 0) {
      setError(null);
      setNotice(`✅ Movimientos sincronizados (${nuevos} ${nuevos === 1 ? 'nueva' : 'nuevas'}). El banco mostró un aviso temporal ("${credential_warning}") que puedes ignorar.`);
    } else if (credential_warning) {
      setNotice(null);
      setError(`⚠️ ${credential_warning}`);
    } else {
      setError(null);
      if (nuevos > 0) {
        setNotice(`✅ Sincronizado: ${nuevos} ${nuevos === 1 ? 'nueva' : 'nuevas'}${matched_count != null ? `, ${matched_count} conciliadas` : ''}`);
      } else {
        setNotice(zeroMsg ?? 'Sin movimientos nuevos.');
      }
    }
  };
  const [filters, setFilters] = useState<{ from: string; to: string; type: string; match: string; search: string }>({
    from: '', to: '', type: '', match: '', search: '',
  });

  // Asignar a mano un depósito que entró SIN referencia.
  //
  // El botón ya existía en Cobranza, sobre la tabla del estado de cuenta. Pero
  // Contabilidad no trabaja ahí: trabaja en ESTA pantalla, que es la vista en
  // vivo del banco. Leonardo mandó la captura de su monitor con el depósito de
  // $36,087 marcado "Pendiente" y la pregunta de por qué no le salía el botón
  // (tarea 760). No le salía porque estaba en la otra tabla. Son el mismo
  // movimiento con dos ids distintos, y el backend ya acepta cualquiera de los
  // dos.
  const [asignar, setAsignar] = useState<{ mov: any; cliente: any | null; nota: string; guardando: boolean } | null>(null);
  const [clientes, setClientes] = useState<any[]>([]);
  const [buscandoClientes, setBuscandoClientes] = useState(false);

  // Apartar un deposito para que nadie lo ocupe.
  //
  // Direccion recibe la peticion de una devolucion por una cantidad importante
  // dias antes de poder ejecutarla, y mientras tanto el deposito esta en esta
  // lista como cualquier otro: cualquiera lo concilia o lo abona y cuando llega
  // la devolucion el dinero ya no esta. El sistema anterior lo traia (tarea 838).
  const [bloqueo, setBloqueo] = useState<{ mov: any; motivo: string; guardando: boolean } | null>(null);

  // Ligar el deposito con la orden que pago.
  //
  // El timbrado exige que la transferencia este conciliada: sin esa liga la
  // factura se niega con "no esta relacionada con un pago" aunque el dinero
  // este a la vista aqui. Hasta ahora la liga solo la hacia el automatico o la
  // autorizacion en Cobranza; cuando ninguno la hacia, no habia por donde
  // (tarea 892).
  const [aOrden, setAOrden] = useState<{ mov: any; orden: any | null; nota: string; guardando: boolean } | null>(null);
  const [ordenes, setOrdenes] = useState<any[]>([]);
  const [buscandoOrdenes, setBuscandoOrdenes] = useState(false);

  const buscarOrdenes = async (texto: string) => {
    const q = texto.trim();
    if (q.length < 2) { setOrdenes([]); return; }
    setBuscandoOrdenes(true);
    try {
      const r = await api.get('/accounting/ordenes/buscar', { params: { q } });
      setOrdenes(Array.isArray(r.data?.ordenes) ? r.data.ordenes : []);
    } catch { setOrdenes([]); }
    finally { setBuscandoOrdenes(false); }
  };

  const confirmarAOrden = async () => {
    const a = aOrden;
    if (!a?.mov?.id || !a.orden?.id) return;
    setAOrden({ ...a, guardando: true });
    try {
      const r = await api.post(`/accounting/bank-movements/${a.mov.id}/aplicar-a-orden`, {
        payment_order_id: a.orden.id, nota: a.nota || undefined,
      });
      setError(null);
      setNotice(r.data?.mensaje || 'Deposito ligado a la orden.');
      setAOrden(null);
      setOrdenes([]);
      await load();
    } catch (e: any) {
      setError(e.response?.data?.error || 'No se pudo ligar el deposito a la orden');
      setAOrden({ ...a, guardando: false });
    }
  };

  const confirmarBloqueo = async () => {
    const b = bloqueo;
    if (!b?.mov?.id) return;
    const apartando = !b.mov.bloqueado_at;
    setBloqueo({ ...b, guardando: true });
    try {
      const r = await api.post(`/accounting/${emitter.id}/bank-movements/${b.mov.id}/bloqueo`, {
        bloquear: apartando, motivo: b.motivo || undefined,
      });
      setError(null);
      setNotice(r.data?.mensaje || (apartando ? 'Movimiento apartado.' : 'Movimiento liberado.'));
      setBloqueo(null);
      await load();
    } catch (e: any) {
      setError(e.response?.data?.error || 'No se pudo cambiar el bloqueo');
      setBloqueo({ ...b, guardando: false });
    }
  };

  const buscarClientes = async (texto: string) => {
    const q = texto.trim();
    if (q.length < 2) { setClientes([]); return; }
    setBuscandoClientes(true);
    try {
      // /admin/users deja fuera a los clientes; el buscador que sí los trae
      // —y acepta casillero— es /admin/users/search. Los del sistema anterior
      // vienen con id nulo y no tienen cartera, así que no son elegibles.
      const r = await api.get('/admin/users/search', { params: { q } });
      const lista = Array.isArray(r.data) ? r.data : [];
      setClientes(lista.filter((c: any) => c && c.id && c.is_legacy !== true));
    } catch { setClientes([]); }
    finally { setBuscandoClientes(false); }
  };

  const confirmarAsignacion = async () => {
    const a = asignar;
    if (!a?.mov?.id || !a.cliente?.id) return;
    setAsignar({ ...a, guardando: true });
    try {
      // El id que lista esta pantalla es el del ESTADO DE CUENTA, no el de
      // Syncfy. Mandarlo como `syncfy_transaction_id` hacia que el backend lo
      // buscara en la columna equivocada y no encontrara ninguna fila: las
      // 5,694 de la tabla contestaban "todavia no esta en el estado de cuenta"
      // y el boton no servia nunca. Ninguna se asigno mal: simplemente ninguna
      // se pudo asignar desde aqui.
      const r = await api.post('/admin/finance/asignar-deposito', {
        bank_entry_id: a.mov.id, user_id: a.cliente.id, nota: a.nota || undefined,
      });
      setError(null);
      setNotice(r.data?.mensaje || 'Depósito abonado a la cartera del cliente.');
      setAsignar(null);
      setClientes([]);
      await load();
    } catch (e: any) {
      setError(e.response?.data?.error || 'No se pudo asignar el depósito');
      setAsignar({ ...a, guardando: false });
    }
  };

  const handleDeleteCred = async (credId: number) => {
    if (!confirm('¿Desconectar este banco? Se eliminarán las credenciales en Syncfy.')) return;
    try {
      await api.delete(`/admin/syncfy/links/${credId}`);
      setLinks(prev => prev.filter((l: any) => l.id !== credId));
      await load();
    } catch (e: any) {
      setNotice(null);
      setError(e.response?.data?.error || 'Error desconectando banco');
    }
  };

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const params: any = { limit: 300 };
      if (filters.from) params.from = filters.from;
      if (filters.to) params.to = filters.to;
      if (filters.type) params.type = filters.type;
      if (filters.match) params.match_status = filters.match;
      if (filters.search) params.search = filters.search;
      const r = await api.get(`/accounting/${emitter.id}/bank-movements`, { params });
      setMovs(r.data.movements || []);
      setStats(r.data.stats || null);
      setLinks(r.data.links || []);
    } catch (e: any) {
      setNotice(null);
      setError(e.response?.data?.error || 'Error cargando movimientos');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [emitter.id]);

  // ── Contador regresivo del cron auto (sync 10 min → extract 5 min) ──
  // Tick cada 1s para que el contador baje en vivo. Recarga los links
  // cada 30s para no quedarnos con timestamps stale (Railway puede haber
  // movido los flags ya).
  const [nowTick, setNowTick] = useState<number>(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const t = setInterval(() => { load(); }, 30000);
    return () => clearInterval(t);
    /* eslint-disable-next-line */
  }, [emitter.id]);

  const formatCountdown = (ms: number): string => {
    if (ms <= 0) return '0:00';
    const totalSec = Math.ceil(ms / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const renderAutoSyncCountdown = () => {
    if (links.length === 0) return null;
    // Tomamos el flag más próximo de cualquier credencial activa del emisor.
    const earliestSyncMs = links
      .map((l: any) => l.next_auto_sync_at ? new Date(l.next_auto_sync_at).getTime() : null)
      .filter((x: number | null): x is number => x != null)
      .sort((a, b) => a - b)[0];
    const earliestExtractMs = links
      .map((l: any) => l.next_auto_extract_at ? new Date(l.next_auto_extract_at).getTime() : null)
      .filter((x: number | null): x is number => x != null)
      .sort((a, b) => a - b)[0];

    if (!earliestSyncMs && !earliestExtractMs) return null;

    return (
      <Alert
        severity="info"
        icon={<PendingActionsIcon />}
        sx={{ mb: 2, bgcolor: '#fff7ed', borderLeft: '4px solid #f97316', '& .MuiAlert-icon': { color: '#ea580c' } }}
      >
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }}>
          {earliestSyncMs && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box sx={{ fontWeight: 700, color: '#9a3412' }}>⬇️ Descarga automática de movimientos en:</Box>
              <Chip
                size="small"
                label={formatCountdown(earliestSyncMs - nowTick)}
                sx={{
                  bgcolor: '#f97316', color: 'white', fontWeight: 800, fontFamily: 'monospace',
                  fontSize: '0.85rem', minWidth: 70,
                }}
              />
            </Box>
          )}
          {earliestExtractMs && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box sx={{ fontWeight: 700, color: '#065f46' }}>✅ Extracción y conciliación automática en:</Box>
              <Chip
                size="small"
                label={formatCountdown(earliestExtractMs - nowTick)}
                sx={{
                  bgcolor: '#10b981', color: 'white', fontWeight: 800, fontFamily: 'monospace',
                  fontSize: '0.85rem', minWidth: 70,
                }}
              />
            </Box>
          )}
        </Stack>
      </Alert>
    );
  };

  const matchChip = (s: string) => {
    if (s === 'matched') return <Chip size="small" label="Conciliado" sx={{ bgcolor: '#16a34a', color: 'white' }} />;
    if (s === 'pending') return <Chip size="small" label="Pendiente" sx={{ bgcolor: '#f59e0b', color: 'white' }} />;
    if (s === 'unmatched') return <Chip size="small" label="Sin match" variant="outlined" />;
    return <Chip size="small" label={s || '—'} variant="outlined" />;
  };

  return (
    <Box>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice}</Alert>}

      {stats && (
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px,1fr))', gap: 2, mb: 2 }}>
          <KpiCard color="#16a34a" label={`Ingresos (${stats.in_count || 0})`} value={fmt(parseFloat(stats.in_total || 0))} icon={<TrendingUpIcon />} />
          <KpiCard color={RED} label={`Egresos (${stats.out_count || 0})`} value={fmt(parseFloat(stats.out_total || 0))} icon={<TrendingDownIcon />} />
          <KpiCard color={ORANGE} label="Conciliados" value={String(stats.matched_count || 0)} icon={<CheckCircleIcon />} />
          <KpiCard color="#f59e0b" label="Pendientes" value={String(stats.pending_count || 0)} icon={<PendingActionsIcon />} />
        </Box>
      )}

      {links.length === 0 ? (
        <Alert severity="warning" icon={<WarningAmberIcon />} sx={{ mb: 2 }}>
          Esta empresa no tiene bancos conectados. Pide al administrador que configure la conexión desde <b>Empresas → Syncfy</b> (BBVA Net Cash, Banregio, etc.).
        </Alert>
      ) : (
        <Alert severity="info" sx={{ mb: 2 }}>
          Conectado: {links.map((l: any) => (
            <Chip key={l.id} size="small" icon={<AccountBalanceIcon />} label={l.institution_name} sx={{ mr: 1, bgcolor: '#0ea5e9', color: 'white' }} />
          ))}
          {links[0]?.last_sync_at && <span style={{ marginLeft: 8, color: '#6b7280' }}>Última sync: {fmtDate(links[0].last_sync_at)}</span>}
        </Alert>
      )}

      {renderAutoSyncCountdown()}

      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} sx={{ mb: 2 }} alignItems="center">
        <TextField size="small" type="date" label="Desde" InputLabelProps={{ shrink: true }} value={filters.from} onChange={e => setFilters({ ...filters, from: e.target.value })} />
        <TextField size="small" type="date" label="Hasta" InputLabelProps={{ shrink: true }} value={filters.to} onChange={e => setFilters({ ...filters, to: e.target.value })} />
        <FormControl size="small" sx={{ minWidth: 130 }}>
          <InputLabel>Tipo</InputLabel>
          <Select label="Tipo" value={filters.type} onChange={e => setFilters({ ...filters, type: e.target.value })}>
            <MenuItem value="">Todos</MenuItem>
            <MenuItem value="INFLOW">Ingreso</MenuItem>
            <MenuItem value="OUTFLOW">Egreso</MenuItem>
          </Select>
        </FormControl>
        <FormControl size="small" sx={{ minWidth: 150 }}>
          <InputLabel>Conciliación</InputLabel>
          <Select label="Conciliación" value={filters.match} onChange={e => setFilters({ ...filters, match: e.target.value })}>
            <MenuItem value="">Todos</MenuItem>
            <MenuItem value="matched">Conciliado</MenuItem>
            <MenuItem value="pending">Pendiente</MenuItem>
            <MenuItem value="unmatched">Sin match</MenuItem>
          </Select>
        </FormControl>
        <TextField
          size="small" placeholder="Descripción, referencia, comercio..."
          value={filters.search} onChange={e => setFilters({ ...filters, search: e.target.value })}
          InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }}
          sx={{ flex: 1, minWidth: 200 }}
        />
        <Button variant="outlined" onClick={load} sx={{ borderColor: BLACK, color: BLACK }}>Aplicar</Button>
        {/* Botón "Solo descargar movimientos": no abre el widget de 2FA aunque
            la credencial lo requiera. Útil cuando el usuario ya completó el
            QR/2FA hace poco y solo le falta descargar lo nuevo. */}
        <SyncfyRefreshButton
          emitterId={emitter.id}
          disabled={links.length === 0}
          label="Solo descargar"
          variant="outlined"
          color="primary"
          skipWidget
          sx={{ borderColor: ORANGE, color: ORANGE }}
          onSuccess={async ({ new_count, matched_count, credential_warning }) => {
            await load();
            applySyncResult({ new_count, matched_count, credential_warning }, `Sin movimientos nuevos. Conciliados: ${matched_count}.`);
          }}
        />
        {links.length === 0 ? (
          // Sin bancos conectados → acceso directo a Empresas → Syncfy para
          // conectar el banco de esta empresa (en vez de re-autenticar).
          <Button
            variant="contained"
            startIcon={<AddLinkIcon />}
            onClick={() => window.dispatchEvent(new CustomEvent('branch-manager-quick-nav', {
              detail: { action: 'connect_syncfy', emitterId: emitter.id },
            }))}
            sx={{ bgcolor: '#1e88e5', '&:hover': { bgcolor: '#1565c0' } }}
          >
            Conectar banco
          </Button>
        ) : (
          <Button
            variant="contained"
            startIcon={<SyncIcon />}
            onClick={() => setSyncfyModalOpen(true)}
            sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: '#d94e1f' } }}
          >
            Sincronizar (re-autenticar)
          </Button>
        )}
      </Stack>

      {loading ? (
        <Box sx={{ textAlign: 'center', py: 4 }}><CircularProgress sx={{ color: ORANGE }} /></Box>
      ) : movs.length === 0 ? (
        <Alert severity="info">No hay movimientos con los filtros seleccionados.</Alert>
      ) : (
        <Paper variant="outlined">
          <Table size="small">
            <TableHead sx={{ bgcolor: BLACK }}>
              <TableRow>
                {['Fecha', 'Descripción', 'Referencia', 'Tipo', 'Monto', 'Conciliación', 'Match', ''].map(h => (
                  <TableCell key={h} sx={{ color: 'white', fontWeight: 700 }}>{h}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {movs.map((m: any) => (
                <TableRow key={m.id} hover>
                  <TableCell>{fmtDate(m.value_date)}</TableCell>
                  <TableCell sx={{ maxWidth: 280 }}>
                    <Typography variant="body2" noWrap title={m.description}>{m.description || '—'}</Typography>
                    {m.merchant_name && <Typography variant="caption" color="text.secondary">{m.merchant_name}</Typography>}
                  </TableCell>
                  <TableCell><Typography variant="caption" sx={{ fontFamily: 'monospace' }}>{m.reference || '—'}</Typography></TableCell>
                  <TableCell>
                    {m.type === 'INFLOW'
                      ? <Chip size="small" label="Ingreso" sx={{ bgcolor: '#16a34a', color: 'white' }} />
                      : <Chip size="small" label="Egreso" sx={{ bgcolor: RED, color: 'white' }} />}
                  </TableCell>
                  <TableCell sx={{ fontWeight: 700, color: m.type === 'INFLOW' ? '#16a34a' : RED }}>
                    {m.type === 'OUTFLOW' ? '-' : '+'}{fmt(parseFloat(m.amount))}
                  </TableCell>
                  <TableCell>
                    {m.bloqueado_at ? (
                      <Tooltip title={`Apartado${m.bloqueado_por_nombre ? ` por ${m.bloqueado_por_nombre}` : ''}${m.bloqueo_motivo ? `: ${m.bloqueo_motivo}` : ''}`}>
                        <Chip size="small" icon={<LockIcon sx={{ fontSize: 14 }} />} label="Apartado"
                          sx={{ bgcolor: '#7c3aed', color: 'white', fontWeight: 700, '& .MuiChip-icon': { color: 'white' } }} />
                      </Tooltip>
                    ) : matchChip(m.match_status)}
                  </TableCell>
                  <TableCell>
                    {m.matched_client ? (
                      <Box>
                        <Typography variant="caption" sx={{ fontWeight: 600 }}>{m.matched_client}</Typography>
                        {m.matched_reference && <Typography variant="caption" display="block" sx={{ fontFamily: 'monospace', color: '#6b7280' }}>{m.matched_reference}</Typography>}
                      </Box>
                    ) : '—'}
                  </TableCell>
                  {/* Solo en un INGRESO que sigue sin conciliar. En un egreso no
                      hay nada que abonar, y en uno ya conciliado volver a
                      asignarlo le regalaría el depósito al cliente —el backend
                      lo rechaza, pero el botón no debe invitar a intentarlo. */}
                  <TableCell align="center" sx={{ whiteSpace: 'nowrap' }}>
                    {/* Apartar / liberar. Un movimiento apartado no se puede
                        conciliar ni abonar desde ninguna pantalla. */}
                    {m.match_status !== 'matched' && (
                      <Tooltip title={m.bloqueado_at
                        ? `Liberar${m.bloqueado_por_nombre ? ` (lo apartó ${m.bloqueado_por_nombre})` : ''}`
                        : 'Apartar este movimiento para que nadie lo ocupe'}>
                        <IconButton size="small" onClick={() => setBloqueo({ mov: m, motivo: '', guardando: false })}
                          sx={{ color: m.bloqueado_at ? '#7c3aed' : '#9ca3af' }}>
                          {m.bloqueado_at ? <LockIcon sx={{ fontSize: 18 }} /> : <LockOpenIcon sx={{ fontSize: 18 }} />}
                        </IconButton>
                      </Tooltip>
                    )}
                    {/* Ligarlo con la orden que pago: es lo que desbloquea el
                        timbrado de esa factura. */}
                    {m.type === 'INFLOW' && !m.bloqueado_at && (
                      <Tooltip title="Ligar este depósito con la orden que pagó (lo que pide facturación)">
                        <Button
                          size="small"
                          variant="outlined"
                          onClick={() => { setOrdenes([]); setAOrden({ mov: m, orden: null, nota: '', guardando: false }); }}
                          sx={{ textTransform: 'none', fontSize: '0.7rem', py: 0.2, mr: 0.5 }}
                        >
                          A orden
                        </Button>
                      </Tooltip>
                    )}
                    {m.type === 'INFLOW' && m.match_status !== 'matched' && !m.bloqueado_at && (
                      <Tooltip title="Abonar este depósito a la cartera de un cliente (para los que llegaron sin referencia)">
                        <Button
                          size="small"
                          variant="outlined"
                          onClick={() => { setClientes([]); setAsignar({ mov: m, cliente: null, nota: '', guardando: false }); }}
                          sx={{ textTransform: 'none', fontSize: '0.7rem', py: 0.2 }}
                        >
                          Asignar
                        </Button>
                      </Tooltip>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Paper>
      )}

      {/* ===== Ligar el depósito con la orden que pagó ===== */}
      <Dialog open={!!aOrden} onClose={() => !aOrden?.guardando && setAOrden(null)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 700 }}>Ligar depósito con una orden</DialogTitle>
        <DialogContent>
          {aOrden?.mov && (
            <Box sx={{ mb: 2, p: 1.5, bgcolor: '#F5F5F5', borderRadius: 1 }}>
              <Typography variant="caption" color="text.secondary">Movimiento del banco</Typography>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                {fmtDate(aOrden.mov.value_date)} · {fmt(parseFloat(aOrden.mov.amount))}
              </Typography>
              <Typography variant="caption" sx={{ display: 'block', fontFamily: 'monospace', color: 'text.secondary' }}>
                {aOrden.mov.description || aOrden.mov.reference || ''}
              </Typography>
            </Box>
          )}
          <Alert severity="info" sx={{ mb: 2, py: 0.5 }}>
            No mueve dinero ni marca nada pagado: deja escrito <strong>con qué depósito se pagó</strong> una
            orden que ya estaba pagada. Es lo que facturación pide para poder timbrar.
          </Alert>
          <Autocomplete
            options={ordenes}
            loading={buscandoOrdenes}
            value={aOrden?.orden || null}
            onChange={(_e, v) => aOrden && setAOrden({ ...aOrden, orden: v })}
            onInputChange={(_e, v, motivo) => { if (motivo === 'input') buscarOrdenes(v); }}
            getOptionLabel={(o: any) => (o ? `${o.referencia || o.id} — ${fmt(o.monto)} — ${o.casillero || ''} ${o.cliente || ''}` : '')}
            isOptionEqualToValue={(o: any, v: any) => o?.id === v?.id}
            filterOptions={(x) => x}
            noOptionsText="Escribe el folio, el casillero o el nombre"
            renderOption={(props, o: any) => (
              <li {...props} key={o.id}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    {o.referencia || o.id} · {fmt(o.monto)}
                    {o.ya_respaldado > 0 && (
                      <Chip size="small" label={`ya ligado ${fmt(o.ya_respaldado)}`}
                        sx={{ ml: 1, height: 18, fontSize: 10 }} />
                    )}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {o.casillero || ''} {o.cliente || ''} · {o.metodo || ''} · {o.pagado || 's/fecha'}
                  </Typography>
                </Box>
              </li>
            )}
            renderInput={(params) => (
              <TextField {...params} label="Orden" placeholder="Folio, casillero o nombre…" size="small" sx={{ mb: 2 }} />
            )}
          />
          <TextField
            label="Nota (opcional)"
            placeholder="Por qué se ligó a mano"
            fullWidth multiline rows={2} size="small"
            value={aOrden?.nota || ''}
            onChange={e => aOrden && setAOrden({ ...aOrden, nota: e.target.value })}
          />
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button onClick={() => setAOrden(null)} disabled={!!aOrden?.guardando}>Cancelar</Button>
          <Button variant="contained" onClick={confirmarAOrden} disabled={!aOrden?.orden || !!aOrden?.guardando}>
            {aOrden?.guardando ? 'Ligando…' : 'Ligar a la orden'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ===== Apartar / liberar un movimiento del banco ===== */}
      <Dialog open={!!bloqueo} onClose={() => !bloqueo?.guardando && setBloqueo(null)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ fontWeight: 700 }}>
          {bloqueo?.mov?.bloqueado_at ? 'Liberar movimiento' : 'Apartar movimiento'}
        </DialogTitle>
        <DialogContent>
          {bloqueo?.mov && (
            <Box sx={{ mb: 2, p: 1.5, bgcolor: '#F5F5F5', borderRadius: 1 }}>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                {fmtDate(bloqueo.mov.value_date)} · {fmt(parseFloat(bloqueo.mov.amount))}
              </Typography>
              <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
                {bloqueo.mov.description || bloqueo.mov.reference || ''}
              </Typography>
            </Box>
          )}
          {bloqueo?.mov?.bloqueado_at ? (
            <Alert severity="info" sx={{ py: 0.5 }}>
              Lo apartó <strong>{bloqueo.mov.bloqueado_por_nombre || 'alguien'}</strong>
              {bloqueo.mov.bloqueo_motivo ? <>: “{bloqueo.mov.bloqueo_motivo}”</> : null}.
              Al liberarlo vuelve a quedar disponible para conciliar o abonar.
            </Alert>
          ) : (
            <>
              <Alert severity="warning" sx={{ mb: 2, py: 0.5 }}>
                Mientras esté apartado, nadie puede conciliarlo ni abonarlo a un cliente.
              </Alert>
              <TextField
                label="Por qué se aparta" placeholder="Devolución pedida, en revisión, pendiente de aclarar…"
                fullWidth multiline rows={2} size="small" autoFocus
                value={bloqueo?.motivo || ''}
                onChange={e => bloqueo && setBloqueo({ ...bloqueo, motivo: e.target.value })}
              />
            </>
          )}
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button onClick={() => setBloqueo(null)} disabled={!!bloqueo?.guardando}>Cancelar</Button>
          <Button variant="contained" onClick={confirmarBloqueo}
            disabled={!!bloqueo?.guardando || (!bloqueo?.mov?.bloqueado_at && (bloqueo?.motivo || '').trim().length < 4)}
            sx={{ bgcolor: '#7c3aed', '&:hover': { bgcolor: '#6d28d9' } }}>
            {bloqueo?.guardando ? 'Guardando…' : (bloqueo?.mov?.bloqueado_at ? 'Liberar' : 'Apartar')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ===== Abonar un depósito sin referencia a la cartera de un cliente ===== */}
      <Dialog open={!!asignar} onClose={() => !asignar?.guardando && setAsignar(null)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 700 }}>Abonar depósito a un cliente</DialogTitle>
        <DialogContent>
          {asignar?.mov && (
            <Box sx={{ mb: 2, p: 1.5, bgcolor: '#F5F5F5', borderRadius: 1 }}>
              <Typography variant="caption" color="text.secondary">Movimiento del banco</Typography>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                {fmtDate(asignar.mov.value_date)} · {fmt(parseFloat(asignar.mov.amount))}
              </Typography>
              <Typography variant="caption" sx={{ display: 'block', fontFamily: 'monospace', color: 'text.secondary', mt: 0.5 }}>
                {asignar.mov.description || asignar.mov.reference || ''}
              </Typography>
            </Box>
          )}
          <Alert severity="info" sx={{ mb: 2, py: 0.5 }}>
            El dinero entra a la <strong>cartera</strong> del cliente, no a una orden.
            Desde ahí lo puede usar para pagar lo que quiera.
          </Alert>
          <Autocomplete
            options={clientes}
            loading={buscandoClientes}
            value={asignar?.cliente || null}
            onChange={(_e, v) => asignar && setAsignar({ ...asignar, cliente: v })}
            onInputChange={(_e, v, motivo) => { if (motivo === 'input') buscarClientes(v); }}
            getOptionLabel={(o: any) => (o ? `${o.box_id || 's/casillero'} — ${o.full_name || ''}` : '')}
            isOptionEqualToValue={(o: any, v: any) => o?.id === v?.id}
            filterOptions={(x) => x}
            noOptionsText="Escribe el casillero o el nombre"
            renderInput={(params) => (
              <TextField {...params} label="Cliente" placeholder="Casillero o nombre…" size="small" sx={{ mb: 2 }} />
            )}
          />
          <TextField
            label="Nota (opcional)"
            placeholder="Por qué se asignó a mano, o cualquier dato útil para después"
            fullWidth multiline rows={2} size="small"
            value={asignar?.nota || ''}
            onChange={e => asignar && setAsignar({ ...asignar, nota: e.target.value })}
          />
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button onClick={() => setAsignar(null)} disabled={!!asignar?.guardando}>Cancelar</Button>
          <Button variant="contained" onClick={confirmarAsignacion} disabled={!asignar?.cliente || !!asignar?.guardando}>
            {asignar?.guardando ? 'Abonando…' : 'Abonar a su cartera'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ===== Modal Syncfy: Conexión Bancaria (re-autenticar / gestionar) ===== */}
      <Dialog open={syncfyModalOpen} onClose={() => setSyncfyModalOpen(false)} maxWidth="sm" fullWidth
        disableEnforceFocus disableAutoFocus disableRestoreFocus>
        <DialogTitle sx={{ bgcolor: '#1e88e5', color: 'white', fontWeight: 'bold' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <AccountBalanceIcon /> Syncfy - Conexión Bancaria - {emitter.alias}
          </Box>
        </DialogTitle>
        <DialogContent sx={{ pt: 3 }}>
          <Alert severity="info" sx={{ mb: 3 }}>
            <Typography variant="body2">
              🏦 <strong>Conexión bancaria automática (Syncfy):</strong> Conecta BBVA Net Cash, Banregio, Santander Empresas u otros bancos.
              Los movimientos se descargan automáticamente y se concilian con los pagos pendientes.
            </Typography>
          </Alert>

          {stats && (
            <Box sx={{ display: 'flex', gap: 1, mb: 3, flexWrap: 'wrap' }}>
              <Chip label={`${links.length} bancos`} color="primary" size="small" />
              <Chip label={`${stats.in_count || 0} depósitos`} color="success" size="small" />
              <Chip label={`${stats.matched_count || 0} conciliados`} color="info" size="small" />
              <Chip label={`${stats.pending_count || 0} por revisar`} color="warning" size="small" />
              {stats.environment && <Chip label={`Ambiente: ${stats.environment}`} size="small" />}
            </Box>
          )}

          {links.length > 0 && (
            <Box sx={{ mb: 3 }}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                <Typography variant="subtitle2" fontWeight="bold">Bancos Conectados</Typography>
                <SyncfyRefreshButton
                  emitterId={emitter.id}
                  label="Sincronizar todo"
                  variant="text"
                  color="primary"
                  onSuccess={async ({ new_count, matched_count, credential_warning }) => {
                    await load();
                    applySyncResult({ new_count, matched_count, credential_warning });
                  }}
                />
              </Box>
              {links.map((link: any) => (
                <Box key={link.id} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', p: 1.5, mb: 1, bgcolor: 'grey.50', borderRadius: 2, border: '1px solid', borderColor: 'grey.200' }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                    <AccountBalanceIcon color="primary" />
                    <Box>
                      <Typography fontWeight="bold" variant="body2">{link.institution_name}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        Estado: {link.status === 'active' ? '🟢 Activo' : '🔴 ' + link.status}
                        {link.twofa_required ? ' • 2FA' : ''}
                        {link.last_sync_at && ` • Último sync: ${fmtDate(link.last_sync_at)}`}
                      </Typography>
                    </Box>
                  </Box>
                  <Tooltip title="Desconectar banco">
                    <IconButton size="small" color="error" onClick={() => handleDeleteCred(link.id)}>
                      <DeleteIcon />
                    </IconButton>
                  </Tooltip>
                </Box>
              ))}
            </Box>
          )}

          {/* Solo "Conectar Banco" para la primera conexión. La re-autenticación
              de un banco ya conectado se hace desde "Sincronizar todo". */}
          {links.length === 0 && (
            <SyncfyRefreshButton
              emitterId={emitter.id}
              label="Conectar Banco"
              sx={{ width: '100%', bgcolor: '#1e88e5', '&:hover': { bgcolor: '#1565c0' }, py: 1.5 }}
              onSuccess={async ({ new_count, credential_warning }) => {
                await load();
                applySyncResult({ new_count, credential_warning }, '✅ Conexión completada. La descarga automática está programada (~10 min).');
              }}
            />
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setSyncfyModalOpen(false)}>Cerrar</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

// =======================================================================
// CUENTAS POR PAGAR (Facturama + manual + descarga masiva)
// =======================================================================
function AccountsPayableTab({ emitter }: { emitter: Emitter }) {
  const [rows, setRows] = useState<any[]>([]);
  const [totals, setTotals] = useState<any>({});
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'pending' | 'approved' | 'rejected' | 'paid'>('pending');
  const [monthFilter, setMonthFilter] = useState<string>(''); // '' = todos, 'YYYY-MM' = mes específico
  const [search, setSearch] = useState('');
  const [actionDlg, setActionDlg] = useState<{ open: boolean; mode: 'approve' | 'reject' | 'pay' | null; row: any | null }>({ open: false, mode: null, row: null });
  const [actionForm, setActionForm] = useState<any>({});
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'info' as 'success' | 'error' | 'info' | 'warning' });
  const [syncingFacturapi, setSyncingFacturapi] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const params: any = { status: statusFilter };
      if (search.trim()) params.q = search.trim();
      if (monthFilter) {
        const [y, m] = monthFilter.split('-').map(Number);
        const from = new Date(y, m - 1, 1);
        const to = new Date(y, m, 0); // último día del mes
        params.from = from.toISOString().slice(0, 10);
        params.to = to.toISOString().slice(0, 10);
      }
      const res = await api.get(`/accounting/${emitter.id}/payables`, { params });
      setRows(res.data.data || []);
      setTotals(res.data.totals || {});
    } catch (e: any) {
      setSnackbar({ open: true, message: e.response?.data?.error || 'Error cargando CxP', severity: 'error' });
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [emitter.id, statusFilter, monthFilter]);

  const handleSyncFacturapi = async () => {
    setSyncingFacturapi(true);
    try {
      const today = new Date();
      const ago = new Date(today); ago.setDate(today.getDate() - 30);
      const r = await api.post(`/admin/facturapi/sync/${emitter.id}`, {
        from: ago.toISOString().slice(0, 10),
        to: today.toISOString().slice(0, 10),
      });
      const found = r.data.total_found ?? 0;
      const ins = r.data.inserted ?? 0;
      const skp = r.data.skipped ?? 0;
      if (found === 0) {
        setSnackbar({
          open: true,
          message: `⚠️ Facturapi no devolvió CFDIs recibidos en los últimos 30 días para ${emitter.rfc}. Verifica que el módulo de "Recibidas" esté habilitado.`,
          severity: 'warning',
        });
      } else {
        setSnackbar({
          open: true,
          message: `✅ ${ins} nuevas, ${skp} omitidas (de ${found} encontradas vía Facturapi)`,
          severity: 'success',
        });
      }
      load();
    } catch (e: any) {
      const code = e?.response?.status;
      const detail = e?.response?.data?.detail || e?.response?.data?.error || e.message;
      if (code === 400) {
        setSnackbar({
          open: true,
          message: `⚠️ Facturapi no está configurado para este emisor. Ve a Empresas → Configuración Fiscal y agrega tu API key.`,
          severity: 'warning',
        });
      } else if (code === 401 || code === 403) {
        setSnackbar({
          open: true,
          message: `⚠️ API key de Facturapi rechazada. Verifica la clave en Empresas → Configuración Fiscal. ${detail}`,
          severity: 'warning',
        });
      } else if (code === 404) {
        const howToFix = e?.response?.data?.how_to_fix;
        setSnackbar({
          open: true,
          message: howToFix
            ? `⚠️ Bandeja de Recibidas NO activada en Facturapi. Pasos: ${howToFix.replace(/\n/g, ' → ')}`
            : `⚠️ Tu cuenta Facturapi no tiene habilitada la "Bandeja de Recibidas". Actívala en app.facturapi.io → sección Recibidas. ${detail}`,
          severity: 'warning',
        });
      } else {
        setSnackbar({ open: true, message: detail || 'Error sincronizando con Facturapi', severity: 'error' });
      }
    } finally { setSyncingFacturapi(false); }
  };

  const openAction = (mode: 'approve' | 'reject' | 'pay', row: any) => {
    setActionForm(mode === 'pay'
      ? { paid_amount: row.total, paid_reference: '', paid_at: new Date().toISOString().slice(0, 10) }
      : mode === 'approve'
        ? { due_date: '', scheduled_payment_date: '', notes: '' }
        : { reason: '' });
    setActionDlg({ open: true, mode, row });
  };

  const submitAction = async () => {
    const { mode, row } = actionDlg;
    if (!row || !mode) return;
    try {
      await api.post(`/accounting/${emitter.id}/payables/${row.id}/${mode}`, actionForm);
      setSnackbar({ open: true, message: '✅ Operación realizada', severity: 'success' });
      setActionDlg({ open: false, mode: null, row: null });
      load();
    } catch (e: any) {
      setSnackbar({ open: true, message: e.response?.data?.error || 'Error en operación', severity: 'error' });
    }
  };

  const fmt = (n: any) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(parseFloat(n) || 0);
  const fmtDate = (d: any) => d ? new Date(d).toLocaleDateString() : '—';
  const sourceLabel = (s: string) => ({
    facturama_webhook: 'Facturama (webhook)',
    facturama_sync:    'Facturama (sync)',
    facturama_portal:  'Facturama (portal)',
    facturapi_sync:    'Facturapi',
    manual:            'Manual',
    sat_descarga_masiva: 'SAT'
  } as any)[s] || s || '—';

  return (
    <Box>
      {/* KPIs */}
      <Grid container spacing={2} sx={{ mb: 2 }}>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card sx={{ borderLeft: `4px solid #ed6c02` }}><CardContent>
            <Typography variant="caption" color="text.secondary">Pendientes de aprobar</Typography>
            <Typography variant="h6" fontWeight="bold">{totals.pending_count || 0}</Typography>
            <Typography variant="caption">{fmt(totals.pending_total)}</Typography>
          </CardContent></Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card sx={{ borderLeft: `4px solid #1976d2` }}><CardContent>
            <Typography variant="caption" color="text.secondary">Aprobadas sin pagar</Typography>
            <Typography variant="h6" fontWeight="bold">{totals.approved_unpaid_count || 0}</Typography>
            <Typography variant="caption">{fmt(totals.approved_unpaid_total)}</Typography>
          </CardContent></Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card sx={{ borderLeft: `4px solid #2e7d32` }}><CardContent>
            <Typography variant="caption" color="text.secondary">Pagadas</Typography>
            <Typography variant="h6" fontWeight="bold">{totals.paid_count || 0}</Typography>
            <Typography variant="caption">{fmt(totals.paid_total)}</Typography>
          </CardContent></Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card sx={{ borderLeft: `4px solid #0ea5e9` }}><CardContent sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Box>
              <Typography variant="caption" color="text.secondary">Facturapi</Typography>
              <Typography variant="body2" fontWeight={600}>Sincronizar</Typography>
            </Box>
            <IconButton onClick={handleSyncFacturapi} disabled={syncingFacturapi} title="Descargar CFDIs recibidos vía Facturapi" sx={{ bgcolor: '#0ea5e9', color: 'white', '&:hover': { bgcolor: BLACK } }}>
              {syncingFacturapi ? <CircularProgress size={18} sx={{ color: 'white' }} /> : <SyncIcon />}
            </IconButton>
          </CardContent></Card>
        </Grid>
      </Grid>

      {/* Filtros */}
      <Box sx={{ display: 'flex', gap: 1, mb: 2, flexWrap: 'wrap', alignItems: 'center' }}>
        <Tabs value={statusFilter} onChange={(_, v) => setStatusFilter(v)} sx={{ '& .MuiTabs-indicator': { bgcolor: ORANGE } }}>
          <Tab value="pending"  label={`Pendientes (${totals.pending_count || 0})`} />
          <Tab value="approved" label={`Aprobadas (${totals.approved_unpaid_count || 0})`} />
          <Tab value="paid"     label={`Pagadas (${totals.paid_count || 0})`} />
          <Tab value="rejected" label="Rechazadas" />
        </Tabs>
        <Box sx={{ flex: 1 }} />
        <FormControl size="small" sx={{ minWidth: 160 }}>
          <InputLabel>Mes</InputLabel>
          <Select label="Mes" value={monthFilter} onChange={(e) => setMonthFilter(String(e.target.value))}>
            <MenuItem value=""><em>Todos los meses</em></MenuItem>
            {(() => {
              const opts: { value: string; label: string }[] = [];
              const now = new Date();
              const start = new Date(2026, 0, 1); // enero 2026
              let d = new Date(now.getFullYear(), now.getMonth(), 1);
              while (d >= start) {
                const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
                const label = d.toLocaleDateString('es-MX', { month: 'long', year: 'numeric' });
                opts.push({ value, label: label.charAt(0).toUpperCase() + label.slice(1) });
                d = new Date(d.getFullYear(), d.getMonth() - 1, 1);
              }
              return opts.map(o => <MenuItem key={o.value} value={o.value}>{o.label}</MenuItem>);
            })()}
          </Select>
        </FormControl>
        <TextField size="small" placeholder="Buscar UUID, RFC, folio…" value={search}
          onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load()}
          sx={{ minWidth: 280 }}
          InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }} />
        <Button onClick={load} variant="contained" size="small" sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK }, textTransform: 'none' }}>Filtrar</Button>
      </Box>

      {loading ? (
        <Box sx={{ py: 4, textAlign: 'center' }}><CircularProgress sx={{ color: ORANGE }} /></Box>
      ) : rows.length === 0 ? (
        <Alert severity="info">Sin facturas en este estado.</Alert>
      ) : (
        <Paper>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Tipo</TableCell>
                <TableCell>Proveedor</TableCell>
                <TableCell>UUID / Folio</TableCell>
                <TableCell>Origen</TableCell>
                <TableCell>Emisión</TableCell>
                <TableCell>Vencimiento</TableCell>
                <TableCell align="right">Total</TableCell>
                <TableCell>Estado</TableCell>
                <TableCell align="center">Acciones</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map(r => (
                <TableRow key={r.id} hover>
                  <TableCell>
                    <Chip
                      size="small"
                      label={r.tipo_comprobante || '—'}
                      sx={{
                        fontWeight: 700,
                        minWidth: 32,
                        bgcolor:
                          r.tipo_comprobante === 'I' ? '#E3F2FD' :
                          r.tipo_comprobante === 'E' ? '#FFEBEE' :
                          r.tipo_comprobante === 'P' ? '#E8F5E9' :
                          r.tipo_comprobante === 'N' ? '#FFF3E0' :
                          r.tipo_comprobante === 'T' ? '#F3E5F5' : '#EEEEEE',
                        color:
                          r.tipo_comprobante === 'I' ? '#1565C0' :
                          r.tipo_comprobante === 'E' ? '#C62828' :
                          r.tipo_comprobante === 'P' ? '#2E7D32' :
                          r.tipo_comprobante === 'N' ? '#E65100' :
                          r.tipo_comprobante === 'T' ? '#6A1B9A' : '#616161',
                      }}
                    />
                    {r.metodo_pago && (
                      <Typography variant="caption" display="block" color="text.secondary" sx={{ mt: 0.3, fontSize: '0.65rem' }}>
                        {r.metodo_pago}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell>
                    <Typography variant="body2" fontWeight={600}>{r.emisor_nombre || '—'}</Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>{r.emisor_rfc || ''}</Typography>
                  </TableCell>
                  <TableCell>
                    <Typography variant="caption" sx={{ fontFamily: 'monospace' }}>{r.uuid_sat?.slice(0, 8)}…</Typography>
                    <Typography variant="caption" display="block" color="text.secondary">{[r.serie, r.folio].filter(Boolean).join(' ')}</Typography>
                  </TableCell>
                  <TableCell><Chip size="small" label={sourceLabel(r.detection_source)} variant="outlined" /></TableCell>
                  <TableCell>{fmtDate(r.fecha_emision)}</TableCell>
                  <TableCell>{fmtDate(r.due_date)}</TableCell>
                  <TableCell align="right" sx={{ fontWeight: 600 }}>{fmt(r.total)} <Typography variant="caption" color="text.secondary">{r.moneda}</Typography></TableCell>
                  <TableCell>
                    {r.payment_status === 'paid' ? (
                      <Chip size="small" color="success" label="Pagada" icon={<PaidIcon />} />
                    ) : r.approval_status === 'approved' ? (
                      <Chip size="small" color="info" label="Aprobada" icon={<CheckCircleIcon />} />
                    ) : r.approval_status === 'rejected' ? (
                      <Chip size="small" color="error" label="Rechazada" icon={<CancelIcon />} />
                    ) : (
                      <Chip size="small" color="warning" label="Pendiente" icon={<PendingActionsIcon />} />
                    )}
                  </TableCell>
                  <TableCell align="center">
                    <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'center' }}>
                      {(() => {
                        const isFacturapi = r.facturapi_id && r.fiscal_emitter_id;
                        const downloadFacturapi = async (type: 'pdf' | 'xml') => {
                          try {
                            const resp = await api.get(
                              `/admin/facturapi/${r.fiscal_emitter_id}/download/${type}/${r.facturapi_id}`,
                              { responseType: 'blob' }
                            );
                            const blob = new Blob([resp.data], {
                              type: type === 'pdf' ? 'application/pdf' : 'application/xml',
                            });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = `${r.uuid_sat || r.facturapi_id}.${type}`;
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                            setTimeout(() => URL.revokeObjectURL(url), 1000);
                          } catch (err: any) {
                            setSnackbar({ open: true, message: err?.response?.data?.error || 'Error descargando archivo', severity: 'error' });
                          }
                        };
                        return (
                          <>
                            {(r.pdf_url || isFacturapi) && (
                              <Tooltip title="Descargar PDF">
                                <IconButton
                                  size="small"
                                  sx={{ color: '#D32F2F' }}
                                  {...(isFacturapi
                                    ? { onClick: () => downloadFacturapi('pdf') }
                                    : { component: 'a' as any, href: r.pdf_url, target: '_blank' })}
                                >
                                  <PictureAsPdfIcon fontSize="small" />
                                </IconButton>
                              </Tooltip>
                            )}
                            {(r.xml_url || isFacturapi) && (
                              <Tooltip title="Descargar XML">
                                <IconButton
                                  size="small"
                                  sx={{ p: 0.5 }}
                                  {...(isFacturapi
                                    ? { onClick: () => downloadFacturapi('xml') }
                                    : { component: 'a' as any, href: r.xml_url, target: '_blank' })}
                                >
                                  <Box
                                    sx={{
                                      fontSize: '0.62rem',
                                      fontWeight: 800,
                                      px: 0.6,
                                      py: 0.15,
                                      borderRadius: 0.5,
                                      bgcolor: '#1565C0',
                                      color: 'white',
                                      lineHeight: 1.4,
                                    }}
                                  >
                                    XML
                                  </Box>
                                </IconButton>
                              </Tooltip>
                            )}
                          </>
                        );
                      })()}
                      {r.approval_status === 'pending' && (
                        <>
                          <Tooltip title="Aprobar"><IconButton size="small" color="success" onClick={() => openAction('approve', r)}><ThumbUpIcon fontSize="small" /></IconButton></Tooltip>
                          <Tooltip title="Rechazar"><IconButton size="small" color="error" onClick={() => openAction('reject', r)}><ThumbDownIcon fontSize="small" /></IconButton></Tooltip>
                        </>
                      )}
                      {r.approval_status === 'approved' && r.payment_status !== 'paid' && (
                        <Tooltip title="Marcar como pagada"><IconButton size="small" color="primary" onClick={() => openAction('pay', r)}><PaidIcon fontSize="small" /></IconButton></Tooltip>
                      )}
                      <Tooltip title="Aceptar cancelación SAT (proveedor solicitó cancelar)">
                        <IconButton size="small" sx={{ color: '#2e7d32' }} onClick={async () => {
                          if (!confirm(`¿Aceptar cancelación del CFDI ${r.uuid_sat?.slice(0, 8)}…? Esto comunica al SAT que aceptas que el proveedor cancele.`)) return;
                          try {
                            await api.post('/admin/invoices/respond-cancellation', { invoiceId: r.id, accept: true, source: 'recibidas' });
                            setSnackbar({ open: true, message: 'Cancelación aceptada ante el SAT', severity: 'success' });
                            load();
                          } catch (e: any) {
                            setSnackbar({ open: true, message: e?.response?.data?.error || 'Error', severity: 'error' });
                          }
                        }}><CheckCircleIcon fontSize="small" /></IconButton>
                      </Tooltip>
                      <Tooltip title="Rechazar cancelación SAT">
                        <IconButton size="small" sx={{ color: RED }} onClick={async () => {
                          if (!confirm(`¿Rechazar la cancelación del CFDI ${r.uuid_sat?.slice(0, 8)}…? El proveedor no podrá cancelarla.`)) return;
                          try {
                            await api.post('/admin/invoices/respond-cancellation', { invoiceId: r.id, accept: false, source: 'recibidas' });
                            setSnackbar({ open: true, message: 'Cancelación rechazada ante el SAT', severity: 'success' });
                            load();
                          } catch (e: any) {
                            setSnackbar({ open: true, message: e?.response?.data?.error || 'Error', severity: 'error' });
                          }
                        }}><DoNotDisturbAltIcon fontSize="small" /></IconButton>
                      </Tooltip>
                    </Box>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Paper>
      )}

      {/* Diálogo de acción */}
      <Dialog open={actionDlg.open} onClose={() => setActionDlg({ open: false, mode: null, row: null })} maxWidth="sm" fullWidth>
        <DialogTitle>
          {actionDlg.mode === 'approve' && '✅ Aprobar factura'}
          {actionDlg.mode === 'reject'  && '❌ Rechazar factura'}
          {actionDlg.mode === 'pay'     && '💰 Marcar como pagada'}
        </DialogTitle>
        <DialogContent>
          {actionDlg.row && (
            <Alert severity="info" sx={{ mb: 2 }}>
              <strong>{actionDlg.row.emisor_nombre}</strong> · {fmt(actionDlg.row.total)} {actionDlg.row.moneda}
            </Alert>
          )}
          {actionDlg.mode === 'approve' && (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
              <TextField type="date" label="Fecha de vencimiento" InputLabelProps={{ shrink: true }} size="small"
                value={actionForm.due_date} onChange={(e) => setActionForm({ ...actionForm, due_date: e.target.value })} />
              <TextField type="date" label="Fecha programada de pago" InputLabelProps={{ shrink: true }} size="small"
                value={actionForm.scheduled_payment_date} onChange={(e) => setActionForm({ ...actionForm, scheduled_payment_date: e.target.value })} />
              <TextField label="Notas (opcional)" size="small" multiline rows={2}
                value={actionForm.notes} onChange={(e) => setActionForm({ ...actionForm, notes: e.target.value })} />
            </Box>
          )}
          {actionDlg.mode === 'reject' && (
            <TextField label="Motivo del rechazo" size="small" fullWidth multiline rows={3} sx={{ mt: 1 }}
              value={actionForm.reason} onChange={(e) => setActionForm({ ...actionForm, reason: e.target.value })} />
          )}
          {actionDlg.mode === 'pay' && (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
              <TextField label="Monto pagado" type="number" size="small"
                value={actionForm.paid_amount} onChange={(e) => setActionForm({ ...actionForm, paid_amount: e.target.value })} />
              <TextField label="Referencia / folio de pago" size="small"
                value={actionForm.paid_reference} onChange={(e) => setActionForm({ ...actionForm, paid_reference: e.target.value })} />
              <TextField type="date" label="Fecha de pago" InputLabelProps={{ shrink: true }} size="small"
                value={actionForm.paid_at} onChange={(e) => setActionForm({ ...actionForm, paid_at: e.target.value })} />
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setActionDlg({ open: false, mode: null, row: null })}>Cancelar</Button>
          <Button variant="contained" onClick={submitAction} sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK } }}>Confirmar</Button>
        </DialogActions>
      </Dialog>

      <Snackbar open={snackbar.open} autoHideDuration={4000} onClose={() => setSnackbar({ ...snackbar, open: false })}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}>
        <Alert severity={snackbar.severity} onClose={() => setSnackbar({ ...snackbar, open: false })}>{snackbar.message}</Alert>
      </Snackbar>
    </Box>
  );
}

// ============ Gestión de accesos de contadores ============
interface AccountantUser {
  id: number;
  name: string;
  email: string;
  role: string;
  permissions: { fiscal_emitter_id: number; can_view: boolean; can_emit_invoice: boolean; can_cancel_invoice: boolean }[];
}

function CounterAccessManager({ emitters, onClose }: { emitters: Emitter[]; onClose: () => void }) {
  const [accountants, setAccountants] = useState<AccountantUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' }>({
    open: false, message: '', severity: 'success',
  });

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.get('/accounting/accountants');
      setAccountants(res.data.accountants || []);
    } catch {
      setSnackbar({ open: true, message: 'Error al cargar contadores', severity: 'error' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const hasPermission = (accountant: AccountantUser, emitterId: number) =>
    accountant.permissions.some((p) => p.fiscal_emitter_id === emitterId);

  const toggle = async (accountant: AccountantUser, emitter: Emitter) => {
    const key = `${accountant.id}-${emitter.id}`;
    setSaving(key);
    try {
      if (hasPermission(accountant, emitter.id)) {
        await api.delete(`/accounting/accountants/${accountant.id}/permissions/${emitter.id}`);
        setAccountants((prev) => prev.map((a) =>
          a.id === accountant.id
            ? { ...a, permissions: a.permissions.filter((p) => p.fiscal_emitter_id !== emitter.id) }
            : a
        ));
        setSnackbar({ open: true, message: `Acceso revocado a ${accountant.name}`, severity: 'success' });
      } else {
        await api.post(`/accounting/accountants/${accountant.id}/permissions`, {
          fiscal_emitter_id: emitter.id,
          can_view: true,
          can_emit_invoice: true,
          can_cancel_invoice: false,
        });
        setAccountants((prev) => prev.map((a) =>
          a.id === accountant.id
            ? { ...a, permissions: [...a.permissions, { fiscal_emitter_id: emitter.id, can_view: true, can_emit_invoice: true, can_cancel_invoice: false }] }
            : a
        ));
        setSnackbar({ open: true, message: `Acceso otorgado a ${accountant.name}`, severity: 'success' });
      }
    } catch {
      setSnackbar({ open: true, message: 'Error al actualizar permiso', severity: 'error' });
    } finally {
      setSaving(null);
    }
  };

  return (
    <Paper sx={{ p: 3, mb: 4, border: `2px solid ${ORANGE}`, borderRadius: 3 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <ReceiptLongIcon sx={{ color: ORANGE }} />
          <Typography variant="h6" fontWeight="bold" sx={{ color: BLACK }}>
            Accesos de Contadores
          </Typography>
        </Box>
        <Button size="small" onClick={onClose} sx={{ color: 'text.secondary' }}>Cerrar</Button>
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
        Controla qué empresas puede ver y facturar cada contador.
      </Typography>

      {loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
          <CircularProgress sx={{ color: ORANGE }} />
        </Box>
      ) : accountants.length === 0 ? (
        <Alert severity="info">No hay usuarios con rol de contador registrados.</Alert>
      ) : (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {accountants.map((accountant) => (
            <Paper key={accountant.id} variant="outlined" sx={{ p: 2, borderRadius: 2 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 1.5 }}>
                <Avatar sx={{ width: 36, height: 36, bgcolor: BLACK, fontSize: 14 }}>
                  {accountant.name.charAt(0).toUpperCase()}
                </Avatar>
                <Box>
                  <Typography variant="body2" fontWeight="bold">{accountant.name}</Typography>
                  <Typography variant="caption" color="text.secondary">{accountant.email}</Typography>
                </Box>
                <Chip label={accountant.role} size="small" sx={{ ml: 'auto', bgcolor: '#f5f5f5', fontSize: '0.7rem' }} />
              </Box>
              <Divider sx={{ mb: 1.5 }} />
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                {emitters.map((emitter) => {
                  const active = hasPermission(accountant, emitter.id);
                  const key = `${accountant.id}-${emitter.id}`;
                  return (
                    <Chip
                      key={emitter.id}
                      label={
                        saving === key
                          ? '...'
                          : emitter.alias
                      }
                      onClick={() => { if (saving !== key) toggle(accountant, emitter); }}
                      icon={active ? <CheckCircleIcon sx={{ fontSize: '16px !important', color: `${ORANGE} !important` }} /> : undefined}
                      variant={active ? 'filled' : 'outlined'}
                      sx={{
                        cursor: 'pointer',
                        bgcolor: active ? 'rgba(240,90,40,0.1)' : undefined,
                        borderColor: active ? ORANGE : '#e5e7eb',
                        color: active ? ORANGE : 'text.secondary',
                        fontWeight: active ? 700 : 400,
                        '&:hover': { borderColor: ORANGE, bgcolor: 'rgba(240,90,40,0.08)' },
                      }}
                    />
                  );
                })}
              </Box>
            </Paper>
          ))}
        </Box>
      )}

      <Snackbar open={snackbar.open} autoHideDuration={3000} onClose={() => setSnackbar({ ...snackbar, open: false })}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}>
        <Alert severity={snackbar.severity} onClose={() => setSnackbar({ ...snackbar, open: false })}>{snackbar.message}</Alert>
      </Snackbar>
    </Paper>
  );
}

// ============================================
// DIRECTORIO FISCAL
//
// La libreta de razones sociales a las que se factura (tarea 582). Trae las de
// los clientes ya dados de alta y deja guardar las que no son de nadie: la
// razón social de un tercero, o una factura que no pasó por el sistema.
// No da de alta clientes.
// ============================================
function DirectorioFiscalTab() {
  const [registros, setRegistros] = useState<any[]>([]);
  const [buscar, setBuscar] = useState('');
  const [cargando, setCargando] = useState(true);
  const [editando, setEditando] = useState<any | null>(null);
  const [aviso, setAviso] = useState<{ msg: string; sev: 'success' | 'error' } | null>(null);

  const cargar = useCallback(async (texto?: string) => {
    setCargando(true);
    try {
      const r = await api.get('/accounting/directorio-fiscal', { params: texto ? { buscar: texto } : {} });
      setRegistros(r.data?.registros || []);
    } catch (e: any) {
      setAviso({ msg: e?.response?.data?.error || 'No se pudo cargar el directorio', sev: 'error' });
    } finally { setCargando(false); }
  }, []);

  useEffect(() => { cargar(); }, [cargar]);
  useEffect(() => {
    const t = setTimeout(() => cargar(buscar.trim() || undefined), 350);
    return () => clearTimeout(t);
  }, [buscar, cargar]);

  const quitar = async (r: any) => {
    if (!window.confirm(`¿Quitar ${r.razon_social} (${r.rfc}) del directorio?\n\nDeja de aparecer al facturar. No se borra: las facturas ya emitidas a ese RFC no se tocan.`)) return;
    try {
      await api.delete(`/accounting/directorio-fiscal/${r.id}`);
      setAviso({ msg: 'Quitado del directorio', sev: 'success' });
      cargar(buscar.trim() || undefined);
    } catch (e: any) {
      setAviso({ msg: e?.response?.data?.error || 'No se pudo quitar', sev: 'error' });
    }
  };

  return (
    <Box>
      <Alert severity="info" sx={{ mb: 2 }}>
        Las razones sociales a las que se factura. Aquí están las de los clientes dados de alta y las que
        agregues a mano — la razón social de un tercero, o una factura que no pasó por el sistema.
        Al emitir un CFDI las buscas aquí en vez de volver a capturarlas. <strong>Esto no da de alta clientes.</strong>
      </Alert>

      <Box sx={{ display: 'flex', gap: 2, mb: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <TextField
          size="small" sx={{ flex: 1, minWidth: 260 }}
          placeholder="Buscar por RFC, razón social, cliente o casillero…"
          value={buscar} onChange={(e) => setBuscar(e.target.value)}
          InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }}
        />
        <Button variant="contained" startIcon={<AddIcon />}
          onClick={() => setEditando({ nuevo: true, razon_social: '', rfc: '', codigo_postal: '', regimen_fiscal: '601', uso_cfdi: 'G03', email: '', alias: '', notas: '' })}
          sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK }, textTransform: 'none' }}>
          Agregar razón social
        </Button>
        {cargando && <CircularProgress size={20} />}
      </Box>

      <TableContainer component={Paper} variant="outlined" sx={{ overflowX: 'auto' }}>
        <Table size="small" sx={{ minWidth: 900 }}>
          <TableHead>
            <TableRow sx={{ bgcolor: '#fafafa' }}>
              <TableCell>Razón social</TableCell>
              <TableCell>RFC</TableCell>
              <TableCell>Régimen / Uso</TableCell>
              <TableCell>CP</TableCell>
              <TableCell>Cliente</TableCell>
              <TableCell align="right">Acciones</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {registros.length === 0 ? (
              <TableRow><TableCell colSpan={6} align="center" sx={{ py: 4, color: 'text.secondary' }}>
                {buscar ? 'Nada con esa búsqueda.' : 'El directorio está vacío.'}
              </TableCell></TableRow>
            ) : registros.map((r) => (
              <TableRow key={r.id} hover>
                <TableCell>
                  <Typography fontSize={14} fontWeight={600}>{r.razon_social}</Typography>
                  {r.alias && <Typography variant="caption" color="text.secondary">{r.alias}</Typography>}
                </TableCell>
                <TableCell sx={{ fontFamily: 'monospace', fontSize: 13 }}>{r.rfc}</TableCell>
                <TableCell><Typography variant="caption">{r.regimen_fiscal} / {r.uso_cfdi || '—'}</Typography></TableCell>
                <TableCell>{r.codigo_postal}</TableCell>
                <TableCell>
                  {r.user_id ? (
                    <Box>
                      <Typography fontSize={13}>{r.cliente_nombre}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {r.cliente_casillero}{r.is_default ? ' · principal' : ''}
                      </Typography>
                    </Box>
                  ) : <Chip size="small" variant="outlined" label="Sin cliente" />}
                </TableCell>
                <TableCell align="right">
                  <Tooltip title="Editar">
                    <IconButton size="small" onClick={() => setEditando({ ...r })}><EditIcon fontSize="small" /></IconButton>
                  </Tooltip>
                  <Tooltip title={r.user_id && r.is_default ? 'Es la razón social principal del cliente: se cambia desde su ficha' : 'Quitar del directorio'}>
                    <span>
                      <IconButton size="small" disabled={!!(r.user_id && r.is_default)} onClick={() => quitar(r)}
                        sx={{ color: '#9E9E9E', '&:hover': { color: '#C62828' } }}>
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      {editando && (
        <EditarRazonSocialDialog
          registro={editando}
          onClose={() => setEditando(null)}
          onGuardado={(msg) => { setEditando(null); setAviso({ msg, sev: 'success' }); cargar(buscar.trim() || undefined); }}
        />
      )}

      <Snackbar open={!!aviso} autoHideDuration={5000} onClose={() => setAviso(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={aviso?.sev || 'success'} onClose={() => setAviso(null)}>{aviso?.msg}</Alert>
      </Snackbar>
    </Box>
  );
}

/** Alta y edición de una razón social del directorio. */
function EditarRazonSocialDialog({ registro, onClose, onGuardado }: {
  registro: any; onClose: () => void; onGuardado: (msg: string) => void;
}) {
  const esNuevo = !!registro.nuevo;
  const [d, setD] = useState({
    razon_social: registro.razon_social || '',
    rfc: registro.rfc || '',
    codigo_postal: registro.codigo_postal || '',
    regimen_fiscal: registro.regimen_fiscal || '601',
    uso_cfdi: registro.uso_cfdi || 'G03',
    email: registro.email || '',
    alias: registro.alias || '',
    notas: registro.notas || '',
  });
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Cambiar la principal de un cliente le cambia también su ficha: es la que ve
  // en su portal y la que usan las órdenes de pago de su asesor.
  const tocaFichaDelCliente = !esNuevo && !!registro.user_id && !!registro.is_default;

  const valido = !!d.razon_social.trim()
    && /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(d.rfc.trim().toUpperCase())
    && /^\d{5}$/.test(d.codigo_postal.trim())
    && !!d.regimen_fiscal;

  const guardar = async () => {
    if (tocaFichaDelCliente && !window.confirm(
      `Vas a cambiar los datos fiscales de ${registro.cliente_nombre} (${registro.cliente_casillero}).\n\n` +
      'Es su razón social principal: los va a ver en su portal y se van a usar en sus próximas órdenes de pago.\n\n¿Continuar?'
    )) return;
    setGuardando(true); setError(null);
    try {
      if (esNuevo) {
        await api.post('/accounting/directorio-fiscal', d);
        onGuardado('Razón social agregada al directorio');
      } else {
        const r = await api.put(`/accounting/directorio-fiscal/${registro.id}`, d);
        onGuardado(r.data?.ficha_actualizada
          ? 'Guardado. También se actualizó la ficha del cliente.'
          : 'Guardado');
      }
    } catch (e: any) {
      setError(e?.response?.data?.error || 'No se pudo guardar');
    } finally { setGuardando(false); }
  };

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ fontWeight: 700 }}>
        {esNuevo ? 'Agregar razón social' : 'Editar razón social'}
      </DialogTitle>
      <DialogContent>
        {esNuevo && (
          <Alert severity="info" sx={{ mt: 1, mb: 2 }}>
            Se guarda solo para facturar. No se crea ningún cliente ni cuenta.
          </Alert>
        )}
        {tocaFichaDelCliente && (
          <Alert severity="warning" sx={{ mt: 1, mb: 2 }}>
            Es la razón social <strong>principal</strong> de {registro.cliente_nombre} ({registro.cliente_casillero}).
            Lo que cambies aquí le cambia su ficha: lo verá en su portal y se usará en sus órdenes de pago.
          </Alert>
        )}
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <Grid container spacing={2} sx={{ mt: 0 }}>
          <Grid size={{ xs: 12, md: 4 }}>
            <TextField fullWidth size="small" label="RFC *" value={d.rfc}
              onChange={(e) => setD({ ...d, rfc: e.target.value.toUpperCase() })}
              inputProps={{ style: { fontFamily: 'monospace' }, maxLength: 13 }} />
          </Grid>
          <Grid size={{ xs: 12, md: 8 }}>
            <TextField fullWidth size="small" label="Razón social *" value={d.razon_social}
              onChange={(e) => setD({ ...d, razon_social: e.target.value })} />
          </Grid>
          <Grid size={{ xs: 12, md: 6 }}>
            <FormControl fullWidth size="small">
              <InputLabel>Régimen fiscal *</InputLabel>
              <Select label="Régimen fiscal *" value={d.regimen_fiscal}
                onChange={(e) => {
                  const reg = String(e.target.value);
                  const permitidos = USO_CFDI_BY_REGIMEN[reg];
                  const arregla = permitidos && !permitidos.includes(d.uso_cfdi);
                  setD({ ...d, regimen_fiscal: reg, uso_cfdi: arregla ? pickFallbackUsoCfdi(reg) : d.uso_cfdi });
                }}>
                {REGIMEN_FISCAL_OPTIONS.map((o) => <MenuItem key={o.code} value={o.code}>{o.label}</MenuItem>)}
              </Select>
            </FormControl>
          </Grid>
          <Grid size={{ xs: 12, md: 3 }}>
            <TextField fullWidth size="small" label="CP *" value={d.codigo_postal}
              onChange={(e) => setD({ ...d, codigo_postal: e.target.value.replace(/\D/g, '').slice(0, 5) })} />
          </Grid>
          <Grid size={{ xs: 12, md: 3 }}>
            <FormControl fullWidth size="small">
              <InputLabel>Uso CFDI</InputLabel>
              <Select label="Uso CFDI" value={d.uso_cfdi}
                onChange={(e) => setD({ ...d, uso_cfdi: String(e.target.value) })}>
                {filterUsoCfdiByRegimen(d.regimen_fiscal).map((o) => <MenuItem key={o.code} value={o.code}>{o.label}</MenuItem>)}
              </Select>
            </FormControl>
          </Grid>
          <Grid size={{ xs: 12, md: 6 }}>
            <TextField fullWidth size="small" label="Correo para enviar la factura" value={d.email}
              onChange={(e) => setD({ ...d, email: e.target.value })} />
          </Grid>
          <Grid size={{ xs: 12, md: 6 }}>
            <TextField fullWidth size="small" label="Alias (para encontrarla rápido)" value={d.alias}
              onChange={(e) => setD({ ...d, alias: e.target.value })} />
          </Grid>
          <Grid size={{ xs: 12 }}>
            <TextField fullWidth size="small" label="Notas" value={d.notas} multiline rows={2}
              onChange={(e) => setD({ ...d, notas: e.target.value })} />
          </Grid>
        </Grid>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={guardando}>Cancelar</Button>
        <Button variant="contained" onClick={guardar} disabled={!valido || guardando}
          sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: BLACK }, textTransform: 'none' }}>
          {guardando ? 'Guardando…' : 'Guardar'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
