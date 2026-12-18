// ============================================
// DASHBOARD - PERSONAL DE MOSTRADOR
// Panel principal para Counter Staff
// ============================================

import { useState, useEffect } from 'react';
import { limpiarEscaneo } from '../utils/scanInput';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Typography,
  Paper,
  Grid,
  Card,
  CardContent,
  CardActionArea,
  CircularProgress,
  Avatar,
  Chip,
  TextField,
  InputAdornment,
  Button,
  List,
  ListItem,
  ListItemText,
  ListItemAvatar,
  Divider,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Snackbar,
  Alert,
} from '@mui/material';
import {
  QrCodeScanner as ScannerIcon,
  Inventory as InventoryIcon,
  AttachMoney as MoneyIcon,
  Person as PersonIcon,
  Search as SearchIcon,
  CheckCircle as CheckCircleIcon,
  AccessTime as AccessTimeIcon,
  Print as PrintIcon,
  LocalAtm as CashIcon,
  AssignmentTurnedIn as DeliveryIcon,
  LocalShipping as ShippingIcon,
  LocalShipping as TruckIcon,
  ArrowBack as BackIcon,
  CreditCard as CardIcon,
  Add as AddIcon,
  Delete as DeleteIcon,
  DirectionsBoat as BoatIcon,
  Payments as PaymentsIcon,
} from '@mui/icons-material';
import useModulePermissions from '../hooks/useModulePermissions';
import api from '../services/api';

// Importar componentes necesarios
import OutboundControlPage from './OutboundControlPage';
import POBoxCajaPage from './POBoxCajaPage';
import ShipmentsPage from './ShipmentsPage';
import ReprintLabelsPage from './ReprintLabelsPage';
import POBoxHubPage from './POBoxHubPage';
import RelabelingModulePage from './RelabelingModulePage';
import UnifiedWarehousePanel from './UnifiedWarehousePanel';

interface CounterStats {
  entregas: {
    pendientes: number;
    realizadas_hoy: number;
    en_espera: number;
  };
  cobros: {
    pendientes: number;
    cobrados_hoy: number;
    monto_cobrado: number;
  };
  recepciones: {
    hoy: number;
    por_registrar: number;
  };
  tdi?: {
    listas_envio: number;
    pdte_tracking: number;
  };
  bodegaChina?: {
    log_pdte_packing: number;
    xpay_pdte_proveedor: number;
  };
}

interface PendingDelivery {
  id: number;
  tracking: string;
  cliente: string;
  box_id: string;
  monto: number;
  status: string;
  llegada: string;
}

export default function DashboardCounterStaff() {
  const { t } = useTranslation();
  // Permisos por módulo para mostrar accesos directos según lo que el usuario puede ver.
  const { allowedModules: airModules } = useModulePermissions('ops_china_air', ['tdi_express', 'tdi_outbound']);
  const { allowedModules: seaAdminModules } = useModulePermissions('admin_china_sea', ['consolidations', 'tcg']);
  const canTdiExpress = airModules.includes('tdi_express') || airModules.includes('tdi_outbound');
  const canMaritimeConsolidations = seaAdminModules.includes('consolidations');
  // El acceso directo al Módulo TCG sale por permiso y no por correo: hoy lo
  // tiene solo tcg@entregax.com, y si mañana dan de alta a otro operador de TCG
  // le aparece solo, sin tocar código (tarea 654).
  const canTcg = seaAdminModules.includes('tcg');
  const [tcgPendientes, setTcgPendientes] = useState(0);
  // Una cuenta de TCG no opera bodega: no etiqueta, no escanea, no entrega pick
  // ups y no le toca ningún KPI de DHL ni de packing list. Se reconoce porque
  // tiene el módulo TCG y ningún permiso de Operaciones, que es justo lo que le
  // distingue de un mostrador de verdad: de los 8 usuarios con este rol, los
  // otros 7 sí traen su permiso ops_.
  const [tieneOperaciones, setTieneOperaciones] = useState(true);
  const soloTcg = canTcg && !tieneOperaciones;
  // Sucursal del usuario: el botón "Pagos a Proveedor" es exclusivo de Bodega China (branch 8).
  const [branchId, setBranchId] = useState<number | null>(null);
  const isBodegaChina = branchId === 8;

  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<CounterStats | null>(null);
  const [pendingDeliveries, setPendingDeliveries] = useState<PendingDelivery[]>([]);
  const [dhlReadyBoxes, setDhlReadyBoxes] = useState<Array<{ id: number; tracking: string; box_id: string | null; client_name: string | null; weight: number }>>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [userName, setUserName] = useState('');
  const [userEmail, setUserEmail] = useState('');

  // Guías extra DHL de Sankie: registro de lo que le debemos (tarea 974).
  // Captura LIBRE + los 3 supuestos. Exclusivo del mostrador de Sankie
  // (china@entregax.com); el backend también lo valida.
  const [sankieOpen, setSankieOpen] = useState(false);
  const [sdGuia, setSdGuia] = useState('');
  const [sdCajas, setSdCajas] = useState('');
  const [sdCostoCaja, setSdCostoCaja] = useState('');
  const [sdMonedaCosto, setSdMonedaCosto] = useState('USD');
  const [sdSupuesto, setSdSupuesto] = useState<number | null>(null);
  const [sdMontoCobrar, setSdMontoCobrar] = useState('');
  const [sdMonedaCobro, setSdMonedaCobro] = useState('USD');
  // Supuesto 4 (tarea 974): acreditar ganancia a Sankie con su CN (credit note).
  const [sdMontoAcreditar, setSdMontoAcreditar] = useState('');
  const [sdMonedaAcreditar, setSdMonedaAcreditar] = useState('USD');
  const [sdCnFile, setSdCnFile] = useState('');
  const [sdCnNombre, setSdCnNombre] = useState('');
  const [sdCliente, setSdCliente] = useState('');
  const [sdNota, setSdNota] = useState('');
  const [sankieBusy, setSankieBusy] = useState(false);
  const [sankieRecientes, setSankieRecientes] = useState<any[]>([]);
  const [sankieTotales, setSankieTotales] = useState<any[]>([]);
  
  // Estados para las acciones rápidas
  const [activeView, setActiveView] = useState<string | null>(null);
  // Guías que ya se pueden mandar a Monterrey. La regla es tener instrucciones;
  // el pago no interviene. Es el mismo endpoint que alimenta la pantalla de
  // salida, así que el número y la lista nunca pueden discrepar de ella.
  const [listas, setListas] = useState<any[]>([]);
  const [listasOpen, setListasOpen] = useState(false);
  // La cola de salidas PO Box es de Hidalgo TX y CEDIS MTY. Para el resto de
  // los mostradores el backend contesta `fuera_de_carril`, y entonces el
  // banner no se pinta: un cero permanente de trabajo ajeno solo estorba.
  const [fueraDeCarril, setFueraDeCarril] = useState(false);
  const [receptionModalOpen, setReceptionModalOpen] = useState(false);
  const [entryWizardOpen, setEntryWizardOpen] = useState(false);
  const [bulkReceiveOpen, setBulkReceiveOpen] = useState(false);
  
  // Estados para el flujo de entrega Pick Up
  const [deliveryModalOpen, setDeliveryModalOpen] = useState(false);
  const [deliveryStep, setDeliveryStep] = useState<'scan' | 'summary' | 'processing'>('scan');
  const [scanTrackingInput, setScanTrackingInput] = useState('');
  const [selectedPackages, setSelectedPackages] = useState<PendingDelivery[]>([]); // Múltiples paquetes
  const [prefilledTracking, setPrefilledTracking] = useState<string | null>(null);
  const [receiverName, setReceiverName] = useState('');
  const [processingPayment, setProcessingPayment] = useState(false);
  
  // Estado para notificaciones
  const [notification, setNotification] = useState<{
    open: boolean;
    message: string;
    severity: 'success' | 'error' | 'warning' | 'info';
  }>({ open: false, message: '', severity: 'info' });

  // Función para mostrar notificaciones
  const showNotification = (message: string, severity: 'success' | 'error' | 'warning' | 'info' = 'info') => {
    setNotification({ open: true, message, severity });
  };

  const handleCloseNotification = () => {
    setNotification(prev => ({ ...prev, open: false }));
  };

  useEffect(() => {
    loadData();
    const user = localStorage.getItem('user');
    if (user) {
      const parsed = JSON.parse(user);
      setUserName(parsed.name?.split(' ')[0] || 'Usuario');
      if (parsed.email) setUserEmail(String(parsed.email).toLowerCase());
      if (parsed.branch_id != null) setBranchId(Number(parsed.branch_id));
    }
    // Confirmar sucursal y correo desde el perfil (por si no está en localStorage).
    api.get('/auth/profile')
      .then(r => {
        const bid = r.data?.user?.branch_id ?? r.data?.branch_id;
        if (bid != null) setBranchId(Number(bid));
        const em = r.data?.user?.email ?? r.data?.email;
        if (em) setUserEmail(String(em).toLowerCase());
      })
      .catch(() => {});
  }, []);

  // ¿Tiene algo en Operaciones? Es el mismo criterio con el que el menú decide
  // si le muestra el botón, para que el dashboard no diga una cosa y el menú
  // otra.
  useEffect(() => {
    api.get('/panels/me')
      .then(r => {
        // OJO: el endpoint devuelve TODOS los paneles activos, cada uno con su
        // can_view en true o false. Mirar solo la llave da siempre que sí; hay
        // que filtrar por can_view, igual que hace el menú.
        const conAcceso: string[] = (r.data?.panels || [])
          .filter((p: any) => p?.can_view)
          .map((p: any) => String(p?.panel_key || ''));
        setTieneOperaciones(conAcceso.some(k => k.startsWith('ops_')));
      })
      .catch(() => setTieneOperaciones(true)); // ante la duda, no se esconde nada
  }, []);

  // Cuántos contenedores esperan un movimiento de TCG. Se pide solo si el
  // usuario tiene el módulo: para los demás el widget ni existe.
  useEffect(() => {
    if (!canTcg) return;
    api.get('/maritime/tcg/resumen')
      .then(r => {
        const d = r.data || {};
        setTcgPendientes((Number(d.cruce) || 0) + (Number(d.transito) || 0) + (Number(d.entrega) || 0));
      })
      .catch(() => setTcgPendientes(0));
  }, [canTcg]);

  const loadData = async () => {
    setLoading(true);
    try {
      const response = await api.get('/dashboard/counter-staff');
      if (response.data) {
        setStats(response.data.stats);
        setPendingDeliveries(response.data.pendingDeliveries || []);
        setDhlReadyBoxes(response.data.dhlReadyBoxes || []);
      }
    } catch (error) {
      console.error('Error cargando dashboard:', error);
      // Estado vacío: nunca mostrar clientes/box_ids ficticios.
      setStats(null);
      setPendingDeliveries([]);
    } finally {
      setLoading(false);
    }
  };

  const getStatusChip = (status: string) => {
    switch (status) {
      case 'listo':
        return <Chip label="LISTO" color="success" size="small" />;
      case 'pendiente_pago':
        return <Chip label="PAGO PENDIENTE" color="warning" size="small" />;
      default:
        return <Chip label={status} size="small" />;
    }
  };

  // Exclusivo del mostrador de Sankie (tarea 974): registrar con qué supuesto de
  // cobro llega cada guía TDX (TDI Express).
  const esSankie = userEmail === 'china@entregax.com';

  const quickActions = [
    ...(esSankie ? [{ icon: <PaymentsIcon sx={{ fontSize: 48 }} />, title: 'Guías extra DHL (deuda Sankie)', color: '#C0392B', action: 'supuesto_sankie' }] : []),
    // Etiquetado y Escáner son trabajo de bodega: una cuenta de TCG no los tiene.
    ...(soloTcg ? [] : [{ icon: <PrintIcon sx={{ fontSize: 48 }} />, title: t('counterDash.actions.labeling'), color: '#F05A28', action: 'relabeling' }]),
    // Escáner Multi-Sucursal: oculto para Bodega China (no aplica a su operación).
    ...(!isBodegaChina && !soloTcg ? [{ icon: <ScannerIcon sx={{ fontSize: 48 }} />, title: t('counterDash.actions.multiScanner'), color: '#2196F3', action: 'scanner_multi' }] : []),
    // Accesos directos según permisos del usuario
    ...(canTdiExpress ? [{ icon: <ShippingIcon sx={{ fontSize: 48 }} />, title: t('counterDash.actions.dhlExpress'), color: '#FFCC00', iconColor: '#D40511', action: 'tdi_express' }] : []),
    ...(canMaritimeConsolidations ? [{ icon: <BoatIcon sx={{ fontSize: 48 }} />, title: t('counterDash.actions.maritime'), color: '#0277BD', action: 'maritime_consolidations' }] : []),
    // Exclusivo Bodega China: acceso a la plataforma de pagos a proveedor (tcmanual).
    ...(isBodegaChina ? [{ icon: <PaymentsIcon sx={{ fontSize: 48 }} />, title: t('counterDash.actions.supplierPay'), color: '#2E7D32', action: 'proveedor_tcmanual' }] : []),
    // Módulo TCG: además del acceso, dice cuántos contenedores están esperando
    // un movimiento suyo. Entrar a contarlos era el paso que sobraba.
    ...(canTcg ? [{
      icon: <TruckIcon sx={{ fontSize: 48 }} />,
      title: 'Módulo TCG',
      color: '#0097A7',
      action: 'tcg',
      badge: tcgPendientes,
      subtitle: tcgPendientes === 0
        ? 'Sin pendientes'
        : `${tcgPendientes} ${tcgPendientes === 1 ? 'contenedor espera' : 'contenedores esperan'} tu movimiento`,
    }] : []),
  ];

  // --- Guías extra DHL de Sankie: lo que le debemos (tarea 974) ---
  const cargarSankieRecientes = () => {
    api.get('/sankie/dhl-deuda').then(r => {
      setSankieRecientes(r.data?.guias || []);
      setSankieTotales(r.data?.totales || []);
    }).catch(() => {});
  };
  const guardarGuiaSankie = async () => {
    if (!sdGuia.trim()) { showNotification('Escribe el número de guía DHL.', 'warning'); return; }
    if (!sdSupuesto) { showNotification('Elige un supuesto (1, 2, 3 o 4).', 'warning'); return; }
    if (sdSupuesto === 3 && !(Number(sdMontoCobrar) > 0)) { showNotification('El supuesto 3 necesita el monto a cobrar al cliente.', 'warning'); return; }
    if (sdSupuesto === 4 && !(Number(sdMontoAcreditar) > 0)) { showNotification('El supuesto 4 necesita el monto a acreditar a Sankie.', 'warning'); return; }
    if (sdSupuesto === 4 && !sdCnFile) { showNotification('El supuesto 4 necesita adjuntar la CN (credit note).', 'warning'); return; }
    setSankieBusy(true);
    try {
      const r = await api.post('/sankie/dhl-deuda', {
        guia_dhl: sdGuia.trim(),
        num_cajas: sdCajas ? Number(sdCajas) : undefined,
        costo_por_caja: sdCostoCaja ? Number(sdCostoCaja) : undefined,
        moneda_costo: sdMonedaCosto,
        supuesto: sdSupuesto,
        monto_cobrar_cliente: sdSupuesto === 3 ? Number(sdMontoCobrar) : undefined,
        moneda_cobro: sdMonedaCobro,
        monto_acreditar: sdSupuesto === 4 ? Number(sdMontoAcreditar) : undefined,
        moneda_acreditar: sdMonedaAcreditar,
        cn_file: sdSupuesto === 4 ? sdCnFile : undefined,
        cliente: sdCliente,
        nota: sdNota,
      });
      showNotification(r.data?.mensaje || 'Guía registrada.', 'success');
      cargarSankieRecientes();
      setSdGuia(''); setSdCajas(''); setSdCostoCaja(''); setSdSupuesto(null); setSdMontoCobrar('');
      setSdMontoAcreditar(''); setSdCnFile(''); setSdCnNombre(''); setSdCliente(''); setSdNota('');
    } catch (e: any) {
      showNotification(e?.response?.data?.error || 'No se pudo registrar.', 'error');
    } finally {
      setSankieBusy(false);
    }
  };

  // Handler para acciones rápidas
  const handleQuickAction = (action: string) => {
    switch (action) {
      case 'supuesto_sankie':
        setSankieOpen(true);
        cargarSankieRecientes();
        break;
      case 'relabeling':
        setActiveView('relabeling');
        break;
      case 'scanner_multi':
        setActiveView('scanner_multi');
        break;
      // Accesos directos a paneles (navegación a nivel App vía evento global)
      case 'tdi_express':
      case 'maritime_consolidations':
      case 'tcg':
        window.dispatchEvent(new CustomEvent('branch-manager-quick-nav', { detail: { action } }));
        break;
      case 'proveedor_tcmanual':
        window.open('https://wireusd.tcmanual.mx/loginchino', '_blank', 'noopener,noreferrer');
        break;
    }
  };

  // Handler para selección en modal de recepción
  const handleReceptionChoice = (choice: 'user' | 'package') => {
    setReceptionModalOpen(false);
    if (choice === 'package') {
      // Abrir modal de recepción paquetería (Recibir Paquetería en serie)
      setBulkReceiveOpen(true);
    } else {
      // Abrir wizard de Entrada (recibir envío de usuario)
      setEntryWizardOpen(true);
    }
  };

  // Continuar al pago
  const handleContinueToPayment = () => {
    if (selectedPackages.length === 0) {
      showNotification('Debes agregar al menos un paquete', 'warning');
      return;
    }
    if (!receiverName.trim()) {
      showNotification('Debes ingresar el nombre de quien recibe el paquete', 'warning');
      return;
    }
    
    // Ir al resumen de pago
    setDeliveryStep('summary');
  };

  // Buscar y agregar paquete por tracking
  const handleSearchAndAddPackage = () => {
    const tracking = scanTrackingInput.trim().toUpperCase();
    if (!tracking) return;
    
    // Verificar si ya está en la lista
    if (selectedPackages.some(p => p.tracking === tracking)) {
      showNotification('Esta guía ya está en la lista', 'warning');
      return;
    }
    
    // Buscar en pendingDeliveries
    const found = pendingDeliveries.find(p => p.tracking === tracking);
    if (found) {
      setSelectedPackages(prev => [...prev, found]);
      setScanTrackingInput('');
      showNotification(`Guía ${tracking} agregada`, 'success');
    } else {
      showNotification('Guía no encontrada en paquetes pendientes', 'warning');
    }
  };

  // Remover paquete de la lista
  const handleRemovePackage = (tracking: string) => {
    setSelectedPackages(prev => prev.filter(p => p.tracking !== tracking));
  };

  // Calcular total en USD
  const calculateTotalUSD = () => {
    return selectedPackages.reduce((sum, pkg) => sum + (pkg.monto || 3), 0);
  };

  // Confirmar pago (efectivo o tarjeta)
  const handleConfirmPayment = async (method: 'efectivo' | 'tarjeta') => {
    if (method === 'efectivo') {
      // Ir a Caja PO Box con las guías pre-cargadas
      setDeliveryModalOpen(false);
      // Por ahora solo pasamos la primera guía, pero se podrÃa modificar para múltiples
      setPrefilledTracking(selectedPackages.map(p => p.tracking).join(','));
      setActiveView('collect');
      resetDeliveryState();
    } else {
      // Tarjeta - Confirmar pago directamente para todas las guías
      setProcessingPayment(true);
      try {
        // Procesar cada paquete
        const trackings = selectedPackages.map(p => p.tracking);
        const response = await api.post('/admin/finance/confirm-payment-bulk', {
          referencias: trackings,
          metodo_confirmacion: 'tarjeta',
          notas: `Pago con tarjeta en mostrador - ${trackings.length} paquetes - Recibido por: ${receiverName}`,
          received_by: receiverName,
          monto_total_usd: calculateTotalUSD()
        });
        
        if (response.data.success) {
          setDeliveryModalOpen(false);
          showNotification(`✅ ${trackings.length} paquete(s) entregados y pagados con tarjeta`, 'success');
          loadData();
        }
      } catch (error) {
        console.error('Error confirmando pago:', error);
        const err = error as { response?: { data?: { error?: string } }; message?: string };
        showNotification('Error al confirmar pago: ' + (err.response?.data?.error || err.message), 'error');
      } finally {
        setProcessingPayment(false);
        resetDeliveryState();
      }
    }
  };

  // Reset estado de entrega
  const resetDeliveryState = () => {
    setDeliveryStep('scan');
    setSelectedPackages([]);
    setScanTrackingInput('');
    setReceiverName('');
  };

  // Cerrar modal de entrega
  const handleCloseDeliveryModal = () => {
    setDeliveryModalOpen(false);
    resetDeliveryState();
  };

  useEffect(() => {
    api.get('/packages/outbound-ready')
      .then((r: any) => {
        setListas(r.data?.packages || []);
        setFueraDeCarril(r.data?.fuera_de_carril === true);
      })
      .catch(() => setListas([]));
  }, [activeView]);

  const diasEsperando = (p: any): number => {
    const desde = p.instructions_assigned_at || p.received_at;
    if (!desde) return 0;
    return Math.max(0, Math.floor((Date.now() - new Date(desde).getTime()) / 86400000));
  };

  // Volver al dashboard
  const handleBackToDashboard = () => {
    setActiveView(null);
    setEntryWizardOpen(false);
    setBulkReceiveOpen(false);
    setPrefilledTracking(null);
  };

  if (loading) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" minHeight="400px">
        <CircularProgress />
      </Box>
    );
  }

  // Si hay una vista activa, mostrarla con opción de volver
  if (activeView) {
    return (
      <Box sx={{ p: 3 }}>
        {/* Botón volver */}
        <Box sx={{ mb: 2 }}>
          <Chip
            icon={<BackIcon />}
            label={t('counterDash.backToDashboard')}
            onClick={handleBackToDashboard}
            sx={{ cursor: 'pointer' }}
            color="primary"
            variant="outlined"
          />
        </Box>

        {/* Renderizar vista correspondiente */}
        {activeView === 'exit' && <OutboundControlPage />}
        {activeView === 'collect' && (
          <POBoxCajaPage 
            initialSearchRef={prefilledTracking} 
            onPaymentConfirmed={() => {
              setActiveView(null);
              setPrefilledTracking(null);
              loadData();
            }}
          />
        )}
        {activeView === 'print' && <ReprintLabelsPage />}
        {activeView === 'relabeling' && <RelabelingModulePage onBack={handleBackToDashboard} />}
        {activeView === 'scanner_multi' && <UnifiedWarehousePanel />}
      </Box>
    );
  }

  // Si se abre el wizard de entrada (recibir envío de usuario)
  if (entryWizardOpen) {
    return (
      <Box sx={{ p: 3 }}>
        {/* Botón volver */}
        <Box sx={{ mb: 2 }}>
          <Chip
            icon={<BackIcon />}
            label={t('counterDash.backToDashboard')}
            onClick={handleBackToDashboard}
            sx={{ cursor: 'pointer' }}
            color="primary"
            variant="outlined"
          />
        </Box>

        {/* ShipmentsPage con wizard abierto - Entrada de usuario */}
        <ShipmentsPage users={[]} warehouseLocation="usa_pobox" openWizardOnMount={true} />
      </Box>
    );
  }

  // Si se abre recepción paquetería en serie (wizard de 2 pasos)
  if (bulkReceiveOpen) {
    return (
      <Box sx={{ p: 3 }}>
        {/* Botón volver */}
        <Box sx={{ mb: 2 }}>
          <Chip
            icon={<BackIcon />}
            label={t('counterDash.backToDashboard')}
            onClick={handleBackToDashboard}
            sx={{ cursor: 'pointer' }}
            color="primary"
            variant="outlined"
          />
        </Box>

        {/* POBoxHubPage con wizard de recepción abierto */}
        <POBoxHubPage openBulkReceiveOnMount={true} onBack={handleBackToDashboard} />
      </Box>
    );
  }

  return (
    <Box sx={{ p: 3 }}>
      {/* Modal de selección: Usuario o Paquetería */}
      <Dialog 
        open={receptionModalOpen} 
        onClose={() => setReceptionModalOpen(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle sx={{ textAlign: 'center', pb: 1 }}>
          <InventoryIcon sx={{ fontSize: 48, color: '#FF9800', mb: 1 }} />
          <Typography variant="h5" fontWeight="bold">
            ¿Qué tipo de recepción?
          </Typography>
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" textAlign="center" sx={{ mb: 3 }}>
            Selecciona el tipo de recepción que deseas realizar
          </Typography>
          
          <Grid container spacing={2}>
            {/* Opción Usuario */}
            <Grid size={{ xs: 6 }}>
              <Card 
                sx={{ 
                  height: '100%',
                  cursor: 'pointer',
                  transition: 'all 0.2s',
                  '&:hover': { 
                    transform: 'translateY(-4px)',
                    boxShadow: 4,
                    borderColor: '#2196F3',
                  },
                  border: '2px solid transparent',
                }}
                onClick={() => handleReceptionChoice('user')}
              >
                <CardActionArea sx={{ p: 3, textAlign: 'center' }}>
                  <Avatar 
                    sx={{ 
                      bgcolor: '#2196F3', 
                      width: 72, 
                      height: 72, 
                      mx: 'auto', 
                      mb: 2 
                    }}
                  >
                    <PersonIcon sx={{ fontSize: 40 }} />
                  </Avatar>
                  <Typography variant="h6" fontWeight="bold">Usuario</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Recibir envío que trae un cliente
                  </Typography>
                </CardActionArea>
              </Card>
            </Grid>

            {/* Opción Paquetería */}
            <Grid size={{ xs: 6 }}>
              <Card 
                sx={{ 
                  height: '100%',
                  cursor: 'pointer',
                  transition: 'all 0.2s',
                  '&:hover': { 
                    transform: 'translateY(-4px)',
                    boxShadow: 4,
                    borderColor: '#FF9800',
                  },
                  border: '2px solid transparent',
                }}
                onClick={() => handleReceptionChoice('package')}
              >
                <CardActionArea sx={{ p: 3, textAlign: 'center' }}>
                  <Avatar 
                    sx={{ 
                      bgcolor: '#FF9800', 
                      width: 72, 
                      height: 72, 
                      mx: 'auto', 
                      mb: 2 
                    }}
                  >
                    <ShippingIcon sx={{ fontSize: 40 }} />
                  </Avatar>
                  <Typography variant="h6" fontWeight="bold">Paquetería</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Recepción en serie de courier
                  </Typography>
                </CardActionArea>
              </Card>
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions sx={{ justifyContent: 'center', pb: 3 }}>
          <Button onClick={() => setReceptionModalOpen(false)} color="inherit">
            Cancelar
          </Button>
        </DialogActions>
      </Dialog>

      {/* Header con Buscador */}
      <Box sx={{ mb: 4 }}>
        <Typography variant="h4" fontWeight={700} gutterBottom>
          {t('counterDash.greetingPre')}<span style={{ color: '#F05A28' }}>{userName}</span>{t('counterDash.greetingPost')} 🎯
        </Typography>

        {/* Buscador Principal. Busca paquetes de CUALQUIER cliente por nombre
            o casillero, asi que no se le pone enfrente a una cuenta de tercero. */}
        {!soloTcg && (
        <Paper sx={{ p: 2, mt: 2 }}>
          <TextField
            fullWidth
            placeholder={t('counterDash.searchPlaceholder')}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon color="action" />
                </InputAdornment>
              ),
              endAdornment: (
                <InputAdornment position="end">
                  <Button variant="contained" size="small" startIcon={<ScannerIcon />}>
                    {t('counterDash.scan')}
                  </Button>
                </InputAdornment>
              ),
            }}
            sx={{
              '& .MuiOutlinedInput-root': {
                borderRadius: 3,
                bgcolor: 'grey.50',
              }
            }}
          />
        </Paper>
        )}
      </Box>

      {/* Guías listas para enviar. Solo para quien trabaja esa cola.
          Aparecer en la pantalla de salida no bastaba: entre las que llevan ahí
          semanas se pierde la que se volvió enviable hoy. Este widget pone el
          número enfrente y lleva directo a armar la consolidación.
          Una cuenta de TCG no arma salidas: no lo ve. */}
      {!soloTcg && !fueraDeCarril && (
      <Paper
        onClick={() => listas.length > 0 && setListasOpen(true)}
        sx={{
          p: 2.5, mb: 3, borderRadius: 3, display: 'flex', alignItems: 'center', gap: 2,
          cursor: listas.length > 0 ? 'pointer' : 'default',
          background: listas.length > 0
            ? 'linear-gradient(135deg, #2E7D46 0%, #43A047 100%)'
            : 'linear-gradient(135deg, #90A4AE 0%, #B0BEC5 100%)',
          color: '#fff',
          '&:hover': listas.length > 0 ? { filter: 'brightness(1.06)' } : {},
        }}
      >
        <ShippingIcon sx={{ fontSize: 44 }} />
        <Box sx={{ flex: 1 }}>
          <Typography variant="h3" fontWeight={900} lineHeight={1}>{listas.length}</Typography>
          <Typography variant="body1" fontWeight={700}>
            {listas.length === 1 ? 'guía lista para enviar' : 'guías listas para enviar'}
          </Typography>
          {listas.length > 0 && (
            <Typography variant="caption" sx={{ opacity: 0.9 }}>
              Toca para verlas y armar la salida
            </Typography>
          )}
        </Box>
        {listas.length > 0 && (
          <Button variant="contained" size="large"
            onClick={(e) => { e.stopPropagation(); setActiveView('exit'); }}
            sx={{ bgcolor: '#fff', color: '#2E7D46', fontWeight: 800, '&:hover': { bgcolor: '#F1F8E9' } }}>
            SALIDA
          </Button>
        )}
      </Paper>
      )}

      <Dialog open={listasOpen} onClose={() => setListasOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 800 }}>
          📦 {listas.length} {listas.length === 1 ? 'guía lista' : 'guías listas'} para enviar
        </DialogTitle>
        <DialogContent dividers>
          {listas.map((p: any) => {
            const d = diasEsperando(p);
            return (
              <Box key={p.id} sx={{ py: 1, borderBottom: '1px solid #F0F0F0', display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography fontWeight={700} sx={{ fontFamily: 'monospace' }}>{p.tracking_internal}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {p.box_id || 's/casillero'} · {p.total_boxes || 1} caja{(p.total_boxes || 1) === 1 ? '' : 's'}
                  </Typography>
                </Box>
                <Chip size="small"
                  label={d <= 0 ? 'lista hoy' : `${d} día${d === 1 ? '' : 's'}`}
                  sx={{ height: 20, fontWeight: 700,
                        bgcolor: d >= 2 ? '#C62828' : '#E8F5E9', color: d >= 2 ? '#fff' : '#2E7D46' }} />
              </Box>
            );
          })}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setListasOpen(false)}>Cerrar</Button>
          <Button variant="contained" startIcon={<ShippingIcon />}
            onClick={() => { setListasOpen(false); setActiveView('exit'); }}
            sx={{ bgcolor: '#2E7D46', '&:hover': { bgcolor: '#1B5E20' } }}>
            Salida
          </Button>
        </DialogActions>
      </Dialog>

      {/* KPIs Principales — ocultos para rol mostrador (counter_staff) */}

      {/* Acciones Rápidas */}
      <Paper sx={{ p: 3, mb: 4 }}>
        <Typography variant="h6" fontWeight="bold" gutterBottom>
          ⚡ {t('counterDash.quickActions')}
        </Typography>
        <Grid container spacing={2}>
          {quickActions.map((action, index) => (
            <Grid size={{ xs: 6, sm: 3 }} key={index}>
              <Card 
                sx={{ 
                  height: '100%',
                  transition: 'all 0.2s',
                  '&:hover': { 
                    transform: 'translateY(-4px)',
                    boxShadow: 4,
                  }
                }}
              >
                <CardActionArea 
                  sx={{ p: 3, textAlign: 'center' }}
                  onClick={() => handleQuickAction(action.action)}
                >
                  <Avatar
                    sx={{
                      bgcolor: action.color,
                      color: (action as any).iconColor || undefined,
                      width: 72,
                      height: 72,
                      mx: 'auto',
                      mb: 2,
                      boxShadow: 2,
                    }}
                  >
                    {action.icon}
                  </Avatar>
                  <Typography variant="subtitle1" fontWeight="bold">{action.title}</Typography>
                  {/* Cuántos esperan un movimiento. El número va aquí para no
                      tener que entrar al módulo solo a contarlos. */}
                  {(action as any).badge !== undefined && (
                    <>
                      <Typography sx={{
                        fontSize: 30, fontWeight: 900, lineHeight: 1.1,
                        color: (action as any).badge > 0 ? action.color : '#9E9E9E',
                      }}>
                        {(action as any).badge}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                        {(action as any).subtitle}
                      </Typography>
                    </>
                  )}
                </CardActionArea>
              </Card>
            </Grid>
          ))}
        </Grid>
      </Paper>

      {/* Indicadores TDI Express (bodega China). Una cuenta de TCG no opera
          ninguno de estos: ni DHL, ni packing list, ni pagos a proveedor. */}
      {!soloTcg && (
      <Grid container spacing={2} sx={{ mb: 3 }}>
        {[
          { label: t('counterDash.widgets.readyDhl'), value: stats?.tdi?.listas_envio ?? 0, color: '#F9A825', action: 'tdi_outbound' },
          { label: t('counterDash.widgets.pendingDhlTracking'), value: stats?.tdi?.pdte_tracking ?? 0, color: '#C1272D', action: 'awb_update' },
          { label: t('counterDash.widgets.logPendingPacking'), value: stats?.bodegaChina?.log_pdte_packing ?? 0, color: '#B8860B', action: 'maritime_consolidations' as string | undefined, url: undefined as string | undefined },
          { label: t('counterDash.widgets.pendingSupplierPay'), value: stats?.bodegaChina?.xpay_pdte_proveedor ?? 0, color: '#1565C0', action: undefined as string | undefined, url: 'https://wireusd.tcmanual.mx/loginchino' as string | undefined },
        ].map((w) => (
          <Grid size={{ xs: 6, md: 3 }} key={w.label}>
            <Card
              sx={{ borderRadius: 2, border: '1px solid #ECECEC', overflow: 'hidden', cursor: (w.action || w.url) ? 'pointer' : 'default', transition: 'box-shadow .15s', ...((w.action || w.url) ? { '&:hover': { boxShadow: 3 } } : {}) }}
              onClick={
                w.url ? () => window.open(w.url, '_blank', 'noopener,noreferrer')
                : w.action ? () => window.dispatchEvent(new CustomEvent('branch-manager-quick-nav', { detail: { action: w.action } }))
                : undefined
              }
            >
              <Box sx={{ height: 4, bgcolor: w.color }} />
              <CardContent>
                <Typography variant="caption" sx={{ color: '#6B7280', fontWeight: 600 }}>{w.label}</Typography>
                <Typography variant="h4" fontWeight="bold" sx={{ color: w.color }}>{w.value}</Typography>
              </CardContent>
            </Card>
          </Grid>
        ))}
      </Grid>
      )}

      {/* Bodega China: listado de guías listas para envío a México (DHL).
          Resto de mostradores: PickUp listos para entrega.
          Una cuenta de TCG no entrega en mostrador, así que no ve ninguna. */}
      {soloTcg ? null : isBodegaChina ? (
      <Paper sx={{ p: 3 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
          <Typography variant="h6" fontWeight="bold">
            📦 {t('counterDash.readyToMexicoTitle')}
          </Typography>
          <Chip label={t('counterDash.waiting', { n: dhlReadyBoxes.length })} color="primary" />
        </Box>

        <List>
          {dhlReadyBoxes.map((b, index) => (
            <Box key={b.id}>
              <ListItem sx={{ py: 1.5, borderRadius: 2, '&:hover': { bgcolor: 'action.hover' } }}
                secondaryAction={<Chip label={`${b.weight.toFixed(1)} kg`} size="small" color="info" />}>
                <ListItemAvatar>
                  <Avatar sx={{ bgcolor: 'success.main' }}><InventoryIcon /></Avatar>
                </ListItemAvatar>
                <ListItemText
                  primary={<Typography variant="subtitle2" fontWeight="bold" sx={{ fontFamily: 'monospace' }}>{b.tracking}</Typography>}
                  secondary={
                    <Typography variant="body2" component="span" color="text.secondary">
                      <PersonIcon sx={{ fontSize: 14, mr: 0.5, verticalAlign: 'middle' }} />
                      {(b.client_name || '—')}{b.box_id ? ` • ${b.box_id}` : ''}
                    </Typography>
                  }
                />
              </ListItem>
              {index < dhlReadyBoxes.length - 1 && <Divider variant="inset" component="li" />}
            </Box>
          ))}
        </List>

        {dhlReadyBoxes.length === 0 && (
          <Box sx={{ textAlign: 'center', py: 4 }}>
            <CheckCircleIcon sx={{ fontSize: 64, color: 'success.main', mb: 2 }} />
            <Typography variant="h6" color="text.secondary">
              {t('counterDash.noReadyBoxes')}
            </Typography>
          </Box>
        )}
      </Paper>
      ) : (
      <Paper sx={{ p: 3 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
          <Typography variant="h6" fontWeight="bold">
            📦 {t('counterDash.pickupTitle')}
          </Typography>
          <Chip label={t('counterDash.waiting', { n: pendingDeliveries.length })} color="primary" />
        </Box>

        <List>
          {pendingDeliveries.map((delivery, index) => (
            <Box key={delivery.id}>
              <ListItem
                sx={{
                  py: 2,
                  borderRadius: 2,
                  '&:hover': { bgcolor: 'action.hover' },
                }}
                secondaryAction={
                  <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                    <Chip 
                      label={`$${delivery.monto} USD`} 
                      color="success"
                      size="small"
                      icon={<MoneyIcon />}
                    />
                  </Box>
                }
              >
                <ListItemAvatar>
                  <Avatar sx={{ bgcolor: delivery.status === 'listo' ? 'success.main' : 'warning.main' }}>
                    <InventoryIcon />
                  </Avatar>
                </ListItemAvatar>
                <ListItemText
                  primary={
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Typography variant="subtitle2" fontWeight="bold">{delivery.tracking}</Typography>
                      {getStatusChip(delivery.status)}
                    </Box>
                  }
                  secondary={
                    <>
                      <Typography variant="body2" component="span">
                        <PersonIcon sx={{ fontSize: 14, mr: 0.5, verticalAlign: 'middle' }} />
                        {delivery.cliente} • {delivery.box_id}
                      </Typography>
                      <br />
                      <Typography variant="caption" color="text.secondary">
                        <AccessTimeIcon sx={{ fontSize: 12, mr: 0.5, verticalAlign: 'middle' }} />
                        Llegó {delivery.llegada}
                      </Typography>
                    </>
                  }
                />
              </ListItem>
              {index < pendingDeliveries.length - 1 && <Divider variant="inset" component="li" />}
            </Box>
          ))}
        </List>

        {pendingDeliveries.length === 0 && (
          <Box sx={{ textAlign: 'center', py: 4 }}>
            <CheckCircleIcon sx={{ fontSize: 64, color: 'success.main', mb: 2 }} />
            <Typography variant="h6" color="text.secondary">
              {t('counterDash.noPending')}
            </Typography>
          </Box>
        )}
      </Paper>
      )}

      {/* ============ MODAL DE ENTREGA PICK UP ============ */}
      <Dialog 
        open={deliveryModalOpen} 
        onClose={handleCloseDeliveryModal}
        maxWidth="md"
        fullWidth
      >
        <DialogTitle sx={{ bgcolor: '#4CAF50', color: 'white', display: 'flex', alignItems: 'center', gap: 1 }}>
          <DeliveryIcon />
          {deliveryStep === 'scan' ? 'Entregar Paquetes - Agregar Guías' : 'Resumen de Pago'}
        </DialogTitle>
        <DialogContent sx={{ mt: 2 }}>
          {deliveryStep === 'scan' && (
            <Box>
              <Typography variant="body1" sx={{ mb: 2 }}>
                Agrega las guías de los paquetes a entregar:
              </Typography>
              
              {/* Lista de paquetes seleccionados */}
              {selectedPackages.length > 0 && (
                <Paper sx={{ p: 2, mb: 2, bgcolor: '#e8f5e9' }}>
                  <Typography variant="subtitle2" color="text.secondary" sx={{ mb: 1 }}>
                    Paquetes a entregar ({selectedPackages.length}):
                  </Typography>
                  {selectedPackages.map((pkg, idx) => (
                    <Box key={pkg.tracking} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', py: 0.5, borderBottom: idx < selectedPackages.length - 1 ? '1px solid #c8e6c9' : 'none' }}>
                      <Box>
                        <Typography variant="body2" fontWeight="bold">{pkg.tracking}</Typography>
                        <Typography variant="caption" color="text.secondary">
                          {pkg.cliente} • {pkg.box_id}
                        </Typography>
                      </Box>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        <Chip label={`$${pkg.monto || 3} USD`} color="success" size="small" />
                        <Button 
                          size="small" 
                          color="error" 
                          onClick={() => handleRemovePackage(pkg.tracking)}
                          sx={{ minWidth: 'auto', p: 0.5 }}
                        >
                          <DeleteIcon fontSize="small" />
                        </Button>
                      </Box>
                    </Box>
                  ))}
                  <Divider sx={{ my: 1 }} />
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Typography variant="subtitle1" fontWeight="bold">Total:</Typography>
                    <Typography variant="h6" color="success.main" fontWeight="bold">
                      ${calculateTotalUSD()} USD
                    </Typography>
                  </Box>
                </Paper>
              )}
              
              {/* Campo para agregar guías */}
              <Box sx={{ display: 'flex', gap: 1, mb: 2 }}>
                <TextField
                  fullWidth
                  label="Escanear guía"
                  value={scanTrackingInput}
                  onChange={(e) => setScanTrackingInput(limpiarEscaneo(e.target.value).toUpperCase())}
                  placeholder="Escanear o escribir número de guía..."
                  autoFocus
                  InputProps={{
                    startAdornment: (
                      <InputAdornment position="start">
                        <ScannerIcon />
                      </InputAdornment>
                    ),
                  }}
                  onKeyPress={(e) => {
                    if (e.key === 'Enter') handleSearchAndAddPackage();
                  }}
                />
                <Button 
                  variant="outlined" 
                  color="primary"
                  onClick={handleSearchAndAddPackage}
                  disabled={!scanTrackingInput.trim()}
                  startIcon={<AddIcon />}
                >
                  Agregar
                </Button>
              </Box>
              
              <TextField
                fullWidth
                label="Nombre de quien recibe *"
                value={receiverName}
                onChange={(e) => setReceiverName(e.target.value)}
                placeholder="Nombre completo de quien recoge el paquete"
                InputProps={{
                  startAdornment: (
                    <InputAdornment position="start">
                      <PersonIcon />
                    </InputAdornment>
                  ),
                }}
              />
            </Box>
          )}
          
          {deliveryStep === 'summary' && (
            <Box>
              <Paper sx={{ p: 3, mb: 3, bgcolor: '#fff3e0', border: '2px solid #ff9800' }}>
                <Typography variant="h6" sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 1 }}>
                  <CheckCircleIcon color="success" />
                  Resumen de Entrega
                </Typography>
                
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  📝 Recibe: <strong>{receiverName}</strong>
                </Typography>
                
                <Divider sx={{ my: 2 }} />
                
                <Typography variant="subtitle2" sx={{ mb: 1 }}>Guías incluidas en este pago:</Typography>
                {selectedPackages.map((pkg) => (
                  <Box key={pkg.tracking} sx={{ display: 'flex', justifyContent: 'space-between', py: 1, borderBottom: '1px solid #ffe0b2' }}>
                    <Box>
                      <Typography variant="body1" fontWeight="bold">{pkg.tracking}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {pkg.cliente} • Paquete recibido: Hidalgo TX
                      </Typography>
                    </Box>
                    <Typography variant="body1" fontWeight="bold" color="success.main">
                      ${pkg.monto || 3} USD
                    </Typography>
                  </Box>
                ))}
                
                <Divider sx={{ my: 2 }} />
                
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Typography variant="h6">MONTO TOTAL A COBRAR:</Typography>
                  <Typography variant="h4" color="error.main" fontWeight="bold">
                    ${calculateTotalUSD()} USD
                  </Typography>
                </Box>
              </Paper>
              
              <Typography variant="h6" sx={{ mb: 2, textAlign: 'center' }}>
                ¿Cómo desea pagar el cliente?
              </Typography>
              
              <Box sx={{ display: 'flex', gap: 2 }}>
                <Box sx={{ flex: 1 }}>
                  <Card 
                    sx={{ 
                      cursor: processingPayment ? 'not-allowed' : 'pointer', 
                      transition: 'all 0.2s',
                      opacity: processingPayment ? 0.5 : 1,
                      '&:hover': { transform: processingPayment ? 'none' : 'scale(1.02)', boxShadow: 4 }
                    }}
                    onClick={() => !processingPayment && handleConfirmPayment('efectivo')}
                  >
                    <CardActionArea sx={{ p: 3, textAlign: 'center' }} disabled={processingPayment}>
                      <CashIcon sx={{ fontSize: 64, color: '#4CAF50', mb: 1 }} />
                      <Typography variant="h6">Efectivo</Typography>
                      <Typography variant="caption" color="text.secondary">
                        Ir a Caja PO Box
                      </Typography>
                    </CardActionArea>
                  </Card>
                </Box>
                <Box sx={{ flex: 1 }}>
                  <Card 
                    sx={{ 
                      cursor: processingPayment ? 'not-allowed' : 'pointer', 
                      transition: 'all 0.2s',
                      opacity: processingPayment ? 0.5 : 1,
                      '&:hover': { transform: processingPayment ? 'none' : 'scale(1.02)', boxShadow: 4 }
                    }}
                    onClick={() => !processingPayment && handleConfirmPayment('tarjeta')}
                  >
                    <CardActionArea sx={{ p: 3, textAlign: 'center' }} disabled={processingPayment}>
                      <CardIcon sx={{ fontSize: 64, color: '#2196F3', mb: 1 }} />
                      <Typography variant="h6">Tarjeta</Typography>
                      <Typography variant="caption" color="text.secondary">
                        Confirmar pago directo
                      </Typography>
                    </CardActionArea>
                  </Card>
                </Box>
              </Box>
              
              {processingPayment && (
                <Box sx={{ display: 'flex', justifyContent: 'center', mt: 2 }}>
                  <CircularProgress size={24} sx={{ mr: 1 }} />
                  <Typography>Procesando pago...</Typography>
                </Box>
              )}
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={handleCloseDeliveryModal} color="inherit" disabled={processingPayment}>
            Cancelar
          </Button>
          {deliveryStep === 'scan' && (
            <Button 
              variant="contained" 
              color="success"
              onClick={handleContinueToPayment}
              disabled={selectedPackages.length === 0 || !receiverName.trim()}
            >
              Continuar al Pago ({selectedPackages.length} paquete{selectedPackages.length > 1 ? 's' : ''})
            </Button>
          )}
          {deliveryStep === 'summary' && (
            <Button 
              variant="outlined" 
              onClick={() => setDeliveryStep('scan')}
              disabled={processingPayment}
            >
              Volver a Editar
            </Button>
          )}
        </DialogActions>
      </Dialog>

      {/* Guías extra DHL de Sankie: registro de lo que le debemos (tarea 974) */}
      <Dialog open={sankieOpen} onClose={() => setSankieOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 800 }}>
          🇨🇳 Guías extra DHL — lo que le debemos a Sankie
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Captura cada guía extra que mandó Sankie por DHL. Solo sirve para llevar la cuenta de lo que le debemos; no cobra al cliente.
          </Typography>

          {/* Total de lo que le debemos */}
          {sankieTotales.length > 0 && (
            <Box sx={{ bgcolor: '#FDECEA', border: '1px solid #F5B7B1', borderRadius: 2, p: 1.25, mb: 1.5 }}>
              <Typography variant="caption" sx={{ fontWeight: 700, color: '#922B21' }}>LE DEBEMOS A SANKIE (sin saldar)</Typography>
              {sankieTotales.map((t, i) => (
                <Typography key={i} sx={{ fontWeight: 900, color: '#C0392B', fontSize: 20 }}>
                  {t.moneda} {Number(t.total).toLocaleString('es-MX', { minimumFractionDigits: 2 })}
                  <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>({t.guias} guías)</Typography>
                </Typography>
              ))}
            </Box>
          )}

          <Box sx={{ display: 'flex', gap: 1, mb: 1 }}>
            <TextField fullWidth size="small" label="Guía DHL" value={sdGuia} onChange={e => setSdGuia(e.target.value)} />
            <TextField size="small" type="number" label="Cajas" value={sdCajas} onChange={e => setSdCajas(e.target.value)} sx={{ width: 90 }} />
          </Box>

          <Box sx={{ display: 'flex', gap: 1, mb: 1, alignItems: 'center' }}>
            <TextField size="small" type="number" label="Costo por caja (lo que le debemos)" value={sdCostoCaja} onChange={e => setSdCostoCaja(e.target.value)} sx={{ flex: 1 }} />
            {['USD', 'MXN'].map(m => (
              <Button key={m} size="small" variant={sdMonedaCosto === m ? 'contained' : 'outlined'} onClick={() => setSdMonedaCosto(m)}
                sx={{ minWidth: 56, ...(sdMonedaCosto === m ? { bgcolor: '#C0392B', '&:hover': { bgcolor: '#922B21' } } : { borderColor: '#C0392B', color: '#C0392B' }) }}>{m}</Button>
            ))}
          </Box>
          {Number(sdCostoCaja) > 0 && Number(sdCajas) > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
              Le debemos: {sdMonedaCosto} {(Number(sdCostoCaja) * Number(sdCajas)).toLocaleString('es-MX', { minimumFractionDigits: 2 })}
            </Typography>
          )}

          <Typography variant="subtitle2" sx={{ fontWeight: 700, mt: 0.5, mb: 0.5 }}>Supuesto de cobro</Typography>
          {[
            { n: 1, txt: 'Todo pagado en China (no se cobra)' },
            { n: 2, txt: 'Flete pagado; cobrar solo liberación / impuestos / envío nacional' },
            { n: 3, txt: 'Cobrar todo (monto cerrado que ya incluye todo)' },
            { n: 4, txt: 'Flete pagado; cobrar liberación / impuestos / envío nacional y acreditar ganancia Sankie' },
          ].map(op => (
            <Button key={op.n} fullWidth variant={sdSupuesto === op.n ? 'contained' : 'outlined'} onClick={() => setSdSupuesto(op.n)}
              sx={{ justifyContent: 'flex-start', textTransform: 'none', mb: 0.75,
                    ...(sdSupuesto === op.n ? { bgcolor: '#C0392B', '&:hover': { bgcolor: '#922B21' } } : { borderColor: '#C0392B', color: '#C0392B' }) }}>
              <b style={{ marginRight: 8 }}>{op.n}</b> {op.txt}
            </Button>
          ))}

          {sdSupuesto === 3 && (
            <Box sx={{ display: 'flex', gap: 1, mt: 0.5, mb: 0.5, alignItems: 'center' }}>
              <TextField size="small" type="number" label="Monto a cobrar al cliente" value={sdMontoCobrar} onChange={e => setSdMontoCobrar(e.target.value)} sx={{ flex: 1 }} />
              {['USD', 'MXN'].map(m => (
                <Button key={m} size="small" variant={sdMonedaCobro === m ? 'contained' : 'outlined'} onClick={() => setSdMonedaCobro(m)}
                  sx={{ minWidth: 56, ...(sdMonedaCobro === m ? { bgcolor: '#C0392B', '&:hover': { bgcolor: '#922B21' } } : { borderColor: '#C0392B', color: '#C0392B' }) }}>{m}</Button>
              ))}
            </Box>
          )}

          {sdSupuesto === 4 && (
            <Box sx={{ mt: 0.5, mb: 0.5 }}>
              <Box sx={{ display: 'flex', gap: 1, mb: 1, alignItems: 'center' }}>
                <TextField size="small" type="number" label="Monto a acreditar a Sankie" value={sdMontoAcreditar} onChange={e => setSdMontoAcreditar(e.target.value)} sx={{ flex: 1 }} />
                {['USD', 'MXN'].map(m => (
                  <Button key={m} size="small" variant={sdMonedaAcreditar === m ? 'contained' : 'outlined'} onClick={() => setSdMonedaAcreditar(m)}
                    sx={{ minWidth: 56, ...(sdMonedaAcreditar === m ? { bgcolor: '#C0392B', '&:hover': { bgcolor: '#922B21' } } : { borderColor: '#C0392B', color: '#C0392B' }) }}>{m}</Button>
                ))}
              </Box>
              <Button component="label" size="small" variant={sdCnFile ? 'contained' : 'outlined'} fullWidth
                sx={{ textTransform: 'none', ...(sdCnFile ? { bgcolor: '#C0392B', '&:hover': { bgcolor: '#922B21' } } : { borderColor: '#C0392B', color: '#C0392B' }) }}>
                {sdCnFile ? `CN adjunta: ${sdCnNombre}` : 'Adjuntar CN (credit note)'}
                <input hidden type="file" accept="image/*,application/pdf"
                  onChange={e => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const reader = new FileReader();
                    reader.onload = () => { setSdCnFile(String(reader.result || '')); setSdCnNombre(f.name); };
                    reader.readAsDataURL(f);
                  }} />
              </Button>
            </Box>
          )}

          <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
            <TextField size="small" label="Cliente / casillero (opcional)" value={sdCliente} onChange={e => setSdCliente(e.target.value)} sx={{ flex: 1 }} />
            <TextField size="small" label="Nota / DN (opcional)" value={sdNota} onChange={e => setSdNota(e.target.value)} sx={{ flex: 1 }} />
          </Box>

          {sankieRecientes.length > 0 && (
            <>
              <Divider sx={{ my: 1.5 }} />
              <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>Guías registradas</Typography>
              <List dense>
                {sankieRecientes.slice(0, 15).map((c) => (
                  <ListItem key={c.id} disableGutters
                    secondaryAction={c.cn_url ? (
                      <Button size="small" href={c.cn_url} target="_blank" rel="noopener"
                        sx={{ textTransform: 'none', color: '#C0392B' }}>Ver CN</Button>
                    ) : undefined}>
                    <ListItemText
                      primary={`${c.guia_dhl} — Supuesto ${c.supuesto}${c.debemos_sankie ? ` · debemos ${c.moneda_costo} ${Number(c.debemos_sankie).toFixed(2)}` : ''}${c.monto_acreditar ? ` · acredita ${c.moneda_acreditar} ${Number(c.monto_acreditar).toFixed(2)}` : ''}${c.saldada ? ' (saldada)' : ''}`}
                      secondary={`${c.num_cajas ? c.num_cajas + ' caja(s) · ' : ''}${c.cliente || ''}${c.cliente ? ' · ' : ''}${c.registrado || ''}`}
                    />
                  </ListItem>
                ))}
              </List>
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSankieOpen(false)}>Cerrar</Button>
          <Button variant="contained" onClick={guardarGuiaSankie} disabled={sankieBusy || !sdGuia.trim() || !sdSupuesto}
            sx={{ bgcolor: '#C0392B', '&:hover': { bgcolor: '#922B21' } }}>
            Registrar guía
          </Button>
        </DialogActions>
      </Dialog>

      {/* Notificaciones elegantes */}
      <Snackbar
        open={notification.open}
        autoHideDuration={4000}
        onClose={handleCloseNotification}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        sx={{ top: { xs: 70, sm: 80 } }}
      >
        <Alert 
          onClose={handleCloseNotification} 
          severity={notification.severity}
          variant="filled"
          sx={{ 
            width: '100%',
            fontSize: '1rem',
            fontWeight: 500,
            boxShadow: 6,
            '& .MuiAlert-icon': { fontSize: '1.5rem' },
          }}
        >
          {notification.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}
