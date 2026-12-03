import { useState, useEffect, useCallback } from 'react';
import CrearPinSupervisor from '../components/CrearPinSupervisor';
import {
  Box,
  Typography,
  Paper,
  TextField,
  Button,
  Tabs,
  Tab,
  Table,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
  IconButton,
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  InputAdornment,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Alert,
  CircularProgress,
  Tooltip,
  Card,
  CardContent,
  Divider,
  Stack,
  ToggleButtonGroup,
  ToggleButton,
  Snackbar,
  Checkbox,
  FormControlLabel,
  Autocomplete,
} from '@mui/material';
import Grid from '@mui/material/Grid';
import SearchIcon from '@mui/icons-material/Search';
import AddIcon from '@mui/icons-material/Add';
import RemoveIcon from '@mui/icons-material/Remove';
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import GavelIcon from '@mui/icons-material/Gavel';
import ReportProblemIcon from '@mui/icons-material/ReportProblem';
import DrawIcon from '@mui/icons-material/Draw';
import RefreshIcon from '@mui/icons-material/Refresh';
import PersonIcon from '@mui/icons-material/Person';
import HistoryIcon from '@mui/icons-material/History';
import EditIcon from '@mui/icons-material/Edit';
import LocalShippingIcon from '@mui/icons-material/LocalShipping';
import VerifiedIcon from '@mui/icons-material/Verified';
import UndoIcon from '@mui/icons-material/Undo';
import LocationOnIcon from '@mui/icons-material/LocationOn';
import CloseIcon from '@mui/icons-material/Close';
import InfoIcon from '@mui/icons-material/Info';
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet';
import ReceiptIcon from '@mui/icons-material/Receipt';
import api from '../services/api';
import DhlImportTaxPage from './DhlImportTaxPage';
import QuejasPanel from './QuejasPanel';
import CastigoPanel from './CastigoPanel';
// Se reutiliza el mismo panel del módulo XPay en vez de duplicarlo: es
// autocontenido (trae sus datos y guarda contra los endpoints de admin), así
// que capturar el override desde aquí o desde allá deja el mismo registro.
import EntangledUserServicePricingCard from '../components/EntangledUserServicePricingCard';
import PercentIcon from '@mui/icons-material/Percent';
import CargosExtraPanel from './CargosExtraPanel';
import PaidIcon from '@mui/icons-material/Paid';

// Interfaces
interface Ajuste {
  id: number;
  guia_tracking: string;
  servicio: string;
  tipo: 'cargo_extra' | 'descuento';
  monto: number;
  moneda?: string;
  concepto: string;
  notas: string;
  fecha_registro: string;
  autorizado_por: number;
}

interface CarteraItem {
  id: number;
  source_type: string;
  guia_tracking: string;
  servicio: string;
  cliente_id: number;
  cliente_nombre: string;
  cliente_email: string;
  cliente_telefono: string;
  cliente_box: string;
  dias_en_almacen: number;
  saldo_deudor: number;
  saldo_pendiente: number;
  costo_base: number;
  payment_status: string;
  semaforo: 'verde' | 'amarillo' | 'rojo';
  estatus_cobranza: string;
  descripcion: string;
}

interface DashboardData {
  porServicio: { servicio: string; total_guias: number; total_deuda: number }[];
  porSemaforo: { verde: { total: number; deuda: number }; amarillo: { total: number; deuda: number }; rojo: { total: number; deuda: number } };
  guiasCriticas: any[];
  totalDeuda: number;
  totalGuias: number;
}

interface ResumenFinanciero {
  guia: any;
  cliente: {
    id: number;
    nombre: string;
    email: string;
    telefono: string;
    casillero: string;
  };
  deliveryAddress?: {
    full_address?: string;
    contact_name?: string;
    contact_phone?: string;
  };
  ajustes: Ajuste[];
  resumen: {
    costo_base: number;
    cargos_extra: number;
    descuentos: number;
    monto_pagado: number;
    saldo_pendiente: number;
    total_a_pagar: number;
  };
}

const SERVICIOS = [
  { value: 'POBOX_USA', label: 'PO Box USA' },
  { value: 'DHL_MTY', label: 'DHL Express' },
  { value: 'AIR_CHN_MX', label: 'AIR China' },
  { value: 'FCL', label: 'FCL (Contenedor)' },
  { value: 'LCL_CHN', label: 'LCL China' },
  { value: 'MARITIMO', label: 'LOG Marítimo' },
  { value: 'LOGS_NAC', label: 'Nacional' },
];

// Mapa de códigos de servicio → label amigable
const SERVICE_LABELS: Record<string, string> = {
  'POBOX_USA': 'PO Box USA',
  'DHL_MTY': 'DHL Express',
  'AA_DHL': 'DHL Express',
  'AIR_CHN_MX': 'AIR China',
  'AIR_CHN': 'AIR China',
  'FCL': 'FCL (Contenedor)',
  'LCL_CHN': 'LCL China',
  'SEA_CHN_MX': 'Marítimo China',
  'MARITIMO': 'LOG Marítimo',
  'LOGS_NAC': 'Nacional',
};

const ESTATUS_LABELS: Record<string, { label: string; color: 'default' | 'warning' | 'error' | 'success' | 'info' }> = {
  al_corriente: { label: 'Al Corriente', color: 'success' },
  cobranza_agresiva: { label: 'Cobranza Agresiva', color: 'warning' },
  pre_abandono: { label: 'Pre-Abandono', color: 'error' },
  abandono_aplicado: { label: 'Abandono Aplicado', color: 'default' },
  multa_generada: { label: 'Multa Generada', color: 'error' },
  pagado: { label: 'Pagado', color: 'success' },
};

export default function CarteraVencidaPage() {
  const [tab, setTab] = useState(0);

  // Los porcentajes de XPay son de dirección para arriba (los endpoints exigen
  // ese nivel). Se oculta la pestaña a quien no puede usarla, en vez de dejar
  // que la abra y se tope con un 403.
  // Quién ve la pestaña de Porcentaje XPAY.
  //
  // Además de dirección, Servicio a Cliente: Angel escala esas peticiones a
  // Ricardo Méndez y él es quien las captura (tarea 356). No hace falta filtrar
  // más aquí porque para ABRIR esta pantalla ya se necesita el panel
  // `cs_cartera`, que hoy tienen tres personas; el backend valida ese mismo
  // permiso, así que la pestaña y el endpoint dicen lo mismo.
  const puedeVerPorcentajesXpay = (() => {
    try {
      const rol = String(JSON.parse(localStorage.getItem('user') || '{}').role || '').toLowerCase();
      return ['director', 'admin', 'super_admin', 'customer_service'].includes(rol);
    } catch { return false; }
  })();
  const [loading, setLoading] = useState(false);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [guias, setGuias] = useState<CarteraItem[]>([]);
  
  // Búsqueda
  const [searchTracking, setSearchTracking] = useState('');
  const [searchServicio, setSearchServicio] = useState('all');
  const [searchEstatus, setSearchEstatus] = useState('all');
  
  // Detalle de guía
  const [selectedGuia, setSelectedGuia] = useState<{ tracking: string; servicio: string } | null>(null);
  const [resumenGuia, setResumenGuia] = useState<ResumenFinanciero | null>(null);
  const [loadingResumen, setLoadingResumen] = useState(false);
  // Cambiar tipo de producto DHL desde el detalle (requiere PIN de supervisor)
  const [ptOpen, setPtOpen] = useState(false);
  const [ptValue, setPtValue] = useState<'standard' | 'high_value' | 'medical'>('standard');
  const [ptPin, setPtPin] = useState('');
  const [ptCrearPin, setPtCrearPin] = useState(false);
  const [ptLoading, setPtLoading] = useState(false);
  const [ptHistory, setPtHistory] = useState<any[]>([]);

  const loadPtHistory = async (shipmentId: number) => {
    try {
      const r = await api.get('/admin/dhl/product-type-history', { params: { shipmentId } });
      setPtHistory(r.data?.history || []);
    } catch { setPtHistory([]); }
  };

  const handleChangeProductType = async () => {
    const gid = resumenGuia?.guia?.id;
    if (!gid) return;
    if (!ptPin.trim()) { setSnackbar({ open: true, message: 'Ingresa el PIN de supervisor', severity: 'error' }); return; }
    setPtLoading(true);
    try {
      const res = await api.patch(`/admin/dhl/shipments/${gid}/product-type`, { product_type: ptValue, supervisor_pin: ptPin.trim() });
      setSnackbar({ open: true, message: `✅ ${res.data?.message || 'Tipo actualizado'}`, severity: 'success' });
      setPtOpen(false); setPtPin('');
      if (selectedGuia) await loadResumenGuia(selectedGuia.tracking, selectedGuia.servicio);
      await loadPtHistory(gid);
      searchGuias();
    } catch (err: any) {
      setSnackbar({ open: true, message: err?.response?.data?.error || 'Error al cambiar tipo', severity: 'error' });
      if (err?.response?.data?.crear_pin) setPtCrearPin(true);
    } finally { setPtLoading(false); }
  };
  
  // Modal de ajuste
  const [ajusteDialog, setAjusteDialog] = useState(false);
  const [ajusteForm, setAjusteForm] = useState({
    tipo: 'cargo_extra' as 'cargo_extra' | 'descuento',
    monto: '',
    moneda: 'MXN' as 'MXN' | 'USD',
    concepto: '',
    notas: '',
  });
  const [ajusteLoading, setAjusteLoading] = useState(false);
  
  // PIN de autorización para descuentos
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' | 'info' }>({ open: false, message: '', severity: 'info' });
  
  // Confirmación de eliminación de ajuste
  const [deleteConfirmDialog, setDeleteConfirmDialog] = useState(false);
  const [ajusteToDelete, setAjusteToDelete] = useState<{ id: number; concepto: string; monto: number; tipo: string } | null>(null);
  // Corregir un cargo ya capturado sin tener que borrarlo y volver a teclearlo (1056).
  const [ajusteToEdit, setAjusteToEdit] = useState<any | null>(null);
  const [editAjusteForm, setEditAjusteForm] = useState({ monto: '', moneda: 'MXN', concepto: '', notas: '' });
  const [editAjusteLoading, setEditAjusteLoading] = useState(false);
  
  // Saldo a favor (crédito al cliente, requiere aprobación de director)
  const [saldoDialog, setSaldoDialog] = useState(false);
  const [saldoForm, setSaldoForm] = useState({ monto: '', moneda: 'MXN' as 'MXN' | 'USD', motivo: '' });
  const [saldoClient, setSaldoClient] = useState<any | null>(null);
  const [saldoClientQuery, setSaldoClientQuery] = useState('');
  const [saldoClientOpts, setSaldoClientOpts] = useState<any[]>([]);
  const [saldoClientLoading, setSaldoClientLoading] = useState(false);
  const [saldoFile, setSaldoFile] = useState<File | null>(null);
  const [saldoSubmitting, setSaldoSubmitting] = useState(false);

  // Modal de abandono
  const [abandonoDialog, setAbandonoDialog] = useState(false);
  const [selectedForAbandono, setSelectedForAbandono] = useState<CarteraItem[]>([]);
  const [abandonoUrl, setAbandonoUrl] = useState('');

  // Paquetes perdidos
  const [lostPackages, setLostPackages] = useState<any[]>([]);
  const [lostLoading, setLostLoading] = useState(false);
  const [lostSearch, setLostSearch] = useState('');

  // Edición inline de cliente en Buscar Guías
  const [editingBoxIdx, setEditingBoxIdx] = useState<number | null>(null);
  const [editingBoxValue, setEditingBoxValue] = useState('');
  const [reassignLoading, setReassignLoading] = useState(false);

  const handleReassign = async (guia: CarteraItem, idx: number) => {
    const newBox = editingBoxValue.trim().toUpperCase();
    if (!newBox || newBox === (guia.cliente_box || '').toUpperCase()) {
      setEditingBoxIdx(null);
      return;
    }
    setReassignLoading(true);
    try {
      const res = await api.patch('/cs/cartera/reasignar', {
        id: guia.id,
        source_type: guia.source_type,
        new_box_id: newBox,
      });
      setSnackbar({ open: true, message: `✅ Reasignado a ${res.data.cliente?.nombre} (${res.data.cliente?.box_id})`, severity: 'success' });
      setGuias((prev) => prev.map((g, i) => i === idx
        ? { ...g, cliente_box: res.data.cliente?.box_id, cliente_nombre: res.data.cliente?.nombre }
        : g
      ));
      setEditingBoxIdx(null);
    } catch (err: any) {
      setSnackbar({ open: true, message: err?.response?.data?.error || 'Error al reasignar', severity: 'error' });
    } finally {
      setReassignLoading(false);
    }
  };

  // Estado para tab "Revertir Instrucciones"
  const [revertSearchTracking, setRevertSearchTracking] = useState('');
  const [revertSearchLoading, setRevertSearchLoading] = useState(false);
  const [revertResults, setRevertResults] = useState<any[]>([]);
  const [revertSearchError, setRevertSearchError] = useState<string | null>(null);
  const [revertConfirmPkg, setRevertConfirmPkg] = useState<any | null>(null);
  const [revertReason, setRevertReason] = useState('');
  const [revertingId, setRevertingId] = useState<number | null>(null);
  // Por paquete: confirma que ya se notificó a CEDIS para forzar la reversión
  // de instrucciones aunque haya etiqueta impresa (sin tocar la etiqueta).
  const [cedisAck, setCedisAck] = useState<Record<number, boolean>>({});

  const handleRevertSearch = async () => {
    const tracking = revertSearchTracking.trim();
    if (!tracking) {
      setRevertSearchError('Ingresa un tracking para buscar');
      return;
    }
    setRevertSearchLoading(true);
    setRevertSearchError(null);
    setRevertResults([]);
    try {
      const r = await api.get('/cs/instructions/lookup', { params: { tracking } });
      setRevertResults(r.data?.results || []);
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 404) {
        setRevertSearchError('No se encontró ningún paquete con ese tracking.');
      } else {
        setRevertSearchError(err?.response?.data?.error || 'Error al buscar paquete');
      }
    } finally {
      setRevertSearchLoading(false);
    }
  };

  const handleConfirmRevert = async () => {
    if (!revertConfirmPkg) return;
    setRevertingId(revertConfirmPkg.id);
    try {
      await api.post('/cs/instructions/revert', {
        packageId: revertConfirmPkg.id,
        source: revertConfirmPkg.source || 'package',
        reason: revertReason.trim() || undefined,
        // Forzar aunque haya etiqueta impresa: el agente confirmó que ya notificó
        // a CEDIS. Revierte instrucciones SIN cancelar la etiqueta (revertLabel:false).
        force: !!cedisAck[revertConfirmPkg.id],
        revertLabel: false,
      });
      setSnackbar({ open: true, message: '✅ Instrucciones revertidas. El cliente puede asignarlas de nuevo.', severity: 'success' });
      setRevertConfirmPkg(null);
      setRevertReason('');
      // Refrescar resultados
      handleRevertSearch();
    } catch (err: any) {
      const msg = err?.response?.data?.error || 'Error al revertir instrucciones';
      setSnackbar({ open: true, message: msg, severity: 'error' });
    } finally {
      setRevertingId(null);
    }
  };

  // Cargar dashboard
  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const response = await api.get('/cs/cartera/dashboard');
      setDashboard(response.data);
    } catch (error) {
      console.error('Error cargando dashboard:', error);
    }
    setLoading(false);
  }, []);

  // Buscar guías
  const searchGuias = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (searchTracking) params.append('tracking', searchTracking);
      if (searchServicio && searchServicio !== 'all') params.append('servicio', searchServicio);
      if (searchEstatus && searchEstatus !== 'all') params.append('estatusCobranza', searchEstatus);
      
      const response = await api.get(`/cs/cartera/buscar?${params.toString()}`);
      setGuias(response.data);
    } catch (error) {
      console.error('Error buscando guías:', error);
    }
    setLoading(false);
  }, [searchTracking, searchServicio, searchEstatus]);

  // Auto-buscar cuando cambia el filtro de servicio o estatus
  useEffect(() => {
    if (tab === 1) {
      const timer = setTimeout(() => {
        searchGuias();
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [searchServicio, searchEstatus, searchGuias, tab]);

  // Cargar resumen de guía
  const loadResumenGuia = async (tracking: string, servicio: string) => {
    setLoadingResumen(true);
    setSelectedGuia({ tracking, servicio });
    try {
      const response = await api.get(`/cs/guia/${servicio}/${tracking}/resumen`);
      setResumenGuia(response.data);
    } catch (error) {
      console.error('Error cargando resumen:', error);
    }
    setLoadingResumen(false);
  };

  // Búsqueda de clientes para el saldo a favor (debounce simple)
  useEffect(() => {
    if (!saldoDialog) return;
    if (!saldoClientQuery || saldoClientQuery.trim().length < 2) { setSaldoClientOpts([]); return; }
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        setSaldoClientLoading(true);
        const r = await api.get('/admin/users/search', { params: { q: saldoClientQuery.trim() } });
        if (cancelled) return;
        const list = Array.isArray(r.data) ? r.data : (r.data?.data || []);
        setSaldoClientOpts(list.slice(0, 25));
      } catch {
        if (!cancelled) setSaldoClientOpts([]);
      } finally {
        if (!cancelled) setSaldoClientLoading(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [saldoClientQuery, saldoDialog]);

  // Solicitar saldo a favor (va a verificación de director/admin)
  const handleSubmitSaldoFavor = async () => {
    if (!saldoClient) { setSnackbar({ open: true, message: 'Selecciona un cliente', severity: 'error' }); return; }
    const monto = parseFloat(saldoForm.monto);
    if (!Number.isFinite(monto) || monto <= 0) { setSnackbar({ open: true, message: 'Captura un monto válido', severity: 'error' }); return; }
    if (!saldoForm.motivo.trim()) { setSnackbar({ open: true, message: 'Captura el motivo del saldo a favor', severity: 'error' }); return; }
    setSaldoSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('cliente_id', String(saldoClient.id));
      fd.append('cliente_nombre', saldoClient.full_name || saldoClient.email || '');
      fd.append('monto', String(monto));
      fd.append('moneda', saldoForm.moneda);
      fd.append('motivo', saldoForm.motivo.trim());
      if (saldoFile) fd.append('proof', saldoFile);
      await api.post('/cs/saldo-a-favor/solicitar', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setSaldoDialog(false);
      setSaldoForm({ monto: '', moneda: 'MXN', motivo: '' });
      setSaldoClient(null); setSaldoClientQuery(''); setSaldoClientOpts([]); setSaldoFile(null);
      setSnackbar({ open: true, message: '📨 Solicitud de saldo a favor enviada a Dirección para aprobación', severity: 'success' });
    } catch (error: any) {
      console.error('Error solicitando saldo a favor:', error);
      setSnackbar({ open: true, message: error?.response?.data?.error || 'Error al enviar solicitud', severity: 'error' });
    }
    setSaldoSubmitting(false);
  };

  // Crear ajuste (cargo directo) o solicitar descuento
  const handleCreateAjuste = async () => {
    if (!selectedGuia || !ajusteForm.monto || !ajusteForm.concepto) return;
    
    // Descuentos: enviar solicitud a Verificaciones (sin PIN)
    if (ajusteForm.tipo === 'descuento') {
      setAjusteLoading(true);
      try {
        await api.post('/cs/descuentos/solicitar', {
          guia_id: resumenGuia?.guia?.id,
          guia_tracking: selectedGuia.tracking,
          servicio: selectedGuia.servicio,
          source_type: resumenGuia?.guia?.source_type || selectedGuia.servicio,
          monto: parseFloat(ajusteForm.monto),
          moneda: ajusteForm.moneda,
          concepto: ajusteForm.concepto,
          notas: ajusteForm.notas,
          cliente_id: resumenGuia?.cliente?.id || resumenGuia?.guia?.user_id,
          cliente_nombre: resumenGuia?.cliente?.nombre,
        });
        setAjusteDialog(false);
        setAjusteForm({ tipo: 'cargo_extra', monto: '', moneda: 'MXN', concepto: '', notas: '' });
        setSnackbar({ open: true, message: '📨 Solicitud de descuento enviada a Verificaciones para aprobación', severity: 'success' });
      } catch (error: any) {
        console.error('Error solicitando descuento:', error);
        setSnackbar({ open: true, message: error?.response?.data?.error || 'Error al enviar solicitud', severity: 'error' });
      }
      setAjusteLoading(false);
      return;
    }

    // Cargos extra: aplicar directamente
    setAjusteLoading(true);
    try {
      const resp = await api.post('/cs/ajustes', {
        guia_id: resumenGuia?.guia?.id,
        guia_tracking: selectedGuia.tracking,
        servicio: selectedGuia.servicio,
        tipo: ajusteForm.tipo,
        monto: parseFloat(ajusteForm.monto),
        moneda: ajusteForm.moneda,
        concepto: ajusteForm.concepto,
        notas: ajusteForm.notas,
        cliente_id: resumenGuia?.cliente?.id || resumenGuia?.guia?.user_id,
      });

      setAjusteDialog(false);
      setAjusteForm({ tipo: 'cargo_extra', monto: '', moneda: 'MXN', concepto: '', notas: '' });
      // Si la guía ya estaba pagada, el backend genera un cobro independiente (CEX).
      const msg = resp?.data?.mode === 'cex_generated'
        ? `✅ Guía ya pagada → se generó el cobro independiente ${resp.data.reference || ''}`.trim()
        : '✅ Cargo extra sumado al saldo pendiente';
      setSnackbar({ open: true, message: msg, severity: 'success' });
      loadResumenGuia(selectedGuia.tracking, selectedGuia.servicio);
    } catch (error) {
      console.error('Error creando ajuste:', error);
      setSnackbar({ open: true, message: 'Error al crear ajuste', severity: 'error' });
    }
    setAjusteLoading(false);
  };

  // Solicitar confirmación antes de eliminar ajuste
  const handleDeleteAjuste = (ajuste: { id: number; concepto: string; monto: number; tipo: string }) => {
    setAjusteToDelete(ajuste);
    setDeleteConfirmDialog(true);
  };

  // Confirmar eliminación de ajuste
  const confirmDeleteAjuste = async () => {
    if (!selectedGuia || !ajusteToDelete) return;
    
    try {
      const r = await api.delete(`/cs/ajustes/${ajusteToDelete.id}`);
      setSnackbar({ open: true, message: r.data?.message || '✅ Ajuste eliminado correctamente', severity: 'success' });
      loadResumenGuia(selectedGuia.tracking, selectedGuia.servicio);
    } catch (error: any) {
      console.error('Error eliminando ajuste:', error);
      // Un cargo que el cliente ya pago no se borra: el backend explica por que (1056).
      const d = error?.response?.data;
      setSnackbar({ open: true, message: d?.message || d?.error || 'Error al eliminar ajuste', severity: 'error' });
    }
    setDeleteConfirmDialog(false);
    setAjusteToDelete(null);
  };

  // Abrir la correccion de un cargo extra
  const handleEditAjuste = (ajuste: any) => {
    setAjusteToEdit(ajuste);
    setEditAjusteForm({
      monto: String(Number(ajuste.monto) || ''),
      moneda: ajuste.moneda || 'MXN',
      concepto: ajuste.concepto || '',
      notas: ajuste.notas || '',
    });
  };

  const confirmEditAjuste = async () => {
    if (!selectedGuia || !ajusteToEdit) return;
    if (!(Number(editAjusteForm.monto) > 0)) {
      setSnackbar({ open: true, message: 'Captura un monto válido', severity: 'error' });
      return;
    }
    if (!editAjusteForm.concepto.trim()) {
      setSnackbar({ open: true, message: 'El concepto es obligatorio', severity: 'error' });
      return;
    }
    setEditAjusteLoading(true);
    try {
      const r = await api.put(`/cs/ajustes/${ajusteToEdit.id}`, {
        monto: Number(editAjusteForm.monto),
        moneda: editAjusteForm.moneda,
        concepto: editAjusteForm.concepto.trim(),
        notas: editAjusteForm.notas.trim() || null,
      });
      setSnackbar({ open: true, message: r.data?.message || '✅ Cargo corregido', severity: 'success' });
      setAjusteToEdit(null);
      loadResumenGuia(selectedGuia.tracking, selectedGuia.servicio);
    } catch (error: any) {
      console.error('Error editando ajuste:', error);
      const d = error?.response?.data;
      setSnackbar({ open: true, message: d?.message || d?.error || 'Error al corregir el cargo', severity: 'error' });
    }
    setEditAjusteLoading(false);
  };

  // Generar documento de abandono
  const handleGenerarAbandono = async () => {
    if (selectedForAbandono.length === 0) return;
    
    try {
      const clienteId = selectedForAbandono[0].cliente_id;
      const guias = selectedForAbandono.map(g => ({
        tracking: g.guia_tracking,
        servicio: g.servicio,
        saldo: g.saldo_deudor,
      }));
      
      const response = await api.post('/cs/abandono/generar', { cliente_id: clienteId, guias });
      setAbandonoUrl(response.data.firmaUrl);
      setAbandonoDialog(true);
    } catch (error) {
      console.error('Error generando abandono:', error);
    }
  };

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  // Cargar paquetes perdidos
  const loadLostPackages = useCallback(async () => {
    setLostLoading(true);
    try {
      const response = await api.get('/admin/customer-service/lost-packages');
      setLostPackages(response.data?.packages || []);
    } catch (error) {
      console.error('Error cargando paquetes perdidos:', error);
    }
    setLostLoading(false);
  }, []);

  useEffect(() => {
    if (tab === 3) {
      loadLostPackages();
    }
  }, [tab, loadLostPackages]);

  // Renderizar semáforo
  const renderSemaforo = (semaforo: string) => {
    const colors: Record<string, string> = {
      verde: '#10B981',
      amarillo: '#F59E0B',
      rojo: '#EF4444',
    };
    return (
      <Box
        sx={{
          width: 16,
          height: 16,
          borderRadius: '50%',
          bgcolor: colors[semaforo] || '#gray',
        }}
      />
    );
  };

  // Obtener saldo display
  const getSaldo = (guia: any) => {
    return Number(guia.saldo_deudor) || Number(guia.saldo_pendiente) || Number(guia.costo_base) || 0;
  };

  return (
    <Box>
      {/* Header */}
      <Box sx={{ mb: 4 }}>
        <Typography variant="h5" fontWeight={700}>
           Ajustes Financieros
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Gestión de cargos extra, descuentos, cobranza y abandono de mercancía
        </Typography>
      </Box>

      {/* Tabs */}
      <Paper sx={{ mb: 3 }}>
        <Tabs
          value={tab}
          onChange={(_, v) => { if (v === 9) { setSaldoDialog(true); } else { setTab(v); } }}
          variant="scrollable"
          scrollButtons="auto"
        >
          <Tab icon={<ReceiptLongIcon />} label="Dashboard" />
          <Tab icon={<SearchIcon />} label="Buscar Guías" />
          <Tab icon={<GavelIcon />} label="Abandono" />
          <Tab icon={<ReportProblemIcon />} label="Perdidas" />
          <Tab icon={<UndoIcon />} label="Revertir Instrucciones" />
          <Tab icon={<ReceiptIcon />} label="Impuestos DHL" />
          <Tab icon={<PaidIcon />} label="Cargos Extra" />
          <Tab icon={<ReportProblemIcon />} label="Quejas" />
          <Tab icon={<GavelIcon />} label="Castigo" />
          <Tab icon={<AccountBalanceWalletIcon />} label="Saldo a Favor" sx={{ color: 'success.main', '&:hover': { color: 'success.dark' } }} />
          {puedeVerPorcentajesXpay && <Tab icon={<PercentIcon />} label="Porcentaje XPAY" />}
        </Tabs>
      </Paper>

      {/* Dashboard Tab */}
      {tab === 0 && (
        <Box>
          {loading ? (
            <Box sx={{ textAlign: 'center', py: 4 }}>
              <CircularProgress />
            </Box>
          ) : dashboard ? (
            <>
              {/* Resumen por semáforo */}
              <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mb: 4 }}>
                <Box sx={{ flex: 1 }}>
                  <Card sx={{ bgcolor: '#4CAF50', color: 'white' }}>
                    <CardContent>
                      <Typography variant="h4" fontWeight={700}>
                        {dashboard.porSemaforo?.verde?.total || 0}
                      </Typography>
                      <Typography variant="body2">🟢 Al Corriente (&lt;30 días)</Typography>
                    </CardContent>
                  </Card>
                </Box>
                <Box sx={{ flex: 1 }}>
                  <Card sx={{ bgcolor: '#FF9800', color: 'white' }}>
                    <CardContent>
                      <Typography variant="h4" fontWeight={700}>
                        {dashboard.porSemaforo?.amarillo?.total || 0}
                      </Typography>
                      <Typography variant="body2">🟡 Cobranza (30-60 días)</Typography>
                    </CardContent>
                  </Card>
                </Box>
                <Box sx={{ flex: 1 }}>
                  <Card sx={{ bgcolor: '#F44336', color: 'white' }}>
                    <CardContent>
                      <Typography variant="h4" fontWeight={700}>
                        {dashboard.porSemaforo?.rojo?.total || 0}
                      </Typography>
                      <Typography variant="body2">🔴 Pre-Abandono (60+ días)</Typography>
                    </CardContent>
                  </Card>
                </Box>
                <Box sx={{ flex: 1 }}>
                  <Card sx={{ bgcolor: 'grey.800', color: 'white' }}>
                    <CardContent>
                      <Typography variant="h4" fontWeight={700}>
                        {dashboard.totalGuias || 0}
                      </Typography>
                      <Typography variant="body2">📦 Total Guías</Typography>
                    </CardContent>
                  </Card>
                </Box>
              </Stack>

              {/* Guías críticas */}
              <Paper sx={{ p: 2 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                  <Typography variant="h6" fontWeight={600}>
                    <WarningAmberIcon color="error" sx={{ mr: 1, verticalAlign: 'middle' }} />
                    Guías Críticas (60+ días)
                  </Typography>
                  <IconButton onClick={loadDashboard}>
                    <RefreshIcon />
                  </IconButton>
                </Box>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Semáforo</TableCell>
                      <TableCell>Tracking</TableCell>
                      <TableCell>Servicio</TableCell>
                      <TableCell>Cliente</TableCell>
                      <TableCell align="center">Llegada a CEDIS</TableCell>
                      <TableCell align="center">Último Status</TableCell>
                      <TableCell align="center">Pago</TableCell>
                      <TableCell align="center">Días</TableCell>
                      <TableCell align="right">Saldo</TableCell>
                      <TableCell>Acciones</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {dashboard.guiasCriticas?.map((guia: any, idx: number) => (
                      <TableRow key={`${guia.guia_tracking}-${idx}`} hover>
                        <TableCell>{renderSemaforo(guia.semaforo || 'rojo')}</TableCell>
                        <TableCell>
                          <Typography variant="body2" fontWeight={600}>
                            {guia.guia_tracking}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Chip size="small" label={SERVICE_LABELS[guia.servicio] || guia.servicio} />
                        </TableCell>
                        <TableCell>
                          <Typography variant="body2">{guia.cliente_nombre || 'Sin nombre'}</Typography>
                          <Typography variant="caption" color="text.secondary">{guia.cliente_telefono || guia.cliente_email || '-'}</Typography>
                        </TableCell>
                        <TableCell align="center">
                          <Typography variant="caption">
                            {guia.fecha_llegada_cedis
                              ? new Date(guia.fecha_llegada_cedis).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' })
                              : '—'}
                          </Typography>
                        </TableCell>
                        <TableCell align="center">
                          {guia.ultimo_status ? (
                            <Chip size="small" variant="outlined" label={guia.ultimo_status} sx={{ fontSize: '0.7rem' }} />
                          ) : (
                            <Typography variant="caption" color="text.disabled">—</Typography>
                          )}
                        </TableCell>
                        <TableCell align="center">
                          {(() => {
                            const ps = String(guia.payment_status || 'pending').toLowerCase();
                            const map: Record<string, { label: string; color: 'success' | 'warning' | 'error' | 'info' | 'default' }> = {
                              paid: { label: 'Pagado', color: 'success' },
                              partial: { label: 'Parcial', color: 'warning' },
                              vouchers_submitted: { label: 'Comprobantes', color: 'info' },
                              vouchers_partial: { label: 'Comp. parcial', color: 'info' },
                              pending_payment: { label: 'Por pagar', color: 'warning' },
                              pending: { label: 'Pendiente', color: 'error' },
                              condonado: { label: 'Condonado', color: 'default' },
                              cancelled: { label: 'Cancelado', color: 'default' },
                            };
                            const cfg = map[ps] || { label: ps, color: 'default' as const };
                            return <Chip size="small" color={cfg.color} label={cfg.label} sx={{ fontSize: '0.7rem' }} />;
                          })()}
                        </TableCell>
                        <TableCell align="center">
                          <Chip 
                            size="small" 
                            label={`${guia.dias || 0} días`}
                            color={guia.dias >= 90 ? 'error' : guia.dias >= 60 ? 'warning' : 'default'}
                          />
                        </TableCell>
                        <TableCell align="right">
                          <Typography variant="body2" fontWeight={600} color="error">
                            ${Number(guia.saldo || 0).toLocaleString()}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Tooltip title="Ver detalle">
                            <IconButton size="small" onClick={() => loadResumenGuia(guia.guia_tracking, guia.source_type || 'package')}>
                              <ReceiptLongIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        </TableCell>
                      </TableRow>
                    ))}
                    {(!dashboard.guiasCriticas || dashboard.guiasCriticas.length === 0) && (
                      <TableRow>
                        <TableCell colSpan={10} align="center">
                          <Typography color="text.secondary">🎉 No hay guías críticas - Todo en orden</Typography>
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </Paper>
            </>
          ) : null}
        </Box>
      )}

      {/* Buscar Guías Tab */}
      {tab === 1 && (
        <Box>
          {/* Filtros */}
          <Paper sx={{ p: 2, mb: 3 }}>
            <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
              <TextField
                size="small"
                label="Tracking"
                value={searchTracking}
                onChange={(e) => setSearchTracking(e.target.value)}
                InputProps={{
                  startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment>,
                }}
              />
              <FormControl size="small" sx={{ minWidth: 150 }}>
                <InputLabel>Servicio</InputLabel>
                <Select
                  value={searchServicio}
                  label="Servicio"
                  onChange={(e) => setSearchServicio(e.target.value)}
                >
                  <MenuItem value="all">Todos</MenuItem>
                  {SERVICIOS.map((s) => (
                    <MenuItem key={s.value} value={s.value}>{s.label}</MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl size="small" sx={{ minWidth: 150 }}>
                <InputLabel>Estatus</InputLabel>
                <Select
                  value={searchEstatus}
                  label="Estatus"
                  onChange={(e) => setSearchEstatus(e.target.value)}
                >
                  <MenuItem value="all">Todos</MenuItem>
                  {Object.entries(ESTATUS_LABELS).map(([key, val]) => (
                    <MenuItem key={key} value={key}>{val.label}</MenuItem>
                  ))}
                </Select>
              </FormControl>
              <Button variant="contained" onClick={searchGuias}>
                Buscar
              </Button>
            </Box>
          </Paper>

          {/* Resultados */}
          <Paper sx={{ p: 2 }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Semáforo</TableCell>
                  <TableCell>Tracking</TableCell>
                  <TableCell>Servicio</TableCell>
                  <TableCell>Cliente</TableCell>
                  <TableCell align="center">Días</TableCell>
                  <TableCell align="right">Saldo</TableCell>
                  <TableCell>Estatus</TableCell>
                  <TableCell>Acciones</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {guias.map((guia, idx) => (
                  <TableRow key={`${guia.guia_tracking}-${idx}`} hover sx={{ cursor: 'pointer' }} onClick={() => loadResumenGuia(guia.guia_tracking, guia.source_type || guia.servicio)}>
                    <TableCell>{renderSemaforo(guia.semaforo)}</TableCell>
                    <TableCell>
                      <Typography variant="body2" fontWeight={600}>
                        {guia.guia_tracking}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Chip size="small" label={SERVICE_LABELS[guia.servicio] || guia.servicio} />
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      {editingBoxIdx === idx ? (
                        <TextField
                          size="small"
                          autoFocus
                          value={editingBoxValue}
                          onChange={(e) => setEditingBoxValue(e.target.value.toUpperCase())}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleReassign(guia, idx);
                            if (e.key === 'Escape') setEditingBoxIdx(null);
                          }}
                          onBlur={() => setEditingBoxIdx(null)}
                          disabled={reassignLoading}
                          sx={{ width: 90 }}
                          inputProps={{ style: { fontWeight: 700, fontSize: 12 } }}
                          placeholder="Ej: S250"
                        />
                      ) : (
                        <Tooltip title="Click para cambiar cliente">
                          <Box
                            sx={{ cursor: 'pointer', display: 'inline-block' }}
                            onClick={() => {
                              setEditingBoxIdx(idx);
                              setEditingBoxValue(guia.cliente_box || '');
                            }}
                          >
                            {guia.cliente_box && (
                              <Typography variant="caption" fontWeight={700} color="primary.main" sx={{ display: 'block' }}>
                                📦 {guia.cliente_box}
                              </Typography>
                            )}
                            <Typography variant="body2">{guia.cliente_nombre || 'Sin nombre'}</Typography>
                          </Box>
                        </Tooltip>
                      )}
                    </TableCell>
                    <TableCell align="center">
                      <Chip 
                        size="small" 
                        label={`${guia.dias_en_almacen} días`}
                        color={guia.dias_en_almacen >= 90 ? 'error' : guia.dias_en_almacen >= 60 ? 'warning' : 'default'}
                      />
                    </TableCell>
                    <TableCell align="right">
                      <Typography variant="body2" fontWeight={600}>
                        ${getSaldo(guia).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Chip
                        size="small"
                        label={ESTATUS_LABELS[guia.estatus_cobranza]?.label || (guia.payment_status === 'paid' ? 'Pagado' : 'Pendiente')}
                        color={ESTATUS_LABELS[guia.estatus_cobranza]?.color || (guia.payment_status === 'paid' ? 'success' : 'default')}
                      />
                    </TableCell>
                    <TableCell>
                      <Tooltip title="Ver detalle">
                        <IconButton size="small" onClick={(e) => { e.stopPropagation(); loadResumenGuia(guia.guia_tracking, guia.source_type || guia.servicio); }}>
                          <ReceiptLongIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                ))}
                {guias.length === 0 && !loading && (
                  <TableRow>
                    <TableCell colSpan={8} align="center" sx={{ py: 4 }}>
                      <Typography color="text.secondary">Usa los filtros y haz click en Buscar</Typography>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </Paper>
        </Box>
      )}

      {/* Abandono Tab */}
      {tab === 2 && (
        <Box>
          <Alert severity="warning" sx={{ mb: 3 }}>
            <Typography variant="body2" fontWeight={600}>Proceso de Abandono de Mercancía</Typography>
            <Typography variant="body2">
              1. Día 30: Se envía notificación de cobranza agresiva al cliente<br />
              2. Día 60: Se envía carta de pre-abandono con link de firma digital<br />
              3. Día 90: Si no firma, se aplica multa del 50% y se bloquea recuperación
            </Typography>
          </Alert>

          <Paper sx={{ p: 2 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
              <Typography variant="h6">
                Seleccionar guías para abandono
              </Typography>
              <Button
                size="small"
                variant="outlined"
                onClick={() => {
                  // Buscar guías en pre_abandono
                  setSearchEstatus('pre_abandono');
                  searchGuias();
                }}
              >
                Cargar guías en Pre-Abandono
              </Button>
            </Box>
            
            {/* Tabla de selección */}
            {guias.length > 0 ? (
              <Table size="small" sx={{ mb: 2 }}>
                <TableHead>
                  <TableRow>
                    <TableCell padding="checkbox">
                      <input 
                        type="checkbox"
                        onChange={(e) => {
                          if (e.target.checked) {
                            // Seleccionar todas las guías del mismo cliente
                            const firstClientId = guias[0]?.cliente_id;
                            setSelectedForAbandono(guias.filter(g => g.cliente_id === firstClientId));
                          } else {
                            setSelectedForAbandono([]);
                          }
                        }}
                        checked={selectedForAbandono.length > 0 && selectedForAbandono.length === guias.filter(g => g.cliente_id === guias[0]?.cliente_id).length}
                      />
                    </TableCell>
                    <TableCell>Tracking</TableCell>
                    <TableCell>Cliente</TableCell>
                    <TableCell align="center">Llegada a CEDIS</TableCell>
                    <TableCell align="center">Último Status</TableCell>
                    <TableCell align="center">Pago</TableCell>
                    <TableCell align="center">Días</TableCell>
                    <TableCell align="right">Saldo</TableCell>
                    <TableCell>Estatus</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {guias.map((guia) => (
                    <TableRow 
                      key={guia.id} 
                      hover
                      selected={selectedForAbandono.some(s => s.id === guia.id)}
                      onClick={() => {
                        const isSelected = selectedForAbandono.some(s => s.id === guia.id);
                        if (isSelected) {
                          setSelectedForAbandono(selectedForAbandono.filter(s => s.id !== guia.id));
                        } else {
                          // Solo permitir seleccionar del mismo cliente
                          if (selectedForAbandono.length === 0 || selectedForAbandono[0].cliente_id === guia.cliente_id) {
                            setSelectedForAbandono([...selectedForAbandono, guia]);
                          }
                        }
                      }}
                      sx={{ cursor: 'pointer' }}
                    >
                      <TableCell padding="checkbox">
                        <input 
                          type="checkbox"
                          checked={selectedForAbandono.some(s => s.id === guia.id)}
                          onChange={() => {}}
                        />
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" fontWeight={600}>{guia.guia_tracking}</Typography>
                      </TableCell>
                      <TableCell>
                        {guia.cliente_box && <Typography variant="caption" fontWeight={700} color="primary.main">📦 {guia.cliente_box}</Typography>}
                        <Typography variant="body2">{guia.cliente_nombre}</Typography>
                      </TableCell>
                      <TableCell align="center">
                        <Typography variant="caption">
                          {(guia as any).fecha_recepcion
                            ? new Date((guia as any).fecha_recepcion).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' })
                            : '—'}
                        </Typography>
                      </TableCell>
                      <TableCell align="center">
                        {(guia as any).ultimo_status ? (
                          <Chip size="small" variant="outlined" label={(guia as any).ultimo_status} sx={{ fontSize: '0.7rem' }} />
                        ) : (
                          <Typography variant="caption" color="text.disabled">—</Typography>
                        )}
                      </TableCell>
                      <TableCell align="center">
                        {(() => {
                          const ps = String(guia.payment_status || 'pending').toLowerCase();
                          const map: Record<string, { label: string; color: 'success' | 'warning' | 'error' | 'info' | 'default' }> = {
                            paid: { label: 'Pagado', color: 'success' },
                            partial: { label: 'Parcial', color: 'warning' },
                            vouchers_submitted: { label: 'Comprobantes', color: 'info' },
                            vouchers_partial: { label: 'Comp. parcial', color: 'info' },
                            pending_payment: { label: 'Por pagar', color: 'warning' },
                            pending: { label: 'Pendiente', color: 'error' },
                            condonado: { label: 'Condonado', color: 'default' },
                            cancelled: { label: 'Cancelado', color: 'default' },
                          };
                          const cfg = map[ps] || { label: ps, color: 'default' as const };
                          return <Chip size="small" color={cfg.color} label={cfg.label} sx={{ fontSize: '0.7rem' }} />;
                        })()}
                      </TableCell>
                      <TableCell align="center">
                        <Chip 
                          size="small" 
                          label={`${guia.dias_en_almacen} días`}
                          color={guia.dias_en_almacen >= 90 ? 'error' : guia.dias_en_almacen >= 60 ? 'warning' : 'default'}
                        />
                      </TableCell>
                      <TableCell align="right">
                        <Typography variant="body2" fontWeight={600} color="error">
                          ${getSaldo(guia).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <Chip
                          size="small"
                          label={ESTATUS_LABELS[guia.estatus_cobranza]?.label || guia.estatus_cobranza}
                          color={ESTATUS_LABELS[guia.estatus_cobranza]?.color || 'default'}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <Alert severity="info" sx={{ mb: 2 }}>
                Haz click en "Cargar guías en Pre-Abandono" para ver las guías disponibles para abandono.
              </Alert>
            )}

            {/* Resumen de selección */}
            {selectedForAbandono.length > 0 && (
              <Alert severity="warning" sx={{ mb: 2 }}>
                <Typography variant="body2">
                  <strong>{selectedForAbandono.length}</strong> guías seleccionadas del cliente <strong>{selectedForAbandono[0]?.cliente_nombre}</strong>
                </Typography>
                <Typography variant="body2">
                  Total a condonar: <strong>${selectedForAbandono.reduce((sum, g) => sum + Number(g.saldo_deudor), 0).toLocaleString()} MXN</strong>
                </Typography>
              </Alert>
            )}

            <Button
              variant="contained"
              color="error"
              startIcon={<DrawIcon />}
              disabled={selectedForAbandono.length === 0}
              onClick={handleGenerarAbandono}
            >
              Generar Documento de Abandono ({selectedForAbandono.length} guías)
            </Button>
          </Paper>
        </Box>
      )}

      {/* Perdidas Tab */}
      {tab === 3 && (
        <Box>
          <Alert severity="error" sx={{ mb: 3 }} icon={<ReportProblemIcon />}>
            <Typography variant="body2" fontWeight={600}>Historial de Guías Perdidas</Typography>
            <Typography variant="body2">
              Paquetes marcados como perdidos por Servicio a Cliente. Esta acción es definitiva y queda registrada con el usuario que la autorizó.
            </Typography>
          </Alert>

          <Paper sx={{ p: 2 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2, gap: 2, flexWrap: 'wrap' }}>
              <Typography variant="h6">
                {lostPackages.length} {lostPackages.length === 1 ? 'guía perdida' : 'guías perdidas'}
              </Typography>
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                <TextField
                  size="small"
                  placeholder="Buscar tracking, cliente, email…"
                  value={lostSearch}
                  onChange={(e) => setLostSearch(e.target.value)}
                  InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }}
                  sx={{ minWidth: 260 }}
                />
                <Button size="small" variant="outlined" startIcon={<RefreshIcon />} onClick={loadLostPackages} disabled={lostLoading}>
                  Refrescar
                </Button>
              </Box>
            </Box>

            {lostLoading ? (
              <Box sx={{ textAlign: 'center', py: 4 }}><CircularProgress /></Box>
            ) : lostPackages.length === 0 ? (
              <Alert severity="success">No hay guías registradas como perdidas.</Alert>
            ) : (
              (() => {
                const q = lostSearch.trim().toLowerCase();
                const filtered = q
                  ? lostPackages.filter((p) =>
                      [p.tracking_internal, p.master_tracking, p.user_name, p.user_email, p.box_id, p.lost_reason]
                        .filter(Boolean)
                        .some((v: string) => String(v).toLowerCase().includes(q))
                    )
                  : lostPackages;
                if (filtered.length === 0) {
                  return (
                    <Alert severity="warning">
                      Ningún resultado para "{lostSearch}". Hay {lostPackages.length} guía(s) perdidas pero ninguna coincide.
                      <Button size="small" sx={{ ml: 2 }} onClick={() => setLostSearch('')}>Limpiar búsqueda</Button>
                    </Alert>
                  );
                }
                return (
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>Tracking</TableCell>
                        <TableCell>Master</TableCell>
                        <TableCell>Cliente</TableCell>
                        <TableCell>Motivo</TableCell>
                        <TableCell>Marcado por</TableCell>
                        <TableCell align="center">Perdido el</TableCell>
                        <TableCell align="center">Días</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {filtered.map((p: any) => (
                        <TableRow key={p.id} hover>
                          <TableCell>
                            <Typography variant="body2" fontWeight={700}>{p.tracking_internal}</Typography>
                            {p.description && <Typography variant="caption" color="text.secondary">{p.description}</Typography>}
                          </TableCell>
                          <TableCell>
                            <Typography variant="caption">{p.master_tracking || '—'}</Typography>
                          </TableCell>
                          <TableCell>
                            {p.box_id && <Typography variant="caption" fontWeight={700} color="primary.main">📦 {p.box_id}</Typography>}
                            <Typography variant="body2">{p.user_name || '—'}</Typography>
                            {p.user_email && <Typography variant="caption" color="text.secondary">{p.user_email}</Typography>}
                          </TableCell>
                          <TableCell sx={{ maxWidth: 280 }}>
                            <Tooltip title={p.lost_reason || ''}>
                              <Typography variant="body2" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
                                {p.lost_reason || '—'}
                              </Typography>
                            </Tooltip>
                          </TableCell>
                          <TableCell>
                            <Typography variant="body2">{p.lost_by_user_name || '—'}</Typography>
                            {p.lost_by_user_role && <Typography variant="caption" color="text.secondary">{p.lost_by_user_role}</Typography>}
                          </TableCell>
                          <TableCell align="center">
                            <Typography variant="caption">
                              {p.lost_at ? new Date(p.lost_at).toLocaleString('es-MX') : '—'}
                            </Typography>
                          </TableCell>
                          <TableCell align="center">
                            <Chip
                              size="small"
                              color="error"
                              label={p.days_since_lost != null ? `${Math.floor(Number(p.days_since_lost))} d` : '—'}
                            />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                );
              })()
            )}
          </Paper>
        </Box>
      )}

      {/* Tab 4: Revertir Instrucciones de Entrega */}
      {tab === 4 && (
        <Box>
          <Alert severity="info" sx={{ mb: 3 }} icon={<UndoIcon />}>
            <Typography variant="body2" fontWeight={600}>Revertir Instrucciones de Entrega</Typography>
            <Typography variant="body2">
              Busca una guía por tracking, revisa qué instrucciones tiene asignadas y reviértelas
              si el cliente necesita volver a capturarlas. No se puede revertir si la guía ya tiene
              etiqueta de paquetería impresa o si el paquete ya está en ruta.
            </Typography>
          </Alert>

          <Paper sx={{ p: 3, mb: 3 }}>
            <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 1 }}>
              Buscar guía
            </Typography>
            <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
              <TextField
                fullWidth
                size="small"
                placeholder="Tracking interno o de origen (Ej. US-2288649189, AIR2610265…)"
                value={revertSearchTracking}
                onChange={(e) => setRevertSearchTracking(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleRevertSearch(); }}
                InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }}
                sx={{ flex: 1, minWidth: 280 }}
                disabled={revertSearchLoading}
              />
              <Button
                variant="contained"
                onClick={handleRevertSearch}
                disabled={revertSearchLoading}
                startIcon={revertSearchLoading ? <CircularProgress size={16} /> : <SearchIcon />}
                sx={{ bgcolor: '#F05A28', '&:hover': { bgcolor: '#D94A20' } }}
              >
                Buscar
              </Button>
            </Box>
            {revertSearchError && (
              <Alert severity="warning" sx={{ mt: 2 }}>{revertSearchError}</Alert>
            )}
          </Paper>

          {revertResults.length > 0 && (
            <Stack spacing={2}>
              {revertResults.map((p) => {
                const hasInstr = !!(p.has_delivery_instructions || p.assigned_address_id || p.delivery_address_id || (p.destination_address && p.destination_address !== 'Pendiente de asignar'));
                const hasLabel = !!(p.national_label_url || p.national_tracking);
                const blockedByStatus = ['delivered', 'out_for_delivery', 'returned_to_warehouse'].includes(String(p.status));
                return (
                  <Card key={`${p.source || 'package'}-${p.id}`} variant="outlined" sx={{ borderColor: hasInstr ? '#F05A28' : '#E5E7EB' }}>
                    <CardContent>
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 2 }}>
                        <Box sx={{ flex: 1, minWidth: 280 }}>
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: 1 }}>
                            <Typography variant="h6" fontWeight={700} sx={{ fontFamily: 'monospace' }}>
                              {p.tracking_internal}
                            </Typography>
                            <Chip label={p.status} size="small" sx={{ bgcolor: '#F3F4F6' }} />
                            {p.service_type && <Chip label={p.service_type} size="small" variant="outlined" />}
                          </Box>
                          {p.client_name && (
                            <Typography variant="body2" sx={{ color: '#6B7280', mb: 0.5 }}>
                              <PersonIcon sx={{ fontSize: 14, mr: 0.5, verticalAlign: 'middle' }} />
                              {p.client_name}
                              {p.client_email ? ` · ${p.client_email}` : ''}
                              {p.box_id ? ` · ${p.box_id}` : ''}
                            </Typography>
                          )}
                          {p.tracking_provider && (
                            <Typography variant="caption" sx={{ color: '#6B7280' }}>
                              Guía origen: <b>{p.tracking_provider}</b>
                              {p.origin_carrier ? ` · Proveedor: ${p.origin_carrier}` : ''}
                            </Typography>
                          )}
                        </Box>
                        <Box>
                          {hasInstr ? (
                            <Chip label="✓ Con instrucciones" sx={{ bgcolor: '#FFF4EE', color: '#F05A28', fontWeight: 700 }} />
                          ) : (
                            <Chip label="Sin instrucciones" sx={{ bgcolor: '#F3F4F6', color: '#6B7280' }} />
                          )}
                        </Box>
                      </Box>

                      <Divider sx={{ my: 2 }} />

                      {hasInstr ? (
                        <Box sx={{ bgcolor: '#FAFAFA', p: 2, borderRadius: 1, border: '1px solid #E5E7EB' }}>
                          <Typography variant="subtitle2" fontWeight={700} sx={{ mb: 1, color: '#374151' }}>
                            <LocationOnIcon sx={{ fontSize: 18, mr: 0.5, verticalAlign: 'middle' }} />
                            Dirección asignada
                          </Typography>
                          {p.address_alias && (
                            <Typography variant="body2"><b>Alias:</b> {p.address_alias}</Typography>
                          )}
                          {p.address_line && (
                            <Typography variant="body2">
                              <b>Dirección:</b> {p.address_line}
                              {p.address_city ? `, ${p.address_city}` : ''}
                              {p.address_state ? `, ${p.address_state}` : ''}
                              {p.address_zip ? ` ${p.address_zip}` : ''}
                            </Typography>
                          )}
                          {!p.address_line && p.destination_address && (
                            <Typography variant="body2">
                              <b>Destino:</b> {p.destination_address}
                              {p.destination_city ? `, ${p.destination_city}` : ''}
                              {p.destination_zip ? ` ${p.destination_zip}` : ''}
                            </Typography>
                          )}
                          {p.destination_contact && (
                            <Typography variant="body2"><b>Contacto:</b> {p.destination_contact}</Typography>
                          )}
                          {p.destination_phone && (
                            <Typography variant="body2"><b>Teléfono:</b> {p.destination_phone}</Typography>
                          )}
                          {p.national_carrier && (
                            <Typography variant="body2" sx={{ mt: 1, color: '#6B7280' }}>
                              Paquetería: <b>{p.national_carrier}</b>
                              {p.national_tracking ? ` · Guía: ${p.national_tracking}` : ''}
                            </Typography>
                          )}
                        </Box>
                      ) : (
                        <Alert severity="info" sx={{ bgcolor: '#F3F4F6', color: '#6B7280' }}>
                          Esta guía aún no tiene instrucciones de entrega. No hay nada que revertir.
                        </Alert>
                      )}

                      {hasLabel && (
                        <>
                          <Alert severity="warning" sx={{ mt: 2 }}>
                            ⚠ La guía ya tiene etiqueta de paquetería impresa ({p.national_carrier || 'paquetería'}).
                            La etiqueta debe cancelarse en CEDIS por separado; al revertir aquí NO se toca la etiqueta.
                          </Alert>
                          <FormControlLabel
                            sx={{ mt: 1, alignItems: 'flex-start' }}
                            control={<Checkbox size="small" checked={!!cedisAck[p.id]} onChange={(e) => setCedisAck(prev => ({ ...prev, [p.id]: e.target.checked }))} />}
                            label={<Typography variant="body2">Ya notifiqué a CEDIS, proceder con la cancelación de instrucciones</Typography>}
                          />
                        </>
                      )}
                      {blockedByStatus && (
                        <Alert severity="error" sx={{ mt: 2 }}>
                          ⚠ El paquete está en estado <b>{p.status}</b>. Solo se puede revertir antes de salir a ruta.
                        </Alert>
                      )}

                      <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 2 }}>
                        <Button
                          variant="contained"
                          color="warning"
                          startIcon={<UndoIcon />}
                          disabled={!hasInstr || (hasLabel && !cedisAck[p.id]) || blockedByStatus || revertingId === p.id}
                          onClick={() => { setRevertConfirmPkg(p); setRevertReason(''); }}
                        >
                          {revertingId === p.id ? 'Revirtiendo...' : 'Revertir instrucciones'}
                        </Button>
                      </Box>
                    </CardContent>
                  </Card>
                );
              })}
            </Stack>
          )}
        </Box>
      )}

      {/* Tab 5: Impuestos DHL — lista de gastos con foto */}
      {tab === 5 && (
        <Box sx={{ mt: 1 }}>
          <DhlImportTaxPage expensesOnly />
        </Box>
      )}

      {tab === 6 && (<Box sx={{ mt: 1 }}><CargosExtraPanel /></Box>)}
      {tab === 7 && (<Box sx={{ mt: 1 }}><QuejasPanel /></Box>)}
      {tab === 8 && (<Box sx={{ mt: 1 }}><CastigoPanel /></Box>)}
      {/* Índice 10: el 9 es "Saldo a Favor", que abre un diálogo y no una pestaña. */}
      {tab === 10 && puedeVerPorcentajesXpay && (
        <Box sx={{ mt: 1 }}>
          <EntangledUserServicePricingCard />
        </Box>
      )}

      {/* Dialog de confirmación: Revertir instrucciones */}
      <Dialog open={!!revertConfirmPkg} onClose={() => setRevertConfirmPkg(null)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ bgcolor: '#FFF4EE', color: '#F05A28', display: 'flex', alignItems: 'center', gap: 1 }}>
          <UndoIcon /> Confirmar revertir instrucciones
        </DialogTitle>
        <DialogContent sx={{ pt: 3 }}>
          <Typography variant="body2" sx={{ mb: 2 }}>
            Vas a borrar las instrucciones de entrega de <b>{revertConfirmPkg?.tracking_internal}</b>.
            El cliente verá la guía como "Pendiente de asignar" y deberá capturar dirección y paquetería de nuevo.
          </Typography>
          <Alert severity="info" sx={{ mb: 2 }}>
            La acción queda registrada en el log de auditoría con tu usuario.
          </Alert>
          <TextField
            fullWidth
            multiline
            minRows={2}
            label="Motivo (opcional)"
            placeholder="Ej. Cliente capturó dirección equivocada, solicita cambio de paquetería, etc."
            value={revertReason}
            onChange={(e) => setRevertReason(e.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRevertConfirmPkg(null)}>Cancelar</Button>
          <Button
            variant="contained"
            color="warning"
            startIcon={revertingId ? <CircularProgress size={16} color="inherit" /> : <UndoIcon />}
            onClick={handleConfirmRevert}
            disabled={!!revertingId}
          >
            Sí, revertir
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog de Detalle de Guía */}
      <Dialog open={!!selectedGuia} onClose={() => { setSelectedGuia(null); setResumenGuia(null); }} maxWidth="md" fullWidth>
        <DialogTitle>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <ReceiptLongIcon />
              <Typography variant="h6">Detalle: {selectedGuia?.tracking}</Typography>
            </Box>
            <IconButton onClick={() => { setSelectedGuia(null); setResumenGuia(null); }}>
              <CloseIcon />
            </IconButton>
          </Box>
        </DialogTitle>
        <DialogContent>
          {loadingResumen ? (
            <Box sx={{ textAlign: 'center', py: 4 }}>
              <CircularProgress />
            </Box>
          ) : resumenGuia ? (
            <Box>
              {/* Info del cliente */}
              <Paper sx={{ p: 2, mb: 2, bgcolor: 'grey.50' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                  <PersonIcon color="primary" />
                  <Typography variant="subtitle1" fontWeight={600}>Cliente</Typography>
                </Box>
                <Grid container spacing={2}>
                  <Grid size={{ xs: 6, sm: 3 }}>
                    <Typography variant="caption" color="text.secondary">Casillero</Typography>
                    <Typography variant="body2" fontWeight={700} color="primary.main">
                      📦 {resumenGuia.cliente?.casillero || 'N/A'}
                    </Typography>
                  </Grid>
                  <Grid size={{ xs: 6, sm: 3 }}>
                    <Typography variant="caption" color="text.secondary">Nombre</Typography>
                    <Typography variant="body2" fontWeight={600}>{resumenGuia.cliente?.nombre || 'Sin nombre'}</Typography>
                  </Grid>
                  <Grid size={{ xs: 6, sm: 3 }}>
                    <Typography variant="caption" color="text.secondary">Email</Typography>
                    <Typography variant="body2">{resumenGuia.cliente?.email || '-'}</Typography>
                  </Grid>
                  <Grid size={{ xs: 6, sm: 3 }}>
                    <Typography variant="caption" color="text.secondary">Teléfono</Typography>
                    <Typography variant="body2">{resumenGuia.cliente?.telefono || '-'}</Typography>
                  </Grid>
                </Grid>
              </Paper>

              {/* Info del envío */}
              <Paper sx={{ p: 2, mb: 2 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                  <LocalShippingIcon color="primary" />
                  <Typography variant="subtitle1" fontWeight={600}>Información del Envío</Typography>
                </Box>
                <Grid container spacing={2}>
                  <Grid size={{ xs: 6, sm: 3 }}>
                    <Typography variant="caption" color="text.secondary">Tracking</Typography>
                    <Typography variant="body2" fontWeight={600}>{resumenGuia.guia?.tracking_number || selectedGuia?.tracking}</Typography>
                  </Grid>
                  <Grid size={{ xs: 6, sm: 3 }}>
                    <Typography variant="caption" color="text.secondary">Servicio</Typography>
                    <Chip size="small" label={SERVICE_LABELS[resumenGuia.guia?.servicio] || resumenGuia.guia?.servicio || selectedGuia?.servicio} />
                  </Grid>
                  <Grid size={{ xs: 6, sm: 3 }}>
                    <Typography variant="caption" color="text.secondary">Estatus</Typography>
                    <Chip size="small" label={resumenGuia.guia?.status || resumenGuia.guia?.payment_status || 'N/A'} color={resumenGuia.guia?.payment_status === 'paid' ? 'success' : 'warning'} />
                  </Grid>
                  <Grid size={{ xs: 6, sm: 3 }}>
                    <Typography variant="caption" color="text.secondary">Fecha</Typography>
                    <Typography variant="body2">{resumenGuia.guia?.created_at ? new Date(resumenGuia.guia.created_at).toLocaleDateString() : '-'}</Typography>
                  </Grid>
                  {resumenGuia.guia?.weight && (
                    <Grid size={{ xs: 6, sm: 3 }}>
                      <Typography variant="caption" color="text.secondary">Peso</Typography>
                      <Typography variant="body2">{Number(resumenGuia.guia.weight).toFixed(2)} kg</Typography>
                    </Grid>
                  )}
                  {resumenGuia.guia?.dimensions && (
                    <Grid size={{ xs: 6, sm: 3 }}>
                      <Typography variant="caption" color="text.secondary">Dimensiones</Typography>
                      <Typography variant="body2">{resumenGuia.guia.dimensions}</Typography>
                    </Grid>
                  )}
                  {resumenGuia.guia?.cbm && Number(resumenGuia.guia.cbm) > 0 && (
                    <Grid size={{ xs: 6, sm: 3 }}>
                      <Typography variant="caption" color="text.secondary">CBM</Typography>
                      <Typography variant="body2">{Number(resumenGuia.guia.cbm).toFixed(4)} m³</Typography>
                    </Grid>
                  )}
                  {resumenGuia.guia?.declared_value && (
                    <Grid size={{ xs: 6, sm: 3 }}>
                      <Typography variant="caption" color="text.secondary">Valor Declarado</Typography>
                      <Typography variant="body2">${Number(resumenGuia.guia.declared_value).toLocaleString()}</Typography>
                    </Grid>
                  )}
                </Grid>

                {/* GEX */}
                <Box sx={{ mt: 2, display: 'flex', gap: 2, alignItems: 'center' }}>
                  <Chip
                    icon={<VerifiedIcon />}
                    label={resumenGuia.guia?.has_gex ? `GEX: ${resumenGuia.guia.gex_folio || 'Sí'}` : 'Sin GEX'}
                    color={resumenGuia.guia?.has_gex ? 'success' : 'default'}
                    variant={resumenGuia.guia?.has_gex ? 'filled' : 'outlined'}
                    size="small"
                  />
                </Box>

                {/* Instrucciones de envío */}
                {(resumenGuia.guia?.destination_address || resumenGuia.guia?.delivery_address_id || resumenGuia.guia?.delivery_instructions || resumenGuia.deliveryAddress) ? (
                  <Box sx={{ mt: 2, p: 1.5, bgcolor: '#e3f2fd', borderRadius: 1 }}>
                    <Typography variant="caption" fontWeight={700} color="primary.main">📍 Instrucciones de Envío</Typography>
                    {resumenGuia.guia?.delivery_instructions && (
                      <Typography variant="body2">{resumenGuia.guia.delivery_instructions}</Typography>
                    )}
                    {resumenGuia.deliveryAddress?.full_address && (
                      <Typography variant="body2">{resumenGuia.deliveryAddress.full_address}</Typography>
                    )}
                    {resumenGuia.guia?.destination_address && (
                      <Typography variant="body2">{resumenGuia.guia.destination_address}</Typography>
                    )}
                    {resumenGuia.guia?.destination_city && (
                      <Typography variant="body2" color="text.secondary">{resumenGuia.guia.destination_city}</Typography>
                    )}
                    {resumenGuia.guia?.destination_contact && (
                      <Typography variant="body2" color="text.secondary">👤 {resumenGuia.guia.destination_contact}</Typography>
                    )}
                    {resumenGuia.deliveryAddress?.contact_name && (
                      <Typography variant="body2" color="text.secondary">👤 {resumenGuia.deliveryAddress.contact_name} {resumenGuia.deliveryAddress.contact_phone ? `- ${resumenGuia.deliveryAddress.contact_phone}` : ''}</Typography>
                    )}
                  </Box>
                ) : (
                  <Box sx={{ mt: 2, p: 1.5, bgcolor: '#fff3e0', borderRadius: 1 }}>
                    <Typography variant="caption" color="warning.dark" fontWeight={600}>
                      ⚠️ Sin instrucciones de envío asignadas
                    </Typography>
                  </Box>
                )}
              </Paper>

              {/* Detalle de precio (si hay datos extras) */}
              {(resumenGuia.guia?.air_sale_price || resumenGuia.guia?.pobox_venta_usd || resumenGuia.guia?.import_cost_usd) && (
                <Paper sx={{ p: 2, mb: 2, bgcolor: '#f5f5f5' }}>
                  <Typography variant="subtitle2" fontWeight={600} gutterBottom>
                    <InfoIcon fontSize="small" sx={{ mr: 0.5, verticalAlign: 'middle' }} />
                    Detalle de Precio
                  </Typography>
                  <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0.5 }}>
                    {resumenGuia.guia?.import_cost_usd && (
                      <>
                        <Typography variant="caption">DHL Import USD:</Typography>
                        <Typography variant="caption" align="right" fontWeight={600}>
                          ${Number(resumenGuia.guia.import_cost_usd).toLocaleString('en-US', { minimumFractionDigits: 2 })} USD
                        </Typography>
                        {resumenGuia.guia?.exchange_rate && Number(resumenGuia.guia.exchange_rate) > 0 && (
                          <>
                            <Typography variant="caption" color="text.secondary">Tipo de Cambio:</Typography>
                            <Typography variant="caption" align="right" color="text.secondary">
                              1 USD = ${Number(resumenGuia.guia.exchange_rate).toFixed(2)} MXN
                            </Typography>
                            <Typography variant="caption" fontWeight={600}>Monto en Pesos:</Typography>
                            <Typography variant="caption" align="right" fontWeight={700} color="primary.main">
                              ${(Number(resumenGuia.guia.import_cost_usd) * Number(resumenGuia.guia.exchange_rate)).toLocaleString('en-US', { minimumFractionDigits: 2 })} MXN
                            </Typography>
                          </>
                        )}
                        {resumenGuia.guia?.import_cost_mxn && !resumenGuia.guia?.exchange_rate && (
                          <>
                            <Typography variant="caption" fontWeight={600}>Monto en Pesos:</Typography>
                            <Typography variant="caption" align="right" fontWeight={700} color="primary.main">
                              ${Number(resumenGuia.guia.import_cost_mxn).toLocaleString('en-US', { minimumFractionDigits: 2 })} MXN
                            </Typography>
                          </>
                        )}
                      </>
                    )}
                    {resumenGuia.guia?.national_cost_mxn && Number(resumenGuia.guia.national_cost_mxn) > 0 && (
                      <>
                        <Typography variant="caption">Envío Nacional:</Typography>
                        <Typography variant="caption" align="right" fontWeight={600}>
                          ${Number(resumenGuia.guia.national_cost_mxn).toLocaleString('en-US', { minimumFractionDigits: 2 })} MXN
                        </Typography>
                      </>
                    )}
                    {resumenGuia.guia?.air_sale_price && (
                      <>
                        <Typography variant="caption">Precio Aéreo USD:</Typography>
                        <Typography variant="caption" align="right" fontWeight={600}>
                          ${Number(resumenGuia.guia.air_sale_price).toLocaleString('en-US', { minimumFractionDigits: 2 })} USD
                        </Typography>
                        {resumenGuia.guia?.tc_aereo && Number(resumenGuia.guia.tc_aereo) > 0 && (
                          <>
                            <Typography variant="caption" color="text.secondary">Tipo de Cambio (TDI):</Typography>
                            <Typography variant="caption" align="right" color="text.secondary">
                              1 USD = ${Number(resumenGuia.guia.tc_aereo).toFixed(2)} MXN
                            </Typography>
                            <Typography variant="caption" fontWeight={600}>Monto en Pesos:</Typography>
                            <Typography variant="caption" align="right" fontWeight={700} color="primary.main">
                              ${(Number(resumenGuia.guia.air_sale_price) * Number(resumenGuia.guia.tc_aereo)).toLocaleString('en-US', { minimumFractionDigits: 2 })} MXN
                            </Typography>
                          </>
                        )}
                      </>
                    )}
                    {resumenGuia.guia?.air_price_per_kg && (
                      <>
                        <Typography variant="caption">Tarifa/kg ({resumenGuia.guia?.air_tariff_type || '-'}):</Typography>
                        <Typography variant="caption" align="right">${Number(resumenGuia.guia.air_price_per_kg).toFixed(2)} USD/kg</Typography>
                      </>
                    )}
                    {resumenGuia.guia?.pobox_venta_usd && (
                      <>
                        <Typography variant="caption">PO Box Venta USD:</Typography>
                        <Typography variant="caption" align="right" fontWeight={600}>
                          ${Number(resumenGuia.guia.pobox_venta_usd).toLocaleString('en-US', { minimumFractionDigits: 2 })} USD
                        </Typography>
                      </>
                    )}
                  </Box>
                </Paper>
              )}

              {/* Cambiar tipo de producto (solo DHL) */}
              {String(resumenGuia.guia?.servicio || '').toUpperCase().includes('DHL') && resumenGuia.guia?.id && (
                <Paper sx={{ p: 2, mb: 2, border: '1px solid #FFE0B2' }}>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
                    <Box>
                      <Typography variant="subtitle2" fontWeight={600}>Tipo de producto</Typography>
                      <Chip
                        size="small"
                        label={resumenGuia.guia?.product_type === 'high_value' ? 'Específica' : resumenGuia.guia?.product_type === 'medical' ? 'Artículos médicos' : 'General'}
                        color={resumenGuia.guia?.product_type === 'high_value' ? 'warning' : resumenGuia.guia?.product_type === 'medical' ? 'success' : 'default'}
                      />
                    </Box>
                    {!ptOpen && (
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={() => {
                          setPtValue(resumenGuia.guia?.product_type === 'high_value' ? 'high_value' : resumenGuia.guia?.product_type === 'medical' ? 'medical' : 'standard');
                          setPtPin('');
                          setPtOpen(true);
                          if (resumenGuia.guia?.id) loadPtHistory(resumenGuia.guia.id);
                        }}
                      >
                        Cambiar tipo
                      </Button>
                    )}
                  </Box>
                  {ptOpen && (
                    <Box sx={{ mt: 1.5, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                      <FormControl size="small" fullWidth>
                        <InputLabel>Tipo de producto</InputLabel>
                        <Select value={ptValue} label="Tipo de producto" onChange={(e) => setPtValue(e.target.value as 'standard' | 'high_value' | 'medical')}>
                          <MenuItem value="standard">General</MenuItem>
                          <MenuItem value="high_value">Específica</MenuItem>
                          <MenuItem value="medical">Artículos médicos</MenuItem>
                        </Select>
                      </FormControl>
                      <TextField size="small" type="password" label="PIN de Supervisor" value={ptPin} onChange={(e) => setPtPin(e.target.value)} helperText="Requiere tu PIN de supervisor. El precio se recalcula si la guía no está pagada." />
                      {ptCrearPin && (
                        <CrearPinSupervisor
                          crear={async (pin) => { await api.post('/warehouse/update-supervisor-pin', { new_pin: pin, corto: true }); }}
                          onCreado={(pin) => { setPtPin(pin); setPtCrearPin(false); setSnackbar({ open: true, message: 'PIN creado. Presiona Actualizar para autorizar a tu nombre.', severity: 'success' }); }}
                        />
                      )}
                      <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end' }}>
                        <Button size="small" onClick={() => { setPtOpen(false); setPtPin(''); }} disabled={ptLoading}>Cancelar</Button>
                        <Button size="small" variant="contained" onClick={handleChangeProductType} disabled={ptLoading}>
                          {ptLoading ? 'Actualizando…' : 'Actualizar'}
                        </Button>
                      </Box>
                    </Box>
                  )}
                  {ptHistory.length > 0 && (
                    <Box sx={{ mt: 1.5 }}>
                      <Typography variant="caption" color="text.secondary" fontWeight={600}>Historial de cambios</Typography>
                      {ptHistory.map((h) => (
                        <Typography key={h.id} variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
                          {new Date(h.created_at).toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} · {h.old_type === 'high_value' ? 'Específica' : h.old_type === 'medical' ? 'Artículos médicos' : 'General'} → {h.new_type === 'high_value' ? 'Específica' : h.new_type === 'medical' ? 'Artículos médicos' : 'General'}
                          {h.price_recalculated && h.new_total_mxn != null ? ` · $${Number(h.new_total_mxn).toLocaleString('en-US', { minimumFractionDigits: 2 })}` : ''} · {h.supervisor_name || 'supervisor'}
                        </Typography>
                      ))}
                    </Box>
                  )}
                </Paper>
              )}

              {/* Resumen financiero */}
              <Paper sx={{ p: 2, mb: 2 }}>
                <Typography variant="subtitle1" fontWeight={600} gutterBottom>
                  💰 Resumen Financiero
                </Typography>
                <Divider sx={{ my: 1 }} />
                <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1 }}>
                  <Typography variant="body2">Costo Base (MXN):</Typography>
                  <Typography variant="body2" align="right" fontWeight={600}>
                    ${resumenGuia.resumen.costo_base.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                  </Typography>
                  
                  {(resumenGuia.resumen as any).national_cost > 0 && (
                    <>
                      <Typography variant="body2">+ Envío Nacional:</Typography>
                      <Typography variant="body2" align="right" fontWeight={600}>
                        ${(resumenGuia.resumen as any).national_cost.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      </Typography>
                    </>
                  )}
                  
                  {resumenGuia.resumen.cargos_extra > 0 && (
                    <>
                      <Typography variant="body2" color="error">+ Cargos Extra:</Typography>
                      <Typography variant="body2" align="right" color="error" fontWeight={600}>
                        ${resumenGuia.resumen.cargos_extra.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      </Typography>
                    </>
                  )}
                  
                  {resumenGuia.resumen.descuentos > 0 && (
                    <>
                      <Typography variant="body2" color="success.main">- Descuentos:</Typography>
                      <Typography variant="body2" align="right" color="success.main" fontWeight={600}>
                        ${resumenGuia.resumen.descuentos.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      </Typography>
                    </>
                  )}
                  
                  {resumenGuia.resumen.monto_pagado > 0 && (
                    <>
                      <Typography variant="body2">- Pagado:</Typography>
                      <Typography variant="body2" align="right">
                        ${resumenGuia.resumen.monto_pagado.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      </Typography>
                    </>
                  )}
                  
                  <Divider sx={{ gridColumn: '1/-1', my: 1 }} />
                  
                  <Typography variant="body1" fontWeight={700}>SALDO PENDIENTE:</Typography>
                  <Typography variant="body1" fontWeight={700} align="right" color="error">
                    ${resumenGuia.resumen.saldo_pendiente.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                  </Typography>
                </Box>
              </Paper>

              {/* Lista de ajustes */}
              <Paper sx={{ p: 2 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                  <Typography variant="subtitle1" fontWeight={600}>
                    <HistoryIcon sx={{ mr: 1, verticalAlign: 'middle' }} />
                    Ajustes Aplicados
                  </Typography>
                  <Box sx={{ display: 'flex', gap: 1 }}>
                    <Button
                      size="small"
                      variant="outlined"
                      color="error"
                      startIcon={<AddIcon />}
                      onClick={() => { setAjusteForm({ ...ajusteForm, tipo: 'cargo_extra' }); setAjusteDialog(true); }}
                    >
                      Cargo
                    </Button>
                    <Button
                      size="small"
                      variant="outlined"
                      color="success"
                      startIcon={<RemoveIcon />}
                      onClick={() => { setAjusteForm({ ...ajusteForm, tipo: 'descuento' }); setAjusteDialog(true); }}
                    >
                      Descuento
                    </Button>
                  </Box>
                </Box>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Tipo</TableCell>
                      <TableCell>Concepto</TableCell>
                      <TableCell align="right">Monto</TableCell>
                      <TableCell>Fecha</TableCell>
                      <TableCell></TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {resumenGuia.ajustes.map((ajuste) => (
                      <TableRow key={ajuste.id}>
                        <TableCell>
                          <Chip
                            size="small"
                            icon={ajuste.tipo === 'cargo_extra' ? <AddIcon /> : <RemoveIcon />}
                            label={ajuste.tipo === 'cargo_extra' ? 'Cargo' : 'Descuento'}
                            color={ajuste.tipo === 'cargo_extra' ? 'error' : 'success'}
                          />
                        </TableCell>
                        <TableCell>
                          <Typography variant="body2">{ajuste.concepto}</Typography>
                          {ajuste.notas && (
                            <Typography variant="caption" color="text.secondary">{ajuste.notas}</Typography>
                          )}
                        </TableCell>
                        <TableCell align="right">
                          <Typography
                            variant="body2"
                            fontWeight={600}
                            color={ajuste.tipo === 'cargo_extra' ? 'error' : 'success.main'}
                          >
                            {ajuste.tipo === 'cargo_extra' ? '+' : '-'}${Number(ajuste.monto).toLocaleString('en-US', { minimumFractionDigits: 2 })} {ajuste.moneda || 'MXN'}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography variant="caption">
                            {new Date(ajuste.fecha_registro).toLocaleDateString()}
                          </Typography>
                        </TableCell>
                        <TableCell sx={{ whiteSpace: 'nowrap' }}>
                          {ajuste.tipo === 'cargo_extra' && (
                            <IconButton size="small" title="Corregir monto o concepto" onClick={() => handleEditAjuste(ajuste)}>
                              <EditIcon fontSize="small" />
                            </IconButton>
                          )}
                          <IconButton size="small" color="error" title="Quitar" onClick={() => handleDeleteAjuste(ajuste)}>
                            <RemoveIcon fontSize="small" />
                          </IconButton>
                        </TableCell>
                      </TableRow>
                    ))}
                    {resumenGuia.ajustes.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={5} align="center">
                          <Typography color="text.secondary" variant="body2">
                            No hay ajustes registrados
                          </Typography>
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </Paper>
            </Box>
          ) : null}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setSelectedGuia(null); setResumenGuia(null); }}>
            Cerrar
          </Button>
        </DialogActions>
      </Dialog>
      {/* Dialog de Nuevo Ajuste */}
      <Dialog open={ajusteDialog} onClose={() => setAjusteDialog(false)} maxWidth="sm" fullWidth>
        <DialogTitle>
          {ajusteForm.tipo === 'cargo_extra' ? (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'error.main' }}>
              <AddIcon /> Agregar Cargo Extra
            </Box>
          ) : (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'success.main' }}>
              <RemoveIcon /> Aplicar Descuento
              <Chip size="small" label="Requiere PIN Director" color="warning" />
            </Box>
          )}
        </DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}>
            <FormControl fullWidth>
              <InputLabel>Tipo</InputLabel>
              <Select
                value={ajusteForm.tipo}
                label="Tipo"
                onChange={(e) => setAjusteForm({ ...ajusteForm, tipo: e.target.value as 'cargo_extra' | 'descuento' })}
              >
                <MenuItem value="cargo_extra">Cargo Extra (+)</MenuItem>
                <MenuItem value="descuento">Descuento (-)</MenuItem>
              </Select>
            </FormControl>
            <Box sx={{ display: 'flex', gap: 2 }}>
              <TextField
                label="Monto"
                type="number"
                value={ajusteForm.monto}
                onChange={(e) => setAjusteForm({ ...ajusteForm, monto: e.target.value })}
                InputProps={{
                  startAdornment: <InputAdornment position="start">$</InputAdornment>,
                }}
                sx={{ flex: 1 }}
              />
              <ToggleButtonGroup
                value={ajusteForm.moneda}
                exclusive
                onChange={(_, val) => val && setAjusteForm({ ...ajusteForm, moneda: val })}
                size="small"
              >
                <ToggleButton value="MXN">🇲🇽 MXN</ToggleButton>
                <ToggleButton value="USD">🇺🇸 USD</ToggleButton>
              </ToggleButtonGroup>
            </Box>
            <TextField
              label="Concepto"
              value={ajusteForm.concepto}
              onChange={(e) => setAjusteForm({ ...ajusteForm, concepto: e.target.value })}
              placeholder="Ej: Reempaque, multa almacenaje, cortesía..."
            />
            <TextField
              label="Notas / Motivo"
              multiline
              rows={2}
              value={ajusteForm.notas}
              onChange={(e) => setAjusteForm({ ...ajusteForm, notas: e.target.value })}
              placeholder="Detalle del motivo del ajuste..."
            />
            {ajusteForm.tipo === 'descuento' && (
              <Alert severity="info" icon={<VerifiedIcon />}>
                Los descuentos requieren clave de autorización de un Director o Super Admin.
              </Alert>
            )}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAjusteDialog(false)}>Cancelar</Button>
          <Button
            variant="contained"
            color={ajusteForm.tipo === 'cargo_extra' ? 'error' : 'success'}
            onClick={handleCreateAjuste}
            disabled={!ajusteForm.monto || !ajusteForm.concepto || ajusteLoading}
          >
            {ajusteLoading ? <CircularProgress size={20} /> : ajusteForm.tipo === 'cargo_extra' ? 'Aplicar Cargo' : 'Solicitar Descuento'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog: corregir un cargo extra ya capturado (1056) */}
      <Dialog open={!!ajusteToEdit} onClose={() => setAjusteToEdit(null)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 700 }}>Corregir cargo extra</DialogTitle>
        <DialogContent>
          {ajusteToEdit && (
            <>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                {ajusteToEdit.payment_reference
                  ? <>Este cargo salió como cobro <strong>{ajusteToEdit.payment_reference}</strong>: se actualiza también la cuenta por pagar del cliente, Cobranza y lo que ve el asesor.</>
                  : <>Este cargo está sumado al saldo de la guía: se recalcula el saldo y la cotización que todavía no se paga.</>}
              </Typography>
              <Box sx={{ display: 'flex', gap: 1.5, mb: 2 }}>
                <TextField size="small" label="Monto" type="number" sx={{ width: 160 }}
                  value={editAjusteForm.monto}
                  onChange={(e) => setEditAjusteForm({ ...editAjusteForm, monto: e.target.value })} />
                <FormControl size="small" sx={{ width: 120 }} disabled={!!ajusteToEdit.payment_reference}>
                  <InputLabel>Moneda</InputLabel>
                  <Select label="Moneda" value={editAjusteForm.moneda}
                    onChange={(e) => setEditAjusteForm({ ...editAjusteForm, moneda: String(e.target.value) })}>
                    <MenuItem value="MXN">MXN</MenuItem>
                    <MenuItem value="USD">USD</MenuItem>
                  </Select>
                </FormControl>
              </Box>
              <TextField fullWidth size="small" label="Concepto / motivo" required sx={{ mb: 2 }}
                value={editAjusteForm.concepto}
                onChange={(e) => setEditAjusteForm({ ...editAjusteForm, concepto: e.target.value })} />
              <TextField fullWidth size="small" label="Notas (opcional)" multiline minRows={2}
                value={editAjusteForm.notas}
                onChange={(e) => setEditAjusteForm({ ...editAjusteForm, notas: e.target.value })} />
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAjusteToEdit(null)}>Cancelar</Button>
          <Button variant="contained" onClick={confirmEditAjuste} disabled={editAjusteLoading}>
            {editAjusteLoading ? 'Guardando…' : 'Guardar corrección'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog de confirmación de eliminación */}
      <Dialog open={deleteConfirmDialog} onClose={() => { setDeleteConfirmDialog(false); setAjusteToDelete(null); }} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ color: 'error.main' }}>
          ⚠️ Confirmar Eliminación
        </DialogTitle>
        <DialogContent>
          <Typography variant="body1" gutterBottom>
            ¿Estás seguro de eliminar este {ajusteToDelete?.tipo === 'cargo_extra' ? 'cargo' : 'descuento'}?
          </Typography>
          {ajusteToDelete && (
            <Paper sx={{ p: 2, mt: 2, bgcolor: 'grey.100' }}>
              <Typography variant="body2"><strong>Concepto:</strong> {ajusteToDelete.concepto}</Typography>
              <Typography variant="body2" color={ajusteToDelete.tipo === 'cargo_extra' ? 'error' : 'success.main'}>
                <strong>Monto:</strong> ${Number(ajusteToDelete.monto).toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </Typography>
            </Paper>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setDeleteConfirmDialog(false); setAjusteToDelete(null); }}>
            Cancelar
          </Button>
          <Button variant="contained" color="error" onClick={confirmDeleteAjuste}>
            Sí, Eliminar
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog: Saldo a favor */}
      <Dialog open={saldoDialog} onClose={() => !saldoSubmitting && setSaldoDialog(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <AccountBalanceWalletIcon color="success" />
          Solicitar saldo a favor
        </DialogTitle>
        <DialogContent dividers>
          <Alert severity="info" sx={{ mb: 2 }}>
            La solicitud se envía a Dirección/Admin para verificación. Al aprobarse, el monto se abona
            a la billetera del cliente y queda disponible para sus pagos.
          </Alert>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <Autocomplete
              options={saldoClientOpts}
              loading={saldoClientLoading}
              value={saldoClient}
              onChange={(_, v) => setSaldoClient(v)}
              onInputChange={(_, v) => setSaldoClientQuery(v)}
              filterOptions={(x) => x}
              getOptionLabel={(o) => `${o.full_name || ''}${o.box_id ? ` · ${o.box_id}` : ''} · ${o.email || ''} (#${o.id})`}
              isOptionEqualToValue={(a, b) => a.id === b.id}
              noOptionsText={saldoClientQuery.trim().length < 2 ? 'Escribe al menos 2 caracteres' : 'Sin resultados'}
              renderInput={(params) => (
                <TextField {...params} label="Cliente" placeholder="Buscar nombre, email o box" />
              )}
            />
            <Stack direction="row" spacing={2}>
              <TextField
                label="Monto"
                type="number"
                value={saldoForm.monto}
                onChange={(e) => setSaldoForm(prev => ({ ...prev, monto: e.target.value }))}
                InputProps={{ startAdornment: <InputAdornment position="start">$</InputAdornment> }}
                sx={{ flex: 1 }}
              />
              <FormControl sx={{ minWidth: 110 }}>
                <InputLabel>Moneda</InputLabel>
                <Select
                  label="Moneda"
                  value={saldoForm.moneda}
                  onChange={(e) => setSaldoForm(prev => ({ ...prev, moneda: e.target.value as 'MXN' | 'USD' }))}
                >
                  <MenuItem value="MXN">MXN</MenuItem>
                  <MenuItem value="USD">USD</MenuItem>
                </Select>
              </FormControl>
            </Stack>
            <TextField
              label="Motivo de la aplicación"
              value={saldoForm.motivo}
              onChange={(e) => setSaldoForm(prev => ({ ...prev, motivo: e.target.value }))}
              multiline
              minRows={3}
              placeholder="Explica por qué se otorga este saldo a favor"
              fullWidth
            />
            <Box>
              <Button variant="outlined" component="label" startIcon={<AddIcon />}>
                {saldoFile ? 'Cambiar comprobante' : 'Adjuntar comprobante (foto/PDF)'}
                <input
                  hidden
                  type="file"
                  accept="image/*,application/pdf"
                  onChange={(e) => setSaldoFile(e.target.files?.[0] || null)}
                />
              </Button>
              {saldoFile && (
                <Typography variant="caption" sx={{ display: 'block', mt: 0.5 }} color="text.secondary">
                  📎 {saldoFile.name}
                </Typography>
              )}
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSaldoDialog(false)} disabled={saldoSubmitting}>Cancelar</Button>
          <Button
            variant="contained"
            color="success"
            onClick={handleSubmitSaldoFavor}
            disabled={saldoSubmitting}
            startIcon={saldoSubmitting ? <CircularProgress size={16} color="inherit" /> : <AccountBalanceWalletIcon />}
          >
            Enviar a verificación
          </Button>
        </DialogActions>
      </Dialog>

      {/* Snackbar de feedback */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={4000}
        onClose={() => setSnackbar(prev => ({ ...prev, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={() => setSnackbar(prev => ({ ...prev, open: false }))}
          severity={snackbar.severity}
          variant="filled"
          sx={{ width: '100%' }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>

      {/* Dialog de URL de Abandono */}
      <Dialog open={abandonoDialog} onClose={() => setAbandonoDialog(false)} maxWidth="sm" fullWidth>
        <DialogTitle>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <DrawIcon color="primary" />
            Documento Generado
          </Box>
        </DialogTitle>
        <DialogContent>
          <Alert severity="success" sx={{ mb: 2 }}>
            Se ha generado el documento de abandono exitosamente
          </Alert>
          <Typography variant="body2" gutterBottom>
            Envía este enlace al cliente para que firme digitalmente:
          </Typography>
          <TextField
            fullWidth
            value={abandonoUrl}
            InputProps={{ readOnly: true }}
            onClick={(e) => (e.target as HTMLInputElement).select()}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAbandonoDialog(false)}>Cerrar</Button>
          <Button
            variant="contained"
            onClick={() => {
              navigator.clipboard.writeText(abandonoUrl);
            }}
          >
            Copiar Enlace
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
