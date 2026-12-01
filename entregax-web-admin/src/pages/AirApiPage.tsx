// ============================================
// PANEL DE MONITOREO - API CHINA AÉREO (TDI)
// Recepciones y tracking en tiempo real
// ============================================
//
// "Recuperar pendientes" vuelve a procesar las guías que el sistema chino
// empujó y nuestro endpoint rechazó. Del lado de ellos esos empujes quedaron
// como exitosos, así que su botón de reenviar no las manda de nuevo: para
// ellos nunca fallaron. El aviso dice cuántas son antes de tocar nada, porque
// cada guía que entra nace con su precio congelado (tarea 1114).

import { useState, useEffect, useCallback } from 'react';
import {
  Box,
  Typography,
  Paper,
  Button,
  IconButton,
  Chip,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  CircularProgress,
  Alert,
  Snackbar,
  Tabs,
  Tab,
  Card,
  CardContent,
  Tooltip,
  LinearProgress,
  Divider,
  Grid,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import SyncIcon from '@mui/icons-material/Sync';
import RefreshIcon from '@mui/icons-material/Refresh';
import VisibilityIcon from '@mui/icons-material/Visibility';
import FlightIcon from '@mui/icons-material/Flight';
import LocalShippingIcon from '@mui/icons-material/LocalShipping';
import WarehouseIcon from '@mui/icons-material/Warehouse';
import AssignmentIndIcon from '@mui/icons-material/AssignmentInd';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorIcon from '@mui/icons-material/Error';
import AddIcon from '@mui/icons-material/Add';
import FlightTakeoffIcon from '@mui/icons-material/FlightTakeoff';
import InventoryIcon from '@mui/icons-material/Inventory';
import PersonSearchIcon from '@mui/icons-material/PersonSearch';
import SearchIcon from '@mui/icons-material/Search';
import ImageIcon from '@mui/icons-material/Image';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

// Tipo de tarifa Air (la "L/g" que salia al final del codigo antes de CAJO)
const TIPO_TARIFA_LABEL: Record<string, string> = {
  L: 'Logo',
  G: 'Genérico',
  S: 'Sensible',
  F: 'Frágil',
  SU: 'Start Up',
};
const tipoTarifaChips = (codes?: string | null) =>
  String(codes || '')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => ({ code: c, label: TIPO_TARIFA_LABEL[c] || c }));

interface ChinaReceipt {
  id: number;
  fno: string;
  user_id: number | null;
  shipping_mark: string;
  total_qty: number;
  total_weight: number;
  total_volume: number;
  total_cbm: number;
  evidence_urls: string[] | null;
  international_tracking: string | null;
  awb_international?: string | null;
  air_tariff_types?: string | null;
  status: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
  client_name?: string;
  client_box_id?: string;
  client_email?: string;
  package_count?: number;
}

interface ChinaPackage {
  id: number;
  tracking_internal: string;
  child_no: string;
  weight: number;
  dimensions: string;
  pro_name: string;
  customs_bno: string;
  trajectory_name: string;
  single_volume: number;
  single_cbm: number;
  international_tracking: string | null;
  etd: string | null;
  eta: string | null;
  status: string;
  created_at: string;
}

interface Stats {
  byStatus: { status: string; count: string }[];
  todayPackages: number;
  unassignedReceipts: number;
  pendingBillNo: number;
}

interface Props {
  onBack: () => void;
}

const AirApiPage: React.FC<Props> = ({ onBack }) => {
  const [tabValue, setTabValue] = useState(0);
  const [receipts, setReceipts] = useState<ChinaReceipt[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' as 'success' | 'error' });

  // Filtros
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [unassignedOnly, setUnassignedOnly] = useState(false);
  const [clientSearch, setClientSearch] = useState('');

  // Diálogos
  const [detailDialog, setDetailDialog] = useState<{ 
    open: boolean; 
    receipt: ChinaReceipt | null; 
    packages: ChinaPackage[] 
  }>({
    open: false,
    receipt: null,
    packages: []
  });
  const [assignDialog, setAssignDialog] = useState<{ 
    open: boolean; 
    receipt: ChinaReceipt | null; 
    userId: string 
  }>({
    open: false,
    receipt: null,
    userId: ''
  });
  const [createDialog, setCreateDialog] = useState<{
    open: boolean;
    form: {
      fno: string;
      shipping_mark: string;
      total_qty: string;
      total_weight: string;
      total_cbm: string;
      notes: string;
    };
  }>({
    open: false,
    form: { fno: '', shipping_mark: '', total_qty: '1', total_weight: '', total_cbm: '', notes: '' }
  });
  const [updateStatusDialog, setUpdateStatusDialog] = useState<{
    open: boolean;
    receipt: ChinaReceipt | null;
    status: string;
    notes: string;
    internationalTracking: string;
  }>({
    open: false,
    receipt: null,
    status: '',
    notes: '',
    internationalTracking: ''
  });

  // Dialog de rastreo de guía MJCustomer
  const [trackDialog, setTrackDialog] = useState<{
    open: boolean;
    fno: string;
    loading: boolean;
    error: string | null;
    result: any | null;
  }>({
    open: false,
    fno: '',
    loading: false,
    error: null,
    result: null
  });

  const token = localStorage.getItem('token');

  // Guías que el sistema chino empujó y se quedaron fuera.
  const [recuperar, setRecuperar] = useState<{
    open: boolean; cargando: boolean; porEntrar: number | null;
    fnos: string[]; hecho: { entraron: number; fallaron: number } | null;
  }>({ open: false, cargando: false, porEntrar: null, fnos: [], hecho: null });

  const revisarPendientes = useCallback(async () => {
    setRecuperar({ open: true, cargando: true, porEntrar: null, fnos: [], hecho: null });
    try {
      const res = await fetch(`${API_URL}/api/china/reprocess-failed`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ simulacion: true }),
      });
      const d = await res.json();
      if (!res.ok || !d.success) throw new Error(d.error || 'No se pudo revisar');
      setRecuperar({ open: true, cargando: false, porEntrar: d.porEntrar ?? 0, fnos: d.fnos || [], hecho: null });
    } catch (e: any) {
      setRecuperar((p) => ({ ...p, open: false, cargando: false }));
      setSnackbar({ open: true, message: e.message || 'Error revisando pendientes', severity: 'error' });
    }
  }, [token]);

  const correrRecuperacion = useCallback(async () => {
    setRecuperar((p) => ({ ...p, cargando: true }));
    try {
      const res = await fetch(`${API_URL}/api/china/reprocess-failed`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const d = await res.json();
      if (!res.ok || !d.success) throw new Error(d.error || 'No se pudo recuperar');
      setRecuperar((p) => ({ ...p, cargando: false, hecho: { entraron: d.entraron, fallaron: d.fallaron } }));
      setSnackbar({ open: true, message: `✅ ${d.entraron} guía(s) recuperada(s)`, severity: 'success' });
    } catch (e: any) {
      setRecuperar((p) => ({ ...p, cargando: false }));
      setSnackbar({ open: true, message: e.message || 'Error recuperando', severity: 'error' });
    }
  }, [token]);

  // Sincronizar con MoJie API
  //
  // Va por TRAMOS. Antes se mandaban todas las recepciones activas en una sola
  // llamada -varios cientos-, el servidor las recorria de una en una contra el
  // sistema chino y la llamada tardaba minutos: el proxy la cortaba a los 100
  // segundos con un 524 y aqui se veia como "Failed to fetch", que esta
  // pantalla traducia a "Error de conexion con MoJie API". Se reporto como que
  // China no contestaba cuando lo que se caia era nuestra propia llamada
  // (tarea 1114).
  const syncWithMoJie = useCallback(async () => {
    try {
      setSyncing(true);
      const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      };

      const activeReceipts = receipts.filter(r =>
        r.status && !['delivered', 'cancelled'].includes(r.status)
      );

      if (activeReceipts.length === 0) {
        setSnackbar({ open: true, message: 'No hay recepciones activas para sincronizar', severity: 'success' });
        return;
      }

      let pendientes: string[] = activeReceipts.map(r => r.fno).filter(Boolean) as string[];
      const total = pendientes.length;
      let creadas = 0;
      let actualizadas = 0;
      let conError = 0;
      // Tope de vueltas por si el servidor dejara de avanzar: nunca mas de las
      // que harian falta.
      let vueltas = 0;
      const maxVueltas = Math.ceil(total / 20) + 5;

      while (pendientes.length > 0 && vueltas < maxVueltas) {
        vueltas += 1;
        const syncRes = await fetch(`${API_URL}/api/china/pull-batch`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ orderCodes: pendientes })
        });

        if (!syncRes.ok) {
          setSnackbar({
            open: true,
            message: `La sincronización se cortó en el servidor (${syncRes.status}). `
              + `Van ${total - pendientes.length} de ${total}; vuelve a darle para seguir.`,
            severity: 'error',
          });
          return;
        }

        const syncData = await syncRes.json();
        if (!syncData.success) {
          setSnackbar({ open: true, message: syncData.error || 'Error en sincronización', severity: 'error' });
          return;
        }

        creadas += Number(syncData.creadas) || 0;
        actualizadas += Number(syncData.actualizadas) || 0;
        conError += (syncData.errors || []).length;
        const siguen: string[] = Array.isArray(syncData.restantes) ? syncData.restantes : [];
        // Si el servidor no avanzo, se corta para no girar en vacio.
        if (siguen.length >= pendientes.length) break;
        pendientes = siguen;

        if (pendientes.length > 0) {
          setSnackbar({
            open: true,
            message: `Sincronizando con China: ${total - pendientes.length} de ${total}…`,
            severity: 'success',
          });
        }
      }

      setSnackbar({
        open: true,
        message: `Sincronizado: ${total - pendientes.length} de ${total} órdenes`
          + ` (${creadas} cajas nuevas, ${actualizadas} actualizadas`
          + (conError ? `, ${conError} con error` : '') + ')',
        severity: conError ? 'error' : 'success',
      });
      await loadData();
    } catch (error: any) {
      console.error('Error sincronizando con MoJie:', error);
      setSnackbar({
        open: true,
        message: 'No se pudo completar la sincronización. Vuelve a darle: continúa donde se quedó.',
        severity: 'error',
      });
    } finally {
      setSyncing(false);
    }
  }, [token, receipts]);

  // Cargar datos
  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const headers = { Authorization: `Bearer ${token}` };

      // Cargar recepciones
      const receiptsUrl = new URL(`${API_URL}/api/china/receipts`);
      receiptsUrl.searchParams.set('limit', '2000');
      if (statusFilter) receiptsUrl.searchParams.set('status', statusFilter);
      
      const receiptsRes = await fetch(receiptsUrl.toString(), { headers });
      const receiptsData = await receiptsRes.json();
      
      let filteredReceipts = receiptsData.receipts || [];
      if (unassignedOnly) {
        filteredReceipts = filteredReceipts.filter((r: ChinaReceipt) => !r.user_id);
      }

      // Fallback frontend: resolver AWB desde air-guides si el endpoint de receipts no lo trae
      const normalizeKey = (v: string | null | undefined) => String(v || '').trim().toUpperCase();
      let awbByFno = new Map<string, string>();
      try {
        const guidesRes = await fetch(`${API_URL}/api/china/air-guides?limit=5000&offset=0`, { headers });
        const guidesData = await guidesRes.json();
        const guides = Array.isArray(guidesData?.guides) ? guidesData.guides : [];
        for (const g of guides) {
          const fnoKey = normalizeKey(g?.receipt_fno);
          const awb = String(g?.international_tracking || '').trim();
          if (fnoKey && awb && !awbByFno.has(fnoKey)) {
            awbByFno.set(fnoKey, awb);
          }
        }
      } catch (e) {
        // noop: si falla este fallback, mantener comportamiento actual
      }

      const enrichedReceipts = filteredReceipts.map((r: ChinaReceipt) => {
        const fallbackAwb = awbByFno.get(normalizeKey(r.fno)) || null;
        return {
          ...r,
          awb_international: r.awb_international || r.international_tracking || fallbackAwb
        };
      });

      setReceipts(enrichedReceipts);

      // Cargar estadísticas
      const statsRes = await fetch(`${API_URL}/api/china/stats`, { headers });
      const statsData = await statsRes.json();
      setStats(statsData.stats || null);

    } catch (error) {
      console.error('Error cargando datos:', error);
      setSnackbar({ open: true, message: 'Error al cargar datos', severity: 'error' });
    } finally {
      setLoading(false);
    }
  }, [token, statusFilter, unassignedOnly]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Ver detalle de recepción
  const handleViewDetail = async (receipt: ChinaReceipt) => {
    try {
      const res = await fetch(`${API_URL}/api/china/receipts/${receipt.id}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();

      const packageAwb = Array.isArray(data?.packages)
        ? (data.packages.find((p: any) => p?.international_tracking)?.international_tracking || null)
        : null;

      const enrichedReceipt = data?.receipt
        ? {
            ...data.receipt,
            awb_international: data.receipt.awb_international || data.receipt.international_tracking || packageAwb
          }
        : data?.receipt;

      setDetailDialog({
        open: true,
        receipt: enrichedReceipt,
        packages: data.packages || []
      });
    } catch (error) {
      setSnackbar({ open: true, message: 'Error al cargar detalle', severity: 'error' });
    }
  };

  // Crear recepción manual
  const handleCreateReceipt = async () => {
    try {
      setSyncing(true);
      const res = await fetch(`${API_URL}/api/china/receipts`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          fno: createDialog.form.fno,
          shipping_mark: createDialog.form.shipping_mark,
          total_qty: parseInt(createDialog.form.total_qty) || 1,
          total_weight: parseFloat(createDialog.form.total_weight) || 0,
          total_cbm: parseFloat(createDialog.form.total_cbm) || 0,
          notes: createDialog.form.notes || 'Captura manual desde panel'
        })
      });
      const data = await res.json();

      if (data.success) {
        setSnackbar({ open: true, message: 'Recepción creada correctamente', severity: 'success' });
        setCreateDialog({ 
          open: false, 
          form: { fno: '', shipping_mark: '', total_qty: '1', total_weight: '', total_cbm: '', notes: '' } 
        });
        loadData();
      } else {
        throw new Error(data.error);
      }
    } catch (error: any) {
      setSnackbar({ open: true, message: error.message, severity: 'error' });
    } finally {
      setSyncing(false);
    }
  };

  // Actualizar estado de recepción
  const handleUpdateStatus = async () => {
    if (!updateStatusDialog.receipt) return;
    
    try {
      setSyncing(true);
      const res = await fetch(`${API_URL}/api/china/receipts/${updateStatusDialog.receipt.id}/status`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          status: updateStatusDialog.status || undefined,
          notes: updateStatusDialog.notes || undefined,
          internationalTracking: updateStatusDialog.internationalTracking || undefined
        })
      });
      const data = await res.json();

      if (data.success) {
        setSnackbar({ open: true, message: 'Estado actualizado', severity: 'success' });
        setUpdateStatusDialog({ open: false, receipt: null, status: '', notes: '', internationalTracking: '' });
        loadData();
      } else {
        throw new Error(data.error);
      }
    } catch (error: any) {
      setSnackbar({ open: true, message: error.message, severity: 'error' });
    } finally {
      setSyncing(false);
    }
  };

  // Rastrear guía en MJCustomer API (solo informativo, no guarda en BD)
  const handleTrackFNO = async () => {
    if (!trackDialog.fno.trim()) return;
    
    setTrackDialog(prev => ({ ...prev, loading: true, error: null, result: null }));
    
    try {
      // Usar endpoint /track que solo consulta sin insertar en BD
      const res = await fetch(`${API_URL}/api/china/track/${trackDialog.fno.trim()}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      
      if (data.success && (data.raw || data.tracking)) {
        // Aceptar ambos formatos:
        // 1) MoJie directo -> data.raw
        // 2) Fallback local BD -> data.tracking
        const normalizedResult = data.raw || {
          fno: data.tracking?.fno,
          shippingMark: data.tracking?.shippingMark,
          totalQty: data.tracking?.totalQty,
          totalWeight: data.tracking?.totalWeight,
          totalCbm: data.tracking?.totalCbm,
          file: data.tracking?.evidencias || [],
          data: Array.isArray(data.tracking?.paquetes)
            ? data.tracking.paquetes.map((p: any) => ({
                childNo: p.childNo,
                trajecotryName: p.status,
                weight: p.peso,
                proName: p.producto,
                customsBno: p.codigoAduanal,
                billNo: p.guiaInternacional,
              }))
            : [],
        };

        setTrackDialog(prev => ({ ...prev, loading: false, result: normalizedResult }));
      } else {
        const msg = data.error || 'No se encontró la guía en el sistema MoJie';
        const details = data.details ? ` — ${data.details}` : '';
        setTrackDialog(prev => ({ 
          ...prev, 
          loading: false, 
          error: msg + details
        }));
      }
    } catch (error: any) {
      setTrackDialog(prev => ({ 
        ...prev, 
        loading: false, 
        error: 'Error de conexión con el API' 
      }));
    }
  };

  // Asignar cliente
  const handleAssignClient = async () => {
    if (!assignDialog.receipt || !assignDialog.userId) return;
    
    try {
      const res = await fetch(`${API_URL}/api/china/receipts/${assignDialog.receipt.id}/assign`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ userId: parseInt(assignDialog.userId) })
      });
      const data = await res.json();

      if (data.success) {
        setSnackbar({ open: true, message: 'Cliente asignado correctamente', severity: 'success' });
        setAssignDialog({ open: false, receipt: null, userId: '' });
        loadData();
      } else {
        throw new Error(data.error);
      }
    } catch (error: any) {
      setSnackbar({ open: true, message: error.message, severity: 'error' });
    }
  };

  // Chip de estado con colores
  const getStatusChip = (status: string) => {
    const statusConfig: { [key: string]: { label: string; color: 'default' | 'warning' | 'info' | 'success' | 'primary' | 'error' } } = {
      'pending': { label: 'Pendiente', color: 'default' },
      'received_origin': { label: 'En Bodega (Escaneado)', color: 'warning' },
      'received_china': { label: 'Info Recibida', color: 'warning' },
      'in_transit_airport_wait': { label: 'En Aeropuerto', color: 'info' },
      'in_transit_loading': { label: 'En Proceso a Aeropuerto', color: 'info' },
      'in_transit_transfer': { label: 'En Tránsito Aéreo', color: 'info' },
      'in_transit': { label: 'En Tránsito', color: 'info' },
      'in_customs_gz': { label: 'En Proceso de Aduana', color: 'secondary' as any },
      'in_customs': { label: 'En Aduana', color: 'secondary' as any },
      'customs_cleared': { label: 'Liberado', color: 'success' },
      'in_cedis': { label: 'En CEDIS', color: 'primary' },
      'delivered': { label: 'Entregado', color: 'success' }
    };

    const config = statusConfig[status] || { label: status, color: 'default' };
    return <Chip size="small" label={config.label} color={config.color} />;
  };

  // Grupos de status para cards/filtros del dashboard
  const STATUS_GROUPS: Record<string, string[]> = {
    bodega_china: ['received_origin', 'received_china'],
    in_transit: ['in_transit', 'in_transit_airport_wait', 'in_transit_loading', 'in_transit_transfer'],
    customs: ['in_customs', 'in_customs_gz', 'customs_cleared'],
    delivered: ['delivered']
  };

  // Calcular estadísticas (suma de todos los status del grupo)
  const getStatusCount = (statusKey: string) => {
    if (!stats?.byStatus) return 0;
    const keys = STATUS_GROUPS[statusKey] || [statusKey];
    return stats.byStatus
      .filter(s => keys.includes(s.status))
      .reduce((acc, s) => acc + parseInt(s.count), 0);
  };

  const totalReceipts = stats?.byStatus?.reduce((acc, s) => acc + parseInt(s.count), 0) || 0;

  return (
    <Box sx={{ p: 3 }}>
      {/* Header */}
      <Box sx={{ display: 'flex', alignItems: 'center', mb: 3 }}>
        <IconButton onClick={onBack} sx={{ mr: 2 }}>
          <ArrowBackIcon />
        </IconButton>
        <FlightIcon sx={{ fontSize: 32, mr: 1, color: '#E53935' }} />
        <Typography variant="h5" fontWeight="bold">
          API China - TDI Aéreo
        </Typography>
        <Box sx={{ flexGrow: 1 }} />
        <Button
          variant="outlined"
          startIcon={<SearchIcon />}
          onClick={() => setTrackDialog({ open: true, fno: '', loading: false, error: null, result: null })}
          sx={{ mr: 1, borderColor: '#4CAF50', color: '#4CAF50' }}
        >
          Rastrear Guía
        </Button>
        <Button
          variant="outlined"
          startIcon={<InventoryIcon />}
          onClick={revisarPendientes}
          sx={{ mr: 1, borderColor: '#FB8C00', color: '#FB8C00' }}
        >
          Recuperar pendientes
        </Button>
        <Button
          variant="outlined"
          startIcon={syncing ? <CircularProgress size={20} /> : <SyncIcon />}
          onClick={async () => {
            await syncWithMoJie();
            await loadData();
          }}
          disabled={syncing || loading}
          sx={{ mr: 1, borderColor: '#E53935', color: '#E53935' }}
        >
          Sincronizar MoJie
        </Button>
        <Button
          variant="contained"
          startIcon={loading ? <CircularProgress size={20} /> : <RefreshIcon />}
          onClick={() => loadData()}
          disabled={syncing || loading}
          sx={{ bgcolor: '#E53935', '&:hover': { bgcolor: '#C62828' } }}
        >
          Actualizar
        </Button>
      </Box>

      {/* Stats Cards */}
      <Grid container spacing={2} sx={{ mb: 3 }}>
        <Grid size={{ xs: 6, md: 2 }}>
          <Card sx={{ bgcolor: 'warning.light' }}>
            <CardContent sx={{ textAlign: 'center', py: 2 }}>
              <WarehouseIcon sx={{ fontSize: 32, color: 'warning.dark' }} />
              <Typography variant="h4" fontWeight="bold">{getStatusCount('bodega_china')}</Typography>
              <Typography variant="body2">En Bodega China</Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 6, md: 2 }}>
          <Card sx={{ bgcolor: 'info.light' }}>
            <CardContent sx={{ textAlign: 'center', py: 2 }}>
              <FlightTakeoffIcon sx={{ fontSize: 32, color: 'info.dark' }} />
              <Typography variant="h4" fontWeight="bold">{getStatusCount('in_transit')}</Typography>
              <Typography variant="body2">En Tránsito</Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 6, md: 2 }}>
          <Card sx={{ bgcolor: '#FFF3E0' }}>
            <CardContent sx={{ textAlign: 'center', py: 2 }}>
              <AssignmentIndIcon sx={{ fontSize: 32, color: '#E65100' }} />
              <Typography variant="h4" fontWeight="bold" sx={{ color: '#E65100' }}>{getStatusCount('customs')}</Typography>
              <Typography variant="body2" sx={{ color: '#BF360C' }}>En Aduana</Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 6, md: 2 }}>
          <Card sx={{ bgcolor: 'success.light' }}>
            <CardContent sx={{ textAlign: 'center', py: 2 }}>
              <CheckCircleIcon sx={{ fontSize: 32, color: 'success.dark' }} />
              <Typography variant="h4" fontWeight="bold">{getStatusCount('delivered')}</Typography>
              <Typography variant="body2">Entregados</Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 6, md: 2 }}>
          <Card sx={{ bgcolor: 'error.light' }}>
            <CardContent sx={{ textAlign: 'center', py: 2 }}>
              <ErrorIcon sx={{ fontSize: 32, color: 'error.dark' }} />
              <Typography variant="h4" fontWeight="bold">{stats?.unassignedReceipts || 0}</Typography>
              <Typography variant="body2">Sin Asignar</Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 6, md: 2 }}>
          <Card>
            <CardContent sx={{ textAlign: 'center', py: 2 }}>
              <InventoryIcon sx={{ fontSize: 32, color: 'primary.main' }} />
              <Typography variant="h4" fontWeight="bold">{totalReceipts}</Typography>
              <Typography variant="body2">Total Recepciones</Typography>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      {/* Tabs */}
      <Tabs value={tabValue} onChange={(_, v) => setTabValue(v)} sx={{ mb: 2 }}>
        <Tab label="Recepciones China" icon={<FlightIcon />} iconPosition="start" />
        <Tab label={`Hoy: ${stats?.todayPackages || 0} cajas`} icon={<LocalShippingIcon />} iconPosition="start" />
      </Tabs>

      {syncing && <LinearProgress sx={{ mb: 2 }} />}

      {/* Tab: Recepciones */}
      {tabValue === 0 && (
        <>
          {/* Filtros - Fila 1: Vista general (grupos) */}
          <Box sx={{ mb: 1, display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
            <Typography variant="caption" sx={{ fontWeight: 'bold', color: 'text.secondary', mr: 1 }}>
              VISTA GENERAL:
            </Typography>
            <Chip
              label="Todas"
              color={!statusFilter && !unassignedOnly ? 'primary' : 'default'}
              onClick={() => { setStatusFilter(null); setUnassignedOnly(false); }}
            />
            <Chip
              label="Sin Asignar"
              color={unassignedOnly ? 'error' : 'default'}
              onClick={() => { setUnassignedOnly(!unassignedOnly); setStatusFilter(null); }}
            />
            <Chip
              label={`En Bodega China (${getStatusCount('bodega_china')})`}
              color={statusFilter === STATUS_GROUPS.bodega_china.join(',') ? 'warning' : 'default'}
              onClick={() => { setStatusFilter(STATUS_GROUPS.bodega_china.join(',')); setUnassignedOnly(false); }}
            />
            <Chip
              label={`En Tránsito (${getStatusCount('in_transit')})`}
              color={statusFilter === STATUS_GROUPS.in_transit.join(',') ? 'info' : 'default'}
              onClick={() => { setStatusFilter(STATUS_GROUPS.in_transit.join(',')); setUnassignedOnly(false); }}
            />
            <Chip
              label={`En Aduana (${getStatusCount('customs')})`}
              color={statusFilter === STATUS_GROUPS.customs.join(',') ? 'secondary' : 'default'}
              onClick={() => { setStatusFilter(STATUS_GROUPS.customs.join(',')); setUnassignedOnly(false); }}
            />
            <Chip
              label={`Entregados (${getStatusCount('delivered')})`}
              color={statusFilter === 'delivered' ? 'success' : 'default'}
              onClick={() => { setStatusFilter('delivered'); setUnassignedOnly(false); }}
            />
          </Box>

          {/* Filtros - Fila 2: Detalle por status exacto MoJie */}
          <Box sx={{ mb: 2, display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
            <Typography variant="caption" sx={{ fontWeight: 'bold', color: 'text.secondary', mr: 1 }}>
              DETALLE MOJIE:
            </Typography>
            {/* 1. Pendiente - Pedido reservado */}
            <Chip
              size="small"
              label={`1. Pendiente (${stats?.byStatus?.find(s => s.status === 'pending')?.count || 0})`}
              color={statusFilter === 'pending' ? 'default' : 'default'}
              variant={statusFilter === 'pending' ? 'filled' : 'outlined'}
              onClick={() => { setStatusFilter('pending'); setUnassignedOnly(false); }}
            />
            {/* 2. En Bodega Escaneado - Escaneado al almacén */}
            <Chip
              size="small"
              label={`2. En Bodega Escaneado (${stats?.byStatus?.find(s => s.status === 'received_origin')?.count || 0})`}
              color={statusFilter === 'received_origin' ? 'warning' : 'default'}
              variant={statusFilter === 'received_origin' ? 'filled' : 'outlined'}
              onClick={() => { setStatusFilter('received_origin'); setUnassignedOnly(false); }}
            />
            {/* 3. Info Recibida - Guía aérea recibida */}
            <Chip
              size="small"
              label={`3. Info Recibida (${stats?.byStatus?.find(s => s.status === 'received_china')?.count || 0})`}
              color={statusFilter === 'received_china' ? 'warning' : 'default'}
              variant={statusFilter === 'received_china' ? 'filled' : 'outlined'}
              onClick={() => { setStatusFilter('received_china'); setUnassignedOnly(false); }}
            />
            {/* 4. En Tránsito Aéreo - Organizando transferencia */}
            <Chip
              size="small"
              label={`4. En Tránsito Aéreo (${stats?.byStatus?.find(s => s.status === 'in_transit_transfer')?.count || 0})`}
              color={statusFilter === 'in_transit_transfer' ? 'info' : 'default'}
              variant={statusFilter === 'in_transit_transfer' ? 'filled' : 'outlined'}
              onClick={() => { setStatusFilter('in_transit_transfer'); setUnassignedOnly(false); }}
            />
            {/* 5. En Proceso a Aeropuerto - Mercancía cargada */}
            <Chip
              size="small"
              label={`5. En Proceso a Aeropuerto (${stats?.byStatus?.find(s => s.status === 'in_transit_loading')?.count || 0})`}
              color={statusFilter === 'in_transit_loading' ? 'info' : 'default'}
              variant={statusFilter === 'in_transit_loading' ? 'filled' : 'outlined'}
              onClick={() => { setStatusFilter('in_transit_loading'); setUnassignedOnly(false); }}
            />
            {/* 6. En Aeropuerto - Esperando vuelo */}
            <Chip
              size="small"
              label={`6. En Aeropuerto (${stats?.byStatus?.find(s => s.status === 'in_transit_airport_wait')?.count || 0})`}
              color={statusFilter === 'in_transit_airport_wait' ? 'info' : 'default'}
              variant={statusFilter === 'in_transit_airport_wait' ? 'filled' : 'outlined'}
              onClick={() => { setStatusFilter('in_transit_airport_wait'); setUnassignedOnly(false); }}
            />
            {/* 7. En Proceso de Aduana */}
            <Chip
              size="small"
              label={`7. En Proceso de Aduana (${stats?.byStatus?.find(s => s.status === 'in_customs_gz')?.count || 0})`}
              color={statusFilter === 'in_customs_gz' ? 'secondary' : 'default'}
              variant={statusFilter === 'in_customs_gz' ? 'filled' : 'outlined'}
              onClick={() => { setStatusFilter('in_customs_gz'); setUnassignedOnly(false); }}
            />
            {/* 8. Entregado */}
            <Chip
              size="small"
              label={`8. Entregado (${stats?.byStatus?.find(s => s.status === 'delivered')?.count || 0})`}
              color={statusFilter === 'delivered' ? 'success' : 'default'}
              variant={statusFilter === 'delivered' ? 'filled' : 'outlined'}
              onClick={() => { setStatusFilter('delivered'); setUnassignedOnly(false); }}
            />
          </Box>

          {/* Buscador por cliente (nombre, box, shipping mark, FNO, AWB) */}
          <Box sx={{ mb: 2 }}>
            <TextField
              size="small"
              fullWidth
              placeholder="Buscar por número de cliente, nombre, FNO, AWB o shipping mark..."
              value={clientSearch}
              onChange={(e) => setClientSearch(e.target.value)}
              InputProps={{
                startAdornment: <SearchIcon fontSize="small" sx={{ mr: 1, color: 'text.secondary' }} />,
              }}
            />
          </Box>

          <TableContainer component={Paper}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Fecha</TableCell>
                  <TableCell>FNO</TableCell>
                  <TableCell>Cliente</TableCell>
                  <TableCell align="center">Cajas</TableCell>
                  <TableCell align="right">Peso (kg)</TableCell>
                  <TableCell align="right">CBM</TableCell>
                  <TableCell>Guía Aérea</TableCell>
                  <TableCell>Tipo</TableCell>
                  <TableCell>Estado</TableCell>
                  <TableCell align="center">Acciones</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={10} align="center" sx={{ py: 4 }}>
                      <CircularProgress />
                    </TableCell>
                  </TableRow>
                ) : receipts.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={10} align="center" sx={{ py: 4 }}>
                      <Typography color="text.secondary">No hay recepciones</Typography>
                    </TableCell>
                  </TableRow>
                ) : (
                  (() => {
                    const q = clientSearch.trim().toLowerCase();
                    // También buscar sin sufijo de caja "-001", "-002", etc.
                    const qBase = q.replace(/-\d{1,4}$/, '');
                    const filtered = q
                      ? receipts.filter((r) => {
                          const hay = [
                            r.client_box_id,
                            r.client_name,
                            r.shipping_mark,
                            r.fno,
                            r.awb_international,
                            r.international_tracking,
                          ]
                            .map((v) => String(v || '').toLowerCase())
                            .join(' | ');
                          return hay.includes(q) || (qBase !== q && hay.includes(qBase));
                        })
                      : receipts;
                    if (filtered.length === 0) {
                      return (
                        <TableRow>
                          <TableCell colSpan={10} align="center" sx={{ py: 4 }}>
                            <Typography color="text.secondary">Sin resultados para “{clientSearch}”</Typography>
                          </TableCell>
                        </TableRow>
                      );
                    }
                    return filtered.map((receipt) => (
                    <TableRow key={receipt.id} hover>
                      <TableCell>
                        {receipt.created_at ? (
                          <>
                            <Typography fontSize="0.8rem" fontWeight="medium">
                              {new Date(receipt.created_at).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: '2-digit' })}
                            </Typography>
                            <Typography variant="caption" color="text.secondary">
                              {new Date(receipt.created_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}
                            </Typography>
                          </>
                        ) : (
                          <Typography variant="caption" color="text.secondary">—</Typography>
                        )}
                      </TableCell>
                      <TableCell>
                        <Typography fontWeight="bold" fontSize="0.85rem">{receipt.fno}</Typography>
                        <Typography variant="caption" color="text.secondary">
                          {receipt.shipping_mark}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        {receipt.client_name ? (
                          <>
                            <Typography fontSize="0.85rem">{receipt.client_name}</Typography>
                            <Typography variant="caption" color="text.secondary">
                              {receipt.client_box_id}
                            </Typography>
                          </>
                        ) : (
                          <Chip size="small" label="Sin asignar" color="error" variant="outlined" />
                        )}
                      </TableCell>
                      <TableCell align="center">
                        <Typography fontWeight="bold">{receipt.total_qty}</Typography>
                      </TableCell>
                      <TableCell align="right">{Number(receipt.total_weight || 0).toFixed(2)}</TableCell>
                      <TableCell align="right">{Number(receipt.total_cbm || 0).toFixed(4)}</TableCell>
                      <TableCell>
                        {(receipt.awb_international || receipt.international_tracking) ? (
                          <Chip size="small" label={receipt.awb_international || receipt.international_tracking} variant="outlined" />
                        ) : (
                          <Typography fontSize="0.75rem" color="text.secondary">Pendiente</Typography>
                        )}
                      </TableCell>
                      <TableCell>
                        {(() => {
                          const tipos = tipoTarifaChips(receipt.air_tariff_types);
                          return tipos.length > 0 ? (
                            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                              {tipos.map((t) => (
                                <Chip
                                  key={t.code}
                                  size="small"
                                  label={t.label}
                                  color={t.code === 'L' ? 'primary' : t.code === 'G' ? 'default' : 'warning'}
                                  variant="outlined"
                                />
                              ))}
                            </Box>
                          ) : (
                            <Typography fontSize="0.75rem" color="text.secondary">—</Typography>
                          );
                        })()}
                      </TableCell>
                      <TableCell>{getStatusChip(receipt.status)}</TableCell>
                      <TableCell align="center">
                        <Tooltip title="Ver detalle">
                          <IconButton size="small" onClick={() => handleViewDetail(receipt)}>
                            <VisibilityIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        {!receipt.user_id && (
                          <Tooltip title="Asignar cliente">
                            <IconButton
                              size="small"
                              color="error"
                              onClick={() => setAssignDialog({ open: true, receipt, userId: '' })}
                            >
                              <PersonSearchIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                        <Tooltip title="Actualizar estado">
                          <IconButton 
                            size="small" 
                            color="primary"
                            onClick={() => setUpdateStatusDialog({ 
                              open: true, 
                              receipt, 
                              status: receipt.status, 
                              notes: receipt.notes || '',
                              internationalTracking: receipt.awb_international || receipt.international_tracking || ''
                            })}
                          >
                            <SyncIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  ));
                  })()
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </>
      )}

      {/* Tab: Información del día */}
      {tabValue === 1 && (
        <Paper sx={{ p: 3 }}>
          <Typography variant="h6" gutterBottom>
            Resumen del Día
          </Typography>
          <Grid container spacing={3}>
            <Grid size={{ xs: 12, md: 4 }}>
              <Card variant="outlined">
                <CardContent>
                  <Typography color="text.secondary">Cajas recibidas hoy</Typography>
                  <Typography variant="h3" fontWeight="bold" color="primary">
                    {stats?.todayPackages || 0}
                  </Typography>
                </CardContent>
              </Card>
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <Card variant="outlined">
                <CardContent>
                  <Typography color="text.secondary">Recepciones sin asignar</Typography>
                  <Typography variant="h3" fontWeight="bold" color="error">
                    {stats?.unassignedReceipts || 0}
                  </Typography>
                </CardContent>
              </Card>
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <Card variant="outlined">
                <CardContent>
                  <Typography color="text.secondary">Pendientes de guía aérea</Typography>
                  <Typography variant="h3" fontWeight="bold" color="warning.main">
                    {stats?.pendingBillNo || 0}
                  </Typography>
                </CardContent>
              </Card>
            </Grid>
          </Grid>
        </Paper>
      )}

      {/* Dialog: Detalle de Recepción */}
      <Dialog 
        open={detailDialog.open} 
        onClose={() => setDetailDialog({ open: false, receipt: null, packages: [] })} 
        maxWidth="md" 
        fullWidth
      >
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <FlightIcon color="primary" />
          Detalle de Recepción: {detailDialog.receipt?.fno}
        </DialogTitle>
        <DialogContent>
          {detailDialog.receipt && (
            <>
              <Grid container spacing={2} sx={{ mb: 3 }}>
                <Grid size={{ xs: 12, md: 6 }}>
                  <Paper sx={{ p: 2 }}>
                    <Typography variant="subtitle2" color="text.secondary">Información General</Typography>
                    <Divider sx={{ my: 1 }} />
                    <Typography><b>FNO:</b> {detailDialog.receipt.fno}</Typography>
                    <Typography><b>Shipping Mark:</b> {detailDialog.receipt.shipping_mark}</Typography>
                    <Typography><b>Total Cajas:</b> {detailDialog.receipt.total_qty}</Typography>
                    <Typography><b>Peso Total:</b> {Number(detailDialog.receipt.total_weight || 0).toFixed(2)} kg</Typography>
                    <Typography><b>CBM Total:</b> {Number(detailDialog.receipt.total_cbm || 0).toFixed(4)}</Typography>
                    <Typography><b>Guía Aérea:</b> {detailDialog.receipt.awb_international || detailDialog.receipt.international_tracking || 'Pendiente'}</Typography>
                  </Paper>
                </Grid>
                <Grid size={{ xs: 12, md: 6 }}>
                  <Paper sx={{ p: 2 }}>
                    <Typography variant="subtitle2" color="text.secondary">Cliente</Typography>
                    <Divider sx={{ my: 1 }} />
                    {detailDialog.receipt.client_name ? (
                      <>
                        <Typography><b>Nombre:</b> {detailDialog.receipt.client_name}</Typography>
                        <Typography><b>Box ID:</b> {detailDialog.receipt.client_box_id}</Typography>
                        <Typography><b>Email:</b> {detailDialog.receipt.client_email}</Typography>
                      </>
                    ) : (
                      <Alert severity="warning" sx={{ mt: 1 }}>
                        Cliente no asignado
                      </Alert>
                    )}
                    <Divider sx={{ my: 2 }} />
                    <Typography variant="subtitle2" color="text.secondary">Estado Actual</Typography>
                    <Box sx={{ mt: 1 }}>
                      {getStatusChip(detailDialog.receipt.status)}
                    </Box>
                  </Paper>
                </Grid>
              </Grid>

              {detailDialog.receipt.evidence_urls && detailDialog.receipt.evidence_urls.length > 0 && (
                <Box sx={{ mb: 3 }}>
                  <Typography variant="subtitle2" gutterBottom>Evidencias ({detailDialog.receipt.evidence_urls.length})</Typography>
                  <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    {detailDialog.receipt.evidence_urls.map((url, idx) => (
                      <Box 
                        key={idx}
                        component="img"
                        src={url}
                        sx={{ width: 100, height: 100, objectFit: 'cover', borderRadius: 1, cursor: 'pointer' }}
                        onClick={() => window.open(url, '_blank')}
                      />
                    ))}
                  </Box>
                </Box>
              )}

              <Typography variant="h6" sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
                <InventoryIcon color="primary" />
                Cajas ({detailDialog.packages.length})
              </Typography>
              
              <Paper sx={{ maxHeight: 300, overflow: 'auto' }}>
                {detailDialog.packages.length === 0 ? (
                  <Box sx={{ p: 3, textAlign: 'center' }}>
                    <Typography color="text.secondary">No hay cajas registradas</Typography>
                  </Box>
                ) : (
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>ID Caja</TableCell>
                        <TableCell>Descripción</TableCell>
                        <TableCell>Dimensiones</TableCell>
                        <TableCell align="right">Peso</TableCell>
                        <TableCell align="right">CBM</TableCell>
                        <TableCell>Estado</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {detailDialog.packages.map((pkg) => (
                        <TableRow key={pkg.id}>
                          <TableCell>
                            <Typography fontSize="0.8rem" fontWeight="bold">{pkg.child_no}</Typography>
                            <Typography variant="caption" color="text.secondary">{pkg.tracking_internal}</Typography>
                          </TableCell>
                          <TableCell>{pkg.pro_name || '-'}</TableCell>
                          <TableCell>{pkg.dimensions || '-'}</TableCell>
                          <TableCell align="right">{Number(pkg.weight || 0).toFixed(2)} kg</TableCell>
                          <TableCell align="right">{Number(pkg.single_cbm || 0).toFixed(4)}</TableCell>
                          <TableCell>{getStatusChip(pkg.status)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </Paper>
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDetailDialog({ open: false, receipt: null, packages: [] })}>
            Cerrar
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog: Nueva Recepción */}
      <Dialog 
        open={createDialog.open} 
        onClose={() => setCreateDialog({ ...createDialog, open: false })}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <AddIcon color="primary" />
            Nueva Recepción Manual
          </Box>
        </DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 2 }}>
            <TextField
              label="FNO (ID de envío)"
              value={createDialog.form.fno}
              onChange={(e) => setCreateDialog({ 
                ...createDialog, 
                form: { ...createDialog.form, fno: e.target.value.toUpperCase() } 
              })}
              placeholder="AIR2609001234"
              fullWidth
              required
            />
            <TextField
              label="Shipping Mark (Box ID)"
              value={createDialog.form.shipping_mark}
              onChange={(e) => setCreateDialog({ 
                ...createDialog, 
                form: { ...createDialog.form, shipping_mark: e.target.value.toUpperCase() } 
              })}
              placeholder="S3019"
              fullWidth
              required
            />
            <Grid container spacing={2}>
              <Grid size={{ xs: 4 }}>
                <TextField
                  label="Cantidad Cajas"
                  type="number"
                  value={createDialog.form.total_qty}
                  onChange={(e) => setCreateDialog({ 
                    ...createDialog, 
                    form: { ...createDialog.form, total_qty: e.target.value } 
                  })}
                  fullWidth
                />
              </Grid>
              <Grid size={{ xs: 4 }}>
                <TextField
                  label="Peso (kg)"
                  type="number"
                  value={createDialog.form.total_weight}
                  onChange={(e) => setCreateDialog({ 
                    ...createDialog, 
                    form: { ...createDialog.form, total_weight: e.target.value } 
                  })}
                  fullWidth
                />
              </Grid>
              <Grid size={{ xs: 4 }}>
                <TextField
                  label="CBM"
                  type="number"
                  value={createDialog.form.total_cbm}
                  onChange={(e) => setCreateDialog({ 
                    ...createDialog, 
                    form: { ...createDialog.form, total_cbm: e.target.value } 
                  })}
                  fullWidth
                />
              </Grid>
            </Grid>
            <TextField
              label="Notas"
              value={createDialog.form.notes}
              onChange={(e) => setCreateDialog({ 
                ...createDialog, 
                form: { ...createDialog.form, notes: e.target.value } 
              })}
              multiline
              rows={2}
              fullWidth
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCreateDialog({ ...createDialog, open: false })}>Cancelar</Button>
          <Button 
            variant="contained" 
            onClick={handleCreateReceipt}
            disabled={!createDialog.form.fno || !createDialog.form.shipping_mark || syncing}
            sx={{ bgcolor: '#E53935' }}
          >
            {syncing ? <CircularProgress size={20} /> : 'Crear Recepción'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog: Actualizar Estado */}
      <Dialog 
        open={updateStatusDialog.open} 
        onClose={() => setUpdateStatusDialog({ open: false, receipt: null, status: '', notes: '', internationalTracking: '' })}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Actualizar Estado de Recepción</DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 2 }}>
            <Typography variant="body2">
              FNO: <b>{updateStatusDialog.receipt?.fno}</b>
            </Typography>
            <FormControl fullWidth>
              <InputLabel>Estado</InputLabel>
              <Select
                value={updateStatusDialog.status}
                onChange={(e) => setUpdateStatusDialog({ ...updateStatusDialog, status: e.target.value })}
                label="Estado"
              >
                <MenuItem value="received_origin">Recibido China</MenuItem>
                <MenuItem value="in_transit">En Tránsito Aéreo</MenuItem>
                <MenuItem value="in_customs">En Aduana</MenuItem>
                <MenuItem value="customs_cleared">Liberado</MenuItem>
                <MenuItem value="in_cedis">En CEDIS</MenuItem>
                <MenuItem value="delivered">Entregado</MenuItem>
              </Select>
            </FormControl>
            <TextField
              label="Guía Aérea Internacional"
              value={updateStatusDialog.internationalTracking}
              onChange={(e) => setUpdateStatusDialog({ 
                ...updateStatusDialog, 
                internationalTracking: e.target.value 
              })}
              placeholder="176-12345678"
              fullWidth
            />
            <TextField
              label="Notas"
              value={updateStatusDialog.notes}
              onChange={(e) => setUpdateStatusDialog({ ...updateStatusDialog, notes: e.target.value })}
              multiline
              rows={2}
              fullWidth
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setUpdateStatusDialog({ open: false, receipt: null, status: '', notes: '', internationalTracking: '' })}>
            Cancelar
          </Button>
          <Button variant="contained" onClick={handleUpdateStatus} disabled={syncing}>
            {syncing ? <CircularProgress size={20} /> : 'Actualizar'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog: Asignar Cliente */}
      <Dialog 
        open={assignDialog.open} 
        onClose={() => setAssignDialog({ open: false, receipt: null, userId: '' })}
      >
        <DialogTitle>Asignar Cliente a Recepción</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 2 }}>
            FNO: <b>{assignDialog.receipt?.fno}</b>
          </Typography>
          <TextField
            label="ID del Usuario"
            value={assignDialog.userId}
            onChange={(e) => setAssignDialog({ ...assignDialog, userId: e.target.value })}
            fullWidth
            type="number"
            placeholder="Ej: 1"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAssignDialog({ open: false, receipt: null, userId: '' })}>Cancelar</Button>
          <Button variant="contained" onClick={handleAssignClient}>Asignar</Button>
        </DialogActions>
      </Dialog>

      {/* Dialog: Rastrear Guía MJCustomer */}
      <Dialog 
        open={trackDialog.open} 
        onClose={() => setTrackDialog({ open: false, fno: '', loading: false, error: null, result: null })}
        maxWidth="md"
        fullWidth
      >
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <SearchIcon color="success" />
          Rastrear Guía en MoJie (China)
        </DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', gap: 2, mt: 2, mb: 3 }}>
            <TextField
              label="FNO (Folio de envío)"
              value={trackDialog.fno}
              onChange={(e) => setTrackDialog(prev => ({ ...prev, fno: e.target.value.toUpperCase() }))}
              placeholder="Ej: AIR2609096hyXgs (el sistema es flexible con mayúsculas)"
              fullWidth
              onKeyPress={(e) => e.key === 'Enter' && handleTrackFNO()}
              autoFocus
            />
            <Button
              variant="contained"
              onClick={handleTrackFNO}
              disabled={trackDialog.loading || !trackDialog.fno.trim()}
              sx={{ bgcolor: '#4CAF50', minWidth: 120 }}
            >
              {trackDialog.loading ? <CircularProgress size={24} color="inherit" /> : 'Buscar'}
            </Button>
          </Box>

          {trackDialog.error && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {trackDialog.error}
            </Alert>
          )}

          {trackDialog.result && (
            <Box>
              {/* Información General */}
              <Paper sx={{ p: 2, mb: 2, bgcolor: 'success.light' }}>
                <Grid container spacing={2}>
                  <Grid size={{ xs: 12, md: 6 }}>
                    <Typography variant="subtitle2" color="text.secondary">FNO</Typography>
                    <Typography variant="h6" fontWeight="bold">{trackDialog.result.fno}</Typography>
                  </Grid>
                  <Grid size={{ xs: 6, md: 3 }}>
                    <Typography variant="subtitle2" color="text.secondary">Shipping Mark</Typography>
                    <Typography fontWeight="bold">{trackDialog.result.shippingMark}</Typography>
                  </Grid>
                  <Grid size={{ xs: 6, md: 3 }}>
                    <Typography variant="subtitle2" color="text.secondary">Estado</Typography>
                    <Chip 
                      label={trackDialog.result.trajecotryName || trackDialog.result.trajectoryName || 'En proceso'} 
                      color="primary" 
                      size="small" 
                    />
                  </Grid>
                </Grid>
              </Paper>

              {/* Estadísticas */}
              <Grid container spacing={2} sx={{ mb: 2 }}>
                <Grid size={{ xs: 6, md: 3 }}>
                  <Card variant="outlined">
                    <CardContent sx={{ textAlign: 'center', py: 1 }}>
                      <Typography variant="h4" fontWeight="bold" color="primary">
                        {trackDialog.result.totalQty || 0}
                      </Typography>
                      <Typography variant="caption">Cajas</Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 6, md: 3 }}>
                  <Card variant="outlined">
                    <CardContent sx={{ textAlign: 'center', py: 1 }}>
                      <Typography variant="h4" fontWeight="bold" color="info.main">
                        {Number(trackDialog.result.totalWeight || 0).toFixed(2)}
                      </Typography>
                      <Typography variant="caption">Peso (kg)</Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 6, md: 3 }}>
                  <Card variant="outlined">
                    <CardContent sx={{ textAlign: 'center', py: 1 }}>
                      <Typography variant="h4" fontWeight="bold" color="warning.main">
                        {Number(trackDialog.result.totalCbm || 0).toFixed(4)}
                      </Typography>
                      <Typography variant="caption">CBM</Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 6, md: 3 }}>
                  <Card variant="outlined">
                    <CardContent sx={{ textAlign: 'center', py: 1 }}>
                      <Typography variant="h6" fontWeight="bold">
                        {trackDialog.result.billNo || trackDialog.result.customsBno || '-'}
                      </Typography>
                      <Typography variant="caption">Guía Aérea</Typography>
                    </CardContent>
                  </Card>
                </Grid>
              </Grid>

              {/* Fotos/Evidencias */}
              {(() => {
                // Parsear file si viene como string JSON
                let fileArray: string[] = [];
                if (trackDialog.result.file) {
                  if (Array.isArray(trackDialog.result.file)) {
                    fileArray = trackDialog.result.file;
                  } else if (typeof trackDialog.result.file === 'string') {
                    try {
                      const parsed = JSON.parse(trackDialog.result.file);
                      fileArray = Array.isArray(parsed) ? parsed : [trackDialog.result.file];
                    } catch {
                      fileArray = [trackDialog.result.file];
                    }
                  }
                }
                return fileArray.length > 0 ? (
                <Box sx={{ mb: 2 }}>
                  <Button
                    variant="outlined"
                    color="primary"
                    startIcon={<ImageIcon />}
                    onClick={() => window.open(fileArray[0], '_blank')}
                  >
                    Ver Foto del Producto ({fileArray.length})
                  </Button>
                </Box>
                ) : null;
              })()}

              {/* Detalle de Cajas */}
              {trackDialog.result.data && trackDialog.result.data.length > 0 && (
                <Box>
                  <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                    <InventoryIcon color="primary" />
                    Detalle de Cajas ({trackDialog.result.data.length})
                  </Typography>
                  <Paper sx={{ maxHeight: 300, overflow: 'auto' }}>
                    <Table size="small">
                      <TableHead sx={{ bgcolor: 'grey.100' }}>
                        <TableRow>
                          <TableCell>Child No</TableCell>
                          <TableCell>Producto</TableCell>
                          <TableCell align="right">Peso</TableCell>
                          <TableCell>Dimensiones</TableCell>
                          <TableCell>Código Aduanal</TableCell>
                          <TableCell>Estado</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {trackDialog.result.data.map((pkg: any, idx: number) => (
                          <TableRow key={idx} hover>
                            <TableCell>
                              <Typography fontSize="0.8rem" fontWeight="bold" fontFamily="monospace">
                                {pkg.childNo}
                              </Typography>
                            </TableCell>
                            <TableCell>
                              <Typography fontSize="0.85rem">{pkg.proName || '-'}</Typography>
                            </TableCell>
                            <TableCell align="right">
                              {Number(pkg.weight || 0).toFixed(2)} kg
                            </TableCell>
                            <TableCell>
                              {pkg.long && pkg.width && pkg.height 
                                ? `${pkg.long}x${pkg.width}x${pkg.height} cm`
                                : '-'
                              }
                            </TableCell>
                            <TableCell>
                              <Chip label={pkg.customsBno || '-'} size="small" variant="outlined" />
                            </TableCell>
                            <TableCell>
                              <Chip 
                                label={pkg.trajecotryName || pkg.trajectoryName || 'En proceso'} 
                                size="small" 
                                color="info" 
                              />
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </Paper>
                </Box>
              )}
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTrackDialog({ open: false, fno: '', loading: false, error: null, result: null })}>
            Cerrar
          </Button>
        </DialogActions>
      </Dialog>

      {/* Snackbar */}
      {/* Guías que el sistema chino empujó y no entraron */}
      <Dialog open={recuperar.open} onClose={() => { if (!recuperar.cargando) { setRecuperar((p) => ({ ...p, open: false })); loadData(); } }} maxWidth="sm" fullWidth>
        <DialogTitle>Guías pendientes de entrar</DialogTitle>
        <DialogContent>
          {recuperar.cargando && <LinearProgress sx={{ mb: 2 }} />}
          {recuperar.hecho ? (
            <Alert severity={recuperar.hecho.fallaron > 0 ? 'warning' : 'success'}>
              Entraron {recuperar.hecho.entraron} guía(s)
              {recuperar.hecho.fallaron > 0 ? `, ${recuperar.hecho.fallaron} siguen fuera` : ''}.
            </Alert>
          ) : recuperar.porEntrar === null ? (
            <Typography variant="body2">Revisando…</Typography>
          ) : recuperar.porEntrar === 0 ? (
            <Alert severity="success">No hay guías pendientes: todo lo que China empujó está en el sistema.</Alert>
          ) : (
            <>
              <Alert severity="warning" sx={{ mb: 2 }}>
                {recuperar.porEntrar} guía(s) que China empujó no entraron y siguen fuera del sistema.
              </Alert>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Al recuperarlas se crean sus cajas con el precio de la tarifa del día en que se
                recibieron en China, no la de hoy. El cliente las verá en cuanto entren.
              </Typography>
              <Box sx={{ maxHeight: 180, overflowY: 'auto', fontFamily: 'monospace', fontSize: 12 }}>
                {recuperar.fnos.join(', ')}
              </Box>
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setRecuperar((p) => ({ ...p, open: false })); loadData(); }} disabled={recuperar.cargando}>
            Cerrar
          </Button>
          {!recuperar.hecho && !!recuperar.porEntrar && (
            <Button variant="contained" color="warning" onClick={correrRecuperacion} disabled={recuperar.cargando}>
              Recuperar {recuperar.porEntrar}
            </Button>
          )}
        </DialogActions>
      </Dialog>

      <Snackbar
        open={snackbar.open}
        autoHideDuration={5000}
        onClose={() => setSnackbar({ ...snackbar, open: false })}
      >
        <Alert severity={snackbar.severity} onClose={() => setSnackbar({ ...snackbar, open: false })}>
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default AirApiPage;
