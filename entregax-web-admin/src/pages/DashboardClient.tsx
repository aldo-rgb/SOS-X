// ============================================
// DASHBOARD - CLIENTE
// Panel principal para Clientes con portal completo
// ============================================

import { useState, useEffect, useCallback, useMemo, Fragment, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Typography,
  Paper,
  Grid,
  Card,
  CardContent,
  CircularProgress,
  Avatar,
  Chip,
  TextField,
  InputAdornment,
  Button,
  Alert,
  Tabs,
  Tab,
  Divider,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  IconButton,
  Tooltip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Snackbar,
  Checkbox,
  MenuItem,
  FormControl,
  FormControlLabel,
  Radio,
  RadioGroup,
  List,
  ListItem,
  ListItemText,
  ListItemIcon,
  Switch,
  Pagination,
  useTheme,
  useMediaQuery,
  BottomNavigation,
  BottomNavigationAction,
  Select,
  InputLabel,
  Autocomplete,
  FormGroup,
} from '@mui/material';
import {
  LocalShipping as ShippingIcon,
  Inventory as InventoryIcon,
  AttachMoney as MoneyIcon,
  Search as SearchIcon,
  CheckCircle as CheckCircleIcon,
  Flight as FlightIcon,
  DirectionsBoat as BoatIcon,
  LocalPostOffice as PostOfficeIcon,
  ContentCopy as CopyIcon,
  QrCode as QrCodeIcon,
  Calculate as CalculateIcon,
  AccountBalanceWallet as WalletIcon,
  Receipt as ReceiptIcon,
  Download as DownloadIcon,
  Refresh as RefreshIcon,
  Info as InfoIcon,
  Warning as WarningIcon,
  HelpOutline as HelpIcon,
  LocalShipping as TruckIcon,
  SupportAgent as SupportIcon,
  Close as CloseIcon,
  Security as SecurityIcon,
  LocationOn as LocationOnIcon,
  History as HistoryIcon,
  Add as AddIcon,
  Delete as DeleteIcon,
  Edit as EditIcon,
  Check as CheckIcon,
  CreditCard as CreditCardIcon,
  AccountBalance as AccountBalanceIcon,
  Star as StarIcon,
  ChatBubble as ChatBubbleIcon,
  Person as PersonIcon,
  ConfirmationNumber as TicketIcon,
  Scale as ScaleIcon,
  Lock as LockIcon,
  Payment as PaymentIcon,
  AddPhotoAlternate as AddPhotoIcon,
  Send as SendIcon,
  CheckCircleOutline as CheckCircleOutlineIcon,
  Block as BlockIcon,
  WarningAmber as WarningAmberIcon,
  KeyboardArrowDown as KeyboardArrowDownIcon,
  KeyboardArrowUp as KeyboardArrowUpIcon,
  ChevronRight as ChevronRightIcon,
  Savings as SavingsIcon,
  Share as ShareIcon,
  CardGiftcard as GiftIcon,
  People as PeopleIcon,
  Home as HomeIcon,
  Payments as PaymentsIcon,
  Cancel as CancelIcon,
  AttachFile as AttachFileIcon,
} from '@mui/icons-material';
import { Collapse } from '@mui/material';
import api from '../services/api';
import { getPackageCostBreakdown } from '../utils/packageCosts';
import { imprimirDocumento } from '../utils/imprimirDocumento';
import { guiaNacionalVisible, nombreDePaqueteria } from '../utils/guiaNacional';
import { usePaymentStatus } from '../hooks/usePaymentStatus';
import PhoneVerificationBanner from '../components/PhoneVerificationBanner';
import ClientTicketsPage from './ClientTicketsPage';
import EntangledPaymentRequest from '../components/EntangledPaymentRequest';
import ExternalProviderPage from './ExternalProviderPage';
import OpenpaySavedCards from '../components/OpenpaySavedCards';
import type { OpenpaySelection } from '../components/OpenpaySavedCards';
import CorporateFooter from '../components/CorporateFooter';
import CsfPanel from '../components/CsfPanel';
import { useSoltarArchivos, estiloZonaSoltar } from '../hooks/useSoltarArchivos';

const ORANGE = '#F05A28';
const GREEN = '#4CAF50';
const BLUE = '#2196F3';
const BLACK = '#111111';
const SHOW_TEST_BUTTON = false; // Cambiar a true para mostrar botón TEST: Confirmar Pago

interface ClientStats {
  casillero: string;
  direccion_usa: {
    nombre: string;
    direccion: string;
    ciudad: string;
    estado: string;
    zip: string;
  };
  paquetes: {
    en_transito: number;
    en_bodega: number;
    listos_recoger: number;
    entregados_mes: number;
  };
  financiero: {
    saldo_pendiente: number;
    saldo_por_servicio?: Array<{
      servicio: string;
      monto: number;
      moneda: string;
      icono: string;
    }>;
    saldo_favor: number;
    credito_disponible: number;
    ultimo_pago: string;
  };
}

interface PackageTracking {
  id: number;
  tracking: string;
  tracking_internal?: string;
  descripcion: string;
  custom_label?: string | null;
  label_source?: string;
  servicio: string;
  shipment_type?: string;
  service_type?: string;
  status: string;
  status_label: string;
  fecha_estimada: string;
  monto: number;
  client_paid?: boolean;
  payment_status?: string;
  saldo_pendiente?: number;
  monto_pagado?: number;
  assigned_address_id?: number;
  delivery_address_id?: number;
  has_delivery_instructions?: boolean;
  needs_instructions?: boolean;
  has_gex?: boolean;
  gex_folio?: string;
  // Campos adicionales para detalle
  weight?: number;
  dimensions?: string;
  cbm?: number;
  declared_value?: number;
  created_at?: string;
  updated_at?: string;
  is_master?: boolean;
  total_boxes?: number;
  included_guides?: IncludedGuide[];
  tracking_provider?: string;
  image_url?: string;
  destination_address?: string;
  destination_city?: string;
  destination_contact?: string;
  // Campos de precio aéreo China
  air_sale_price?: number;
  air_price_per_kg?: number;
  air_chargeable_weight?: number;
  air_tariff_type?: string;
  pro_name?: string;
  // Campos DHL
  product_type?: string;
  monto_currency?: string;
  dhl_sale_price_usd?: number;
  dhl_child_tracking?: string;
  import_tax_mxn?: number;
  // Campos marítimo
  maritime_sale_price_usd?: number;
  merchandise_type?: string;
  // PO Box
  pobox_venta_usd?: number;
  pobox_venta_mxn?: number;
  pobox_service_cost?: number;
  pobox_cost_usd?: number;
  pobox_tarifa_nivel?: number | null;
  // TC registrado al asignar costo
  registered_exchange_rate?: number;
  exchange_rate?: number;
  // Paquetería nacional
  national_carrier?: string;
  national_shipping_cost?: number;
  national_tracking?: string;
  carrier_service_request_code?: string;
  national_label_url?: string;
  carrier?: string;
  gex_total_cost?: number;
  extra_charges_total?: number;
  extra_charges?: Array<{ tipo: string; monto: number; concepto?: string; moneda?: string; monto_mxn?: number; tc?: number | null }>;
  assigned_cost_mxn?: number;
  delivery_recipient_name?: string;
  instructions_assigned_by_name?: string | null;
}

interface IncludedGuide {
  id: number;
  tracking: string;
  tracking_provider?: string;
  description?: string;
  weight?: number;
  dimensions?: string;
  cbm?: number;
  declared_value?: number;
  box_number?: number;
  status?: string;
  monto?: number;
  monto_currency?: string;
  assigned_cost_mxn?: number;
  national_shipping_cost?: number;
  gex_total_cost?: number;
  air_sale_price?: number;
  air_price_per_kg?: number;
  air_chargeable_weight?: number;
  extra_charges_total?: number;
  extra_charges?: Array<{ tipo: string; monto: number; concepto?: string; moneda?: string; monto_mxn?: number; tc?: number | null }>;
  pobox_venta_usd?: number;
  pobox_venta_mxn?: number;
  pobox_service_cost?: number;
  pobox_tarifa_nivel?: number | null;
  registered_exchange_rate?: number;
}

interface Invoice {
  id: number;
  folio: string;
  fecha: string;
  total: number;
  status: string;
  pdf_url?: string;
  xml_url?: string;
}

// Interfaces para direcciones de bodega
interface WarehouseAddress {
  alias: string;
  address_line1: string;
  address_line2: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
  country: string;
  contact_name: string | null;
  contact_phone: string | null;
  is_primary: boolean;
}

interface ServiceAddresses {
  serviceType: string;
  serviceName: string;
  icon: string;
  addresses: WarehouseAddress[];
}

// Direcciones de entrega del cliente
interface DeliveryAddress {
  id: number;
  alias: string;
  contact_name: string;
  street: string;
  exterior_number: string;
  interior_number?: string;
  colony?: string;
  city: string;
  state: string;
  zip_code: string;
  country: string;
  phone?: string;
  reference?: string;
  reception_hours?: string;
  is_default: boolean;
  default_for_service?: string;
  carrier_config?: Record<string, string>;
}

// Métodos de pago del cliente
interface PaymentMethod {
  id: number;
  type: 'card' | 'paypal' | 'bank_transfer';
  last_four?: string;
  card_brand?: string;
  paypal_email?: string;
  bank_name?: string;
  clabe?: string;
  alias: string;
  is_default: boolean;
}

// Wallet/Monedero
interface WalletStatus {
  wallet_balance: number;
  virtual_clabe: string | null;
  has_credit: boolean;
  credit_limit: number;
  used_credit: number;
  available_credit: number;
  credit_days: number;
  is_credit_blocked: boolean;
  pending_invoices: CreditInvoice[];
  total_pending: number;
}

interface CreditInvoice {
  id: number;
  invoice_number: string;
  amount: number;
  amount_paid: number;
  pending_amount: number;
  due_date: string;
  status: string;
  is_overdue: boolean;
}

interface ServiceConfigItem {
  type: string;
  name: string;
  icon: string;
  timeframe: string;
  tutorial: string;
}

// Filtros de servicio
type ServiceFilter = 'all' | 'china_air' | 'china_sea' | 'usa_pobox' | 'dhl';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

/**
 * Mapea cualquier alias de service_type al nombre canónico que usa
 * la tabla user_service_credits (aereo / maritimo / dhl_liberacion / po_box).
 */
function normalizeServiceForCredit(raw: any): string {
  if (!raw) return 'po_box';
  const s = String(raw).trim().toLowerCase();
  const map: Record<string, string> = {
    'china_air': 'aereo', 'air_chn_mx': 'aereo', 'aereo': 'aereo', 'air': 'aereo',
    'maritime': 'maritimo', 'china_sea': 'maritimo', 'sea_chn_mx': 'maritimo', 'fcl': 'maritimo', 'maritimo': 'maritimo',
    'dhl': 'dhl_liberacion', 'aa_dhl': 'dhl_liberacion', 'mx_cedis': 'dhl_liberacion', 'dhl_liberacion': 'dhl_liberacion',
    'pobox_usa': 'po_box', 'po_box': 'po_box', 'pobox': 'po_box', 'usa': 'po_box', 'usa_pobox': 'po_box',
  };
  return map[s] || s;
}

// Helpers para validar cobertura de paqueterías locales por código postal.
// - CDMX: 01000 a 16999 (todas las alcaldías)
// - MTY metro (NL): 64000 a 67999 aproximadamente
const isCdmxPostalCode = (cp: string): boolean => {
  const n = parseInt(String(cp || '').replace(/\D/g, ''), 10);
  return Number.isFinite(n) && n >= 1000 && n <= 16999;
};
const isMtyPostalCode = (cp: string): boolean => {
  const n = parseInt(String(cp || '').replace(/\D/g, ''), 10);
  return Number.isFinite(n) && n >= 64000 && n <= 67999;
};
// Detecta si un carrier es "EntregaX Local CDMX" o "…MTY" por id o nombre.
const isLocalCdmxCarrier = (c: { id?: string; name?: string }): boolean => {
  const s = `${c.id || ''} ${c.name || ''}`.toLowerCase();
  return /(?:^|[^a-z])(local[_\s-]?cdmx|cdmx)/.test(s) || s.includes('entregax local cdmx');
};
const isLocalMtyCarrier = (c: { id?: string; name?: string }): boolean => {
  const s = `${c.id || ''} ${c.name || ''}`.toLowerCase();
  return /(?:^|[^a-z])(local[_\s-]?mty|mty|monterrey)/.test(s) || s.includes('entregax local mty');
};

export default function DashboardClient() {
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const { xpayEnabled, entregaxPaymentsEnabled: rawEntregaxPaymentsEnabled, entregaxPaymentsByService, isEntregaxPaymentEnabledFor: rawIsEntregaxPaymentEnabledFor, gexEnabled, cajitoAvatarUrl } = usePaymentStatus();
  // Avatar de Cajito para el botón de Centro de Ayuda (mismo look que el FAB de Cajito).
  const cajitoAvatarResolved = (() => {
    const raw = String(cajitoAvatarUrl || '').trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    if (raw.startsWith('/')) return `${API_URL}${raw}`;
    return `${API_URL}/${raw}`;
  })();
  // Lee user del localStorage (puede haber sido actualizado tras OTP)
  const currentUser = useMemo(() => {
    try {
      const raw = localStorage.getItem('user');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
    // re-evaluar al cambiar tab/foco
  }, []);
  // Feature flag: si VITE_REQUIRE_PHONE_VERIFICATION !== 'true', se considera siempre verificado.
  // Útil mientras Meta aprueba la WABA / plantillas de OTP.
  const REQUIRE_PHONE_VERIFICATION = import.meta.env.VITE_REQUIRE_PHONE_VERIFICATION === 'true';
  const isPhoneVerified = !REQUIRE_PHONE_VERIFICATION || currentUser?.phoneVerified === true || currentUser?.phone_verified === true;
  // X-Pay solo habilitado si feature flag + WhatsApp verificado
  const paymentsEnabled = xpayEnabled && isPhoneVerified;
  // Pagos nativos EntregaX también requieren teléfono verificado
  const entregaxPaymentsEnabled = rawEntregaxPaymentsEnabled && isPhoneVerified;
  // Helper por-servicio (master + teléfono + sub-toggle por tipo)
  const isEntregaxPaymentEnabledFor = (servicio?: string | null): boolean =>
    isPhoneVerified && rawIsEntregaxPaymentEnabledFor(servicio);

  const SERVICE_CONFIG = useMemo<ServiceConfigItem[]>(() => [
    { type: 'china_air', name: t('cd.services.china_air'), icon: '✈️', timeframe: t('cd.services.china_air_time'), tutorial: t('cd.services.china_air_tutorial') },
    { type: 'tdi_express', name: t('cd.services.tdi_express'), icon: '🚀', timeframe: t('cd.services.tdi_express_time'), tutorial: t('cd.services.tdi_express_tutorial') },
    { type: 'china_sea', name: t('cd.services.china_sea'), icon: '🚢', timeframe: t('cd.services.china_sea_time'), tutorial: t('cd.services.china_sea_tutorial') },
    { type: 'usa_pobox', name: t('cd.services.usa_pobox'), icon: '📦', timeframe: t('cd.services.usa_pobox_time'), tutorial: t('cd.services.usa_pobox_tutorial') },
    { type: 'mx_cedis', name: t('cd.services.mx_cedis'), icon: '📍', timeframe: t('cd.services.mx_cedis_time'), tutorial: t('cd.services.mx_cedis_tutorial') },
  ], [t]);

  const statusSteps = useMemo(() => [
    t('cd.steps.ordered'), t('cd.steps.inTransit'), t('cd.steps.customs'),
    t('cd.steps.warehouse'), t('cd.steps.ready'), t('cd.steps.delivered')
  ], [t]);

  const airStatusSteps = useMemo(() => [
    'En Bodega China',
    'En Tránsito Internacional',
    'En Aduana',
    'En CEDIS MX',
    'En Ruta',
    'Entregado',
  ], []);

  // Sub-etiqueta granular para AIR (se muestra debajo del timeline de 6 pasos)
  const getAirSubStatusLabel = (status: string | undefined | null): string | null => {
    if (!status) return null;
    const map: Record<string, string> = {
      pending: 'Pendiente de escaneo',
      received_origin: 'Recibido en origen',
      received_china: 'Información de guía aérea',
      in_transit_transfer: 'Organizando vuelo',
      in_transit_loading: 'Tránsito a aeropuerto',
      in_transit_airport_wait: 'En aeropuerto esperando vuelo',
      in_customs_gz: 'En proceso de aduana',
      in_customs: 'En aduana',
      customs_cleared: 'Liberado de aduana',
      at_cedis: 'Recibido en CEDIS',
      received_cedis: 'Recibido en CEDIS',
      arrived_mexico: 'Llegó a México',
      processing: 'Procesando',
      dispatched: 'Despachado',
      out_for_delivery: 'En ruta con paquetería',
      shipped: 'Enviado',
      sent: 'Enviado',
      delivered: 'Entregado al cliente',
    };
    return map[status] || null;
  };

  const maritimeStatusSteps = useMemo(() => [
    'En Bodega',
    'Ya Zarpó',
    'Arribo a Puerto',
    'En Tránsito MX',
    'En ruta a destino',
    'Entregado',
  ], []);

  const poboxStatusSteps = useMemo(() => [
    'Recibido',
    'En tránsito',
    'Recibido (MTY)',
    'Procesando',
    'En ruta',
    'Entregado / Enviado',
  ], []);

  const getStepsForPackage = (pkg: PackageTracking): string[] => {
    const isMaritime = pkg.servicio === 'SEA_CHN_MX' || pkg.servicio === 'FCL_CHN_MX' || pkg.shipment_type === 'maritime';
    const isChinaAir = pkg.servicio === 'AIR_CHN_MX' || pkg.shipment_type === 'china_air';
    const isPobox = pkg.servicio === 'POBOX_USA' || pkg.shipment_type === 'air';
    if (isMaritime) return maritimeStatusSteps;
    if (isChinaAir) return airStatusSteps;
    return isPobox ? poboxStatusSteps : statusSteps;
  };

  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<ClientStats | null>(null);
  const [packages, setPackages] = useState<PackageTracking[]>([]);
  // Etiqueta personalizada (alias que el cliente le pone a un envío para
  // reconocerlo), igual que en la app. Editor por modal.
  const [labelDialogPkg, setLabelDialogPkg] = useState<PackageTracking | null>(null);
  const [labelText, setLabelText] = useState('');
  const [savingLabel, setSavingLabel] = useState(false);
  // Si el backend marca al cliente como pendiente de verificación,
  // forzamos el banner aunque localStorage piense que está aprobado.
  const [serverVerificationGated, setServerVerificationGated] = useState(false);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [userName, setUserName] = useState('');
  const [boxId, setBoxId] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [activeTab, setActiveTab] = useState(0);
  const [showExternalProviderPage, setShowExternalProviderPage] = useState(false);

  // Estado de verificación del cliente - los paquetes solo se muestran
  // si el cliente está APROBADO. Doble validación:
  //   1. localStorage del usuario (status === 'approved' / 'verified')
  //   2. La última respuesta de /api/dashboard/client (serverVerificationGated)
  // El backend siempre gana: si marca verificationGated=true, no mostramos
  // paquetes aunque el frontend tenga cache stale.
  const isClientVerified = useMemo(() => {
    if (serverVerificationGated) return false;
    try {
      const raw = localStorage.getItem('user');
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      const status = String(parsed.verificationStatus || parsed.verification_status || '').toLowerCase();
      return status === 'approved' || status === 'verified';
    } catch {
      return false;
    }
  }, [serverVerificationGated]);
  const verificationStatusLabel = useMemo(() => {
    try {
      const raw = localStorage.getItem('user');
      if (!raw) return 'pending';
      const parsed = JSON.parse(raw);
      return parsed.verificationStatus || parsed.verification_status || 'pending';
    } catch {
      return 'pending';
    }
  }, []);
  
  // Direcciones de envío por servicio
  const [serviceAddresses, setServiceAddresses] = useState<ServiceAddresses[]>([]);
  
  // Filtro de servicio para Mis Envíos
  const [serviceFilter, setServiceFilter] = useState<ServiceFilter>('all');
  const [instructionFilter, setInstructionFilter] = useState<'all' | 'sin' | 'con'>('all');
  
  // Modal de tutorial de dirección
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [tutorialService, setTutorialService] = useState<ServiceConfigItem | null>(null);
  
  // Centro de Ayuda
  const [helpCenterOpen, setHelpCenterOpen] = useState(false);
  
  // Tipos de cambio USD → MXN por servicio
  const [tipoCambioPorServicio, setTipoCambioPorServicio] = useState<Record<string, number>>({});
  const [tipoCambioBase, setTipoCambioBase] = useState<number>(18.00);
  
  // Helper: obtener TC Final según tipo de servicio del paquete
  const getTipoCambio = (servicio?: string, shipmentType?: string): number => {
    if (shipmentType === 'maritime' || servicio === 'SEA_CHN_MX' || servicio === 'FCL_CHN_MX') {
      return tipoCambioPorServicio['maritimo'] || tipoCambioBase;
    }
    if (shipmentType === 'china_air' || servicio === 'AIR_CHN_MX') {
      return tipoCambioPorServicio['tdi'] || tipoCambioBase;
    }
    if (servicio === 'POBOX_USA' || shipmentType === 'air') {
      return tipoCambioPorServicio['pobox_usa'] || tipoCambioBase;
    }
    if (shipmentType === 'dhl' || servicio === 'AA_DHL' || servicio === 'DHL_MTY') {
      return tipoCambioPorServicio['dhl_monterrey'] || tipoCambioBase;
    }
    return tipoCambioBase;
  };

  /**
   * El tipo de cambio de ESTA guía.
   *
   * El que vale es el que se le selló cuando se costeó
   * (`registered_exchange_rate`): es el pactado con el cliente y el que usa el
   * saldo. El de `exchange_rate_config` cambia todos los días, así que usarlo
   * para una guía ya costeada le mueve el precio sin que nadie lo haya
   * autorizado —y el 18.5 que estaba escrito a mano cobraba con un TC de hace
   * meses (tarea 1070).
   */
  const tcDeLaGuia = (pkg: any): number => {
    const sellado = Number(pkg?.registered_exchange_rate)
      || Number(pkg?.air_exchange_rate)
      || Number(pkg?.exchange_rate)
      || 0;
    if (sellado > 0) return sellado;
    return getTipoCambio(pkg?.servicio, pkg?.shipment_type) || 0;
  };
  
  // Info del asesor asignado
  const [advisorInfo, setAdvisorInfo] = useState<{
    id: number;
    name: string;
    phone: string;
    email: string;
    photo?: string;
  } | null>(null);
  
  // Modal Vincular Asesor
  const [advisorModalOpen, setAdvisorModalOpen] = useState(false);
  const [advisorCode, setAdvisorCode] = useState('');
  const [advisorLoading, setAdvisorLoading] = useState(false);
  const [advisorConfirmOpen, setAdvisorConfirmOpen] = useState(false);
  const [advisorLookupName, setAdvisorLookupName] = useState('');
  
  // Modal de soporte / chat
  const [supportOpen, setSupportOpen] = useState(false);
  const [supportMessage, setSupportMessage] = useState('');
  const [supportCategory, setSupportCategory] = useState('');
  const [supportTracking, setSupportTracking] = useState('');
  const [supportClientNumber, setSupportClientNumber] = useState('');
  const [supportCedis, setSupportCedis] = useState('');
  const [supportImages, setSupportImages] = useState<{ file: File; preview: string }[]>([]);
  // Soltar archivos sobre la caja de adjuntos del ticket (tarea 516).
  const { arrastrando: arrastrandoSoporte, props: propsSoltarSoporte } = useSoltarArchivos(
    (archivos) => setSupportImages(prev => [...prev, ...archivos.map(file => ({
      file,
      preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : '',
    }))])
  );
  const [trackingValidation, setTrackingValidation] = useState<{ status: 'idle' | 'validating' | 'valid' | 'invalid'; message: string }>({ status: 'idle', message: '' });
  
  // Chat Virtual con Orlando (asesor IA)
  const [supportChatOpen, setSupportChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState<{ id: number; type: 'user' | 'agent'; text: string; time: string }[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [chatTicketId, setChatTicketId] = useState<number | null>(null);
  
  // Snackbar para notificaciones
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' as 'success' | 'error' | 'info' | 'warning' });

  // Selección de paquetes para consolidar/pagar
  const [selectedPackageIds, setSelectedPackageIds] = useState<number[]>([]);
  
  // Paginación de paquetes
  const [currentPage, setCurrentPage] = useState(1);
  const ITEMS_PER_PAGE = 25;
  
  // Modal GEX (Garantía Extendida)
  const [gexModalOpen, setGexModalOpen] = useState(false);
  const [gexLoading, setGexLoading] = useState(false);
  const [gexTargetPackages, setGexTargetPackages] = useState<PackageTracking[]>([]);
  const [gexStep, setGexStep] = useState<'form' | 'policies' | 'signature' | 'confirm'>('form');
  const [gexAcceptedPolicies, setGexAcceptedPolicies] = useState(false);
  const [gexScrolledToEnd, setGexScrolledToEnd] = useState(false);
  const [gexSignature, setGexSignature] = useState<string | null>(null);
  const [gexAutoEnabled, setGexAutoEnabled] = useState(false);
  // Tarea 1189: "enviar mis cajas PO Box sin instrucciones". El flag vive en
  // users.bloquear_envio_sin_instrucciones. bloqueado=false (default) -> la caja
  // viaja y espera destino en MTY; bloqueado=true -> exige instrucciones antes de
  // salir (reempaque/pickup). El cliente ya lo mueve desde la app (Mi Perfil); esto
  // agrega el mismo control en el portal web (antes no existía ruta en web).
  const [envioSinInstrBloqueado, setEnvioSinInstrBloqueado] = useState(false);
  const [envioSinInstrLoading, setEnvioSinInstrLoading] = useState(false);
  const gexSignatureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [gexIsDrawing, setGexIsDrawing] = useState(false);
  
  // Datos fiscales para facturación
  const [fiscalData, setFiscalData] = useState<{
    fiscal_razon_social: string;
    fiscal_rfc: string;
    fiscal_codigo_postal: string;
    fiscal_regimen_fiscal: string;
    fiscal_uso_cfdi: string;
    hasCompleteData: boolean;
  } | null>(null);
  
  // Modal de configuración fiscal
  const [fiscalModalOpen, setFiscalModalOpen] = useState(false);
  const [fiscalLoading, setFiscalLoading] = useState(false);
  
  const [gexValorFactura, setGexValorFactura] = useState<string>('');
  const [gexDescripcion, setGexDescripcion] = useState<string>('');
  const [gexQuote, setGexQuote] = useState<{
    exchangeRate: number;
    insuredValueMxn: number;
    variableFeeMxn: number;
    fixedFeeMxn: number;
    totalCostMxn: number;
  } | null>(null);
  const [gexQuoteLoading, setGexQuoteLoading] = useState(false);
  
  // Modal Instrucciones de Entrega
  const [deliveryModalOpen, setDeliveryModalOpen] = useState(false);
  const [deliveryAddresses, setDeliveryAddresses] = useState<DeliveryAddress[]>([]);
  const [selectedDeliveryAddress, setSelectedDeliveryAddress] = useState<number | null>(null);
  const [_deliveryMethod, _setDeliveryMethod] = useState<'domicilio' | 'pickup'>('domicilio');
  const [deliveryLoading, setDeliveryLoading] = useState(false);
  
  // Nuevos estados para el modal mejorado de instrucciones
  const [selectedCarrierService, setSelectedCarrierService] = useState<string>('local');
  const [deliveryNotes, setDeliveryNotes] = useState<string>('');
  const [applyToFullShipment, setApplyToFullShipment] = useState<boolean>(true);
  const [pqtxQuoteLoading, setPqtxQuoteLoading] = useState<boolean>(false);
  const [pqtxNoCoverage, setPqtxNoCoverage] = useState<boolean>(false);
  const [pqtxOcurreInfo, setPqtxOcurreInfo] = useState<{ usedZip: string; nearestBranch: boolean; branch?: { zipCode?: string; cityName?: string; colonyName?: string } } | null>(null);
  const [boxBreakdownOpen, setBoxBreakdownOpen] = useState<Record<number, boolean>>({});
  // Por cobrar (collect) carrier states
  const [selectedCollectCarrier, setSelectedCollectCarrier] = useState<string>('');
  const [collectDocsExpanded, setCollectDocsExpanded] = useState<boolean>(false);
  const [facturaFile, setFacturaFile] = useState<File | null>(null);
  const [constanciaFile, setConstanciaFile] = useState<File | null>(null);
  const [guiaExternaFile, setGuiaExternaFile] = useState<File | null>(null);
  const [saveConstancia, setSaveConstancia] = useState<boolean>(false);
  const [wantsFacturaPaqueteria, setWantsFacturaPaqueteria] = useState<boolean>(false);
  const [savedConstanciaUrl, setSavedConstanciaUrl] = useState<string | null>(null);
  const [savedConstanciaName, setSavedConstanciaName] = useState<string | null>(null);

  const resolveCarrierIconUrl = (iconValue: string | undefined | null): string => {
    const raw = String(iconValue || '').trim();
    if (!raw) return '';

    if (raw.startsWith('/uploads/')) return `${API_URL}${raw}`;
    if (raw.startsWith('uploads/')) return `${API_URL}/${raw}`;

    if (/^https?:\/\//i.test(raw)) {
      try {
        const parsed = new URL(raw);
        if (parsed.pathname.startsWith('/uploads/')) {
          return `${API_URL}${parsed.pathname}`;
        }
      } catch {
        // noop
      }
      return raw;
    }

    return raw;
  };
  
  // Load saved constancia when delivery modal opens
  useEffect(() => {
    if (!deliveryModalOpen) return;
    const loadSavedConstancia = async () => {
      try {
        const res = await api.get('/packages/saved-constancia');
        if (res.data.success && res.data.saved) {
          setSavedConstanciaUrl(res.data.file_url);
          setSavedConstanciaName(res.data.original_filename);
        }
      } catch { /* ignore */ }
    };
    loadSavedConstancia();
  }, [deliveryModalOpen]);

  // Reset applyToFullShipment and auto-select default address/carrier when modal opens
  useEffect(() => {
    if (!deliveryModalOpen) return;

    setApplyToFullShipment(true);
    // Auto-seleccionar dirección default cuando abre el modal Y también
    // cuando las direcciones llegan async después de abrirlo.
    if (!selectedDeliveryAddress && deliveryAddresses.length > 0) {
      const selectedPkgs = packages.filter(p => selectedPackageIds.includes(p.id));
      const rawService = selectedPkgs[0]?.shipment_type || selectedPkgs[0]?.servicio || 'china_air';
      const serviceMap: Record<string, string> = {
        'AIR_CHN_MX': 'china_air', 'china_air': 'china_air', 'TDI_AEREO': 'china_air',
        'SEA_CHN_MX': 'china_sea', 'china_sea': 'china_sea', 'maritime': 'china_sea', 'MAR_CHN_MX': 'china_sea', 'fcl': 'china_sea', 'FCL_CHN_MX': 'china_sea',
        'POBOX_USA': 'usa_pobox', 'usa_pobox': 'usa_pobox', 'air': 'usa_pobox',
        'NATIONAL': 'dhl', 'dhl': 'dhl', 'mx_cedis': 'dhl', 'AA_DHL': 'dhl', 'DHL_MTY': 'dhl',
      };
      const selectedSvcType = serviceMap[rawService] || 'china_air';

      const svcKeyMap: Record<string, string> = {
        china_air: 'air', china_sea: 'maritime', usa_pobox: 'usa', dhl: 'dhl'
      };
      const svcKey = svcKeyMap[selectedSvcType] || '';
      const defaultAddr = deliveryAddresses.find(a =>
        a.default_for_service?.split(',').map(s => s.trim()).includes(svcKey)
      ) || deliveryAddresses.find(a => a.is_default) || deliveryAddresses[0];

      if (defaultAddr) {
        setSelectedDeliveryAddress(defaultAddr.id);
        const carrierKey = defaultAddr.carrier_config?.[svcKey];
        if (carrierKey) {
          setSelectedCarrierService(carrierKey);
        }
      }
    }
  }, [deliveryModalOpen, deliveryAddresses, selectedDeliveryAddress, packages, selectedPackageIds]);
  
  // Determinar el tipo de servicio de los paquetes seleccionados
  // Helper: friendly carrier name from carrier code
  const getCarrierDisplayName = (code: string | undefined | null, pkg?: { servicio?: string; shipment_type?: string }): string => {
    if (!code) return '';
    // PO Box llega a Monterrey: su entrega local SIEMPRE es MTY, nunca CDMX.
    const isPobox = !!pkg && String(pkg.servicio || pkg.shipment_type || '').toUpperCase() === 'POBOX_USA';
    if (isPobox && String(code).toLowerCase() === 'entregax_local_cdmx') {
      return 'EntregaX Local MTY';
    }
    const map: Record<string, string> = {
      'paquete_express': 'Paquete Express', 'local': 'EntregaX Local MTY', 'pickup': 'Pick Up Hidalgo TX', 'pickup_hidalgo': 'Pick Up Hidalgo TX',
      'pqtx_cod': 'Paquete Express Por Cobrar', 'paquete_express_pc': 'Paquete Express Por Cobrar',
      'entregax_local_cdmx': 'EntregaX CDMX', 'evisa': 'EVISA', 'tresguerras': 'Tres Guerras',
      'fedex': 'FedEx', 'estafeta': 'Estafeta', 'dhl': 'DHL', 'nacional': 'Nacional',
      'pitc': 'Pitic', 'pitic': 'Pitic',
    };
    return map[code] || code.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  };

  // Helper: friendly status label from raw status
  const getStatusDisplayLabel = (status: string | undefined | null, statusLabel?: string | null, pkg?: PackageTracking): string => {
    if (!status) return '';

    if (status === 'returned_to_warehouse') {
      return 'Devuelto a CEDIS MTY';
    }

    const isMaritime = !!pkg && (pkg.servicio === 'SEA_CHN_MX' || pkg.servicio === 'FCL_CHN_MX' || pkg.shipment_type === 'maritime');
    if (isMaritime) {
      const maritimeMap: Record<string, string> = {
        'received_origin': 'En Bodega',
        'received_china': 'En Bodega',
        'consolidated': 'En Bodega',
        'in_warehouse': 'En Bodega',
        'in_transit': 'Ya Zarpó',
        'in_transit_sea': 'Ya Zarpó',
        'docs_received': 'Ya Zarpó',
        'procedure_requested': 'Ya Zarpó',
        'cbp_signature_received': 'Ya Zarpó',
        'arrived_port': 'Arribo a Puerto',
        'at_port': 'Arribo a Puerto',
        'in_transit_mx': 'En Tránsito MX',
        'customs_cleared': 'En Tránsito MX',
        'customs_mx': 'En Tránsito MX',
        'in_transit_clientfinal': 'En ruta a destino',
        'out_for_delivery': 'En ruta a destino',
        'shipped': 'Entregado',
        'shiped': 'Entregado',
        'sent': 'Entregado',
        'enviado': 'Entregado',
        'delivered': 'Entregado',
      };
      if (maritimeMap[status]) return maritimeMap[status];
    }

    if (statusLabel && statusLabel !== status) return statusLabel;

    const map: Record<string, string> = {
      'received_china': 'Recibido China', 'received_origin': 'En Bodega China', 'in_transit_sea': 'En Tránsito Marítimo', 'in_transit_air': 'En Tránsito Aéreo',
      'in_customs': 'En Aduana', 'at_customs': 'En Tránsito', 'received_mx': 'Recibido en México', 'ready_pickup': 'EN RUTA',
      'in_transit': 'En Tránsito', 'in_transit_mx': 'En Tránsito', 'received_cedis': 'En CEDIS MX', 'in_transit_mty': 'EN TRÁNSITO A MTY, N.L.',
      'received_mty': 'Recibido MTY',
      'out_for_delivery': 'EN RUTA', 'shipped': 'ENVIADO', 'delivered': 'Entregado', 'pending': 'Pendiente',
      'received_warehouse': 'Recibido en Bodega', 'assigned': 'Asignado', 'processing': 'Procesando', 'customs': 'Procesando',
      'returned_to_warehouse': 'Devuelto a CEDIS MTY',
    };
    return map[status] || status.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  };

  // Reglas de elegibilidad para contratar GEX por estado
  const canContractGex = (pkg: PackageTracking): boolean => {
    // Si el super_admin apagó GEX a nivel sistema, ningún paquete es
    // elegible — los chips "Contratar Aquí" simplemente no aparecen.
    if (!gexEnabled) return false;
    if (pkg.client_paid || pkg.has_gex || (pkg as any).has_pending_payment_order) return false;

    // 🚫 Mercancía clasificada como Logotipo NO permite contratar GEX.
    // Aplica solo a marítimo/aéreo (en PO Box no hay clasificación).
    const brandKey = String((pkg as any).brand_type || '').toLowerCase();
    const merchKey = String((pkg as any).merchandise_type || '').toLowerCase();
    // 🚧 Pendiente de clasificación → no se puede contratar GEX hasta clasificar.
    const isPendingClass = !!(pkg as any).pending_classification
      || brandKey === 'pending' || brandKey === 'pending_classification'
      || (brandKey === '' && (merchKey === 'pending' || merchKey === 'pending_classification'));
    if (isPendingClass) return false;
    // Para aéreo China, el tipo viene en air_tariff_type ('L' = Logo).
    const airTariff = String((pkg as any).air_tariff_type || '').toUpperCase();
    const isLogoMerch = brandKey === 'logo' || brandKey === 'branded'
      || merchKey === 'logo' || merchKey === 'branded'
      || airTariff === 'L';

    const isChinaAir = pkg.servicio === 'AIR_CHN_MX' || pkg.shipment_type === 'china_air';
    if (isChinaAir) {
      if (isLogoMerch) return false;
      return [
        'received_china',
        'received_origin',
        'in_transit',
        'received_cedis',
        'processing',
        'customs',
        'out_for_delivery',
      ].includes(pkg.status);
    }

    const isPobox = pkg.servicio === 'POBOX_USA' || pkg.shipment_type === 'air';
    if (isPobox) {
      const label = (pkg.status_label || '').toUpperCase();
      if (pkg.status === 'in_transit') return true;
      return pkg.status === 'received' && label.includes('RECIBIDO CEDIS');
    }
    // Resto (marítimo y otros) — bloquear si es Logotipo
    if (isLogoMerch) return false;
    return [
      'received',
      'in_transit',
      'received_mx',
      'received_cedis',
      'ready_pickup',
    ].includes(pkg.status);
  };

  // Paquetería nacional efectiva en MXN. Si hay costo cotizado se usa; si la
  // paquetería es local/pickup es gratis; y si hay paquetería nacional pero
  // todavía SIN cotización, aplica un FALLBACK mínimo de $400.
  const PQT_FALLBACK_MXN = 400;
  // Mismo criterio que el helper canonico de costos: el pick up llega con tres
  // nombres distintos segun quien asigno las instrucciones.
  const esPickUp = (pkg: PackageTracking): boolean =>
    pkg.status === 'ready_pickup'
    || /pick\s*_?-?\s*up/i.test(String(pkg.national_carrier || pkg.carrier || ''));
  const getNationalShippingMXN = (pkg: PackageTracking): number => {
    // Paquetería "por cobrar" (collect, ej. Pitic/Estafeta por cobrar): el cliente
    // paga al transportista al recibir → nuestro flete nacional es 0 (no se cobra
    // en la orden). Se evalúa PRIMERO para ignorar cualquier costo/fallback.
    if ((pkg as any).is_collect === true || (pkg as any).collect_carrier) return 0;
    // Pick up en mostrador: la caja NUNCA viaja, asi que no hay flete nacional.
    // Lo que el backend dejo en national_shipping_cost es la maniobra de $3 USD
    // por caja, y esa maniobra YA es el total de la guia (assigned_cost_mxn).
    // Leerla aqui como flete la cobraba dos veces: tres guias de $3 se
    // cotizaban en $18 en vez de $9 (tarea 984). Va ANTES de `direct` porque el
    // campo viene lleno y por eso la regla de "paqueteria sin flete" de mas
    // abajo nunca se alcanzaba a evaluar.
    if (esPickUp(pkg)) return 0;
    // ✈️ Carga aérea: la entrega nacional ya va DENTRO del flete, así que no se
    // cobra aparte —nunca, sea cual sea la paquetería—.
    //
    // La regla ya existía más abajo, pero solo se alcanzaba cuando la guía no
    // traía `national_shipping_cost`: el `direct` de aquí abajo devuelve ese
    // campo y corta la función. Como la bodega sí lo llena, el flete se cobraba
    // igual, encima del costo de la guía. Una guía aérea de 1 kg con $400 de
    // Paquete Express se cotizó en $800: $400 del costo y $400 del mismo flete
    // otra vez (TKT-2026-3781, tarea 1097). Es el mismo tropeón del Pick Up de
    // aquí arriba, y por eso va ANTES, no después.
    //
    // ⚠️ ESPEJO de FLETE_INCLUYE_ENTREGA en
    //    entregax-backend-api/src/totalDeOrden.ts.
    if (pkg.shipment_type === 'china_air' || pkg.servicio === 'AIR_CHN_MX') return 0;
    const direct = Number(pkg.national_shipping_cost) || 0;
    if (direct > 0) return direct;
    const fromChildren = (pkg.included_guides || []).reduce(
      (s, g) => s + (Number(g.national_shipping_cost) || 0), 0
    );
    if (fromChildren > 0) return fromChildren;
    const carrier = String(pkg.national_carrier || pkg.carrier || '').toLowerCase();
    // Se mira la CLAVE de la paquetería, no su nombre, y ahí estaba la trampa:
    // 'entregax_pobox' se llama "Entregax Local" y es nuestra entrega local,
    // pero su clave no dice "local". No pasaba este filtro, así que a cada guía
    // se le sumaban $400 de Paquete Express que nadie iba a cobrar.
    //
    // Le pasó a Oscar Cortez (S186): su orden pedía $1,852.08 por dos guías que
    // valían $1,153.22, y los $698.86 de diferencia eran esos $400 por guía
    // (TKT-2026-2955). El flete real de su envío es CERO: EntregaX Local cobra
    // $99 por caja y es gratis desde 3, y él llevaba 3.
    //
    // Cualquier paquetería NUESTRA entra aquí por el prefijo, no por que
    // alguien se acuerde de agregar la clave nueva a una lista.
    // ⚠️ ESPEJO de paqueteriaSinFlete() en entregax-backend-api/src/fleteNacional.ts.
    //    Si cambia allá, cambia aquí. Ese archivo tiene el porqué y una revisión
    //    que corre al arrancar el servidor para avisar si una paquetería nueva
    //    vuelve a caer en esto.
    const isLocalOrFree = !carrier
      || carrier.startsWith('entregax')
      || carrier.includes('local') || carrier.includes('pickup') || carrier.includes('pick up')
      || ['bodega', 'rack', 'piso', 'tarima'].includes(carrier);
    // En carga aérea (china_air), la paquetería nacional (paquete express) va
    // INCLUIDA en el flete → no se cobra aparte, no aplica el fallback.
    const isAirFreightIncluded = (pkg.shipment_type === 'china_air' || pkg.servicio === 'AIR_CHN_MX') && carrier.includes('paquete');
    // Hay paquetería nacional real (Paquete Express, DHL, etc.) sin cotización → mínimo $400
    if (pkg.national_carrier && !isLocalOrFree && !isAirFreightIncluded) return PQT_FALLBACK_MXN;
    return 0;
  };

  // Helper: compute full package cost in MXN (envío + GEX + paquetería)
  const getPackageTotalMXN = (pkg: PackageTracking): number => {
    const monto = Number(pkg.monto) || 0;
    const isMar = pkg.shipment_type === 'maritime' || pkg.servicio === 'SEA_CHN_MX' || pkg.servicio === 'FCL_CHN_MX';
    const isAir = pkg.shipment_type === 'china_air' || pkg.servicio === 'AIR_CHN_MX';
    const isPobox = pkg.servicio === 'POBOX_USA';

    // PO Box: usar el helper canónico (aplica la regla de REPACK = precio del
    // master consolidado, no la suma de guías; evita pobox_service_cost stale).
    let envioMXN = monto;
    if (isPobox) {
      const bd = getPackageCostBreakdown(pkg);
      // Pick up: el helper ya devuelve el total correcto —solo la maniobra, sin
      // servicio PO Box ni garantia— y se usa tal cual. Rearmarlo aqui sumando
      // paqueteria era justo lo que duplicaba la maniobra.
      if (esPickUp(pkg)) return bd.totalMxn + (Number(pkg.extra_charges_total) || 0);
      if (bd.poboxServiceMxn > 0) envioMXN = bd.poboxServiceMxn;
    }

    // Maritime with 0 monto: estimate from CBM
    if (isMar && envioMXN === 0 && pkg.cbm && Number(pkg.cbm) > 0) {
      const cbm = Number(pkg.cbm);
      let usd = 0;
      if (cbm <= 0.25) usd = 399;
      else if (cbm <= 0.50) usd = 549;
      else if (cbm <= 0.75) usd = 699;
      else if (cbm < 1) usd = cbm * 899;
      else if (cbm <= 3) usd = cbm * 899;
      else if (cbm <= 6) usd = cbm * 849;
      else if (cbm <= 10) usd = cbm * 799;
      else if (cbm <= 20) usd = cbm * 749;
      else usd = cbm * 649;
      envioMXN = usd * tcDeLaGuia(pkg);
    }
    // Air with air_sale_price
    if (isAir && envioMXN === 0 && pkg.air_sale_price && Number(pkg.air_sale_price) > 0) {
      envioMXN = Number(pkg.air_sale_price) * tcDeLaGuia(pkg);
    }
    // PO Box
    if (isPobox && envioMXN === 0 && pkg.pobox_venta_usd && Number(pkg.pobox_venta_usd) > 0) {
      envioMXN = Number(pkg.pobox_venta_usd) * tcDeLaGuia(pkg);
    }
    // USD monto
    if (envioMXN === monto && pkg.monto_currency === 'USD' && monto > 0) {
      envioMXN = monto * tcDeLaGuia(pkg);
    }

    const included = pkg.included_guides || [];
    if (envioMXN === 0 && pkg.is_master && included.length > 0) {
      const envioFromChildren = included.reduce((sum, g) => {
        const childMontoMXN = Number(g.assigned_cost_mxn ?? g.monto ?? 0) || 0;
        return sum + childMontoMXN;
      }, 0);
      if (envioFromChildren > 0) envioMXN = envioFromChildren;
    }

    // Fallback para servicios sin monto explícito (DHL, etc.): leer directamente desde DB
    if (envioMXN === 0) {
      envioMXN = Number(pkg.saldo_pendiente) || Number(pkg.assigned_cost_mxn) || 0;
    }

    // DHL (AA_DHL): el 'monto' que manda el backend YA trae todo —importación
    // con su impuesto, paquetería nacional y GEX—, porque se arma sumando
    // import_cost_mxn + national_cost_mxn + GEX y no confiando en
    // total_cost_mxn, que es ambiguo entre guías viejas y nuevas.
    //
    // `national_shipping_cost` viaja aparte SOLO para poder pintar el renglón
    // del desglose, y el propio backend lo advierte donde lo manda. Sumarlo
    // aquí lo cobraba dos veces: a Sankie Guo (S105) la pantalla le mostró
    // $11,121.00 por dos cajas que valían $10,173.00, exactamente $474.00 de
    // Paquete Express repetido en cada una (TKT-2026-2876).
    //
    // Los cargos extra sí van fuera del monto y se suman.
    const isDhl = pkg.shipment_type === 'dhl' || pkg.servicio === 'AA_DHL' || pkg.servicio === 'DHL_MTY';
    if (isDhl) {
      const extraMxnDhl = Number(pkg.extra_charges_total) || 0;
      return envioMXN + extraMxnDhl;
    }

    const gexFromChildren = included.reduce((sum, g) => sum + (Number(g.gex_total_cost) || 0), 0);

    const gex = (Number(pkg.gex_total_cost) || 0) > 0 ? (Number(pkg.gex_total_cost) || 0) : gexFromChildren;
    const paq = getNationalShippingMXN(pkg); // incluye fallback mínimo $400 si no hay cotización
    const extra = Number(pkg.extra_charges_total) || 0;
    return envioMXN + gex + paq + extra;
  };

  const isPaidPackage = (pkg: PackageTracking): boolean => {
    const status = (pkg.payment_status || '').toLowerCase();
    const montoPagado = Number(pkg.monto_pagado || 0);
    const saldoPendiente = Number(pkg.saldo_pendiente ?? getPackageTotalMXN(pkg));

    if (pkg.client_paid) return true;
    if (['paid', 'authorized', 'approved', 'completed', 'settled'].includes(status)) return true;
    if (saldoPendiente <= 0 && (montoPagado > 0 || status === 'authorized' || status === 'approved')) return true;
    return false;
  };

  const isPackagePayable = (pkg: PackageTracking): boolean => {
    return !isPaidPackage(pkg) && pkg.status !== 'delivered' && getPackageTotalMXN(pkg) > 0;
  };

  /**
   * Una guía con etiqueta de paquetería ya impresa/generada NO puede modificar
   * sus instrucciones de entrega: el destino y la paquetería ya están comprometidos.
   */
  const hasPrintedLabel = (pkg: PackageTracking): boolean => {
    return !!(pkg.national_label_url || pkg.national_tracking);
  };

  const selectedServiceType = useMemo(() => {
    const selected = packages.filter(p => selectedPackageIds.includes(p.id));
    if (selected.length === 0) return 'china_air';
    const p0 = selected[0] as any;
    // TDX se identifica por servicio/air_source/service_type aunque el backend
    // exponga shipment_type='china_air' (TDX es un servicio aéreo). Debe usar su
    // propio servicio de paqueterías 'tdi_express', no china_air.
    const isTdx = ['servicio', 'air_source', 'service_type', 'shipment_type']
      .some(k => String(p0?.[k] || '').toLowerCase() === 'tdi_express');
    if (isTdx) return 'tdi_express';
    const raw = selected[0]?.shipment_type || selected[0]?.servicio || 'china_air';
    // Mapear los valores internos del DB a los identificadores del carrier system
    const serviceMap: Record<string, string> = {
      'AIR_CHN_MX': 'china_air', 'china_air': 'china_air', 'TDI_AEREO': 'china_air',
      'SEA_CHN_MX': 'china_sea', 'china_sea': 'china_sea', 'maritime': 'china_sea', 'MAR_CHN_MX': 'china_sea', 'fcl': 'china_sea', 'FCL_CHN_MX': 'china_sea',
      'POBOX_USA': 'usa_pobox', 'usa_pobox': 'usa_pobox', 'air': 'usa_pobox',
      'NATIONAL': 'dhl', 'dhl': 'dhl', 'mx_cedis': 'dhl', 'AA_DHL': 'dhl', 'DHL_MTY': 'dhl',
      // TDX / TDI Express usa su propio servicio de paqueterías (antes caía a china_air).
      'TDI_EXPRESS': 'tdi_express', 'tdi_express': 'tdi_express', 'TDX': 'tdi_express',
    };
    return serviceMap[raw] || 'china_air';
  }, [packages, selectedPackageIds]);

  // Total de cajas del embarque para los paquetes seleccionados
  const shipmentTotalBoxes = useMemo(() => {
    const selected = packages.filter(p => selectedPackageIds.includes(p.id));
    return selected.reduce((sum, p) => sum + (p.total_boxes && p.total_boxes > 1 ? p.total_boxes : 1), 0);
  }, [packages, selectedPackageIds]);

  // ¿Todos los paquetes seleccionados son FCL? En ese caso no se pide paquetería
  // (la mercancía se mueve por trailer dedicado), solo dirección de entrega.
  const isFCLSelection = useMemo(() => {
    const selected = packages.filter(p => selectedPackageIds.includes(p.id));
    if (selected.length === 0) return false;
    return selected.every((p) => {
      const svc = String(p.servicio || '').toUpperCase();
      const merch = String((p as unknown as { merchandise_type?: string }).merchandise_type || '').toUpperCase();
      return svc === 'FCL_CHN_MX' || svc === 'FCL' || merch === 'FCL';
    });
  }, [packages, selectedPackageIds]);

  // Siempre aplica a todo el embarque (preseleccionado)
  // const hasMultiBoxShipment = useMemo(() => {
  //   const selected = packages.filter(p => selectedPackageIds.includes(p.id));
  //   return selected.some(p => p.total_boxes && p.total_boxes > 1);
  // }, [packages, selectedPackageIds]);

  // Opciones de paquetería dinámicas desde la API
  const [carrierServices, setCarrierServices] = useState<{ id: string; name: string; description: string; price: string; subtext?: string; icon: string; allowsCollect?: boolean; isDynamic?: boolean; isTotalPrice?: boolean; isCollect?: boolean }[]>([]);
  const [carrierImageFailed, setCarrierImageFailed] = useState<Record<string, boolean>>({});
  // 🎨 Logo "X" de EntregaX (brand asset activo) para sobreescribir el
  // ícono de cualquier paquetería interna (carrier_key empezando con "entregax_").
  // Nota: el valor aún no se consume (WIP). Se mantiene el setter para no
  // perder la carga del asset; re-agrega `entregaxLogoUrl` cuando lo uses.
  const [, setEntregaxLogoUrl] = useState<string>('');
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${API_URL}/api/brand-assets/active`);
        const data = await res.json();
        const url = data?.assets?.entregax_x_only?.url || '';
        if (!cancelled && url) setEntregaxLogoUrl(url);
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, []);
  // Cache de carriers por tipo de servicio para el formulario de direcciones
  const [carriersPerService, setCarriersPerService] = useState<Record<string, { id: string; name: string; icon: string }[]>>({});
  const fetchCarriersForService = async (serviceType: string) => {
    if (carriersPerService[serviceType]) return carriersPerService[serviceType];
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${API_URL}/api/carrier-options/by-service/${serviceType}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success && data.data) {
        const mapped = data.data.filter((c: any) => c.carrier_type !== 'collect').map((c: any) => {
          let iconUrl = resolveCarrierIconUrl(c.icon) || '🚛';
          return { id: c.carrier_key, name: c.name, icon: iconUrl };
        });
        setCarriersPerService(prev => ({ ...prev, [serviceType]: mapped }));
        return mapped;
      }
    } catch (err) { console.warn('Error fetching carriers for', serviceType); }
    return [];
  };
  useEffect(() => {
    const fetchCarrierOptions = async () => {
      try {
        const token = localStorage.getItem('token');
        // Para TDX en zona metropolitana de MTY el backend oculta Paquete Express y
        // las "por cobrar" (solo queda EntregaX). Se manda tdx=1 + el CP de la
        // dirección seleccionada para que aplique la regla.
        // ⚖️ El PESO va en la consulta.
        //
        // El catálogo ya trae el tope de cada paquetería (`max_weight_kg`) y el
        // backend ya filtra con él, pero el portal nunca mandaba el peso: sin
        // ese dato el filtro no hace nada y la lista sale completa. Resultado:
        // a un cliente con una caja de 23 kg se le ofrecía igual la guía
        // prepagada de Estafeta —que es de 1 kilo— con su "$99" bien visible.
        // La elegía, y después había que avisarle que su envío no procedía por
        // ese monto. Ocho cajas de entre 2 y 23.4 kg salieron así antes de que
        // el servidor lo bloqueara (TKT-2026-3716, tareas 1003 y 1065).
        //
        // Se manda la caja MÁS PESADA de la selección, que es el mismo criterio
        // con el que el servidor valida al guardar: la guía se compra por caja.
        const pesoMaxCaja = packages
          .filter(p => selectedPackageIds.includes(p.id))
          .reduce((max: number, p: any) => Math.max(max, Number(p.weight) || 0), 0);
        const selAddr = deliveryAddresses.find(a => a.id === selectedDeliveryAddress);
        const zipSel = String(selAddr?.zip_code || '').trim();
        const params = new URLSearchParams();
        if (pesoMaxCaja > 0) params.set('weight', String(pesoMaxCaja));
        if (zipSel) params.set('zip', zipSel);
        // 🎁 Las guías de la selección: el servidor las usa para saber si esto
        // es un envío del Kit de Bienvenida. Las paqueterías reservadas al kit
        // —la prepagada de 1 kilo— solo se ofrecen cuando todas las guías
        // seleccionadas son del kit.
        if (selectedPackageIds.length > 0) params.set('package_ids', selectedPackageIds.join(','));
        if (selectedServiceType === 'tdi_express') params.set('tdx', '1');
        const qs = params.toString() ? `?${params.toString()}` : '';
        const res = await fetch(`${API_URL}/api/carrier-options/by-service/${selectedServiceType}${qs}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (data.success && data.data) {
          setCarrierServices(data.data.map((c: { carrier_key: string; name: string; description: string; price_label: string; subtext: string; icon: string; allows_collect: boolean; carrier_type: string }) => {
            // Fix icon URLs - prefix relative paths with API_URL
            let iconUrl = resolveCarrierIconUrl(c.icon) || '🚛';
            return {
            id: c.carrier_key,
            name: c.name,
            description: c.description || '',
            price: c.price_label || '',
            subtext: c.subtext || undefined,
            icon: iconUrl,
            allowsCollect: c.allows_collect || false,
            isDynamic: c.price_label === 'API',
            isTotalPrice: false,
            isCollect: c.carrier_type === 'collect' || c.allows_collect,
          };
          }));
        }
      } catch (err) {
        // Fallback a opciones hardcoded si la API falla
        console.warn('Carrier options API failed, using defaults', err);
        const allServices = [
          { id: 'local', name: t('cd.carriers.local'), description: t('cd.carriers.localTime'), price: t('cd.carriers.localPrice'), icon: '🚛', forServices: ['china_air', 'china_sea', 'usa_pobox', 'dhl'] },
          { id: 'nacional', name: t('cd.carriers.nacional'), description: t('cd.carriers.nacionalTime'), price: t('cd.carriers.nacionalPrice'), subtext: t('cd.carriers.nacionalSubtext'), icon: '🚚', forServices: ['china_air', 'china_sea'] },
          // El backend identifica el pick-up como 'pickup_hidalgo' (igual que el
          // modulo de etiquetado). Mandando 'pickup' a secas no aplicaba la
          // regla de solo $3 USD y cobraba el flete completo (tarea 291).
          { id: 'pickup_hidalgo', name: t('cd.carriers.pickup'), description: t('cd.carriers.pickupDesc'), price: t('cd.carriers.pickupPrice'), subtext: '$3 x 1 caja', icon: '📍', forServices: ['usa_pobox'] },
          { id: 'express', name: t('cd.carriers.express'), description: t('cd.carriers.expressTime'), price: t('cd.carriers.expressPrice'), subtext: '$350 x 1 caja', icon: '⚡', forServices: ['china_air', 'china_sea', 'usa_pobox', 'dhl'] },
        ];
        setCarrierServices(allServices.filter(s => s.forServices.includes(selectedServiceType)));
      }
    };
    fetchCarrierOptions();
  // La selección de cajas entra como dependencia —por valor, no por
  // referencia— para que al cambiar de caja se vuelva a preguntar con el peso
  // nuevo: una paquetería que no aplica a una caja pesada sí puede aplicar a
  // la siguiente.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedServiceType, selectedDeliveryAddress, selectedPackageIds.join(',')]);

  const getCarrierImageFallbackText = (carrierId: string, carrierName: string): string => {
    const id = String(carrierId || '').toLowerCase();
    const name = String(carrierName || '').toLowerCase();
    if (id.includes('paquete_express') || name.includes('paquete express')) return 'Paquete express';
    if (id.includes('entregax') || id === 'local' || name.includes('entregax')) return 'EntregaX';
    return carrierName || 'Paquetería';
  };

  // Cotizar dinámicamente Paquete Express cuando hay carrier con price='API'
  useEffect(() => {
    const hasDynamicCarrier = carrierServices.some(s => s.isDynamic);
    if (!hasDynamicCarrier || !selectedDeliveryAddress || !deliveryModalOpen) return;

    const addr = deliveryAddresses.find(a => a.id === selectedDeliveryAddress);
    if (!addr?.zip_code) return;

    const selected = packages.filter(p => selectedPackageIds.includes(p.id));
    if (selected.length === 0) return;

    // Calcular dimensiones promedio y peso total
    let totalWeight = 0;
    let sumLength = 0, sumWidth = 0, sumHeight = 0;
    let parsedCount = 0;
    selected.forEach(pkg => {
      totalWeight += Number(pkg.weight) || 1;
      if (pkg.dimensions) {
        const parts = pkg.dimensions.replace(/cm/gi, '').split(/[×x]/i).map((s: string) => parseFloat(s.trim()));
        if (parts.length >= 3 && parts.every((n: number) => !isNaN(n) && n > 0)) {
          sumLength += parts[0]; sumWidth += parts[1]; sumHeight += parts[2];
          parsedCount++;
        }
      }
    });
    const avgLength = parsedCount > 0 ? Math.round(sumLength / parsedCount) : 30;
    const avgWidth = parsedCount > 0 ? Math.round(sumWidth / parsedCount) : 30;
    const avgHeight = parsedCount > 0 ? Math.round(sumHeight / parsedCount) : 30;

    const packageCount = selected.reduce((sum, p) => sum + (p.total_boxes && p.total_boxes > 1 ? p.total_boxes : 1), 0);

    // El precio de Paquete Express depende del CEDIS de donde sale la caja (su
    // tarifario va por bandas de kilómetros), así que le decimos al backend cuál
    // caja es. Solo de las que viven en `packages`: los ids de dhl_shipments y
    // maritime_orders se pisan con los de packages y apuntarían a otra bodega.
    const tipoOtraTabla = ['dhl', 'maritime', 'container'];
    const cajaParaOrigen = selected.find(p =>
      p.id != null && !tipoOtraTabla.includes(String((p as any).shipment_type || '').toLowerCase()));

    const fetchPqtxQuote = async () => {
      // Reset state
      setPqtxNoCoverage(false);
      setPqtxOcurreInfo(null);
      setCarrierServices(prev => prev.map(s =>
        s.isDynamic ? { ...s, price: 'API' } : s
      ));
      setPqtxQuoteLoading(true);
      try {
        const token = localStorage.getItem('token');
        const res = await fetch(`${API_URL}/api/shipping/pqtx-quote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            destZipCode: addr.zip_code,
            packageCount,
            weight: totalWeight > 0 ? Math.ceil(totalWeight / packageCount) : 1,
            length: avgLength,
            width: avgWidth,
            height: avgHeight,
            packageId: cajaParaOrigen?.id ?? null,
          }),
        });
        const data = await res.json();
        if (data.available === false || data.noCoverage === true) {
          setPqtxNoCoverage(true);
          setCarrierServices(prev => prev.map(s =>
            s.isDynamic ? { ...s, price: '—' } : s
          ));
          setSelectedCarrierService(prev =>
            prev === 'paquete_express' || prev === 'paquete_express_pc' ? '' : prev
          );
        } else if (data.success && data.type === 'ocurre') {
          const perBox = data.pricePerBox || 400;
          setPqtxOcurreInfo({ usedZip: data.usedZip, nearestBranch: data.nearestBranch, branch: data.branch });
          setCarrierServices(prev => prev.map(s =>
            s.isDynamic
              ? { ...s, price: `$${perBox.toLocaleString('es-MX')}`, subtext: data.estimatedDays || s.subtext, isTotalPrice: false }
              : s
          ));
        } else if (data.success && (data.pricePerBox || data.clientPrice)) {
          const perBox = data.pricePerBox || data.clientPrice;
          setCarrierServices(prev => prev.map(s =>
            s.isDynamic
              ? { ...s, price: `$${perBox.toLocaleString('es-MX')}`, subtext: data.estimatedDays || s.subtext, isTotalPrice: false }
              : s
          ));
        } else {
          setCarrierServices(prev => prev.map(s =>
            s.isDynamic && s.price === 'API' ? { ...s, price: 'Cotizar' } : s
          ));
        }
      } catch (err) {
        console.warn('Error cotizando Paquete Express:', err);
        setCarrierServices(prev => prev.map(s =>
          s.isDynamic && s.price === 'API' ? { ...s, price: 'Cotizar' } : s
        ));
      } finally {
        setPqtxQuoteLoading(false);
      }
    };
    fetchPqtxQuote();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [carrierServices.length, selectedDeliveryAddress, deliveryModalOpen, selectedPackageIds]);

  // 🔁 Auto-reset del carrier seleccionado al cambiar de dirección (zona del ZIP)
  useEffect(() => {
    if (!deliveryModalOpen) return;
    const addr = deliveryAddresses.find(a => a.id === selectedDeliveryAddress);
    const zipStr = String(addr?.zip_code || '').trim();
    const padded = /^\d{4,5}$/.test(zipStr) ? zipStr.padStart(5, '0') : '';
    const p2 = padded.substring(0, 2);
    const inMtyMetro = ['64','65','66','67'].includes(p2);
    const inCdmxMetro = ['01','02','03','04','05','06','07','08','09','10','11','12','13','14','15','16','50','51','52','53','54','55','56','57'].includes(p2);
    // PO Box USA: EntregaX Local CDMX nunca es válido
    const isPoboxSelection = selectedPackageIds.some(pkgId => {
      const pkg = packages.find(p => p.id === pkgId);
      return String(pkg?.shipment_type || pkg?.servicio || '').toUpperCase() === 'POBOX_USA';
    });
    const id = String(selectedCarrierService || '').toLowerCase();
    const isLocalMty = id === 'local' || id === 'entregax_local_mty' || id === 'entregax_local';
    const isLocalCdmx = id === 'entregax_local_cdmx';
    const isPqtx = id === 'paquete_express' || id === 'paquete_express_pc';
    let valid = true;
    if (inMtyMetro) valid = isLocalMty;
    else if (inCdmxMetro && !isPoboxSelection) valid = isLocalCdmx;
    else valid = isPqtx || selectedCarrierService === 'por_cobrar';

    if (!valid) {
      const fallback = inMtyMetro
        ? (carrierServices.find(s => ['local','entregax_local_mty','entregax_local'].includes(String(s.id).toLowerCase()))?.id)
        : (inCdmxMetro && !isPoboxSelection)
          ? (carrierServices.find(s => String(s.id).toLowerCase() === 'entregax_local_cdmx')?.id)
          : (carrierServices.find(s => String(s.id).toLowerCase() === 'paquete_express')?.id);
      if (fallback) setSelectedCarrierService(fallback);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDeliveryAddress, deliveryModalOpen, carrierServices.length]);

  // Re-fetch carrier options cuando cambia el servicio (reset de precio API)
  // (ya se maneja en el useEffect anterior de fetchCarrierOptions)
  
  // Modal de Pago
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<'card' | 'paypal' | 'branch' | 'transfer' | 'wallet'>('card');  const [requiresInvoice, setRequiresInvoice] = useState(false);
  // Selección de tarjeta Openpay (guardada o nueva tokenizada)
  const [openpaySelection, setOpenpaySelection] = useState<OpenpaySelection>(null);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [invoiceData, setInvoiceData] = useState({
    rfc: '',
    razon_social: '',
    email: '',
    uso_cfdi: 'G03',
    codigo_postal: '',
    regimen_fiscal: '601'
  });
  const paymentGatewayMethods = useMemo(() => [
    { id: 'card', name: t('cd.payment.card'), description: t('cd.payment.cardDesc'), icon: '💳', color: '#00D4AA', provider: 'OpenPay' },
    { id: 'paypal', name: 'PayPal', description: t('cd.payment.paypalDesc'), icon: '🅿️', color: '#0070ba', provider: 'PayPal' },
    { id: 'transfer', name: 'Transferencia bancaria', description: 'Transferencia SPEI con opción de factura', icon: '🏦', color: '#1e88e5', provider: 'Referencia' },
    { id: 'branch', name: t('cd.payment.branch'), description: t('cd.payment.branchDesc'), icon: '💵', color: '#f39c12', provider: 'Referencia' },
  ], [t]);
  
  // Modal Historial de Paquetes
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [historyPackages, setHistoryPackages] = useState<PackageTracking[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  
  // Modal Detalle de Paquete
  const [packageDetailOpen, setPackageDetailOpen] = useState(false);
  // Recorrido del contenedor marítimo: los 12 pasos con sus días (tarea 478).
  // Se carga al abrir Ver Detalles de un embarque que ya tiene contenedor.
  const [recorrido, setRecorrido] = useState<any | null>(null);
  const [recorridoCargando, setRecorridoCargando] = useState(false);
  const cargarRecorrido = async (numeroContenedor?: string | null) => {
    setRecorrido(null);
    if (!numeroContenedor) return;
    setRecorridoCargando(true);
    try {
      const r = await api.get(`/client/containers/${encodeURIComponent(numeroContenedor)}/linea-tiempo`);
      setRecorrido(r.data);
    } catch { /* sin recorrido, el detalle se muestra igual */ }
    finally { setRecorridoCargando(false); }
  };
  const [selectedPackage, setSelectedPackage] = useState<PackageTracking | null>(null);
  const [highlightedGuideTracking, setHighlightedGuideTracking] = useState<string | null>(null);
  const [boxListExpanded, setBoxListExpanded] = useState(false);
  const [includedGuidesExpanded, setIncludedGuidesExpanded] = useState(false);

  // Modal Trayectoria China (MoJie) - historial de movimientos
  const [trajectoryOpen, setTrajectoryOpen] = useState(false);
  // Seguimiento de contenedor marítimo: los 12 pasos. "Ver Movimientos" pedía
  // el historial genérico de guía, que para un contenedor solo trae los
  // cambios de estatus —y deja fuera los pasos reales del viaje: el ISF, el
  // zarpe, el paso por el almacén de El Paso, el cruce. Ahora, cuando el
  // número es de contenedor, se pide la línea de tiempo (tarea 478).
  const [lineaContenedor, setLineaContenedor] = useState<null | {
    contenedor: string; eta: string | null; con_registro: boolean;
    pasos: Array<{ paso: number; etiqueta: string; hito: string | null; fecha: string | null;
                   fotos: string[]; dias_desde_anterior: number | null; dias_esperando: number | null }>;
  }>(null);
  const [trajectoryLoading, setTrajectoryLoading] = useState(false);
  const [trajectoryError, setTrajectoryError] = useState<string | null>(null);
  const [trajectoryTracking, setTrajectoryTracking] = useState<string>('');
  const [internalHistory, setInternalHistory] = useState<Array<{
    id: number; old_status: string | null; new_status: string; trajectory_name: string | null;
    source: string; notes: string | null; created_at: string;
  }>>([]);
  const [currentStatus, setCurrentStatus] = useState<{
    package_status?: string | null;
    receipt_status?: string | null;
    trajectory_name?: string | null;
    package_updated_at?: string | null;
    receipt_created_at?: string | null;
    last_sync_at?: string | null;
  } | null>(null);

  const handleOpenTrajectory = async (tracking: string) => {
    setTrajectoryOpen(true);
    setTrajectoryTracking(tracking);
    setTrajectoryLoading(true);
    setTrajectoryError(null);
    setInternalHistory([]);
    setCurrentStatus(null);
    setLineaContenedor(null);
    try {
      const token = localStorage.getItem('token');
      const isChinaAir = /^AIR\d+/i.test(tracking);
      // Número de contenedor marítimo: 4 letras y 7 dígitos (ISO 6346).
      const esContenedor = /^[A-Z]{4}\d{7}$/i.test(tracking.trim());

      if (esContenedor) {
        const r = await fetch(`${API_URL}/api/client/containers/${encodeURIComponent(tracking.trim())}/linea-tiempo`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        const d = await r.json();
        if (r.ok && Array.isArray(d?.pasos)) {
          setLineaContenedor(d);
        } else {
          // Si no es suyo o no hay línea, se cae al historial de siempre.
          setTrajectoryError(d?.error || null);
        }
      }

      if (isChinaAir) {
        // Historial de sincronización China
        const resHist = await fetch(`${API_URL}/api/china/status-history/${encodeURIComponent(tracking)}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        const histData = await resHist.json();
        if (histData.success) {
          if (Array.isArray(histData.history)) setInternalHistory(histData.history);
          if (histData.current) setCurrentStatus(histData.current);
        } else {
          setTrajectoryError(histData.error || 'No se pudo cargar el historial');
        }
      } else if (!esContenedor) {
        // Historial interno de guía (movimientos de estado). Para un contenedor
        // NO se pide: ya se cargó su línea de 12 pasos y enseñar las dos cosas
        // duplicaría la misma información con distinto detalle.
        const resMov = await fetch(`${API_URL}/api/packages/track/${encodeURIComponent(tracking)}/movements`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        const movData = await resMov.json();

        if (!resMov.ok || !movData?.success) {
          setTrajectoryError(movData?.error || 'No se pudo cargar el historial de movimientos');
        } else {
          const mapped = Array.isArray(movData.movements)
            ? movData.movements.map((m: any) => ({
                id: m.id,
                old_status: null,
                new_status: m.status,
                trajectory_name: m.status_label || null,
                source: m.source || 'system',
                notes: m.notes || null,
                created_at: m.created_at,
              }))
            : [];

          setInternalHistory(mapped);
          setCurrentStatus({
            package_status: movData?.current?.status || null,
            receipt_status: null,
            trajectory_name: movData?.current?.status_label || null,
            package_updated_at: movData?.current?.updated_at || null,
            receipt_created_at: null,
            last_sync_at: movData?.current?.updated_at || null,
          });
        }
      }
    } catch (err: any) {
      setTrajectoryError(err?.message || 'Error de conexión');
    } finally {
      setTrajectoryLoading(false);
    }
  };
  
  // Mis Direcciones de Entrega (tab)
  const [addressModalOpen, setAddressModalOpen] = useState(false);
  const [editingAddress, setEditingAddress] = useState<DeliveryAddress | null>(null);
  const [addressForm, setAddressForm] = useState({
    alias: '',
    first_name: '',
    last_name: '',
    street: '',
    exterior_number: '',
    interior_number: '',
    colony: '',
    city: '',
    state: '',
    zip_code: '',
    country: 'México',
    country_code: '+52',
    phone: '',
    reference: '',
    reception_hours: '',
    is_ocurre: false,
    service_types: [] as string[],
    carrier_config: {} as Record<string, string>,
  });
  const [addressSaving, setAddressSaving] = useState(false);
  const [colonyOptions, setColonyOptions] = useState<string[]>([]);
  const [zipLookupLoading, setZipLookupLoading] = useState(false);
  
  // Mis Métodos de Pago
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [showAddPaymentMethod, setShowAddPaymentMethod] = useState(false);
  const [newPaymentMethod, setNewPaymentMethod] = useState({
    type: 'card' as 'card' | 'paypal' | 'bank_transfer',
    alias: '',
    cardNumber: '',
    expiryDate: '',
    cvv: '',
    holderName: '',
    paypalEmail: '',
    bankName: '',
    clabe: '',
    beneficiary: '',
  });
  
  // Carrusel de slides
  const [carouselSlides, setCarouselSlides] = useState<any[]>([]);
  const [currentSlide, setCurrentSlide] = useState(0);
  
  // Wallet Status
  const [walletStatus, setWalletStatus] = useState<WalletStatus | null>(null);

  // Referencia FIJA para fondear la cartera general. Ocupa el lugar de la CLABE
  // virtual de Openpay, que nunca se aprovisionó y quedaba escondida.
  const [fundingRef, setFundingRef] = useState<{
    reference: string; configurada: boolean;
    banco: { empresa: string; beneficiario: string; bank_name: string; bank_clabe: string } | null;
  } | null>(null);

  // Saldo a favor POR SERVICIO (billetera_servicio). Bolsa distinta de
  // wallet_balance: son los excedentes de pago y cada uno solo se puede usar en
  // el servicio que lo generó. Hasta ahora la web no lo leía y el cliente que
  // pagaba de más no veía su dinero en ningún lado (TKT-2026-2440).
  const [serviceSaldos, setServiceSaldos] = useState<{
    servicio: string; servicioNombre: string; saldo: number; currency: string;
  }[]>([]);

  // Referidos / Invita y Gana
  const [referralCode, setReferralCode] = useState<string>('');
  // Tarifas de referencia (para el recuadro informativo): USD/m³ marítimo y USD/kg aéreo.
  const [refRates, setRefRates] = useState<{ maritimo: number; aereo: number } | null>(null);
  // Info X-Pay para el recuadro: comisión (con/sin factura) y tipo de cambio USD.
  const [xpayInfo, setXpayInfo] = useState<{ tc: number; comCon: number; comSin: number } | null>(null);
  const [myReferrals, setMyReferrals] = useState<any[]>([]);
  const [referralStats, setReferralStats] = useState<{ total: number; validated: number; pending: number; earnings: number }>({ total: 0, validated: 0, pending: 0, earnings: 0 });

  // Cuentas por Pagar
  const [pendingPayments, setPendingPayments] = useState<{
    totalPending: number;
    byService: { service: string; serviceName: string; companyName: string; invoices: any[]; subtotal: number }[];
    invoices: any[];
  } | null>(null);
  const [showPendingPayments, setShowPendingPayments] = useState(false);
  const [paymentOrders, setPaymentOrders] = useState<any[]>([]);
  const [loadingPaymentOrders, setLoadingPaymentOrders] = useState(false);

  // Créditos por servicio (modal)
  const [showCreditsModal, setShowCreditsModal] = useState(false);
  const [serviceCredits, setServiceCredits] = useState<any[]>([]);
  const [serviceCreditsTotals, setServiceCreditsTotals] = useState<{ credit_limit: number; used_credit: number; available_credit: number } | null>(null);
  const [loadingServiceCredits, setLoadingServiceCredits] = useState(false);

  const loadServiceCredits = async () => {
    try {
      setLoadingServiceCredits(true);
      const res = await api.get('/my/service-credits');
      if (res.data?.success) {
        setServiceCredits(res.data.credits || []);
        setServiceCreditsTotals(res.data.totals || null);
      }
    } catch (e) {
      console.error('Error cargando créditos por servicio:', e);
    } finally {
      setLoadingServiceCredits(false);
    }
  };

  // Abonar el saldo a favor del monedero a una línea de crédito usada (tarea 1162).
  // Antes solo existía en la app del cliente y en el panel del asesor; el portal
  // web solo mostraba la deuda sin dejar liquidarla. Reusa el mismo endpoint.
  const [pagoCreditoServicio, setPagoCreditoServicio] = useState('');
  const [pagoCreditoMonto, setPagoCreditoMonto] = useState('');
  const [pagandoCredito, setPagandoCredito] = useState(false);
  const aplicarPagoCreditoCliente = async () => {
    const monto = Number(pagoCreditoMonto);
    const saldo = Number(walletStatus?.wallet_balance || 0);
    if (!pagoCreditoServicio) { setSnackbar({ open: true, severity: 'warning', message: 'Elige a qué línea abonar' }); return; }
    if (!Number.isFinite(monto) || monto <= 0) { setSnackbar({ open: true, severity: 'warning', message: 'Escribe un monto válido' }); return; }
    if (monto > saldo) { setSnackbar({ open: true, severity: 'warning', message: 'El monto excede tu saldo a favor' }); return; }
    setPagandoCredito(true);
    try {
      const r = await api.post('/wallet/pay-credit', { amount: monto, service: pagoCreditoServicio });
      setSnackbar({ open: true, severity: 'success', message: r.data?.message || '✅ Abono aplicado a tu crédito' });
      setPagoCreditoMonto(''); setPagoCreditoServicio('');
      loadWalletStatus();
      loadServiceCredits();
    } catch (e: any) {
      // El backend dice exactamente qué pasó (saldo insuficiente, monto mayor a
      // la deuda, servicio equivocado); se muestra tal cual.
      setSnackbar({ open: true, severity: 'error', message: e?.response?.data?.error || 'No se pudo aplicar el abono' });
    } finally { setPagandoCredito(false); }
  };
  const [expandedOrderId, setExpandedOrderId] = useState<number | null>(null);
  const [paymentInstructionsDialog, setPaymentInstructionsDialog] = useState<{
    open: boolean;
    reference: string;
    amount: number;
    currency: string;
    expiresAt: string;
    method?: 'cash' | 'transfer';
    bankInfo: { banco: string; clabe: string; cuenta: string; beneficiario: string; concepto: string };
    branchInfo: { nombre: string; direccion: string; telefono: string; horario: string };
  } | null>(null);

  // Voucher upload
  const [voucherDialog, setVoucherDialog] = useState<{ open: boolean; order: any } | null>(null);
  const [voucherList, setVoucherList] = useState<any[]>([]);
  const [voucherUploading, setVoucherUploading] = useState(false);
  const [voucherOcr, setVoucherOcr] = useState<any>(null);
  const [voucherEditAmount, setVoucherEditAmount] = useState('');
  const [paymentOrderTab, setPaymentOrderTab] = useState<'active' | 'history'>('active');
  const [voucherConfirming, setVoucherConfirming] = useState(false);
  const [voucherCompleting, setVoucherCompleting] = useState(false);

  // Cancelar orden de pago - confirm dialog
  const [cancelOrderDialog, setCancelOrderDialog] = useState<{ open: boolean; orderId: number | null; reference: string }>({ open: false, orderId: null, reference: '' });
  const [cancelOrderLoading, setCancelOrderLoading] = useState(false);

  // Pagar en línea (tarjeta / PayPal) desde diálogo de Instrucciones
  const [onlinePayDialog, setOnlinePayDialog] = useState<{ open: boolean; order: any | null }>({ open: false, order: null });
  const [onlinePayLoading, setOnlinePayLoading] = useState<'card' | 'paypal' | 'wallet' | 'credit' | null>(null);
  const [openpayAvailable, setOpenpayAvailable] = useState<boolean>(false);
  const [onlinePayInvoice, setOnlinePayInvoice] = useState(false);
  // Aplicación parcial de crédito: cuando el crédito del servicio < monto total, el usuario
  // puede aplicar ese crédito y pagar el restante con tarjeta/paypal/saldo.
  const [creditPartial, setCreditPartial] = useState<{ service: string; creditAmount: number; applied: boolean } | null>(null);
  // Aplicación parcial de saldo a favor: el usuario puede aplicar parte (o todo) del wallet
  // y combinar con crédito y/o una pasarela externa.
  const [walletPartial, setWalletPartial] = useState<{ walletAmount: number; applied: boolean } | null>(null);

  // Saldo a favor POR SERVICIO aplicable a la orden que se está pagando.
  // Es otra bolsa que el monedero general: se genera al pagar de más y solo
  // sirve en el mismo servicio. Hasta ahora se podía ver pero no gastar —el
  // endpoint existía y ningún botón lo llamaba— y por eso el cliente con
  // $80,279 de DHL no encontraba cómo usarlos (TKT-2026-2452).
  const [saldoServicioOrden, setSaldoServicioOrden] = useState<{
    servicio: string; servicioNombre: string; disponible: number; aplicable: number;
  } | null>(null);
  const [aplicandoSaldoServicio, setAplicandoSaldoServicio] = useState(false);
  // Edición manual del monto de crédito a aplicar (redistribuye saldo+crédito vs pasarela)
  const [adjustingGateway, setAdjustingGateway] = useState(false);
  const [editingCreditAmount, setEditingCreditAmount] = useState(false);
  const [creditInput, setCreditInput] = useState<string>('');

  useEffect(() => {
    if (!paymentModalOpen) return;

    const svcMap: Record<string, string> = {
      china_air: 'aereo',
      china_sea: 'maritimo',
      usa_pobox: 'po_box',
      dhl: 'dhl_liberacion',
    };
    const svcType = svcMap[selectedServiceType] || 'aereo';

    setOpenpayAvailable(false);
    api.get(`/payments/openpay/available?service=${svcType}`)
      .then((r: any) => {
        const available = !!r.data?.available;
        setOpenpayAvailable(available);
        if (!available) {
          setSelectedPaymentMethod((prev) => (prev === 'card'
            ? (selectedPackageIds.length > 1 ? 'branch' : 'paypal')
            : prev));
        }
      })
      .catch(() => {
        setOpenpayAvailable(false);
        setSelectedPaymentMethod((prev) => (prev === 'card'
          ? (selectedPackageIds.length > 1 ? 'branch' : 'paypal')
          : prev));
      });
  }, [paymentModalOpen, selectedServiceType, selectedPackageIds.length]);

  const loadVoucherList = async (orderId: number) => {
    try {
      const res = await api.get(`/payment/voucher/${orderId}`);
      if (res.data.vouchers) setVoucherList(res.data.vouchers);
    } catch (e) { console.error(e); }
  };

  const handleVoucherUpload = async (file: File) => {
    if (!voucherDialog?.order) return;
    setVoucherUploading(true);
    setVoucherOcr(null);
    try {
      const fd = new FormData();
      fd.append('voucher', file);
      fd.append('payment_order_id', String(voucherDialog.order.id));
      fd.append('service_type', voucherDialog.order.packages?.[0]?.service_type || 'po_box');
      fd.append('payment_reference', voucherDialog.order.payment_reference);
      const res = await api.post('/payment/voucher/upload', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      if (res.data.voucher) {
        setVoucherOcr(res.data.voucher);
        setVoucherEditAmount(String(res.data.voucher.detected_amount || ''));
        await loadVoucherList(voucherDialog.order.id);
      } else {
        setSnackbar({ open: true, message: res.data.error || 'Error al subir', severity: 'error' });
      }
    } catch (e: any) {
      setSnackbar({ open: true, message: e.response?.data?.error || e.message, severity: 'error' });
    }
    setVoucherUploading(false);
  };

  const confirmVoucherWeb = async () => {
    if (!voucherOcr || !voucherDialog?.order) return;
    setVoucherConfirming(true);
    try {
      const res = await api.post('/payment/voucher/confirm', { voucher_id: voucherOcr.id, declared_amount: parseFloat(voucherEditAmount) || 0 });
      if (res.data.success) {
        setVoucherOcr(null);
        setVoucherEditAmount('');
        await loadVoucherList(voucherDialog.order.id);
        setSnackbar({ open: true, message: '✅ Comprobante confirmado', severity: 'success' });
      }
    } catch (e: any) { setSnackbar({ open: true, message: e.response?.data?.error || e.message, severity: 'error' }); }
    setVoucherConfirming(false);
  };

  const completeVoucherPayment = async () => {
    if (!voucherDialog?.order) return;
    setVoucherCompleting(true);
    try {
      const res = await api.post('/payment/voucher/complete', { payment_order_id: voucherDialog.order.id });
      if (res.data.success) {
        const msg = res.data.surplus_amount > 0 ? `Comprobantes enviados. Excedente: $${Number(res.data.surplus_amount).toFixed(2)} MXN a tu billetera` : 'Comprobantes enviados. Tu pago será verificado pronto.';
        setSnackbar({ open: true, message: `✅ ${msg}`, severity: 'success' });
        setVoucherDialog(null);
        loadPaymentOrders();
      } else {
        setSnackbar({ open: true, message: res.data.error || 'Error', severity: 'error' });
      }
    } catch (e: any) { setSnackbar({ open: true, message: e.response?.data?.error || e.message, severity: 'error' }); }
    setVoucherCompleting(false);
  };

  const getVoucherTotal = () => voucherList.filter(v => v.status !== 'rejected').reduce((s, v) => s + (Number(v.declared_amount) || Number(v.detected_amount) || 0), 0);
  const canCompleteVoucher = () => {
    const confirmed = voucherList.filter(v => v.status === 'pending_review' || v.status === 'approved');
    return confirmed.length > 0 && getVoucherTotal() >= Number(voucherDialog?.order?.amount || 0);
  };

  // Cotizador Universal
  const [quoteService, setQuoteService] = useState<string>('');
  const [cbmLargo, setCbmLargo] = useState('');
  const [cbmAncho, setCbmAncho] = useState('');
  const [cbmAlto, setCbmAlto] = useState('');
  const [cbmPeso, setCbmPeso] = useState('');
  const [quoteCantidad, setQuoteCantidad] = useState('1');
  const [quoteValorUsd, setQuoteValorUsd] = useState('');
  const [quoteCategoria, setQuoteCategoria] = useState('');
  const [quoteCbm, setQuoteCbm] = useState('');
  const [quoteMaritimoMode, setQuoteMaritimoMode] = useState<'volumen' | 'fcl_40'>('volumen');
  // Contenedor dedicado: el precio depende de la RUTA (cada puerto tiene el
  // suyo) y del ESTADO de entrega (el tramo nacional se suma aparte). Sin esos
  // dos datos el backend no puede usar el precio del mes y cae al número viejo,
  // que es justo lo que Juan Segura vio el 1-oct: "aún no me pregunta lo de los
  // estados y me sigue dando precio viejo" (tarea 671).
  const [elpOpciones, setElpOpciones] = useState<{
    rutas: Array<{ id: number; nombre: string; origen: string; destino: string; cotiza: boolean; motivo?: string }>;
    estados: Array<{ estado: string; cobertura: string; tarifa_usd: number | null }>;
  } | null>(null);
  const [quoteRutaId, setQuoteRutaId] = useState<number | ''>('');
  const [quoteEstado, setQuoteEstado] = useState('');
  useEffect(() => {
    if (quoteMaritimoMode !== 'fcl_40' || elpOpciones) return;
    api.get('/public/elp/opciones')
      .then(r => {
        setElpOpciones(r.data);
        // La ruta NO se pregunta: se usa CHN-ELP-MEX, que es por donde entra el
        // contenedor dedicado. Preguntarla era trabajo para el cliente sin nada
        // que decidir, y si no la tocaba el cotizador se quedaba sin cotizar.
        const rutas = (r.data?.rutas || []) as { id: number; nombre: string; cotiza: boolean }[];
        const elp = rutas.find(x => /ELP/i.test(String(x.nombre || '')) && x.cotiza);
        const cotizables = rutas.filter(x => x.cotiza);
        // Si ELP no tiene precio del mes, se toma la única que sí cotice; y si
        // hay varias y ELP no está, entonces sí hay algo que preguntar.
        if (elp) setQuoteRutaId(elp.id);
        else if (cotizables.length === 1) setQuoteRutaId(cotizables[0].id);
      })
      .catch(() => setElpOpciones({ rutas: [], estados: [] }));
  }, [quoteMaritimoMode, elpOpciones]);
  const [quoteAirSubservice, setQuoteAirSubservice] = useState<'tdi_aereo' | 'tdi_express'>('tdi_aereo');
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteResult, setQuoteResult] = useState<any>(null);
  const [publicRates, setPublicRates] = useState<any>(null);
  const [ratesLoading, setRatesLoading] = useState(false);
  const [maritimeTiers, setMaritimeTiers] = useState<Array<{ category: string; min_cbm: string; max_cbm: string; price: string; is_flat_fee: boolean; notes: string }>>([]);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);

  // Solicitud de cotización formal
  const [formalQuoteOpen, setFormalQuoteOpen] = useState(false);
  const [formalQuotePhotos, setFormalQuotePhotos] = useState<File[]>([]);
  const [formalQuotePackingList, setFormalQuotePackingList] = useState<File | null>(null);
  const [formalQuoteDesc, setFormalQuoteDesc] = useState('');
  const [formalQuoteNotes, setFormalQuoteNotes] = useState('');
  const [formalQuoteSubmitting, setFormalQuoteSubmitting] = useState(false);

  useEffect(() => {
    // Limpiar datos en caché al montar el componente
    localStorage.removeItem('dashboard_data');
    localStorage.removeItem('packages_data');
    sessionStorage.clear();
    
    loadData();
    loadServiceAddresses();
    loadDeliveryAddresses();
    loadPaymentMethods();
    loadWalletStatus();
    loadServiceSaldos();
    loadFundingRef();
    loadReferralData();
    loadPendingPayments();
    loadPaymentOrders();
    loadServiceCredits();
    loadCarouselSlides();
    loadAdvisorInfo();
    loadFiscalData();
    
    const user = localStorage.getItem('user');
    if (user) {
      const parsed = JSON.parse(user);
      setUserName(parsed.name?.split(' ')[0] || 'Cliente');
      setBoxId(parsed.boxId || parsed.box_id || 'N/A');
    }

    // Verificar callbacks de pago en la URL
    const urlParams = new URLSearchParams(window.location.search);
    const paymentStatus = urlParams.get('payment_status');
    const paymentId = urlParams.get('payment_id');
    const paymentMethod = urlParams.get('method');
    const paymentSuccess = urlParams.get('paymentSuccess');
    const paymentError = urlParams.get('paymentError');
    const paymentRef = urlParams.get('ref');

    if (paymentSuccess === 'true') {
      setSnackbar({ 
        open: true, 
        message: `✅ ¡Pago procesado exitosamente!${paymentRef ? ` Referencia: ${paymentRef}` : ''}`, 
        severity: 'success' 
      });
      // Recargar datos para reflejar los paquetes pagados
      setTimeout(() => { loadData(); }, 1000);
      window.history.replaceState({}, document.title, window.location.pathname);
    } else if (paymentError === 'true') {
      // El backend nos manda code= y action= cuando el cobro falla en PayPal/OpenPay.
      // Traducimos con la clave i18n específica si la conocemos.
      const code = (urlParams.get('code') || '').toUpperCase();
      const action = urlParams.get('action') || 'contact_support';
      // Mapeo code → clave i18n (mismas que paypalErrors.ts en backend)
      const CODE_TO_KEY: Record<string, string> = {
        INSTRUMENT_DECLINED: 'pp.declined',
        PAYER_ACTION_REQUIRED: 'pp.action_required',
        PAYER_CANNOT_PAY: 'pp.cannot_pay',
        COMPLIANCE_VIOLATION: 'pp.compliance',
        TRANSACTION_REFUSED: 'pp.refused',
        CARD_TYPE_NOT_SUPPORTED: 'pp.card_type',
        ORDER_ALREADY_CAPTURED: 'pp.already_paid',
        ORDER_NOT_APPROVED: 'pp.not_approved',
        PAYEE_BLOCKED_TRANSACTION: 'pp.payee_blocked',
        AGREEMENT_ALREADY_CANCELLED: 'pp.agreement_cancel',
        CURRENCY_NOT_SUPPORTED: 'pp.currency_not_supported',
        MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED: 'pp.max_attempts',
        REDIRECT_PAYER_FOR_ALTERNATE_FUNDING: 'pp.alt_funding',
        INSUFFICIENT_FUNDS: 'pp.insufficient_funds',
        EXPIRED_CARD: 'pp.expired_card',
        SUSPECTED_FRAUD: 'pp.suspected_fraud',
        LOST_OR_STOLEN: 'pp.lost_stolen',
        INVALID_ACCOUNT: 'pp.invalid_account',
        INVALID_OR_RESTRICTED_CARD: 'pp.invalid_card',
        DO_NOT_HONOR: 'pp.do_not_honor',
        GENERIC_DECLINE: 'pp.generic_decline',
        CVV2_FAILURE_POSSIBLE_RETRY_WITH_CVV: 'pp.cvv_retry',
        CARD_CLOSED: 'pp.card_closed',
        PAYMENT_AUTHORIZATION_EXPIRED: 'pp.auth_expired',
        PENDING_REVIEW: 'pp.pending_review',
        PAYER_ACCOUNT_RESTRICTED: 'pp.payer_restricted',
        PENDING: 'pp.pending',
        PAYPAL_ERROR: 'pp.unknown',
      };
      const key = CODE_TO_KEY[code] || 'pp.unknown';
      const actionLabel = t(`pp.action.${action}`, { defaultValue: '' });
      const message = `❌ ${t(key, { defaultValue: t('pp.unknown') })}${actionLabel ? ` — ${actionLabel}` : ''}`;
      setSnackbar({ open: true, message, severity: 'error' });
      window.history.replaceState({}, document.title, window.location.pathname);
    } else if (paymentStatus && paymentId) {
      handlePaymentCallback(paymentStatus, paymentId, paymentMethod);
      // Limpiar URL después de procesar
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  // Manejar callbacks de las pasarelas de pago
  const handlePaymentCallback = async (status: string, paymentId: string, method: string | null) => {
    try {
      if (status === 'success' || status === 'completed') {
        setSnackbar({ 
          open: true, 
          message: `✅ ${t('cd.alerts.paymentSuccess', { method: method || '' })}`, 
          severity: 'success' 
        });
        
        // Recargar datos para actualizar el estado de los paquetes
        await loadData();
        
      } else if (status === 'cancelled' || status === 'failed') {
        setSnackbar({ 
          open: true, 
          message: status === 'cancelled' ? t('cd.alerts.paymentCancelled') : t('cd.alerts.paymentFailed'), 
          severity: 'error' 
        });
      } else if (status === 'pending') {
        setSnackbar({ 
          open: true, 
          message: t('cd.alerts.paymentPending'), 
          severity: 'info' 
        });
      }
      
      // Verificar estado del pago en el backend
      const response = await api.get(`/payments/status/${paymentId}`);
      if (response.data) {
        console.log('Payment status from backend:', response.data);
      }
      
    } catch (error) {
      console.error('Error handling payment callback:', error);
      setSnackbar({ 
        open: true, 
        message: `⚠️ Error verificando estado del pago`, 
        severity: 'warning' 
      });
    }
  };

  // Cargar información del asesor asignado
  const loadAdvisorInfo = async () => {
    try {
      const response = await api.get('/auth/profile');
      if (response.data?.advisor_id && response.data?.advisor_name) {
        setAdvisorInfo({
          id: response.data.advisor_id,
          name: response.data.advisor_name,
          phone: response.data.advisor_phone || '',
          email: response.data.advisor_email || '',
          photo: response.data.advisor_photo || undefined,
        });
      }
    } catch (error) {
      console.error('Error cargando info del asesor:', error);
    }
  };

  // Cargar slides del carrusel
  const loadCarouselSlides = async () => {
    try {
      const response = await api.get('/carousel/slides');
      if (response.data?.slides) {
        setCarouselSlides(response.data.slides);
      }
    } catch (error) {
      console.error('Error cargando carrusel:', error);
    }
  };

  // Cargar datos fiscales del usuario
  const loadFiscalData = async () => {
    try {
      const response = await api.get('/fiscal/data');
      console.log('📄 Datos fiscales recibidos:', response.data);
      if (response.data) {
        // El backend retorna { success, hasCompleteData, fiscal: { razon_social, rfc, ... } }
        const fiscal = response.data.fiscal || response.data;
        setFiscalData({
          fiscal_razon_social: fiscal.razon_social || fiscal.fiscal_razon_social || '',
          fiscal_rfc: fiscal.rfc || fiscal.fiscal_rfc || '',
          fiscal_codigo_postal: fiscal.codigo_postal || fiscal.fiscal_codigo_postal || '',
          fiscal_regimen_fiscal: fiscal.regimen_fiscal || fiscal.fiscal_regimen_fiscal || '',
          fiscal_uso_cfdi: fiscal.uso_cfdi || fiscal.fiscal_uso_cfdi || 'G03',
          hasCompleteData: response.data.hasCompleteData || false,
        });
      }
    } catch (error) {
      console.error('Error cargando datos fiscales:', error);
    }
  };

  // Guardar datos fiscales del usuario
  const handleSaveFiscalData = async () => {
    if (!invoiceData.razon_social || !invoiceData.rfc || !invoiceData.codigo_postal || !invoiceData.regimen_fiscal) {
      setSnackbar({
        open: true,
        message: t('cd.snackbar.fiscalRequired'),
        severity: 'warning'
      });
      return;
    }

    setFiscalLoading(true);
    try {
      const response = await api.put('/fiscal/data', {
        razon_social: invoiceData.razon_social,
        rfc: invoiceData.rfc.toUpperCase(),
        codigo_postal: invoiceData.codigo_postal,
        regimen_fiscal: invoiceData.regimen_fiscal,
        uso_cfdi: invoiceData.uso_cfdi || 'G03'
      });

      if (response.data.success) {
        setSnackbar({
          open: true,
          message: t('cd.snackbar.fiscalSaved'),
          severity: 'success'
        });
        
        // Recargar datos fiscales
        await loadFiscalData();
        setFiscalModalOpen(false);
        
        // Limpiar formulario
        setInvoiceData({
          razon_social: '',
          rfc: '',
          codigo_postal: '',
          regimen_fiscal: '',
          uso_cfdi: 'G03',
          email: ''
        });
      } else {
        throw new Error(response.data.error || 'Error guardando datos');
      }
    } catch (error: any) {
      console.error('Error guardando datos fiscales:', error);
      setSnackbar({
        open: true,
        message: `❌ Error: ${error.response?.data?.error || error.message}`,
        severity: 'error'
      });
    } finally {
      setFiscalLoading(false);
    }
  };

  // Cargar historial de forma silenciosa para búsquedas
  const loadHistoryForSearch = async () => {
    if (historyLoaded) return; // Ya fue cargado
    try {
      const response = await api.get('/packages/history');
      if (response.data?.packages) {
        setHistoryPackages(response.data.packages);
        setHistoryLoaded(true);
      }
    } catch (error) {
      console.error('Error cargando historial para búsqueda:', error);
    }
  };

  // Cargar historial cuando se detecta una búsqueda
  useEffect(() => {
    if (searchTerm && searchTerm.length >= 3 && !historyLoaded) {
      loadHistoryForSearch();
    }
  }, [searchTerm, historyLoaded]);

  // Auto-scroll del carrusel
  useEffect(() => {
    if (carouselSlides.length <= 1) return;
    
    const interval = setInterval(() => {
      setCurrentSlide((prev) => (prev + 1) % carouselSlides.length);
    }, 4000); // Cambiar cada 4 segundos
    
    return () => clearInterval(interval);
  }, [carouselSlides.length]);

  // Cargar direcciones de entrega del cliente
  const loadDeliveryAddresses = async () => {
    try {
      const response = await api.get('/addresses');
      if (response.data?.addresses) {
        setDeliveryAddresses(response.data.addresses);
      } else {
        // Sin direcciones registradas → estado vacío.
        // ⚠️ NUNCA rellenar con datos hardcodeados: cada cliente sólo
        // debe ver SUS propias direcciones.
        setDeliveryAddresses([]);
      }
    } catch (error) {
      console.error('Error cargando direcciones:', error);
      // Si la API falla, dejamos la lista vacía. Mostrar direcciones
      // de ejemplo aquí sería una fuga de datos: el usuario podría
      // creer que son suyas o ver las de otro cliente.
      setDeliveryAddresses([]);
    }
  };

  // Cargar métodos de pago
  const loadPaymentMethods = async () => {
    try {
      const response = await api.get('/payment-methods');
      if (response.data?.paymentMethods) {
        setPaymentMethods(response.data.paymentMethods);
      } else {
        // Sin métodos registrados → estado vacío.
        // ⚠️ NUNCA mostrar datos de prueba a un cliente real:
        // podría confundirlos con métodos de pago propios.
        setPaymentMethods([]);
      }
    } catch (error) {
      console.error('Error cargando métodos de pago:', error);
      setPaymentMethods([]);
    }
  };

  // Agregar método de pago
  const handleAddPaymentMethod = async () => {
    try {
      const paymentData: any = {
        type: newPaymentMethod.type,
        alias: newPaymentMethod.alias,
      };

      if (newPaymentMethod.type === 'card') {
        paymentData.last_four = newPaymentMethod.cardNumber.slice(-4);
        paymentData.card_brand = 'Visa'; // Determinar por el número
        paymentData.holder_name = newPaymentMethod.holderName;
      } else if (newPaymentMethod.type === 'bank_transfer') {
        paymentData.bank_name = newPaymentMethod.bankName;
        paymentData.clabe = newPaymentMethod.clabe;
        paymentData.beneficiary = newPaymentMethod.beneficiary;
      }

      const response = await api.post('/payment-methods', paymentData);
      if (response.data) {
        setSnackbar({ 
          open: true, 
          message: t('cd.snackbar.paymentMethodAdded'), 
          severity: 'success' 
        });
        loadPaymentMethods(); // Recargar lista
        setShowAddPaymentMethod(false);
        // Limpiar formulario
        setNewPaymentMethod({
          type: 'card',
          alias: '',
          cardNumber: '',
          expiryDate: '',
          cvv: '',
          holderName: '',
          paypalEmail: '',
          bankName: '',
          clabe: '',
          beneficiary: '',
        });
      }
    } catch (error) {
      console.error('Error agregando método de pago:', error);
      setSnackbar({ 
        open: true, 
        message: t('cd.snackbar.paymentMethodError'), 
        severity: 'error' 
      });
    }
  };

  // Cargar estado del monedero
  const loadWalletStatus = async () => {
    try {
      const response = await api.get('/wallet/status');
      if (response.data) {
        setWalletStatus(response.data);
      }
    } catch (error) {
      console.error('Error cargando monedero:', error);
    }
  };

  // Cargar la referencia de fondeo de cartera
  const loadFundingRef = async () => {
    try {
      const response = await api.get('/wallet/funding-reference');
      if (response.data?.success) setFundingRef(response.data);
    } catch (error) {
      console.error('Error cargando referencia de fondeo:', error);
    }
  };

  // Cargar saldo a favor por servicio
  const loadServiceSaldos = async () => {
    try {
      const response = await api.get('/saldo-favor');
      const saldos = response?.data?.saldos;
      setServiceSaldos(Array.isArray(saldos) ? saldos : []);
    } catch (error) {
      // Sin saldo por servicio la tarjeta sigue mostrando el monedero general.
      console.error('Error cargando saldo a favor por servicio:', error);
    }
  };

  // Cargar datos de referidos
  const loadReferralData = async () => {
    try {
      const [codeRes, referralsRes, ratesRes, xpayCfgRes, xpayTcRes] = await Promise.all([
        api.get('/referidos/mi-codigo').catch(() => null),
        api.get('/referidos/mis-referidos').catch(() => null),
        api.get('/public/rates').catch(() => null),
        api.get('/entangled/service-config').catch(() => null),
        api.get('/entangled/providers').catch(() => null),
      ]);
      // Tarifas de referencia: marítimo (USD/m³) y aéreo (USD/kg).
      const servicios = ratesRes?.data?.servicios;
      if (Array.isArray(servicios)) {
        const mar = servicios.find((s: { id: string }) => s.id === 'maritimo');
        const air = servicios.find((s: { id: string }) => s.id === 'aereo');
        const marUsd = Number(mar?.precio_base_usd) || 0;
        const airUsd = Number(air?.precio_base_usd) || 0;
        if (marUsd > 0 || airUsd > 0) setRefRates({ maritimo: marUsd, aereo: airUsd });
      }
      // Info X-Pay: comisión (con/sin factura) + tipo de cambio USD.
      const comCon = Number(xpayCfgRes?.data?.pago_con_factura?.comision_porcentaje);
      const comSin = Number(xpayCfgRes?.data?.pago_sin_factura?.comision_porcentaje);
      // TC efectivo de X-Pay = tipo_cambio_usd del proveedor default (mismo que
      // muestra el panel), NO el de /exchange-rate (que es la base sin markup).
      const provList = Array.isArray(xpayTcRes?.data) ? xpayTcRes.data : [];
      const defProv = provList.find((p: { is_default?: boolean }) => p.is_default) || provList[0];
      const tc = Number(defProv?.tipo_cambio_usd);
      if (Number.isFinite(tc) && tc > 0) {
        setXpayInfo({ tc, comCon: Number.isFinite(comCon) ? comCon : 0, comSin: Number.isFinite(comSin) ? comSin : 0 });
      }
      // El backend retorna { success: true, data: { codigo: "XXX", ... } }
      if (codeRes?.data?.data?.codigo) {
        setReferralCode(codeRes.data.data.codigo);
      } else if (codeRes?.data?.codigo) {
        setReferralCode(codeRes.data.codigo);
      }
      if (referralsRes?.data) {
        setMyReferrals(referralsRes.data.referrals || referralsRes.data.data?.referrals || []);
        setReferralStats(referralsRes.data.stats || referralsRes.data.data?.stats || { total: 0, validated: 0, pending: 0, earnings: 0 });
      }
    } catch (err) {
      console.error('Error cargando referidos:', err);
    }
  };

  // Cargar cuentas por pagar (pagos pendientes reales)
  const loadPendingPayments = async () => {
    try {
      const response = await api.get('/payments/pending');
      if (response.data?.success) {
        setPendingPayments(response.data);
        console.log('💸 Cuentas por pagar:', response.data.totalPending);
      }
    } catch (error) {
      console.error('Error cargando cuentas por pagar:', error);
    }
  };

  const loadPaymentOrders = async () => {
    setLoadingPaymentOrders(true);
    try {
      const response = await api.get('/pobox/payment/history');
      if (response.data?.success) {
        setPaymentOrders(response.data.payments || []);
      }
    } catch (error) {
      console.error('Error cargando órdenes de pago:', error);
    } finally {
      setLoadingPaymentOrders(false);
    }
  };

  const cancelPaymentOrder = async (orderId: number, reference?: string) => {
    setCancelOrderDialog({ open: true, orderId, reference: reference || '' });
  };

  // Genera y abre el PDF (cotización/recibo) de una orden de pago. Compartido por
  // la tabla del modal "Mis Cuentas por Pagar" y la tabla en línea del portal.
  const downloadPaymentOrderPdf = (order: any) => {
    const userData = JSON.parse(localStorage.getItem('user') || '{}');
    const bankInfo = order.bank_info || { banco: '', clabe: '', cuenta: '', beneficiario: '' };
    const pkgs = Array.isArray(order.packages) ? order.packages : [];
    const today = new Date().toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' });
    const fmtCur = (n: number) => '$' + n.toLocaleString('es-MX', { minimumFractionDigits: 2 });
    // Nombre legible de la paquetería (la columna mostraba la clave cruda o 'DHL').
    const carrierNameMap: Record<string, string> = { paquete_express: 'Paquete Express', paquete_express_pc: 'Paquete Express (Por Cobrar)', pqtx_cod: 'Paquete Express (Por Cobrar)', dhl: 'DHL', estafeta: 'Estafeta', fedex: 'FedEx', local: 'EntregaX Local', entregax_local: 'EntregaX Local', entregax_local_mty: 'EntregaX Local MTY', entregax_local_cdmx: 'EntregaX Local CDMX', pickup: 'Pick Up', ocurre: 'Ocurre' };
    const carrierLabel = (c: any): string => { const k = String(c || '').toLowerCase().trim(); if (!k) return '—'; return carrierNameMap[k] || String(c).replace(/[_-]+/g, ' ').replace(/\b\w/g, (mm: string) => mm.toUpperCase()); };
    // Servicio real de la cotización (era fijo "PO Box USA - Carga Aérea" incluso para DHL).
    const isDhlQuote = pkgs.some((p: any) => /DHL/i.test(String(p.service_type || p.servicio || p.shipment_type || '')) ) || String((order as any).service_type || '').toUpperCase() === 'AA_DHL';
    // El servicio se leía de un literal: cualquier cotización que no fuera DHL
    // decía "PO Box USA - Carga Aérea" aunque todas las guías fueran aéreas. El
    // PDF del asesor ya sale del dato real (tarea 1084); este se había quedado.
    const NOMBRE_SERVICIO: Record<string, string> = {
      POBOX_USA: 'PO Box USA - Carga Aérea',
      AIR_CHN_MX: 'TDI Aéreo',
      TDI_EXPRESS: 'TDI Express',
      SEA_CHN_MX: 'Marítimo',
    };
    const serviciosDeLaOrden = Array.from(new Set(
      pkgs.map((p: any) => NOMBRE_SERVICIO[String(p.service_type || '').toUpperCase()]).filter(Boolean)));
    // 🌎 El origen se leia de un literal: toda cotizacion decia "Estados
    // Unidos", incluso una de carga aerea que sale de China (tarea 1086).
    // Sale del mismo dato que el nombre del servicio: el service_type de
    // las guias. Si la orden mezcla servicios, se nombran los dos.
    const PAIS_DE_ORIGEN: Record<string, string> = {
      POBOX_USA: 'Estados Unidos', AA_DHL: 'Estados Unidos',
      AIR_CHN_MX: 'China', TDI_EXPRESS: 'China', SEA_CHN_MX: 'China', CHINA_SEA: 'China',
    };
    const origenDeLaOrden = Array.from(new Set(
      (pkgs || []).map((i: any) => PAIS_DE_ORIGEN[String(i.service_type || '').toUpperCase()])
                   .filter(Boolean)));
    const origenLabel = origenDeLaOrden.length > 0 ? origenDeLaOrden.join(' + ') : 'Estados Unidos';
    const svcLabel = isDhlQuote
      ? 'DHL — Liberación y Envío Nacional'
      : (serviciosDeLaOrden.length > 0 ? serviciosDeLaOrden.join(' + ') : 'PO Box USA - Carga Aérea');
    // Monto real de la guía. En DHL el costo de PO Box no existe y
    // saldo_pendiente queda en 0 al pagarse: por eso salían en $0.00 (tarea 282).
    const montoGuia = (pkg: any) => Number(pkg.venta_mxn ?? (pkg.pobox_service_cost || pkg.saldo_pendiente || pkg.assigned_cost_mxn || 0));
    // Columnas de desglose de una guía DHL: importación, impuestos, envío y total.
    // La importación se saca restando, para que los renglones siempre sumen lo
    // que se está cobrando aunque el tipo de cambio traiga redondeos (tarea 282).
    const celdasDhl = (pkg: any): string => {
      const celda = (contenido: string, extra = '') => `<td style="padding:6px 5px;border-bottom:1px solid #eee;font-size:10.5px;text-align:right;white-space:nowrap;${extra}">${contenido}</td>`;
      const chica = (t: string) => `<br><span style="font-size:8.5px;color:#666;">${t}</span>`;
      const total = montoGuia(pkg);
      const impuestos = Number(pkg.import_tax_mxn) || 0;
      const envio = Number(pkg.national_cost_mxn) || 0;
      const importacion = Math.max(0, total - impuestos - envio);
      const usd = Number(pkg.import_cost_usd) || 0;
      const tc = Number(pkg.exchange_rate) || 0;
      const paqueteria = carrierLabel(pkg.national_carrier);
      return celda(fmtCur(importacion) + (usd > 0 && tc > 0 ? chica(`${usd.toFixed(2)} USD × $${tc.toFixed(2)}`) : ''))
        + celda(impuestos > 0 ? fmtCur(impuestos) : '—')
        + celda((envio > 0 ? fmtCur(envio) : '—') + (envio > 0 && paqueteria !== '—' ? chica(paqueteria) : ''))
        + celda(fmtCur(total), 'font-weight:600;');
    };
    // Qué se le enseña al cliente de cada guía. Antes sólo salía el total en
    // pesos: para saber de dónde venía —cuántos dólares, a qué precio por kilo,
    // sobre qué peso y con qué tipo de cambio— había que preguntar (tarea 1086).
    const usdTxt = (n: any) => Number(n || 0) > 0
      ? '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : '—';
    const kgTxt = (n: any) => {
      // Los decimales con los que se COBRA.
      //
      // El peso se imprimia redondeado a un decimal y el cobro se hace con el
      // de verdad: una caja de 51x51x61 da 26.44 kg volumetricos, se cobro
      // 26.44 x 16.40 = 433.62, y el renglon decia "26.4 kg", que multiplicado
      // da 432.96. Juan lo leyo como un error de centavos y tenia razon: el
      // documento tiene que poder comprobarse con una calculadora (1086).
      const v = Number(n || 0);
      const txt = Math.abs(v - Number(v.toFixed(1))) < 0.005 ? v.toFixed(1) : v.toFixed(2);
      return txt + ' kg';
    };
    // Lo que no merece columna propia va en letra chica bajo la guía.
    const bajoLaGuia = (p: any): string => {
      const partes: string[] = [];
      const real = Number(p.peso_real != null ? p.peso_real : p.weight) || 0;
      if (real > 0) partes.push(kgTxt(real) + ' real');
      if (Number(p.peso_volumetrico) > 0) partes.push(kgTxt(p.peso_volumetrico) + ' vol');
      if (Number(p.length_cm) > 0 || Number(p.width_cm) > 0 || Number(p.height_cm) > 0) {
        partes.push(p.length_cm + '×' + p.width_cm + '×' + p.height_cm + ' cm');
      }
      // Cuando la tarifa por kilo no explica el precio con el peso cobrable, el
      // peso que sí lo explica se dice aquí: la columna enseña la tarifa y esta
      // línea enseña sobre qué se cobró, en vez de dejar un renglón que no
      // multiplica sin explicación (tarea 1086).
      if (Number(p.peso_cobrado) > 0) partes.push('cobrado sobre ' + kgTxt(p.peso_cobrado));
      return partes.join(' · ');
    };
    const celdasAereo = (p: any): string => {
      const celda = (c: string, extra = '') =>
        '<td style="padding:6px 5px;border-bottom:1px solid #eee;font-size:10.5px;'
        + 'text-align:right;white-space:nowrap;' + extra + '">' + c + '</td>';
      const porKg = Number(p.precio_por_kg_usd) || 0;
      // Start Up es un precio PLANO por tramo de peso: no hay precio por kilo
      // que cobrar, y poner el derivado se leería como una tarifa que no existe.
      const esStartUp = String(p.tipo_tarifa || '') === 'SU';
      const tc = Number(p.tc) || 0;
      const cobrable = Number(p.peso_cobrable) || 0;
      return celda(usdTxt(p.costo_usd))
        + celda(esStartUp ? 'plano' : (porKg > 0 ? '$' + porKg.toFixed(2) : '—'))
        + celda(cobrable > 0 ? kgTxt(cobrable) : '—')
        + celda(tc > 0 ? '$' + tc.toFixed(2) : '—')
        + celda(fmtCur(montoGuia(p)), 'font-weight:600;');
    };
    const pkgRows = pkgs.map((pkg: any, i: number) => { const dims = (pkg.length_cm>0||pkg.width_cm>0||pkg.height_cm>0)?`${pkg.length_cm}×${pkg.width_cm}×${pkg.height_cm} cm`:'—'; const intTrk = pkg.international_tracking ? `<br><span style="font-size:9px;color:#000;">${pkg.international_tracking}</span>` : ''; const comunes = `<td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px;">${i+1}</td><td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px;font-weight:600;">${pkg.tracking_internal||'-'}${intTrk}</td><td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px;text-align:center;">${pkg.weight ? Number(pkg.weight).toFixed(1)+' kg' : '—'}</td><td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px;text-align:center;">${dims}</td>`;
      // En aéreo y PO Box el peso y las medidas bajan a la letra chica: las dos
      // columnas que se liberan son las que abren el importe.
      const chica = bajoLaGuia(pkg);
      if (!isDhlQuote) return `<tr><td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px;">${i+1}</td><td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px;font-weight:600;">${pkg.tracking_internal||'-'}${intTrk}${chica ? `<br><span style="font-size:8.5px;color:#666;font-weight:400">${chica}</span>` : ''}</td><td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:10px;text-align:center;">${carrierLabel(pkg.national_carrier)}</td>${celdasAereo(pkg)}</tr>`;
      // DHL: el monto de la guía junta importación, impuesto y paquetería. Cada
      // concepto va en su columna para que el cliente lea de corrido de qué se
      // compone lo que paga (tarea 282).
      return `<tr>${comunes}${celdasDhl(pkg)}</tr>`;
    }).join('');
    const bd = order.cost_breakdown || {};
    // Destino real de la entrega. El PDF lo tenía fijo en "Monterrey, N.L." y
    // mostraba esa ciudad aunque el paquete fuera a otro estado (TKT-2026-2266).
    const destinoPdf: string = (() => {
      const conDestino = pkgs.find((p: any) => p.destination_city || p.delivery_city);
      if (!conDestino) return '';
      const ciudad = conDestino.destination_city || conDestino.delivery_city;
      const estado = conDestino.destination_state || conDestino.delivery_state || '';
      return [ciudad, estado].filter(Boolean).join(', ');
    })();
    // Las dos tablas abren el importe en columnas: ocho en DHL (importación,
    // impuestos, envío, total) y ocho en las demás (paquetería, dólares, precio
    // por kilo, peso cobrable, tipo de cambio, total) — tarea 1086.
    const totalCols = 8;
    const fmtBrk = (label: string, val: number, color?: string) => Number(val) !== 0 ? `<tr><td style="border-bottom:1px solid #f0f0f0;"></td><td colspan="${totalCols - 2}" style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;color:${color||'#000'};">${label}</td><td style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;text-align:right;font-weight:600;color:${color||'#000'};">${fmtCur(Number(val))}</td></tr>` : '';
    const gexVal = Number(bd.gex) || 0;
    const extraVal = Number(bd.extra) || 0;
    const basesSum = pkgs.reduce((s: number, p: any) => s + montoGuia(p), 0);
    // Saldo a favor y linea de credito ya descontados de la orden. order.amount
    // es el NETO: lo que al cliente le queda por transferir. El desglose se arma
    // contra el BRUTO y los dos renglones se imprimen abajo, antes del total; si
    // no, la diferencia aparece como "Descuento aplicado" por el monto completo
    // y una orden liberada a credito se lee como regalada (TKT-2026-3299).
    const saldoAplicado = Number(order.wallet_applied) || 0;
    const creditoAplicado = Number(order.credit_applied) || 0;
    const montoBruto = (Number(order.amount) || 0) + saldoAplicado + creditoAplicado;
    // En DHL cada guía ya trae su desglose: aquí solo va la suma y, si el cobro no
    // cuadra con las guías, el ajuste o descuento. Antes el remanente se rotulaba
    // como "Paquetería" aunque fuera importación e impuestos (tarea 282).
    const ajusteDhl = Number(bd.dhl_ajuste) || 0;
    const breakdownRows = isDhlQuote
      ? (pkgs.length > 1 ? fmtBrk('Suma de guías', Number(bd.dhl_total_guias) || basesSum) : '')
        + fmtBrk(ajusteDhl < 0 ? '🏷️ Descuento aplicado' : '➕ Ajuste', ajusteDhl, ajusteDhl < 0 ? '#2E7D32' : '#C2410C')
      : fmtBrk('🚚 Paquetería (Envío Nacional)', Number(bd.paqueteria) > 0 ? Number(bd.paqueteria) : Math.max(0, montoBruto - basesSum - gexVal - extraVal))
        + fmtBrk('🛡️ GEX — Garantía Extendida', gexVal, '#2E7D32')
        // Cargos y descuentos en renglones separados; si el servidor todavía no los
        // manda abiertos, se cae al neto.
        + (bd.cargos_extra != null || bd.descuento != null
            ? fmtBrk('➕ Cargos Extra', Number(bd.cargos_extra) || 0, '#C2410C') + fmtBrk('🏷️ Descuento aplicado', Number(bd.descuento) || 0, '#2E7D32')
            : fmtBrk(extraVal < 0 ? '🏷️ Descuento' : '➕ Cargos Extra', extraVal, extraVal < 0 ? '#2E7D32' : '#C2410C'));
    // El navegador toma el <title> como nombre por defecto al "Guardar como
    // PDF". Sin él salía "about:blank.pdf" y el cliente tenía que renombrarlo a
    // mano para poder mandarlo o rastrearlo (tarea 293).
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${order.payment_reference}</title><style>@page{margin:30px 40px;size:A4}*{margin:0;padding:0;box-sizing:border-box}body{font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;color:#000;font-size:12px;line-height:1.5}.header{display:flex;justify-content:space-between;align-items:center;padding-bottom:15px;border-bottom:3px solid #FF6B00;margin-bottom:20px}.logo{height:55px}.company-info{text-align:right;font-size:10px;color:#000}.company-info strong{color:#000;font-size:11px}.title-bar{background:linear-gradient(135deg,#FF6B00,#E55A00);color:white;padding:12px 20px;border-radius:6px;margin-bottom:20px}.title-bar h1{font-size:16px;font-weight:700}.title-bar .ref{font-size:11px;opacity:0.9;margin-top:2px}.section{margin-bottom:16px}.section-title{font-size:12px;font-weight:700;color:#FF6B00;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px;padding-bottom:4px;border-bottom:1px solid #FFE0C0}.info-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 20px}.info-row{display:flex;gap:8px}.info-label{color:#000;font-size:11px;min-width:120px}.info-value{font-weight:600;font-size:11px;color:#000}table{width:100%;border-collapse:collapse;margin-top:6px}th{background:#F8F8F8;padding:8px 10px;text-align:left;font-size:10px;font-weight:700;color:#000;text-transform:uppercase;border-bottom:2px solid #FF6B00}th:last-child{text-align:right}.total-row{background:#FFF8F0}.total-row td{padding:10px;font-weight:700;font-size:13px;border-top:2px solid #FF6B00}.payment-box{background:#F9FBF5;border:1px solid #C8E6C9;border-radius:8px;padding:16px;margin-top:8px}.bank-row{margin-bottom:4px;font-size:11px}.bank-label{color:#000;display:inline-block;min-width:100px}.bank-value{font-weight:700;color:#000}.warning-box{background:#FFF3E0;border-left:4px solid #FF9800;padding:10px 14px;margin-top:12px;border-radius:0 6px 6px 0;font-size:10px;color:#E65100}.instructions-box{background:#F3F8FF;border:1px solid #BBDEFB;border-radius:8px;padding:14px;margin-top:12px}.instructions-box h3{font-size:11px;color:#1565C0;margin-bottom:8px}.instructions-box ol{padding-left:18px;font-size:10px;color:#000}.instructions-box ol li{margin-bottom:4px}.footer{margin-top:24px;padding-top:12px;border-top:1px solid #ddd;font-size:9px;color:#000;text-align:center}.terms{margin-top:16px;padding:12px;background:#FAFAFA;border-radius:6px;font-size:8.5px;color:#000;line-height:1.6}.terms strong{color:#000}</style></head><body><div class="header"><img src="/entregax-logo-full.png" alt="EntregaX" style="height:48px;object-fit:contain;"><div class="company-info"><strong>ENTREGAX</strong><br>📍 Monterrey, Nuevo León, México<br>📧 contacto@entregax.com<br>🌐 www.entregax.com</div></div><div class="title-bar"><h1>COTIZACIÓN DE SERVICIOS LOGÍSTICOS</h1><div class="ref">Folio de Referencia: <strong>${order.payment_reference}</strong> &nbsp;|&nbsp; Fecha de Emisión: ${today}</div></div><div class="section"><div class="section-title">1. Datos del Cliente</div><div class="info-grid"><div class="info-row"><span class="info-label">Nombre / Razón Social:</span><span class="info-value">${userData.name || '-'}</span></div><div class="info-row"><span class="info-label">Casillero:</span><span class="info-value">${userData.boxId || userData.box_id || '-'}</span></div></div></div><div class="section"><div class="section-title">2. Detalle del Embarque</div><div class="info-grid"><div class="info-row"><span class="info-label">Servicio:</span><span class="info-value">${svcLabel}</span></div><div class="info-row"><span class="info-label">Origen:</span><span class="info-value">${origenLabel}</span></div><div class="info-row"><span class="info-label">Destino:</span><span class="info-value">${destinoPdf ? `${destinoPdf}, México` : 'Por asignar'}</span></div><div class="info-row"><span class="info-label">Paquetes:</span><span class="info-value">${pkgs.length} paquete(s)</span></div></div></div><div class="section"><div class="section-title">3. Desglose de Costos (MXN)</div><table><thead><tr><th style="width:30px">#</th><th>Guía / Tracking</th>${isDhlQuote ? '<th style="text-align:center">Peso</th><th style="text-align:center">Medidas</th><th style="text-align:right;padding:8px 5px">Importación</th><th style="text-align:right;padding:8px 5px">Impuestos</th><th style="text-align:right;padding:8px 5px">Envío</th><th style="text-align:right;padding:8px 5px">Total (MXN)</th>' : '<th style="text-align:center;padding:8px 5px">Paquetería</th><th style="text-align:right;padding:8px 5px">Costo USD</th><th style="text-align:right;padding:8px 5px">USD / kg</th><th style="text-align:right;padding:8px 5px">Peso cobrable</th><th style="text-align:right;padding:8px 5px">T. cambio</th><th style="text-align:right;padding:8px 5px">Total (MXN)</th>'}</tr></thead><tbody>${pkgRows}${breakdownRows}${saldoAplicado > 0 ? `<tr><td style="border-bottom:1px solid #f0f0f0;"></td><td colspan="${totalCols - 2}" style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;color:#2E7D32;">🏷️ Saldo a favor aplicado</td><td style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;text-align:right;font-weight:600;color:#2E7D32;">−${fmtCur(saldoAplicado)}</td></tr>` : ''}${creditoAplicado > 0 ? `<tr><td style="border-bottom:1px solid #f0f0f0;"></td><td colspan="${totalCols - 2}" style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;color:#1565C0;">💳 Cargado a su línea de crédito</td><td style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;text-align:right;font-weight:600;color:#1565C0;">−${fmtCur(creditoAplicado)}</td></tr>` : ''}<tr class="total-row"><td colspan="${totalCols - 1}" style="text-align:right;padding-right:10px;">TOTAL A PAGAR:</td><td style="text-align:right;color:#E65100;font-size:14px;">${fmtCur(Number(order.amount))} ${order.currency || 'MXN'}</td></tr></tbody></table></div><div class="section"><div class="section-title">💳 Instrucciones de Pago</div><p style="font-size:11px;color:#000;margin-bottom:8px;">Para garantizar el despacho de su mercancía, le solicitamos realizar el pago correspondiente:</p><div class="payment-box"><div class="bank-row"><span class="bank-label">Banco:</span> <span class="bank-value">${bankInfo.banco}</span></div><div class="bank-row"><span class="bank-label">Beneficiario:</span> <span class="bank-value">${bankInfo.beneficiario}</span></div><div class="bank-row"><span class="bank-label">Número de Cuenta:</span> <span class="bank-value">${bankInfo.cuenta}</span></div><div class="bank-row"><span class="bank-label">CLABE:</span> <span class="bank-value">${bankInfo.clabe}</span></div><div class="bank-row"><span class="bank-label">Concepto / Referencia:</span> <span class="bank-value" style="color:#E65100;font-size:13px;">${order.payment_reference}</span></div></div><div class="warning-box">⚠️ Favor de realizar depósitos de no más de $90,000 pesos por depósito.</div><div style="background:#D32F2F;color:#fff;padding:14px 18px;margin-top:12px;border-radius:6px;text-align:center;font-size:12px;font-weight:700;letter-spacing:0.3px;">🚨 IMPORTANTE: Debe incluir el número de referencia <span style="background:#fff;color:#D32F2F;padding:2px 8px;border-radius:4px;font-size:14px;">${order.payment_reference}</span> en el concepto de pago. Sin esta referencia, su pago NO podrá ser acreditado.</div></div><div class="section"><div class="instructions-box"><h3>📧 Confirmación de Pago</h3><ol><li>Una vez realizado el pago, ingrese a su portal en <strong>www.entregax.app</strong></li><li>Diríjase a la sección <strong>"Mis Cuentas por Pagar"</strong></li><li>Seleccione la opción <strong>"Órdenes de Pago"</strong></li><li>Envíe el comprobante de pago en formato PDF o JPG</li><li>Para depósitos en efectivo, puede tardar de <strong>24 a 48 horas</strong> en verse reflejado</li></ol></div></div><div class="terms"><strong>Términos y Condiciones:</strong><br>Los tiempos de tránsito son estimados y están sujetos a revisiones aduanales, clima y disponibilidad de espacio en aerolíneas/navieras. Los costos aduanales pueden variar según el dictamen final de la autoridad. Esta cotización no incluye almacenajes prolongados en destino ni maniobras especiales. Los precios están expresados en Moneda Nacional (MXN) y son válidos al momento de la emisión de este documento.</div><div class="footer">ENTREGAX &nbsp;|&nbsp; 📍 Monterrey, N.L., México &nbsp;|&nbsp; 📧 contacto@entregax.com &nbsp;|&nbsp; 🌐 www.entregax.com<br>Documento generado el ${today}. Este documento es una cotización informativa y no representa un comprobante fiscal.</div></body></html>`;
    // Si el navegador bloquea la ventana emergente, esto cae solo al iframe y
    // de todas formas imprime. Antes no pasaba nada y el cliente reportaba que
    // el botón de descargar no hacía nada (TKT-2026-2880, tarea 696).
    imprimirDocumento(html, {
      onError: (msg) => setSnackbar({ open: true, message: msg, severity: 'error' }),
    });
  };

  const confirmCancelPaymentOrder = async () => {
    const { orderId } = cancelOrderDialog;
    if (!orderId) return;
    setCancelOrderLoading(true);
    try {
      const response = await api.delete(`/pobox/payment/order/${orderId}`);
      if (response.data?.success) {
        setSnackbar({ open: true, message: `🗑️ Orden cancelada correctamente`, severity: 'success' });
        loadPaymentOrders();
        loadPendingPayments();
        setCancelOrderDialog({ open: false, orderId: null, reference: '' });
      } else {
        setSnackbar({ open: true, message: response.data?.error || 'No se pudo cancelar', severity: 'error' });
      }
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.response?.data?.error || e.message;
      setSnackbar({ open: true, message: `❌ ${msg}`, severity: 'error' });
    } finally {
      setCancelOrderLoading(false);
    }
  };

  // Abrir "Subir Comprobante" desde el diálogo de Instrucciones de Pago
  // Abrir el diálogo de subir comprobante directamente para una orden (usado por
  // las órdenes a crédito, que suben su pago para conciliarlo en Cobranza).
  const openVoucherForOrder = (order: any) => {
    if (!order) return;
    setVoucherDialog({ open: true, order });
    loadVoucherList(order.id);
  };

  const openVoucherFromInstructions = () => {
    if (!paymentInstructionsDialog) return;
    const ref = paymentInstructionsDialog.reference;
    const order = paymentOrders.find((o: any) => o.payment_reference === ref);
    if (!order) {
      setSnackbar({ open: true, message: 'No se encontró la orden. Recarga la página.', severity: 'warning' });
      return;
    }
    setPaymentInstructionsDialog(null);
    setVoucherDialog({ open: true, order });
    loadVoucherList(order.id);
  };

  // Abrir el selector de pago en línea para UNA orden concreta.
  //
  // Antes este cuerpo vivía dentro de `openOnlinePayFromInstructions` y solo se
  // podía llegar aquí desde el diálogo de Instrucciones. Al separarlo, el
  // checkout puede mandar al cliente directo a sus métodos internos —saldo a
  // favor y crédito— en cuanto se genera la orden (tarea 1043).
  const abrirPagoEnLineaDeOrden = (order: any) => {
    if (!order) return;
    setOnlinePayDialog({ open: true, order });
    // Verificar disponibilidad de OpenPay para este servicio
    const rawSvcType = String(order?.packages?.[0]?.service_type || order?.service_type || 'po_box');
    const svcTypeMap: Record<string, string> = {
      china_air: 'aereo',
      china_sea: 'maritimo',
      usa_pobox: 'po_box',
      dhl: 'dhl_liberacion',
      AIR_CHN_MX: 'aereo',
      SEA_CHN_MX: 'maritimo',
      POBOX_USA: 'po_box',
      AA_DHL: 'dhl_liberacion',
    };
    const svcType = svcTypeMap[rawSvcType] || rawSvcType;
    setOpenpayAvailable(false);
    api.get(`/payments/openpay/available?service=${svcType}`)
      .then((r: any) => setOpenpayAvailable(!!r.data?.available))
      .catch(() => setOpenpayAvailable(false));
    // Refrescar saldo y créditos para que aparezcan métodos internos actualizados
    try { loadWalletStatus(); } catch {}
    try { loadServiceCredits(); } catch {}
    // ¿Tiene saldo a favor del MISMO servicio de esta orden? El backend resuelve
    // el servicio de la orden y devuelve 0 si el saldo es de otro: no se mezclan.
    setSaldoServicioOrden(null);
    api.get(`/saldo-favor/para-orden/${order.id}`)
      .then((r: any) => {
        if (r.data?.success && Number(r.data.aplicable) > 0) setSaldoServicioOrden(r.data);
      })
      .catch(() => { /* sin saldo aplicable, la opción no se muestra */ });
    // Si la orden ya tiene crédito aplicado previamente (pago externo que no se concretó),
    // hidratar el estado para mostrar el banner y permitir revertir.
    const preApplied = Number(order?.credit_applied || 0);
    if (preApplied > 0 && order?.credit_service) {
      setCreditPartial({ service: order.credit_service, creditAmount: preApplied, applied: true });
    } else {
      setCreditPartial(null);
    }
    // Hidratar estado de wallet aplicado previamente
    const preWallet = Number(order?.wallet_applied || 0);
    if (preWallet > 0) {
      setWalletPartial({ walletAmount: preWallet, applied: true });
    } else {
      setWalletPartial(null);
    }
  };

  // Abrir selector de pago en línea (Tarjeta / PayPal) desde Instrucciones
  const openOnlinePayFromInstructions = () => {
    if (!paymentInstructionsDialog) return;
    const ref = paymentInstructionsDialog.reference;
    const order = paymentOrders.find((o: any) => o.payment_reference === ref);
    if (!order) {
      setSnackbar({ open: true, message: 'No se encontró la orden. Recarga la página.', severity: 'warning' });
      return;
    }
    setPaymentInstructionsDialog(null);
    abrirPagoEnLineaDeOrden(order);
  };

  // Revertir crédito previamente aplicado (cuando pago externo no se completó o usuario decide quitarlo)
  const revertAppliedCredit = async (): Promise<boolean> => {
    const order = onlinePayDialog.order;
    if (!order) return false;
    try {
      const res = await api.post(`/pobox/payment/order/${order.id}/revert-credit`);
      if (res.data?.success) {
        const restoredAmount = Number(res.data.new_amount) || (Number(order.amount) + (creditPartial?.creditAmount || 0));
        setOnlinePayDialog((prev) => prev.order ? {
          ...prev,
          order: { ...prev.order, amount: restoredAmount, credit_applied: 0, credit_service: null }
        } : prev);
        setCreditPartial(null);
        if (typeof loadWalletStatus === 'function') loadWalletStatus();
        if (typeof loadServiceCredits === 'function') loadServiceCredits();
        loadPaymentOrders();
        setSnackbar({ open: true, message: '✅ Crédito revertido', severity: 'success' });
        return true;
      }
      return false;
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.response?.data?.error || e.message;
      setSnackbar({ open: true, message: `❌ ${msg}`, severity: 'error' });
      return false;
    }
  };

  // Revertir saldo a favor previamente aplicado
  const revertAppliedWallet = async (): Promise<boolean> => {
    const order = onlinePayDialog.order;
    if (!order) return false;
    try {
      const res = await api.post(`/pobox/payment/order/${order.id}/revert-wallet`);
      if (res.data?.success) {
        const restoredAmount = Number(res.data.new_amount) || (Number(order.amount) + (walletPartial?.walletAmount || 0));
        setOnlinePayDialog((prev) => prev.order ? {
          ...prev,
          order: { ...prev.order, amount: restoredAmount, wallet_applied: 0 }
        } : prev);
        setWalletPartial(null);
        if (typeof loadWalletStatus === 'function') loadWalletStatus();
        loadPaymentOrders();
        setSnackbar({ open: true, message: '✅ Saldo a favor revertido', severity: 'success' });
        return true;
      }
      return false;
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.response?.data?.error || e.message;
      setSnackbar({ open: true, message: `❌ ${msg}`, severity: 'error' });
      return false;
    }
  };

  // Obtener los IDs de paquete de una orden (soporta formato packages[] o package_ids[])
  const getOrderPackageIds = (order: any): number[] => {
    if (Array.isArray(order?.packages) && order.packages.length > 0) {
      return order.packages.map((p: any) => Number(p.id)).filter(Boolean);
    }
    if (Array.isArray(order?.package_ids)) {
      return order.package_ids.map((id: any) => Number(id)).filter(Boolean);
    }
    return [];
  };

  // Ajustar manualmente el monto a pagar con pasarela (tarjeta/PayPal).
  // Redistribuye: primero saldo a favor, luego crédito, para cubrir (originalTotal - desiredGateway).
  const adjustGatewayAmount = async (desiredGateway: number): Promise<boolean> => {
    const order = onlinePayDialog.order;
    if (!order) return false;
    const currentAmount = Number(order.amount) || 0;
    const creditAppliedDb = Number(order.credit_applied || 0);
    const walletAppliedDb = Number(order.wallet_applied || 0);
    const originalTotal = currentAmount + creditAppliedDb + walletAppliedDb;
    const walletAvail = Number(walletStatus?.wallet_balance || 0) + walletAppliedDb;
    const creditAvail = Number(serviceCreditsTotals?.available_credit || 0) + creditAppliedDb;
    const maxInternal = walletAvail + creditAvail;
    const minGateway = Math.max(0, originalTotal - maxInternal);

    if (desiredGateway < 0 || desiredGateway > originalTotal + 0.01) {
      setSnackbar({ open: true, message: `El monto debe estar entre ${formatCurrency(minGateway)} y ${formatCurrency(originalTotal)}`, severity: 'error' });
      return false;
    }
    if (desiredGateway < minGateway - 0.01) {
      setSnackbar({ open: true, message: `El mínimo con tus recursos disponibles es ${formatCurrency(minGateway)}`, severity: 'error' });
      return false;
    }

    setAdjustingGateway(true);
    // Declaradas fuera del try para que el catch pueda restituir lo revertido.
    let revertedWallet = 0;
    let revertedCredit = 0;
    let revertedCreditService: string | null = null;
    try {
      // 1) Revertir aplicaciones previas llamando directamente a la API.
      //    OJO: esto NO es atómico con el re-aplicado de los pasos 3 y 4. Si algo
      //    falla en medio, el saldo queda devuelto al monedero y la orden vuelve a
      //    su monto completo, pero el cliente sigue viendo en pantalla el monto
      //    reducido y paga de menos (pasó en UW-1229F712: pagó $3,113 de una orden
      //    que había vuelto a $4,266.75). Por eso el catch de abajo restituye lo
      //    revertido en vez de dejar la orden a medias.
      if (walletAppliedDb > 0) {
        const r = await api.post(`/pobox/payment/order/${order.id}/revert-wallet`);
        if (!r.data?.success) throw new Error(r.data?.message || r.data?.error || 'No se pudo revertir saldo');
        revertedWallet = walletAppliedDb;
      }
      if (creditAppliedDb > 0) {
        revertedCreditService = order.credit_service || creditPartial?.service || null;
        const r = await api.post(`/pobox/payment/order/${order.id}/revert-credit`);
        if (!r.data?.success) throw new Error(r.data?.message || r.data?.error || 'No se pudo revertir crédito');
        revertedCredit = creditAppliedDb;
      }

      // 2) Calcular distribución total requerida desde recursos internos
      const needed = Math.max(0, originalTotal - desiredGateway);
      let newAmount = originalTotal;
      let finalCreditApplied = 0;
      let finalWalletApplied = 0;
      let finalCreditService: string | null = null;

      if (needed > 0.009) {
        // 3) Aplicar saldo a favor primero
        const walletToApply = Math.min(walletAvail, needed);
        let remaining = needed;
        if (walletToApply > 0.009) {
          const res = await api.post(`/pobox/payment/order/${order.id}/apply-wallet`, { wallet_amount: walletToApply });
          if (!res.data?.success) throw new Error(res.data?.message || res.data?.error || 'Error al aplicar saldo a favor');
          finalWalletApplied = Number(res.data.wallet_applied) || walletToApply;
          newAmount = Number(res.data.new_amount);
          remaining -= finalWalletApplied;
        }

        // 4) Aplicar crédito para el resto
        if (remaining > 0.009) {
          // Elegir servicio: el que ya tenía la orden (al revertir se le restauró el crédito)
          // o el que tenga más disponible en el state local
          const prevService = order.credit_service || creditPartial?.service;
          let service = prevService;
          if (!service) {
            const sorted = serviceCredits.slice().sort((a: any, b: any) => Number(b.available_credit || 0) - Number(a.available_credit || 0));
            service = sorted[0]?.service;
          }
          if (!service) throw new Error('No se encontró una línea de crédito disponible');
          const res = await api.post(`/pobox/payment/order/${order.id}/apply-credit`, {
            service,
            credit_amount: remaining,
          });
          if (!res.data?.success) throw new Error(res.data?.message || res.data?.error || 'Error al aplicar crédito');
          finalCreditApplied = Number(res.data.credit_applied) || remaining;
          finalCreditService = service;
          newAmount = Number(res.data.new_amount);
        }
      } else {
        newAmount = originalTotal;
      }

      // 5) Actualizar estado local
      setOnlinePayDialog((prev) => prev.order ? {
        ...prev,
        order: {
          ...prev.order,
          amount: newAmount,
          credit_applied: finalCreditApplied,
          credit_service: finalCreditService,
          wallet_applied: finalWalletApplied,
        }
      } : prev);
      setWalletPartial(finalWalletApplied > 0 ? { walletAmount: finalWalletApplied, applied: true } : null);
      setCreditPartial(finalCreditApplied > 0 && finalCreditService ? { service: finalCreditService, creditAmount: finalCreditApplied, applied: true } : null);

      if (typeof loadWalletStatus === 'function') loadWalletStatus();
      if (typeof loadServiceCredits === 'function') loadServiceCredits();
      setEditingCreditAmount(false);
      setSnackbar({ open: true, message: `✅ Pagarás ${formatCurrency(newAmount)} con tarjeta/PayPal`, severity: 'success' });
      return true;
    } catch (e: any) {
      // Compensación: si ya se revirtió pero el re-aplicado no llegó a completarse,
      // se vuelve a aplicar para que la orden no quede con el monto restaurado y
      // el cliente pagando de menos.
      try {
        if (revertedWallet > 0.009) {
          await api.post(`/pobox/payment/order/${order.id}/apply-wallet`, { wallet_amount: revertedWallet });
        }
        if (revertedCredit > 0.009 && revertedCreditService) {
          await api.post(`/pobox/payment/order/${order.id}/apply-credit`, { service: revertedCreditService, credit_amount: revertedCredit });
        }
      } catch (restoreErr) {
        console.error('No se pudo restituir el saldo/crédito revertido:', restoreErr);
      }
      const msg = e?.response?.data?.message || e?.response?.data?.error || e?.message || 'Error al redistribuir';
      setSnackbar({ open: true, message: `❌ ${msg}`, severity: 'error' });
      // Recargar para reflejar estado real en BD
      loadPaymentOrders();
      if (typeof loadWalletStatus === 'function') loadWalletStatus();
      if (typeof loadServiceCredits === 'function') loadServiceCredits();
      return false;
    } finally {
      setAdjustingGateway(false);
    }
  };

  // Ajustar manualmente el monto de CRÉDITO a aplicar. El restante se calcula automáticamente.
  const adjustCreditAmount = async (desiredCredit: number): Promise<boolean> => {
    const order = onlinePayDialog.order;
    if (!order) return false;
    const currentAmount = Number(order.amount) || 0;
    const creditAppliedDb = Number(order.credit_applied || 0);
    const walletAppliedDb = Number(order.wallet_applied || 0);
    const originalTotal = currentAmount + creditAppliedDb + walletAppliedDb;
    // Mantener wallet igual; ajustar crédito; el restante = total - wallet - credit
    const desiredGateway = Math.max(0, originalTotal - walletAppliedDb - desiredCredit);
    // Validar disponibilidad total del servicio (lo ya aplicado + disponible actual)
    const creditAvail = Number(serviceCreditsTotals?.available_credit || 0) + creditAppliedDb;
    if (desiredCredit > creditAvail + 0.01) {
      setSnackbar({ open: true, message: `❌ Crédito máximo disponible: ${formatCurrency(creditAvail)}`, severity: 'error' });
      return false;
    }
    if (desiredCredit < 0) {
      setSnackbar({ open: true, message: '❌ El monto no puede ser negativo', severity: 'error' });
      return false;
    }
    const ok = await adjustGatewayAmount(desiredGateway);
    if (ok) setEditingCreditAmount(false);
    return ok;
  };


  // Helper: construye invoiceData desde fiscalData si el usuario pidió factura
  const buildOnlineInvoicePayload = () => {
    if (!onlinePayInvoice) return { invoiceRequired: false, invoiceData: null };
    if (!fiscalData || !fiscalData.hasCompleteData) {
      setSnackbar({ open: true, message: '⚠️ Completa tus datos fiscales antes de solicitar factura', severity: 'warning' });
      setFiscalModalOpen(true);
      return null;
    }
    return {
      invoiceRequired: true,
      invoiceData: {
        razon_social: fiscalData.fiscal_razon_social || '',
        rfc: fiscalData.fiscal_rfc || '',
        codigo_postal: fiscalData.fiscal_codigo_postal || '',
        regimen_fiscal: fiscalData.fiscal_regimen_fiscal || '',
        uso_cfdi: fiscalData.fiscal_uso_cfdi || '',
      },
    };
  };

  // Procesar pago en línea con Tarjeta (OpenPay)
  const handlePayOnlineCard = async () => {
    const order = onlinePayDialog.order;
    if (!order) return;
    const packageIds = getOrderPackageIds(order);
    if (packageIds.length === 0) {
      setSnackbar({ open: true, message: 'La orden no tiene paquetes asociados', severity: 'error' });
      return;
    }
    const invoice = buildOnlineInvoicePayload();
    if (invoice === null) return;
    setOnlinePayLoading('card');
    let creditAppliedInThisAttempt = false;
    let walletAppliedInThisAttempt = false;
    try {
      // Si hay saldo a favor parcial pendiente y NO ha sido aplicado, aplicarlo primero
      let amount = Number(order.amount) || 0;
      if (walletPartial && !walletPartial.applied) {
        const rw = await applyWalletFirst();
        if (!rw) { setOnlinePayLoading(null); return; }
        if (rw.completed) { setOnlinePayLoading(null); return; }
        amount = rw.newAmount;
        walletAppliedInThisAttempt = true;
      }
      // Si hay crédito parcial pendiente y NO ha sido aplicado todavía, aplicarlo ahora
      if (creditPartial && !creditPartial.applied) {
        const r = await applyCreditFirst();
        if (!r) { setOnlinePayLoading(null); return; }
        if (r.completed) { setOnlinePayLoading(null); return; }
        amount = r.newAmount;
        creditAppliedInThisAttempt = true;
      }
      const payload = {
        packageIds,
        paymentMethod: 'card',
        total: Math.round(amount * 100) / 100,
        currency: order.currency || 'MXN',
        ...invoice,
        paymentOrderId: order.id,
        paymentReference: order.payment_reference,
        returnUrl: `${window.location.origin}/payment-callback`,
        cancelUrl: `${window.location.origin}/payment-cancelled`,
      };
      const res = await api.post('/payments/openpay/card', payload);
      if (res.data?.success) {
        if (res.data.requiresRedirection && res.data.paymentUrl) {
          setSnackbar({ open: true, message: 'Redirigiendo a OpenPay...', severity: 'info' });
          setTimeout(() => { window.location.href = res.data.paymentUrl; }, 1200);
        } else if (res.data.status === 'completed') {
          setSnackbar({ open: true, message: '✅ Pago procesado con tarjeta exitosamente', severity: 'success' });
          setOnlinePayDialog({ open: false, order: null });
          loadPaymentOrders();
          loadData();
        } else {
          setSnackbar({ open: true, message: res.data.message || '📋 Solicitud registrada', severity: 'info' });
          setOnlinePayDialog({ open: false, order: null });
        }
      } else {
        throw new Error(res.data?.error || 'Error procesando pago');
      }
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.response?.data?.error || e.message;
      setSnackbar({ open: true, message: `❌ ${msg}`, severity: 'error' });
      // Si recién aplicamos crédito en este intento y el pago falló antes del redirect, revertir
      if (creditAppliedInThisAttempt) {
        try { await revertAppliedCredit(); } catch (_e) { /* noop */ }
      }
      if (walletAppliedInThisAttempt) {
        try { await revertAppliedWallet(); } catch (_e) { /* noop */ }
      }
    } finally {
      setOnlinePayLoading(null);
    }
  };

  // Procesar pago en línea con PayPal
  const handlePayOnlinePaypal = async () => {
    const order = onlinePayDialog.order;
    if (!order) return;
    const packageIds = getOrderPackageIds(order);
    if (packageIds.length === 0) {
      setSnackbar({ open: true, message: 'La orden no tiene paquetes asociados', severity: 'error' });
      return;
    }
    setOnlinePayLoading('paypal');
    let creditAppliedInThisAttempt = false;
    let walletAppliedInThisAttempt = false;
    try {
      const invoice = buildOnlineInvoicePayload();
      if (invoice === null) { setOnlinePayLoading(null); return; }
      let amount = Number(order.amount) || 0;
      // Aplicar saldo a favor parcial si hay pendiente
      if (walletPartial && !walletPartial.applied) {
        const rw = await applyWalletFirst();
        if (!rw) { setOnlinePayLoading(null); return; }
        if (rw.completed) { setOnlinePayLoading(null); return; }
        amount = rw.newAmount;
        walletAppliedInThisAttempt = true;
      }
      // Si hay crédito parcial pendiente y NO ha sido aplicado todavía, aplicarlo ahora
      if (creditPartial && !creditPartial.applied) {
        const r = await applyCreditFirst();
        if (!r) { setOnlinePayLoading(null); return; }
        if (r.completed) { setOnlinePayLoading(null); return; }
        amount = r.newAmount;
        creditAppliedInThisAttempt = true;
      }
      const payload = {
        packageIds,
        paymentMethod: 'paypal',
        total: Math.round(amount * 100) / 100,
        currency: order.currency || 'MXN',
        ...invoice,
        paymentOrderId: order.id,
        paymentReference: order.payment_reference,
        returnUrl: `${window.location.origin}/payment-callback`,
        cancelUrl: `${window.location.origin}/payment-cancelled`,
      };
      const res = await api.post('/payments/paypal/create', payload);
      if (res.data?.success) {
        if (res.data.approvalUrl) {
          setSnackbar({ open: true, message: 'Redirigiendo a PayPal...', severity: 'info' });
          setTimeout(() => { window.location.href = res.data.approvalUrl; }, 1200);
        } else {
          setSnackbar({ open: true, message: res.data.message || '📋 Solicitud registrada', severity: 'info' });
          setOnlinePayDialog({ open: false, order: null });
        }
      } else {
        throw new Error(res.data?.error || 'Error creando pago PayPal');
      }
    } catch (e: any) {
      const data = e?.response?.data;
      // Si el backend mandó errorKey/action (helper paypalErrors), traducimos.
      let msg: string;
      if (data?.errorKey) {
        const actionLabel = data.action ? t(`pp.action.${data.action}`, { defaultValue: '' }) : '';
        msg = `${t(data.errorKey, { defaultValue: data.errorKey })}${actionLabel ? ` — ${actionLabel}` : ''}`;
      } else {
        msg = data?.message || data?.error || e.message;
      }
      setSnackbar({ open: true, message: `❌ ${msg}`, severity: 'error' });
      if (creditAppliedInThisAttempt) {
        try { await revertAppliedCredit(); } catch (_e) { /* noop */ }
      }
      if (walletAppliedInThisAttempt) {
        try { await revertAppliedWallet(); } catch (_e) { /* noop */ }
      }
    } finally {
      setOnlinePayLoading(null);
    }
  };

  // Aplica crédito parcial al backend y actualiza el order local; devuelve la nueva cantidad a pagar.
  // Si newAmount === 0, cierra y refresca (pago 100% cubierto con crédito).
  const applyCreditFirst = async (): Promise<{ newAmount: number; completed: boolean } | null> => {
    if (!creditPartial) return { newAmount: Number(onlinePayDialog.order?.amount) || 0, completed: false };
    const order = onlinePayDialog.order;
    if (!order) return null;
    try {
      const res = await api.post(`/pobox/payment/order/${order.id}/apply-credit`, {
        service: creditPartial.service,
        credit_amount: creditPartial.creditAmount,
      });
      if (!res.data?.success) throw new Error(res.data?.error || 'Error al aplicar crédito');
      const newAmount = Number(res.data.new_amount) || 0;
      const completed = !!res.data.completed;
      if (completed) {
        setSnackbar({ open: true, message: res.data.message || '✅ Pago cubierto con crédito', severity: 'success' });
        setOnlinePayDialog({ open: false, order: null });
        setOnlinePayInvoice(false);
        setCreditPartial(null);
        loadPaymentOrders();
        loadData();
        if (typeof loadWalletStatus === 'function') loadWalletStatus();
        if (typeof loadServiceCredits === 'function') loadServiceCredits();
      } else {
        // Actualiza el order local: amount reducido y credit_applied reflejado. Mantener creditPartial con applied=true.
        const applied = Number(res.data.credit_applied) || creditPartial.creditAmount;
        setOnlinePayDialog((prev) => prev.order ? {
          ...prev,
          order: { ...prev.order, amount: newAmount, credit_applied: applied, credit_service: creditPartial.service }
        } : prev);
        setCreditPartial({ service: creditPartial.service, creditAmount: applied, applied: true });
        if (typeof loadServiceCredits === 'function') loadServiceCredits();
      }
      return { newAmount, completed };
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.response?.data?.error || e.message;
      setSnackbar({ open: true, message: `❌ ${msg}`, severity: 'error' });
      return null;
    }
  };

  // Aplica saldo a favor parcial al backend y actualiza el order local.
  const applyWalletFirst = async (): Promise<{ newAmount: number; completed: boolean } | null> => {
    if (!walletPartial) return { newAmount: Number(onlinePayDialog.order?.amount) || 0, completed: false };
    const order = onlinePayDialog.order;
    if (!order) return null;
    try {
      const res = await api.post(`/pobox/payment/order/${order.id}/apply-wallet`, {
        wallet_amount: walletPartial.walletAmount,
      });
      if (!res.data?.success) throw new Error(res.data?.error || 'Error al aplicar saldo');
      const newAmount = Number(res.data.new_amount) || 0;
      const completed = !!res.data.completed;
      if (completed) {
        setSnackbar({ open: true, message: res.data.message || '✅ Pago cubierto con saldo a favor', severity: 'success' });
        setOnlinePayDialog({ open: false, order: null });
        setOnlinePayInvoice(false);
        setCreditPartial(null);
        setWalletPartial(null);
        loadPaymentOrders();
        loadData();
        if (typeof loadWalletStatus === 'function') loadWalletStatus();
        if (typeof loadServiceCredits === 'function') loadServiceCredits();
      } else {
        const applied = Number(res.data.wallet_applied) || walletPartial.walletAmount;
        setOnlinePayDialog((prev) => prev.order ? {
          ...prev,
          order: { ...prev.order, amount: newAmount, wallet_applied: applied }
        } : prev);
        setWalletPartial({ walletAmount: applied, applied: true });
        if (typeof loadWalletStatus === 'function') loadWalletStatus();
      }
      return { newAmount, completed };
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.response?.data?.error || e.message;
      setSnackbar({ open: true, message: `❌ ${msg}`, severity: 'error' });
      return null;
    }
  };

  // Aplicar el saldo a favor del servicio a esta orden. Baja el monto a pagar;
  // si lo cubre por completo, la orden queda saldada y no hace falta pagar nada.
  const handleAplicarSaldoServicio = async () => {
    const order = onlinePayDialog.order;
    if (!order || !saldoServicioOrden) return;
    setAplicandoSaldoServicio(true);
    try {
      const res = await api.post('/saldo-favor/aplicar', { orderId: order.id });
      const nuevoMonto = Number(res.data?.nuevoMonto) || 0;
      const aplicado = Number(res.data?.aplicado) || 0;
      setOnlinePayDialog((prev) => prev.order ? { ...prev, order: { ...prev.order, amount: nuevoMonto } } : prev);
      setSaldoServicioOrden(null);
      setSnackbar({
        open: true,
        message: nuevoMonto <= 0
          ? `✅ Se aplicaron ${formatCurrency(aplicado)} de tu saldo de ${res.data?.servicioNombre}. La orden queda cubierta.`
          : `✅ Se aplicaron ${formatCurrency(aplicado)}. Restan ${formatCurrency(nuevoMonto)} por pagar.`,
        severity: 'success',
      });
      loadPaymentOrders();
      if (typeof loadServiceSaldos === 'function') loadServiceSaldos();
      if (nuevoMonto <= 0) setOnlinePayDialog({ open: false, order: null });
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.response?.data?.error || 'No se pudo aplicar el saldo';
      setSnackbar({ open: true, message: `❌ ${msg}`, severity: 'error' });
    } finally {
      setAplicandoSaldoServicio(false);
    }
  };

  // Pagar con Saldo a Favor (wallet) o Crédito disponible
  const handlePayInternal = async (method: 'wallet' | 'credit') => {
    const order = onlinePayDialog.order;
    if (!order) return;
    // Validar saldo
    const amount = Number(order.amount) || 0;
    if (method === 'wallet') {
      const bal = Number(walletStatus?.wallet_balance || 0);
      // Si viene de crédito parcial, el saldo debe cubrir (total - credito)
      const effectiveAmount = creditPartial ? Math.max(0, amount - creditPartial.creditAmount) : amount;
      if (bal < effectiveAmount) {
        setSnackbar({ open: true, message: `❌ Saldo insuficiente. Disponible: ${formatCurrency(bal)}`, severity: 'error' });
        return;
      }
    } else {
      // method === 'credit' (sin restante)
      if (walletStatus?.is_credit_blocked) {
        setSnackbar({ open: true, message: '❌ Tu línea de crédito está bloqueada', severity: 'error' });
        return;
      }
      const pkgs: any[] = Array.isArray(order?.packages) ? order.packages : [];
      const orderService = normalizeServiceForCredit(pkgs[0]?.service_type || order?.service_type || 'po_box');
      const svc = (serviceCredits || []).find(
        (c: any) => c?.service === orderService && !c?.is_blocked && Number(c?.credit_limit || 0) > 0
      );
      const avail = svc ? Number(svc.available_credit || 0) : 0;
      if (!svc || avail <= 0) {
        setSnackbar({ open: true, message: `❌ No tienes crédito disponible para este servicio`, severity: 'error' });
        return;
      }
      if (avail < amount) {
        setSnackbar({ open: true, message: `❌ Crédito insuficiente. Disponible: ${formatCurrency(avail)}`, severity: 'error' });
        return;
      }
    }
    setOnlinePayLoading(method);
    try {
      // Si hay crédito parcial pendiente (solo aplica cuando method=wallet) y NO ha sido aplicado, aplicarlo ahora
      if (method === 'wallet' && creditPartial && !creditPartial.applied) {
        const r = await applyCreditFirst();
        if (!r) { setOnlinePayLoading(null); return; }
        if (r.completed) { setOnlinePayLoading(null); return; }
        // El order.amount ya fue actualizado por applyCreditFirst
      }
      const pkgs: any[] = Array.isArray(order?.packages) ? order.packages : [];
      const orderService = normalizeServiceForCredit(pkgs[0]?.service_type || order?.service_type || 'po_box');
      const res = await api.post(`/pobox/payment/order/${order.id}/pay-internal`, {
        method,
        requiere_factura: false, // crédito y wallet nunca generan CFDI
        service: method === 'credit' ? orderService : undefined,
      });
      if (res.data?.success) {
        setSnackbar({ open: true, message: res.data.message || '✅ Pago procesado', severity: 'success' });
        setOnlinePayDialog({ open: false, order: null });
        setOnlinePayInvoice(false);
        setCreditPartial(null);
        loadPaymentOrders();
        loadData();
        if (typeof loadWalletStatus === 'function') loadWalletStatus();
        if (typeof loadServiceCredits === 'function') loadServiceCredits();
      } else {
        throw new Error(res.data?.error || 'Error al procesar pago');
      }
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.response?.data?.error || e.message;
      setSnackbar({ open: true, message: `❌ ${msg}`, severity: 'error' });
    } finally {
      setOnlinePayLoading(null);
    }
  };

  // Cargar direcciones de envío de cada servicio
  const loadServiceAddresses = async () => {
    try {
      const addresses: ServiceAddresses[] = [];
      for (const service of SERVICE_CONFIG) {
        try {
          const response = await api.get(`/services/${service.type}/info`);
          if (response.data?.addresses?.length > 0) {
            addresses.push({
              serviceType: service.type,
              serviceName: service.name,
              icon: service.icon,
              addresses: response.data.addresses,
            });
          }
        } catch (err) {
          console.log(`No hay direcciones para ${service.type}`);
        }
      }
      setServiceAddresses(addresses);
    } catch (error) {
      console.error('Error cargando direcciones:', error);
    }
  };

  const loadData = async () => {
    setLoading(true);
    try {
      // Limpiar todos los datos anteriores
      setPackages([]);
      setHistoryPackages([]);
      setInvoices([]);

      const response = await api.get('/dashboard/client');
      // Si el backend marca verificationGated, persistir el flag y
      // sincronizar localStorage para que la UI lo refleje en el
      // próximo render aunque el cache estuviera stale.
      if (response.data?.verificationGated) {
        setServerVerificationGated(true);
        try {
          const raw = localStorage.getItem('user');
          if (raw) {
            const parsed = JSON.parse(raw);
            parsed.verificationStatus = response.data.verificationStatus || 'pending';
            parsed.isVerified = false;
            localStorage.setItem('user', JSON.stringify(parsed));
          }
        } catch {}
        setLoading(false);
        return;
      }
      setServerVerificationGated(false);
      if (response.data) {
        setStats(response.data.stats);
        // Debug: ver qué paquetes llegan del backend
        console.log('📦 Paquetes recibidos del backend:', response.data.packages?.length || 0);
        response.data.packages?.forEach((pkg: PackageTracking) => {
          console.log(`- ${pkg.tracking}: has_delivery_instructions=${pkg.has_delivery_instructions}, delivery_address_id=${pkg.delivery_address_id}, needs_instructions=${pkg.needs_instructions}, destination_address=${pkg.destination_address}`);
        });
        
        // Filtrar solo paquetes que existan realmente en la base de datos
        const validPackages = (response.data.packages || []).filter((pkg: PackageTracking) =>
          pkg.tracking &&
          pkg.tracking !== 'US-IBZ57499' &&
          pkg.tracking !== 'US-H6QN3188' &&
          pkg.tracking !== 'US-YVYC5519'
        );
        // CRITICAL: backend mezcla filas de tablas independientes (packages, maritime_orders,
        // dhl_shipments, containers) cuyas secuencias de id pueden colisionar. Si el id
        // numérico coincide entre tablas, getSelectedPackages() retornaba ambas filas y la
        // selección de un master AIR arrastraba paquetes maritimos sin querer. Deduplicamos
        // por id manteniendo la primera ocurrencia (filas de packages vienen primero).
        const seenIds = new Set<number>();
        const dedupedPackages = validPackages.filter((pkg: PackageTracking) => {
          if (pkg.id == null) return true;
          if (seenIds.has(pkg.id)) {
            console.warn(`⚠️ Colisión de id ${pkg.id} entre tablas — descartando duplicado: ${pkg.tracking} (${pkg.shipment_type})`);
            return false;
          }
          seenIds.add(pkg.id);
          return true;
        });
        setPackages(dedupedPackages);
        setInvoices(response.data.invoices || []);
        if (response.data.tipo_cambio_por_servicio) {
          setTipoCambioPorServicio(response.data.tipo_cambio_por_servicio);
        }
        if (response.data.tipo_cambio_base) {
          setTipoCambioBase(parseFloat(response.data.tipo_cambio_base));
        }
      }
    } catch (error) {
      console.error('Error cargando dashboard:', error);
      // Mostrar mensaje de error al usuario
      setSnackbar({ 
        open: true, 
        message: t('cd.snackbar.connectionError'), 
        severity: 'error' 
      });
      
      // En caso de error: estado vacío. ⚠️ NUNCA inventar dirección USA,
      // box_id ni datos del cliente: el usuario podría creer que son suyos.
      setStats(null);
      setPackages([]);
      setInvoices([]);
    } finally {
      setLoading(false);
    }
  };

  // Abrir el editor de etiqueta personalizada para un envío.
  const openLabelEditor = (pkg: PackageTracking) => {
    setLabelDialogPkg(pkg);
    setLabelText(pkg.custom_label || '');
  };

  // Guardar/quitar la etiqueta personalizada. Usa el mismo endpoint que la app
  // (PATCH /packages/:id/label). El `source` viene del backend (label_source):
  // 'air' → tabla packages (PO Box / Aéreo China / TDX), 'maritime' → maritime_orders.
  const handleSaveLabel = async () => {
    if (!labelDialogPkg) return;
    const value = labelText.trim();
    setSavingLabel(true);
    try {
      const source = labelDialogPkg.label_source || labelDialogPkg.shipment_type || 'air';
      const res = await api.patch(`/packages/${labelDialogPkg.id}/label`, { label: value, source });
      const newLabel: string | null = res.data?.custom_label ?? (value.length > 0 ? value : null);
      // Refleja el cambio en la tarjeta (y en las hijas si era master).
      setPackages(prev => prev.map(p =>
        (p.id === labelDialogPkg.id || (p as unknown as { master_id?: number }).master_id === labelDialogPkg.id)
          ? { ...p, custom_label: newLabel }
          : p
      ));
      setLabelDialogPkg(null);
      setLabelText('');
      setSnackbar({ open: true, message: newLabel ? t('cd.label.saved') : t('cd.label.removed'), severity: 'success' });
    } catch (e) {
      console.error('Error guardando etiqueta:', e);
      setSnackbar({ open: true, message: t('cd.label.error'), severity: 'error' });
    } finally {
      setSavingLabel(false);
    }
  };

  // Categoriza un valor de servicio normalizado (tolera AIR_CHN_MX/china_air/aereo,
  // SEA_CHN_MX/maritime/fcl, AA_DHL/dhl, POBOX_USA/usa, etc.). Devuelve uno de:
  // 'air' | 'maritime' | 'dhl' | 'pobox' | 'other'.
  const getServiceCategory = (servicio: string | undefined | null): 'air' | 'maritime' | 'dhl' | 'pobox' | 'other' => {
    const s = String(servicio || '').toLowerCase();
    if (!s) return 'other';
    if (s.includes('sea') || s.includes('maritime') || s.includes('maritimo') || s === 'fcl') return 'maritime';
    if (s.includes('dhl') || s === 'aa_dhl') return 'dhl';
    if (s.includes('air') || s === 'aereo' || s === 'china_air') return 'air';
    if (s.includes('pobox') || s.includes('po_box') || s === 'usa' || s === 'usa_pobox') return 'pobox';
    return 'other';
  };

  // Helper centralizado de filtros por tab de servicio. Antes vivía duplicado
  // inline en 3 lugares con `|| !type` para PO Box, lo que arrastraba envíos
  // marítimos legacy (sin service_type) al tab PO Box. Ahora:
  //  - prioriza la columna `service_type` (que es la real en BD); cae a
  //    `shipment_type` o `servicio` solo si la primera está vacía.
  //  - tipos vacíos/'air' solo cuentan como PO Box si el tracking interno
  //    empieza con `US-` (convención bodega Hidalgo TX).
  //  - tracking que empieza con LOG/SEA nunca cae en PO Box (es marítimo).
  const matchesServiceFilter = (
    pkg: any,
    filter: ServiceFilter
  ): boolean => {
    if (filter === 'all') return true;
    const rawType = pkg.service_type || pkg.shipment_type || pkg.servicio;
    const type = String(rawType || '');
    const typeLower = type.toLowerCase();
    const cat = getServiceCategory(rawType);
    const tracking = String(pkg.tracking_internal || pkg.tracking || '').toUpperCase();
    // Trackings internos que claramente NO son PO Box
    const looksLikeMaritime = tracking.startsWith('LOG') || tracking.startsWith('SEA');
    const looksLikeAirChina = tracking.startsWith('CN') || tracking.startsWith('AIR');
    const looksLikePobox = tracking.startsWith('US-');

    switch (filter) {
      case 'china_air':
        // Aéreo China: categoría 'air' + (tracking lo confirma O service_type explícito).
        if (looksLikeMaritime || looksLikePobox) return false;
        if (cat === 'air') {
          // Excluir el alias 'air' a secas (ambiguo histórico) salvo que el tracking confirme.
          if (typeLower === 'air' && !looksLikeAirChina) return false;
          if (typeLower.includes('pobox')) return false;
          return true;
        }
        return false;
      case 'china_sea':
        return cat === 'maritime' || looksLikeMaritime;
      case 'usa_pobox':
        if (cat === 'pobox') return true;
        if (looksLikeMaritime || looksLikeAirChina) return false;
        // Sin service_type o 'air' ambiguo → solo PO Box si el tracking empieza con US-.
        if ((!rawType || typeLower === 'air') && looksLikePobox) return true;
        return false;
      case 'dhl':
        return cat === 'dhl';
      default:
        return true;
    }
  };

  // Filtrar paquetes por tipo de servicio
  const getFilteredPackages = useCallback(() => {
    let filtered = packages;
    
    // Filtro por tipo de servicio (helper centralizado: matchesServiceFilter)
    if (serviceFilter !== 'all') {
      filtered = filtered.filter(pkg => matchesServiceFilter(pkg, serviceFilter));
    }
    
    // Filtro por instrucciones
    //
    // Un envío YA ENTREGADO nunca cuenta como "sin instrucciones", aunque no
    // tenga dirección guardada. Hay 5,864 guías entregadas entre marzo y
    // septiembre a las que nunca se les grabó la dirección en el paquete —la
    // caja llegó, pero el dato se quedó en otro lado—, y todas ensuciaban este
    // filtro: el cliente veía decenas de envíos "pendientes" que en realidad
    // recibió hace meses, y al abrir el filtro se le seleccionaban todos.
    // Miriam Aguilar (S191) sola arrastraba 2,308.
    //
    // No se borra nada ni se tocan los registros: siguen en su historial y se
    // pueden rastrear. Solo dejan de contarse como pendientes, que es lo único
    // que nunca fueron. La sección de "pendientes de asignar" de más abajo ya
    // los excluía así; esto alinea el filtro con ese mismo criterio.
    const yaEntregado = (pkg: PackageTracking) =>
      String(pkg.status || '').toLowerCase() === 'delivered';
    if (instructionFilter === 'sin') {
      filtered = filtered.filter(pkg =>
        !pkg.has_delivery_instructions && !pkg.delivery_address_id && !yaEntregado(pkg));
    } else if (instructionFilter === 'con') {
      filtered = filtered.filter(pkg => pkg.has_delivery_instructions || pkg.delivery_address_id);
    }

    // Filtro por búsqueda - también busca en guías incluidas (repack/consolidaciones)
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      // Normalización compacta (sin guiones/espacios) para tolerar que el
      // cliente escriba "AIR2610265SCHJM040" y los hijos vivan como
      // "AIR2610265scHjM-040". includesNormalized acepta ambas direcciones.
      const compact = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const termCompact = compact(searchTerm);

      // Si hay término de búsqueda, combinar paquetes activos + historial
      const allPackages = [...filtered, ...historyPackages.filter(hp =>
        // Evitar duplicados
        !filtered.some(p => p.id === hp.id)
      )];

      filtered = allPackages.filter(pkg => {
        const trackingStr = String(pkg.tracking || '').toLowerCase();
        const trackingCompact = compact(pkg.tracking);
        const matchesPrimary =
          trackingStr.includes(term) ||
          (pkg.descripcion || '').toLowerCase().includes(term) ||
          (termCompact.length > 0 && (
            trackingCompact.includes(termCompact) ||
            termCompact.includes(trackingCompact)
          ));

        // Si es un master/repack, buscar también en las guías incluidas
        if (pkg.included_guides && pkg.included_guides.length > 0) {
          const matchesChild = pkg.included_guides.some(guide => {
            const guideStr = String(guide.tracking || '').toLowerCase();
            const guideCompact = compact(guide.tracking);
            return (
              guideStr.includes(term) ||
              (guide.description || '').toLowerCase().includes(term) ||
              (termCompact.length > 0 && (
                guideCompact.includes(termCompact) ||
                termCompact.includes(guideCompact)
              ))
            );
          });
          return matchesPrimary || matchesChild;
        }

        return matchesPrimary;
      });
    }

    // Agrupación virtual de guías AIR hermanas (mismo prefijo "AIR<X>", distinto
    // child_no -001/-002/...). El backend las trae como filas individuales,
    // pero visualmente queremos mostrarlas como UN master "MULTI" con desglose
    // de cajas, igual que el flujo marítimo. La agrupación es UI-only — no
    // toca la DB; al seleccionar el master virtual seleccionamos todas las
    // hijas para pagar/instrucciones.
    const airGroups: Record<string, PackageTracking[]> = {};
    const nonAir: PackageTracking[] = [];
    for (const pkg of filtered) {
      const tracking = String(pkg.tracking || '').toUpperCase();
      // Sólo agrupar AIR sueltas (no las que ya son masters reales o forman parte de un repack).
      const airChildMatch = tracking.match(/^(AIR[A-Z0-9]+)-(\d{2,4})$/i);
      if (airChildMatch && !pkg.is_master && (!pkg.included_guides || pkg.included_guides.length === 0)) {
        const prefix = airChildMatch[1].toUpperCase();
        (airGroups[prefix] = airGroups[prefix] || []).push(pkg);
      } else {
        nonAir.push(pkg);
      }
    }

    const grouped: PackageTracking[] = [...nonAir];
    for (const [prefix, kids] of Object.entries(airGroups)) {
      if (kids.length < 2) {
        // No vale la pena agrupar 1 sola — la dejamos como antes
        grouped.push(...kids);
        continue;
      }
      // Ordenar hijas por número de caja (-001, -002, …)
      const sorted = [...kids].sort((a, b) => {
        const na = Number(String(a.tracking).match(/-(\d+)$/)?.[1] || 0);
        const nb = Number(String(b.tracking).match(/-(\d+)$/)?.[1] || 0);
        return na - nb;
      });
      const sumWeight = sorted.reduce((s, k) => s + (Number(k.weight) || 0), 0);
      const sumCbm = sorted.reduce((s, k) => s + (Number(k.cbm) || 0), 0);
      const sumDeclared = sorted.reduce((s, k) => s + (Number(k.declared_value) || 0), 0);
      const sumMonto = sorted.reduce((s, k) => s + (Number(k.monto) || 0), 0);
      // 💵 Aéreo: el master debe mostrar el precio total (suma de hijos).
      // El representante (sorted[0]) tiene el precio de UNA caja, no del embarque.
      const sumAirSaleUsd = sorted.reduce((s, k) => s + (Number((k as any).air_sale_price) || 0), 0);
      const sumAssignedMxn = sorted.reduce((s, k) => s + (Number((k as any).assigned_cost_mxn) || 0), 0);
      const sumSaldoPendiente = sorted.reduce((s, k) => s + (Number((k as any).saldo_pendiente) || 0), 0);
      const sumMontoPagado = sorted.reduce((s, k) => s + (Number((k as any).monto_pagado) || 0), 0);
      const allPaid = sorted.every(k => k.client_paid === true);
      // Status del master agregado: NO podemos heredar el de sorted[0] tal cual,
      // porque si la caja -001 ya está entregada pero el resto sigue en
      // tránsito, el master mostraría "Entregado" mintiéndole al cliente.
      // Solo marcamos delivered cuando TODAS las hijas lo están; si no,
      // tomamos el status de la primera hija aún en tránsito.
      const repr = sorted[0];
      const allDelivered = sorted.every(k => k.status === 'delivered');
      const masterStatus = allDelivered
        ? 'delivered'
        : (sorted.find(k => k.status !== 'delivered')?.status || repr.status);
      const masterStatusLabel = allDelivered
        ? (repr.status_label || 'Entregado')
        : (sorted.find(k => k.status !== 'delivered')?.status_label || repr.status_label);
      const virtualMaster: PackageTracking = {
        ...repr,
        // Sintético — id positivo no usado, usa el id del primer hijo como
        // base pero marcamos _airGroup para que togglePackageSelection sepa
        // expandirlo a todos los hijos al seleccionar.
        id: repr.id,
        tracking: prefix,
        descripcion: repr.descripcion,
        weight: sumWeight,
        cbm: sumCbm,
        declared_value: sumDeclared,
        monto: sumMonto,
        // Sobreescribir campos de precio para que el master muestre el total
        // del embarque, no el de una sola caja.
        air_sale_price: sumAirSaleUsd > 0 ? sumAirSaleUsd : (repr as any).air_sale_price,
        assigned_cost_mxn: sumAssignedMxn > 0 ? sumAssignedMxn : (repr as any).assigned_cost_mxn,
        saldo_pendiente: sumSaldoPendiente,
        monto_pagado: sumMontoPagado,
        client_paid: allPaid,
        is_master: true,
        status: masterStatus,
        status_label: masterStatusLabel,
        total_boxes: sorted.length,
        included_guides: sorted.map((k) => ({
          id: k.id,
          tracking: k.tracking,
          tracking_provider: k.tracking_provider,
          description: k.descripcion || null,
          weight: Number(k.weight) || null,
          dimensions: k.dimensions || null,
          cbm: Number(k.cbm) || null,
          declared_value: Number(k.declared_value) || null,
          status: k.status,
        })) as PackageTracking['included_guides'],
        // Marca interna para que togglePackageSelection seleccione TODAS las hijas
        _airGroupChildIds: sorted.map((k) => k.id),
      } as PackageTracking & { _airGroupChildIds: number[] };
      grouped.push(virtualMaster);
    }

    // Ordenar el resultado final igual que antes (por estado y fecha)
    grouped.sort((a, b) => {
      if (a.status === 'ready_pickup' && b.status !== 'ready_pickup') return -1;
      if (b.status === 'ready_pickup' && a.status !== 'ready_pickup') return 1;
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      return tb - ta;
    });

    return grouped;
  }, [packages, serviceFilter, searchTerm, historyPackages, instructionFilter]);

  // Guías que hay que mandar al asignar instrucciones desde una tarjeta.
  //
  // Un embarque de Aéreo China se ve como UNA tarjeta ("MULTI • 78 cajas") pero
  // por dentro son 78 guías sueltas; el master es sintético y su `id` es el de
  // la primera caja. La palomita de selección ya expandía el grupo, pero los
  // botones de "Asignar Instrucciones" mandaban `[pkg.id]` — una sola caja de
  // 78— y por eso el cotizador decía "1 caja" y el embarque se quedaba en
  // "Sin Instrucciones" por más veces que el cliente lo intentara
  // (TKT-2026-2907, tarea 702).
  const idsParaInstrucciones = (pkg: PackageTracking): number[] => {
    const hijas = (pkg as PackageTracking & { _airGroupChildIds?: number[] })._airGroupChildIds;
    return hijas && hijas.length > 0 ? hijas : [pkg.id];
  };

  // ── Guía nacional propia del cliente (tarea 718) ──────────────────────────
  // Antes solo la podía subir el asesor. Todo lo demás ya estaba puesto: el
  // endpoint no pide rol, y el módulo de etiquetado ya distingue si la subió el
  // cliente o un asesor y la imprime tal cual. Lo único que faltaba era el
  // botón de este lado.
  const [subiendoGuiaNacional, setSubiendoGuiaNacional] = useState(false);

  /**
   * Puede subir la suya mientras el envío no haya salido y la etiqueta no sea
   * NUESTRA. Puede reemplazar la que él mismo subió —se equivocó de archivo,
   * la paquetería se la cambió— pero no pisar una que ya generamos y pagamos.
   */
  const puedeSubirGuiaPropia = (pkg: PackageTracking): boolean => {
    // FCL NO: un contenedor vive en `containers` y no tiene ruta de guía
    // nacional. Su id COLISIONA con el de packages, así que mandarlo por la
    // ruta de paquetes le escribiría la etiqueta a la guía de otro cliente que
    // por casualidad tenga ese mismo número. Es el mismo choque de ids que ya
    // costó comisiones mal pagadas; aquí costaría cajas mal etiquetadas.
    const svcCrudo = String(pkg.shipment_type || (pkg as any).servicio || '').toLowerCase();
    if (svcCrudo.includes('fcl')) return false;

    const estado = String(pkg.status || '');
    if (['delivered', 'out_for_delivery', 'sent', 'returned_to_warehouse'].includes(estado)) return false;
    const fuente = String((pkg as any).national_label_source || '').toLowerCase();
    if (fuente === 'generated') return false;
    // national_tracking sin etiqueta propia = guía de paquetería ya contratada.
    if (pkg.national_tracking && fuente !== 'uploaded') return false;
    return true;
  };

  /**
   * El recuadro para subir la guía propia. Es UNO solo y se pinta en los dos
   * lugares donde el cliente puede estar: con instrucciones ya asignadas y sin
   * ellas. Antes vivía escrito dentro de la rama de "instrucciones asignadas",
   * y por eso a una caja recién llegada no le aparecía nunca.
   */
  const cajaSubirGuiaPropia = (pkg: PackageTracking) => {
    if (!puedeSubirGuiaPropia(pkg)) return null;
    const yaSubio = String((pkg as any).national_label_source || '').toLowerCase() === 'uploaded';
    return (
      <Box sx={{ mt: 1.5, p: 1.5, borderRadius: 2, bgcolor: '#F1F8E9', border: '1px solid #C5E1A5' }}>
        <Typography variant="caption" sx={{ color: '#33691E', fontWeight: 700, display: 'block', mb: 0.5 }}>
          📤 ¿Tienes tu propia guía de paquetería?
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
          Súbela y la pegamos en tu caja. Acepta PDF o foto; si son varias
          páginas, súbelas juntas.
          {yaSubio && ' Ya subiste una: si subes otra, reemplaza a la anterior.'}
        </Typography>
        <Button
          component="label"
          variant="outlined"
          size="small"
          disabled={subiendoGuiaNacional}
          startIcon={subiendoGuiaNacional
            ? <CircularProgress size={14} sx={{ color: '#33691E' }} />
            : <AttachFileIcon />}
          sx={{ textTransform: 'none', borderColor: '#C5E1A5', color: '#33691E' }}
        >
          {subiendoGuiaNacional ? 'Subiendo…' : 'Subir mi guía'}
          <input
            type="file"
            hidden
            multiple
            accept=".pdf,image/*"
            onChange={(e) => {
              const fs = e.target.files;
              // Se limpia para poder reintentar con el MISMO archivo.
              const copia = fs;
              e.target.value = '';
              if (copia && copia.length) subirGuiaNacionalPropia(pkg, copia);
            }}
          />
        </Button>
      </Box>
    );
  };

  const subirGuiaNacionalPropia = async (pkg: PackageTracking, files: FileList) => {
    if (!files.length) return;
    setSubiendoGuiaNacional(true);
    try {
      const fd = new FormData();
      Array.from(files).forEach(f => fd.append('files', f));
      // Cada servicio vive en su tabla y tiene su propia ruta, igual que en el
      // panel del asesor.
      const svc = String(pkg.shipment_type || (pkg as any).servicio || '').toLowerCase();
      const base = svc.includes('sea') || svc.includes('maritim') ? 'maritime'
        : svc.includes('dhl') ? 'dhl'
        : 'packages';
      await api.post(`/${base}/${pkg.id}/national-guide`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setSnackbar({ open: true, message: '✅ Guía subida. La usaremos para enviar tu paquete.', severity: 'success' });
      setSelectedPackage(null);
      loadData();
    } catch (e: any) {
      setSnackbar({
        open: true,
        message: e?.response?.data?.error || 'No se pudo subir la guía',
        severity: 'error',
      });
    } finally {
      setSubiendoGuiaNacional(false);
    }
  };

  // Contadores por tipo de servicio (para badges en botones de filtro)
  // Importante: para AIR contamos cada grupo de hermanas (mismo prefijo
  // AIR<X>-NNN) como UN master, igual que se muestran agrupadas en el listado.
  // Si no agrupamos aquí, el badge mostraba 611 (suma de cajas) cuando en
  // realidad hay 26 masters/multis visibles.
  const serviceCounts = useMemo(() => {
    const counts = {
      china_air: 0,
      china_sea: 0,
      usa_pobox: 0,
      dhl: 0,
      total: packages.length
    };

    const airGroupPrefixes = new Set<string>();

    packages.forEach(pkg => {
      const type = pkg.shipment_type || pkg.servicio;
      if (matchesServiceFilter(pkg, 'china_air')) {
        // Agrupar hijas AIR<prefix>-NNN bajo el mismo master virtual
        const tracking = String(pkg.tracking || '').toUpperCase();
        const childMatch = tracking.match(/^(AIR[A-Z0-9]+)-(\d{2,4})$/i);
        if (childMatch && !pkg.is_master && (!pkg.included_guides || pkg.included_guides.length === 0)) {
          const prefix = childMatch[1].toUpperCase();
          if (!airGroupPrefixes.has(prefix)) {
            airGroupPrefixes.add(prefix);
            counts.china_air++;
          }
        } else {
          counts.china_air++;
        }
      } else if (matchesServiceFilter(pkg, 'china_sea')) {
        counts.china_sea++;
      } else if (matchesServiceFilter(pkg, 'usa_pobox')) {
        counts.usa_pobox++;
      } else if (matchesServiceFilter(pkg, 'dhl')) {
        counts.dhl++;
      }
      // Suppress unused 'type' lint warning — kept for future explicit cases.
      void type;
    });

    return counts;
  }, [packages]);

  // Paquetes paginados (25 por página)
  const paginatedPackages = useMemo(() => {
    const filtered = getFilteredPackages();
    const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
    const endIndex = startIndex + ITEMS_PER_PAGE;
    return filtered.slice(startIndex, endIndex);
  }, [getFilteredPackages, currentPage]);

  const totalPages = useMemo(() => {
    return Math.ceil(getFilteredPackages().length / ITEMS_PER_PAGE);
  }, [getFilteredPackages]);

  // Resetear página y selección cuando cambia el filtro de servicio
  useEffect(() => {
    setCurrentPage(1);
    setSelectedPackageIds([]);
  }, [serviceFilter, instructionFilter, searchTerm]);

  // Abrir tutorial de dirección
  const handleOpenTutorial = (serviceType: string) => {
    const service = SERVICE_CONFIG.find(s => s.type === serviceType);
    if (service) {
      setTutorialService(service);
      setTutorialOpen(true);
    }
  };

  // Categorías de soporte
  const supportCategories = [
    { value: 'tracking', label: t('cd.support.categories.tracking') },
    { value: 'delay', label: t('cd.support.categories.delay') },
    { value: 'missing', label: t('cd.support.categories.missing') },
    { value: 'complaint', label: t('cd.support.categories.complaint') },
    { value: 'warranty', label: t('cd.support.categories.warranty') },
    { value: 'compensation', label: t('cd.support.categories.compensation') },
    { value: 'instructionChange', label: t('cd.support.categories.addressChange') },
    { value: 'quote', label: '💰 Cotización' },
    { value: 'accounting', label: t('cd.support.categories.accounting') },
    { value: 'systemError', label: t('cd.support.categories.systemError') },
    { value: 'other', label: t('cd.support.categories.other') },
  ];

  const CATEGORIES_NO_TRACKING = ['accounting', 'systemError', 'other', 'quote', 'complaint'];
  const CATEGORIES_EXTRA_FIELDS = ['tracking', 'delay', 'missing', 'warranty', 'compensation', 'instructionChange'];
  const CEDIS_OPTIONS = ['MTY', 'CDMX', 'USA', 'Otro'];

  // Validar formulario de soporte
  const isSupportFormValid = () => {
    if (!supportCategory) return false;
    if (!supportMessage.trim()) return false;
    if (!CATEGORIES_NO_TRACKING.includes(supportCategory)) {
      // Tracking obligatorio para categorías de paquete
      if (!supportTracking.trim()) return false;
      if (supportTracking.trim() && trackingValidation.status !== 'valid') return false;
    }
    return true;
  };

  // Validar guía contra el backend
  const validateTrackingNumber = async (tracking: string) => {
    const trimmed = tracking.trim();
    if (!trimmed) {
      setTrackingValidation({ status: 'idle', message: '' });
      return;
    }
    setTrackingValidation({ status: 'validating', message: t('cd.support.validatingTracking') });
    try {
      const response = await api.get(`/support/validate-tracking?tracking=${encodeURIComponent(trimmed)}`);
      if (response.data?.valid) {
        setTrackingValidation({ status: 'valid', message: `✅ ${t('cd.support.trackingFound')}: ${response.data.package?.description || response.data.package?.tracking || trimmed}` });
      } else {
        setTrackingValidation({ status: 'invalid', message: response.data?.error || t('cd.support.trackingNotFound') });
      }
    } catch (error: any) {
      const serverMsg = error?.response?.data?.error;
      setTrackingValidation({ status: 'invalid', message: serverMsg || t('cd.support.trackingVerifyError') });
    }
  };

  // Enviar mensaje de soporte - Crea ticket directamente en Atención Humana
  const handleSendSupport = async () => {
    if (!isSupportFormValid()) return;
    
    try {
      // Construir mensaje con tracking si aplica
      const fullMessage = supportTracking.trim() 
        ? `[Tracking: ${supportTracking}]\n\n${supportMessage}`
        : supportMessage;

      // Usar FormData para enviar imágenes
      const formData = new FormData();
      formData.append('message', fullMessage);
      formData.append('category', supportCategory);
      if (supportTracking.trim()) {
        formData.append('trackingNumber', supportTracking.trim());
      }
      if (supportClientNumber.trim()) {
        formData.append('clientNumber', supportClientNumber.trim());
      }
      if (supportCedis.trim()) {
        formData.append('cedisIncidence', supportCedis.trim());
      }
      formData.append('escalateDirectly', 'true');
      
      // Agregar imágenes
      supportImages.forEach((img, index) => {
        formData.append('images', img.file, `support_image_${index}.${img.file.name.split('.').pop()}`);
      });

      const response = await api.post('/support/message', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      const ticketFolio = response.data?.ticketFolio || '';
      // Si el backend detectó otro ticket abierto de este cliente en las
      // últimas 24 h, se muestra el aviso en vez del mensaje simple: el ticket
      // ya se creó, pero conviene que lo sepa antes de duplicar el asunto.
      const avisoDup = response.data?.duplicate_warning || '';
      if (avisoDup) {
        setSnackbar({
          open: true,
          message: `Ticket ${ticketFolio} creado. ⚠️ ${avisoDup}`,
          severity: 'warning',
        });
        return;
      }
      setSnackbar({ 
        open: true, 
        message: `✅ Ticket ${ticketFolio} creado. Un agente te atenderá pronto.`, 
        severity: 'success' 
      });
      setSupportMessage('');
      setSupportCategory('');
      setSupportTracking('');
      setSupportClientNumber('');
      setSupportCedis('');
      setSupportImages([]);
      setTrackingValidation({ status: 'idle', message: '' });
      setSupportOpen(false);
    } catch (error: any) {
      // El catch mostraba siempre "Error al crear ticket. Intenta de nuevo",
      // asi que un cliente podia reintentar veinte veces sin enterarse de que
      // el problema era la categoria que eligio (tarea 479, cliente S186).
      const detalle = error?.response?.data?.error;
      setSnackbar({
        open: true,
        message: detalle || t('cd.snackbar.ticketError'),
        severity: 'error',
      });
    }
  };

  // Inicializar Chat Virtual con Orlando
  // @ts-ignore - reservado para futura activación del chat en vivo
  const initSupportChat = () => {
    const now = new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
    const userNamePart = userName?.split(' ')[0] || t('cd.chat.clientFallback');
    setChatMessages([
      { id: 1, type: 'agent', text: t('cd.chat.greeting', { name: userNamePart }), time: now },
      { id: 2, type: 'agent', text: t('cd.chat.howCanIHelp'), time: now },
    ]);
    setChatTicketId(null);
    setChatInput('');
    setSupportChatOpen(true);
    setHelpCenterOpen(false);
  };

  // Enviar mensaje al chat virtual
  const handleSendChatMessage = async () => {
    if (!chatInput.trim()) return;
    
    const userMessage = chatInput.trim();
    const now = new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
    
    // Agregar mensaje del usuario inmediatamente
    const userMsg = { id: Date.now(), type: 'user' as const, text: userMessage, time: now };
    setChatMessages(prev => [...prev, userMsg]);
    setChatInput('');
    setChatLoading(true);
    
    try {
      const response = await api.post('/support/message', {
        message: userMessage,
        ticketId: chatTicketId,
        category: 'other',
        language: 'es',
      });
      
      if (response.data?.ticketId) {
        setChatTicketId(response.data.ticketId);
      }
      
      // Simular tiempo de escritura (1-2 segundos)
      await new Promise(resolve => setTimeout(resolve, 1200 + Math.random() * 800));
      
      // Agregar respuesta del agente
      if (response.data?.response) {
        const agentMsg = {
          id: Date.now() + 1,
          type: 'agent' as const,
          text: response.data.response,
          time: new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }),
        };
        setChatMessages(prev => [...prev, agentMsg]);
      }
    } catch (error) {
      const errorMsg = {
        id: Date.now() + 1,
        type: 'agent' as const,
        text: t('cd.chat.connectionError'),
        time: new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }),
      };
      setChatMessages(prev => [...prev, errorMsg]);
    } finally {
      setChatLoading(false);
    }
  };

  // Vincular con asesor - paso 1: buscar asesor y mostrar confirmación con nombre
  const handleLinkAdvisor = async () => {
    if (!advisorCode.trim()) {
      setSnackbar({ open: true, message: t('cd.snackbar.advisorCodeRequired'), severity: 'warning' });
      return;
    }
    setAdvisorLoading(true);
    try {
      const response = await api.get(`/advisor/lookup/${encodeURIComponent(advisorCode.trim())}`);
      if (response.data?.success && response.data.advisor) {
        setAdvisorLookupName(response.data.advisor.name);
        setAdvisorConfirmOpen(true);
      } else {
        setSnackbar({ open: true, message: 'Código de asesor no válido', severity: 'error' });
      }
    } catch (error: any) {
      const msg = error?.response?.data?.error || 'Código de asesor no válido. Verifica e intenta de nuevo.';
      setSnackbar({ open: true, message: msg, severity: 'error' });
    } finally {
      setAdvisorLoading(false);
    }
  };

  // Vincular con asesor - paso 2: confirmar y enviar
  const handleConfirmLinkAdvisor = async () => {
    setAdvisorConfirmOpen(false);
    setAdvisorLoading(true);
    try {
      const response = await api.post('/advisor/request', {
        advisorCodeInput: advisorCode.trim(),
      });
      
      if (response.data?.success) {
        if (response.data.type === 'LINKED') {
          setSnackbar({ 
            open: true, 
            message: `✅ ${response.data.message}`, 
            severity: 'success' 
          });
        } else {
          setSnackbar({ 
            open: true, 
            message: `📨 ${response.data.message}`, 
            severity: 'info' 
          });
        }
        setAdvisorCode('');
        setAdvisorModalOpen(false);
        // Recargar info del asesor para actualizar la UI
        await loadAdvisorInfo();
      } else {
        setSnackbar({ open: true, message: response.data?.error || t('cd.snackbar.linkError'), severity: 'error' });
      }
    } catch (error: any) {
      const serverMsg = error?.response?.data?.error;
      setSnackbar({ 
        open: true, 
        message: serverMsg || t('cd.snackbar.serverConnectionError'), 
        severity: 'error' 
      });
    } finally {
      setAdvisorLoading(false);
    }
  };

  // Solicitar ayuda para encontrar asesor
  const handleNeedHelp = async () => {
    setAdvisorLoading(true);
    try {
      // Usar el endpoint correcto de CRM para solicitar asesor
      const response = await api.post('/advisor/request', {});
      
      if (response.data?.success) {
        const messageType = response.data.type;
        let message = response.data.message || t('cd.snackbar.requestSent');
        
        if (messageType === 'PENDING') {
          message = t('cd.snackbar.requestPending');
        } else if (messageType === 'REQUESTED') {
          message = t('cd.snackbar.requestSentAdvisor');
        }
        
        setSnackbar({ open: true, message, severity: 'success' });
        setAdvisorModalOpen(false);
      } else {
        setSnackbar({ open: true, message: response.data?.error || t('cd.snackbar.sendRequestError'), severity: 'error' });
      }
    } catch (error) {
      setSnackbar({ open: true, message: t('cd.snackbar.requestError'), severity: 'error' });
    } finally {
      setAdvisorLoading(false);
    }
  };

  // Toggle selección de paquete
  const togglePackageSelection = (id: number, pkg: PackageTracking) => {
    // Solo permitir seleccionar paquetes elegibles (no pagados, no entregados)
    if (!isPackagePayable(pkg)) {
      setSnackbar({ open: true, message: t('cd.snackbar.alreadyPaid'), severity: 'info' });
      return;
    }

    // Si ya hay paquetes seleccionados, validar que sean del mismo tipo de servicio.
    // Comparamos por CATEGORÍA normalizada — no por string crudo — para que
    // variantes (AIR_CHN_MX vs china_air, SEA_CHN_MX vs maritime) se agrupen
    // correctamente y no se mezclen aéreas con marítimas en una misma orden.
    if (selectedPackageIds.length > 0 && !selectedPackageIds.includes(id)) {
      const currentSelected = packages.find(p => p.id === selectedPackageIds[0]);
      const currentCat = getServiceCategory(currentSelected?.servicio);
      const newCat = getServiceCategory(pkg.servicio);
      if (currentSelected && currentCat !== newCat) {
        setSnackbar({
          open: true,
          message: `⚠️ No puedes mezclar guías ${currentCat.toUpperCase()} con ${newCat.toUpperCase()}. Genera órdenes separadas por tipo de servicio.`,
          severity: 'warning',
        });
        return;
      }

    }
    
    // Si es un master virtual de hermanas AIR, seleccionamos/deseleccionamos
    // TODAS las hijas reales de una vez.
    const airGroup = (pkg as PackageTracking & { _airGroupChildIds?: number[] })._airGroupChildIds;
    if (airGroup && airGroup.length > 0) {
      setSelectedPackageIds(prev => {
        const allChildrenSelected = airGroup.every(cid => prev.includes(cid));
        if (allChildrenSelected) {
          // Deseleccionar todas las hijas
          return prev.filter(p => !airGroup.includes(p));
        }
        // ⚠️ No mezclar AIR con otros servicios. Si ya había selección de otra
        // categoría, descartamos esas y dejamos sólo las hijas AIR. Avisamos
        // al usuario en un snackbar.
        const newCat = getServiceCategory(pkg.servicio);
        const cleaned = prev.filter(sid => {
          const sp = packages.find(p => p.id === sid);
          return getServiceCategory(sp?.servicio) === newCat;
        });
        const droppedCount = prev.length - cleaned.length;
        if (droppedCount > 0) {
          setSnackbar({
            open: true,
            message: `⚠️ Se quitaron ${droppedCount} guía(s) de otro tipo de servicio. Solo se pueden pagar guías AIR juntas.`,
            severity: 'warning',
          });
        }
        return [...new Set([...cleaned, ...airGroup])];
      });
      return;
    }

    setSelectedPackageIds(prev =>
      prev.includes(id) ? prev.filter(p => p !== id) : [...prev, id]
    );
  };

  // Seleccionar/Deseleccionar todos los paquetes visibles
  const toggleSelectAll = () => {
    // Si no hay un tipo de servicio seleccionado, mostrar mensaje
    if (serviceFilter === 'all') {
      setSnackbar({ open: true, message: t('cd.snackbar.selectServiceFilter'), severity: 'warning' });
      return;
    }

    const filtered = getFilteredPackages();
    let selectablePackages = filtered.filter(isPackagePayable);

    // Si ya hay paquetes seleccionados de otra categoría, NO mezclamos.
    // Filtramos los del mismo tipo y avisamos cuántos quedaron fuera.
    if (selectedPackageIds.length > 0) {
      const currentSelected = packages.find(p => p.id === selectedPackageIds[0]);
      const currentCat = getServiceCategory(currentSelected?.servicio);
      const before = selectablePackages.length;
      selectablePackages = selectablePackages.filter(p => getServiceCategory(p.servicio) === currentCat);
      const skipped = before - selectablePackages.length;
      if (skipped > 0) {
        setSnackbar({
          open: true,
          message: `⚠️ Se omitieron ${skipped} guía(s) que no son del mismo tipo (${currentCat.toUpperCase()}). No mezclamos servicios en una misma orden.`,
          severity: 'warning',
        });
      }
    }

    // Para masters virtuales AIR, expandimos a TODAS las hijas reales antes
    // de armar el set — si no, sólo agregaríamos el id del primer hijo y
    // el dialog mostraría 1 guía de las 40.
    const expandedIds = new Set<number>();
    for (const p of selectablePackages) {
      const airGroup = (p as PackageTracking & { _airGroupChildIds?: number[] })._airGroupChildIds;
      if (airGroup && airGroup.length > 0) {
        for (const cid of airGroup) expandedIds.add(cid);
      } else {
        expandedIds.add(p.id);
      }
    }
    const selectableIds = Array.from(expandedIds);
    const allSelected = selectableIds.every(id => selectedPackageIds.includes(id));

    if (allSelected) {
      setSelectedPackageIds(prev => prev.filter(id => !selectableIds.includes(id)));
    } else {
      setSelectedPackageIds(prev => [...new Set([...prev, ...selectableIds])]);
    }
  };

  // Obtener paquetes seleccionados
  const getSelectedPackages = useCallback(() => {
    return packages.filter(p => selectedPackageIds.includes(p.id));
  }, [packages, selectedPackageIds]);

  const getSelectedPayablePackages = useCallback(() => {
    return getSelectedPackages()
      .filter(isPackagePayable)
      .filter(pkg => isEntregaxPaymentEnabledFor(pkg.servicio || pkg.shipment_type));
  }, [getSelectedPackages, entregaxPaymentsByService, rawEntregaxPaymentsEnabled, isPhoneVerified]);

  useEffect(() => {
    setSelectedPackageIds(prev => {
      const next = prev.filter(id => {
        const pkg = packages.find(p => p.id === id);
        return pkg ? isPackagePayable(pkg) : false;
      });
      return next.length === prev.length ? prev : next;
    });
  }, [packages]);

  // Cotizar GEX dinámicamente al cambiar valor de factura
  const fetchGexQuote = async (valorUSD: number) => {
    if (!valorUSD || valorUSD <= 0) { setGexQuote(null); return; }
    setGexQuoteLoading(true);
    try {
      const res = await api.post('/gex/quote', { invoiceValueUsd: valorUSD });
      setGexQuote(res.data);
    } catch {
      setGexQuote(null);
    } finally {
      setGexQuoteLoading(false);
    }
  };

  // GEX signature canvas helpers
  const initGexSignatureCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    if (!canvas) return;
    gexSignatureCanvasRef.current = canvas;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
    }
  }, []);

  const gexCanvasMouseDown = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = gexSignatureCanvasRef.current;
    if (!canvas) return;
    setGexIsDrawing(true);
    const ctx = canvas.getContext('2d');
    const rect = canvas.getBoundingClientRect();
    ctx?.beginPath();
    ctx?.moveTo(e.clientX - rect.left, e.clientY - rect.top);
  }, []);

  const gexCanvasMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!gexIsDrawing) return;
    const canvas = gexSignatureCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const rect = canvas.getBoundingClientRect();
    ctx?.lineTo(e.clientX - rect.left, e.clientY - rect.top);
    ctx?.stroke();
  }, [gexIsDrawing]);

  const gexCanvasMouseUp = useCallback(() => {
    if (gexIsDrawing) {
      setGexIsDrawing(false);
      const canvas = gexSignatureCanvasRef.current;
      if (canvas) {
        setGexSignature(canvas.toDataURL('image/png'));
      }
    }
  }, [gexIsDrawing]);

  const clearGexSignature = useCallback(() => {
    const canvas = gexSignatureCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    }
    setGexSignature(null);
  }, []);

  const resetGexModal = useCallback(() => {
    setGexModalOpen(false);
    setGexStep('form');
    setGexValorFactura('');
    setGexDescripcion('');
    setGexQuote(null);
    setGexAcceptedPolicies(false);
    setGexScrolledToEnd(false);
    setGexSignature(null);
    setGexAutoEnabled(false);
  }, []);

  // Tarea 1189: cargar la preferencia "enviar sin instrucciones" (PO Box).
  useEffect(() => {
    let cancel = false;
    (async () => {
      try {
        const r = await api.get('/pobox/envio-auto');
        if (!cancel) setEnvioSinInstrBloqueado(r.data?.bloquear === true);
      } catch { /* si falla, se queda en default (no bloqueado) */ }
    })();
    return () => { cancel = true; };
  }, []);

  // permitir=true  -> las cajas pueden salir sin instrucciones (guardamos bloquear=false)
  // permitir=false -> bloquear: exigir instrucciones antes de salir
  const handleToggleEnvioSinInstr = async (permitir: boolean) => {
    const nuevoBloqueo = !permitir;
    const prev = envioSinInstrBloqueado;
    setEnvioSinInstrBloqueado(nuevoBloqueo); // optimista
    setEnvioSinInstrLoading(true);
    try {
      await api.patch('/pobox/envio-auto', { bloquear: nuevoBloqueo });
      setSnackbar({
        open: true,
        severity: 'success',
        message: nuevoBloqueo
          ? 'Listo. Tus cajas esperarán a que les pongas instrucciones antes de salir.'
          : 'Tus cajas podrán salir a tránsito sin esperar instrucciones. El destino se captura al llegar a Monterrey.',
      });
    } catch {
      setEnvioSinInstrBloqueado(prev); // revertir
      setSnackbar({ open: true, severity: 'error', message: 'No se pudo guardar la preferencia. Intenta de nuevo.' });
    } finally {
      setEnvioSinInstrLoading(false);
    }
  };

  // Contratar GEX para paquetes seleccionados
  const handleContractGEX = async () => {
    if (gexTargetPackages.length === 0) {
      setSnackbar({ open: true, message: t('cd.snackbar.selectPackage'), severity: 'warning' });
      return;
    }
    if (gexTargetPackages.some((pkg) => !canContractGex(pkg))) {
      setSnackbar({
        open: true,
        message: 'GEX solo se puede contratar en estatus RECIBIDO CEDIS',
        severity: 'warning'
      });
      return;
    }
    const valorUSD = parseFloat(gexValorFactura);
    if (!valorUSD || valorUSD <= 0) {
      setSnackbar({ open: true, message: 'Ingresa el valor de factura', severity: 'warning' });
      return;
    }
    if (!gexDescripcion.trim()) {
      setSnackbar({ open: true, message: 'Ingresa la descripción de la carga', severity: 'warning' });
      return;
    }

    setGexLoading(true);
    try {
      const firstPkg = gexTargetPackages[0];
      const isChina = firstPkg?.servicio === 'SEA_CHN_MX' || firstPkg?.servicio === 'AIR_CHN_MX' || firstPkg?.shipment_type === 'maritime' || firstPkg?.shipment_type === 'china_air';
      const isMaritime = firstPkg?.servicio === 'SEA_CHN_MX' || firstPkg?.shipment_type === 'maritime';
      const route = isMaritime ? 'Marítimo China-México' : isChina ? 'Aéreo China-México' : 'USA-México';

      const response = await api.post('/gex/warranties/self', {
        packageId: firstPkg.id,
        serviceType: firstPkg.servicio || firstPkg.shipment_type,
        boxCount: gexTargetPackages.reduce((sum, pkg) => sum + (Number(pkg.total_boxes) || 1), 0),
        weight: gexTargetPackages.reduce((sum, pkg) => sum + (Number(pkg.weight) || 0), 0),
        invoiceValueUSD: valorUSD,
        route,
        description: gexDescripcion.trim(),
        signature: gexSignature || 'web-contract',
        paymentOption: 'add_to_balance',
      });
      
      if (response.data.success) {
        // If auto-GEX checkbox was checked, enable it
        if (gexAutoEnabled) {
          try {
            await api.put('/gex/auto-config', { enabled: true });
          } catch (e) {
            console.error('Error enabling auto-GEX:', e);
          }
        }
        const folio = response.data.warranty?.folio || '';
        const total = response.data.warranty?.totalCost || 0;
        setSnackbar({ open: true, message: `🛡️ Póliza GEX ${folio} contratada por $${total.toFixed(2)} MXN`, severity: 'success' });
        resetGexModal();
        setSelectedPackageIds([]);
        loadData();
      }
    } catch (error) {
      setSnackbar({ open: true, message: t('cd.snackbar.gexError'), severity: 'error' });
    } finally {
      setGexLoading(false);
    }
  };

  // Asignar instrucciones de entrega
  const handleAssignDelivery = async () => {
    const selected = getSelectedPackages();
    if (selected.length === 0) {
      setSnackbar({ open: true, message: t('cd.snackbar.selectPackage'), severity: 'warning' });
      return;
    }

    if (!selectedDeliveryAddress) {
      setSnackbar({ open: true, message: t('cd.snackbar.selectAddress'), severity: 'warning' });
      return;
    }

    // Ocurre = recoger en sucursal. Antes se aplicaba casi en silencio y la
    // guía salía a sucursal aunque el cliente esperaba entrega a domicilio
    // (tarea 589). Se pide confirmación explícita.
    //
    // Salvo que la dirección YA esté dada de alta como Ocurre: ahí el cliente
    // lo decidió al crearla y preguntárselo otra vez solo estorba. A Sankie Guo
    // la dejó atorada: su dirección de Veracruz tiene el Ocurre prendido, el
    // sistema se lo volvía a preguntar y al no aceptar le decía que aceptara
    // Ocurre... que era justo lo que ya tenía puesto (tarea 683).
    const dirSeleccionada = deliveryAddresses.find(a => a.id === selectedDeliveryAddress);
    const direccionYaEsOcurre = !!(dirSeleccionada as any)?.is_ocurre;

    if (pqtxOcurreInfo?.usedZip && selectedCarrierService === 'paquete_express' && !direccionYaEsOcurre) {
      const ok = window.confirm(`Paquete Express no tiene entrega a domicilio para esta dirección.\n\n` +
          `La guía saldrá como OCURRE: el destinatario tendrá que RECOGER en la sucursal (C.P. ${pqtxOcurreInfo.usedZip}${pqtxOcurreInfo.branch?.cityName ? ', ' + pqtxOcurreInfo.branch?.cityName : ''}).\n\n` +
          `¿Continuar así?`);
      // Cancelar salía con un `return` seco: ni mensaje, ni spinner, ni cierre
      // del modal. El clic parecía no haber existido y el cliente reportaba que
      // "no deja aplicar instrucciones" (tarea 640). Ahora se dice qué pasó.
      if (!ok) {
        setSnackbar({
          open: true,
          message: 'No se guardó nada. Para usar Paquete Express en esta dirección hay que aceptar la entrega en sucursal (Ocurre), elegir otra paquetería, o marcar la dirección como Ocurre para que no se te vuelva a preguntar.',
          severity: 'info',
        });
        return;
      }
    }

    setDeliveryLoading(true);
    try {
      const totalBoxes = applyToFullShipment ? shipmentTotalBoxes : selectedPackageIds.length;

      // If "por_cobrar" is selected, use the actual collect carrier key
      if (selectedCarrierService === 'por_cobrar' && !selectedCollectCarrier) {
        setSnackbar({ open: true, message: 'Selecciona una paquetería para envío por cobrar', severity: 'warning' });
        setDeliveryLoading(false);
        return;
      }
      // Para FCL no se asigna paquetería externa (se mueve por trailer dedicado)
      const actualCarrier = isFCLSelection
        ? 'fcl_trailer'
        : (selectedCarrierService === 'por_cobrar' ? selectedCollectCarrier : selectedCarrierService);

      // Use FormData to send files along with data
      const formData = new FormData();
      formData.append('packageIds', JSON.stringify(selectedPackageIds));
      formData.append('addressId', String(selectedDeliveryAddress));
      formData.append('carrierService', actualCarrier);
      const notesWithOcurre = pqtxOcurreInfo?.usedZip
        ? `Ocurre CP ${pqtxOcurreInfo.usedZip}${deliveryNotes ? '\n' + deliveryNotes : ''}`
        : deliveryNotes;
      formData.append('notes', notesWithOcurre);
      // `applyToFullShipment` ya no se manda: el backend nunca lo leyó. El
      // alcance real lo define packageIds, que desde la tarea 702 trae el
      // embarque aéreo completo. Aquí sigue viva como estado de pantalla
      // porque de ella dependen los precios que se muestran por caja.
      formData.append('totalBoxes', String(totalBoxes));
      formData.append('isCollect', String(selectedCarrierService === 'por_cobrar'));
      formData.append('wantsFacturaPaqueteria', String(wantsFacturaPaqueteria));
      formData.append('saveConstancia', String(saveConstancia));
      if (pqtxOcurreInfo?.usedZip) {
        formData.append('ocurreZip', pqtxOcurreInfo.usedZip);
      }

      // Send carrier quoted price
      const selectedService = carrierServices.find(s => s.id === actualCarrier);
      // 🛬 TDI Aéreo China + Paquete Express → costo INCLUIDO en flete aéreo (descuento total)
      const isCarrierIncludedInAirFreight = selectedServiceType === 'china_air' && actualCarrier === 'paquete_express';
      if (isCarrierIncludedInAirFreight) {
        formData.append('carrierCost', '0');
        formData.append('carrierCostPerBox', '0');
      } else if (selectedService?.price) {
        const priceNum = parseFloat(selectedService.price.replace(/[^0-9.]/g, ''));
        if (!isNaN(priceNum) && priceNum > 0) {
          // 🎯 Asignación por caja: si la tarifa es total para el embarque, derivamos
          // el precio por caja dividiendo entre el total de cajas. El backend luego
          // multiplica por las cajas REALES de cada paquete (US-7967769772 con 1 caja
          // recibe $400, US-5031479818 con 8 cajas recibe $3200 — NO $3600 a cada uno).
          const pricePerBox = selectedService.isTotalPrice && totalBoxes > 0
            ? priceNum / totalBoxes
            : priceNum;
          formData.append('carrierCostPerBox', String(pricePerBox));
          // Mantener carrierCost (total) para compatibilidad con maritime/dhl branches
          const totalCost = selectedService.isTotalPrice ? priceNum : priceNum * totalBoxes;
          formData.append('carrierCost', String(totalCost));
        }
      }

      // Attach files if present
      if (facturaFile) formData.append('factura', facturaFile);
      if (constanciaFile) formData.append('constancia', constanciaFile);
      if (guiaExternaFile) formData.append('guiaExterna', guiaExternaFile);

      const response = await api.post('/packages/assign-delivery', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      
      if (response.data.success) {
        const realCount = Number(response.data.updatedCount);
        if (Number.isFinite(realCount) && realCount === 0) {
          setSnackbar({
            open: true,
            message: '⚠️ No se actualizó ningún paquete. Verifica el cliente y vuelve a intentar.',
            severity: 'warning',
          });
        } else {
          const displayCount = Number.isFinite(realCount) && realCount > 0
            ? realCount
            : (applyToFullShipment ? totalBoxes : selected.length);
          setSnackbar({ open: true, message: `📍 Instrucciones asignadas exitosamente para ${displayCount} paquete(s)`, severity: 'success' });
        }
        setDeliveryModalOpen(false);
        setSelectedPackageIds([]);
        setSelectedDeliveryAddress(null);
        setSelectedCarrierService('local');
        setDeliveryNotes('');
        setApplyToFullShipment(false);
        setSelectedCollectCarrier(''); setCollectDocsExpanded(false); setFacturaFile(null); setConstanciaFile(null); setGuiaExternaFile(null); setSaveConstancia(false); setWantsFacturaPaqueteria(false);
        loadData(); // Recargar paquetes
      }
    } catch (error) {
      console.error('Error assigning delivery:', error);
      setSnackbar({ open: true, message: 'Error al guardar instrucciones de entrega', severity: 'error' });
      setDeliveryModalOpen(false);
      setSelectedPackageIds([]);
      setSelectedDeliveryAddress(null);
      setSelectedCarrierService('local');
      setDeliveryNotes('');
      setApplyToFullShipment(false);
      setSelectedCollectCarrier(''); setCollectDocsExpanded(false); setFacturaFile(null); setConstanciaFile(null); setGuiaExternaFile(null); setSaveConstancia(false); setWantsFacturaPaqueteria(false);
      loadData(); // Recargar paquetes
    } finally {
      setDeliveryLoading(false);
    }
  };

  // Procesar pago
  const handleProcessPayment = async () => {
    const selected = getSelectedPayablePackages();
    if (selected.length === 0) {
      setSnackbar({ open: true, message: 'Esta guía ya está pagada o autorizada con crédito.', severity: 'info' });
      return;
    }

    // Construir payload de facturación combinando datos guardados (fiscalData)
    // con cualquier override manual del formulario (invoiceData).
    const effectiveInvoice = {
      razon_social: invoiceData.razon_social || fiscalData?.fiscal_razon_social || '',
      rfc: (invoiceData.rfc || fiscalData?.fiscal_rfc || '').toUpperCase(),
      codigo_postal: invoiceData.codigo_postal || fiscalData?.fiscal_codigo_postal || '',
      regimen_fiscal: invoiceData.regimen_fiscal || fiscalData?.fiscal_regimen_fiscal || '',
      uso_cfdi: invoiceData.uso_cfdi || fiscalData?.fiscal_uso_cfdi || 'G03',
      email: invoiceData.email || '',
    };

    // Validar datos de facturación si es necesaria
    // 'wallet' va con 'branch': pagar con saldo a favor no emite CFDI, asi que
    // pedirle los datos fiscales seria frenarlo por una factura que no existe.
    if (requiresInvoice && selectedPaymentMethod !== 'branch' && selectedPaymentMethod !== 'wallet') {
      if (!effectiveInvoice.rfc || !effectiveInvoice.razon_social || !effectiveInvoice.email || !effectiveInvoice.codigo_postal || !effectiveInvoice.regimen_fiscal) {
        setSnackbar({ open: true, message: t('cd.snackbar.completeBilling'), severity: 'warning' });
        return;
      }
    }

    setPaymentLoading(true);
    try {
      const total = selected.reduce((sum, p) => sum + getPackageTotalMXN(p), 0);
      if (total <= 0) {
        setSnackbar({ open: true, message: 'No hay saldo pendiente por pagar en la guía seleccionada.', severity: 'info' });
        setPaymentLoading(false);
        return;
      }
      const selectedIds = selected.map(p => p.id);
      
      // Determinar la empresa emisora según el tipo de servicio predominante
      const serviceTypes = selected.map(p => p.servicio || 'china_air');
      const predominantService = serviceTypes.reduce((a, b, _, arr) => 
        arr.filter(v => v === a).length >= arr.filter(v => v === b).length ? a : b
      );
      
      // Configuración de empresa por servicio
      const companyConfig: Record<string, { company: string; rfc: string }> = {
        'china_air': { company: 'EntregaX Aéreo', rfc: 'EAE123456789' },
        'china_sea': { company: 'EntregaX Marítimo', rfc: 'EMA123456789' },
        'usa_pobox': { company: 'EntregaX USA', rfc: 'EUS123456789' },
        'dhl': { company: 'EntregaX Express', rfc: 'EEX123456789' }
      };
      
      const paymentData = {
        packageIds: selectedIds,
        paymentMethod: selectedPaymentMethod,
        total: total,
        currency: 'MXN',
        invoiceRequired: requiresInvoice && selectedPaymentMethod !== 'branch',
        invoiceData: (requiresInvoice && selectedPaymentMethod !== 'branch') ? effectiveInvoice : null,
        company: companyConfig[predominantService] || companyConfig['china_air'],
        returnUrl: `${window.location.origin}/payment-callback`,
        cancelUrl: `${window.location.origin}/payment-cancelled`
      };

      // Integración con pasarelas específicas
      if (selectedPaymentMethod === 'card') {
        // OpenPay - Tarjeta de Crédito/Débito
        // Si el usuario eligió una tarjeta guardada o tokenizó una nueva con
        // el SDK JS, hacemos cobro directo (sin redirect a card_capture).
        if (openpaySelection) {
          // 1) Si es tarjeta nueva, primero guardarla (opcional) y obtener su cardId
          let cardIdToCharge: string | null = null;
          if (openpaySelection.mode === 'saved') {
            cardIdToCharge = openpaySelection.cardId;
          } else if (openpaySelection.mode === 'new') {
            // Guardar SIEMPRE en Openpay (ellos requieren tener customer+card para usar source_id),
            // luego si saveCard=false, podemos eliminarla post-cobro. Por simplicidad la dejamos
            // guardada cuando saveCard=true; si saveCard=false la borramos al final.
            const saveRes = await api.post('/payments/openpay/cards', {
              tokenId: openpaySelection.tokenId,
              deviceSessionId: openpaySelection.deviceSessionId,
            });
            if (!saveRes.data?.success) {
              throw new Error(saveRes.data?.error || 'No se pudo registrar la tarjeta');
            }
            cardIdToCharge = saveRes.data.card.id;
          }

          if (!cardIdToCharge) {
            throw new Error('No se pudo determinar la tarjeta para el cobro');
          }

          const chargeRes = await api.post('/payments/openpay/charge-saved-card', {
            packageIds: selectedIds,
            total,
            currency: 'MXN',
            cardId: cardIdToCharge,
            deviceSessionId: openpaySelection.deviceSessionId,
            invoiceRequired: requiresInvoice,
            invoiceData: (requiresInvoice ? effectiveInvoice : null),
          });

          // Si era tarjeta nueva y NO quería guardarla, eliminar después del cobro
          if (openpaySelection.mode === 'new' && !openpaySelection.saveCard) {
            try {
              await api.delete(`/payments/openpay/cards/${cardIdToCharge}`);
            } catch { /* noop */ }
          }

          if (chargeRes.data?.success && chargeRes.data?.completed) {
            setSnackbar({
              open: true,
              message: '✅ Pago procesado con tarjeta exitosamente',
              severity: 'success'
            });
            setPaymentModalOpen(false);
            setTimeout(() => { loadData(); }, 1500);
          } else if (chargeRes.data?.success) {
            setSnackbar({
              open: true,
              message: `Pago en estado: ${chargeRes.data.status}`,
              severity: 'info'
            });
          } else {
            throw new Error(chargeRes.data?.error || 'Error procesando el cobro');
          }
        } else {
          // Sin selección Openpay → fallback al flujo hospedado (redirect)
          const response = await api.post('/payments/openpay/card', paymentData);
        
        if (response.data.success) {
          if (response.data.requiresRedirection && response.data.paymentUrl) {
            // Redirigir a OpenPay para procesar el pago real
            setSnackbar({ 
              open: true, 
              message: t('cd.snackbar.redirectingOpenPay'), 
              severity: 'info' 
            });
            setTimeout(() => {
              window.location.href = response.data.paymentUrl;
            }, 1500);
          } else if (response.data.status === 'completed') {
            setSnackbar({ 
              open: true, 
              message: '✅ Pago procesado con tarjeta exitosamente', 
              severity: 'success' 
            });
            setTimeout(() => { loadData(); }, 2000);
          } else {
            // Pago pendiente de confirmación
            setSnackbar({ 
              open: true, 
              message: response.data.message || '📋 Solicitud de pago registrada. Un administrador confirmará tu pago.', 
              severity: 'info' 
            });
          }
        } else {
          throw new Error(response.data.error || 'Error en el procesamiento con tarjeta');
        }
        }
        
      } else if (selectedPaymentMethod === 'paypal') {
        // PayPal Integration
        const response = await api.post('/payments/paypal/create', paymentData);
        
        if (response.data.success) {
          if (response.data.approvalUrl) {
            // Redirigir a PayPal (integración real)
            setSnackbar({ 
              open: true, 
              message: t('cd.snackbar.redirectingPayPal'), 
              severity: 'info' 
            });
            setTimeout(() => {
              window.location.href = response.data.approvalUrl;
            }, 1500);
          } else {
            // Pago registrado como pendiente
            setSnackbar({ 
              open: true, 
              message: response.data.message || '📋 Solicitud de pago con PayPal registrada. Un administrador confirmará tu pago.', 
              severity: 'info' 
            });
          }
        } else {
          throw new Error(response.data.error || t('cd.snackbar.paypalCreateError'));
        }
        
      } else if (selectedPaymentMethod === 'wallet') {
        // Pagar con saldo a favor. La orden se genera con el MISMO endpoint que
        // el efectivo —no hay un alta nueva ni un cobro nuevo— y enseguida se
        // abre el diálogo de Pagar en Línea, que es donde el saldo se aplica
        // desde siempre. El dinero lo sigue moviendo /pay-internal, con su
        // propia validación de saldo y su candado de guía ya pagada.
        const response = await api.post('/pobox/payment/cash/create', {
          packageIds: selectedIds,
          userId: JSON.parse(localStorage.getItem('user') || '{}').id,
          totalAmount: total,
          currency: 'MXN',
          paymentMethod: 'cash',
        });
        if (!response.data?.success || !response.data?.paymentId) {
          throw new Error(response.data?.error || response.data?.message || t('cd.snackbar.referenceError'));
        }
        const SVC_DB: Record<string, string> = {
          china_air: 'AIR_CHN_MX',
          china_sea: 'SEA_CHN_MX',
          usa_pobox: 'POBOX_USA',
          dhl: 'AA_DHL',
        };
        setPaymentModalOpen(false);
        setSelectedPackageIds([]);
        loadPaymentOrders();
        // Si el backend reutilizó una orden que ya existía, es la misma guía y
        // el mismo monto: llevarlo a pagarla es mejor que rebotarlo a la lista.
        abrirPagoEnLineaDeOrden({
          id: response.data.paymentId,
          payment_reference: response.data.reference,
          amount: response.data.amount,
          currency: response.data.currency || 'MXN',
          service_type: SVC_DB[predominantService] || 'POBOX_USA',
          packages: [],
          credit_applied: 0,
          wallet_applied: 0,
        });
      } else if (selectedPaymentMethod === 'branch' || selectedPaymentMethod === 'transfer') {
        // Pago a cuenta (sucursal/efectivo) o Transferencia bancaria — mismo
        // endpoint de Orden de Pago. La diferencia: transferencia permite
        // factura y se clasifica como "Transferencia" en cobranza.
        const isTransfer = selectedPaymentMethod === 'transfer';
        const cashData: Record<string, unknown> = {
          packageIds: selectedIds,
          userId: JSON.parse(localStorage.getItem('user') || '{}').id,
          totalAmount: total,
          currency: 'MXN',
          paymentMethod: isTransfer ? 'transferencia' : 'cash',
        };
        // Solo la transferencia adjunta datos de factura (si la pidió).
        if (isTransfer && requiresInvoice) {
          cashData.requireInvoice = true;
          cashData.fiscalData = {
            razon_social: effectiveInvoice.razon_social,
            rfc: effectiveInvoice.rfc,
            codigo_postal: effectiveInvoice.codigo_postal,
            regimen_fiscal: effectiveInvoice.regimen_fiscal,
            uso_cfdi: effectiveInvoice.uso_cfdi,
          };
        }
        const response = await api.post('/pobox/payment/cash/create', cashData);
        
        if (response.data.success) {
          // Si el backend reutilizó una orden existente, no mostrar instrucciones;
          // avisar al usuario y abrir "Mis Cuentas por Pagar" para que la vea ahí
          if (response.data.reused) {
            setPaymentModalOpen(false);
            setSelectedPackageIds([]);
            setSnackbar({
              open: true,
              message: `⚠️ Ya existe una orden de pago generada para estos paquetes: ${response.data.reference}. Consúltala en "Mis Cuentas por Pagar".`,
              severity: 'warning'
            });
            setShowPendingPayments(true);
            loadPaymentOrders();
            return;
          }

          // Mostrar dialog con instrucciones de pago
          setPaymentInstructionsDialog({
            open: true,
            reference: response.data.reference,
            amount: response.data.amount,
            currency: response.data.currency || 'MXN',
            expiresAt: response.data.expiresAt,
            method: isTransfer ? 'transfer' : 'cash',
            bankInfo: response.data.bankInfo || { banco: '', clabe: '', cuenta: '', beneficiario: '', concepto: response.data.reference },
            branchInfo: response.data.branchInfo || { nombre: '', direccion: '', telefono: '', horario: '' }
          });
          
          setSnackbar({ 
            open: true, 
            message: `📄 Referencia generada: ${response.data.reference}`, 
            severity: 'info'
          });

          // Recargar órdenes de pago
          loadPaymentOrders();
        } else {
          // Si es error de paquetes duplicados, mostrar opción de ir a órdenes
          if (response.data.error === 'Paquetes ya en orden de pago') {
            setSnackbar({ open: true, message: `⚠️ ${response.data.message}`, severity: 'warning' });
            setPaymentModalOpen(false);
            setShowPendingPayments(true);
            loadPaymentOrders();
            return;
          }
          throw new Error(response.data.error || response.data.message || t('cd.snackbar.referenceError'));
        }
      }

      // Limpiar formulario solo si el pago fue exitoso
      setPaymentModalOpen(false);
      setSelectedPackageIds([]);
      setRequiresInvoice(false);
      setInvoiceData({
        rfc: '',
        razon_social: '',
        email: '',
        uso_cfdi: 'G03',
        codigo_postal: '',
        regimen_fiscal: '601'
      });
      
    } catch (error) {
      console.error('Error processing payment:', error);
      const err = error as { response?: { data?: { error?: string; message?: string } }; message?: string };
      
      // Si es error de paquetes duplicados, cerrar modal de pago y abrir órdenes
      if (err.response?.data?.error === 'Paquetes ya en orden de pago') {
        setPaymentModalOpen(false);
        setShowPendingPayments(true);
        loadPaymentOrders();
        setSnackbar({ open: true, message: `⚠️ ${err.response.data.message}`, severity: 'warning' });
        return;
      }
      
      const errorMessage = err.response?.data?.message || err.message || t('cd.snackbar.paymentProcessError');
      setSnackbar({ 
        open: true, 
        message: `❌ ${errorMessage}`, 
        severity: 'error' 
      });
    } finally {
      setPaymentLoading(false);
    }
  };

  // Cargar historial de paquetes entregados
  const loadHistoryPackages = async () => {
    try {
      const response = await api.get('/packages/history');
      if (response.data?.packages) {
        setHistoryPackages(response.data.packages);
        setHistoryLoaded(true);
      }
    } catch (error) {
      // Usar paquetes actuales como fallback
      setHistoryPackages(packages.filter(p => p.status === 'delivered' || p.status === 'sent'));
    }
    setHistoryModalOpen(true);
  };

  // FUNCIÓN TEMPORAL: Simular confirmación de pago para pruebas (oculto con SHOW_TEST_BUTTON)
  const _testConfirmPayment = async (paymentId: string, packageIds: number[], amount: number, paymentType: string) => {
    try {
      console.log('🧪 Testing payment confirmation:', { paymentId, packageIds, amount, paymentType });
      
      const response = await api.post('/payments/test/confirm', {
        paymentId,
        packageIds,
        amount,
        paymentType
      });

      if (response.data.success) {
        setSnackbar({
          open: true,
          message: t('cd.snackbar.paymentConfirmed', { count: response.data.updatedPackages }),
          severity: 'success'
        });
        
        // Recargar datos para mostrar el estado actualizado
        setTimeout(() => {
          loadData();
        }, 1000);
      } else {
        throw new Error(response.data.error || 'Error confirmando pago');
      }
    } catch (error: any) {
      console.error('Error confirmando pago de prueba:', error);
      setSnackbar({
        open: true,
        message: `❌ Error confirmando pago: ${error.response?.data?.error || error.message}`,
        severity: 'error'
      });
    }
  };

  // Guardar dirección de entrega
  const handleSaveAddress = async () => {
    if (!addressForm.first_name || !addressForm.last_name) {
      setSnackbar({ open: true, message: 'Nombre y Apellido son requeridos', severity: 'warning' });
      return;
    }
    if (!addressForm.street || !addressForm.city || !addressForm.state || !addressForm.colony) {
      setSnackbar({ open: true, message: t('cd.snackbar.addressRequired'), severity: 'warning' });
      return;
    }

    // Validación local: reportar campos requeridos faltantes antes de pegarle al API.
    const requiredLabels: Array<[string, string]> = [
      [addressForm.street?.trim() || '', 'Calle'],
      [addressForm.exterior_number?.trim() || '', 'Número exterior'],
      [addressForm.colony?.trim() || '', 'Colonia'],
      [addressForm.city?.trim() || '', 'Ciudad'],
      [addressForm.state?.trim() || '', 'Estado'],
      [addressForm.zip_code?.trim() || '', 'Código Postal'],
    ];
    const missing = requiredLabels.filter(([v]) => !v).map(([, label]) => label);
    if (missing.length > 0) {
      setSnackbar({
        open: true,
        message: `Faltan datos requeridos: ${missing.join(', ')}`,
        severity: 'error',
      });
      return;
    }

    setAddressSaving(true);
    try {
      // Combinar nombre y apellido como contact_name
      const contact_name = `${addressForm.first_name.trim()} ${addressForm.last_name.trim()}`;
      // Combinar código de país + teléfono
      const phone = addressForm.phone ? `${addressForm.country_code}${addressForm.phone.replace(/\D/g, '')}` : '';

      const payload = {
        alias: addressForm.alias,
        contact_name,
        street: addressForm.street,
        exterior_number: addressForm.exterior_number,
        interior_number: addressForm.interior_number,
        colony: addressForm.colony,
        city: addressForm.city,
        state: addressForm.state,
        zip_code: addressForm.zip_code,
        country: addressForm.country,
        phone,
        reference: addressForm.reference,
        reception_hours: addressForm.reception_hours,
        is_ocurre: addressForm.is_ocurre,
        default_for_service: addressForm.service_types.length > 0 ? addressForm.service_types.join(',') : null,
      };
      
      let savedAddressId: number | null = null;
      
      if (editingAddress) {
        const res = await api.put(`/addresses/${editingAddress.id}`, payload);
        savedAddressId = editingAddress.id;
        void res; // used for potential future error handling
        setSnackbar({ open: true, message: t('cd.snackbar.addressUpdated'), severity: 'success' });
        // Actualizar asignación de servicios si hay cambios
        if (addressForm.service_types.length > 0) {
          try {
            // Filtrar carrier_config solo para servicios seleccionados
            const filteredCarrier: Record<string, string> = {};
            for (const svc of addressForm.service_types) {
              if (addressForm.carrier_config[svc]) filteredCarrier[svc] = addressForm.carrier_config[svc];
            }
            await api.put(`/addresses/${savedAddressId}/default-for-service`, {
              services: addressForm.service_types,
              carrier_config: Object.keys(filteredCarrier).length > 0 ? filteredCarrier : undefined,
            });
          } catch (svcErr) {
            console.error('Error asignando servicios:', svcErr);
          }
        }
      } else {
        const res = await api.post('/addresses', payload);
        savedAddressId = res.data?.address?.id;
        setSnackbar({ open: true, message: t('cd.snackbar.addressAdded'), severity: 'success' });
        // Asignar servicios a la dirección recién creada
        if (savedAddressId && addressForm.service_types.length > 0) {
          try {
            const filteredCarrier: Record<string, string> = {};
            for (const svc of addressForm.service_types) {
              if (addressForm.carrier_config[svc]) filteredCarrier[svc] = addressForm.carrier_config[svc];
            }
            await api.put(`/addresses/${savedAddressId}/default-for-service`, {
              services: addressForm.service_types,
              carrier_config: Object.keys(filteredCarrier).length > 0 ? filteredCarrier : undefined,
            });
          } catch (svcErr) {
            console.error('Error asignando servicios:', svcErr);
          }
        }
      }
      
      setAddressModalOpen(false);
      setEditingAddress(null);
      setColonyOptions([]);
      setAddressForm({
        alias: '',
        first_name: '',
        last_name: '',
        street: '',
        exterior_number: '',
        interior_number: '',
        colony: '',
        city: '',
        state: '',
        zip_code: '',
        country: 'México',
        country_code: '+52',
        phone: '',
        reference: '',
        reception_hours: '',
        is_ocurre: false,
        service_types: [],
        carrier_config: {},
      });
      loadDeliveryAddresses();
    } catch (error) {
      // Si el backend devuelve un mensaje específico (campos faltantes, etc.),
      // lo mostramos. Si no, caemos al texto i18n genérico.
      const apiMsg = (error as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setSnackbar({
        open: true,
        message: apiMsg || t('cd.snackbar.addressSaveError'),
        severity: 'error',
      });
    } finally {
      setAddressSaving(false);
    }
  };

  // Buscar código postal
  const handleZipCodeLookup = async (cp: string) => {
    if (!/^\d{5}$/.test(cp)) return;
    setZipLookupLoading(true);
    try {
      const res = await api.get(`/zipcode/${cp}`);
      if (res.data) {
        const { city, state, colonies } = res.data;
        setColonyOptions(colonies || []);
        // Heurística: Zippopotam (fallback) regresa la colonia en `city`.
        // Lo detectamos cuando `city` aparece dentro de la lista de colonias.
        // En ese caso NO autorrellenamos `city` (el usuario escribe el municipio).
        const cityIsActuallyColony =
          city && Array.isArray(colonies) && colonies.includes(city);
        setAddressForm(prev => ({
          ...prev,
          city: cityIsActuallyColony ? prev.city : (city || prev.city),
          state: state || prev.state,
          colony: colonies?.length === 1 ? colonies[0] : prev.colony,
        }));
      }
    } catch (error) {
      console.log('CP no encontrado');
      setColonyOptions([]);
    } finally {
      setZipLookupLoading(false);
    }
  };

  // Eliminar dirección
  const handleDeleteAddress = async (id: number) => {
    if (!window.confirm(t('cd.address.confirmDelete'))) return;
    
    try {
      await api.delete(`/addresses/${id}`);
      setSnackbar({ open: true, message: t('cd.snackbar.addressDeleted'), severity: 'success' });
      loadDeliveryAddresses();
    } catch (error) {
      setSnackbar({ open: true, message: t('cd.snackbar.addressDeleteError'), severity: 'error' });
    }
  };

  // Editar dirección
  const handleEditAddress = (address: DeliveryAddress) => {
    setEditingAddress(address);
    // Separar nombre en first_name / last_name
    const nameParts = (address.contact_name || '').trim().split(' ');
    const firstName = nameParts[0] || '';
    const lastName = nameParts.slice(1).join(' ') || '';
    // Separar código de país del teléfono
    let countryCode = '+52';
    let phone = address.phone || '';
    if (phone.startsWith('+')) {
      // Detectar código de país conocido
      if (phone.startsWith('+52')) {
        countryCode = '+52';
        phone = phone.substring(3);
      } else if (phone.startsWith('+1')) {
        countryCode = '+1';
        phone = phone.substring(2);
      } else if (phone.startsWith('+86')) {
        countryCode = '+86';
        phone = phone.substring(3);
      } else {
        // Tomar primeros 3 chars como código
        countryCode = phone.substring(0, 3);
        phone = phone.substring(3);
      }
    }
    // Parsear servicios asignados
    const serviceTypes = address.default_for_service 
      ? address.default_for_service.split(',').map(s => s.trim()).filter(Boolean) 
      : [];
    
    setAddressForm({
      alias: address.alias,
      first_name: firstName,
      last_name: lastName,
      street: address.street,
      exterior_number: address.exterior_number || '',
      interior_number: address.interior_number || '',
      colony: address.colony || '',
      city: address.city,
      state: address.state,
      zip_code: address.zip_code || '',
      country: address.country || 'México',
      country_code: countryCode,
      phone: phone,
      reference: address.reference || '',
      reception_hours: address.reception_hours || '',
      is_ocurre: (address as any).is_ocurre || false,
      service_types: serviceTypes,
      carrier_config: address.carrier_config || {},
    });
    // Si tiene CP, cargar opciones de colonias
    if (address.zip_code && /^\d{5}$/.test(address.zip_code)) {
      handleZipCodeLookup(address.zip_code);
    }
    setAddressModalOpen(true);
  };

  // Copiar CLABE al portapapeles
  const copyClabe = (clabe: string) => {
    navigator.clipboard.writeText(clabe);
    setSnackbar({ open: true, message: t('cd.snackbar.clabeCopied'), severity: 'success' });
  };

  // Cargar tarifas de referencia
  const loadPublicRates = useCallback(async () => {
    try {
      setRatesLoading(true);
      const res = await api.get('/public/rates');
      setPublicRates(res.data);
    } catch (err) {
      console.error('Error cargando tarifas:', err);
    } finally {
      setRatesLoading(false);
    }
  }, []);

  // Cargar tarifas cuando se selecciona el tab de cotizador
  useEffect(() => {
    if (activeTab === 1 && !publicRates) {
      loadPublicRates();
    }
  }, [activeTab, publicRates, loadPublicRates]);

  // Cargar tabla de tarifas marítimo (Generico + StartUp) la primera vez que se entra al cotizador
  useEffect(() => {
    if (activeTab !== 1 || maritimeTiers.length > 0) return;
    (async () => {
      try {
        const res = await api.get('/public/maritime-tiers');
        setMaritimeTiers(res.data?.tiers || []);
      } catch (err) {
        console.error('Error cargando tarifas marítimo:', err);
      }
    })();
  }, [activeTab, maritimeTiers.length]);

  // Calcular cotización usando la API
  const handleCalculateQuote = useCallback(async () => {
    if (!quoteService) {
      setSnackbar({ open: true, message: 'Selecciona un tipo de servicio', severity: 'warning' });
      return;
    }

    const largo = parseFloat(cbmLargo) || 0;
    const ancho = parseFloat(cbmAncho) || 0;
    const alto = parseFloat(cbmAlto) || 0;
    const peso = parseFloat(cbmPeso) || 0;
    const cantidad = parseInt(quoteCantidad) || 1;
    const cbmManual = parseFloat(quoteCbm) || 0;

    // Validaciones según servicio
    if (quoteService === 'pobox') {
      // PO Box requiere dimensiones
      if (largo <= 0 || ancho <= 0 || alto <= 0) {
        setSnackbar({ open: true, message: 'Ingresa las dimensiones del paquete (largo, ancho, alto)', severity: 'warning' });
        return;
      }
    } else if (quoteService === 'dhl') {
      // DHL requiere peso y dimensiones, máximo 50 kg
      if (largo <= 0 || ancho <= 0 || alto <= 0) {
        setSnackbar({ open: true, message: 'Ingresa las dimensiones del paquete (largo, ancho, alto)', severity: 'warning' });
        return;
      }
      if (peso <= 0) {
        setSnackbar({ open: true, message: 'Ingresa el peso del paquete en kg', severity: 'warning' });
        return;
      }
      if (peso > 50) {
        setSnackbar({ open: true, message: '⚠️ El peso excede 50 kg. Este embarque no puede enviarse por DHL. Te recomendamos usar el servicio Aéreo desde China.', severity: 'error' });
        return;
      }
    } else if (quoteService === 'maritimo') {
      if (quoteMaritimoMode === 'fcl_40') {
        if (cantidad <= 0) {
          setSnackbar({ open: true, message: 'Ingresa la cantidad de contenedores', severity: 'warning' });
          return;
        }
        if (!quoteRutaId) {
          setSnackbar({ open: true, message: 'Elige la ruta del contenedor', severity: 'warning' });
          return;
        }
        if (!quoteEstado) {
          setSnackbar({ open: true, message: 'Elige el estado a donde se entrega: el precio incluye el tramo nacional', severity: 'warning' });
          return;
        }
      } else {
        const hasDims = largo > 0 && ancho > 0 && alto > 0;
        const hasCbmManual = cbmManual > 0;
        const hasPeso = peso > 0;
        if (!hasCbmManual && !hasDims && !hasPeso) {
          setSnackbar({ open: true, message: 'Ingresa CBM, dimensiones o peso (kg) para cotizar marítimo', severity: 'warning' });
          return;
        }
      }
    } else if (quoteService === 'aereo') {
      // Aéreo: acepta peso solo, ó dimensiones (peso volumétrico)
      if (peso <= 0 && (largo <= 0 || ancho <= 0 || alto <= 0)) {
        setSnackbar({ open: true, message: 'Ingresa al menos el peso real (kg) o las dimensiones del paquete', severity: 'warning' });
        return;
      }
    } else if (largo <= 0 || ancho <= 0 || alto <= 0) {
      setSnackbar({ open: true, message: 'Ingresa las dimensiones del paquete', severity: 'warning' });
      return;
    }

    try {
      setQuoteLoading(true);
      const res = await api.post('/public/quote', {
        servicio: quoteService,
        largo,
        ancho,
        alto,
        peso,
        cbm: cbmManual > 0 ? cbmManual : undefined,
        cantidad,
        categoria: quoteService === 'aereo' ? 'G' : quoteService === 'dhl' ? 'STANDARD' : (quoteCategoria || undefined),
        subservicio:
          quoteService === 'aereo'
            ? quoteAirSubservice
            : quoteService === 'maritimo' && quoteMaritimoMode === 'fcl_40'
              ? 'fcl_40'
              : undefined,
        // Solo en contenedor dedicado. El backend usa el precio del mes de ESA
        // ruta y le suma la tarifa del estado; sin estos dos campos se queda
        // con el precio suelto de siempre.
        ...(quoteService === 'maritimo' && quoteMaritimoMode === 'fcl_40'
          ? { route_id: quoteRutaId, estado: quoteEstado }
          : {}),
      });
      setQuoteResult(res.data);
    } catch (err: unknown) {
      console.error('Error calculando cotización:', err);
      const errorMessage = err instanceof Error ? err.message : 'Error al calcular cotización';
      const axiosError = err as { response?: { data?: { error?: string } } };
      setSnackbar({ 
        open: true, 
        message: axiosError.response?.data?.error || errorMessage, 
        severity: 'error' 
      });
    } finally {
      setQuoteLoading(false);
    }
    // quoteRutaId y quoteEstado TIENEN que estar aquí. Sin ellos, este
    // useCallback se queda con los valores del primer render —ambos vacíos— y
    // nunca vuelve a verlos cambiar: la pantalla mostraba la ruta y el estado
    // ya elegidos, y al pulsar Calcular salía "Elige la ruta del contenedor".
    // El contenedor dedicado NO se podía cotizar desde el portal del cliente.
  }, [quoteService, cbmLargo, cbmAncho, cbmAlto, cbmPeso, quoteCantidad, quoteCategoria, quoteCbm, quoteAirSubservice, quoteMaritimoMode, quoteRutaId, quoteEstado]);

  // Reset cotizador al cambiar servicio
  const handleServiceChange = useCallback((service: string) => {
    setQuoteService(service);
    setQuoteResult(null);
    setCbmLargo('');
    setCbmAncho('');
    setCbmAlto('');
    setCbmPeso('');
    setQuoteCantidad('1');
    setQuoteValorUsd('');
    setQuoteCategoria('');
    setQuoteCbm('');
    setQuoteMaritimoMode('volumen');
    setQuoteAirSubservice('tdi_aereo');
  }, []);

  // Enviar solicitud de cotización formal
  const handleSubmitFormalQuote = useCallback(async () => {
    if (formalQuotePhotos.length === 0) {
      setSnackbar({ open: true, message: 'Adjunta al menos una foto del producto', severity: 'warning' });
      return;
    }
    if (!formalQuotePackingList) {
      setSnackbar({ open: true, message: 'Adjunta el packing list (PDF o Excel)', severity: 'warning' });
      return;
    }
    try {
      setFormalQuoteSubmitting(true);
      const fd = new FormData();
      fd.append('servicio', quoteService);
      if (quoteCategoria) fd.append('categoria', quoteCategoria);
      if (cbmLargo) fd.append('largo', cbmLargo);
      if (cbmAncho) fd.append('ancho', cbmAncho);
      if (cbmAlto) fd.append('alto', cbmAlto);
      if (cbmPeso) fd.append('peso', cbmPeso);
      if (quoteCantidad) fd.append('cantidad', quoteCantidad);
      if (quoteValorUsd) fd.append('valor_declarado_usd', quoteValorUsd);
      if (quoteResult?.cbm_cobrable) fd.append('cbm', String(quoteResult.cbm_cobrable));
      if (quoteResult?.precio_usd) fd.append('precio_usd', String(quoteResult.precio_usd));
      if (quoteResult?.precio_mxn) fd.append('precio_mxn', String(quoteResult.precio_mxn));
      if (quoteResult?.tipo_cambio) fd.append('tipo_cambio', String(quoteResult.tipo_cambio));
      if (quoteResult?.peso_cobrable) fd.append('peso_cobrable', String(quoteResult.peso_cobrable));
      if (quoteResult?.precio_por_kg) fd.append('precio_por_kg', String(quoteResult.precio_por_kg));
      if (quoteResult?.tiempo_estimado) fd.append('tiempo_estimado', String(quoteResult.tiempo_estimado));
      if (quoteResult?.subservicio) fd.append('subservicio', String(quoteResult.subservicio));
      if (quoteResult?.categoria && !quoteCategoria) fd.append('categoria', String(quoteResult.categoria));
      if (formalQuoteDesc) fd.append('descripcion_producto', formalQuoteDesc);
      if (formalQuoteNotes) fd.append('observaciones', formalQuoteNotes);
      for (const f of formalQuotePhotos) fd.append('photos', f);
      fd.append('packing_list', formalQuotePackingList);

      const res = await api.post('/support/quote-formal-request', fd, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setSnackbar({
        open: true,
        message: res.data?.message || `Solicitud enviada. Folio: ${res.data?.ticketFolio || ''}`,
        severity: 'success'
      });
      setFormalQuoteOpen(false);
      setFormalQuotePhotos([]);
      setFormalQuotePackingList(null);
      setFormalQuoteDesc('');
      setFormalQuoteNotes('');
    } catch (err: any) {
      const msg = err?.response?.data?.error || 'Error enviando solicitud';
      setSnackbar({ open: true, message: msg, severity: 'error' });
    } finally {
      setFormalQuoteSubmitting(false);
    }
  }, [quoteService, quoteCategoria, cbmLargo, cbmAncho, cbmAlto, cbmPeso, quoteCantidad, quoteResult, formalQuotePhotos, formalQuotePackingList, formalQuoteDesc, formalQuoteNotes]);

  const getStatusStep = (status: string, pkg?: PackageTracking): number => {
    const isMaritime = pkg && (pkg.servicio === 'SEA_CHN_MX' || pkg.servicio === 'FCL_CHN_MX' || pkg.shipment_type === 'maritime');
    if (isMaritime) {
      switch (status) {
        case 'received_origin':
        case 'received_china':
        case 'consolidated':
        case 'in_warehouse': return 0;
        case 'in_transit':
        case 'in_transit_sea':
        case 'docs_received':
        case 'procedure_requested':
        case 'cbp_signature_received': return 1;
        case 'arrived_port':
        case 'at_port': return 2;
        case 'in_transit_mx':
        case 'customs_cleared':
        case 'customs_mx':
        case 'in_customs': return 3;
        case 'in_transit_clientfinal':
        case 'out_for_delivery': return 4;
        case 'shipped':
        case 'shiped':
        case 'sent':
        case 'enviado':
        case 'delivered': return 5;
        default: return 0;
      }
    }

    const isChinaAir = pkg && (pkg.servicio === 'AIR_CHN_MX' || pkg.shipment_type === 'china_air');
    if (isChinaAir) {
      switch (status) {
        case 'pending':
        case 'received_origin':
        case 'received_china': return 0;
        case 'in_transit_transfer':
        case 'in_transit_loading':
        case 'in_transit_airport_wait':
        case 'in_transit':
        case 'in_transit_mx': return 1;
        case 'in_customs_gz':
        case 'in_customs':
        case 'at_customs':
        case 'customs': return 2;
        case 'customs_cleared':
        case 'received_cedis':
        case 'received_cdmx':
        case 'received_cdx':
        case 'received_mty':
        case 'at_cedis':
        case 'arrived_mexico':
        case 'processing': return 3;
        case 'out_for_delivery':
        case 'in_transit_mty':
        case 'ready_pickup':
        case 'dispatched':
        case 'shipped':
        case 'sent':
        case 'enviado': return 4;
        case 'delivered': return 5;
        default: return 0;
      }
    }

    const isPobox = pkg && (pkg.servicio === 'POBOX_USA' || pkg.shipment_type === 'air');
    if (isPobox) {
      const label = (pkg?.status_label || '').toLowerCase();
      switch (status) {
        case 'received':
          if (label.includes('mty')) return 2;
          return 0;
        case 'in_transit': return 1;
        case 'in_transit_mx': return 2;
        // "Recibido (MTY)" = paso 2. Faltaban los estados received_mty/cdmx/gdl/qro:
        // sin ellos, una guia con badge "RECIBIDO EN CEDIS MTY" caia al default y el
        // stepper se quedaba en el paso 1 (tarea 1273). received_cedis es el mismo
        // hito (recibido en cedis), antes mal puesto en 3/Procesando.
        case 'received_cedis':
        case 'received_mty':
        case 'received_cdmx':
        case 'received_gdl':
        case 'received_qro':
        case 'arrived_mexico':
        case 'at_cedis': return 2;
        case 'in_transit_mty': return 4;
        case 'processing': return 3;
        case 'customs':
        case 'at_customs': return 3;
        case 'out_for_delivery':
        case 'en_ruta_entrega': return 4;
        case 'ready_pickup':
        case 'shipped':
        case 'sent':
        case 'enviado':
        case 'delivered': return 5;
        default: return 0;
      }
    }

    switch (status) {
      case 'ordered': return 0;
      case 'in_transit': return 1;
      case 'customs': return 2;
      case 'in_warehouse': return 3;
      case 'ready_pickup': return 4;
      case 'delivered': return 5;
      default: return 1;
    }
  };

  const getServiceIcon = (servicio: string) => {
    switch (servicio) {
      case 'usa_pobox': return <PostOfficeIcon sx={{ color: BLUE }} />;
      case 'china_air': return <FlightIcon sx={{ color: ORANGE }} />;
      case 'china_sea': return <BoatIcon sx={{ color: '#00BCD4' }} />;
      default: return <ShippingIcon />;
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
  };

  // Formatear dirección personalizada con Suite del cliente
  const formatAddressForCopy = (address: WarehouseAddress, serviceType: string): string => {
    const clientName = userName || t('cd.address.yourNameUpper');
    const suite = boxId || 'S-XXX';
    
    if (serviceType === 'usa_pobox') {
      // PO Box USA - reemplazar placeholder con Suite
      const addressLine = address.address_line1.replace(/\(S-Numero de Cliente\)/gi, suite);
      // El teléfono de la bodega: las tiendas en línea de EU lo piden obligatorio
      // al capturar el destino y el cliente no tenía de dónde sacarlo (tarea 663).
      const tel = address.contact_phone ? `\nTel: ${address.contact_phone}` : '';
      return `${clientName}\n${addressLine}\n${address.city || ''}, ${address.state || ''} ${address.zip_code || ''}\nUSA${tel}`;
    } else if (serviceType === 'china_air' || serviceType === 'china_sea' || serviceType === 'tdi_express') {
      // China - incluir Shipping Mark
      return `${address.address_line1}\n${address.address_line2 || ''}\n📦 Shipping Mark / 唛头: ${suite}\n${t('cd.address.contact')}: ${address.contact_name || ''}\nTel: ${address.contact_phone || ''}`;
    } else {
      // DHL Monterrey
      return `${address.address_line1}\n${address.city || ''}, ${address.state || ''} ${address.zip_code || ''}\nMéxico\n📦 ${t('cd.address.onBehalfOf')}: ${clientName} (${suite})`;
    }
  };

  // Mostrar dirección formateada en pantalla
  const renderFormattedAddress = (address: WarehouseAddress, serviceType: string): React.ReactNode => {
    const clientName = userName || t('cd.address.yourNameUpper');
    const suite = boxId || 'S-XXX';
    
    if (serviceType === 'usa_pobox') {
      const addressLine = address.address_line1.replace(/\(S-Numero de Cliente\)/gi, suite);
      return (
        <>
          <strong>{clientName}</strong><br />
          {addressLine}<br />
          {address.city}, {address.state} {address.zip_code}<br />
          <span style={{ color: '#90CAF9' }}>USA</span>
          {address.contact_phone && <><br />📞 {address.contact_phone}</>}
        </>
      );
    } else if (serviceType === 'china_air' || serviceType === 'china_sea' || serviceType === 'tdi_express') {
      return (
        <>
          {address.address_line1}<br />
          {address.address_line2 && <>{address.address_line2}<br /></>}
          <strong style={{ color: '#FFD54F' }}>📦 Shipping Mark: {suite}</strong><br />
          👤 {address.contact_name || t('cd.address.contact')}<br />
          📞 {address.contact_phone || t('cd.address.viewPhone')}
        </>
      );
    } else {
      return (
        <>
          {address.address_line1}<br />
          {address.city}, {address.state} {address.zip_code}<br />
          México<br />
          <strong style={{ color: '#FFD54F' }}>📦 {clientName} ({suite})</strong>
        </>
      );
    }
  };

  const formatCurrency = (amount: number, currency = 'MXN') => {
    // Si el cliente no ha verificado WhatsApp, ocultamos los costos.
    if (!isPhoneVerified) {
      return '🔒 Verifica WhatsApp';
    }
    return new Intl.NumberFormat('es-MX', {
      style: 'currency',
      currency: currency,
    }).format(amount);
  };

  // Helper: tabs (Órdenes / Historial) + tabla de órdenes de pago.
  // Se usa INLINE en Mi Monedero y también dentro del modal de Cuentas por Pagar.
  const renderPaymentOrdersTabs = () => (
    <>
      <Box sx={{ display: 'flex', borderBottom: '2px solid #eee', mt: 1 }}>
        <Box
          onClick={() => setPaymentOrderTab('active')}
          sx={{ px: 3, py: 1.5, cursor: 'pointer', fontWeight: 'bold', fontSize: 14, color: paymentOrderTab === 'active' ? '#FF6B00' : '#999', borderBottom: paymentOrderTab === 'active' ? '3px solid #FF6B00' : '3px solid transparent', transition: 'all 0.2s' }}
        >📋 Órdenes de Pago</Box>
        <Box
          onClick={() => setPaymentOrderTab('history')}
          sx={{ px: 3, py: 1.5, cursor: 'pointer', fontWeight: 'bold', fontSize: 14, color: paymentOrderTab === 'history' ? '#2E7D32' : '#999', borderBottom: paymentOrderTab === 'history' ? '3px solid #2E7D32' : '3px solid transparent', transition: 'all 0.2s' }}
        >✅ Historial</Box>
      </Box>

      <Box sx={{ minHeight: 200 }}>
        {loadingPaymentOrders ? (
          <Box sx={{ textAlign: 'center', py: 6 }}>
            <CircularProgress size={40} sx={{ color: ORANGE }} />
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>Cargando órdenes...</Typography>
          </Box>
        ) : paymentOrders.length === 0 ? (
          <Box sx={{ textAlign: 'center', py: 6 }}>
            <ReceiptIcon sx={{ fontSize: 60, color: '#CCC', mb: 2 }} />
            <Typography variant="h6" color="text.secondary" fontWeight="bold">Sin órdenes de pago</Typography>
            <Typography variant="body2" color="text.secondary">No se han generado órdenes de pago aún</Typography>
          </Box>
        ) : (
          <Box sx={{ overflowX: 'auto' }}>
          <Table size="small">
            <TableHead>
              <TableRow sx={{ bgcolor: '#f8f8f8' }}>
                <TableCell align="center"><strong>Referencia</strong></TableCell>
                <TableCell align="center"><strong>Monto</strong></TableCell>
                <TableCell align="center"><strong>Estado</strong></TableCell>
                <TableCell align="center"><strong>Fecha</strong></TableCell>
                <TableCell align="center"><strong>Acciones</strong></TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {paymentOrders.filter((o: any) => {
                const completedStatuses = ['completed', 'paid'];
                const isCompleted = completedStatuses.includes(o.status);
                // 💳 Crédito NO liquidado permanece en "Órdenes de Pago" (activas)
                //    hasta que se pague; entonces pasa a Historial.
                const isUnsettledCredit = String(o.payment_method || '').toLowerCase() === 'credit' && !o.credit_settled;
                if (paymentOrderTab === 'history') return isCompleted && !isUnsettledCredit;
                return !isCompleted || isUnsettledCredit;
              }).map((order: any) => {
                const statusMap: Record<string, { color: string; label: string }> = {
                  pending_payment: { color: '#E65100', label: '⏳ Pendiente' },
                  completed: { color: '#2E7D32', label: '✅ Pagado' },
                  paid: { color: '#2E7D32', label: '✅ Pagado' },
                  vouchers_submitted: { color: '#1565C0', label: '� Procesando' },
                  vouchers_partial: { color: '#F57C00', label: '🔄 Procesando' },
                  failed: { color: '#C62828', label: '❌ Fallido' },
                  expired: { color: '#757575', label: '⏰ Expirado' },
                  pending: { color: '#E65100', label: '⏳ Pendiente' },
                };
                let st = statusMap[order.status] || statusMap.pending_payment;
                // Pago parcial: se dice CUÁNTO falta, no solo que está incompleto.
                if (order.status === 'vouchers_partial') {
                  const falta = Number(order.saldo_pendiente ?? 0);
                  if (falta > 0) {
                    st = { ...st, label: `⚠️ Faltan $${falta.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` };
                  }
                }
                const isCreditPay = String(order.payment_method || '').toLowerCase() === 'credit';
                const isUnsettledCredit = isCreditPay && !order.credit_settled;
                const isSettledCredit = isCreditPay && !!order.credit_settled;
                if (['completed', 'paid'].includes(order.status)) {
                  if (isUnsettledCredit) st = { color: '#AD1457', label: '💳 Crédito' };
                  else if (isSettledCredit) st = { color: '#2E7D32', label: '💳 Crédito Pagado' };
                }
                return (
                  <Fragment key={order.id}>
                  <TableRow hover sx={{ cursor: 'pointer' }} onClick={() => setExpandedOrderId(expandedOrderId === order.id ? null : order.id)}>
                    <TableCell>
                      <Typography variant="body2" fontWeight="bold">{order.payment_reference}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        📦 {Array.isArray(order.packages) ? order.packages.length : Array.isArray(order.package_ids) ? order.package_ids.length : 0} paquete(s) {expandedOrderId === order.id ? '▴' : '▾'}
                      </Typography>
                    </TableCell>
                    <TableCell align="right">
                      <Typography variant="body2" fontWeight="bold" sx={{ color: ORANGE }}>
                        {formatCurrency(Number(order.amount) || 0)} {order.currency}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Chip label={st.label} size="small" sx={{ bgcolor: st.color + '15', color: st.color, fontWeight: 'bold', fontSize: '0.7rem' }} />
                    </TableCell>
                    <TableCell>
                      <Typography variant="caption">
                        {new Date(order.created_at).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' })}
                      </Typography>
                      {order.paid_at && (
                        <Typography variant="caption" display="block" sx={{ color: isUnsettledCredit ? '#AD1457' : '#2E7D32' }}>
                          {isUnsettledCredit ? 'A crédito' : isSettledCredit ? 'Crédito pagado' : 'Pagado'}: {new Date(order.paid_at).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell align="center" onClick={(e: any) => e.stopPropagation()}>
                      <Box sx={{ display: 'flex', gap: 0.25, justifyContent: 'center' }}>
                        <Tooltip title="Descargar PDF" arrow>
                          <IconButton
                            size="small"
                            sx={{ color: ORANGE, '&:hover': { bgcolor: 'rgba(255,107,0,0.08)' } }}
                            onClick={() => downloadPaymentOrderPdf(order)}
                          ><DownloadIcon fontSize="small" /></IconButton>
                        </Tooltip>
                        {/* El botón solo salía en órdenes a crédito, así que una
                            orden por transferencia con pago parcial no tenía cómo
                            subir el segundo comprobante: había que entrar a
                            "Pagar" y buscarlo dentro del diálogo. */}
                        {paymentOrderTab === 'active' && (isUnsettledCredit || order.status === 'vouchers_partial') && (
                          <Tooltip title={order.status === 'vouchers_partial' ? 'Subir comprobante del saldo pendiente' : 'Subir comprobante de pago'} arrow>
                            <IconButton
                              size="small"
                              sx={{ color: '#6A1B9A', '&:hover': { bgcolor: 'rgba(106,27,154,0.08)' } }}
                              onClick={() => openVoucherForOrder(order)}
                            ><AttachFileIcon fontSize="small" /></IconButton>
                          </Tooltip>
                        )}
                        {paymentOrderTab === 'active' && !isCreditPay && (
                          <Tooltip title="Pagar" arrow>
                            <IconButton
                              size="small"
                              sx={{ color: ORANGE, '&:hover': { bgcolor: 'rgba(255,107,0,0.08)' } }}
                              onClick={() => {
                                setPaymentInstructionsDialog({
                                  open: true,
                                  reference: order.payment_reference,
                                  // Si ya abonó, se pide lo que FALTA. Antes mostraba
                                  // el total y el cliente creía que le cobraban de nuevo.
                                  amount: order.status === 'vouchers_partial' && Number(order.saldo_pendiente) > 0
                                    ? Number(order.saldo_pendiente)
                                    : Number(order.amount),
                                  currency: order.currency || 'MXN',
                                  expiresAt: '',
                                  bankInfo: order.bank_info || { banco: '', clabe: '', cuenta: '', beneficiario: '', concepto: order.payment_reference },
                                  branchInfo: order.branch_info || { nombre: 'CEDIS Monterrey', direccion: 'Av. Industrial #123', telefono: '81 1234 5678', horario: 'L-V 9-18' },
                                });
                              }}
                            ><MoneyIcon fontSize="small" /></IconButton>
                          </Tooltip>
                        )}
                        {paymentOrderTab === 'active' && !isCreditPay && (
                          <Tooltip title="Cancelar Orden" arrow>
                            <IconButton
                              size="small"
                              sx={{ color: '#C62828', '&:hover': { bgcolor: 'rgba(198,40,40,0.08)' } }}
                              onClick={() => cancelPaymentOrder(order.id, order.payment_reference)}
                            ><DeleteIcon fontSize="small" /></IconButton>
                          </Tooltip>
                        )}
                      </Box>
                    </TableCell>
                  </TableRow>
                  {expandedOrderId === order.id && Array.isArray(order.packages) && order.packages.length > 0 && (
                    <TableRow>
                      <TableCell colSpan={5} sx={{ bgcolor: '#fafafa', py: 0, px: 2 }}>
                        <Table size="small">
                          <TableBody>
                            {order.packages.map((pkg: any) => (
                              <TableRow key={pkg.id} sx={{ '&:last-child td': { borderBottom: 0 } }}>
                                <TableCell sx={{ py: 0.5 }}>
                                  <Typography variant="body2" fontWeight="bold">{pkg.tracking_internal}</Typography>
                                  <Typography variant="caption" color="text.secondary">
                                    {pkg.descripcion || ''}{pkg.weight ? ` · ${Number(pkg.weight).toFixed(1)} kg` : ''}
                                  </Typography>
                                </TableCell>
                                <TableCell sx={{ py: 0.5 }}>
                                  {pkg.national_carrier && (
                                    <Typography variant="caption">🚚 {getCarrierDisplayName(pkg.national_carrier, pkg)}</Typography>
                                  )}
                                </TableCell>
                                <TableCell align="right" sx={{ py: 0.5 }}>
                                  <Typography variant="body2" fontWeight="bold" sx={{ color: ORANGE }}>
                                    {formatCurrency(Number(pkg.saldo_pendiente || pkg.assigned_cost_mxn || 0))}
                                  </Typography>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </TableCell>
                    </TableRow>
                  )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
          </Box>
        )}
        {!loadingPaymentOrders && paymentOrderTab === 'history' && paymentOrders.filter((o: any) => ['completed', 'paid'].includes(o.status)).length === 0 && (
          <Box sx={{ textAlign: 'center', py: 6 }}>
            <Typography sx={{ fontSize: 50, mb: 1 }}>📋</Typography>
            <Typography variant="h6" color="text.secondary" fontWeight="bold">Sin pagos completados</Typography>
            <Typography variant="body2" color="text.secondary">Los pagos aprobados aparecerán aquí</Typography>
          </Box>
        )}
      </Box>
    </>
  );

  if (loading) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" minHeight="400px">
        <CircularProgress sx={{ color: ORANGE }} />
      </Box>
    );
  }

  // 🔐 Pago a Proveedor Externo - página dedicada con transición
  if (showExternalProviderPage) {
    return <ExternalProviderPage onBack={() => setShowExternalProviderPage(false)} isAuthenticated={true} />;
  }

  return (
    <Box sx={{ 
      p: { xs: 1.5, md: 4 }, 
      bgcolor: '#f5f5f5', 
      minHeight: 'calc(100vh - 64px)',
      pb: isMobile ? 10 : 4, // Space for bottom nav
      overflowX: 'hidden',
      maxWidth: '100vw',
    }}>
      {/* Banner de verificación de WhatsApp pendiente */}
      <PhoneVerificationBanner user={currentUser} onVerified={() => window.location.reload()} />
      {/* Header de Bienvenida - Mobile optimized */}
      <Paper 
        sx={{ 
          mb: isMobile ? 2 : 3, 
          borderRadius: isMobile ? 2 : 3,
          overflow: 'hidden',
          boxShadow: isMobile ? '0 2px 8px rgba(0,0,0,0.1)' : '0 4px 20px rgba(0,0,0,0.12)',
        }}
      >
        <Box sx={{ 
          p: { xs: 2, md: 3 }, 
          background: 'linear-gradient(135deg, #111111 0%, #1a1a1a 40%, #222222 100%)',
          color: 'white',
          position: 'relative',
          borderBottom: `3px solid ${ORANGE}`,
          '&::before': {
            content: '""',
            position: 'absolute',
            top: 0,
            right: 0,
            width: '40%',
            height: '100%',
            background: `linear-gradient(135deg, transparent 0%, rgba(240,90,40,0.06) 100%)`,
            pointerEvents: 'none',
          },
        }}>
          {isMobile ? (
            /* Mobile Header - Compact */
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', position: 'relative', zIndex: 1 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                <Box sx={{ 
                  width: 40, 
                  height: 40, 
                  borderRadius: '12px', 
                  background: `linear-gradient(135deg, ${ORANGE}, #ff7043)`,
                  display: 'flex', 
                  alignItems: 'center', 
                  justifyContent: 'center',
                  boxShadow: '0 3px 10px rgba(240,90,40,0.3)',
                }}>
                  <PersonIcon sx={{ fontSize: 22, color: 'white' }} />
                </Box>
                <Box>
                  <Typography variant="subtitle1" sx={{ fontWeight: 700, lineHeight: 1.2, color: 'white' }}>
                    {t('cd.header.welcome')} {userName?.split(' ')[0]}
                  </Typography>
                  <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.5)', fontWeight: 400 }}>
                    {t('cd.header.portal')}
                  </Typography>
                </Box>
              </Box>
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, alignItems: 'flex-end' }}>
                {/* Casillero */}
                <Box sx={{ 
                  px: 1.5, 
                  py: 0.5, 
                  bgcolor: 'rgba(255,255,255,0.08)', 
                  borderRadius: 1.5, 
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1,
                  cursor: 'pointer',
                }}
                onClick={() => setActiveTab(4)}
                >
                  <QrCodeIcon sx={{ fontSize: 14, color: ORANGE }} />
                  <Typography variant="caption" sx={{ fontWeight: 700, color: 'white' }}>
                    {stats?.casillero || boxId}
                  </Typography>
                  <ChevronRightIcon sx={{ fontSize: 14, color: 'rgba(255,255,255,0.5)' }} />
                </Box>
                {/* Código de referido */}
                <Box sx={{ 
                  px: 1.5, 
                  py: 0.5, 
                  bgcolor: 'rgba(240,90,40,0.15)', 
                  borderRadius: 1.5, 
                  border: '1px dashed rgba(240,90,40,0.5)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.8,
                }}>
                  <Typography variant="caption" sx={{ fontWeight: 700, color: ORANGE, fontFamily: 'monospace', letterSpacing: 1 }}>
                    {referralCode || '---'}
                  </Typography>
                  <IconButton 
                    size="small" 
                    sx={{ color: ORANGE, p: 0.2 }} 
                    onClick={() => {
                      if (referralCode) {
                        navigator.clipboard.writeText(referralCode);
                        setSnackbar({ open: true, message: '✅ Código copiado', severity: 'success' });
                      }
                    }}
                  >
                    <CopyIcon sx={{ fontSize: 12 }} />
                  </IconButton>
                  <IconButton 
                    size="small" 
                    sx={{ color: '#25D366', p: 0.2 }} 
                    onClick={() => {
                      const baseUrl = window.location.origin;
                      const shareUrl = `${baseUrl}/?ref=${encodeURIComponent(referralCode)}`;
                      const msg = `🎁 ¡Te invito a EntregaX! Regístrate con mi código *${referralCode}* para que yo gane *$500 MXN* de saldo cuando hagas tu primer envío.\n\n📦 Los mejores precios en envíos desde USA, China y más.\n\n👉 ${shareUrl}`;
                      window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
                    }}
                    disabled={!referralCode}
                  >
                    <Box component="img" src="https://upload.wikimedia.org/wikipedia/commons/6/6b/WhatsApp.svg" sx={{ width: 12, height: 12 }} />
                  </IconButton>
                </Box>
              </Box>
            </Box>
          ) : (
            /* Desktop Header */
            <Grid container spacing={2} alignItems="center" sx={{ position: 'relative', zIndex: 1 }}>
              <Grid size={{ xs: 12, md: 7 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                  <Box sx={{ 
                    width: 50, 
                    height: 50, 
                    borderRadius: '14px', 
                    background: `linear-gradient(135deg, ${ORANGE}, #ff7043)`,
                    display: 'flex', 
                    alignItems: 'center', 
                    justifyContent: 'center',
                    boxShadow: '0 4px 14px rgba(240,90,40,0.35)',
                    flexShrink: 0,
                  }}>
                    <PersonIcon sx={{ fontSize: 28, color: 'white' }} />
                  </Box>
                  <Box>
                    <Typography variant="h5" sx={{ fontWeight: 700, letterSpacing: '-0.3px', lineHeight: 1.2, color: 'white' }}>
                      {t('cd.header.welcome')} {userName}
                    </Typography>
                    <Typography variant="body2" sx={{ color: 'rgba(255,255,255,0.45)', mt: 0.3, fontWeight: 400 }}>
                      {t('cd.header.portal')}
                    </Typography>
                  </Box>
                </Box>
              </Grid>
              <Grid size={{ xs: 12, md: 5 }}>
                <Box sx={{ display: 'flex', gap: 1.5 }}>
                  {/* Casillero */}
                  <Box 
                    onClick={() => setActiveTab(4)}
                    sx={{ 
                      flex: 1,
                      p: 1.5, 
                      bgcolor: 'rgba(255,255,255,0.05)', 
                      borderRadius: 2, 
                      border: '1px solid rgba(255,255,255,0.08)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 1.5,
                      cursor: 'pointer',
                      transition: 'all 0.2s',
                      '&:hover': { bgcolor: 'rgba(255,255,255,0.08)', borderColor: ORANGE },
                    }}
                  >
                    <Box sx={{ 
                      width: 36, 
                      height: 36, 
                      borderRadius: '10px', 
                      bgcolor: 'rgba(240,90,40,0.12)',
                      display: 'flex', 
                      alignItems: 'center', 
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}>
                      <QrCodeIcon sx={{ fontSize: 20, color: ORANGE }} />
                    </Box>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.4)', fontWeight: 500, fontSize: '0.62rem', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                        {t('cd.header.suiteLabel')}
                      </Typography>
                      <Typography variant="body1" sx={{ fontWeight: 700, letterSpacing: '1px', lineHeight: 1.2, color: 'white' }}>
                        {stats?.casillero || boxId}
                      </Typography>
                    </Box>
                    <ChevronRightIcon sx={{ fontSize: 18, color: 'rgba(255,255,255,0.3)' }} />
                  </Box>
                  {/* Código de referido */}
                  <Box sx={{ 
                    flex: 1,
                    p: 1.5, 
                    bgcolor: 'rgba(255,255,255,0.05)', 
                    borderRadius: 2, 
                    border: '1px solid rgba(255,255,255,0.08)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 1.5,
                  }}>
                    <Box sx={{ 
                      width: 36, 
                      height: 36, 
                      borderRadius: '10px', 
                      bgcolor: 'rgba(240,90,40,0.12)',
                      display: 'flex', 
                      alignItems: 'center', 
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}>
                      <GiftIcon sx={{ fontSize: 20, color: ORANGE }} />
                    </Box>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.4)', fontWeight: 500, fontSize: '0.62rem', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                        Tu código de referido
                      </Typography>
                      <Typography variant="body1" sx={{ fontWeight: 700, letterSpacing: '1px', lineHeight: 1.2, color: 'white' }}>
                        {referralCode || '---'}
                      </Typography>
                    </Box>
                    <Tooltip title="Copiar código">
                      <IconButton 
                        size="small" 
                        sx={{ 
                          color: 'rgba(255,255,255,0.4)', 
                          '&:hover': { color: ORANGE },
                        }} 
                        onClick={() => {
                          if (referralCode) {
                            navigator.clipboard.writeText(referralCode);
                            setSnackbar({ open: true, message: '✅ Código copiado', severity: 'success' });
                          }
                        }}
                      >
                        <CopyIcon sx={{ fontSize: 14 }} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip title="Compartir por WhatsApp">
                      <IconButton 
                        size="small" 
                        sx={{ 
                          color: '#25D366', 
                          '&:hover': { bgcolor: 'rgba(37,211,102,0.15)' },
                        }} 
                        onClick={() => {
                          const baseUrl = window.location.origin;
                          const shareUrl = `${baseUrl}/?ref=${encodeURIComponent(referralCode)}`;
                          const msg = `🎁 ¡Te invito a EntregaX! Regístrate con mi código *${referralCode}* para que yo gane *$500 MXN* de saldo cuando hagas tu primer envío.\n\n📦 Los mejores precios en envíos desde USA, China y más.\n\n👉 ${shareUrl}`;
                          window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
                        }}
                        disabled={!referralCode}
                      >
                        <Box component="img" src="https://upload.wikimedia.org/wikipedia/commons/6/6b/WhatsApp.svg" sx={{ width: 14, height: 14 }} />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Box>
              </Grid>
            </Grid>
          )}
        </Box>
      </Paper>

      {/* Carrusel de Promociones/Slides - Efecto 3D Cards */}
      {carouselSlides.length > 0 && (
        <Box sx={{ mb: 3, position: 'relative' }}>
          {/* Container del carrusel con overflow visible para ver tarjetas laterales */}
          <Box sx={{ 
            overflow: 'hidden', 
            py: 2,
            px: { xs: 0, md: 4 },
          }}>
            <Box 
              sx={{ 
                display: 'flex', 
                alignItems: 'center',
                justifyContent: 'center',
                gap: { xs: 1, md: 2 },
                transition: 'all 0.5s cubic-bezier(0.4, 0, 0.2, 1)',
              }}
            >
              {carouselSlides.map((slide, index) => {
                const hasImage = slide.imageUrl || slide.image_url;
                const ctaUrl = slide.ctaUrl || slide.cta_url;
                const isActive = index === currentSlide;
                const isPrev = index === (currentSlide - 1 + carouselSlides.length) % carouselSlides.length;
                const isNext = index === (currentSlide + 1) % carouselSlides.length;
                // En mobile solo se muestra la tarjeta activa para evitar overflow
                const isVisible = isMobile ? isActive : (isActive || isPrev || isNext);
                
                const handleSlideClick = () => {
                  if (isActive && ctaUrl) {
                    if (ctaUrl.startsWith('http')) {
                      window.open(ctaUrl, '_blank');
                    } else {
                      window.location.href = ctaUrl;
                    }
                  } else if (!isActive) {
                    setCurrentSlide(index);
                  }
                };
                
                // Calcular posición y escala
                let translateX = 0;
                let scale = 0.75;
                let opacity = 0;
                let zIndex = 0;
                
                if (isActive) {
                  translateX = 0;
                  scale = 1;
                  opacity = 1;
                  zIndex = 10;
                } else if (!isMobile && isPrev) {
                  translateX = -85;
                  scale = 0.8;
                  opacity = 0.6;
                  zIndex = 5;
                } else if (!isMobile && isNext) {
                  translateX = 85;
                  scale = 0.8;
                  opacity = 0.6;
                  zIndex = 5;
                }
                
                if (!isVisible) return null;
                
                return (
                  <Box 
                    key={slide.id}
                    onClick={handleSlideClick}
                    sx={{ 
                      position: isActive ? 'relative' : 'absolute',
                      width: { xs: '100%', sm: '75%', md: '65%' },
                      maxWidth: 800,
                      cursor: 'pointer',
                      transition: 'all 0.5s cubic-bezier(0.4, 0, 0.2, 1)',
                      transform: `translateX(${translateX}%) scale(${scale})`,
                      opacity,
                      zIndex,
                      filter: isActive ? 'none' : 'brightness(0.7)',
                      '&:hover': {
                        transform: isActive 
                          ? `translateX(${translateX}%) scale(1.02)` 
                          : `translateX(${translateX}%) scale(${scale + 0.03})`,
                        filter: isActive ? 'none' : 'brightness(0.8)',
                      },
                    }}
                  >
                    <Box
                      sx={{
                        borderRadius: 3,
                        overflow: 'hidden',
                        boxShadow: isActive 
                          ? '0 20px 60px rgba(0,0,0,0.3)' 
                          : '0 10px 30px rgba(0,0,0,0.2)',
                        transition: 'box-shadow 0.3s ease',
                      }}
                    >
                      {hasImage ? (
                        /* Si hay imagen, mostrar imagen */
                        <Box
                          component="img"
                          src={slide.imageUrl || slide.image_url}
                          alt={slide.title || 'Promoción'}
                          sx={{
                            width: '100%',
                            height: { xs: 180, sm: 220, md: 280 },
                            objectFit: 'cover',
                            display: 'block',
                          }}
                        />
                      ) : (
                        /* Si NO hay imagen, mostrar contenido con gradiente */
                        <Box
                          sx={{
                            width: '100%',
                            height: { xs: 180, sm: 220, md: 280 },
                            background: slide.gradientColors?.length 
                              ? `linear-gradient(135deg, ${slide.gradientColors[0]}CC 0%, ${slide.gradientColors[1] || slide.gradientColors[0]}99 100%)`
                              : `linear-gradient(135deg, ${ORANGE} 0%, #E64A19 100%)`,
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'center',
                            p: 3,
                          }}
                        >
                          {slide.badge && (
                            <Chip 
                              label={slide.badge} 
                              size="small" 
                              sx={{ 
                                bgcolor: 'rgba(255,255,255,0.25)', 
                                color: 'white', 
                                fontWeight: 600, 
                                fontSize: '0.7rem', 
                                height: 22,
                                mb: 1,
                                alignSelf: 'flex-start',
                              }} 
                            />
                          )}
                          <Typography variant="h5" fontWeight="bold" sx={{ color: 'white', mb: 0.5, textShadow: '0 2px 4px rgba(0,0,0,0.3)' }}>
                            {slide.title}
                          </Typography>
                          <Typography variant="body1" sx={{ color: 'white', opacity: 0.95, mb: 2, textShadow: '0 1px 2px rgba(0,0,0,0.3)' }}>
                            {slide.subtitle}
                          </Typography>
                          {(slide.ctaText || slide.cta_text) && (
                            <Button 
                              size="small" 
                              variant="contained"
                              sx={{ 
                                bgcolor: 'rgba(255,255,255,0.25)', 
                                color: 'white',
                                textTransform: 'none',
                                fontWeight: 600,
                                backdropFilter: 'blur(4px)',
                                alignSelf: 'flex-start',
                                '&:hover': { bgcolor: 'rgba(255,255,255,0.4)' },
                              }}
                            >
                              {slide.ctaText || slide.cta_text}
                            </Button>
                          )}
                        </Box>
                      )}
                    </Box>
                  </Box>
                );
              })}
            </Box>
          </Box>
          
          {/* Botones de navegación */}
          {carouselSlides.length > 1 && (
            <>
              <IconButton
                onClick={() => setCurrentSlide((currentSlide - 1 + carouselSlides.length) % carouselSlides.length)}
                sx={{
                  position: 'absolute',
                  left: { xs: 0, md: 8 },
                  top: '50%',
                  transform: 'translateY(-50%)',
                  bgcolor: 'rgba(255,255,255,0.9)',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
                  zIndex: 20,
                  '&:hover': { bgcolor: 'white' },
                }}
              >
                <CloseIcon sx={{ transform: 'rotate(45deg)' }} />
              </IconButton>
              <IconButton
                onClick={() => setCurrentSlide((currentSlide + 1) % carouselSlides.length)}
                sx={{
                  position: 'absolute',
                  right: { xs: 0, md: 8 },
                  top: '50%',
                  transform: 'translateY(-50%)',
                  bgcolor: 'rgba(255,255,255,0.9)',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
                  zIndex: 20,
                  '&:hover': { bgcolor: 'white' },
                }}
              >
                <CloseIcon sx={{ transform: 'rotate(-135deg)' }} />
              </IconButton>
            </>
          )}
          
          {/* Indicadores de posición */}
          {carouselSlides.length > 1 && (
            <Box sx={{ 
              display: 'flex', 
              justifyContent: 'center', 
              gap: 1, 
              mt: 2,
            }}>
              {carouselSlides.map((_, index) => (
                <Box
                  key={index}
                  onClick={() => setCurrentSlide(index)}
                  sx={{
                    width: currentSlide === index ? 24 : 8,
                    height: 8,
                    borderRadius: 4,
                    bgcolor: currentSlide === index ? ORANGE : 'grey.300',
                    cursor: 'pointer',
                    transition: 'all 0.3s ease',
                    '&:hover': { bgcolor: currentSlide === index ? ORANGE : 'grey.400' },
                  }}
                />
              ))}
            </Box>
          )}
        </Box>
      )}

      {/* Tabs de navegación - Desktop only */}
      {!isMobile && (
        <Paper sx={{ borderRadius: 3, overflow: 'hidden' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 1, borderBottom: 1, borderColor: 'divider' }}>
            <Tabs 
              value={(() => {
                // Mapear activeTab a índice de Tab visual
                // activeTab: 0=Envíos, 1=Cotizador, 2=MiCuenta, 3=Facturas, 4=Direcciones, 7=Tickets
                // Tabs: 0=Envíos, 1=Cotizador, 2=MiCuenta, 3=Facturas, 4=Direcciones, 5=Tickets, 6=Cuentas por Pagar
                const reverseMapping: {[key: number]: number} = {
                  0: 0,  // Envíos → Envíos
                  1: 1,  // Cotizador → Cotizador
                  2: 2,  // Mi Cuenta → Mi Cuenta
                  3: 3,  // Facturas → Facturas
                  4: 4,  // Direcciones → Direcciones
                  7: 5,  // Mis Tickets → Tickets
                };
                return reverseMapping[activeTab] ?? 0;
              })()}
              onChange={(_, v) => {
                // Tab 6 es "Mis Cuentas por Pagar" - abrir modal sin cambiar tab activa
                if (v === 6) {
                  setShowPendingPayments(true);
                  loadPaymentOrders();
                  return;
                }
                // Ajustar índice para los demás tabs
                const tabMapping: {[key: number]: number} = {
                  0: 0,  // Mis Envíos
                  1: 1,  // Cotizador
                  2: 2,  // Mi Cuenta
                  3: 3,  // Facturas
                  4: 4,  // Direcciones
                  5: 7,  // Mis Tickets
                };
                setActiveTab(tabMapping[v] ?? 0);
              }}
              variant="scrollable"
              scrollButtons="auto"
              sx={{ 
                flex: 1,
                minWidth: 0,
                '& .MuiTab-root': { fontWeight: 600 },
                '& .Mui-selected': { color: ORANGE },
                '& .MuiTabs-indicator': { bgcolor: ORANGE },
              }}
            >
              <Tab icon={<ShippingIcon />} label={t('cd.tabs.shipments')} iconPosition="start" />
              <Tab icon={<CalculateIcon />} label={t('cd.tabs.quoter')} iconPosition="start" />
              <Tab icon={<WalletIcon />} label="Mi Cuenta" iconPosition="start" />
              <Tab icon={<ReceiptIcon />} label={t('cd.tabs.invoices')} iconPosition="start" />
              <Tab icon={<HomeIcon />} label="Direcciones de Envío" iconPosition="start" />
              <Tab icon={<TicketIcon />} label="Mis Tickets" iconPosition="start" />
              <Tab
                icon={<WalletIcon />}
                label="Mis Cuentas por Pagar"
                iconPosition="start"
              />
            </Tabs>

{/* Tarifas de referencia (todos) + TC/botón X-Pay (solo con asesor asignado) */}
<Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
            {refRates && (
              <Box sx={{ display: 'flex', flexDirection: 'column', lineHeight: 1, alignItems: 'flex-end' }}>
                <Typography variant="caption" sx={{ color: 'text.secondary', fontSize: '0.55rem', textTransform: 'uppercase', letterSpacing: 0.3 }}>
                  🚢 Marítimo
                </Typography>
                <Typography variant="body2" sx={{ fontWeight: 800, color: '#0F172A', whiteSpace: 'nowrap', lineHeight: 1.1, fontSize: '0.82rem' }}>
                  ${refRates.maritimo.toFixed(0)}/m³
                </Typography>
              </Box>
            )}
            {refRates && (
              <Box sx={{ display: 'flex', flexDirection: 'column', lineHeight: 1, alignItems: 'flex-end' }}>
                <Typography variant="caption" sx={{ color: 'text.secondary', fontSize: '0.55rem', textTransform: 'uppercase', letterSpacing: 0.3 }}>
                  ✈️ Aéreo
                </Typography>
                <Typography variant="body2" sx={{ fontWeight: 800, color: '#0F172A', whiteSpace: 'nowrap', lineHeight: 1.1, fontSize: '0.82rem' }}>
                  ${refRates.aereo.toFixed(2)}/kg
                </Typography>
              </Box>
            )}
            {!!advisorInfo && xpayInfo && (
              <Box sx={{ display: 'flex', flexDirection: 'column', lineHeight: 1, alignItems: 'flex-end' }}>
                <Typography variant="caption" sx={{ color: 'text.secondary', fontSize: '0.55rem', textTransform: 'uppercase', letterSpacing: 0.3 }}>
                  TC X-Pay
                </Typography>
                <Typography variant="body2" sx={{ fontWeight: 800, color: ORANGE, whiteSpace: 'nowrap', lineHeight: 1.1, fontSize: '0.82rem' }}>
                  ${xpayInfo.tc.toFixed(2)}
                </Typography>
              </Box>
            )}
            {!!advisorInfo && (
<Tooltip title={!paymentsEnabled ? 'Función temporalmente no disponible' : ''} disableHoverListener={paymentsEnabled}>
              <span>
            <Button
              variant="contained"
              disabled={!paymentsEnabled}
              onClick={() => {
                if (!paymentsEnabled) return;
                const token = localStorage.getItem('token');
                const url = new URL('https://x-pay.direct');
                if (token) url.searchParams.set('token', token);
                window.location.href = url.toString();
              }}
              sx={{
                bgcolor: paymentsEnabled ? '#000000' : '#9E9E9E',
                background: paymentsEnabled ? '#000000 !important' : '#9E9E9E !important',
                backgroundImage: 'none !important',
                color: 'white',
                fontWeight: 700,
                borderRadius: 999,
                border: `1px solid ${paymentsEnabled ? '#000000' : '#9E9E9E'}`,
                  px: 1.25,
                py: 0.45,
                  minWidth: 164,
                  height: 44,
                textTransform: 'none',
                boxShadow: 'none',
                whiteSpace: 'nowrap',
                opacity: paymentsEnabled ? 1 : 0.45,
                cursor: paymentsEnabled ? 'pointer' : 'not-allowed',
                '&:hover': {
                  bgcolor: paymentsEnabled ? '#050505' : '#9E9E9E',
                  background: paymentsEnabled ? '#050505 !important' : '#9E9E9E !important',
                  backgroundImage: 'none !important',
                  border: `1px solid ${paymentsEnabled ? '#050505' : '#9E9E9E'}`,
                  boxShadow: 'none',
                },
                '&.Mui-disabled': {
                  color: 'rgba(255,255,255,0.5)',
                  bgcolor: '#9E9E9E !important',
                  background: '#9E9E9E !important',
                }
              }}
            >
              <Box
                component="img"
                src="/logo-completo-xpay-t.png"
                alt="X-Pay"
                sx={{ width: 132, height: 32, objectFit: 'contain', filter: paymentsEnabled ? 'drop-shadow(0 0 6px rgba(255,255,255,0.15))' : 'grayscale(1) opacity(0.5)' }}
                onError={(e: React.SyntheticEvent<HTMLImageElement>) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
              />
            </Button>
              </span>
            </Tooltip>
            )}
            </Box>
          </Box>
        </Paper>
      )}

      {/* Content area */}
      <Paper sx={{ borderRadius: isMobile ? 2 : 3, overflow: 'hidden', mt: isMobile ? 0 : 0 }}>
        <Box sx={{ p: isMobile ? 1 : 3 }}>
          {/* Tab: Mis Envíos */}
          {activeTab === 0 && !isClientVerified && (
            <Box sx={{ p: isMobile ? 2 : 4, textAlign: 'center' }}>
              <Box
                sx={{
                  maxWidth: 520,
                  mx: 'auto',
                  p: 3,
                  borderRadius: 3,
                  border: '1px solid #FFE0B2',
                  bgcolor: '#FFF8F3',
                }}
              >
                <WarningAmberIcon sx={{ fontSize: 48, color: ORANGE, mb: 1 }} />
                <Typography variant="h6" fontWeight="bold" sx={{ mb: 1 }}>
                  Verificación requerida
                </Typography>
                <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
                  {verificationStatusLabel === 'pending_review'
                    ? 'Tu verificación está en revisión. En cuanto sea aprobada podrás ver y gestionar tus paquetes.'
                    : verificationStatusLabel === 'rejected'
                    ? 'Tu verificación fue rechazada. Por favor actualiza tus documentos para volver a intentarlo.'
                    : 'Para ver y gestionar tus paquetes primero debes completar la verificación de identidad.'}
                </Typography>
                <Button
                  variant="contained"
                  onClick={() => {
                    // Abrir perfil para iniciar verificación
                    window.dispatchEvent(new CustomEvent('open-client-profile'));
                  }}
                  sx={{
                    bgcolor: ORANGE,
                    textTransform: 'none',
                    fontWeight: 700,
                    '&:hover': { bgcolor: '#d94d1f' },
                  }}
                  disabled={verificationStatusLabel === 'pending_review'}
                >
                  {verificationStatusLabel === 'pending_review'
                    ? 'En revisión...'
                    : verificationStatusLabel === 'rejected'
                    ? 'Reintentar verificación'
                    : 'Iniciar verificación'}
                </Button>
              </Box>
            </Box>
          )}
          {/* Tab: Mis Envíos */}
          {activeTab === 0 && isClientVerified && (
            <Box>
              {/* Header y búsqueda - Mobile optimized */}
              <Box sx={{ 
                display: 'flex', 
                justifyContent: 'space-between', 
                alignItems: 'center', 
                mb: isMobile ? 1.5 : 2, 
                flexWrap: 'wrap', 
                gap: 1 
              }}>
                <Typography variant={isMobile ? 'subtitle1' : 'h6'} fontWeight="bold">
                  {isMobile ? '📦 Mis Paquetes Activos' : t('cd.packages.title')}
                </Typography>
                <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'center' }}>
                  <TextField
                    size="small"
                    placeholder={isMobile ? 'Buscar...' : t('cd.packages.searchPlaceholder')}
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    InputProps={{
                      startAdornment: <InputAdornment position="start"><SearchIcon sx={{ fontSize: isMobile ? 18 : 24 }} /></InputAdornment>,
                    }}
                    sx={{ width: isMobile ? 140 : 200 }}
                  />
                  <IconButton onClick={loadData} title="Actualizar" size={isMobile ? 'small' : 'medium'}>
                    <RefreshIcon />
                  </IconButton>
                </Box>
              </Box>

              {/* Filtros por instrucciones - solo disponibles si hay un servicio seleccionado */}
              {!isMobile && (
              <Box sx={{ display: 'flex', justifyContent: 'center', gap: 1, mb: 2 }}>
                <Chip
                  icon={<CloseIcon sx={{ fontSize: 16 }} />}
                  label={t('cd.packages.noInstructions')}
                  variant={instructionFilter === 'sin' ? 'filled' : 'outlined'}
                  onClick={() => {
                    if (serviceFilter === 'all') {
                      setSnackbar({ open: true, message: t('cd.snackbar.selectServiceFirst'), severity: 'warning' });
                      return;
                    }
                    const newFilter = instructionFilter === 'sin' ? 'all' : 'sin';
                    setInstructionFilter(newFilter);
                    // Auto-seleccionar todos los paquetes filtrados
                    if (newFilter !== 'all') {
                      // Mismo criterio que el filtro: un envío ya entregado no
                      // es un pendiente, así que tampoco se autoselecciona.
                      const filtered = packages.filter(pkg =>
                        matchesServiceFilter(pkg, serviceFilter)
                        && !pkg.has_delivery_instructions
                        && !pkg.delivery_address_id
                        && String(pkg.status || '').toLowerCase() !== 'delivered'
                      ).filter(isPackagePayable);
                      setSelectedPackageIds(filtered.map(p => p.id));
                    } else {
                      setSelectedPackageIds([]);
                    }
                  }}
                  sx={{ 
                    fontWeight: 600,
                    opacity: serviceFilter === 'all' ? 0.5 : 1,
                    ...(instructionFilter === 'sin' && { bgcolor: ORANGE, color: 'white', '& .MuiChip-icon': { color: 'white' } })
                  }}
                />
                <Chip
                  icon={<CheckCircleIcon sx={{ fontSize: 16 }} />}
                  label={t('cd.packages.withInstructions')}
                  variant={instructionFilter === 'con' ? 'filled' : 'outlined'}
                  onClick={() => {
                    if (serviceFilter === 'all') {
                      setSnackbar({ open: true, message: t('cd.snackbar.selectServiceFirst'), severity: 'warning' });
                      return;
                    }
                    const newFilter = instructionFilter === 'con' ? 'all' : 'con';
                    setInstructionFilter(newFilter);
                    // Auto-seleccionar todos los paquetes filtrados
                    if (newFilter !== 'all') {
                      const filtered = packages.filter(pkg =>
                        matchesServiceFilter(pkg, serviceFilter)
                        && (pkg.has_delivery_instructions || !!pkg.delivery_address_id)
                      ).filter(isPackagePayable);
                      setSelectedPackageIds(filtered.map(p => p.id));
                    } else {
                      setSelectedPackageIds([]);
                    }
                  }}
                  sx={{ 
                    fontWeight: 600,
                    opacity: serviceFilter === 'all' ? 0.5 : 1,
                    ...(instructionFilter === 'con' && { bgcolor: ORANGE, color: 'white', '& .MuiChip-icon': { color: 'white' } })
                  }}
                />
              </Box>
              )}

              {/* Filtros por tipo de servicio - Horizontal scroll en mobile */}
              <Box sx={{ 
                display: 'flex', 
                justifyContent: isMobile ? 'flex-start' : 'center', 
                gap: isMobile ? 1 : 2, 
                mb: isMobile ? 2 : 3,
                flexWrap: isMobile ? 'nowrap' : 'wrap',
                overflowX: isMobile ? 'auto' : 'visible',
                pb: isMobile ? 1 : 0,
                mx: isMobile ? -1 : 0,
                px: isMobile ? 1 : 0,
                '&::-webkit-scrollbar': { display: 'none' },
              }}>
                {/* Cliente pidió que cada filtro de servicio sólo aparezca
                    si tiene paquetes activos del cliente — antes mostraba
                    siempre los 4 aunque hubiera servicios con 0. */}
                {serviceCounts.china_air > 0 && (
                <Box
                  onClick={() => {
                    if (serviceFilter === 'china_air') {
                      setServiceFilter('all');
                      setInstructionFilter('all');
                    } else {
                      setServiceFilter('china_air');
                    }
                  }}
                  sx={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    cursor: 'pointer',
                    p: isMobile ? 1 : 1.5,
                    borderRadius: 2,
                    bgcolor: serviceFilter === 'china_air' ? ORANGE : 'white',
                    border: serviceFilter === 'china_air' ? `2px solid ${ORANGE}` : '1px solid #e0e0e0',
                    transition: 'all 0.2s',
                    '&:hover': { borderColor: ORANGE, bgcolor: serviceFilter === 'china_air' ? ORANGE : '#FFF8F5' },
                    minWidth: isMobile ? 60 : 70,
                    flexShrink: 0,
                    boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                  }}
                >
                  <Box sx={{ position: 'relative' }}>
                    <FlightIcon sx={{ fontSize: isMobile ? 22 : 28, color: serviceFilter === 'china_air' ? 'white' : '#666', mb: 0.5 }} />
                    {serviceCounts.china_air > 0 && (
                      <Box sx={{
                        position: 'absolute',
                        top: -8,
                        right: -12,
                        bgcolor: serviceFilter === 'china_air' ? 'white' : ORANGE,
                        color: serviceFilter === 'china_air' ? ORANGE : 'white',
                        borderRadius: '50%',
                        minWidth: 20,
                        height: 20,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '0.65rem',
                        fontWeight: 700,
                      }}>
                        {serviceCounts.china_air}
                      </Box>
                    )}
                  </Box>
                  <Typography variant="caption" sx={{
                    color: serviceFilter === 'china_air' ? 'white' : '#666',
                    fontWeight: 600,
                    fontSize: '0.7rem'
                  }}>
                    {t('cd.packages.air')}
                  </Typography>
                </Box>
                )}

                {serviceCounts.china_sea > 0 && (
                <Box
                  onClick={() => {
                    if (serviceFilter === 'china_sea') {
                      setServiceFilter('all');
                      setInstructionFilter('all');
                    } else {
                      setServiceFilter('china_sea');
                    }
                  }}
                  sx={{ 
                    display: 'flex', 
                    flexDirection: 'column', 
                    alignItems: 'center', 
                    cursor: 'pointer',
                    p: isMobile ? 1 : 1.5,
                    borderRadius: 2,
                    bgcolor: serviceFilter === 'china_sea' ? ORANGE : 'white',
                    border: serviceFilter === 'china_sea' ? `2px solid ${ORANGE}` : '1px solid #e0e0e0',
                    transition: 'all 0.2s',
                    '&:hover': { borderColor: ORANGE, bgcolor: serviceFilter === 'china_sea' ? ORANGE : '#FFF8F5' },
                    minWidth: isMobile ? 60 : 70,
                    flexShrink: 0,
                    boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                  }}
                >
                  <Box sx={{ position: 'relative' }}>
                    <BoatIcon sx={{ fontSize: isMobile ? 22 : 28, color: serviceFilter === 'china_sea' ? 'white' : '#666', mb: 0.5 }} />
                    {serviceCounts.china_sea > 0 && (
                      <Box sx={{
                        position: 'absolute',
                        top: -8,
                        right: -12,
                        bgcolor: serviceFilter === 'china_sea' ? 'white' : ORANGE,
                        color: serviceFilter === 'china_sea' ? ORANGE : 'white',
                        borderRadius: '50%',
                        minWidth: 20,
                        height: 20,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '0.65rem',
                        fontWeight: 700,
                      }}>
                        {serviceCounts.china_sea}
                      </Box>
                    )}
                  </Box>
                  <Typography variant="caption" sx={{
                    color: serviceFilter === 'china_sea' ? 'white' : '#666',
                    fontWeight: 600,
                    fontSize: '0.7rem'
                  }}>
                    {t('cd.packages.sea')}
                  </Typography>
                </Box>
                )}

                {serviceCounts.dhl > 0 && (
                <Box
                  onClick={() => {
                    if (serviceFilter === 'dhl') {
                      setServiceFilter('all');
                      setInstructionFilter('all');
                    } else {
                      setServiceFilter('dhl');
                    }
                  }}
                  sx={{ 
                    display: 'flex', 
                    flexDirection: 'column', 
                    alignItems: 'center', 
                    cursor: 'pointer',
                    p: isMobile ? 1 : 1.5,
                    borderRadius: 2,
                    bgcolor: serviceFilter === 'dhl' ? ORANGE : 'white',
                    border: serviceFilter === 'dhl' ? `2px solid ${ORANGE}` : '1px solid #e0e0e0',
                    transition: 'all 0.2s',
                    '&:hover': { borderColor: ORANGE, bgcolor: serviceFilter === 'dhl' ? ORANGE : '#FFF8F5' },
                    minWidth: isMobile ? 60 : 70,
                    flexShrink: 0,
                    boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                  }}
                >
                  <Box sx={{ position: 'relative' }}>
                    <TruckIcon sx={{ fontSize: isMobile ? 22 : 28, color: serviceFilter === 'dhl' ? 'white' : '#666', mb: 0.5 }} />
                    {serviceCounts.dhl > 0 && (
                      <Box sx={{
                        position: 'absolute',
                        top: -8,
                        right: -12,
                        bgcolor: serviceFilter === 'dhl' ? 'white' : ORANGE,
                        color: serviceFilter === 'dhl' ? ORANGE : 'white',
                        borderRadius: '50%',
                        minWidth: 20,
                        height: 20,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '0.65rem',
                        fontWeight: 700,
                      }}>
                        {serviceCounts.dhl}
                      </Box>
                    )}
                  </Box>
                  <Typography variant="caption" sx={{
                    color: serviceFilter === 'dhl' ? 'white' : '#666',
                    fontWeight: 600,
                    fontSize: '0.7rem'
                  }}>
                    {t('cd.packages.mty')}
                  </Typography>
                </Box>
                )}

                {serviceCounts.usa_pobox > 0 && (
                <Box
                  onClick={() => {
                    if (serviceFilter === 'usa_pobox') {
                      setServiceFilter('all');
                      setInstructionFilter('all');
                    } else {
                      setServiceFilter('usa_pobox');
                    }
                  }}
                  sx={{ 
                    display: 'flex', 
                    flexDirection: 'column', 
                    alignItems: 'center', 
                    cursor: 'pointer',
                    p: isMobile ? 1 : 1.5,
                    borderRadius: 2,
                    bgcolor: serviceFilter === 'usa_pobox' ? ORANGE : 'white',
                    border: serviceFilter === 'usa_pobox' ? `2px solid ${ORANGE}` : '1px solid #e0e0e0',
                    transition: 'all 0.2s',
                    '&:hover': { borderColor: ORANGE, bgcolor: serviceFilter === 'usa_pobox' ? ORANGE : '#FFF8F5' },
                    minWidth: isMobile ? 60 : 70,
                    flexShrink: 0,
                    boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                  }}
                >
                  <Box sx={{ position: 'relative' }}>
                    <PostOfficeIcon sx={{ fontSize: isMobile ? 22 : 28, color: serviceFilter === 'usa_pobox' ? 'white' : '#666', mb: 0.5 }} />
                    {serviceCounts.usa_pobox > 0 && (
                      <Box sx={{
                        position: 'absolute',
                        top: -8,
                        right: -12,
                        bgcolor: serviceFilter === 'usa_pobox' ? 'white' : ORANGE,
                        color: serviceFilter === 'usa_pobox' ? ORANGE : 'white',
                        borderRadius: '50%',
                        minWidth: 20,
                        height: 20,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '0.65rem',
                        fontWeight: 700,
                      }}>
                        {serviceCounts.usa_pobox}
                      </Box>
                    )}
                  </Box>
                  <Typography variant="caption" sx={{
                    color: serviceFilter === 'usa_pobox' ? 'white' : '#666',
                    fontWeight: 600,
                    fontSize: '0.7rem'
                  }}>
                    {t('cd.packages.pobox')}
                  </Typography>
                </Box>
                )}
              </Box>

              {/* Barra de acciones cuando hay paquetes seleccionados */}
              {getSelectedPayablePackages().length > 0 && (
                <Alert 
                  severity="info" 
                  sx={{ mb: 2, borderRadius: 2 }}
                  action={
                    <Box sx={{ display: 'flex', gap: 1 }}>
                      <Button size="small" color="inherit" onClick={() => setSelectedPackageIds([])}>
                        {t('cd.packages.clear')}
                      </Button>
                    </Box>
                  }
                >
                  <strong>{t('cd.packages.selectedCount', { count: getSelectedPayablePackages().length })}</strong>
                </Alert>
              )}

              {/* Botones de acción flotantes para paquetes seleccionados */}
              {getSelectedPayablePackages().length > 0 && (
                <>
                  {/* Pagar SOLO si TODAS las guías seleccionadas ya tienen
                      instrucciones de entrega. Si falta alguna, ocultamos el
                      botón y forzamos al cliente a usar Asignar Instrucciones. */}
                  {getSelectedPayablePackages().every(pkg =>
                    pkg.has_delivery_instructions ||
                    pkg.delivery_address_id ||
                    pkg.assigned_address_id ||
                    (pkg.destination_address && pkg.destination_address !== 'Pendiente de asignar' && pkg.destination_contact)
                  ) && (
                  <Button
                    variant="contained"
                    size="small"
                    sx={{
                      bgcolor: ORANGE,
                      minWidth: 'auto',
                      position: 'fixed',
                      bottom: isMobile ? 70 : 20,
                      left: isMobile ? 10 : 20,
                      zIndex: 1000,
                      fontSize: isMobile ? '0.7rem' : '0.8rem',
                      px: isMobile ? 1.5 : 2,
                    }}
                    disabled={!entregaxPaymentsEnabled}
                    startIcon={<MoneyIcon sx={{ fontSize: isMobile ? 16 : 20 }} />}
                    onClick={() => {
                      if (!entregaxPaymentsEnabled) {
                        setSnackbar({ open: true, message: 'Función de pagos temporalmente no disponible', severity: 'warning' });
                        return;
                      }
                      let selectedPayable = getSelectedPayablePackages();
                      if (selectedPayable.length === 0) {
                        setSnackbar({ open: true, message: 'Esta guía ya está pagada o autorizada con crédito.', severity: 'info' });
                        return;
                      }

                      // 🔒 Salvaguarda final: si por algún path la selección quedó
                      // con paquetes de distinta categoría (AIR + maritime + ...),
                      // forzamos la categoría dominante y limpiamos el resto.
                      const counts: Record<string, number> = {};
                      for (const p of selectedPayable) {
                        const c = getServiceCategory(p.servicio);
                        counts[c] = (counts[c] || 0) + 1;
                      }
                      const cats = Object.keys(counts);
                      if (cats.length > 1) {
                        const dominant = cats.sort((a, b) => (counts[b]! - counts[a]!))[0]!;
                        const droppedCount = selectedPayable.length - (counts[dominant] || 0);
                        selectedPayable = selectedPayable.filter(p => getServiceCategory(p.servicio) === dominant);
                        const cleanedIds = selectedPayable.map(p => p.id);
                        setSelectedPackageIds(cleanedIds);
                        setSnackbar({
                          open: true,
                          message: `⚠️ Se quitaron ${droppedCount} guía(s) de otro servicio. Solo se pueden pagar guías ${dominant.toUpperCase()} juntas.`,
                          severity: 'warning',
                        });
                        return; // exit so user revise selection before continuing
                      }

                      const selectedPayableIds = selectedPayable.map(p => p.id);

                      // 🔒 Validar que ningún paquete esté ya en una orden de pago activa
                      const activeStatuses = ['pending_payment', 'pending', 'vouchers_submitted', 'vouchers_partial'];
                      const pkgsInOrders = new Set<number>();
                      paymentOrders.forEach((o: any) => {
                        if (!activeStatuses.includes(o.status)) return;
                        const ids = Array.isArray(o.packages)
                          ? o.packages.map((p: any) => Number(p.id))
                          : Array.isArray(o.package_ids)
                            ? o.package_ids.map((id: any) => Number(id))
                            : [];
                        ids.forEach((id: number) => pkgsInOrders.add(id));
                      });
                      const conflict = selectedPayableIds.filter(id => pkgsInOrders.has(Number(id)));
                      if (conflict.length > 0) {
                        const conflictTrackings = selectedPayable
                          .filter(p => conflict.includes(Number(p.id)))
                          .map(p => (p as any).tracking_internal || (p as any).tracking || p.id)
                          .slice(0, 3)
                          .join(', ');
                        setSnackbar({
                          open: true,
                          message: `⚠️ ${conflict.length} paquete(s) ya están en una orden de pago: ${conflictTrackings}${conflict.length > 3 ? '...' : ''}. Revisa "Mis Cuentas por Pagar".`,
                          severity: 'warning',
                        });
                        setShowPendingPayments(true);
                        loadPaymentOrders();
                        return;
                      }

                      const totalPayable = selectedPayable.reduce((sum, pkg) => sum + getPackageTotalMXN(pkg), 0);
                      if (totalPayable <= 0) {
                        setSnackbar({ open: true, message: 'Esta guía ya está pagada o autorizada con crédito.', severity: 'info' });
                        return;
                      }

                      setSelectedPackageIds(selectedPayableIds);

                      // Multi-paquete: forzar Pago en Sucursal (solo opción disponible)
                      if (selectedPayable.length > 1) {
                        setSelectedPaymentMethod('branch');
                        setRequiresInvoice(false);
                      }
                      setPaymentModalOpen(true);
                    }}
                  >
                    {isMobile ? 'Pagar' : t('cd.packages.pay')}
                  </Button>
                  )}

                  {/* BOTÓN TEMPORAL DE PRUEBA - Oculto (cambiar SHOW_TEST_BUTTON a true para mostrar) */}
                  {SHOW_TEST_BUTTON && !isMobile && (
                  <Button
                    variant="contained"
                    size="small"
                    sx={{ 
                      bgcolor: GREEN, 
                      minWidth: 'auto',
                      position: 'fixed',
                      bottom: 20,
                      left: 120,
                      zIndex: 1000
                    }}
                    startIcon={<CheckCircleIcon />}
                    onClick={() => {
                      const total = getSelectedPackages().reduce((sum, pkg) => sum + getPackageTotalMXN(pkg), 0);
                      _testConfirmPayment(
                        `openpay_test_${Date.now()}`,
                        selectedPackageIds,
                        total,
                        'openpay'
                      );
                    }}
                  >
                    {t('cd.packages.testConfirmPayment')}
                  </Button>
                  )}

                  {/* La opción vive hasta que se imprime la etiqueta de paquetería.
                      Antes se escondía en cuanto la guía tenía una dirección, y eso
                      dejaba al cliente sin forma de corregirla ni de disparar el
                      envío: Sergio Omar Sánchez (S1202) tenía dos reempaques con su
                      dirección puesta pero sin guía nacional, y el boton no le salía
                      justo porque el sistema creia que ese paso ya estaba hecho
                      (TKT-2026-2822, tarea 697).
                      El candado de verdad es la etiqueta: una vez impresa la guía ya
                      esta comprometida con la paqueteria y ahi si no se toca. */}
                  {getSelectedPackages().length > 0 &&
                   !getSelectedPackages().some(pkg => hasPrintedLabel(pkg)) && (
                    <Button
                      variant="contained"
                      color="primary"
                      size="small"
                      startIcon={<EditIcon sx={{ fontSize: isMobile ? 16 : 20 }} />}
                      onClick={() => {
                        // 🔒 Mismo safeguard que en Pagar: nunca mezclar AIR + maritime
                        // (ni con DHL/POBOX) en una asignación de instrucciones.
                        const selected = getSelectedPackages();
                        const counts: Record<string, number> = {};
                        for (const p of selected) {
                          const c = getServiceCategory(p.servicio);
                          counts[c] = (counts[c] || 0) + 1;
                        }
                        const cats = Object.keys(counts);
                        if (cats.length > 1) {
                          const dominant = cats.sort((a, b) => (counts[b]! - counts[a]!))[0]!;
                          const droppedCount = selected.length - (counts[dominant] || 0);
                          const cleaned = selected.filter(p => getServiceCategory(p.servicio) === dominant);
                          setSelectedPackageIds(cleaned.map(p => p.id));
                          setSnackbar({
                            open: true,
                            message: `⚠️ Se quitaron ${droppedCount} guía(s) de otro servicio. Solo se pueden asignar instrucciones a guías ${dominant.toUpperCase()} juntas.`,
                            severity: 'warning',
                          });
                          return;
                        }
                        setDeliveryModalOpen(true);
                      }}
                      sx={{ 
                        position: 'fixed',
                        bottom: isMobile ? 130 : 90,
                        right: isMobile ? 10 : 20,
                        zIndex: 1000,
                        minWidth: 'auto',
                        fontSize: isMobile ? '0.7rem' : '0.8rem',
                        px: isMobile ? 1.5 : 2,
                      }}
                    >
                      {/* Si TODAS las seleccionadas ya traen dirección, lo que va a
                          hacer es cambiarla, no asignarla. Decirle "asignar" a algo
                          que ya está puesto confunde. */}
                      {(() => {
                        const sel = getSelectedPackages();
                        const todasConDireccion = sel.length > 0 &&
                          sel.every(pkg => pkg.has_delivery_instructions || pkg.assigned_address_id);
                        if (isMobile) return todasConDireccion ? '📍 Cambiar' : '📍 Dirección';
                        return todasConDireccion ? 'Cambiar instrucciones de entrega' : t('cd.packages.assignInstructions');
                      })()}
                    </Button>
                  )}
                </>
              )}

              {/* Checkbox para seleccionar todos */}
              {getFilteredPackages().filter(isPackagePayable).length > 0 && (
                <Box sx={{ mb: 2 }}>
                  <FormControlLabel
                    control={
                      <Checkbox
                        checked={getFilteredPackages().filter(isPackagePayable).every(p => selectedPackageIds.includes(p.id))}
                        indeterminate={
                          selectedPackageIds.length > 0 && 
                          !getFilteredPackages().filter(isPackagePayable).every(p => selectedPackageIds.includes(p.id))
                        }
                        onChange={toggleSelectAll}
                        sx={{ color: ORANGE, '&.Mui-checked': { color: ORANGE } }}
                      />
                    }
                    label={<Typography variant="body2">{t('cd.packages.selectAll')}</Typography>}
                  />
                </Box>
              )}

              {/* Lista de paquetes paginados */}
              {paginatedPackages.map((pkg) => {
                const isSelectable = isPackagePayable(pkg);
                const isPaid = isPaidPackage(pkg);
                const isSelected = selectedPackageIds.includes(pkg.id);
                const hasDeliveryInstructions = pkg.has_delivery_instructions || !!(
                  pkg.delivery_address_id || 
                  pkg.assigned_address_id ||
                  (pkg.destination_address && 
                   pkg.destination_address !== 'Pendiente de asignar' && 
                   pkg.destination_contact)
                );
                const normalizedNationalCarrier = (pkg.national_carrier || '').toLowerCase();
                const isEntregaXLocalCarrier =
                  normalizedNationalCarrier === 'local' ||
                  normalizedNationalCarrier.startsWith('entregax_local') ||
                  normalizedNationalCarrier.includes('entregax local') ||
                  normalizedNationalCarrier.includes('local');
                const isMultiPackage =
                  (Number(pkg.total_boxes) || 0) > 1 ||
                  (!!pkg.is_master && (pkg.included_guides?.length || 0) > 1);
                
                // Verificar si la búsqueda coincide con una guía hija.
                // Normalizamos ambos lados quitando guiones/separadores y
                // pasando a lowercase, para que "AIR2610265SCHJM040" matchee
                // "AIR2610265scHjM-040" sin importar el formato exacto.
                const normalizeForMatch = (s: string) =>
                  String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
                const matchedChildGuide = searchTerm
                  ? pkg.included_guides?.find(guide => {
                      const a = normalizeForMatch(guide.tracking);
                      const b = normalizeForMatch(searchTerm);
                      return a.includes(b) || b.includes(a);
                    })
                  : undefined;
                
                return (
                <Card 
                  key={pkg.id} 
                  sx={{ 
                    mb: isMobile ? 1 : 1.5, 
                    border: isSelected
                      ? `2px solid ${ORANGE}`
                      : pkg.status === 'ready_pickup'
                        ? `2px solid ${ORANGE}`
                        : isMultiPackage
                          ? `2px solid #FFB366`
                          : '1px solid #e0e0e0', 
                    borderRadius: 2,
                    cursor: isSelectable ? 'pointer' : 'default',
                    transition: 'all 0.2s',
                    '&:hover': isSelectable ? { boxShadow: isMultiPackage ? 4 : 3 } : {},
                  }}
                  onClick={() => isSelectable && togglePackageSelection(pkg.id, pkg)}
                >
                  <CardContent sx={{ py: isMobile ? 1 : 1.5, px: isMobile ? 1.5 : 2, '&:last-child': { pb: isMobile ? 1 : 1.5 } }}>
                    {/* Indicador de guía encontrada dentro del repack */}
                    {matchedChildGuide && (
                      <Alert 
                        severity="info" 
                        sx={{ mb: 1.5, py: 0.5 }}
                        icon={<SearchIcon fontSize="small" />}
                      >
                        <Typography variant="caption">
                          Tu guía <strong>{matchedChildGuide.tracking}</strong> está dentro de este reempaque
                        </Typography>
                      </Alert>
                    )}
                    
                    {/* Header compacto - Mobile optimized */}
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 1 }}>
                      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: isMobile ? 1 : 1.5, flex: 1, minWidth: 0 }}>
                        {isSelectable && (
                          <Checkbox
                            checked={isSelected}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => togglePackageSelection(pkg.id, pkg)}
                            size="small"
                            sx={{ color: ORANGE, '&.Mui-checked': { color: ORANGE }, p: 0, mt: 0.5 }}
                          />
                        )}
                        {!isMobile && (
                        <Avatar sx={{ bgcolor: 'grey.100', width: 32, height: 32 }}>
                          {getServiceIcon(pkg.servicio)}
                        </Avatar>
                        )}
                        <Box sx={{ minWidth: 0, flex: 1 }}>
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
                            <Typography variant={isMobile ? 'caption' : 'body2'} fontWeight="bold" fontFamily="monospace" noWrap>{pkg.tracking}</Typography>
                            {pkg.status === 'delivered' && <Chip label={t('cd.packages.deliveredChip')} size="small" color="success" sx={{ height: 16, fontSize: '0.55rem' }} />}
                            {pkg.is_master && <Chip label="📦" size="small" sx={{ height: 16, fontSize: '0.55rem', bgcolor: '#e3f2fd', color: BLUE, minWidth: 'auto' }} />}
                            {isMultiPackage && (
                              <Chip
                                label={`MULTI • ${Number(pkg.total_boxes) || pkg.included_guides?.length || 2} cajas`}
                                size="small"
                                sx={{
                                  height: 18,
                                  fontSize: '0.58rem',
                                  bgcolor: ORANGE,
                                  color: 'white',
                                  fontWeight: 800,
                                  '& .MuiChip-label': { px: 0.75 }
                                }}
                              />
                            )}
                            {isPaid && pkg.status !== 'delivered' && <Chip label="✓" size="small" color="success" sx={{ height: 16, fontSize: '0.55rem', minWidth: 'auto' }} />}
                          </Box>
                          {/* Etiqueta personalizada (alias del cliente) — igual que en la app */}
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.25 }}>
                            {pkg.custom_label ? (
                              <>
                                <Typography
                                  variant="caption"
                                  sx={{ fontSize: isMobile ? '0.68rem' : '0.78rem', fontWeight: 800, color: ORANGE, lineHeight: 1.2 }}
                                  noWrap
                                >
                                  🏷️ {pkg.custom_label}
                                </Typography>
                                <IconButton
                                  size="small"
                                  onClick={(e) => { e.stopPropagation(); openLabelEditor(pkg); }}
                                  sx={{ p: 0.25, color: ORANGE }}
                                  title={t('cd.label.edit')}
                                >
                                  <EditIcon sx={{ fontSize: 13 }} />
                                </IconButton>
                              </>
                            ) : (
                              <Box
                                onClick={(e) => { e.stopPropagation(); openLabelEditor(pkg); }}
                                sx={{ display: 'flex', alignItems: 'center', gap: 0.25, cursor: 'pointer', color: '#9e9e9e', '&:hover': { color: ORANGE } }}
                                title={t('cd.label.add')}
                              >
                                <EditIcon sx={{ fontSize: 12 }} />
                                <Typography variant="caption" sx={{ fontSize: isMobile ? '0.6rem' : '0.68rem' }}>{t('cd.label.add')}</Typography>
                              </Box>
                            )}
                          </Box>
                          {/* Guía JJD (hijo) para paquetes DHL con master tracking */}
                          {pkg.dhl_child_tracking && (
                            <Typography variant="caption" sx={{ display: 'block', color: '#999', fontFamily: 'monospace', fontSize: isMobile ? '0.6rem' : '0.68rem' }} noWrap>
                              📦 {pkg.dhl_child_tracking}
                            </Typography>
                          )}
                          {/* Guía del proveedor (origen) */}
                          {(pkg.tracking_provider ||
                            (pkg.is_master && pkg.included_guides && pkg.included_guides.some(g => g.tracking_provider))) && (
                            <Typography variant="caption" sx={{ display: 'block', color: '#666', fontFamily: 'monospace', fontSize: isMobile ? '0.6rem' : '0.7rem' }} noWrap>
                              🚚 {pkg.tracking_provider ||
                                (pkg.included_guides || [])
                                  .filter(g => g.tracking_provider)
                                  .map(g => g.tracking_provider)
                                  .join(', ')}
                            </Typography>
                          )}
                          {/* Guía nacional (última milla MX) */}
                          {pkg.national_tracking && (
                            <Typography variant="caption" sx={{ display: 'block', color: '#1976d2', fontFamily: 'monospace', fontSize: isMobile ? '0.6rem' : '0.7rem', fontWeight: 700 }} noWrap>
                              🇲🇽 {pkg.national_carrier || 'Nacional'}: {pkg.national_tracking}
                            </Typography>
                          )}
                          {pkg.carrier_service_request_code && (
                            <Typography variant="caption" sx={{ display: 'block', color: '#6a1b9a', fontFamily: 'monospace', fontSize: isMobile ? '0.6rem' : '0.7rem', fontWeight: 700 }} noWrap>
                              🧾 Solicitud: {pkg.carrier_service_request_code}
                            </Typography>
                          )}
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
                            {pkg.descripcion && <Typography variant="caption" color="text.secondary" sx={{ fontSize: isMobile ? '0.65rem' : '0.75rem' }} noWrap>{pkg.descripcion}</Typography>}
                            {pkg.total_boxes && pkg.total_boxes > 0 && (
                              <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 'bold', fontSize: isMobile ? '0.6rem' : '0.7rem' }}>
                                • 📦{pkg.total_boxes}
                              </Typography>
                            )}
                            {pkg.weight && Number(pkg.weight) > 0 && (
                              <Typography variant="caption" color="text.secondary" sx={{ fontSize: isMobile ? '0.6rem' : '0.7rem' }}>
                                • {Number(pkg.weight).toLocaleString()}kg
                              </Typography>
                            )}
                          </Box>
                        </Box>
                      </Box>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexShrink: 0 }}>
                        {isPaid && (
                          <Typography variant="body2" color="success.main" fontWeight="bold" sx={{ fontSize: isMobile ? '0.65rem' : '0.75rem' }}>
                            ✅ {isMobile ? '' : 'Pagado'}
                          </Typography>
                        )}
                        <Chip 
                          label={isMobile ? (pkg.status === 'ready_pickup' ? '🟠' : pkg.status === 'in_transit' ? '🔵' : pkg.status === 'delivered' ? '✅' : '⚪') : getStatusDisplayLabel(pkg.status, pkg.status_label, pkg)} 
                          size="small"
                              sx={{
                                height: isMobile ? 20 : 24,
                                fontSize: isMobile ? '0.65rem' : '0.8rem',
                                bgcolor: '#FFEAD6',
                                color: '#E65100',
                                fontWeight: 700,
                                border: '1px solid #FFD0A8'
                              }}
                        />
                      </Box>
                    </Box>

                    {/* Stepper compacto - Mobile optimized */}
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, my: isMobile ? 0.5 : 1 }}>
                      {getStepsForPackage(pkg).map((label, idx) => {
                        const activeIdx = getStatusStep(pkg.status, pkg);
                        const isCompleted = idx < activeIdx;
                        const isActive = idx === activeIdx;
                        return (
                          <Box key={label} sx={{ display: 'flex', alignItems: 'center', flex: 1 }}>
                            <Box sx={{ 
                              width: isMobile ? 16 : 20, height: isMobile ? 16 : 20, borderRadius: '50%', 
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                              bgcolor: isCompleted ? ORANGE : isActive ? ORANGE : 'grey.300',
                              color: 'white', fontSize: isMobile ? '0.55rem' : '0.65rem', fontWeight: 'bold',
                            }}>
                              {isCompleted ? '✓' : idx + 1}
                            </Box>
                            {idx < getStepsForPackage(pkg).length - 1 && (
                              <Box sx={{ flex: 1, height: 2, bgcolor: isCompleted ? ORANGE : 'grey.300', mx: 0.5 }} />
                            )}
                          </Box>
                        );
                      })}
                    </Box>
                    {!isMobile && (
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.6rem', color: 'text.secondary', px: 0.5 }}>
                      {getStepsForPackage(pkg).map((label) => (
                        <Typography key={label} variant="caption" sx={{ fontSize: '0.6rem', textAlign: 'center', flex: 1 }}>{label}</Typography>
                      ))}
                    </Box>
                    )}
                    {/* Sub-status granular (solo AIR) */}
                    {(pkg.servicio === 'AIR_CHN_MX' || pkg.shipment_type === 'china_air') && getAirSubStatusLabel(pkg.status) && (
                      <Typography variant="caption" sx={{ display: 'block', textAlign: 'center', color: ORANGE, fontWeight: 'bold', fontSize: isMobile ? '0.65rem' : '0.7rem', mt: 0.5 }}>
                        • {getAirSubStatusLabel(pkg.status)}
                      </Typography>
                    )}

                    {/* Footer compacto - Mobile optimized */}
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mt: isMobile ? 0.5 : 1, pt: isMobile ? 0.5 : 1, borderTop: '1px solid #f0f0f0', flexWrap: isMobile ? 'wrap' : 'nowrap', gap: isMobile ? 0.5 : 0 }}>
                      <Typography variant="caption" color="text.secondary" sx={{ fontSize: isMobile ? '0.6rem' : '0.7rem' }}>
                        ⏱ {pkg.fecha_estimada ? (isMobile ? pkg.fecha_estimada : t('cd.packages.eta') + ': ' + pkg.fecha_estimada) : t('cd.packages.etaPending')}
                      </Typography>
                      
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {/* Indicador de Instrucciones de Entrega / Paquetería Asignada */}
                        {(pkg.status === 'delivered' || pkg.status === 'sent') ? (
                          // Paquete entregado/enviado: mostrar quien recibió
                          pkg.national_carrier ? (
                            <Chip
                              label={`📦 Enviado vía ${getCarrierDisplayName(pkg.national_carrier, pkg)}`}
                              size="small"
                              sx={{ bgcolor: isEntregaXLocalCarrier ? ORANGE : '#1565C0', color: 'white', fontSize: '0.65rem', fontWeight: 'bold', height: 22, '& .MuiChip-label': { px: 0.5 } }}
                            />
                          ) : pkg.delivery_recipient_name ? (
                            <Chip
                              label={`👤 Recibió: ${pkg.delivery_recipient_name}`}
                              size="small"
                              sx={{ bgcolor: '#2E7D32', color: 'white', fontSize: '0.65rem', fontWeight: 'bold', height: 22, '& .MuiChip-label': { px: 0.5 } }}
                            />
                          ) : null
                        ) : hasDeliveryInstructions ? (
                          <Chip 
                            icon={<CheckCircleIcon sx={{ fontSize: 14 }} />}
                            label={
                              pkg.national_carrier
                                ? `🚚 ${getCarrierDisplayName(pkg.national_carrier, pkg)}`
                                : `Con Instrucciones`
                            }
                            size="small"
                            sx={{ 
                              bgcolor: pkg.national_carrier
                                ? (isEntregaXLocalCarrier ? ORANGE : '#1565C0')
                                : (isPaidPackage(pkg) ? '#2E7D32' : ORANGE), 
                              color: 'white',
                              fontSize: '0.65rem',
                              fontWeight: 'bold',
                              height: 22,
                              '& .MuiChip-icon': { color: 'white' },
                              '& .MuiChip-label': { px: 0.5 }
                            }}
                          />
                        ) : hasPrintedLabel(pkg) ? (
                          /* Ya salió: tiene guía nacional emitida, así que las
                             instrucciones ya no se pueden cambiar.

                             Antes esto pintaba el MISMO chip rojo "Sin
                             Instrucciones", sin onClick y sin explicación. El
                             cliente le daba clic y no pasaba absolutamente nada:
                             ni ventana, ni mensaje, ni pista de que el envío ya
                             se había despachado meses atrás. Sankie Guo lo
                             reportó con tres guías de mayo que llevaban desde
                             entonces con ese chip (TKT-2026-2964).

                             Un botón que no hace nada y no dice por qué es peor
                             que no tener botón: el cliente vuelve a intentar,
                             levanta ticket y alguien gasta el día buscándolo. */
                          <Tooltip
                            arrow
                            title={pkg.national_tracking
                              ? `Este envío ya salió con la guía ${pkg.national_tracking}. Las instrucciones de entrega ya no se pueden cambiar.`
                              : 'Este envío ya salió. Las instrucciones de entrega ya no se pueden cambiar.'}
                          >
                            <Chip
                              icon={<ShippingIcon sx={{ fontSize: 14 }} />}
                              label="Ya enviado"
                              size="small"
                              sx={{
                                bgcolor: '#607D8B',
                                color: 'white',
                                fontSize: '0.65rem',
                                fontWeight: 'bold',
                                height: 22,
                                '& .MuiChip-icon': { color: 'white' },
                                '& .MuiChip-label': { px: 0.5 }
                              }}
                            />
                          </Tooltip>
                        ) : (
                          <Chip
                            icon={<CancelIcon sx={{ fontSize: 14 }} />}
                            label="📍 Asignar Instrucciones"
                            size="small"
                            clickable
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedPackageIds(idsParaInstrucciones(pkg));
                              setDeliveryModalOpen(true);
                            }}
                            sx={{
                              bgcolor: '#D32F2F',
                              color: 'white',
                              fontSize: '0.65rem',
                              fontWeight: 'bold',
                              height: 22,
                              cursor: 'pointer',
                              '&:hover': { bgcolor: '#B71C1C' },
                              '& .MuiChip-icon': { color: 'white' },
                              '& .MuiChip-label': { px: 0.5 }
                            }}
                          />
                        )}
                        {/* Indicador de Garantía Extendida - Compacto */}
                        {pkg.has_gex ? (
                          <Chip 
                            icon={<SecurityIcon sx={{ fontSize: 12 }} />}
                            label={t('cd.packages.gexProtected')}
                            size="small"
                            sx={{ 
                              bgcolor: ORANGE, 
                              color: 'white',
                              fontSize: '0.65rem',
                              height: 20,
                              '& .MuiChip-icon': { color: 'white' },
                              '& .MuiChip-label': { px: 0.5 }
                            }}
                          />
                        ) : canContractGex(pkg) ? (
                          <Chip 
                            icon={
                              <Box sx={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16 }}>
                                <SecurityIcon sx={{ fontSize: 12, color: 'white' }} />
                                <Box sx={{ position: 'absolute', width: '120%', height: 2, bgcolor: 'white', transform: 'rotate(-45deg)', borderRadius: 1 }} />
                              </Box>
                            }
                            label={t('cd.packages.noGex')}
                            size="small"
                            clickable
                            onClick={() => {
                              setSelectedPackageIds([pkg.id]);
                              setGexTargetPackages([pkg]);
                              setGexValorFactura(''); setGexDescripcion(''); setGexQuote(null);
                              setGexModalOpen(true);
                            }}
                            sx={{ 
                              bgcolor: '#D32F2F', 
                              color: 'white',
                              fontSize: '0.65rem',
                              height: 20,
                              cursor: 'pointer',
                              '&:hover': { bgcolor: '#C62828' },
                              '& .MuiChip-icon': { color: 'white' },
                              '& .MuiChip-label': { px: 0.5 }
                            }}
                          />
                        ) : null}
                        
                        <Button 
                          variant={pkg.status === 'ready_pickup' ? 'contained' : 'outlined'}
                          size="small" 
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedPackage(pkg);
                            // Si la búsqueda coincide con una guía hija, resaltarla
                            setHighlightedGuideTracking(matchedChildGuide?.tracking || null);
                            setPackageDetailOpen(true);
                          }}
                          sx={{ 
                            py: 0.5, 
                            fontSize: '0.75rem', 
                            bgcolor: pkg.status === 'ready_pickup' ? ORANGE : 'transparent',
                            borderColor: ORANGE,
                            color: pkg.status === 'ready_pickup' ? 'white' : ORANGE,
                            '&:hover': {
                              bgcolor: pkg.status === 'ready_pickup' ? '#d65f00' : 'rgba(255,119,0,0.1)'
                            }
                          }}
                        >
                          {t('cd.packages.viewDetails')}
                        </Button>
                        <Button
                          variant="outlined"
                          size="small"
                          startIcon={<HistoryIcon />}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenTrajectory(pkg.tracking);
                          }}
                          sx={{
                            py: 0.5,
                            fontSize: '0.75rem',
                            borderColor: ORANGE,
                            color: ORANGE,
                            '&:hover': {
                              borderColor: '#d65f00',
                              bgcolor: 'rgba(255,119,0,0.1)'
                            }
                          }}
                        >
                          Ver Movimientos
                        </Button>
                      </Box>
                    </Box>

                  </CardContent>
                </Card>
              );
              })}

              {/* Paginación */}
              {totalPages > 1 && (
                <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', mt: 3, mb: 2 }}>
                  <Pagination 
                    count={totalPages} 
                    page={currentPage} 
                    onChange={(_, page) => setCurrentPage(page)}
                    color="primary"
                    size="large"
                    showFirstButton
                    showLastButton
                    sx={{
                      '& .MuiPaginationItem-root': {
                        color: ORANGE,
                      },
                      '& .Mui-selected': {
                        bgcolor: `${ORANGE} !important`,
                        color: 'white !important',
                      },
                    }}
                  />
                  <Typography variant="body2" color="text.secondary" sx={{ ml: 2 }}>
                    Mostrando {((currentPage - 1) * ITEMS_PER_PAGE) + 1}-{Math.min(currentPage * ITEMS_PER_PAGE, getFilteredPackages().length)} de {getFilteredPackages().length}
                  </Typography>
                </Box>
              )}

              {packages.length === 0 && (
                <Box sx={{ textAlign: 'center', py: 6 }}>
                  <InventoryIcon sx={{ fontSize: 64, color: 'text.disabled', mb: 2 }} />
                  <Typography color="text.secondary">{t('cd.packages.noPackages')}</Typography>
                </Box>
              )}

              {/* Botón para ver historial */}
              <Box sx={{ mt: 3, textAlign: 'center' }}>
                <Button
                  variant="outlined"
                  startIcon={<HistoryIcon />}
                  onClick={loadHistoryPackages}
                  sx={{ borderColor: ORANGE, color: ORANGE }}
                >
                  {t('cd.packages.viewHistory')}
                </Button>
              </Box>
            </Box>
          )}

          {/* Tab: Cotizador Universal */}
          {activeTab === 1 && (
            <Box>
              {/* Hero header del cotizador */}
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 2,
                  mb: 3,
                  p: { xs: 2, md: 2.5 },
                  borderRadius: 3,
                  background: 'linear-gradient(135deg, #1A1A1A 0%, #2C2C2C 100%)',
                  color: 'white',
                  boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                }}
              >
                <Box
                  sx={{
                    width: 52,
                    height: 52,
                    borderRadius: 2,
                    bgcolor: ORANGE,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: `0 4px 12px ${ORANGE}66`,
                  }}
                >
                  <CalculateIcon sx={{ color: 'white', fontSize: 28 }} />
                </Box>
                <Box>
                  <Typography variant="h6" sx={{ fontWeight: 800, lineHeight: 1.2 }}>
                    Cotizador de Envíos
                  </Typography>
                  <Typography variant="body2" sx={{ opacity: 0.75 }}>
                    Selecciona el tipo de servicio y calcula el costo estimado en segundos
                  </Typography>
                </Box>
              </Box>

              {/* Selector de Servicio */}
              <Paper
                elevation={0}
                sx={{
                  p: { xs: 2, md: 3 },
                  mb: 3,
                  borderRadius: 3,
                  border: '1px solid #ECECEC',
                  bgcolor: '#FFFFFF',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.04)',
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 2 }}>
                  <Box
                    sx={{
                      width: 28,
                      height: 28,
                      borderRadius: '50%',
                      bgcolor: '#1A1A1A',
                      color: 'white',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 800,
                      fontSize: '0.85rem',
                    }}
                  >
                    1
                  </Box>
                  <Typography variant="subtitle1" fontWeight={700}>
                    Selecciona el Tipo de Servicio
                  </Typography>
                </Box>
                <Grid container spacing={2}>
                  {[
                    { id: 'maritimo', Icon: BoatIcon, nombre: 'Marítimo China', desc: '45-60 días' },
                    { id: 'aereo', Icon: FlightIcon, nombre: 'Aéreo China', desc: '10-15 días' },
                    { id: 'pobox', Icon: PostOfficeIcon, nombre: 'PO Box USA', desc: '5-10 días' },
                    { id: 'dhl', Icon: TruckIcon, nombre: 'Despacho Aduanal MTY', desc: '1-3 días' },
                  ].map((svc) => {
                    const selected = quoteService === svc.id;
                    return (
                      <Grid size={{ xs: 6, md: 3 }} key={svc.id}>
                        <Paper
                          elevation={0}
                          onClick={() => handleServiceChange(svc.id)}
                          sx={{
                            p: { xs: 1.25, md: 1.5 },
                            textAlign: 'center',
                            cursor: 'pointer',
                            borderRadius: 2.5,
                            border: selected ? `2px solid ${ORANGE}` : '1.5px solid #F0F0F0',
                            bgcolor: selected ? '#FFF4ED' : '#FFFFFF',
                            position: 'relative',
                            overflow: 'hidden',
                            transition: 'all 0.25s cubic-bezier(0.34, 1.56, 0.64, 1)',
                            boxShadow: selected
                              ? `0 8px 20px ${ORANGE}33`
                              : '0 1px 4px rgba(0,0,0,0.04)',
                            '&:hover': {
                              borderColor: ORANGE,
                              bgcolor: selected ? '#FFF4ED' : '#FFFAF6',
                              transform: 'translateY(-2px)',
                              boxShadow: `0 10px 22px ${ORANGE}26`,
                            },
                          }}
                        >
                          {selected && (
                            <Box
                              sx={{
                                position: 'absolute',
                                top: 6,
                                right: 6,
                                width: 18,
                                height: 18,
                                borderRadius: '50%',
                                bgcolor: ORANGE,
                                color: 'white',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                boxShadow: `0 2px 6px ${ORANGE}66`,
                                zIndex: 1,
                              }}
                            >
                              <CheckIcon sx={{ fontSize: 12 }} />
                            </Box>
                          )}
                          {/* Contenedor del icono compacto con gradiente */}
                          <Box
                            sx={{
                              width: { xs: 48, md: 56 },
                              height: { xs: 48, md: 56 },
                              mx: 'auto',
                              mb: 1,
                              borderRadius: 2,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              background: selected
                                ? `linear-gradient(135deg, ${ORANGE} 0%, #FF8A4D 100%)`
                                : 'linear-gradient(135deg, #2A2A2A 0%, #1A1A1A 100%)',
                              boxShadow: selected
                                ? `0 6px 14px ${ORANGE}59, inset 0 1px 2px rgba(255,255,255,0.2)`
                                : '0 4px 10px rgba(0,0,0,0.15), inset 0 1px 2px rgba(255,255,255,0.08)',
                              transition: 'all 0.25s',
                              transform: selected ? 'scale(1.04)' : 'scale(1)',
                            }}
                          >
                            <svc.Icon
                              sx={{
                                color: 'white',
                                fontSize: { xs: 26, md: 30 },
                                filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.25))',
                              }}
                            />
                          </Box>
                          <Typography
                            variant="body2"
                            fontWeight={700}
                            sx={{ color: selected ? '#1A1A1A' : '#222', lineHeight: 1.2, fontSize: '0.85rem' }}
                          >
                            {svc.nombre}
                          </Typography>
                          <Typography
                            variant="caption"
                            sx={{
                              color: selected ? ORANGE : '#888',
                              fontWeight: selected ? 700 : 500,
                              display: 'block',
                              mt: 0.25,
                              fontSize: '0.7rem',
                            }}
                          >
                            {svc.desc}
                          </Typography>
                        </Paper>
                      </Grid>
                    );
                  })}
                </Grid>
              </Paper>

              {/* Formulario de Dimensiones */}
              {quoteService && (
                <Grid container spacing={3} alignItems="stretch">
                  <Grid size={{ xs: 12, md: 6 }} sx={{ display: 'flex' }}>
                    <Paper
                      elevation={0}
                      sx={{
                        p: { xs: 2, md: 3 },
                        borderRadius: 3,
                        border: '1px solid #ECECEC',
                        bgcolor: '#FFFFFF',
                        boxShadow: '0 2px 8px rgba(0,0,0,0.04)',
                        width: '100%',
                        display: 'flex',
                        flexDirection: 'column',
                      }}
                    >
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 2 }}>
                        <Box
                          sx={{
                            width: 28,
                            height: 28,
                            borderRadius: '50%',
                            bgcolor: '#1A1A1A',
                            color: 'white',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontWeight: 800,
                            fontSize: '0.85rem',
                          }}
                        >
                          2
                        </Box>
                        <Typography variant="subtitle1" fontWeight={700}>
                          Ingresa las Dimensiones
                        </Typography>
                      </Box>
                      
                      {quoteService === 'dhl' ? (
                        // Para DHL: peso y dimensiones con límite de 50 kg
                        <Box>
                          <Alert severity="info" sx={{ mb: 1.5 }}>
                            <Typography variant="body2">
                              📦 <strong>Límite de peso:</strong> Máximo 50 kg por caja. Para embarques mayores, usa Aéreo China.
                            </Typography>
                          </Alert>
                          <Alert severity="warning" sx={{ mb: 1.5 }}>
                            <Typography variant="body2">
                              🏛️ <strong>Impuestos de importación:</strong> La cotización no incluye aranceles ni impuestos de aduana (IVA, IGI). Estos se determinan según la clasificación arancelaria de tu mercancía y se cobran al momento de la liberación aduanal.
                            </Typography>
                          </Alert>
                          <Alert severity="success" sx={{ mb: 2 }}>
                            <Typography variant="body2">
                              🚚 <strong>Envío a destino:</strong> <strong>Gratis</strong> en el Área Metropolitana de Monterrey. Para otras ciudades, se cotiza por separado según destino y peso.
                            </Typography>
                          </Alert>
                          <Grid container spacing={2}>
                            <Grid size={4}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Largo (cm)"
                                type="number"
                                value={cbmLargo}
                                onChange={(e) => setCbmLargo(e.target.value)}
                              />
                            </Grid>
                            <Grid size={4}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Ancho (cm)"
                                type="number"
                                value={cbmAncho}
                                onChange={(e) => setCbmAncho(e.target.value)}
                              />
                            </Grid>
                            <Grid size={4}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Alto (cm)"
                                type="number"
                                value={cbmAlto}
                                onChange={(e) => setCbmAlto(e.target.value)}
                              />
                            </Grid>
                            <Grid size={6}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Peso (kg)"
                                type="number"
                                value={cbmPeso}
                                onChange={(e) => setCbmPeso(e.target.value)}
                                error={parseFloat(cbmPeso) > 50}
                                helperText={parseFloat(cbmPeso) > 50 ? '⚠️ Excede 50 kg. Usa Aéreo China.' : 'Máximo 50 kg por caja'}
                              />
                            </Grid>
                            <Grid size={6}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Cantidad de cajas"
                                type="number"
                                value={quoteCantidad}
                                onChange={(e) => setQuoteCantidad(e.target.value)}
                              />
                            </Grid>
                          </Grid>
                        </Box>
                      ) : quoteService === 'pobox' ? (
                        // Para PO Box: dimensiones (se cotiza por volumen)
                        <Box>
                          <Alert severity="info" sx={{ mb: 2 }}>
                            <Typography variant="body2">
                              📦 PO Box se cotiza por dimensiones. Ingresa las medidas de tu paquete.
                            </Typography>
                          </Alert>
                          <Grid container spacing={2}>
                            <Grid size={4}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Largo (cm)"
                                type="number"
                                value={cbmLargo}
                                onChange={(e) => setCbmLargo(e.target.value)}
                              />
                            </Grid>
                            <Grid size={4}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Ancho (cm)"
                                type="number"
                                value={cbmAncho}
                                onChange={(e) => setCbmAncho(e.target.value)}
                              />
                            </Grid>
                            <Grid size={4}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Alto (cm)"
                                type="number"
                                value={cbmAlto}
                                onChange={(e) => setCbmAlto(e.target.value)}
                              />
                            </Grid>
                            <Grid size={6}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Cantidad de paquetes"
                                type="number"
                                value={quoteCantidad}
                                onChange={(e) => setQuoteCantidad(e.target.value)}
                              />
                            </Grid>
                            <Grid size={6}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Valor estimado (USD)"
                                type="number"
                                value={quoteValorUsd}
                                onChange={(e) => setQuoteValorUsd(e.target.value)}
                                inputProps={{ min: 0, step: 1 }}
                                helperText="Valor de la mercancía para GEX"
                              />
                            </Grid>
                          </Grid>
                        </Box>
                      ) : (
                        // Para otros servicios, dimensiones
                        <Grid container spacing={2}>
                          {quoteService === 'aereo' && (
                            <Grid size={12}>
                              <FormControl fullWidth size="small">
                                <InputLabel>Tipo de servicio aéreo</InputLabel>
                                <Select
                                  value={quoteAirSubservice}
                                  label="Tipo de servicio aéreo"
                                  onChange={(e) => setQuoteAirSubservice(e.target.value as 'tdi_aereo' | 'tdi_express')}
                                >
                                  <MenuItem value="tdi_aereo">✈️ TDI Aéreo · 10-15 días</MenuItem>
                                  <MenuItem value="tdi_express">🚀 TDI Express · 7-10 días</MenuItem>
                                </Select>
                              </FormControl>
                            </Grid>
                          )}
                          {quoteService === 'maritimo' && (
                            <Grid size={{ xs: 12, sm: quoteMaritimoMode === 'volumen' ? 6 : 12 }}>
                              <FormControl fullWidth size="small">
                                <InputLabel>Tipo de servicio marítimo</InputLabel>
                                <Select
                                  value={quoteMaritimoMode}
                                  label="Tipo de servicio marítimo"
                                  onChange={(e) => setQuoteMaritimoMode(e.target.value as 'volumen' | 'fcl_40')}
                                >
                                  <MenuItem value="volumen">📦 Por volumen (CBM)</MenuItem>
                                  <MenuItem value="fcl_40">🚢 Contenedor completo 40 pies · ~66 m³</MenuItem>
                                </Select>
                              </FormControl>
                            </Grid>
                          )}
                          {/* Contenedor dedicado: ruta y estado de entrega.
                              El precio se arma con el flete del mes de ESA ruta,
                              el costo de liberación y la utilidad, más el tramo
                              nacional del estado. Sin estos dos datos el
                              cotizador devolvía un precio suelto que llevaba
                              meses sin actualizarse (tarea 671). */}
                          {/* La ruta NO se muestra: el contenedor dedicado sale
                              por CHN-ELP-MEX y se elige sola arriba. Solo aparece
                              en el caso raro de que ELP se quede sin precio del
                              mes y haya otra ruta con el cual cotizar — ahí sí
                              hay algo que decidir y esconderlo dejaría al cliente
                              sin poder cotizar. */}
                          {quoteService === 'maritimo' && quoteMaritimoMode === 'fcl_40' && !quoteRutaId
                            && (elpOpciones?.rutas || []).filter(r => r.cotiza).length > 0 && (
                            <Grid size={{ xs: 12, sm: 6 }}>
                              <FormControl fullWidth size="small">
                                <InputLabel>Ruta</InputLabel>
                                <Select
                                  value={quoteRutaId}
                                  label="Ruta"
                                  onChange={(e) => setQuoteRutaId(Number(e.target.value))}
                                >
                                  {(elpOpciones?.rutas || []).map(r => (
                                    <MenuItem key={r.id} value={r.id} disabled={!r.cotiza}>
                                      {r.nombre} · {r.origen} → {r.destino}
                                      {!r.cotiza && ' — sin precio del mes'}
                                    </MenuItem>
                                  ))}
                                </Select>
                              </FormControl>
                            </Grid>
                          )}
                          {quoteService === 'maritimo' && quoteMaritimoMode === 'fcl_40' && (
                            <Grid size={{ xs: 12, sm: quoteRutaId ? 12 : 6 }}>
                              {/* Campo de texto que filtra al escribir, no un
                                  desplegable de 32 renglones: con 4 estados
                                  incluidos y 28 sin tarifa, bajar la lista entera
                                  para encontrar el tuyo es trabajo que no tiene
                                  por qué hacer el cliente.

                                  Los que traen la entrega incluida van PRIMERO y
                                  marcados en verde con su palomita: son los únicos
                                  4 y en una lista alfabética se pierden entre los
                                  otros 28. */}
                              <Autocomplete
                                size="small"
                                options={[...(elpOpciones?.estados || [])].sort((a, b) => {
                                  const peso = (c: string) => (c === 'incluido' ? 0 : c === 'con_tarifa' ? 1 : 2);
                                  const d = peso(a.cobertura) - peso(b.cobertura);
                                  return d !== 0 ? d : a.estado.localeCompare(b.estado, 'es');
                                })}
                                groupBy={(o) => (o.cobertura === 'incluido'
                                  ? '✅ Entrega incluida en el precio'
                                  : o.cobertura === 'con_tarifa' ? 'Con costo de entrega' : 'Consulta con tu asesor')}
                                getOptionLabel={(o) => (typeof o === 'string' ? o : o.estado)}
                                isOptionEqualToValue={(o, v) => o.estado === v.estado}
                                value={(elpOpciones?.estados || []).find(e2 => e2.estado === quoteEstado) || null}
                                onChange={(_e, v) => setQuoteEstado(v ? v.estado : '')}
                                renderOption={(props, o) => {
                                  const incluido = o.cobertura === 'incluido';
                                  const { key, ...rest } = props as any;
                                  return (
                                    <Box
                                      component="li"
                                      key={key}
                                      {...rest}
                                      sx={incluido
                                        ? { bgcolor: '#E8F5E9', borderLeft: '4px solid #2E7D32', '&:hover': { bgcolor: '#D7EDD9 !important' } }
                                        : { color: '#6B7280' }}
                                    >
                                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%' }}>
                                        {incluido && <CheckCircleIcon sx={{ fontSize: 18, color: '#2E7D32' }} />}
                                        <span style={{ fontWeight: incluido ? 800 : 400 }}>{o.estado}</span>
                                        {incluido && (
                                          <Chip label="ENTREGA INCLUIDA" size="small"
                                            sx={{ ml: 'auto', height: 20, fontSize: 10, fontWeight: 900, letterSpacing: 0.4, bgcolor: '#2E7D32', color: '#fff' }} />
                                        )}
                                        {o.cobertura === 'con_tarifa' && o.tarifa_usd != null && (
                                          <span style={{ marginLeft: 'auto', fontWeight: 700, color: '#B45309' }}>
                                            +${o.tarifa_usd.toLocaleString('en-US')} USD
                                          </span>
                                        )}
                                        {o.cobertura === 'sin_cobertura' && (
                                          <span style={{ marginLeft: 'auto', fontSize: 12, fontStyle: 'italic' }}>consulta con tu asesor</span>
                                        )}
                                      </Box>
                                    </Box>
                                  );
                                }}
                                renderInput={(params) => (
                                  <TextField
                                    {...params}
                                    label="Estado de entrega"
                                    placeholder="Escribe tu estado…"
                                    helperText={
                                      (elpOpciones?.estados || []).find(e2 => e2.estado === quoteEstado)?.cobertura === 'sin_cobertura'
                                        ? 'A ese estado todavía no tenemos tarifa de entrega: te cotizamos el contenedor. Consulta con tu asesor para más detalles.'
                                        : 'El precio del contenedor ya incluye la entrega hasta el estado que elijas.'
                                    }
                                  />
                                )}
                              />
                            </Grid>
                          )}
                          {quoteService === 'maritimo' && quoteMaritimoMode === 'volumen' && (
                            <Grid size={{ xs: 12, sm: 6 }}>
                              <TextField
                                fullWidth
                                size="small"
                                label="CBM total — opcional"
                                type="number"
                                value={quoteCbm}
                                onChange={(e) => setQuoteCbm(e.target.value)}
                                inputProps={{ step: 0.01, min: 0 }}
                                helperText="Si lo conoces, omite las dimensiones."
                              />
                            </Grid>
                          )}
                          {quoteService === 'maritimo' && quoteMaritimoMode === 'volumen' && (
                            <Grid size={{ xs: 12, sm: 6 }}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Peso total (kg) — opcional"
                                type="number"
                                value={cbmPeso}
                                onChange={(e) => setCbmPeso(e.target.value)}
                                inputProps={{ step: 0.1, min: 0 }}
                                helperText="Regla marítimo: cada 500 kg equivale a 1 CBM; se cobra el mayor entre CBM por volumen y CBM por peso."
                              />
                            </Grid>
                          )}
                          {!(quoteService === 'maritimo' && quoteMaritimoMode === 'fcl_40') && (
                            <>
                              <Grid size={4}>
                                <TextField
                                  fullWidth
                                  size="small"
                                  label="Largo (cm)"
                                  type="number"
                                  value={cbmLargo}
                                  onChange={(e) => setCbmLargo(e.target.value)}
                                />
                              </Grid>
                              <Grid size={4}>
                                <TextField
                                  fullWidth
                                  size="small"
                                  label="Ancho (cm)"
                                  type="number"
                                  value={cbmAncho}
                                  onChange={(e) => setCbmAncho(e.target.value)}
                                />
                              </Grid>
                              <Grid size={4}>
                                <TextField
                                  fullWidth
                                  size="small"
                                  label="Alto (cm)"
                                  type="number"
                                  value={cbmAlto}
                                  onChange={(e) => setCbmAlto(e.target.value)}
                                />
                              </Grid>
                            </>
                          )}
                          {quoteService === 'aereo' && (
                            <Grid size={12}>
                              <TextField
                                fullWidth
                                size="small"
                                label="Peso Real (kg)"
                                type="number"
                                value={cbmPeso}
                                onChange={(e) => setCbmPeso(e.target.value)}
                                helperText="Se usará el mayor entre peso real y volumétrico"
                              />
                            </Grid>
                          )}
                          {quoteService === 'aereo' && parseFloat(cbmPeso) > 0 && (parseFloat(cbmLargo) <= 0 || parseFloat(cbmAncho) <= 0 || parseFloat(cbmAlto) <= 0) && (
                            <Grid size={12}>
                              <Alert severity="info" sx={{ py: 0.5 }}>
                                <Typography variant="caption">
                                  ℹ️ Cotizando sólo por peso real. El precio final puede variar si el <b>peso volumétrico</b> (dimensiones) resulta mayor. Te recomendamos agregar las medidas para una cotización más precisa.
                                </Typography>
                              </Alert>
                            </Grid>
                          )}
                          <Grid size={6}>
                            <TextField
                              fullWidth
                              size="small"
                              label={quoteService === 'maritimo' && quoteMaritimoMode === 'fcl_40' ? 'Cantidad de contenedores (40 pies)' : 'Cantidad'}
                              type="number"
                              value={quoteCantidad}
                              onChange={(e) => setQuoteCantidad(e.target.value)}
                              inputProps={{ min: 1 }}
                            />
                          </Grid>
                          <Grid size={6}>
                            <TextField
                              fullWidth
                              size="small"
                              label="Valor estimado (USD)"
                              type="number"
                              value={quoteValorUsd}
                              onChange={(e) => setQuoteValorUsd(e.target.value)}
                              inputProps={{ min: 0, step: 1 }}
                              helperText="Valor de la mercancía para GEX"
                            />
                          </Grid>
                        </Grid>
                      )}
                      
                      <Alert severity="warning" sx={{ mt: 2 }}>
                        ⚠️ Los precios mostrados son referenciales y pueden variar según el <b>tipo de mercancía</b> (genérico, marca registrada, sensible, etc.). El precio final se confirma al evaluar tu envío.
                      </Alert>
                      
                      <Button
                        variant="contained"
                        fullWidth
                        onClick={handleCalculateQuote}
                        disabled={quoteLoading}
                        size="large"
                        sx={{
                          mt: 'auto',
                          py: 1.5,
                          fontSize: '1rem',
                          fontWeight: 800,
                          textTransform: 'none',
                          borderRadius: 2,
                          background: `linear-gradient(135deg, ${ORANGE} 0%, #FF7A3D 100%)`,
                          boxShadow: `0 6px 16px ${ORANGE}59`,
                          transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                          '&:hover': {
                            background: `linear-gradient(135deg, #D94A1F 0%, ${ORANGE} 100%)`,
                            transform: 'translateY(-2px)',
                            boxShadow: `0 10px 24px ${ORANGE}80`,
                          },
                          '&:disabled': {
                            background: '#CCC',
                            color: 'white',
                          },
                        }}
                        startIcon={quoteLoading ? <CircularProgress size={20} color="inherit" /> : <CalculateIcon />}
                      >
                        {quoteLoading ? 'Calculando…' : 'Calcular Cotización'}
                      </Button>
                    </Paper>
                  </Grid>

                  <Grid size={{ xs: 12, md: 6 }} sx={{ display: 'flex' }}>
                    {quoteResult ? (
                      <Paper
                        elevation={0}
                        sx={{
                          p: 0,
                          borderRadius: 3,
                          overflow: 'hidden',
                          border: `1px solid ${ORANGE}33`,
                          boxShadow: `0 12px 32px ${ORANGE}26`,
                          bgcolor: '#FFFFFF',
                          width: '100%',
                          display: 'flex',
                          flexDirection: 'column',
                          animation: 'quoteSlideIn 0.45s cubic-bezier(0.4, 0, 0.2, 1)',
                          '@keyframes quoteSlideIn': {
                            from: { opacity: 0, transform: 'translateY(12px)' },
                            to: { opacity: 1, transform: 'translateY(0)' },
                          },
                        }}
                      >
                        {/* Header naranja tipo ticket */}
                        <Box
                          sx={{
                            background: `linear-gradient(135deg, ${ORANGE} 0%, #FF7A3D 100%)`,
                            color: 'white',
                            px: 3,
                            py: 2,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                        >
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                            <CheckCircleIcon sx={{ fontSize: 22 }} />
                            <Typography variant="subtitle1" fontWeight={800}>
                              Cotización Estimada
                            </Typography>
                          </Box>
                          {quoteResult.tiempo_estimado && (
                            <Chip
                              label={String(quoteResult.tiempo_estimado)}
                              size="small"
                              sx={{
                                bgcolor: 'rgba(255,255,255,0.22)',
                                color: 'white',
                                fontWeight: 700,
                                border: '1px solid rgba(255,255,255,0.35)',
                              }}
                            />
                          )}
                        </Box>

                        {/* Precio principal */}
                        <Box sx={{ px: 3, pt: 3, pb: 2, textAlign: 'center' }}>
                          <Typography
                            variant="overline"
                            sx={{ color: '#888', letterSpacing: 1.5, fontWeight: 700 }}
                          >
                            Costo Estimado
                          </Typography>
                          <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: 1, mt: 0.5 }}>
                            <Typography
                              sx={{
                                fontSize: { xs: '2.4rem', md: '3rem' },
                                fontWeight: 900,
                                color: '#1A1A1A',
                                lineHeight: 1,
                                letterSpacing: '-1.5px',
                              }}
                            >
                              ${Number(quoteResult.precio_usd).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </Typography>
                            <Typography sx={{ fontSize: '1rem', fontWeight: 800, color: ORANGE }}>
                              USD
                            </Typography>
                          </Box>
                          <Typography variant="body2" sx={{ color: '#666', mt: 0.5 }}>
                            ≈ <strong>${Number(quoteResult.precio_mxn).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong> MXN
                          </Typography>
                          {/* Destino sin tarifa: el número de arriba es SOLO el
                              contenedor. Va pegado al precio y no al pie, porque
                              un cliente puede exigir que se le respete lo que vio
                              —ya pasó— y lo que vio tiene que decir qué le falta. */}
                          {quoteResult.nacional_pendiente && (
                            <Box sx={{ mt: 2, px: 2, py: 1.5, borderRadius: 2, bgcolor: '#FFF4E5', border: '2px solid #FFB74D', textAlign: 'left' }}>
                              <Typography variant="body2" sx={{ color: '#B45309', fontWeight: 800, mb: 0.5 }}>
                                ⚠️ Falta la entrega hasta tu ciudad
                              </Typography>
                              <Typography variant="body2" sx={{ color: '#7C4A03' }}>
                                Este precio cubre el contenedor hasta México, <strong>no el flete a {String(quoteResult.estado || 'tu estado')}</strong>.
                                Todavía no tenemos tarifa publicada para ese destino. Consulta con tu asesor para más detalles.
                              </Typography>
                            </Box>
                          )}
                        </Box>

                        {/* Línea punteada estilo ticket */}
                        <Box
                          sx={{
                            mx: 3,
                            borderTop: '1px dashed #DDD',
                            position: 'relative',
                            '&::before, &::after': {
                              content: '""',
                              position: 'absolute',
                              top: -10,
                              width: 20,
                              height: 20,
                              borderRadius: '50%',
                              bgcolor: '#F5F5F5',
                            },
                            '&::before': { left: -34 },
                            '&::after': { right: -34 },
                          }}
                        />

                        {/* Detalles — 2 columnas (mitad / mitad) */}
                        <Box sx={{ px: 3, py: 2 }}>
                          {(() => {
                            const labelSx = { color: '#666', fontSize: '0.78rem', mb: 0.25, textTransform: 'none' as const };
                            const valueSx = { fontWeight: 700, fontSize: '0.92rem', color: '#1A1A1A', lineHeight: 1.25 };
                            const items: { key: string; label: string; value: React.ReactNode }[] = [];
                            if (quoteResult.cbm_cobrable) {
                              items.push({ key: 'cbm', label: 'Volumen (CBM)', value: <Typography sx={valueSx}>{quoteResult.cbm_cobrable} m³</Typography> });
                            }
                            if (cbmLargo && cbmAncho && cbmAlto) {
                              items.push({ key: 'dims', label: 'Dimensiones (cm)', value: <Typography sx={valueSx}>{cbmLargo} × {cbmAncho} × {cbmAlto}</Typography> });
                            }
                            if (cbmPeso) {
                              items.push({ key: 'peso', label: 'Peso real', value: <Typography sx={valueSx}>{cbmPeso} kg</Typography> });
                            }
                            if (quoteResult.peso_cobrable) {
                              items.push({ key: 'pesoc', label: 'Peso cobrable', value: <Typography sx={valueSx}>{quoteResult.peso_cobrable} kg</Typography> });
                            }
                            if (quoteCantidad && parseInt(quoteCantidad) > 0) {
                              const labelCant = quoteService === 'dhl' ? 'Cantidad de cajas'
                                : quoteService === 'pobox' ? 'Cantidad de paquetes'
                                : quoteService === 'maritimo' && quoteMaritimoMode === 'fcl_40' ? 'Contenedores (40 pies)'
                                : 'Cantidad';
                              items.push({ key: 'cant', label: labelCant, value: <Typography sx={valueSx}>{quoteCantidad}</Typography> });
                            }
                            if (quoteValorUsd && parseFloat(quoteValorUsd) > 0) {
                              items.push({ key: 'valor', label: 'Valor declarado', value: <Typography sx={valueSx}>${Number(quoteValorUsd).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD</Typography> });
                            }
                            if (quoteResult.precio_por_kg) {
                              items.push({ key: 'kg', label: 'Tarifa por kg', value: <Typography sx={{ ...valueSx, color: ORANGE }}>${quoteResult.precio_por_kg} USD/kg</Typography> });
                            }
                            if (quoteResult.categoria) {
                              items.push({ key: 'cat', label: 'Categoría', value: <Typography sx={valueSx}>{quoteResult.categoria}</Typography> });
                            }
                            if (quoteResult.tipo_cambio) {
                              items.push({ key: 'tc', label: 'Tipo de cambio', value: <Typography sx={valueSx}>${quoteResult.tipo_cambio} MXN/USD</Typography> });
                            }

                            const mid = Math.ceil(items.length / 2);
                            const leftCol = items.slice(0, mid);
                            const rightCol = items.slice(mid);

                            const renderCell = (it: { key: string; label: string; value: React.ReactNode }) => (
                              <Box
                                key={it.key}
                                sx={{
                                  bgcolor: '#FAFAFA',
                                  border: '1px solid #EEE',
                                  borderRadius: 1.5,
                                  px: 1.5,
                                  py: 1,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  justifyContent: 'center',
                                  minHeight: 56,
                                }}
                              >
                                <Typography sx={labelSx}>{it.label}</Typography>
                                {it.value}
                              </Box>
                            );

                            return (
                              <Box
                                sx={{
                                  display: 'grid',
                                  gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
                                  columnGap: 1.5,
                                  rowGap: 1,
                                }}
                              >
                                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                  {leftCol.map(renderCell)}
                                </Box>
                                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                  {rightCol.map(renderCell)}
                                </Box>
                              </Box>
                            );
                          })()}
                        </Box>

                        <Box sx={{ px: 3, pb: 3, mt: 'auto' }}>
                          <Button
                            fullWidth
                            variant="contained"
                            sx={{
                              mt: 0,
                              py: 1.4,
                              fontWeight: 800,
                              fontSize: '0.95rem',
                              textTransform: 'none',
                              borderRadius: 2,
                              bgcolor: '#1A1A1A',
                              boxShadow: '0 6px 16px rgba(0,0,0,0.18)',
                              transition: 'all 0.25s',
                              '&:hover': {
                                bgcolor: '#000',
                                transform: 'translateY(-1px)',
                                boxShadow: '0 10px 22px rgba(0,0,0,0.28)',
                              },
                            }}
                            startIcon={<SendIcon />}
                            onClick={() => setFormalQuoteOpen(true)}
                          >
                            Solicitar Cotización Formal
                          </Button>
                        </Box>
                      </Paper>
                    ) : (
                      <Paper
                        elevation={0}
                        sx={{
                          p: 4,
                          textAlign: 'center',
                          borderRadius: 3,
                          border: '2px dashed #E0E0E0',
                          bgcolor: '#FAFAFA',
                          height: '100%',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'center',
                          alignItems: 'center',
                          minHeight: 320,
                        }}
                      >
                        <Box
                          sx={{
                            width: 72,
                            height: 72,
                            borderRadius: '50%',
                            bgcolor: `${ORANGE}14`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            mb: 2,
                          }}
                        >
                          <CalculateIcon sx={{ fontSize: 36, color: ORANGE }} />
                        </Box>
                        <Typography variant="subtitle1" fontWeight={700} sx={{ color: '#1A1A1A', mb: 0.5 }}>
                          Tu cotización aparecerá aquí
                        </Typography>
                        <Typography variant="body2" sx={{ color: '#888' }}>
                          Ingresa dimensiones, CBM o peso y pulsa <b>Calcular</b> para ver el costo estimado.
                        </Typography>
                      </Paper>
                    )}
                  </Grid>
                </Grid>
              )}

              {/* Tablas lado a lado: Marítimo (si aplica) + Tarifas de Referencia */}
              <Grid container spacing={3} sx={{ mt: 3 }}>
                {quoteService === 'maritimo' && maritimeTiers.length > 0 && (
                  <Grid size={{ xs: 12, md: 6 }}>
                    <Paper sx={{ p: 3, borderRadius: 2, height: '100%' }}>
                      <Typography variant="subtitle1" fontWeight="bold" gutterBottom>
                        🚢 Tabla de Precios Marítimo China · Genérico (por CBM)
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
                        Precios por metro cúbico. Pasa el cursor sobre cada fila para ver la nota.
                      </Typography>
                      <TableContainer>
                        <Table size="small">
                          <TableHead>
                            <TableRow sx={{ bgcolor: 'grey.900' }}>
                              <TableCell sx={{ color: 'white' }}><strong>RANGO CBM</strong></TableCell>
                              <TableCell sx={{ color: 'white' }}><strong>PRECIO USD/CBM</strong></TableCell>
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {maritimeTiers.filter(t => t.category === 'Generico').map((t, idx) => {
                              const max = parseFloat(t.max_cbm);
                              const maxLabel = max >= 9999 ? '∞' : `${parseFloat(t.max_cbm).toFixed(2)} m³`;
                              return (
                                <Tooltip key={`g-${idx}`} title={t.notes || ''} arrow placement="left">
                                  <TableRow hover sx={{ cursor: 'help' }}>
                                    <TableCell>{parseFloat(t.min_cbm).toFixed(2)} – {maxLabel}</TableCell>
                                    <TableCell>
                                      <Typography fontWeight="bold" color="primary.main">
                                        ${parseFloat(t.price).toFixed(2)}
                                      </Typography>
                                    </TableCell>
                                  </TableRow>
                                </Tooltip>
                              );
                            })}
                          </TableBody>
                        </Table>
                      </TableContainer>
                      {maritimeTiers.some(t => t.category === 'StartUp') && (
                        <Box sx={{ mt: 2 }}>
                          <Typography variant="subtitle2" fontWeight="bold" gutterBottom>
                            🚀 StartUp · Precio fijo (envíos pequeños ≤ 0.75 m³)
                          </Typography>
                          <TableContainer>
                            <Table size="small">
                              <TableHead>
                                <TableRow sx={{ bgcolor: 'grey.800' }}>
                                  <TableCell sx={{ color: 'white' }}><strong>RANGO CBM</strong></TableCell>
                                  <TableCell sx={{ color: 'white' }}><strong>PRECIO FIJO USD</strong></TableCell>
                                </TableRow>
                              </TableHead>
                              <TableBody>
                                {maritimeTiers.filter(t => t.category === 'StartUp').map((t, idx) => (
                                  <Tooltip key={`s-${idx}`} title={t.notes || ''} arrow placement="left">
                                    <TableRow hover sx={{ cursor: 'help' }}>
                                      <TableCell>{parseFloat(t.min_cbm).toFixed(2)} – {parseFloat(t.max_cbm).toFixed(2)} m³</TableCell>
                                      <TableCell>
                                        <Typography fontWeight="bold" color="secondary.main">
                                          ${parseFloat(t.price).toFixed(2)}
                                        </Typography>
                                      </TableCell>
                                    </TableRow>
                                  </Tooltip>
                                ))}
                              </TableBody>
                            </Table>
                          </TableContainer>
                        </Box>
                      )}
                    </Paper>
                  </Grid>
                )}

                {/* Tabla de tarifas de referencia */}
                <Grid size={{ xs: 12, md: quoteService === 'maritimo' && maritimeTiers.length > 0 ? 6 : 12 }}>
                <Paper sx={{ p: 3, borderRadius: 2, height: '100%' }}>
                {(() => {
                  const fechas = (publicRates?.servicios || [])
                    .map((s: any) => s.precio_actualizado)
                    .filter(Boolean)
                    .map((d: string) => new Date(d).getTime());
                  const ultimaAct = fechas.length > 0 ? new Date(Math.max(...fechas)) : null;
                  const diasDesde = ultimaAct ? Math.floor((Date.now() - ultimaAct.getTime()) / (1000 * 60 * 60 * 24)) : null;
                  const desactualizado = diasDesde !== null && diasDesde > 10;
                  return (
                    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5, mb: 1.5 }}>
                      <Typography variant="subtitle1" fontWeight="bold">
                        📋 Tarifas de Referencia
                      </Typography>
                      {ultimaAct && (
                        <Box
                          sx={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 0.5,
                            px: 1.25,
                            py: 0.5,
                            bgcolor: desactualizado ? '#FFF4E5' : '#E8F5E9',
                            color: desactualizado ? '#7A4F01' : '#1B5E20',
                            borderRadius: 1,
                            border: 1,
                            borderColor: desactualizado ? '#FFB74D' : '#66BB6A',
                          }}
                        >
                          <Typography variant="caption" sx={{ fontWeight: 700, color: 'inherit' }}>
                            {desactualizado
                              ? `⚠️ Precios desactualizados (${diasDesde} días sin cambios)`
                              : `✓ Precios actualizados: ${ultimaAct.toLocaleString('es-MX', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}`}
                          </Typography>
                        </Box>
                      )}
                    </Box>
                  );
                })()}
                {ratesLoading ? (
                  <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
                    <CircularProgress />
                  </Box>
                ) : (
                  <TableContainer>
                    <Table size="small">
                      <TableHead>
                        <TableRow sx={{ bgcolor: 'grey.900' }}>
                          <TableCell sx={{ color: 'white' }}><strong>SERVICIO</strong></TableCell>
                          <TableCell sx={{ color: 'white' }}><strong>TIEMPO</strong></TableCell>
                          <TableCell sx={{ color: 'white' }}><strong>PRECIO</strong></TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {publicRates?.servicios?.map((svc: { id: string; nombre: string; icono: string; tiempo_estimado: string; precio_base_usd: number; precio_base_mxn: number; unidad: string; notas: string; precio_actualizado?: string | null }) => (
                          <Tooltip key={svc.id} title={svc.notas || ''} arrow placement="left">
                            <TableRow hover sx={{ cursor: 'help' }}>
                              <TableCell>
                                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                  <Typography sx={{ fontSize: '1.2rem' }}>{svc.icono}</Typography>
                                  <Typography fontWeight="bold">{svc.nombre}</Typography>
                                </Box>
                              </TableCell>
                              <TableCell>{svc.tiempo_estimado}</TableCell>
                              <TableCell>
                                <Typography fontWeight="bold" color="primary.main">
                                  ${svc.precio_base_usd.toFixed(2)} USD/{svc.unidad}
                                </Typography>
                              </TableCell>
                            </TableRow>
                          </Tooltip>
                        )) || (
                          <>
                            <Tooltip title="Ideal para volúmenes grandes" arrow placement="left">
                              <TableRow hover sx={{ cursor: 'help' }}>
                                <TableCell>
                                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                    <BoatIcon sx={{ color: '#00BCD4' }} /> Marítimo China
                                  </Box>
                                </TableCell>
                                <TableCell>45-60 días</TableCell>
                                <TableCell>
                                  <Typography fontWeight="bold" color="primary.main">Desde $39 USD/Paquete</Typography>
                                </TableCell>
                              </TableRow>
                            </Tooltip>
                            <Tooltip title="Para envíos urgentes" arrow placement="left">
                              <TableRow hover sx={{ cursor: 'help' }}>
                                <TableCell>
                                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                    <FlightIcon sx={{ color: ORANGE }} /> Aéreo China
                                  </Box>
                                </TableCell>
                                <TableCell>10-15 días</TableCell>
                                <TableCell>
                                  <Typography fontWeight="bold" color="primary.main">Desde $8 USD/kg</Typography>
                                </TableCell>
                              </TableRow>
                            </Tooltip>
                            <Tooltip title="Compras Amazon, eBay" arrow placement="left">
                              <TableRow hover sx={{ cursor: 'help' }}>
                                <TableCell>
                                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                    <PostOfficeIcon sx={{ color: BLUE }} /> PO Box USA
                                  </Box>
                                </TableCell>
                                <TableCell>5-10 días</TableCell>
                                <TableCell>
                                  <Typography fontWeight="bold" color="primary.main">Desde $3.50 USD/lb</Typography>
                                </TableCell>
                              </TableRow>
                            </Tooltip>
                            <Tooltip title="Liberación en Monterrey" arrow placement="left">
                              <TableRow hover sx={{ cursor: 'help' }}>
                                <TableCell>
                                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                    <TruckIcon sx={{ color: '#FFCC00' }} /> Despacho Aduanal MTY
                                  </Box>
                                </TableCell>
                                <TableCell>1-3 días</TableCell>
                                <TableCell>
                                  <Typography fontWeight="bold" color="primary.main">Desde $145 USD</Typography>
                                </TableCell>
                              </TableRow>
                            </Tooltip>
                          </>
                        )}
                      </TableBody>
                    </Table>
                  </TableContainer>
                )}
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                  * Precios de referencia. Tipo de cambio actual: ${Number(publicRates?.tipo_cambio || 0).toFixed(4)} MXN/USD. Consulta cotización exacta.
                </Typography>
              </Paper>
              </Grid>
              </Grid>
            </Box>
          )}

          {/* Tab: Mi Cuenta */}
          {activeTab === 2 && (
            <Box>
              <Grid container spacing={3}>
                <Grid size={{ xs: 12, md: 5 }}>
                  {/* Wallet / Monedero */}
                  <Paper sx={{ p: 3, mb: 3, borderRadius: 2 }}>
                    <Typography variant="h6" fontWeight="bold" gutterBottom>
                      {t('cd.account.walletTitle')}
                    </Typography>
                    <Divider sx={{ my: 2 }} />
                    
                    {/* Referencia de fondeo de cartera.
                        Sustituye a la CLABE virtual de Openpay: esa nunca se
                        aprovisionó, así que el bloque quedaba oculto y el cliente
                        no tenía forma de meterle dinero a su cartera. Esta
                        referencia es fija —siempre la misma— y lo que deposite
                        con ella se le abona al Disponible general. */}
                    {fundingRef?.configurada && fundingRef.banco && (
                      <Alert severity="success" icon={false} sx={{ mb: 2 }}>
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                          <Box>
                            <Typography variant="caption">Tu referencia para fondear</Typography>
                            <Typography variant="h6" fontWeight="bold" fontFamily="monospace" sx={{ letterSpacing: 1 }}>
                              {fundingRef.reference}
                            </Typography>
                          </Box>
                          <Tooltip title="Copiar referencia">
                            <IconButton size="small" onClick={() => copyClabe(fundingRef.reference)}>
                              <CopyIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        </Box>
                        <Divider sx={{ my: 1 }} />
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <Box>
                            <Typography variant="caption" color="text.secondary">
                              CLABE {fundingRef.banco.bank_name} · {fundingRef.banco.beneficiario}
                            </Typography>
                            <Typography variant="body2" fontWeight="bold" fontFamily="monospace">
                              {fundingRef.banco.bank_clabe}
                            </Typography>
                          </Box>
                          <Tooltip title={t('cd.account.copyClabe')}>
                            <IconButton size="small" onClick={() => copyClabe(fundingRef.banco!.bank_clabe)}>
                              <CopyIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        </Box>
                        <Typography variant="caption" sx={{ display: 'block', mt: 1 }}>
                          Transfiere a esa CLABE poniendo <strong>{fundingRef.reference}</strong> como concepto.
                          El monto se abona a tu saldo disponible y lo puedes usar en cualquier servicio.
                          Siempre es la misma referencia: guárdala en tu banco.
                        </Typography>
                      </Alert>
                    )}
                    
                    {/* Total = suma de Cotizaciones Generadas Pendientes de Pago.
                        Click → abre modal con detalle de cada cotización. */}
                    <Paper
                      onClick={() => {
                        if ((pendingPayments?.invoices?.length || 0) > 0) {
                          setShowPendingPayments(true);
                          loadPaymentOrders();
                        }
                      }}
                      sx={{
                        p: 2.5,
                        mb: 2,
                        background: (pendingPayments?.totalPending || 0) > 0
                          ? 'linear-gradient(135deg, #F05A28 0%, #d94d1f 100%)'
                          : 'linear-gradient(135deg, #4CAF50 0%, #388E3C 100%)',
                        textAlign: 'center',
                        borderRadius: 2,
                        cursor: (pendingPayments?.invoices?.length || 0) > 0 ? 'pointer' : 'default',
                        transition: 'all 0.2s',
                        '&:hover': (pendingPayments?.invoices?.length || 0) > 0
                          ? { transform: 'translateY(-2px)', boxShadow: 4 }
                          : undefined,
                      }}
                    >
                      <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.85)' }}>
                        💼 Total Cotizaciones Pendientes
                      </Typography>
                      <Typography variant="h4" fontWeight="bold" sx={{ color: 'white', my: 0.5 }}>
                        {formatCurrency(pendingPayments?.totalPending || 0)}
                      </Typography>
                      <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.8)' }}>
                        {(pendingPayments?.invoices?.length || 0) > 0
                          ? `${pendingPayments?.invoices?.length} cotización(es) · Click para ver detalle`
                          : 'Sin cotizaciones pendientes'}
                      </Typography>
                    </Paper>

                    {/* Órdenes de Pago e Historial - INLINE (antes estaba dentro de un modal) */}
                    <Paper sx={{ mb: 2, borderRadius: 2, overflow: 'hidden', border: '1px solid #eee' }}>
                      {renderPaymentOrdersTabs()}
                    </Paper>

                    {(() => {
                      const hasAnyCredit = (serviceCreditsTotals?.credit_limit || 0) > 0
                        || (serviceCredits || []).some((c: any) => Number(c?.credit_limit || 0) > 0)
                        || !!walletStatus?.has_credit;
                      return (
                    <Grid container spacing={2}>
                      <Grid size={hasAnyCredit ? 6 : 12}>
                        {(() => {
                          // Dos bolsas: el monedero general (wallet_balance, sirve para
                          // cualquier servicio) y los excedentes de pago, que solo se
                          // pueden usar en el servicio que los generó. El total suma las
                          // dos y el desglose vive en el tooltip para no romper la tarjeta.
                          const general = Number(walletStatus?.wallet_balance || stats?.financiero.saldo_favor || 0);
                          // Solo se suma lo que está en la misma moneda que el monedero;
                          // un saldo en USD se lista aparte en vez de inflar el total.
                          const enMxn = serviceSaldos.filter((sv) => (sv.currency || 'MXN') === 'MXN');
                          const otraMoneda = serviceSaldos.filter((sv) => (sv.currency || 'MXN') !== 'MXN');
                          const totalMxn = enMxn.reduce((acc, sv) => acc + Number(sv.saldo || 0), 0);
                          const hayDesglose = serviceSaldos.length > 0;

                          const card = (
                            <Paper
                              sx={{
                                p: 2,
                                bgcolor: GREEN + '20',
                                textAlign: 'center',
                                borderRadius: 2,
                                display: 'flex',
                                flexDirection: 'column',
                                justifyContent: 'center',
                                alignItems: 'center',
                                gap: 1,
                                minHeight: 120,
                                cursor: hayDesglose ? 'help' : 'default',
                              }}
                            >
                              <Typography variant="caption" color="text.secondary">{t('cd.account.balanceFavor')}</Typography>
                              <Typography variant="h5" fontWeight="bold" color="success.main">
                                {formatCurrency(general + totalMxn)}
                              </Typography>
                              {hayDesglose && (
                                <Typography variant="caption" sx={{ color: 'text.secondary', fontStyle: 'italic' }}>
                                  Incluye saldo por servicio · pasa el mouse
                                </Typography>
                              )}
                            </Paper>
                          );

                          if (!hayDesglose) return card;

                          return (
                            <Tooltip
                              arrow
                              placement="top"
                              enterTouchDelay={0}
                              leaveTouchDelay={4000}
                              title={
                                <Box sx={{ p: 0.5, minWidth: 220 }}>
                                  <Typography variant="caption" sx={{ fontWeight: 700, display: 'block', mb: 0.5 }}>
                                    Desglose de tu saldo
                                  </Typography>
                                  <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
                                    <Typography variant="caption">Disponible general</Typography>
                                    <Typography variant="caption" sx={{ fontWeight: 700 }}>{formatCurrency(general)}</Typography>
                                  </Box>
                                  {enMxn.map((sv) => (
                                    <Box key={sv.servicio} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
                                      <Typography variant="caption">{sv.servicioNombre}</Typography>
                                      <Typography variant="caption" sx={{ fontWeight: 700 }}>{formatCurrency(Number(sv.saldo))}</Typography>
                                    </Box>
                                  ))}
                                  {otraMoneda.map((sv) => (
                                    <Box key={sv.servicio} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
                                      <Typography variant="caption">{sv.servicioNombre}</Typography>
                                      <Typography variant="caption" sx={{ fontWeight: 700 }}>
                                        {formatCurrency(Number(sv.saldo), sv.currency)}
                                      </Typography>
                                    </Box>
                                  ))}
                                  <Typography variant="caption" sx={{ display: 'block', mt: 0.75, opacity: 0.85 }}>
                                    El saldo de un servicio solo se puede usar en órdenes de ese mismo servicio.
                                  </Typography>
                                </Box>
                              }
                            >
                              {card}
                            </Tooltip>
                          );
                        })()}
                      </Grid>
                      {hasAnyCredit && (
                      <Grid size={6}>
                        <Paper
                          onClick={() => { setShowCreditsModal(true); loadServiceCredits(); }}
                          sx={{
                            p: 2,
                            bgcolor: 'grey.50',
                            textAlign: 'center',
                            borderRadius: 2,
                            cursor: 'pointer',
                            transition: 'all 0.2s',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'center',
                            alignItems: 'center',
                            gap: 1,
                            minHeight: 120,
                            '&:hover': { bgcolor: ORANGE + '15', transform: 'translateY(-2px)', boxShadow: 2 },
                          }}
                        >
                          <Chip
                            label="Crédito activo"
                            size="small"
                            sx={{
                              bgcolor: ORANGE,
                              color: '#fff',
                              fontWeight: 700,
                              fontSize: '0.75rem',
                              px: 1,
                            }}
                          />
                          <Typography variant="caption" sx={{ color: ORANGE, fontWeight: 600 }}>
                            Ver detalle por servicio →
                          </Typography>
                        </Paper>
                      </Grid>
                      )}
                    </Grid>
                      );
                    })()}

                    {/* Crédito si lo tiene */}
                    {walletStatus?.has_credit && (
                      <Box sx={{ mt: 2, p: 2, bgcolor: 'grey.50', borderRadius: 2 }}>
                        <Typography variant="subtitle2" gutterBottom>📈 {t('cd.account.creditLine')}</Typography>
                        <Grid container spacing={1}>
                          <Grid size={6}>
                            <Typography variant="caption">{t('cd.account.available')}</Typography>
                            <Typography variant="body1" fontWeight="bold" color="success.main">
                              {formatCurrency(walletStatus.available_credit)}
                            </Typography>
                          </Grid>
                          <Grid size={6}>
                            <Typography variant="caption">{t('cd.account.used')}</Typography>
                            <Typography variant="body1" fontWeight="bold" color="warning.main">
                              {formatCurrency(walletStatus.used_credit)}
                            </Typography>
                          </Grid>
                        </Grid>
                        {walletStatus.is_credit_blocked && (
                          <Alert severity="error" sx={{ mt: 1 }}>{t('cd.account.creditBlocked')}</Alert>
                        )}
                      </Box>
                    )}

                    {/* Último pago */}
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 2, pt: 1, borderTop: '1px solid #eee' }}>
                      <Typography variant="caption" color="text.secondary">{t('cd.account.lastPayment')}</Typography>
                      <Typography variant="caption" fontWeight="bold">{stats?.financiero.ultimo_pago || 'N/A'}</Typography>
                    </Box>
                  </Paper>

                  {/* 🎁 Invita y Gana $500 */}
                  <Paper sx={{ p: 3, mb: 3, borderRadius: 2, background: 'linear-gradient(135deg, #FFF8E1 0%, #FFF3E0 100%)', border: '1px solid #FFE0B2' }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
                      <GiftIcon sx={{ color: ORANGE, fontSize: 28 }} />
                      <Box>
                        <Typography variant="h6" fontWeight="bold" sx={{ color: '#E65100' }}>
                          ¡Invita y Gana $500!
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          Por cada amigo que haga su primer envío, tú ganas $500 MXN
                        </Typography>
                      </Box>
                    </Box>
                    <Divider sx={{ mb: 2 }} />

                    {/* Código de referido */}
                    <Box sx={{ mb: 2 }}>
                      <Typography variant="caption" color="text.secondary" sx={{ mb: 0.5, display: 'block' }}>
                        Tu código de referido
                      </Typography>
                      <Paper
                        variant="outlined"
                        sx={{
                          p: 1.5,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          bgcolor: 'white',
                          borderRadius: 2,
                          border: '2px dashed',
                          borderColor: ORANGE,
                        }}
                      >
                        <Typography variant="h5" fontWeight="bold" fontFamily="monospace" sx={{ color: ORANGE, letterSpacing: 2 }}>
                          {referralCode || '---'}
                        </Typography>
                        <Tooltip title="Copiar código">
                          <IconButton
                            size="small"
                            onClick={() => {
                              if (referralCode) {
                                navigator.clipboard.writeText(referralCode);
                                setSnackbar({ open: true, message: '✅ Código copiado', severity: 'success' });
                              }
                            }}
                          >
                            <CopyIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </Paper>
                    </Box>

                    {/* Botón WhatsApp */}
                    <Button
                      variant="contained"
                      fullWidth
                      size="large"
                      onClick={() => {
                        const baseUrl = window.location.origin;
                        const shareUrl = `${baseUrl}/?ref=${encodeURIComponent(referralCode)}`;
                        const msg = `🎁 ¡Te invito a EntregaX! Regístrate con mi código *${referralCode}* para que yo gane *$500 MXN* de saldo cuando hagas tu primer envío.\n\n📦 Los mejores precios en envíos desde USA, China y más.\n\n👉 ${shareUrl}`;
                        window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
                      }}
                      disabled={!referralCode}
                      sx={{
                        mb: 1.5,
                        background: '#25D366',
                        '&:hover': { background: '#1EBE5A' },
                        fontWeight: 'bold',
                        fontSize: '0.95rem',
                        borderRadius: 2,
                        textTransform: 'none',
                      }}
                      startIcon={
                        <Box component="img" src="https://upload.wikimedia.org/wikipedia/commons/6/6b/WhatsApp.svg" sx={{ width: 22, height: 22 }} />
                      }
                    >
                      Compartir por WhatsApp
                    </Button>

                    {/* Botón copiar link */}
                    <Button
                      variant="outlined"
                      fullWidth
                      size="small"
                      onClick={() => {
                        const baseUrl = window.location.origin;
                        const shareUrl = `${baseUrl}/?ref=${encodeURIComponent(referralCode)}`;
                        navigator.clipboard.writeText(shareUrl);
                        setSnackbar({ open: true, message: '✅ Link de invitación copiado', severity: 'success' });
                      }}
                      disabled={!referralCode}
                      startIcon={<ShareIcon />}
                      sx={{ mb: 2, textTransform: 'none' }}
                    >
                      Copiar link de invitación
                    </Button>

                    {/* Stats mini */}
                    <Grid container spacing={1} sx={{ mb: 1 }}>
                      <Grid size={4}>
                        <Paper sx={{ p: 1, textAlign: 'center', bgcolor: 'white', borderRadius: 1.5 }}>
                          <PeopleIcon sx={{ color: ORANGE, fontSize: 20 }} />
                          <Typography variant="h6" fontWeight="bold">{referralStats.total}</Typography>
                          <Typography variant="caption" color="text.secondary">Invitados</Typography>
                        </Paper>
                      </Grid>
                      <Grid size={4}>
                        <Paper sx={{ p: 1, textAlign: 'center', bgcolor: 'white', borderRadius: 1.5 }}>
                          <CheckCircleIcon sx={{ color: GREEN, fontSize: 20 }} />
                          <Typography variant="h6" fontWeight="bold" color="success.main">{referralStats.validated}</Typography>
                          <Typography variant="caption" color="text.secondary">Validados</Typography>
                        </Paper>
                      </Grid>
                      <Grid size={4}>
                        <Paper sx={{ p: 1, textAlign: 'center', bgcolor: 'white', borderRadius: 1.5 }}>
                          <MoneyIcon sx={{ color: GREEN, fontSize: 20 }} />
                          <Typography variant="h6" fontWeight="bold" color="success.main">
                            {new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 }).format(referralStats.earnings)}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">Ganado</Typography>
                        </Paper>
                      </Grid>
                    </Grid>

                    {/* Lista de referidos */}
                    {myReferrals.length > 0 && (
                      <Box sx={{ mt: 2 }}>
                        <Typography variant="subtitle2" gutterBottom>Mis Referidos</Typography>
                        {myReferrals.slice(0, 5).map((ref: any, idx: number) => (
                          <Box
                            key={idx}
                            sx={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              py: 0.8,
                              borderBottom: idx < Math.min(myReferrals.length, 5) - 1 ? '1px solid #eee' : 'none',
                            }}
                          >
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                              <PersonIcon sx={{ fontSize: 18, color: 'text.secondary' }} />
                              <Typography variant="body2">{ref.nombre || ref.name || 'Usuario'}</Typography>
                            </Box>
                            <Chip
                              label={ref.estado === 'validado' ? '✅ Validado' : ref.estado === 'registrado' ? '⏳ Pendiente' : ref.estado}
                              size="small"
                              color={ref.estado === 'validado' ? 'success' : 'warning'}
                              variant="filled"
                              sx={{ fontSize: '0.7rem' }}
                            />
                          </Box>
                        ))}
                      </Box>
                    )}
                  </Paper>

                  {/* Mis Métodos de Pago */}
                  <Paper sx={{ p: 3, mb: 3, borderRadius: 2 }}>
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                      <Typography variant="h6" fontWeight="bold">
                        {t('cd.account.paymentMethodsTitle')}
                      </Typography>
                      <IconButton color="primary" onClick={() => setShowAddPaymentMethod(true)}>
                        <AddIcon />
                      </IconButton>
                    </Box>
                    <Divider sx={{ mb: 2 }} />
                    
                    {paymentMethods.length === 0 ? (
                      <Box sx={{ textAlign: 'center', py: 2 }}>
                        <CreditCardIcon sx={{ fontSize: 40, color: 'text.disabled', mb: 1 }} />
                        <Typography variant="body2" color="text.secondary">
                          {t('cd.account.noPaymentMethods')}
                        </Typography>
                        <Button 
                          variant="outlined" 
                          size="small" 
                          sx={{ mt: 1 }}
                          onClick={() => setShowAddPaymentMethod(true)}
                        >
                          {t('cd.account.addMethod')}
                        </Button>
                      </Box>
                    ) : (
                      paymentMethods.map((pm) => (
                        <Paper
                          key={pm.id} 
                          variant="outlined"
                          sx={{ 
                            p: 2,
                            mb: 1.5,
                            borderRadius: 2,
                            border: pm.is_default ? '2px solid' : '1px solid',
                            borderColor: pm.is_default ? 'primary.main' : 'divider',
                          }}
                        >
                          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                              <Avatar sx={{ bgcolor: pm.type === 'paypal' ? '#003087' : pm.type === 'card' ? '#1976d2' : '#4caf50', width: 40, height: 40 }}>
                                {pm.type === 'card' && <CreditCardIcon />}
                                {pm.type === 'paypal' && <PaymentIcon />}
                                {pm.type === 'bank_transfer' && <AccountBalanceIcon />}
                              </Avatar>
                              <Box>
                                <Typography variant="body2" fontWeight="bold">
                                  {pm.alias}
                                </Typography>
                                <Typography variant="caption" color="text.secondary">
                                  {pm.type === 'card' && `•••• •••• •••• ${pm.last_four}`}
                                  {pm.type === 'paypal' && pm.paypal_email}
                                  {pm.type === 'bank_transfer' && `${pm.bank_name} •••• ${pm.clabe?.slice(-4)}`}
                                </Typography>
                              </Box>
                            </Box>
                            <IconButton 
                              size="small" 
                              color="error"
                              onClick={async () => {
                                try {
                                  await api.delete(`/payment-methods/${pm.id}`);
                                  setPaymentMethods(prev => prev.filter(p => p.id !== pm.id));
                                  setSnackbar({ open: true, message: t('cd.snackbar.paymentMethodDeleted'), severity: 'success' });
                                } catch {
                                  setSnackbar({ open: true, message: t('cd.snackbar.deleteError'), severity: 'error' });
                                }
                              }}
                            >
                              <DeleteIcon fontSize="small" />
                            </IconButton>
                          </Box>
                          {pm.is_default ? (
                            <Chip label={t('cd.account.defaultLabel')} size="small" color="warning" sx={{ mt: 1, fontSize: '0.7rem' }} />
                          ) : (
                            <Typography 
                              variant="caption" 
                              color="primary" 
                              sx={{ mt: 0.5, display: 'block', cursor: 'pointer', '&:hover': { textDecoration: 'underline' } }}
                              onClick={async () => {
                                try {
                                  await api.put(`/payment-methods/${pm.id}/default`);
                                  setPaymentMethods(prev => prev.map(p => ({
                                    ...p,
                                    is_default: p.id === pm.id
                                  })));
                                  setSnackbar({ open: true, message: t('cd.snackbar.defaultMethodUpdated'), severity: 'success' });
                                } catch {
                                  setSnackbar({ open: true, message: t('cd.snackbar.updateError'), severity: 'error' });
                                }
                              }}
                            >
                              {t('cd.account.setDefault')}
                            </Typography>
                          )}
                        </Paper>
                      ))
                    )}
                  </Paper>
                </Grid>

                <Grid size={{ xs: 12, md: 7 }}>
                  {/* PREFERENCIAS DE ENVÍO — Enviar sin instrucciones (tarea 1189) */}
                  <Paper sx={{ p: 3, mb: 3, borderRadius: 2 }}>
                    <Typography variant="h6" fontWeight="bold" gutterBottom>
                      🚚 Preferencias de envío (PO Box)
                    </Typography>
                    <Divider sx={{ mb: 2 }} />
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
                      <Box sx={{ minWidth: 0 }}>
                        <Typography variant="body1" fontWeight={700}>
                          Enviar sin instrucciones
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          {envioSinInstrBloqueado
                            ? 'Apagado: tus cajas esperan a que les pongas instrucciones antes de salir (para reempaque o pickup).'
                            : 'Encendido: tus cajas viajan a Monterrey sin esperar; el destino se captura al llegar.'}
                        </Typography>
                      </Box>
                      <Switch
                        color="success"
                        checked={!envioSinInstrBloqueado}
                        disabled={envioSinInstrLoading}
                        onChange={(e) => handleToggleEnvioSinInstr(e.target.checked)}
                      />
                    </Box>
                  </Paper>

                  {/* MIS DIRECCIONES DE ENTREGA */}
                  <Paper id="addresses-section" sx={{ p: 3, mb: 3, borderRadius: 2 }}>
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                      <Typography variant="h6" fontWeight="bold">
                        {t('cd.account.addressesTitle')}
                      </Typography>
                      <Button 
                        variant="contained" 
                        size="small"
                        startIcon={<AddIcon />}
                        sx={{ bgcolor: ORANGE }}
                        onClick={() => {
                          setEditingAddress(null);
                          setColonyOptions([]);
                          setAddressForm({
                            alias: '',
                            first_name: '',
                            last_name: '',
                            street: '',
                            exterior_number: '',
                            interior_number: '',
                            colony: '',
                            city: '',
                            state: '',
                            zip_code: '',
                            country: 'México',
                            country_code: '+52',
                            phone: '',
                            reference: '',
                            reception_hours: '',
                            is_ocurre: false,
                            service_types: [],
                            carrier_config: {} as Record<string, string>,
                          });
                          setAddressModalOpen(true);
                        }}
                      >
                        {t('cd.account.newAddress')}
                      </Button>
                    </Box>
                    <Divider sx={{ mb: 2 }} />

                    {deliveryAddresses.length === 0 ? (
                      <Box sx={{ textAlign: 'center', py: 4 }}>
                        <LocationOnIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }} />
                        <Typography color="text.secondary">{t('cd.account.noAddresses')}</Typography>
                        <Typography variant="body2" color="text.secondary">
                          {t('cd.account.addAddressPrompt')}
                        </Typography>
                      </Box>
                    ) : (
                      <Grid container spacing={2}>
                        {deliveryAddresses.map((addr) => (
                          <Grid size={{ xs: 12, sm: 6 }} key={addr.id}>
                            <Card 
                              variant="outlined" 
                              sx={{ 
                                borderColor: addr.is_default ? ORANGE : 'divider',
                                position: 'relative',
                              }}
                            >
                              {addr.is_default && (
                                <Chip 
                                  icon={<StarIcon />}
                                  label={t('cd.account.mainChip')} 
                                  size="small" 
                                  color="warning"
                                  sx={{ position: 'absolute', top: 8, right: 8 }}
                                />
                              )}
                              <CardContent>
                                <Typography variant="subtitle1" fontWeight="bold">{addr.alias}</Typography>
                                <Typography variant="body2" color="text.secondary">
                                  {addr.contact_name && `${addr.contact_name} • `}{addr.phone}
                                </Typography>
                                <Typography variant="body2" sx={{ mt: 1 }}>
                                  {addr.street} {addr.exterior_number}
                                  {addr.interior_number && ` Int. ${addr.interior_number}`}
                                </Typography>
                                <Typography variant="body2">
                                  {addr.colony && `${addr.colony}, `}
                                  {addr.city}, {addr.state} {addr.zip_code}
                                </Typography>
                                {addr.reference && (
                                  <Typography variant="caption" color="text.secondary">
                                    Ref: {addr.reference}
                                  </Typography>
                                )}
                                {addr.reception_hours && (
                                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                                    🕐 {addr.reception_hours}
                                  </Typography>
                                )}
                                {/* Servicios asignados con paquetería */}
                                {addr.default_for_service && (
                                  <Box sx={{ display: 'flex', gap: 0.5, mt: 1, flexWrap: 'wrap' }}>
                                    {addr.default_for_service.split(',').map(svc => {
                                      const svcMap: Record<string, { label: string; color: string }> = {
                                        air: { label: '✈️ Aéreo', color: '#2196F3' },
                                        maritime: { label: '🚢 Marítimo', color: '#00897B' },
                                        dhl: { label: '📮 Lib. MTY', color: '#D32F2F' },
                                        usa: { label: '📦 PO Box', color: '#F05A28' },
                                        all: { label: '🌐 Todos', color: '#333' },
                                      };
                                      const trimmed = svc.trim();
                                      const info = svcMap[trimmed] || { label: trimmed, color: '#666' };
                                      // Show carrier name if configured
                                      const carrierKey = addr.carrier_config?.[trimmed];
                                      const carrierLabel = carrierKey ? ` → ${carrierKey}` : '';
                                      return (
                                        <Chip
                                          key={svc}
                                          label={`${info.label}${carrierLabel}`}
                                          size="small"
                                          sx={{ bgcolor: info.color, color: 'white', fontSize: '0.7rem', height: 22 }}
                                        />
                                      );
                                    })}
                                  </Box>
                                )}
                                <Box sx={{ display: 'flex', gap: 0.5, mt: 1 }}>
                                  <IconButton size="small" onClick={() => handleEditAddress(addr)}>
                                    <EditIcon fontSize="small" />
                                  </IconButton>
                                  <IconButton size="small" color="error" onClick={() => handleDeleteAddress(addr.id)}>
                                    <DeleteIcon fontSize="small" />
                                  </IconButton>
                                </Box>
                              </CardContent>
                            </Card>
                          </Grid>
                        ))}
                      </Grid>
                    )}
                  </Paper>

                  {/* DATOS FISCALES */}
                  <Paper sx={{ p: 3, mb: 3, borderRadius: 2 }}>
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                      <Typography variant="h6" fontWeight="bold">
                        📄 {t('cd.account.fiscalTitle')}
                      </Typography>
                      <IconButton 
                        color="primary" 
                        onClick={() => {
                          // Pre-llenar datos existentes si los hay
                          if (fiscalData) {
                            setInvoiceData({
                              razon_social: fiscalData.fiscal_razon_social || '',
                              rfc: fiscalData.fiscal_rfc || '',
                              codigo_postal: fiscalData.fiscal_codigo_postal || '',
                              regimen_fiscal: fiscalData.fiscal_regimen_fiscal || '',
                              uso_cfdi: fiscalData.fiscal_uso_cfdi || '',
                              email: '' // Se tomará del usuario actual
                            });
                          }
                          setFiscalModalOpen(true);
                        }}
                      >
                        <EditIcon />
                      </IconButton>
                    </Box>
                    <Divider sx={{ mb: 2 }} />
                    
                    {fiscalData && fiscalData.hasCompleteData ? (
                      <Box>
                        <Alert severity="success" sx={{ mb: 2 }}>
                          <Typography variant="body2">
                            <strong>{t('cd.account.fiscalComplete')}</strong><br/>
                            {t('cd.account.fiscalAutoInvoice')}
                          </Typography>
                        </Alert>
                        
                        <Box sx={{ mb: 1.5 }}>
                          <Typography variant="caption" color="text.secondary">Razón Social</Typography>
                          <Typography variant="body2" fontWeight="bold">
                            {fiscalData.fiscal_razon_social}
                          </Typography>
                        </Box>
                        
                        <Grid container spacing={2}>
                          <Grid size={6}>
                            <Typography variant="caption" color="text.secondary">RFC</Typography>
                            <Typography variant="body2" fontWeight="bold" fontFamily="monospace">
                              {fiscalData.fiscal_rfc}
                            </Typography>
                          </Grid>
                          <Grid size={6}>
                            <Typography variant="caption" color="text.secondary">Código Postal</Typography>
                            <Typography variant="body2" fontWeight="bold">
                              {fiscalData.fiscal_codigo_postal}
                            </Typography>
                          </Grid>
                        </Grid>
                        
                        <Box sx={{ mt: 1.5 }}>
                          <Typography variant="caption" color="text.secondary">Régimen Fiscal</Typography>
                          <Typography variant="body2" fontWeight="bold">
                            {(() => {
                              const REGIMENES_SAT: Record<string, string> = {
                                '601': '601 - General de Ley Personas Morales',
                                '603': '603 - Personas Morales con Fines no Lucrativos',
                                '605': '605 - Sueldos y Salarios e Ingresos Asimilados a Salarios',
                                '606': '606 - Arrendamiento',
                                '607': '607 - Régimen de Enajenación o Adquisición de Bienes',
                                '608': '608 - Demás ingresos',
                                '610': '610 - Residentes en el Extranjero sin Establecimiento Permanente',
                                '611': '611 - Ingresos por Dividendos (socios y accionistas)',
                                '612': '612 - Personas Físicas con Actividades Empresariales y Profesionales',
                                '614': '614 - Ingresos por intereses',
                                '615': '615 - Régimen de los ingresos por obtención de premios',
                                '616': '616 - Sin obligaciones fiscales',
                                '620': '620 - Sociedades Cooperativas de Producción',
                                '621': '621 - Incorporación Fiscal',
                                '622': '622 - Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras',
                                '623': '623 - Opcional para Grupos de Sociedades',
                                '624': '624 - Coordinados',
                                '625': '625 - Actividades Empresariales con plataformas tecnológicas',
                                '626': '626 - Régimen Simplificado de Confianza (RESICO)',
                              };
                              const key = String(fiscalData.fiscal_regimen_fiscal || '').trim();
                              return REGIMENES_SAT[key] || (key || t('cd.account.notConfigured'));
                            })()}
                          </Typography>
                        </Box>
                        
                        <Box sx={{ mt: 1.5 }}>
                          <Typography variant="caption" color="text.secondary">Uso de CFDI</Typography>
                          <Typography variant="body2" fontWeight="bold">
                            {fiscalData.fiscal_uso_cfdi === 'G03' && 'G03 - Gastos en general'}
                            {fiscalData.fiscal_uso_cfdi === 'G01' && 'G01 - Adquisición de mercancías'}
                            {fiscalData.fiscal_uso_cfdi === 'G02' && 'G02 - Devoluciones, descuentos o bonificaciones'}
                            {fiscalData.fiscal_uso_cfdi === 'I04' && 'I04 - Compra de divisas'}
                            {fiscalData.fiscal_uso_cfdi === 'P01' && 'P01 - Por definir'}
                            {fiscalData.fiscal_uso_cfdi === 'S01' && 'S01 - Sin efectos fiscales'}
                            {!['G03', 'G01', 'G02', 'I04', 'P01', 'S01'].includes(fiscalData.fiscal_uso_cfdi) && (fiscalData.fiscal_uso_cfdi || t('cd.account.notConfigured'))}
                          </Typography>
                        </Box>
                      </Box>
                    ) : (
                      <Box sx={{ textAlign: 'center', py: 2 }}>
                        <ReceiptIcon sx={{ fontSize: 40, color: 'text.disabled', mb: 1 }} />
                        <Typography variant="body2" color="text.secondary" gutterBottom>
                          {t('cd.account.fiscalConfigure')}
                        </Typography>
                        <Button 
                          variant="outlined" 
                          size="small" 
                          sx={{ mt: 1 }}
                          onClick={() => setFiscalModalOpen(true)}
                        >
                          {t('cd.account.configureFiscal')}
                        </Button>
                      </Box>
                    )}
                  </Paper>
                </Grid>
              </Grid>
            </Box>
          )}

          {/* Tab: Facturas */}
          {activeTab === 3 && (
            <Box>
              <Typography variant="h6" fontWeight="bold" gutterBottom>
                {t('cd.invoicesTab.title')}
              </Typography>

              {/* ── Constancia de Situación Fiscal (CSF) — componente reutilizable */}
              <Box sx={{ mb: 2 }}>
                <CsfPanel mode="self" />
              </Box>

              <TableContainer component={Paper} sx={{ borderRadius: 2 }}>
                <Table>
                  <TableHead>
                    <TableRow sx={{ bgcolor: 'grey.100' }}>
                      <TableCell><strong>{t('cd.invoicesTab.folio')}</strong></TableCell>
                      <TableCell><strong>{t('cd.invoicesTab.date')}</strong></TableCell>
                      <TableCell align="right"><strong>{t('cd.invoicesTab.total')}</strong></TableCell>
                      <TableCell><strong>{t('cd.invoicesTab.status')}</strong></TableCell>
                      <TableCell align="center"><strong>{t('cd.invoicesTab.download')}</strong></TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {invoices.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5} align="center" sx={{ py: 4 }}>
                          <ReceiptIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }} />
                          <Typography color="text.secondary">{t('cd.invoicesTab.noInvoices')}</Typography>
                        </TableCell>
                      </TableRow>
                    ) : (
                      invoices.map((inv) => (
                        <TableRow key={inv.id} hover>
                          <TableCell>
                            <Typography fontFamily="monospace" fontWeight="bold">{inv.folio}</Typography>
                          </TableCell>
                          <TableCell>{new Date(inv.fecha).toLocaleDateString('es-MX')}</TableCell>
                          <TableCell align="right">
                            <Typography fontWeight="bold">{formatCurrency(inv.total)}</Typography>
                          </TableCell>
                          <TableCell>
                            {(() => {
                              const canceled = inv.status === 'canceled' || inv.status === 'cancelada' || inv.status === 'cancelado';
                              return (
                                <Chip
                                  label={canceled ? 'Cancelada' : 'Vigente'}
                                  color={canceled ? 'error' : 'success'}
                                  size="small"
                                />
                              );
                            })()}
                          </TableCell>
                          <TableCell align="center">
                            <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'center' }}>
                              <Tooltip title={t('cd.invoicesTab.downloadPdf')}>
                                <span>
                                  <IconButton size="small" color="error" disabled={!inv.pdf_url} onClick={() => inv.pdf_url && window.open(inv.pdf_url, '_blank')}>
                                    <DownloadIcon fontSize="small" />
                                  </IconButton>
                                </span>
                              </Tooltip>
                              <Tooltip title={t('cd.invoicesTab.downloadXml')}>
                                <span>
                                  <IconButton size="small" color="primary" disabled={!inv.xml_url} onClick={() => inv.xml_url && window.open(inv.xml_url, '_blank')}>
                                    <DownloadIcon fontSize="small" />
                                  </IconButton>
                                </span>
                              </Tooltip>
                            </Box>
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </TableContainer>
            </Box>
          )}

          {/* Tab: Direcciones de Envío (Bodegas) */}
          {activeTab === 4 && (
            <Box id="shipping-addresses-section">
              <Typography variant="h6" fontWeight="bold" gutterBottom sx={{ mb: 1 }}>
                📦 {t('cd.account.warehouseTitle')}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                {t('cd.account.warehouseSubtitle')} <strong>{boxId}</strong>
              </Typography>
              
              <Grid container spacing={2}>
                {serviceAddresses.map((service) => (
                  <Grid size={{ xs: 12, md: 6 }} key={service.serviceType}>
                    <Paper 
                      sx={{ 
                        p: 2.5, 
                        background: '#fff', 
                        border: '1px solid #e0e0e0',
                        borderRadius: 2,
                        height: '100%',
                        display: 'flex',
                        flexDirection: 'column',
                        transition: 'border-color 0.2s, box-shadow 0.2s',
                        '&:hover': {
                          borderColor: ORANGE,
                          boxShadow: '0 4px 12px rgba(240,90,40,0.15)',
                        },
                      }}
                    >
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 1 }}>
                        <Box>
                          <Typography variant="subtitle1" fontWeight="bold" sx={{ color: '#333' }}>
                            {service.serviceName}
                          </Typography>
                          <Typography variant="caption" sx={{ color: '#666' }}>
                            {service.addresses[0]?.alias}
                          </Typography>
                        </Box>
                        <Tooltip title={t('cd.account.howToShip')}>
                          <IconButton 
                            size="small" 
                            sx={{ color: ORANGE, bgcolor: '#fff3e0', '&:hover': { bgcolor: '#ffe0b2' } }}
                            onClick={() => handleOpenTutorial(service.serviceType)}
                          >
                            <HelpIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </Box>
                      
                      <Box sx={{ bgcolor: '#f5f5f5', borderRadius: 2, p: 1.5, mb: 2, flex: 1, border: '1px solid #e0e0e0' }}>
                        <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.8rem', lineHeight: 1.6, color: '#333' }}>
                          {service.addresses[0] && renderFormattedAddress(service.addresses[0], service.serviceType)}
                        </Typography>
                      </Box>
                      
                      <Button 
                        startIcon={<CopyIcon />} 
                        variant="contained" 
                        size="small"
                        fullWidth
                        sx={{ 
                          bgcolor: ORANGE, 
                          color: 'white', 
                          '&:hover': { bgcolor: '#d94d1f' } 
                        }}
                        onClick={() => service.addresses[0] && copyToClipboard(formatAddressForCopy(service.addresses[0], service.serviceType))}
                      >
                        {t('cd.warehouse.copy')}
                      </Button>
                    </Paper>
                  </Grid>
                ))}
                
                {serviceAddresses.length === 0 && (
                  <Grid size={12}>
                    <Paper sx={{ p: 3, textAlign: 'center', bgcolor: 'grey.50', borderRadius: 2 }}>
                      <CircularProgress size={24} sx={{ mb: 2 }} />
                      <Typography color="text.secondary">{t('cd.account.loadingAddresses')}</Typography>
                    </Paper>
                  </Grid>
                )}
              </Grid>

              {/* Nota importante */}
              <Alert severity="info" sx={{ mt: 3, borderRadius: 2 }}>
                <Typography variant="body2">
                  <strong>{t('cd.account.suiteReminder', { boxId })}</strong>
                </Typography>
              </Alert>
            </Box>
          )}

          {/* Tab: Mis Tickets */}
          {activeTab === 7 && (
            <Box>
              <ClientTicketsPage onBack={() => setActiveTab(0)} onCreateTicket={() => setSupportOpen(true)} />
            </Box>
          )}

          {/* Tab: Pago a Proveedores (ENTANGLED) */}
          {activeTab === 8 && (
            <Box>
              <EntangledPaymentRequest />
            </Box>
          )}

          {/* Tab: Sin Instrucciones */}
          {activeTab === 5 && (
            <Box>
              <Typography variant="h6" fontWeight="bold" gutterBottom>
                ❌ {t('cd.noInstructions.title')}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                {t('cd.noInstructions.subtitle')}
              </Typography>

              {/* Selector de servicio obligatorio - Diseño Corporativo */}
              {serviceFilter === 'all' ? (
                <Box sx={{ textAlign: 'center', py: 4 }}>
                  <InventoryIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 2 }} />
                  <Typography variant="h6" fontWeight="bold" gutterBottom>
                    Selecciona un servicio
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                    Primero selecciona un tipo de servicio para filtrar
                  </Typography>
                  <Box sx={{ display: 'flex', justifyContent: 'center', gap: 2, flexWrap: 'wrap' }}>
                    <Box 
                      onClick={() => setServiceFilter('china_air')}
                      sx={{ 
                        display: 'flex', flexDirection: 'column', alignItems: 'center', 
                        cursor: 'pointer', p: 1.5, borderRadius: 2, bgcolor: 'white',
                        border: '1px solid #e0e0e0', transition: 'all 0.2s',
                        '&:hover': { borderColor: ORANGE, bgcolor: '#FFF8F5' },
                        minWidth: 70, boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                      }}
                    >
                      <FlightIcon sx={{ fontSize: 28, color: '#666', mb: 0.5 }} />
                      <Typography variant="caption" sx={{ color: '#666', fontWeight: 600, fontSize: '0.7rem' }}>Aéreo</Typography>
                    </Box>
                    <Box 
                      onClick={() => setServiceFilter('china_sea')}
                      sx={{ 
                        display: 'flex', flexDirection: 'column', alignItems: 'center', 
                        cursor: 'pointer', p: 1.5, borderRadius: 2, bgcolor: 'white',
                        border: '1px solid #e0e0e0', transition: 'all 0.2s',
                        '&:hover': { borderColor: ORANGE, bgcolor: '#FFF8F5' },
                        minWidth: 70, boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                      }}
                    >
                      <BoatIcon sx={{ fontSize: 28, color: '#666', mb: 0.5 }} />
                      <Typography variant="caption" sx={{ color: '#666', fontWeight: 600, fontSize: '0.7rem' }}>Marítimo</Typography>
                    </Box>
                    <Box 
                      onClick={() => setServiceFilter('dhl')}
                      sx={{ 
                        display: 'flex', flexDirection: 'column', alignItems: 'center', 
                        cursor: 'pointer', p: 1.5, borderRadius: 2, bgcolor: 'white',
                        border: '1px solid #e0e0e0', transition: 'all 0.2s',
                        '&:hover': { borderColor: ORANGE, bgcolor: '#FFF8F5' },
                        minWidth: 70, boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                      }}
                    >
                      <TruckIcon sx={{ fontSize: 28, color: '#666', mb: 0.5 }} />
                      <Typography variant="caption" sx={{ color: '#666', fontWeight: 600, fontSize: '0.7rem' }}>MTY</Typography>
                    </Box>
                    <Box 
                      onClick={() => setServiceFilter('usa_pobox')}
                      sx={{ 
                        display: 'flex', flexDirection: 'column', alignItems: 'center', 
                        cursor: 'pointer', p: 1.5, borderRadius: 2, bgcolor: 'white',
                        border: '1px solid #e0e0e0', transition: 'all 0.2s',
                        '&:hover': { borderColor: ORANGE, bgcolor: '#FFF8F5' },
                        minWidth: 70, boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                      }}
                    >
                      <PostOfficeIcon sx={{ fontSize: 28, color: '#666', mb: 0.5 }} />
                      <Typography variant="caption" sx={{ color: '#666', fontWeight: 600, fontSize: '0.7rem' }}>PO Box</Typography>
                    </Box>
                  </Box>
                </Box>
              ) : (
                <>
                  {/* Chip del servicio seleccionado */}
                  <Box sx={{ mb: 2 }}>
                    <Chip 
                      label={serviceFilter === 'china_air' ? '✈️ Aéreo' : serviceFilter === 'china_sea' ? '🚢 Marítimo' : serviceFilter === 'dhl' ? '🚚 MTY' : '📮 PO Box'}
                      onDelete={() => setServiceFilter('all')}
                      color="warning"
                      sx={{ fontWeight: 600, bgcolor: ORANGE, color: 'white' }}
                    />
                  </Box>
                  {getFilteredPackages().filter(p => !p.has_delivery_instructions && !p.delivery_address_id && !p.assigned_address_id && (!p.destination_address || p.destination_address === 'Pendiente de asignar') && p.status !== 'delivered').length === 0 ? (
                    <Box sx={{ textAlign: 'center', py: 6 }}>
                      <CheckCircleIcon sx={{ fontSize: 64, color: GREEN, mb: 2 }} />
                      <Typography color="text.secondary">{t('cd.instructions.allAssigned')}</Typography>
                    </Box>
                  ) : (
                    getFilteredPackages().filter(p => !p.has_delivery_instructions && !p.delivery_address_id && !p.assigned_address_id && (!p.destination_address || p.destination_address === 'Pendiente de asignar') && p.status !== 'delivered').map((pkg) => (
                      <Card key={pkg.id} sx={{ mb: 2, border: `2px solid ${ORANGE}`, borderRadius: 3, overflow: 'hidden' }}>
                        <CardContent sx={{ p: 2 }}>
                          {/* Header con tracking y status */}
                          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 1 }}>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                              <Checkbox
                                size="small"
                                checked={selectedPackageIds.includes(pkg.id)}
                                onChange={() => togglePackageSelection(pkg.id, pkg)}
                              />
                              <Box>
                                <Typography variant="body1" fontWeight="bold">{pkg.tracking}</Typography>
                                <Typography variant="body2" color="text.secondary">{pkg.descripcion}</Typography>
                              </Box>
                            </Box>
                            <Chip 
                              label={getStatusDisplayLabel(pkg.status, pkg.status_label, pkg)} 
                              size="small" 
                              sx={{ 
                                bgcolor: '#FFEAD6',
                                color: '#E65100',
                                fontWeight: 600,
                                border: '1px solid #FFD0A8'
                              }} 
                            />
                          </Box>

                          {/* Stepper de estados */}
                          <Box sx={{ mt: 2, mb: 1 }}>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                              {getStepsForPackage(pkg).map((label, idx) => {
                                const activeIdx = getStatusStep(pkg.status, pkg);
                                const isCompleted = idx < activeIdx;
                                const isActive = idx === activeIdx;
                                return (
                                  <Box key={label} sx={{ display: 'flex', alignItems: 'center', flex: 1 }}>
                                    <Box sx={{ 
                                      width: 24, height: 24, borderRadius: '50%', 
                                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                                      bgcolor: isCompleted ? ORANGE : isActive ? ORANGE : 'grey.300',
                                      color: 'white', fontSize: '0.7rem', fontWeight: 'bold',
                                      border: isActive ? `2px solid ${ORANGE}` : 'none',
                                    }}>
                                      {isCompleted ? '✓' : idx + 1}
                                    </Box>
                                    {idx < getStepsForPackage(pkg).length - 1 && (
                                      <Box sx={{ flex: 1, height: 3, bgcolor: isCompleted ? ORANGE : 'grey.300', mx: 0.25, borderRadius: 1 }} />
                                    )}
                                  </Box>
                                );
                              })}
                            </Box>
                            <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 0.5 }}>
                              {getStepsForPackage(pkg).map((label) => (
                                <Typography key={label} variant="caption" sx={{ fontSize: '0.55rem', textAlign: 'center', flex: 1, color: 'text.secondary' }}>
                                  {label}
                                </Typography>
                              ))}
                            </Box>
                          </Box>

                          {/* Sub-status granular (solo AIR) */}
                          {(pkg.servicio === 'AIR_CHN_MX' || pkg.shipment_type === 'china_air') && getAirSubStatusLabel(pkg.status) && (
                            <Typography variant="caption" sx={{ display: 'block', textAlign: 'center', color: ORANGE, fontWeight: 'bold', fontSize: '0.7rem', mt: 1 }}>
                              • {getAirSubStatusLabel(pkg.status)}
                            </Typography>
                          )}

                          {/* ETA */}
                          <Box sx={{ mt: 1.5, pt: 1.5, borderTop: '1px solid #eee' }}>
                            <Typography variant="caption" color="text.secondary">
                              ⏱ ETA: {pkg.fecha_estimada || t('cd.packages.etaPending')}
                            </Typography>
                          </Box>

                          {/* Footer con botón y garantía */}
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 2 }}>
                            {/* Botón Asignar */}
                            {hasPrintedLabel(pkg) ? (
                              /* "Etiqueta impresa" es jerga nuestra: el cliente no
                                 sabe si eso significa que ya salió o que falta algo.
                                 Lo que necesita saber es que ya se envió y con qué
                                 guía puede rastrearlo. */
                              <Tooltip
                                arrow
                                title={pkg.national_tracking
                                  ? `Guía ${pkg.national_tracking}${pkg.national_carrier ? ` · ${getCarrierDisplayName(pkg.national_carrier, pkg)}` : ''}`
                                  : 'Las instrucciones de entrega ya no se pueden cambiar.'}
                              >
                                <Chip
                                  icon={<ShippingIcon />}
                                  label="Ya enviado — no se puede cambiar"
                                  color="success"
                                  sx={{ flex: 1, fontWeight: 600 }}
                                />
                              </Tooltip>
                            ) : (
                              <Button 
                                variant="contained" 
                                fullWidth
                                startIcon={<LocationOnIcon />}
                                sx={{ bgcolor: ORANGE, borderRadius: 2 }}
                                onClick={() => {
                                  setSelectedPackageIds(idsParaInstrucciones(pkg));
                                  setDeliveryModalOpen(true);
                                }}
                              >
                                {t('cd.noInstructions.assignAddress')}
                              </Button>
                            )}

                            {/* Chip de Garantía */}
                            {pkg.has_gex ? (
                              <Chip
                                icon={<SecurityIcon />}
                                label={t('cd.gex.protectedChip')}
                                size="small"
                                sx={{
                                  bgcolor: ORANGE,
                                  color: 'white',
                                  height: 20,
                                  fontSize: '0.65rem',
                                  '& .MuiChip-icon': {
                                    fontSize: 14,
                                    color: 'white'
                                  }
                                }}
                              />
                            ) : canContractGex(pkg) ? (
                              <Chip
                                icon={
                                  <Box sx={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16 }}>
                                    <SecurityIcon sx={{ fontSize: 14, color: 'white' }} />
                                    <Box sx={{ position: 'absolute', width: '120%', height: 2, bgcolor: 'white', transform: 'rotate(-45deg)', borderRadius: 1 }} />
                                  </Box>
                                }
                                label={t('cd.gex.noGexChip')}
                                size="small"
                                sx={{
                                  bgcolor: '#D32F2F',
                                  color: 'white',
                                  height: 20,
                                  fontSize: '0.65rem',
                                  cursor: 'pointer',
                                  '&:hover': { bgcolor: '#C62828' }
                                }}
                                onClick={() => {
                                  setSelectedPackageIds([pkg.id]);
                                  setGexTargetPackages([pkg]);
                                  setGexValorFactura(''); setGexDescripcion(''); setGexQuote(null);
                                  setGexModalOpen(true);
                                }}
                              />
                            ) : null}
                          </Box>
                        </CardContent>
                      </Card>
                    ))
                  )}
                </>
              )}
            </Box>
          )}

          {/* Tab: Con Instrucciones */}
          {activeTab === 6 && (
            <Box>
              <Typography variant="h6" fontWeight="bold" gutterBottom>
                ✅ {t('cd.withInstructionsTab.title')}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                {t('cd.withInstructionsTab.subtitle')}
              </Typography>

              {/* Selector de servicio obligatorio */}
              {serviceFilter === 'all' ? (
                <Box sx={{ textAlign: 'center', py: 4 }}>
                  <InventoryIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 2 }} />
                  <Typography variant="h6" fontWeight="bold" gutterBottom>
                    Selecciona un servicio
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                    Primero selecciona un tipo de servicio para filtrar
                  </Typography>
                  <Box sx={{ display: 'flex', justifyContent: 'center', gap: 1.5, flexWrap: 'wrap' }}>
                    <Box 
                      onClick={() => setServiceFilter('china_air')}
                      sx={{ 
                        display: 'flex', flexDirection: 'column', alignItems: 'center', 
                        cursor: 'pointer', p: 2, borderRadius: 3, bgcolor: '#f5f5f5',
                        border: '2px solid #e0e0e0', transition: 'all 0.2s',
                        '&:hover': { bgcolor: '#eeeeee', borderColor: ORANGE, transform: 'scale(1.02)' },
                        minWidth: 80,
                      }}
                    >
                      <FlightIcon sx={{ fontSize: 32, color: BLUE, mb: 0.5 }} />
                      <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600, fontSize: '0.75rem' }}>{t('cd.serviceFilter.air')}</Typography>
                    </Box>
                    <Box 
                      onClick={() => setServiceFilter('china_sea')}
                      sx={{ 
                        display: 'flex', flexDirection: 'column', alignItems: 'center', 
                        cursor: 'pointer', p: 2, borderRadius: 3, bgcolor: '#f5f5f5',
                        border: '2px solid #e0e0e0', transition: 'all 0.2s',
                        '&:hover': { bgcolor: '#eeeeee', borderColor: ORANGE, transform: 'scale(1.02)' },
                        minWidth: 80,
                      }}
                    >
                      <BoatIcon sx={{ fontSize: 32, color: '#00796B', mb: 0.5 }} />
                      <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600, fontSize: '0.75rem' }}>{t('cd.serviceFilter.sea')}</Typography>
                    </Box>
                    <Box 
                      onClick={() => setServiceFilter('dhl')}
                      sx={{ 
                        display: 'flex', flexDirection: 'column', alignItems: 'center', 
                        cursor: 'pointer', p: 2, borderRadius: 3, bgcolor: '#f5f5f5',
                        border: '2px solid #e0e0e0', transition: 'all 0.2s',
                        '&:hover': { bgcolor: '#eeeeee', borderColor: ORANGE, transform: 'scale(1.02)' },
                        minWidth: 80,
                      }}
                    >
                      <TruckIcon sx={{ fontSize: 32, color: ORANGE, mb: 0.5 }} />
                      <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600, fontSize: '0.75rem' }}>{t('cd.serviceFilter.mty')}</Typography>
                    </Box>
                    <Box 
                      onClick={() => setServiceFilter('usa_pobox')}
                      sx={{ 
                        display: 'flex', flexDirection: 'column', alignItems: 'center', 
                        cursor: 'pointer', p: 2, borderRadius: 3, bgcolor: '#f5f5f5',
                        border: '2px solid #e0e0e0', transition: 'all 0.2s',
                        '&:hover': { bgcolor: '#eeeeee', borderColor: ORANGE, transform: 'scale(1.02)' },
                        minWidth: 80,
                      }}
                    >
                      <PostOfficeIcon sx={{ fontSize: 32, color: '#E91E63', mb: 0.5 }} />
                      <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600, fontSize: '0.75rem' }}>{t('cd.serviceFilter.pobox')}</Typography>
                    </Box>
                  </Box>
                </Box>
              ) : (
                <>
                  {/* Chip del servicio seleccionado */}
                  <Box sx={{ mb: 2 }}>
                    <Chip 
                      label={serviceFilter === 'china_air' ? '✈️ Aéreo' : serviceFilter === 'china_sea' ? '🚢 Marítimo' : serviceFilter === 'dhl' ? '🚚 MTY' : '📮 PO Box'}
                      onDelete={() => setServiceFilter('all')}
                      color="warning"
                      sx={{ fontWeight: 600, bgcolor: ORANGE, color: 'white' }}
                    />
                  </Box>
                  {getFilteredPackages().filter(p => (p.has_delivery_instructions || p.delivery_address_id || p.assigned_address_id || (p.destination_address && p.destination_address !== 'Pendiente de asignar' && p.destination_contact)) && p.status !== 'delivered').length === 0 ? (
                    <Box sx={{ textAlign: 'center', py: 6 }}>
                      <WarningIcon sx={{ fontSize: 64, color: ORANGE, mb: 2 }} />
                      <Typography color="text.secondary">{t('cd.withInstructionsTab.noPackages')}</Typography>
                    </Box>
                  ) : (
                    getFilteredPackages().filter(p => (p.has_delivery_instructions || p.delivery_address_id || p.assigned_address_id || (p.destination_address && p.destination_address !== 'Pendiente de asignar' && p.destination_contact)) && p.status !== 'delivered').map((pkg) => (
                      <Card key={pkg.id} sx={{ mb: 2, border: `2px solid ${ORANGE}`, borderRadius: 3, overflow: 'hidden' }}>
                        <CardContent sx={{ p: 2 }}>
                          {/* Header con tracking, checkbox y status */}
                          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 1 }}>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                              <Checkbox
                                size="small"
                                checked={selectedPackageIds.includes(pkg.id)}
                                onChange={() => togglePackageSelection(pkg.id, pkg)}
                              />
                              <Box>
                                <Typography variant="body1" fontWeight="bold">{pkg.tracking}</Typography>
                                <Typography variant="body2" color="text.secondary">{pkg.descripcion}</Typography>
                              </Box>
                            </Box>
                            <Chip 
                              label={getStatusDisplayLabel(pkg.status, pkg.status_label, pkg)} 
                              size="small" 
                              sx={{ 
                                bgcolor: '#FFEAD6',
                                color: '#E65100',
                                fontWeight: 600,
                                border: '1px solid #FFD0A8'
                              }} 
                            />
                          </Box>

                          {/* Stepper de estados */}
                          <Box sx={{ mt: 2, mb: 1 }}>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                              {getStepsForPackage(pkg).map((label, idx) => {
                                const activeIdx = getStatusStep(pkg.status, pkg);
                                const isCompleted = idx < activeIdx;
                                const isActive = idx === activeIdx;
                                return (
                                  <Box key={label} sx={{ display: 'flex', alignItems: 'center', flex: 1 }}>
                                    <Box sx={{ 
                                      width: 24, height: 24, borderRadius: '50%', 
                                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                                      bgcolor: isCompleted ? ORANGE : isActive ? ORANGE : 'grey.300',
                                      color: 'white', fontSize: '0.7rem', fontWeight: 'bold',
                                      border: isActive ? `2px solid ${ORANGE}` : 'none',
                                    }}>
                                      {isCompleted ? '✓' : idx + 1}
                                    </Box>
                                    {idx < getStepsForPackage(pkg).length - 1 && (
                                      <Box sx={{ flex: 1, height: 3, bgcolor: isCompleted ? ORANGE : 'grey.300', mx: 0.25, borderRadius: 1 }} />
                                    )}
                                  </Box>
                                );
                              })}
                            </Box>
                            <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 0.5 }}>
                              {getStepsForPackage(pkg).map((label) => (
                                <Typography key={label} variant="caption" sx={{ fontSize: '0.55rem', textAlign: 'center', flex: 1, color: 'text.secondary' }}>
                                  {label}
                                </Typography>
                              ))}
                            </Box>
                          </Box>

                          {/* Sub-status granular (solo AIR) */}
                          {(pkg.servicio === 'AIR_CHN_MX' || pkg.shipment_type === 'china_air') && getAirSubStatusLabel(pkg.status) && (
                            <Typography variant="caption" sx={{ display: 'block', textAlign: 'center', color: ORANGE, fontWeight: 'bold', fontSize: '0.7rem', mt: 1 }}>
                              • {getAirSubStatusLabel(pkg.status)}
                            </Typography>
                          )}

                          {/* ETA */}
                          <Box sx={{ mt: 1.5, pt: 1.5, borderTop: '1px solid #eee' }}>
                            <Typography variant="caption" color="text.secondary">
                              ⏱ ETA: {pkg.fecha_estimada || t('cd.packages.etaPending')}
                            </Typography>
                          </Box>

                          {/* Footer con indicadores y botón */}
                          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mt: 1.5 }}>
                            <Box sx={{ display: 'flex', gap: 0.5 }}>
                              <Chip 
                                icon={<LocationOnIcon />} 
                                label={t('cd.withInstructionsTab.deliveryAssigned')} 
                                size="small" 
                                sx={{ bgcolor: ORANGE, color: 'white', fontWeight: 600 }}
                              />
                              {/* Chip de Garantía */}
                              {pkg.has_gex ? (
                                <Chip
                                  icon={<SecurityIcon />}
                                  label={t('cd.gex.protectedChip')}
                                  size="small"
                                  sx={{
                                    bgcolor: ORANGE,
                                    color: 'white',
                                    height: 20,
                                    fontSize: '0.65rem',
                                    '& .MuiChip-icon': {
                                      fontSize: 14,
                                      color: 'white'
                                    }
                                  }}
                                />
                              ) : canContractGex(pkg) ? (
                                <Chip
                                  icon={
                                    <Box sx={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16 }}>
                                      <SecurityIcon sx={{ fontSize: 14, color: 'white' }} />
                                      <Box sx={{ position: 'absolute', width: '120%', height: 2, bgcolor: 'white', transform: 'rotate(-45deg)', borderRadius: 1 }} />
                                    </Box>
                                  }
                                  label={t('cd.gex.noGexChip')}
                                  size="small"
                                  sx={{
                                    bgcolor: '#D32F2F',
                                    color: 'white',
                                    height: 20,
                                    fontSize: '0.65rem',
                                    cursor: 'pointer',
                                    '&:hover': { bgcolor: '#C62828' }
                                  }}
                                  onClick={() => {
                                    setSelectedPackageIds([pkg.id]);
                                    setGexTargetPackages([pkg]);
                                    setGexValorFactura(''); setGexDescripcion(''); setGexQuote(null);
                                    setGexModalOpen(true);
                                  }}
                                />
                              ) : null}
                            </Box>
                            {hasPrintedLabel(pkg) ? (
                              <Chip
                                size="small"
                                icon={<ShippingIcon />}
                                label="Etiqueta impresa"
                                color="success"
                                variant="filled"
                                sx={{ fontWeight: 600 }}
                              />
                            ) : (
                              <Button 
                                variant="outlined"
                                size="small"
                                startIcon={<EditIcon />}
                                onClick={() => {
                                  setSelectedPackageIds(idsParaInstrucciones(pkg));
                                  setDeliveryModalOpen(true);
                                }}
                              >
                                {t('common.edit')}
                              </Button>
                            )}
                          </Box>
                        </CardContent>
                      </Card>
                    ))
                  )}
                </>
              )}
            </Box>
          )}

        </Box>
      </Paper>

      {/* Modal de Tutorial de Envío */}
      <Dialog 
        open={tutorialOpen} 
        onClose={() => setTutorialOpen(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle sx={{ 
          background: ORANGE, 
          color: 'white',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <LocationOnIcon />
            <span>{t('cd.tutorial.title')} - {tutorialService?.name}</span>
          </Box>
          <IconButton size="small" onClick={() => setTutorialOpen(false)} sx={{ color: 'white' }}>
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ mt: 2 }}>
          {tutorialService && (() => {
            // Buscar la dirección para este servicio
            const serviceAddr = serviceAddresses.find(s => s.serviceType === tutorialService.type);
            const address = serviceAddr?.addresses?.[0];
            
            return (
              <Box>
                {/* Dirección Principal */}
                {address ? (
                  <Paper 
                    elevation={0} 
                    sx={{ 
                      p: 2.5, 
                      mb: 2, 
                      background: ORANGE,
                      color: 'white',
                      borderRadius: 2,
                    }}
                  >
                    <Typography variant="subtitle2" sx={{ opacity: 0.9, mb: 1 }}>
                      {t('cd.tutorial.sendToAddress')}
                    </Typography>
                    <Typography variant="body1" sx={{ fontFamily: 'monospace', lineHeight: 1.8 }}>
                      {renderFormattedAddress(address, tutorialService.type)}
                    </Typography>
                    <Button
                      variant="contained"
                      size="small"
                      startIcon={<CopyIcon />}
                      sx={{ 
                        mt: 2, 
                        bgcolor: 'rgba(255,255,255,0.25)', 
                        color: 'white',
                        '&:hover': { bgcolor: 'rgba(255,255,255,0.4)' }
                      }}
                      onClick={() => {
                        navigator.clipboard.writeText(formatAddressForCopy(address, tutorialService.type));
                        setSnackbar({ open: true, message: t('cd.tutorial.addressCopied'), severity: 'success' });
                      }}
                    >
                      {t('cd.tutorial.copyAddress')}
                    </Button>
                  </Paper>
                ) : (
                  <Alert severity="warning" sx={{ mb: 2 }}>
                    {t('cd.tutorial.noAddress')}
                  </Alert>
                )}

                <Alert severity="info" sx={{ mb: 2 }}>
                  <strong>{t('cd.tutorial.estimatedTime')}</strong> {tutorialService.timeframe}
                </Alert>
                
                <Divider sx={{ my: 2 }} />

                <Typography variant="subtitle1" fontWeight="bold" gutterBottom>
                  {t('cd.tutorial.shippingInstructions')}
                </Typography>
                <Typography variant="body2" paragraph sx={{ color: 'text.secondary' }}>
                  {tutorialService.tutorial}
                </Typography>

                <Typography variant="subtitle1" fontWeight="bold" gutterBottom>
                  ✅ {t('cd.tutorial.stepsToFollow')}
                </Typography>
                <List dense>
                  {tutorialService.type === 'usa_pobox' && (
                    <>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.pobox.step1')} /></ListItem>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.pobox.step2')} /></ListItem>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.pobox.step3')} /></ListItem>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.pobox.step4')} /></ListItem>
                    </>
                  )}
                  {(tutorialService.type === 'china_air' || tutorialService.type === 'china_sea') && (
                    <>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.china.step1', { boxId })} /></ListItem>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.china.step2')} /></ListItem>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.china.step3')} /></ListItem>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.china.step4')} /></ListItem>
                    </>
                  )}
                  {tutorialService.type === 'mx_cedis' && (
                    <>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.mty.step1')} /></ListItem>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.mty.step2', { userName, boxId })} /></ListItem>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.mty.step3')} /></ListItem>
                      <ListItem><ListItemIcon><CheckCircleIcon color="success" /></ListItemIcon><ListItemText primary={t('cd.tutorial.mty.step4')} /></ListItem>
                    </>
                  )}
                </List>

                <Alert severity="warning" sx={{ mt: 2 }}>
                  <strong>{t('cd.tutorial.important')}</strong> {t('cd.tutorial.alwaysIncludeSuite', { boxId })}
                </Alert>
              </Box>
            );
          })()}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTutorialOpen(false)}>{t('common.close')}</Button>
        </DialogActions>
      </Dialog>

      {/* Modal GEX (Garantía Extendida) - Multi-step */}
      <Dialog open={gexModalOpen} onClose={resetGexModal} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ bgcolor: ORANGE, color: 'white', display: 'flex', alignItems: 'center', gap: 1 }}>
          <SecurityIcon />
          {t('cd.gex.title')}
          {/* Step indicator */}
          <Box sx={{ ml: 'auto', display: 'flex', gap: 0.5 }}>
            {['form', 'policies', 'signature'].map((s, i) => (
              <Box key={s} sx={{ 
                width: 8, height: 8, borderRadius: '50%', 
                bgcolor: gexStep === s || ['form', 'policies', 'signature'].indexOf(gexStep) > i ? 'white' : 'rgba(255,255,255,0.4)' 
              }} />
            ))}
          </Box>
        </DialogTitle>
        <DialogContent sx={{ p: 0 }}>
          {(() => {
            const userName = localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).name || 'NOMBRE DEL CLIENTE' : 'NOMBRE DEL CLIENTE';
            
            // ========== STEP 1: FORM ==========
            if (gexStep === 'form') return (
              <>
                <Box sx={{ p: 2.5, bgcolor: '#f8f9fa' }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
                    <SecurityIcon sx={{ color: ORANGE }} />
                    <Typography variant="subtitle1" fontWeight="bold" sx={{ color: ORANGE }}>
                      {t('cd.gex.insuranceData')}
                    </Typography>
                  </Box>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                    {t('cd.gex.completeInfo')}
                  </Typography>
                  <Box sx={{ mb: 2 }}>
                    <Typography variant="caption" color="text.secondary">{t('cd.gex.clientName')}</Typography>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.5, p: 1.5, border: '1px solid #e0e0e0', borderRadius: 1, bgcolor: 'white' }}>
                      <PersonIcon sx={{ color: '#666', fontSize: 20 }} />
                      <Typography variant="body1" fontWeight="bold">{userName.toUpperCase()}</Typography>
                    </Box>
                  </Box>
                  <Box sx={{ mb: 2 }}>
                    <Typography variant="caption" color="text.secondary">{t('cd.gex.invoiceValue')}</Typography>
                    <TextField fullWidth size="small" type="number" placeholder="123"
                      value={gexValorFactura}
                      onChange={(e) => {
                        setGexValorFactura(e.target.value);
                        const val = parseFloat(e.target.value);
                        if (val > 0) fetchGexQuote(val);
                        else setGexQuote(null);
                      }}
                      sx={{ mt: 0.5 }}
                      slotProps={{
                        input: {
                          startAdornment: <InputAdornment position="start">$</InputAdornment>,
                          endAdornment: <InputAdornment position="end" sx={{ color: ORANGE, fontWeight: 600 }}>USD</InputAdornment>,
                        }
                      }}
                    />
                  </Box>
                  <Alert severity="warning" sx={{ mb: 2.5, bgcolor: '#fff3e0', border: `1px solid ${ORANGE}` }} icon={<WarningIcon />}>
                    {t('cd.gex.claimAlert')}
                  </Alert>
                  <Grid container spacing={2} sx={{ mb: 2 }}>
                    <Grid size={6}>
                      <Typography variant="caption" color="text.secondary">{t('cd.gex.numBoxes')}</Typography>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.5, p: 1.5, border: '1px solid #e0e0e0', borderRadius: 1, bgcolor: 'white' }}>
                        <InventoryIcon sx={{ color: '#666', fontSize: 20 }} />
                        <Typography variant="body1" fontWeight="bold">
                          {gexTargetPackages.reduce((sum, pkg) => sum + (Number(pkg.total_boxes) || 1), 0)}
                        </Typography>
                      </Box>
                    </Grid>
                    <Grid size={6}>
                      <Typography variant="caption" color="text.secondary">{t('cd.gex.totalWeight')}</Typography>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.5, p: 1.5, border: '1px solid #e0e0e0', borderRadius: 1, bgcolor: 'white' }}>
                        <ScaleIcon sx={{ color: '#666', fontSize: 20 }} />
                        <Typography variant="body1" fontWeight="bold">
                          {gexTargetPackages.reduce((sum, pkg) => sum + (Number(pkg.weight) || 0), 0).toFixed(1)}
                        </Typography>
                        <Typography variant="body2" color="text.secondary">kg</Typography>
                      </Box>
                    </Grid>
                  </Grid>
                  <Box sx={{ mb: 2 }}>
                    <Typography variant="caption" color="text.secondary">{t('cd.gex.shippingRoute')}</Typography>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.5, p: 1.5, border: '1px solid #e0e0e0', borderRadius: 1, bgcolor: 'white' }}>
                      {(() => {
                        const firstPkg = gexTargetPackages[0];
                        const isChina = firstPkg?.servicio === 'SEA_CHN_MX' || firstPkg?.servicio === 'AIR_CHN_MX' || firstPkg?.shipment_type === 'maritime' || firstPkg?.shipment_type === 'china_air';
                        const isMaritime = firstPkg?.servicio === 'SEA_CHN_MX' || firstPkg?.shipment_type === 'maritime';
                        return (
                          <>
                            {isMaritime ? <BoatIcon sx={{ color: '#666', fontSize: 20 }} /> : <FlightIcon sx={{ color: '#666', fontSize: 20 }} />}
                            <Typography variant="body1">
                              {isChina ? '🇨🇳 China → México 🇲🇽' : '🇺🇸 USA → México 🇲🇽'}
                            </Typography>
                          </>
                        );
                      })()}
                      <LockIcon sx={{ color: '#666', fontSize: 16, ml: 'auto' }} />
                    </Box>
                  </Box>
                  <Box sx={{ mb: 0 }}>
                    <Typography variant="caption" color="text.secondary">{t('cd.gex.cargoDescription')} *</Typography>
                    <TextField fullWidth size="small" required
                      error={gexDescripcion.trim() === ''}
                      helperText={gexDescripcion.trim() === '' ? 'Describe el contenido de tu carga (obligatorio)' : ''}
                      placeholder={t('cd.gex.cargoPlaceholder')}
                      value={gexDescripcion}
                      onChange={(e) => setGexDescripcion(e.target.value)}
                      sx={{ mt: 0.5 }}
                    />
                  </Box>
                </Box>
                {/* Cost section */}
                <Box sx={{ bgcolor: ORANGE, p: 2.5, color: 'white' }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
                    <ReceiptIcon sx={{ fontSize: 20 }} />
                    <Typography variant="subtitle1" fontWeight="bold">Costo de tu Póliza GEX</Typography>
                  </Box>
                  {(() => {
                    const valorFacturaUSD = parseFloat(gexValorFactura) || 0;
                    if (gexQuoteLoading) return (
                      <Box sx={{ textAlign: 'center', py: 3 }}>
                        <CircularProgress size={30} sx={{ color: 'white' }} />
                        <Typography variant="body2" sx={{ mt: 1, opacity: 0.8 }}>Calculando...</Typography>
                      </Box>
                    );
                    if (!gexQuote || valorFacturaUSD <= 0) return (
                      <Box sx={{ textAlign: 'center', py: 3 }}>
                        <Typography variant="body2" sx={{ opacity: 0.8 }}>Ingresa el valor de factura para ver el costo</Typography>
                      </Box>
                    );
                    return (
                      <>
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                          <Typography variant="body2">Valor Factura:</Typography>
                          <Typography variant="body2" fontWeight="600">${valorFacturaUSD.toFixed(2)} USD</Typography>
                        </Box>
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                          <Typography variant="body2">Tipo de Cambio:</Typography>
                          <Typography variant="body2" fontWeight="600">${gexQuote.exchangeRate.toFixed(2)} MXN</Typography>
                        </Box>
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 1.5 }}>
                          <Typography variant="body2">Valor Asegurado:</Typography>
                          <Typography variant="body2" fontWeight="600">${gexQuote.insuredValueMxn.toFixed(2)} MXN</Typography>
                        </Box>
                        <Divider sx={{ borderColor: 'rgba(255,255,255,0.3)', my: 1.5 }} />
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                          <Typography variant="body2">Seguro (5%):</Typography>
                          <Typography variant="body2" fontWeight="600">${gexQuote.variableFeeMxn.toFixed(2)} MXN</Typography>
                        </Box>
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 1.5 }}>
                          <Typography variant="body2">Cuota fija:</Typography>
                          <Typography variant="body2" fontWeight="600">${gexQuote.fixedFeeMxn.toFixed(2)} MXN</Typography>
                        </Box>
                        <Divider sx={{ borderColor: 'rgba(255,255,255,0.3)', my: 1.5 }} />
                        <Box sx={{ textAlign: 'center', mt: 2 }}>
                          <Typography variant="h4" fontWeight="bold">${gexQuote.totalCostMxn.toFixed(2)} MXN</Typography>
                          <Typography variant="caption" sx={{ opacity: 0.8 }}>Costo total de tu póliza GEX</Typography>
                        </Box>
                      </>
                    );
                  })()}
                </Box>
              </>
            );

            // ========== STEP 2: POLICIES ==========
            if (gexStep === 'policies') return (
              <Box sx={{ p: 0 }}>
                <Box sx={{ p: 2.5, bgcolor: '#f8f9fa' }}>
                  <Typography variant="subtitle1" fontWeight="bold" sx={{ color: ORANGE, mb: 1 }}>
                    📋 Política de Garantía Extendida
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                    Lee y acepta los términos para continuar.
                  </Typography>
                </Box>
                <Box 
                  sx={{ maxHeight: 350, overflow: 'auto', p: 2.5, bgcolor: 'white', border: '1px solid #e0e0e0', m: 2, borderRadius: 1 }}
                  onScroll={(e: any) => {
                    const el = e.target;
                    if (el.scrollHeight - el.scrollTop - el.clientHeight < 50) {
                      setGexScrolledToEnd(true);
                    }
                  }}
                >
                  <Typography variant="subtitle2" fontWeight="bold" align="center" sx={{ mb: 2 }}>
                    POLÍTICA DE GARANTÍA DE TIEMPO DE ENTREGA DE MERCANCÍA EN 90 DÍAS NATURALES
                  </Typography>
                  <Typography variant="body2" sx={{ mb: 2 }}>
                    En Logisti-k Systems Development S.A. de C.V. (en adelante "Grupo LSD") nos preocupamos por que nuestros clientes reciban sus cargas en tiempo, forma y en sus mejores condiciones, es por esto por lo que contamos con una forma de garantizar el tiempo de entrega de 90 (noventa) días naturales en el traslado de las mercancías (en adelante la "Garantía"). Lo anterior, en el entendido de que dicha garantía estará en todo momento sujeto a lo establecido en la presente política.
                  </Typography>
                  <Typography variant="subtitle2" fontWeight="bold" sx={{ color: ORANGE, mb: 1 }}>
                    PRIMERA PARTE: DEFINICIONES
                  </Typography>
                  <Typography variant="body2" sx={{ mb: 1 }}>
                    Para la interpretación de la presente política de garantía de traslado de mercancías, se deberá entender lo definido a continuación:
                  </Typography>
                  <Typography variant="body2" sx={{ mb: 0.5 }}>• <b>Accidente:</b> acontecimiento fortuito, súbito e imprevisto.</Typography>
                  <Typography variant="body2" sx={{ mb: 0.5 }}>• <b>Cliente:</b> persona física o moral que contrata los servicios de Grupo LSD.</Typography>
                  <Typography variant="body2" sx={{ mb: 0.5 }}>• <b>Deducible:</b> cantidad que queda a cargo del Cliente en caso de siniestro.</Typography>
                  <Typography variant="body2" sx={{ mb: 0.5 }}>• <b>Mercancía:</b> bienes muebles objeto de transporte.</Typography>
                  <Typography variant="body2" sx={{ mb: 0.5 }}>• <b>Evento:</b> cualquier hecho que pueda dar lugar a una reclamación.</Typography>
                  <Typography variant="body2" sx={{ mb: 2 }}>• <b>Siniestro:</b> evento que causa daño o pérdida de la mercancía.</Typography>
                  <Typography variant="subtitle2" fontWeight="bold" sx={{ color: ORANGE, mb: 1 }}>
                    SEGUNDA PARTE: CONDICIONES
                  </Typography>
                  <Typography variant="body2" sx={{ mb: 1 }}>
                    La Garantía Extendida cubre el tiempo de entrega de hasta 90 días naturales contados a partir de la fecha de embarque. El costo de la garantía se calcula como el 5% del valor asegurado en MXN más una cuota fija de $625.00 MXN.
                  </Typography>
                  <Typography variant="body2" sx={{ mb: 1 }}>
                    En caso de que la mercancía no sea entregada dentro del plazo garantizado, el Cliente podrá iniciar un proceso de reclamación presentando la factura original del embarque y la documentación de soporte.
                  </Typography>
                  <Typography variant="subtitle2" fontWeight="bold" sx={{ color: ORANGE, mb: 1 }}>
                    TERCERA PARTE: EXCLUSIONES
                  </Typography>
                  <Typography variant="body2" sx={{ mb: 0.5 }}>• Retrasos por trámites aduanales o retenciones gubernamentales.</Typography>
                  <Typography variant="body2" sx={{ mb: 0.5 }}>• Fraude o negligencia del Cliente.</Typography>
                  <Typography variant="body2" sx={{ mb: 0.5 }}>• Mercancía perecedera o de naturaleza frágil no declarada.</Typography>
                  <Typography variant="body2" sx={{ mb: 0.5 }}>• Guerras, actos de terrorismo o desastres naturales.</Typography>
                  <Typography variant="body2" sx={{ mb: 2 }}>• Mercancía prohibida o restringida por la ley.</Typography>
                </Box>
                {!gexScrolledToEnd && (
                  <Alert severity="error" sx={{ mx: 2, mb: 1 }} icon={<WarningIcon />}>
                    Desplázate hacia abajo para leer todo el documento
                  </Alert>
                )}
                <Box sx={{ px: 2, pb: 2 }}>
                  <FormControlLabel
                    control={
                      <Checkbox 
                        checked={gexAcceptedPolicies} 
                        onChange={(e) => setGexAcceptedPolicies(e.target.checked)}
                        disabled={!gexScrolledToEnd}
                        sx={{ color: ORANGE, '&.Mui-checked': { color: ORANGE } }}
                      />
                    }
                    label={
                      <Typography variant="body2">
                        He leído y acepto los términos y condiciones de la Garantía Extendida de Tiempo de Entrega en 90 días naturales
                      </Typography>
                    }
                  />
                </Box>
              </Box>
            );

            // ========== STEP 3: SIGNATURE ==========
            if (gexStep === 'signature') return (
              <Box sx={{ p: 2.5 }}>
                <Typography variant="subtitle1" fontWeight="bold" sx={{ color: ORANGE, mb: 1 }}>
                  ✍️ Firma Digital
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  Firma para confirmar la contratación de tu póliza GEX.
                </Typography>
                <Box sx={{ 
                  border: '2px dashed #ccc', borderRadius: 2, mb: 2, position: 'relative',
                  bgcolor: '#fafafa', overflow: 'hidden'
                }}>
                  <canvas
                    ref={initGexSignatureCanvas}
                    width={450}
                    height={200}
                    style={{ width: '100%', height: 200, cursor: 'crosshair', display: 'block' }}
                    onMouseDown={gexCanvasMouseDown}
                    onMouseMove={gexCanvasMouseMove}
                    onMouseUp={gexCanvasMouseUp}
                    onMouseLeave={gexCanvasMouseUp}
                  />
                </Box>
                <Box sx={{ display: 'flex', gap: 2, mb: 3 }}>
                  <Button variant="outlined" color="error" onClick={clearGexSignature} startIcon={<DeleteIcon />} size="small">
                    Limpiar
                  </Button>
                  {gexSignature && (
                    <Chip label="✓ Firma capturada" color="success" size="small" />
                  )}
                </Box>
                {/* Cost summary */}
                {gexQuote && (
                  <Box sx={{ bgcolor: ORANGE, p: 2, borderRadius: 2, color: 'white', display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                    <Typography variant="body1" fontWeight="bold">Total GEX:</Typography>
                    <Typography variant="h5" fontWeight="bold">${gexQuote.totalCostMxn.toFixed(2)} MXN</Typography>
                  </Box>
                )}
                {/* Auto-GEX checkbox */}
                <Paper sx={{ p: 2, bgcolor: '#f0f7ff', border: '1px solid #90caf9', borderRadius: 2 }}>
                  <FormControlLabel
                    control={
                      <Checkbox 
                        checked={gexAutoEnabled} 
                        onChange={(e) => setGexAutoEnabled(e.target.checked)}
                        sx={{ color: ORANGE, '&.Mui-checked': { color: ORANGE } }}
                      />
                    }
                    label={
                      <Box>
                        <Typography variant="body2" fontWeight="bold">
                          🛡️ Activar GEX automático para todos mis embarques
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          Se contratará y cobrará automáticamente la Garantía Extendida en cada nuevo embarque. Puedes desactivarlo desde tu perfil.
                        </Typography>
                      </Box>
                    }
                  />
                </Paper>
              </Box>
            );

            return null;
          })()}
        </DialogContent>
        <DialogActions sx={{ p: 2, bgcolor: '#f5f5f5', justifyContent: 'space-between' }}>
          {gexStep === 'form' ? (
            <>
              <Button onClick={resetGexModal} sx={{ color: 'text.secondary' }}>{t('common.cancel')}</Button>
              <Button 
                variant="contained"
                onClick={() => setGexStep('policies')}
                disabled={!gexValorFactura || !gexDescripcion.trim() || !gexQuote || gexQuoteLoading}
                sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: '#d94d1f' }, px: 4 }}
              >
                Continuar →
              </Button>
            </>
          ) : gexStep === 'policies' ? (
            <>
              <Button onClick={() => setGexStep('form')} sx={{ color: 'text.secondary' }}>← Atrás</Button>
              <Button 
                variant="contained"
                onClick={() => setGexStep('signature')}
                disabled={!gexAcceptedPolicies}
                sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: '#d94d1f' }, px: 4 }}
              >
                Firmar →
              </Button>
            </>
          ) : (
            <>
              <Button onClick={() => setGexStep('policies')} sx={{ color: 'text.secondary' }}>← Atrás</Button>
              <Button 
                variant="contained"
                onClick={handleContractGEX}
                disabled={gexLoading || !gexSignature}
                startIcon={gexLoading ? <CircularProgress size={20} /> : <SecurityIcon />}
                sx={{ bgcolor: '#10B981', '&:hover': { bgcolor: '#059669' }, px: 4 }}
              >
                {gexLoading ? t('common.processing') : '✓ Contratar GEX'}
              </Button>
            </>
          )}
        </DialogActions>
      </Dialog>

      {/* Modal Instrucciones de Entrega - Versión Completa */}
      <Dialog open={deliveryModalOpen} onClose={() => { setDeliveryModalOpen(false); setApplyToFullShipment(false); }} maxWidth="md" fullWidth>
        <DialogTitle sx={{ bgcolor: ORANGE, color: 'white', display: 'flex', alignItems: 'center', gap: 1 }}>
          <LocationOnIcon />
          {t('cd.delivery.title')}
        </DialogTitle>
        <DialogContent sx={{ p: 3 }}>
          <Grid container spacing={3}>
            {/* Columna Izquierda - Paquetes y Dirección */}
            <Grid size={{ xs: 12, md: 6 }}>
              {/* Paquetes Seleccionados */}
              <Paper sx={{ p: 2, mb: 3, bgcolor: '#f8f9fa' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
                  <Box 
                    sx={{ 
                      bgcolor: ORANGE, 
                      color: 'white', 
                      width: 24, 
                      height: 24, 
                      borderRadius: '50%', 
                      display: 'flex', 
                      alignItems: 'center', 
                      justifyContent: 'center', 
                      fontSize: '0.8rem',
                      mr: 1
                    }}
                  >
                    {selectedPackageIds.length}
                  </Box>
                  <Typography variant="subtitle1" fontWeight="bold">
                    {t('cd.delivery.selectedPackages', { count: selectedPackageIds.length })}
                  </Typography>
                </Box>
                
                {getSelectedPackages().map((pkg) => (
                  <Box key={pkg.id} sx={{ mb: 2, pb: 2, borderBottom: '1px solid #eee' }}>
                    <Typography variant="body1" fontWeight="bold" sx={{ mb: 0.5 }}>
                      {pkg.tracking}
                    </Typography>
                    {pkg.dimensions && (
                      <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
                        📦 {pkg.dimensions}
                      </Typography>
                    )}
                    {(pkg.total_boxes && pkg.total_boxes > 1) && (
                      <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
                        📦 {pkg.total_boxes} {t('cd.delivery.boxes')}
                      </Typography>
                    )}
                    {(() => {
                      const isTdxPkg = ['servicio', 'service_type', 'air_source']
                        .some(k => String((pkg as any)[k] || '').toLowerCase() === 'tdi_express');
                      const tdxUsd = isTdxPkg ? Number((pkg as any).air_sale_price) || 0 : 0;
                      if (!(pkg.weight || pkg.cbm || tdxUsd > 0)) return null;
                      return (
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        {pkg.weight && (
                          <Box>
                            <Typography variant="caption" color="text.secondary">
                              Peso Total
                            </Typography>
                            <Typography variant="body2" fontWeight="bold">{Number(pkg.weight).toFixed(2)} kg</Typography>
                          </Box>
                        )}
                        {/* TDX: total a pagar en USD (suma de todas las cajas) + tarifa por kg */}
                        {isTdxPkg && tdxUsd > 0 && (
                          <Box sx={{ textAlign: 'right' }}>
                            <Typography variant="caption" color="text.secondary">
                              Total USD
                            </Typography>
                            <Typography variant="body2" fontWeight="bold" sx={{ color: ORANGE }}>${tdxUsd.toFixed(2)}</Typography>
                            {(() => {
                              // Tarifa/kg sobre peso COBRABLE (o air_price_per_kg) para
                              // que coincida con la publicada (no dividir entre peso real).
                              const billKg = Number((pkg as any).air_chargeable_weight) || Number(pkg.weight) || 0;
                              const ppk = Number((pkg as any).air_price_per_kg) || (billKg > 0 ? tdxUsd / billKg : 0);
                              return ppk > 0 ? (
                                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontSize: '0.7rem' }}>
                                  ${ppk.toFixed(2)} USD/kg
                                </Typography>
                              ) : null;
                            })()}
                          </Box>
                        )}
                        {!isTdxPkg && pkg.cbm && (
                          <Box sx={{ textAlign: 'right' }}>
                            <Typography variant="caption" color="text.secondary">
                              CBM Total
                            </Typography>
                            <Typography variant="body2" fontWeight="bold">{Number(pkg.cbm).toFixed(4)} m³</Typography>
                          </Box>
                        )}
                      </Box>
                      );
                    })()}

                    {/* Botón para desglosar cajas */}
                    {((pkg.included_guides && pkg.included_guides.length > 0) || (pkg.total_boxes && pkg.total_boxes > 1)) && (() => {
                      // TDX: desglose sin CBM, con monto USD a cobrar y medidas compactas.
                      const isTdxPkg = ['servicio', 'service_type', 'air_source']
                        .some(k => String((pkg as any)[k] || '').toLowerCase() === 'tdi_express');
                      const compactDims = (d?: string | null) =>
                        String(d || '').replace(/\.00/g, '').replace(/—/g, '').replace(/\s+/g, ' ').trim() || '—';
                      const gridCols = '40px 1fr 1.3fr 1fr';
                      return (
                      <Box sx={{ mt: 1 }}>
                        <Button
                          size="small"
                          variant="text"
                          onClick={() => setBoxBreakdownOpen(prev => ({ ...prev, [pkg.id]: !prev[pkg.id] }))}
                          endIcon={boxBreakdownOpen[pkg.id] ? <KeyboardArrowUpIcon /> : <KeyboardArrowDownIcon />}
                          sx={{ fontSize: '0.75rem', textTransform: 'none', color: ORANGE, p: 0 }}
                        >
                          📋 Ver desglose de {pkg.included_guides?.length || pkg.total_boxes} cajas
                        </Button>
                        <Collapse in={boxBreakdownOpen[pkg.id]} timeout="auto">
                          <Box sx={{ mt: 1, bgcolor: 'white', borderRadius: 1, border: '1px solid #e0e0e0', overflow: 'hidden' }}>
                            <Box sx={{ display: 'grid', gridTemplateColumns: gridCols, bgcolor: '#f5f5f5', px: 1, py: 0.5 }}>
                              <Typography variant="caption" fontWeight="bold">#</Typography>
                              <Typography variant="caption" fontWeight="bold">Peso</Typography>
                              <Typography variant="caption" fontWeight="bold">Medidas</Typography>
                              <Typography variant="caption" fontWeight="bold" sx={{ textAlign: 'right' }}>{isTdxPkg ? 'Monto USD' : 'CBM'}</Typography>
                            </Box>
                            {pkg.included_guides && pkg.included_guides.length > 0 ? (
                              pkg.included_guides.map((guide, idx) => (
                                <Box
                                  key={guide.id}
                                  sx={{
                                    display: 'grid',
                                    gridTemplateColumns: gridCols,
                                    px: 1,
                                    py: 0.5,
                                    borderTop: '1px solid #f0f0f0',
                                    bgcolor: idx % 2 === 0 ? 'white' : '#fafafa',
                                  }}
                                >
                                  <Typography variant="caption" color="text.secondary">
                                    {guide.box_number || idx + 1}
                                  </Typography>
                                  <Typography variant="caption">
                                    {guide.weight ? `${Number(guide.weight).toFixed(2)} kg` : '—'}
                                  </Typography>
                                  <Typography variant="caption" noWrap sx={{ whiteSpace: 'nowrap' }}>
                                    {isTdxPkg ? compactDims(guide.dimensions) : (guide.dimensions || '—')}
                                  </Typography>
                                  {isTdxPkg ? (
                                    <Box sx={{ textAlign: 'right', lineHeight: 1.1 }}>
                                      <Typography variant="caption" sx={{ fontWeight: 600, color: ORANGE, display: 'block' }}>
                                        {guide.air_sale_price != null ? `$${Number(guide.air_sale_price).toFixed(2)}` : '—'}
                                      </Typography>
                                      {guide.air_sale_price != null && (() => {
                                        const gBill = Number((guide as any).air_chargeable_weight) || Number(guide.weight) || 0;
                                        const gPpk = Number((guide as any).air_price_per_kg) || (gBill > 0 ? Number(guide.air_sale_price) / gBill : 0);
                                        return gPpk > 0 ? (
                                          <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.65rem' }}>
                                            ${gPpk.toFixed(2)}/kg
                                          </Typography>
                                        ) : null;
                                      })()}
                                    </Box>
                                  ) : (
                                    <Typography variant="caption" sx={{ textAlign: 'right' }}>
                                      {guide.cbm ? `${Number(guide.cbm).toFixed(4)}` : '—'}
                                    </Typography>
                                  )}
                                </Box>
                              ))
                            ) : (
                              /* Generar filas estimadas cuando no hay guías individuales pero sí total_boxes */
                              Array.from({ length: pkg.total_boxes || 0 }, (_, idx) => {
                                const avgWeight = pkg.weight ? Number(pkg.weight) / (pkg.total_boxes || 1) : null;
                                const avgCbm = pkg.cbm ? Number(pkg.cbm) / (pkg.total_boxes || 1) : null;
                                const avgUsd = isTdxPkg && (pkg as any).air_sale_price ? Number((pkg as any).air_sale_price) / (pkg.total_boxes || 1) : null;
                                return (
                                  <Box
                                    key={idx}
                                    sx={{
                                      display: 'grid',
                                      gridTemplateColumns: gridCols,
                                      px: 1,
                                      py: 0.5,
                                      borderTop: '1px solid #f0f0f0',
                                      bgcolor: idx % 2 === 0 ? 'white' : '#fafafa',
                                    }}
                                  >
                                    <Typography variant="caption" color="text.secondary">
                                      {idx + 1}
                                    </Typography>
                                    <Typography variant="caption">
                                      {avgWeight ? `~${avgWeight.toFixed(2)} kg` : '—'}
                                    </Typography>
                                    <Typography variant="caption" noWrap sx={{ whiteSpace: 'nowrap' }}>
                                      {isTdxPkg ? compactDims(pkg.dimensions) : (pkg.dimensions || '—')}
                                    </Typography>
                                    <Typography variant="caption" sx={{ textAlign: 'right', fontWeight: isTdxPkg ? 600 : 400, color: isTdxPkg ? ORANGE : 'inherit' }}>
                                      {isTdxPkg
                                        ? (avgUsd != null ? `~$${avgUsd.toFixed(2)}` : '—')
                                        : (avgCbm ? `~${avgCbm.toFixed(4)}` : '—')}
                                    </Typography>
                                  </Box>
                                );
                              })
                            )}
                          </Box>
                          {!(pkg.included_guides && pkg.included_guides.length > 0) && pkg.total_boxes && pkg.total_boxes > 1 && (
                            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block', fontStyle: 'italic' }}>
                              * Peso y volumen estimado (promedio por caja)
                            </Typography>
                          )}
                        </Collapse>
                      </Box>
                      );
                    })()}
                  </Box>
                ))}

                {/* Siempre aplica a todo el embarque (oculto, preseleccionado) */}
              </Paper>

              {/* Dirección de Entrega */}
              <Paper sx={{ p: 2 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
                  <LocationOnIcon sx={{ color: 'error.main', mr: 1 }} />
                  <Typography variant="subtitle1" fontWeight="bold">
                    {t('cd.delivery.deliveryAddress')}
                  </Typography>
                  <Button 
                    size="small" 
                    sx={{ ml: 'auto', color: 'error.main' }}
                    onClick={() => {
                      setDeliveryModalOpen(false);
                      setAddressModalOpen(true);
                    }}
                  >
                    {t('cd.delivery.addNew')}
                  </Button>
                </Box>

                {deliveryAddresses.length === 0 ? (
                  <Alert severity="info" sx={{ mb: 2 }}>
                    {t('cd.delivery.noAddresses')}
                  </Alert>
                ) : (
                  <FormControl component="fieldset" fullWidth>
                    <RadioGroup
                      value={selectedDeliveryAddress || ''}
                      onChange={(e) => {
                        const addrId = Number(e.target.value);
                        setSelectedDeliveryAddress(addrId);
                        // Auto-seleccionar paquetería según carrier_config de la dirección
                        const addr = deliveryAddresses.find(a => a.id === addrId);
                        if (addr?.carrier_config) {
                          // Mapear selectedServiceType a la clave de carrier_config
                          const svcKeyMap: Record<string, string> = {
                            china_air: 'air', china_sea: 'maritime', usa_pobox: 'usa', dhl: 'dhl'
                          };
                          const configKey = svcKeyMap[selectedServiceType] || selectedServiceType;
                          const defaultCarrier = addr.carrier_config[configKey];
                          if (defaultCarrier && carrierServices.some(c => c.id === defaultCarrier)) {
                            setSelectedCarrierService(defaultCarrier);
                          }
                        }
                      }}
                    >
                      {deliveryAddresses.map((addr) => (
                        <FormControlLabel
                          key={addr.id}
                          value={addr.id}
                          control={<Radio color="primary" />}
                          label={
                            <Paper 
                              elevation={selectedDeliveryAddress === addr.id ? 2 : 0}
                              sx={{ 
                                p: 2, 
                                bgcolor: selectedDeliveryAddress === addr.id ? 'primary.50' : 'transparent',
                                border: selectedDeliveryAddress === addr.id ? `2px solid ${ORANGE}` : '1px solid #eee',
                                borderRadius: 2,
                                width: '100%',
                                minHeight: 90,
                              }}
                            >
                              <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
                                {selectedDeliveryAddress === addr.id && (
                                  <Box sx={{ color: 'primary.main', mt: 0.5 }}>✓</Box>
                                )}
                                <Box sx={{ flex: 1 }}>
                                  <Typography variant="body1" fontWeight="bold">
                                    {addr.alias}
                                    {addr.is_default && (
                                      <Chip label={t('cd.address.primary')} size="small" sx={{ ml: 1, bgcolor: ORANGE, color: 'white' }} />
                                    )}
                                  </Typography>
                                  <Typography variant="body2" color="text.secondary">
                                    {addr.street} {addr.exterior_number}, {addr.colony}
                                  </Typography>
                                  <Typography variant="body2" color="text.secondary">
                                    {addr.city}, {addr.state} {addr.zip_code}
                                  </Typography>
                                  <Typography variant="body2" sx={{ color: ORANGE, fontWeight: 'bold', mt: 0.5 }}>
                                    📞 {addr.phone}
                                  </Typography>
                                </Box>
                              </Box>
                            </Paper>
                          }
                          sx={{ 
                            m: 0, 
                            mb: 1, 
                            alignItems: 'flex-start',
                            width: '100%',
                            '& .MuiFormControlLabel-label': { width: '100%' },
                          }}
                        />
                      ))}
                    </RadioGroup>
                  </FormControl>
                )}
              </Paper>
            </Grid>

            {/* Columna Derecha - Paquetería y Notas */}
            <Grid size={{ xs: 12, md: 6 }}>
              {/* Paquetería de Entrega — Oculto para FCL (se mueve por trailer dedicado) */}
              {isFCLSelection ? (
                <Paper sx={{ p: 2, mb: 3, bgcolor: '#FFF8E1', border: '1px dashed #FF6F35' }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
                    <Box sx={{ fontSize: '1.5rem', mr: 1 }}>🚛</Box>
                    <Typography variant="subtitle1" fontWeight="bold" sx={{ color: '#E64A19' }}>
                      Envío FCL (Trailer dedicado)
                    </Typography>
                  </Box>
                  <Typography variant="body2" color="text.secondary">
                    Tu carga FCL se mueve en un trailer/contenedor completo asignado por EntregaX hacia la dirección
                    que indiques. <strong>No se requiere seleccionar paquetería externa.</strong>
                  </Typography>
                </Paper>
              ) : (
              <Paper sx={{ p: 2, mb: 3 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
                  <Box sx={{ fontSize: '1.5rem', mr: 1 }}>🚛</Box>
                  <Typography variant="subtitle1" fontWeight="bold">
                    {t('cd.delivery.carrierService')}
                  </Typography>
                </Box>
                {!selectedDeliveryAddress ? (
                  <Box sx={{
                    p: 2,
                    bgcolor: '#fff3e0',
                    borderRadius: 1,
                    border: '1px dashed #ff9800',
                    textAlign: 'center',
                  }}>
                    <Typography variant="body2" color="text.secondary">
                      📍 Primero agrega y selecciona una <b>Dirección de Entrega</b> para ver las paqueterías disponibles en tu zona.
                    </Typography>
                  </Box>
                ) : (
                <>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  {t('cd.delivery.selectCarrier')}
                </Typography>

                {(() => {
                  // 🗺️ Detectar zona por código postal de la dirección seleccionada
                  const selectedAddrObj = deliveryAddresses.find(a => a.id === selectedDeliveryAddress);
                  const zipStr = String(selectedAddrObj?.zip_code || '').trim();
                  const padded = /^\d{4,5}$/.test(zipStr) ? zipStr.padStart(5, '0') : '';
                  const p2 = padded.substring(0, 2);
                  const inMtyMetro = ['64','65','66','67'].includes(p2);
                  const inCdmxMetro = [
                    '01','02','03','04','05','06','07','08','09',
                    '10','11','12','13','14','15','16',
                    '50','51','52','53','54','55','56','57'
                  ].includes(p2);
                  const inMetro = inMtyMetro || inCdmxMetro;

                  // TDI Express (guías TDX) y TDI Aéreo (guías AIR): en zona metro
                  // solo se ofrece EntregaX Local (MTY o CDMX) + Por Cobrar — sin Paquete Express.
                  const isTdiService = selectedPackageIds.some(pkgId => {
                    const pkg = packages.find(p => p.id === pkgId);
                    const svc = String(pkg?.shipment_type || pkg?.servicio || '').toUpperCase();
                    return svc === 'TDI_EXPRESS' || svc === 'TDI_AEREO';
                  });

                  // PO Box USA: EntregaX Local CDMX nunca es opción válida
                  const isPoboxSelection = selectedPackageIds.some(pkgId => {
                    const pkg = packages.find(p => p.id === pkgId);
                    return String(pkg?.shipment_type || pkg?.servicio || '').toUpperCase() === 'POBOX_USA';
                  });

                  // Kit de Bienvenida (guía USK-): la tarifa Estafeta prepagado $99
                  // (1 Kilo) es EXCLUSIVA del kit. Se oculta en guías normales.
                  const isKitSelection = selectedPackageIds.some(pkgId => {
                    const pkg = packages.find(p => p.id === pkgId);
                    return String(pkg?.tracking_internal || '').toUpperCase().startsWith('USK-');
                  });
                  const KIT_ONLY_CARRIERS = ['estafeta_pre'];
                  const isKitOnlyCarrier = (s: { id: string }) =>
                    KIT_ONLY_CARRIERS.includes(String(s.id || '').toLowerCase());

                  // Reglas de filtrado:
                  //  - PO Box USA → nunca CDMX local
                  //  - MTY metro  → Entregax Local MTY + (Paquete Express si !TDI) + Por Cobrar
                  //  - CDMX metro → Entregax Local CDMX (solo si NO es PO Box) + (Paquete Express si !TDI) + Por Cobrar
                  //  - Fuera de ambas → ocultar locales (queda Paquete Express / Por Cobrar)
                  const filterByZip = (s: { id: string }) => {
                    const id = String(s.id || '').toLowerCase();
                    const isLocalMty = id === 'local' || id === 'entregax_local_mty' || id === 'entregax_local';
                    const isLocalCdmx = id === 'entregax_local_cdmx';
                    const isPaqueteExpress = id === 'paquete_express' || id === 'paquete_express_pc';
                    // PO Box USA: nunca mostrar CDMX local
                    if (isPoboxSelection && isLocalCdmx) return false;
                    // En zona metro, ocultar Paquete Express cuando existe EntregaX
                    // Local para esa zona (el local es gratis y más rápido) o es TDI.
                    // Ej.: dirección en Monterrey (64/65/66/67) con Aéreo China → solo
                    // EntregaX Local MTY, sin Paquete Express.
                    const hasLocalForZone = carrierServices.some(cs => {
                      const cid = String(cs.id || '').toLowerCase();
                      if (inMtyMetro) return cid === 'local' || cid === 'entregax_local_mty' || cid === 'entregax_local';
                      if (inCdmxMetro && !isPoboxSelection) return cid === 'entregax_local_cdmx';
                      return false;
                    });
                    if (inMetro && (isTdiService || hasLocalForZone) && isPaqueteExpress) return false;
                    // En MTY metro ocultamos Local CDMX y viceversa.
                    if (inMtyMetro)  return !isLocalCdmx;
                    if (inCdmxMetro) return !isLocalMty;
                    // Fuera de zonas metro: ocultar ambos locales
                    return !isLocalMty && !isLocalCdmx;
                  };

                  // Ocultar carriers exclusivos de kit (ej. Estafeta $99) si la guía NO es USK.
                  const visibleCarriers = carrierServices.filter(s => isKitSelection || !isKitOnlyCarrier(s));
                  const standardCarriers = visibleCarriers.filter(s => !s.isCollect && filterByZip(s));
                  // Por Cobrar disponible en todas las zonas (antes estaba bloqueado en metro)
                  const collectCarriers = visibleCarriers.filter(s => s.isCollect);
                  void inMetro;
                  return (
                <FormControl component="fieldset" fullWidth>
                  <RadioGroup
                    value={selectedCarrierService}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedCarrierService(val);
                      if (val !== 'por_cobrar') {
                        setSelectedCollectCarrier('');
                        setCollectDocsExpanded(false);
                      }
                    }}
                  >
                    {/* Standard carriers (Gratis, PQTX, etc.) */}
                    {standardCarriers.map((service) => (
                      <FormControlLabel
                        key={service.id}
                        value={service.id}
                        disabled={!!(service.isDynamic && pqtxNoCoverage)}
                        control={<Radio color="primary" />}
                        label={
                          <Paper
                            elevation={selectedCarrierService === service.id ? 2 : 0}
                            sx={{
                              p: isMobile ? 1.5 : 2,
                              bgcolor: service.isDynamic && pqtxNoCoverage ? '#fafafa' : selectedCarrierService === service.id ? 'primary.50' : 'transparent',
                              border: service.isDynamic && pqtxNoCoverage ? '1px solid #e0e0e0' : selectedCarrierService === service.id ? `2px solid ${ORANGE}` : '1px solid #eee',
                              borderRadius: 2,
                              width: '100%',
                              minHeight: isMobile ? 70 : 90,
                              opacity: service.isDynamic && pqtxNoCoverage ? 0.7 : 1,
                            }}
                          >
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: isMobile ? 1 : 2 }}>
                              <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: isMobile ? 70 : 100, flexShrink: 0 }}>
                                {service.icon && (service.icon.startsWith('http') || service.icon.startsWith('/uploads') || service.icon.startsWith('uploads/')) && !carrierImageFailed[service.id] ? (
                                  <Box 
                                    component="img" 
                                    src={service.icon} 
                                    alt={service.name || 'Paquetería'}
                                    onError={() => {
                                      setCarrierImageFailed((prev) => ({ ...prev, [service.id]: true }));
                                    }}
                                    sx={{ width: isMobile ? 60 : 100, height: isMobile ? 36 : 60, objectFit: 'contain' }}
                                  />
                                ) : service.icon && (service.icon.startsWith('http') || service.icon.startsWith('/uploads') || service.icon.startsWith('uploads/')) ? (
                                  <Typography sx={{ fontSize: isMobile ? '0.8rem' : '0.95rem', fontWeight: 700, textAlign: 'center', lineHeight: 1.2 }}>
                                    {getCarrierImageFallbackText(service.id, service.name)}
                                  </Typography>
                                ) : (
                                  <Box sx={{ fontSize: isMobile ? '1.8rem' : '2.5rem' }}>{service.icon || '🚛'}</Box>
                                )}
                                <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, textAlign: 'center', lineHeight: 1.2 }}>
                                  ⏱ {service.description}
                                </Typography>
                                {/* La condición del servicio, visible desde el principio.
                                    El catálogo la guarda —la guía prepagada de Estafeta dice
                                    "Guía de 1 Kilo"— pero no se enseñaba en ninguna parte: el
                                    cliente sólo veía el "$99", lo elegía, y después había que
                                    avisarle que su envío no procedía por ese monto
                                    (TKT-2026-3716, tarea 1065). */}
                                {service.subtext && (
                                  <Typography variant="caption" sx={{
                                    mt: 0.25, textAlign: 'center', lineHeight: 1.2,
                                    color: '#B45309', fontWeight: 600,
                                  }}>
                                    {service.subtext}
                                  </Typography>
                                )}
                              </Box>
                              <Box sx={{ flex: 1 }} />
                              <Box sx={{ textAlign: 'right' }}>
                                {(() => {
                                  // 🛬 TDI Aéreo China: Paquete Express está incluido en el flete aéreo
                                  const isIncludedInFreight = selectedServiceType === 'china_air' && service.id === 'paquete_express';
                                  if (isIncludedInFreight && service.price !== 'GRATIS' && service.price !== 'API' && service.price !== 'Cotizar' && !(service.isDynamic && pqtxQuoteLoading)) {
                                    return (
                                      <>
                                        <Typography variant="body2" sx={{ textDecoration: 'line-through', color: 'text.disabled' }}>
                                          {service.price}{!service.isTotalPrice && <Typography component="span" variant="caption" sx={{ ml: 0.3 }}>/caja</Typography>}
                                        </Typography>
                                        <Typography variant="body1" fontWeight="bold" sx={{ color: 'success.main' }}>
                                          ✓ INCLUIDO
                                        </Typography>
                                        <Typography variant="caption" color="success.main">
                                          en flete aéreo
                                        </Typography>
                                      </>
                                    );
                                  }
                                  return (
                                    <>
                                      <Typography variant="body1" fontWeight="bold" sx={{ color: service.price === 'GRATIS' ? 'success.main' : (service.isDynamic && pqtxQuoteLoading) ? 'text.secondary' : 'text.primary' }}>
                                        {service.isDynamic && pqtxQuoteLoading ? 'Cotizando...' : service.price === 'API' ? 'Cotizar' : service.price}
                                        {service.price !== 'GRATIS' && service.price !== 'API' && service.price !== 'Cotizar' && !service.isTotalPrice && !(service.isDynamic && pqtxQuoteLoading) && (
                                          <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.3 }}>/caja</Typography>
                                        )}
                                      </Typography>
                                      {applyToFullShipment && shipmentTotalBoxes > 1 && service.price !== 'GRATIS' && !service.isTotalPrice && (() => {
                                        const priceMatch = service.price.match(/[\d,.]+/);
                                        if (!priceMatch) return null;
                                        const unitPrice = parseFloat(priceMatch[0].replace(',', ''));
                                        const total = unitPrice * shipmentTotalBoxes;
                                        return (
                                          <Typography variant="caption" color="primary.main" fontWeight="bold">
                                            {shipmentTotalBoxes} cajas = ${total.toLocaleString('es-MX', { minimumFractionDigits: 0 })}
                                          </Typography>
                                        );
                                      })()}
                                      {service.isTotalPrice && shipmentTotalBoxes > 1 && (
                                        <Typography variant="caption" color="text.secondary">
                                          {shipmentTotalBoxes} {t('cd.delivery.boxes')} incluidas
                                        </Typography>
                                      )}
                                    </>
                                  );
                                })()}
                              </Box>
                            </Box>
                            {/* Ocurre branch info when no domicilio coverage */}
                            {service.isDynamic && pqtxOcurreInfo && !pqtxNoCoverage && (
                              <Box sx={{ mt: 1, p: 1, bgcolor: '#E3F2FD', borderRadius: 1, fontSize: 12 }}>
                                <Typography variant="caption" color="#1565C0" fontWeight="bold" display="block">
                                  📦 Entrega en Sucursal Ocurre {pqtxOcurreInfo.nearestBranch ? `(CP ${pqtxOcurreInfo.usedZip} — sucursal más cercana)` : `(CP ${pqtxOcurreInfo.usedZip})`}
                                </Typography>
                                <Typography variant="caption" color="text.secondary" display="block">
                                  Sin entrega a domicilio en tu CP. El destinatario recoge en sucursal.{' '}
                                  <a href="https://www.paquetexpress.com.mx/sucursales" target="_blank" rel="noopener noreferrer" style={{ color: '#1565C0' }}>
                                    Ver dirección de sucursal →
                                  </a>
                                </Typography>
                              </Box>
                            )}
                            {/* No coverage at all */}
                            {service.isDynamic && pqtxNoCoverage && !pqtxQuoteLoading && (
                              <Box sx={{ mt: 1, p: 1, bgcolor: '#FFF3E0', borderRadius: 1, border: '1px solid #FFB74D' }}>
                                <Typography variant="caption" color="#E65100" fontWeight="bold" display="block">
                                  🚫 Zona Fuera de Cobertura
                                </Typography>
                                <Typography variant="caption" color="text.secondary" display="block">
                                  Paquete Express no tiene cobertura a domicilio ni sucursal Ocurre cercana para tu CP.{' '}
                                  {/* Un cliente de Apatzingán vio este aviso, se quedó sin su paquetería
                                      —que en aéreo va incluida en el flete— y pagó otra opción. Al
                                      revisarlo, su CP cotizaba bien y ya le habíamos emitido una guía
                                      ahí. Ahora el sistema reintenta y, si tenemos guía previa a ese CP,
                                      ni siquiera llega aquí; pero si llega, que sepa que no es el final
                                      del camino (tarea 1087). */}
                                  <strong>Si ya te hemos enviado a esta dirección, dile a tu asesor: puede generar la guía de todos modos. </strong>
                                  <a href="https://www.paquetexpress.com.mx/sucursales" target="_blank" rel="noopener noreferrer" style={{ color: '#E65100' }}>
                                    Buscar sucursal manualmente →
                                  </a>
                                </Typography>
                              </Box>
                            )}
                          </Paper>
                        }
                        sx={{ m: 0, mb: 1, alignItems: 'flex-start', width: '100%', '& .MuiFormControlLabel-label': { width: '100%' } }}
                      />
                    ))}

                    {/* Grouped "Por cobrar" card */}
                    {collectCarriers.length > 0 && (
                      <FormControlLabel
                        value="por_cobrar"
                        control={<Radio color="primary" />}
                        label={
                          <Paper 
                            elevation={selectedCarrierService === 'por_cobrar' ? 2 : 0}
                            sx={{ 
                              p: 2, 
                              bgcolor: selectedCarrierService === 'por_cobrar' ? 'primary.50' : 'transparent',
                              border: selectedCarrierService === 'por_cobrar' ? `2px solid ${ORANGE}` : '1px solid #eee',
                              borderRadius: 2,
                              width: '100%',
                            }}
                          >
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                              <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 100, flexShrink: 0 }}>
                                <Box sx={{ fontSize: '2.5rem' }}>🚚</Box>
                                <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, textAlign: 'center', lineHeight: 1.2 }}>
                                  Otra paquetería
                                </Typography>
                              </Box>
                              <Box sx={{ flex: 1 }} />
                              <Box sx={{ textAlign: 'right' }}>
                                <Typography variant="body1" fontWeight="bold">Por cobrar</Typography>
                                {applyToFullShipment && shipmentTotalBoxes > 1 && (
                                  <Typography variant="caption" color="primary.main" fontWeight="bold">
                                    × {shipmentTotalBoxes} {t('cd.delivery.boxes')}
                                  </Typography>
                                )}
                              </Box>
                            </Box>

                            {/* Expandable collect carrier sub-options */}
                            <Collapse in={selectedCarrierService === 'por_cobrar'} timeout="auto">
                              <Box sx={{ mt: 2, pt: 2, borderTop: '1px solid #e0e0e0' }}>
                                <Typography variant="body2" fontWeight="bold" sx={{ mb: 1 }}>Selecciona paquetería:</Typography>
                                {collectCarriers.map((cc) => (
                                  <Paper
                                    key={cc.id}
                                    onClick={() => { setSelectedCollectCarrier(cc.id); setCollectDocsExpanded(true); }}
                                    sx={{
                                      p: 1.5, mb: 1, cursor: 'pointer',
                                      border: selectedCollectCarrier === cc.id ? `2px solid ${ORANGE}` : '1px solid #e0e0e0',
                                      bgcolor: selectedCollectCarrier === cc.id ? '#FFF3EE' : 'white',
                                      borderRadius: 1.5,
                                      display: 'flex', alignItems: 'center', gap: 1.5,
                                      '&:hover': { bgcolor: '#f5f5f5' },
                                    }}
                                  >
                                    {cc.icon && (cc.icon.startsWith('http') || cc.icon.startsWith('/uploads') || cc.icon.startsWith('uploads/')) && !carrierImageFailed[cc.id] ? (
                                      <Box
                                        component="img"
                                        src={cc.icon}
                                        alt={cc.name || 'Paquetería'}
                                        onError={() => {
                                          setCarrierImageFailed((prev) => ({ ...prev, [cc.id]: true }));
                                        }}
                                        sx={{ width: 70, height: 40, objectFit: 'contain' }}
                                      />
                                    ) : cc.icon && (cc.icon.startsWith('http') || cc.icon.startsWith('/uploads') || cc.icon.startsWith('uploads/')) ? (
                                      <Typography sx={{ width: 70, textAlign: 'center', fontSize: '0.82rem', fontWeight: 700, lineHeight: 1.2 }}>
                                        {getCarrierImageFallbackText(cc.id, cc.name)}
                                      </Typography>
                                    ) : (
                                      <Box sx={{ fontSize: '1.5rem' }}>{cc.icon}</Box>
                                    )}
                                    <Box sx={{ flex: 1 }}>
                                      <Typography variant="body2" fontWeight="bold">{cc.name}</Typography>
                                      <Typography variant="caption" color="text.secondary">{cc.description}</Typography>
                                    </Box>
                                    {selectedCollectCarrier === cc.id && (
                                      <Box sx={{ color: ORANGE, fontWeight: 'bold' }}>✓</Box>
                                    )}
                                  </Paper>
                                ))}

                                {/* Document uploads - shown after selecting a collect carrier */}
                                <Collapse in={collectDocsExpanded && !!selectedCollectCarrier} timeout="auto">
                                  <Box sx={{ mt: 2, pt: 2, borderTop: '1px dashed #ccc' }}>
                                    <Typography variant="body2" fontWeight="bold" sx={{ mb: 1.5, color: ORANGE }}>📄 Documentos requeridos</Typography>

                                    {/* 1. Factura del embarque */}
                                    <Box sx={{ mb: 2 }}>
                                      <Typography variant="body2" fontWeight="bold" sx={{ mb: 0.5 }}>Factura del embarque</Typography>
                                      <Button
                                        variant="outlined"
                                        component="label"
                                        size="small"
                                        fullWidth
                                        startIcon={<AddPhotoIcon />}
                                        sx={{ justifyContent: 'flex-start', textTransform: 'none', borderColor: facturaFile ? GREEN : '#ccc', color: facturaFile ? GREEN : 'text.secondary' }}
                                      >
                                        {facturaFile ? `✓ ${facturaFile.name}` : 'Subir factura (PDF o imagen)'}
                                        <input type="file" hidden accept="image/*,.pdf" onChange={(e) => setFacturaFile(e.target.files?.[0] || null)} />
                                      </Button>
                                    </Box>

                                    {/* 2. Factura de paquetería + constancia */}
                                    <Box sx={{ mb: 2 }}>
                                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
                                        <Typography variant="body2" fontWeight="bold">¿Requiere factura de la paquetería?</Typography>
                                      </Box>
                                      <Box sx={{ display: 'flex', gap: 1, mb: 1 }}>
                                        <Button size="small" variant={wantsFacturaPaqueteria ? 'contained' : 'outlined'} onClick={() => setWantsFacturaPaqueteria(true)} sx={wantsFacturaPaqueteria ? { bgcolor: ORANGE, '&:hover': { bgcolor: '#E04A18' } } : {}}>Sí</Button>
                                        <Button size="small" variant={!wantsFacturaPaqueteria ? 'contained' : 'outlined'} onClick={() => { setWantsFacturaPaqueteria(false); setConstanciaFile(null); setSaveConstancia(false); }} sx={!wantsFacturaPaqueteria ? { bgcolor: '#666', '&:hover': { bgcolor: '#555' } } : {}}>No</Button>
                                      </Box>
                                      <Collapse in={wantsFacturaPaqueteria}>
                                        <Box sx={{ pl: 1, borderLeft: `3px solid ${ORANGE}` }}>
                                          <Typography variant="caption" color="text.secondary" sx={{ mb: 0.5, display: 'block' }}>
                                            Adjunta tu Constancia de Situación Fiscal
                                          </Typography>
                                          {/* Show saved constancia option if available */}
                                          {savedConstanciaUrl && !constanciaFile && (
                                            <Box sx={{ mb: 1, p: 1, bgcolor: '#f0faf0', borderRadius: 1, border: `1px solid ${GREEN}` }}>
                                              <Typography variant="caption" color="success.main" fontWeight="bold" sx={{ display: 'block', mb: 0.5 }}>
                                                💾 Constancia guardada: {savedConstanciaName}
                                              </Typography>
                                              <Typography variant="caption" color="text.secondary">
                                                Se usará automáticamente. O sube una nueva para reemplazarla.
                                              </Typography>
                                            </Box>
                                          )}
                                          <Button
                                            variant="outlined"
                                            component="label"
                                            size="small"
                                            fullWidth
                                            startIcon={<AddPhotoIcon />}
                                            sx={{ justifyContent: 'flex-start', textTransform: 'none', mb: 1, borderColor: (constanciaFile || savedConstanciaUrl) ? GREEN : '#ccc', color: (constanciaFile || savedConstanciaUrl) ? GREEN : 'text.secondary' }}
                                          >
                                            {constanciaFile ? `✓ ${constanciaFile.name}` : savedConstanciaUrl ? 'Cambiar constancia' : 'Subir constancia (PDF o imagen)'}
                                            <input type="file" hidden accept="image/*,.pdf" onChange={(e) => setConstanciaFile(e.target.files?.[0] || null)} />
                                          </Button>
                                          {constanciaFile && (
                                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                              <input type="checkbox" checked={saveConstancia} onChange={(e) => setSaveConstancia(e.target.checked)} id="save-constancia" />
                                              <label htmlFor="save-constancia" style={{ fontSize: '0.75rem', color: '#666' }}>Guardar para futuros envíos</label>
                                            </Box>
                                          )}
                                        </Box>
                                      </Collapse>
                                    </Box>

                                    {/* 3. Guía de otra paquetería */}
                                    <Box sx={{ mb: 1 }}>
                                      <Typography variant="body2" fontWeight="bold" sx={{ mb: 0.5 }}>Guía de paquetería (opcional)</Typography>
                                      <Button
                                        variant="outlined"
                                        component="label"
                                        size="small"
                                        fullWidth
                                        startIcon={<AddPhotoIcon />}
                                        sx={{ justifyContent: 'flex-start', textTransform: 'none', borderColor: guiaExternaFile ? GREEN : '#ccc', color: guiaExternaFile ? GREEN : 'text.secondary' }}
                                      >
                                        {guiaExternaFile ? `✓ ${guiaExternaFile.name}` : 'Subir guía (PDF o imagen)'}
                                        <input type="file" hidden accept="image/*,.pdf" onChange={(e) => setGuiaExternaFile(e.target.files?.[0] || null)} />
                                      </Button>
                                    </Box>
                                  </Box>
                                </Collapse>
                              </Box>
                            </Collapse>
                          </Paper>
                        }
                        sx={{ m: 0, mb: 1, alignItems: 'flex-start', width: '100%', '& .MuiFormControlLabel-label': { width: '100%' } }}
                      />
                    )}
                  </RadioGroup>
                </FormControl>
                  );
                })()}

                {/* Total */}
                <Box sx={{ mt: 2, pt: 2, borderTop: '2px solid #eee' }}>
                  {(() => {
                    const svc = carrierServices.find(s => s.id === selectedCarrierService);
                    const isIncludedInFreight = selectedServiceType === 'china_air' && selectedCarrierService === 'paquete_express';
                    if (!isIncludedInFreight || !svc) return null;
                    if (svc.price === 'GRATIS' || svc.price === 'API' || svc.price === 'Cotizar') return null;
                    const priceMatch = svc.price.match(/[\d,.]+/);
                    if (!priceMatch) return null;
                    const unitPrice = parseFloat(priceMatch[0].replace(',', ''));
                    const grossTotal = svc.isTotalPrice ? unitPrice : unitPrice * (applyToFullShipment && shipmentTotalBoxes > 1 ? shipmentTotalBoxes : 1);
                    const grossLabel = `$${grossTotal.toLocaleString('es-MX', { minimumFractionDigits: 0 })}`;
                    return (
                      <>
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                          <Typography variant="body2" color="text.secondary">Paquete Express:</Typography>
                          <Typography variant="body2" color="text.secondary">{grossLabel}</Typography>
                        </Box>
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 1 }}>
                          <Typography variant="body2" sx={{ color: 'success.main', fontWeight: 600 }}>
                            Descuento (incluido en flete aéreo):
                          </Typography>
                          <Typography variant="body2" sx={{ color: 'success.main', fontWeight: 700 }}>
                            -{grossLabel}
                          </Typography>
                        </Box>
                      </>
                    );
                  })()}
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Typography variant="subtitle1" fontWeight="bold">{t('cd.delivery.total')}</Typography>
                    <Box sx={{ textAlign: 'right' }}>
                      <Typography variant="h6" fontWeight="bold" sx={{ color: ((selectedServiceType === 'china_air' && selectedCarrierService === 'paquete_express') || selectedCarrierService === 'local' || carrierServices.find(s => s.id === selectedCarrierService)?.price === 'GRATIS') ? 'success.main' : 'text.primary' }}>
                        {(() => {
                          if (selectedCarrierService === 'por_cobrar') return 'Por cobrar';
                          // 🛬 TDI Aéreo China: Paquete Express incluido en flete aéreo
                          if (selectedServiceType === 'china_air' && selectedCarrierService === 'paquete_express') return 'INCLUIDO';
                          const selectedService = carrierServices.find(s => s.id === selectedCarrierService);
                          if (!selectedService) return 'GRATIS';
                          if (selectedService.price === 'GRATIS') return 'GRATIS';
                          if (selectedService.isDynamic && pqtxQuoteLoading) return 'Cotizando...';
                          if (selectedService.price === 'API') return 'Selecciona dirección';
                          if (selectedService.price === 'Cotizar') return 'Cotizar';
                          // If isTotalPrice, the price already includes all boxes
                          if (selectedService.isTotalPrice) return selectedService.price;
                          if (applyToFullShipment && shipmentTotalBoxes > 1) {
                            const priceMatch = selectedService.price.match(/[\d,.]+/);
                            if (priceMatch) {
                              const unitPrice = parseFloat(priceMatch[0].replace(',', ''));
                              const total = unitPrice * shipmentTotalBoxes;
                              return `$${total.toLocaleString('es-MX', { minimumFractionDigits: 0 })}`;
                            }
                          }
                          return selectedService.price;
                        })()}
                      </Typography>
                      {selectedCarrierService !== 'por_cobrar' && !(selectedServiceType === 'china_air' && selectedCarrierService === 'paquete_express') && applyToFullShipment && shipmentTotalBoxes > 1 && (() => {
                        const svc = carrierServices.find(s => s.id === selectedCarrierService);
                        if (!svc || svc.price === 'GRATIS') return null;
                        if (svc.isTotalPrice) return <Typography variant="caption" color="text.secondary">{shipmentTotalBoxes} cajas incluidas</Typography>;
                        return <Typography variant="caption" color="text.secondary">{svc.price}/caja × {shipmentTotalBoxes} {t('cd.delivery.boxes')}</Typography>;
                      })()}
                    </Box>
                  </Box>
                </Box>
                </>
                )}
              </Paper>
              )}

              {/* Notas Adicionales */}
              <Paper sx={{ p: 2 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
                  <Box sx={{ fontSize: '1.2rem', mr: 1 }}>📝</Box>
                  <Typography variant="subtitle1" fontWeight="bold">
                    {t('cd.delivery.additionalNotes')}
                  </Typography>
                </Box>
                <TextField
                  fullWidth
                  multiline
                  rows={4}
                  placeholder={t('cd.delivery.notesPlaceholder')}
                  value={deliveryNotes}
                  onChange={(e) => setDeliveryNotes(e.target.value)}
                  size="small"
                  sx={{ mt: 1 }}
                />
              </Paper>
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions sx={{ p: 3, bgcolor: '#f8f9fa' }}>
          <Button 
            onClick={() => { setDeliveryModalOpen(false); setApplyToFullShipment(false); }}
            size="large"
          >
            {t('common.cancel')}
          </Button>
          <Button 
            variant="contained" 
            size="large"
            onClick={handleAssignDelivery}
            disabled={deliveryLoading || !selectedDeliveryAddress || (!isFCLSelection && selectedCarrierService === 'por_cobrar' && !selectedCollectCarrier)}
            startIcon={deliveryLoading ? <CircularProgress size={20} /> : <Box sx={{ fontSize: '1.2rem' }}>✅</Box>}
            sx={{ 
              bgcolor: ORANGE, 
              minWidth: 200,
              py: 1.5,
              fontSize: '1.1rem',
              '&:hover': { bgcolor: '#E04A18' }
            }}
          >
            {deliveryLoading ? t('common.saving') : t('cd.delivery.saveInstructions')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Modal Historial de Paquetes */}
      <Dialog open={historyModalOpen} onClose={() => setHistoryModalOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <HistoryIcon color="primary" />
          {t('cd.history.title')}
        </DialogTitle>
        <DialogContent>
          {historyPackages.length === 0 ? (
            <Box sx={{ textAlign: 'center', py: 4 }}>
              <InventoryIcon sx={{ fontSize: 64, color: 'text.disabled', mb: 2 }} />
              <Typography color="text.secondary">{t('cd.history.noHistory')}</Typography>
            </Box>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>{t('cd.history.tracking')}</TableCell>
                    <TableCell>{t('cd.history.description')}</TableCell>
                    <TableCell>{t('cd.history.status')}</TableCell>
                    <TableCell>Fecha</TableCell>
                    <TableCell align="center">Acciones</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {historyPackages.map((pkg) => (
                    <TableRow key={pkg.id}>
                      <TableCell>
                        <Typography variant="body2" fontFamily="monospace">{pkg.tracking}</Typography>
                      </TableCell>
                      <TableCell>{pkg.descripcion}</TableCell>
                      <TableCell>
                        <Chip
                          label={getStatusDisplayLabel(pkg.status, pkg.status_label, pkg)}
                          size="small"
                          sx={{
                            bgcolor: '#FFEAD6',
                            color: '#E65100',
                            fontWeight: 700,
                            border: '1px solid #FFD0A8'
                          }}
                        />
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                          {(pkg as any).fecha_entrega || ((pkg as any).delivered_at
                            ? new Date((pkg as any).delivered_at).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' })
                            : pkg.updated_at
                              ? new Date(pkg.updated_at).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' })
                              : '—')}
                        </Typography>
                      </TableCell>
                      <TableCell align="center">
                        <Button
                          size="small"
                          variant="outlined"
                          sx={{ color: ORANGE, borderColor: ORANGE, fontWeight: 'bold', fontSize: '0.7rem', '&:hover': { bgcolor: 'rgba(240,90,40,0.06)', borderColor: ORANGE } }}
                          onClick={() => {
                            setSelectedPackage(pkg);
                            setPackageDetailOpen(true);
                            cargarRecorrido((pkg as any).container_number);
                          }}
                        >
                          Ver Detalles
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setHistoryModalOpen(false)}>{t('common.close')}</Button>
        </DialogActions>
      </Dialog>

      {/* Modal Agregar/Editar Dirección */}
      <Dialog open={addressModalOpen} onClose={() => { setAddressModalOpen(false); setColonyOptions([]); }} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, bgcolor: ORANGE, color: 'white' }}>
          <LocationOnIcon />
          {editingAddress ? t('cd.addressModal.editTitle') : t('cd.addressModal.newTitle')}
        </DialogTitle>
        <DialogContent>
          <Grid container spacing={2} sx={{ mt: 1 }}>
            {/* Alias */}
            <Grid size={12}>
              <TextField
                fullWidth
                size="small"
                label={t('cd.addressModal.alias')}
                value={addressForm.alias}
                onChange={(e) => setAddressForm({ ...addressForm, alias: e.target.value })}
                placeholder="Ej: Casa, Oficina, Bodega..."
              />
            </Grid>

            {/* Nombre/s y Apellido/s */}
            <Grid size={6}>
              <TextField
                fullWidth
                size="small"
                label="Nombre(s) *"
                value={addressForm.first_name}
                onChange={(e) => setAddressForm({ ...addressForm, first_name: e.target.value })}
                required
              />
            </Grid>
            <Grid size={6}>
              <TextField
                fullWidth
                size="small"
                label="Apellido(s) *"
                value={addressForm.last_name}
                onChange={(e) => setAddressForm({ ...addressForm, last_name: e.target.value })}
                required
              />
            </Grid>

            {/* Código de País + Teléfono */}
            <Grid size={4}>
              <FormControl fullWidth size="small">
                <InputLabel>Clave País</InputLabel>
                <Select
                  value={addressForm.country_code}
                  label="Clave País"
                  onChange={(e) => setAddressForm({ ...addressForm, country_code: e.target.value as string })}
                >
                  <MenuItem value="+52">🇲🇽 +52</MenuItem>
                  <MenuItem value="+1">🇺🇸 +1</MenuItem>
                  <MenuItem value="+86">🇨🇳 +86</MenuItem>
                  <MenuItem value="+57">🇨🇴 +57</MenuItem>
                  <MenuItem value="+34">🇪🇸 +34</MenuItem>
                </Select>
              </FormControl>
            </Grid>
            <Grid size={8}>
              <TextField
                fullWidth
                size="small"
                label="Teléfono"
                value={addressForm.phone}
                onChange={(e) => setAddressForm({ ...addressForm, phone: e.target.value.replace(/\D/g, '') })}
                placeholder="10 dígitos"
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">📱</InputAdornment>
                    ),
                  }
                }}
              />
            </Grid>

            {/* Divider: Dirección */}
            <Grid size={12}>
              <Divider sx={{ my: 0.5 }}>
                <Chip label="📍 Dirección" size="small" />
              </Divider>
            </Grid>

            {/* Código Postal (primero para auto-fill) */}
            <Grid size={4}>
              <TextField
                fullWidth
                size="small"
                label="Código Postal *"
                value={addressForm.zip_code}
                onChange={(e) => {
                  const cp = e.target.value.replace(/\D/g, '').substring(0, 5);
                  setAddressForm({ ...addressForm, zip_code: cp });
                  if (cp.length === 5) {
                    handleZipCodeLookup(cp);
                  }
                }}
                placeholder="5 dígitos"
                slotProps={{
                  input: {
                    endAdornment: zipLookupLoading ? (
                      <InputAdornment position="end">
                        <CircularProgress size={18} />
                      </InputAdornment>
                    ) : null,
                  }
                }}
              />
            </Grid>
            <Grid size={4}>
              {colonyOptions.length > 0 ? (
                <Autocomplete
                  freeSolo
                  size="small"
                  options={colonyOptions}
                  value={addressForm.colony}
                  onChange={(_e, newValue) => setAddressForm({ ...addressForm, colony: newValue || '' })}
                  onInputChange={(_e, newInput) => setAddressForm({ ...addressForm, colony: newInput })}
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      label="Colonia *"
                      required
                      placeholder="Selecciona la colonia"
                    />
                  )}
                />
              ) : (
                <TextField
                  fullWidth
                  size="small"
                  label="Colonia *"
                  value={addressForm.colony}
                  onChange={(e) => setAddressForm({ ...addressForm, colony: e.target.value })}
                  placeholder="Ingresa el C.P."
                />
              )}
            </Grid>
            <Grid size={4}>
              <TextField
                fullWidth
                size="small"
                label="Estado *"
                required
                value={addressForm.state}
                onChange={(e) => setAddressForm({ ...addressForm, state: e.target.value })}
                slotProps={{
                  input: {
                    readOnly: !!addressForm.state && colonyOptions.length > 0,
                  }
                }}
                sx={addressForm.state && colonyOptions.length > 0 ? { '& .MuiInputBase-root': { bgcolor: '#f5f5f5' } } : {}}
              />
            </Grid>

            {/* Ciudad / Municipio */}
            <Grid size={12}>
              <TextField
                fullWidth
                size="small"
                label="Ciudad / Municipio *"
                required
                value={addressForm.city}
                onChange={(e) => setAddressForm({ ...addressForm, city: e.target.value })}
                placeholder="Ej: Monterrey, Guadalajara, Ciudad de México"
              />
            </Grid>

            {/* Calle + Número Ext + Int */}
            <Grid size={6}>
              <TextField
                fullWidth
                size="small"
                label={t('cd.addressModal.street') + ' *'}
                required
                value={addressForm.street}
                onChange={(e) => setAddressForm({ ...addressForm, street: e.target.value })}
              />
            </Grid>
            <Grid size={3}>
              <TextField
                fullWidth
                size="small"
                label={t('cd.addressModal.ext')}
                value={addressForm.exterior_number}
                onChange={(e) => setAddressForm({ ...addressForm, exterior_number: e.target.value })}
              />
            </Grid>
            <Grid size={3}>
              <TextField
                fullWidth
                size="small"
                label={t('cd.addressModal.int')}
                value={addressForm.interior_number}
                onChange={(e) => setAddressForm({ ...addressForm, interior_number: e.target.value })}
              />
            </Grid>

            {/* Referencia */}
            <Grid size={12}>
              <TextField
                fullWidth
                size="small"
                label={t('cd.addressModal.reference')}
                multiline
                rows={2}
                value={addressForm.reference}
                onChange={(e) => setAddressForm({ ...addressForm, reference: e.target.value })}
                placeholder={t('cd.addressModal.referencePlaceholder')}
              />
            </Grid>

            {/* Horario de Recepción */}
            <Grid size={12}>
              <TextField
                fullWidth
                size="small"
                label="Horario de Recepción"
                multiline
                rows={2}
                value={addressForm.reception_hours}
                onChange={(e) => setAddressForm({ ...addressForm, reception_hours: e.target.value })}
                placeholder="Ej: Lunes a Viernes 9:00 AM - 6:00 PM, Sábado 10:00 AM - 2:00 PM"
              />
            </Grid>

            {/* Ocurre: el cliente recoge en oficina (no entrega a domicilio) */}
            <Grid size={12}>
              <FormControlLabel
                control={<Switch checked={!!addressForm.is_ocurre} onChange={(e) => setAddressForm({ ...addressForm, is_ocurre: e.target.checked })} />}
                label={<Box><Typography variant="body2" fontWeight={600}>Ocurre (recolección en oficina)</Typography><Typography variant="caption" color="text.secondary">Actívalo si el cliente recoge en la oficina/sucursal en vez de entrega a domicilio.</Typography></Box>}
              />
            </Grid>

            {/* Divider: Asignar Servicios */}
            <Grid size={12}>
              <Divider sx={{ my: 0.5 }}>
                <Chip label="📦 Asignar a Servicios" size="small" />
              </Divider>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1, mb: 0.5 }}>
                Selecciona los servicios donde esta dirección será la predeterminada:
              </Typography>
            </Grid>
            <Grid size={12}>
              <FormGroup>
                {[
                  { value: 'air', label: '✈️ Aéreo China', color: '#2196F3', serviceType: 'china_air' },
                  { value: 'maritime', label: '🚢 Marítimo China', color: '#00897B', serviceType: 'china_sea' },
                  { value: 'tdi_express', label: '✈️ TDI Express', color: '#7B1FA2', serviceType: 'tdi_express' },
                  { value: 'dhl', label: '📮 Liberación MTY', color: '#D32F2F', serviceType: 'dhl' },
                  { value: 'usa', label: '📦 PO Box USA', color: '#F05A28', serviceType: 'usa_pobox' },
                ].map(svc => {
                  const isChecked = addressForm.service_types.includes(svc.value);
                  const currentCarrier = addressForm.carrier_config[svc.value] || '';
                  // Fetch carriers for this specific service type
                  const rawCarriers = carriersPerService[svc.serviceType] || [
                        { id: 'local', name: 'EntregaX Local MTY', icon: '🚛' },
                        { id: 'express', name: 'Paquete Express', icon: '⚡' },
                      ] as any[];
                  // Trigger fetch if not cached yet
                  if (!carriersPerService[svc.serviceType]) {
                    fetchCarriersForService(svc.serviceType);
                  }
                  // Reglas de cobertura para paqueterías locales:
                  //   - "EntregaX Local CDMX" solo se ofrece si el CP es CDMX
                  //     (01000-16999).
                  //   - "EntregaX Local MTY"  solo se ofrece si el CP es MTY
                  //     (64000-67999).
                  // Aplica a TODOS los servicios (Aéreo China, Marítimo, TDI
                  // Express, DHL, PO Box) — los locales son por zona, no por
                  // tipo de servicio.
                  const cp = addressForm.zip_code || '';
                  const cpIsCdmx = isCdmxPostalCode(cp);
                  const cpIsMty = isMtyPostalCode(cp);
                  const availableCarriers = (rawCarriers as any[]).filter((c: any) => {
                    if (isLocalCdmxCarrier(c) && !cpIsCdmx) return false;
                    if (isLocalMtyCarrier(c) && !cpIsMty) return false;
                    return true;
                  });
                  // Si la selección previa quedó fuera del listado (ej. cambió el CP),
                  // limpiamos el carrier de este servicio.
                  if (currentCarrier && !availableCarriers.some((c: any) => c.id === currentCarrier)) {
                    setTimeout(() => {
                      setAddressForm(prev => {
                        const cc = { ...prev.carrier_config };
                        delete cc[svc.value];
                        return { ...prev, carrier_config: cc };
                      });
                    }, 0);
                  }
                  return (
                    <Box key={svc.value} sx={{ mb: 0.5 }}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        <FormControlLabel
                          control={
                            <Checkbox
                              size="small"
                              checked={isChecked}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setAddressForm(prev => ({
                                  ...prev,
                                  service_types: checked
                                    ? [...prev.service_types, svc.value]
                                    : prev.service_types.filter(s => s !== svc.value),
                                  // Limpiar carrier si se deselecciona el servicio
                                  carrier_config: checked ? prev.carrier_config : (() => {
                                    const cc = { ...prev.carrier_config };
                                    delete cc[svc.value];
                                    return cc;
                                  })(),
                                }));
                              }}
                              sx={{ color: svc.color, '&.Mui-checked': { color: svc.color } }}
                            />
                          }
                          label={<Typography variant="body2">{svc.label}</Typography>}
                          sx={{ mr: 0, minWidth: 170 }}
                        />
                        {isChecked && (
                          <TextField
                            select
                            size="small"
                            value={currentCarrier}
                            onChange={(e) => {
                              setAddressForm(prev => ({
                                ...prev,
                                carrier_config: { ...prev.carrier_config, [svc.value]: e.target.value },
                              }));
                            }}
                            sx={{ minWidth: 180, flex: 1 }}
                            SelectProps={{ 
                              displayEmpty: true,
                              renderValue: (val: unknown) => {
                                if (!val) return <Typography variant="body2" color="text.secondary">Sin paquetería default</Typography>;
                                const found = availableCarriers.find((c: any) => c.id === val);
                                if (!found) return <Typography variant="body2">{String(val)}</Typography>;
                                const iconIsEmoji = found.icon && !found.icon.startsWith('http') && !found.icon.startsWith('/');
                                return <Typography variant="body2" noWrap>{iconIsEmoji ? found.icon : '🚛'} {found.name}</Typography>;
                              },
                            }}
                          >
                            <MenuItem value="">
                              <Typography variant="body2" color="text.secondary">Sin paquetería default</Typography>
                            </MenuItem>
                            {availableCarriers.map((c: any) => (
                              <MenuItem key={c.id} value={c.id}>
                                <Typography variant="body2">{(c.icon && !c.icon.startsWith('http') && !c.icon.startsWith('/')) ? c.icon : '🚛'} {c.name}</Typography>
                              </MenuItem>
                            ))}
                          </TextField>
                        )}
                      </Box>
                    </Box>
                  );
                })}
              </FormGroup>
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setAddressModalOpen(false); setColonyOptions([]); }}>{t('common.cancel')}</Button>
          <Button 
            variant="contained" 
            onClick={handleSaveAddress}
            disabled={addressSaving}
            startIcon={addressSaving ? <CircularProgress size={20} /> : <CheckCircleIcon />}
            sx={{ bgcolor: ORANGE }}
          >
            {addressSaving ? t('common.saving') : t('common.save')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Modal Detalle del Paquete */}
      <Dialog 
        open={packageDetailOpen} 
        onClose={() => {
          setPackageDetailOpen(false);
          setHighlightedGuideTracking(null);
          setBoxListExpanded(false);
          setIncludedGuidesExpanded(false);
        }} 
        maxWidth="sm" 
        fullWidth
      >
        <DialogTitle sx={{ 
          display: 'flex', 
          alignItems: 'center', 
          justifyContent: 'space-between',
          bgcolor: ORANGE,
          color: 'white',
          py: 2
        }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <InventoryIcon />
            <Typography variant="h6" fontWeight="bold">{t('cd.detail.title')}</Typography>
          </Box>
          <IconButton onClick={() => {
            setPackageDetailOpen(false);
            setHighlightedGuideTracking(null);
          }} sx={{ color: 'white' }}>
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 0 }}>
          {selectedPackage && (
            <Box>
              {/* Header con Tracking */}
              <Box sx={{ bgcolor: '#f8f9fa', p: 2, borderBottom: '1px solid #e0e0e0' }}>
                <Typography variant="caption" color="text.secondary">{t('cd.detail.trackingNumber')}</Typography>
                <Typography variant="h5" fontFamily="monospace" fontWeight="bold" sx={{ color: ORANGE }}>
                  {selectedPackage.tracking}
                </Typography>
                {selectedPackage.tracking_provider && (
                  <Typography variant="body2" sx={{ mt: 0.5, color: '#333', fontFamily: 'monospace' }}>
                    🚚 <strong>Guía Proveedor:</strong> {selectedPackage.tracking_provider}
                  </Typography>
                )}
                {/* Para masters: mostrar todas las guías de proveedor concatenadas */}
                {selectedPackage.is_master && !selectedPackage.tracking_provider && selectedPackage.included_guides && selectedPackage.included_guides.some(g => g.tracking_provider) && (
                  <Typography variant="body2" sx={{ mt: 0.5, color: '#333' }}>
                    🚚 <strong>Guía Origen:</strong>{' '}
                    <span style={{ fontFamily: 'monospace' }}>
                      {selectedPackage.included_guides.filter(g => g.tracking_provider).map(g => g.tracking_provider).join(', ')}
                    </span>
                  </Typography>
                )}
                {/* Guía nacional (última milla MX) */}
                {selectedPackage.national_tracking && (
                  // En columna a propósito. El número tenía `display:
                  // inline-block` y un Button de MUI es `inline-flex`: los dos
                  // son de línea, así que compartían renglón y el `mt` del
                  // botón lo encimaba sobre la guía. Es lo que se ve en la
                  // captura de Juan y lo que él llamó "muy apretada la info"
                  // (tarea 751).
                  <Box sx={{ mt: 1, p: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.75, bgcolor: ((selectedPackage.national_carrier || '').toLowerCase().includes('local') ? '#fff3e0' : '#E3F2FD'), borderRadius: 1, border: ((selectedPackage.national_carrier || '').toLowerCase().includes('local') ? `1px solid ${ORANGE}` : '1px solid #1976d2') }}>
                    <Typography variant="body2" sx={{ color: ((selectedPackage.national_carrier || '').toLowerCase().includes('local') ? '#bf360c' : '#0d47a1'), fontWeight: 700 }}>
                      🇲🇽 {selectedPackage.national_carrier ? nombreDePaqueteria(selectedPackage.national_carrier) : 'Guía Nacional'}
                    </Typography>
                    {(() => {
                      // El número va como TEXTO, no como enlace. Se muestra
                      // corto —sin el 001001 de caja—, que era lo que pedía Juan:
                      // copiar y pegar el que enseñábamos no encontraba la guía.
                      //
                      // Enlace ya no: abajo está el botón "Rastrear en Paquete
                      // Express" apuntando al mismo lado. El número subrayado y
                      // el botón competían por el mismo clic y apretaban el
                      // bloque, que es lo que Juan reportó después ("veo muy
                      // apretada la info"). El número es para copiarlo; el
                      // botón, para abrirlo.
                      const g = guiaNacionalVisible(selectedPackage.national_carrier, selectedPackage.national_tracking);
                      const color = (selectedPackage.national_carrier || '').toLowerCase().includes('local') ? ORANGE : '#1976d2';
                      return (
                        <Typography variant="body1" sx={{ fontFamily: 'monospace', fontWeight: 700, color, userSelect: 'all' }}>
                          {g.numero}
                        </Typography>
                      );
                    })()}
                    {selectedPackage.carrier_service_request_code && (
                      <Typography variant="body2" sx={{ mt: 0.25, fontFamily: 'monospace', fontWeight: 700, color: '#6a1b9a' }}>
                        🧾 Solicitud de servicio: {selectedPackage.carrier_service_request_code}
                      </Typography>
                    )}
                    {(() => {
                      const url = guiaNacionalVisible(selectedPackage.national_carrier, selectedPackage.national_tracking).url;
                      if (!url) return null;
                      return (
                        <Button
                          variant="contained"
                          size="small"
                          onClick={() => window.open(url, '_blank', 'noopener')}
                          sx={{ bgcolor: ((selectedPackage.national_carrier || '').toLowerCase().includes('local') ? ORANGE : '#1976d2'), '&:hover': { bgcolor: ((selectedPackage.national_carrier || '').toLowerCase().includes('local') ? '#d65f00' : '#0d47a1') }, textTransform: 'none', fontWeight: 700 }}
                        >
                          🔎 Rastrear en {nombreDePaqueteria(selectedPackage.national_carrier)}
                        </Button>
                      );
                    })()}
                  </Box>
                )}

                {/* Botones de acción */}
                <Box sx={{ display: 'flex', gap: 1, mt: 1.5, flexWrap: 'wrap' }}>
                  {selectedPackage.tracking && (
                    <Button
                      variant="outlined"
                      size="small"
                      startIcon={<HistoryIcon />}
                      onClick={() => handleOpenTrajectory(selectedPackage.tracking)}
                      sx={{
                        borderColor: ORANGE,
                        color: ORANGE,
                        '&:hover': { borderColor: ORANGE, bgcolor: 'rgba(255,87,34,0.08)' }
                      }}
                    >
                      Ver Movimientos
                    </Button>
                  )}
                  {selectedPackage.image_url && (
                    <Button
                      variant="outlined"
                      size="small"
                      startIcon={<span>📷</span>}
                      onClick={() => setPhotoPreviewUrl(selectedPackage.image_url!)}
                      sx={{
                        borderColor: '#1976d2',
                        color: '#1976d2',
                        '&:hover': { borderColor: '#1976d2', bgcolor: 'rgba(25,118,210,0.08)' }
                      }}
                    >
                      Ver Foto
                    </Button>
                  )}
                </Box>
              </Box>

              {/* Info General */}
              <Box sx={{ p: 2 }}>
                {/* Descripción */}
                {selectedPackage.descripcion && (
                  <Box sx={{ mb: 2 }}>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                      {t('cd.detail.description')}
                    </Typography>
                    <Typography variant="body1">{selectedPackage.descripcion}</Typography>
                  </Box>
                )}

                {/* Dimensiones y Peso */}
                <Grid container spacing={2} sx={{ mb: 2 }}>
                  <Grid size={6}>
                    <Paper sx={{ p: 1.5, bgcolor: '#f8f9fa', textAlign: 'center' }}>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>⚖️ {t('cd.detail.weight')}</Typography>
                      <Typography variant="h6" fontWeight="bold">
                        {(() => {
                          // Para masters, usar el peso del reempaque o calcular si no existe
                          if (selectedPackage.is_master) {
                            const masterWeight = typeof selectedPackage.weight === 'string' 
                              ? parseFloat(selectedPackage.weight) 
                              : selectedPackage.weight;
                            
                            if (masterWeight) {
                              return `${masterWeight.toFixed(2)} kg`;
                            }
                            
                            // Fallback: calcular de las guías incluidas si no hay peso del master
                            if (selectedPackage.included_guides?.length) {
                              const totalWeight = selectedPackage.included_guides.reduce(
                                (sum, g) => sum + (g.weight || 0), 0
                              );
                              return totalWeight > 0 ? `${totalWeight.toFixed(2)} kg` : '--';
                            }
                          }
                          
                          // Para paquetes normales
                          const weight = typeof selectedPackage.weight === 'string' 
                            ? parseFloat(selectedPackage.weight) 
                            : selectedPackage.weight;
                          return weight ? `${weight.toFixed(2)} kg` : '--';
                        })()}
                      </Typography>
                    </Paper>
                  </Grid>
                  <Grid size={6}>
                    <Paper sx={{ p: 1.5, bgcolor: '#f8f9fa', textAlign: 'center' }}>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>📐 {t('cd.detail.dimensions')}</Typography>
                      <Typography variant="h6" fontWeight="bold" sx={{ fontSize: '0.9rem' }}>
                        {(() => {
                          // Para masters, usar las dimensiones del reempaque (caja final)
                          if (selectedPackage.is_master) {
                            return selectedPackage.dimensions || `${selectedPackage.included_guides?.length || 0} bultos`;
                          }
                          return selectedPackage.dimensions || '--';
                        })()}
                      </Typography>
                    </Paper>
                  </Grid>
                  <Grid size={6}>
                    <Paper sx={{ p: 1.5, bgcolor: '#f8f9fa', textAlign: 'center' }}>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('cd.detail.volumeCBM')}</Typography>
                      <Typography variant="h6" fontWeight="bold">
                        {(() => {
                          // Para masters, usar el CBM de la caja final del reempaque
                          const cbm = typeof selectedPackage.cbm === 'string' 
                            ? parseFloat(selectedPackage.cbm) 
                            : selectedPackage.cbm;
                          return cbm ? `${cbm.toFixed(4)} m³` : '--';
                        })()}
                      </Typography>
                    </Paper>
                  </Grid>
                  <Grid size={6}>
                    <Paper sx={{ p: 1.5, bgcolor: '#f8f9fa', textAlign: 'center' }}>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('cd.detail.declaredValue')}</Typography>
                      <Typography variant="h6" fontWeight="bold">
                        {(() => {
                          // Para masters, usar el valor declarado total del reempaque
                          const value = typeof selectedPackage.declared_value === 'string' 
                            ? parseFloat(selectedPackage.declared_value) 
                            : selectedPackage.declared_value;
                          return value ? `$${value.toLocaleString()} USD` : '--';
                        })()}
                      </Typography>
                    </Paper>
                  </Grid>
                </Grid>

                {/* Guías Incluidas (para consolidaciones) */}
                {selectedPackage.is_master && selectedPackage.included_guides && selectedPackage.included_guides.length > 0 && (
                  <Box sx={{ mb: 2 }}>
                    <Button
                      fullWidth
                      variant="outlined"
                      onClick={() => setIncludedGuidesExpanded(!includedGuidesExpanded)}
                      endIcon={includedGuidesExpanded ? <KeyboardArrowUpIcon /> : <KeyboardArrowDownIcon />}
                      sx={{
                        justifyContent: 'space-between',
                        borderColor: '#e0e0e0',
                        color: 'text.primary',
                        textTransform: 'none',
                        fontWeight: 'bold',
                        py: 1.2,
                        bgcolor: includedGuidesExpanded ? '#f5f5f5' : 'transparent',
                        '&:hover': { bgcolor: '#f5f5f5', borderColor: ORANGE }
                      }}
                    >
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        📋 {t('cd.detail.includedGuides')} ({selectedPackage.included_guides.length})
                      </Box>
                    </Button>
                    <Collapse in={includedGuidesExpanded} timeout="auto">
                    <Paper sx={{ bgcolor: '#f8f9fa', mt: 0.5 }}>
                      {selectedPackage.included_guides.map((guide, idx) => {
                        const isHighlighted = highlightedGuideTracking === guide.tracking;
                        return (
                        <Box 
                          key={guide.id} 
                          sx={{ 
                            p: 1.5, 
                            borderBottom: idx < (selectedPackage.included_guides?.length || 0) - 1 ? '1px solid #e0e0e0' : 'none',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            bgcolor: isHighlighted ? '#fff3e0' : 'transparent',
                            borderLeft: isHighlighted ? `4px solid ${ORANGE}` : 'none',
                            transition: 'all 0.3s'
                          }}
                        >
                          <Box>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                              <Typography variant="body2" fontFamily="monospace" fontWeight="bold">{guide.tracking}</Typography>
                              {isHighlighted && (
                                <Chip 
                                  label="🔍 Buscado" 
                                  size="small" 
                                  sx={{ height: 18, fontSize: '0.65rem', bgcolor: ORANGE, color: 'white' }}
                                />
                              )}
                            </Box>
                            {guide.tracking_provider && (
                              <Typography variant="caption" sx={{ display: 'block', color: '#555', fontFamily: 'monospace' }}>
                                🚚 {guide.tracking_provider}
                              </Typography>
                            )}
                            {guide.description && (
                              <Typography variant="caption" color="text.secondary">{guide.description}</Typography>
                            )}
                          </Box>
                          <Box sx={{ textAlign: 'right' }}>
                            {guide.status && (
                              <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', fontSize: '0.7rem' }}>
                                {getStatusDisplayLabel(guide.status)}
                              </Typography>
                            )}
                            {guide.weight && (
                              <Typography variant="caption" sx={{ display: 'block' }}>{guide.weight} kg</Typography>
                            )}
                            {guide.dimensions && (
                              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{guide.dimensions}</Typography>
                            )}
                            {(guide.pobox_tarifa_nivel != null || (guide.pobox_venta_usd != null && Number(guide.pobox_venta_usd) > 0)) && (
                              <Typography variant="caption" sx={{ display: 'block', color: 'success.dark', fontWeight: 600, mt: 0.25 }}>
                                {guide.pobox_tarifa_nivel != null ? `N${guide.pobox_tarifa_nivel}` : ''}
                                {guide.pobox_tarifa_nivel != null && guide.pobox_venta_usd != null ? ' · ' : ''}
                                {guide.pobox_venta_usd != null && Number(guide.pobox_venta_usd) > 0 ? `$${Number(guide.pobox_venta_usd).toFixed(2)} USD` : ''}
                              </Typography>
                            )}
                          </Box>
                        </Box>
                      )})}
                    </Paper>
                    </Collapse>
                  </Box>
                )}

                {/* Desglose de Cajas (para órdenes marítimas con total_boxes) */}
                {selectedPackage.total_boxes && selectedPackage.total_boxes > 0 && (selectedPackage.shipment_type === 'maritime' || selectedPackage.servicio === 'SEA_CHN_MX') && (
                  <Box sx={{ mb: 2 }}>
                    <Button
                      fullWidth
                      variant="outlined"
                      onClick={() => setBoxListExpanded(!boxListExpanded)}
                      endIcon={boxListExpanded ? <KeyboardArrowUpIcon /> : <KeyboardArrowDownIcon />}
                      sx={{
                        justifyContent: 'space-between',
                        borderColor: '#e0e0e0',
                        color: 'text.primary',
                        textTransform: 'none',
                        fontWeight: 'bold',
                        py: 1.2,
                        bgcolor: boxListExpanded ? '#f5f5f5' : 'transparent',
                        '&:hover': { bgcolor: '#f5f5f5', borderColor: ORANGE }
                      }}
                    >
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        📦 Desglose de Cajas ({selectedPackage.total_boxes})
                      </Box>
                    </Button>
                    <Collapse in={boxListExpanded} timeout="auto">
                      <Paper sx={{ bgcolor: '#fafafa', mt: 0.5, maxHeight: 300, overflow: 'auto', border: '1px solid #e0e0e0' }}>
                        {/* Header de la tabla */}
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', px: 2, py: 1, bgcolor: '#f0f0f0', borderBottom: '1px solid #e0e0e0', position: 'sticky', top: 0, zIndex: 1 }}>
                          <Typography variant="caption" fontWeight="bold" color="text.secondary">Caja #</Typography>
                          <Typography variant="caption" fontWeight="bold" color="text.secondary">Peso Est.</Typography>
                        </Box>
                        {Array.from({ length: selectedPackage.total_boxes ?? 0 }, (_, i) => {
                          const totalBoxes = selectedPackage.total_boxes ?? 0;
                          const pesoPerBox = selectedPackage.weight ? (Number(selectedPackage.weight) / totalBoxes) : 0;
                          return (
                            <Box
                              key={i}
                              sx={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                px: 2,
                                py: 0.8,
                                borderBottom: i < totalBoxes - 1 ? '1px solid #f0f0f0' : 'none',
                                '&:hover': { bgcolor: '#fff3e0' }
                              }}
                            >
                              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                <Box sx={{
                                  width: 24, height: 24, borderRadius: '50%',
                                  bgcolor: ORANGE, color: 'white',
                                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                                  fontSize: '0.7rem', fontWeight: 'bold'
                                }}>
                                  {i + 1}
                                </Box>
                                <Typography variant="body2">
                                  Caja {i + 1} de {totalBoxes}
                                </Typography>
                              </Box>
                              <Typography variant="caption" color="text.secondary">
                                {pesoPerBox > 0 ? `~${pesoPerBox.toFixed(1)} kg` : '--'}
                              </Typography>
                            </Box>
                          );
                        })}
                        {/* Totales */}
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', px: 2, py: 1.2, bgcolor: '#e8f5e9', borderTop: '2px solid #c8e6c9', position: 'sticky', bottom: 0 }}>
                          <Typography variant="body2" fontWeight="bold">
                            📊 Total: {selectedPackage.total_boxes ?? 0} cajas
                          </Typography>
                          <Typography variant="body2" fontWeight="bold">
                            {selectedPackage.weight ? `${Number(selectedPackage.weight).toLocaleString()} kg` : '--'}
                          </Typography>
                        </Box>
                      </Paper>
                    </Collapse>
                  </Box>
                )}

                {/* Servicios Contratados (GEX) */}
                <Box sx={{ mb: 2 }}>
                  <Typography variant="subtitle2" fontWeight="bold" sx={{ mb: 1 }}>
                    {t('cd.detail.contractedServices')}
                  </Typography>
                  {selectedPackage.has_gex ? (
                    <Paper sx={{ p: 2, bgcolor: ORANGE, color: 'white', display: 'flex', alignItems: 'center', gap: 1 }}>
                      <SecurityIcon />
                      <Box>
                        <Typography variant="body2" fontWeight="bold">{t('cd.detail.gexActive')}</Typography>
                        {selectedPackage.gex_folio && (
                          <Typography variant="caption">Folio: {selectedPackage.gex_folio}</Typography>
                        )}
                      </Box>
                    </Paper>
                  ) : (
                    <Paper sx={{ p: 2, bgcolor: '#ffebee' }}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: canContractGex(selectedPackage) ? 1.5 : 0 }}>
                        <Box sx={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                          <SecurityIcon sx={{ color: '#D32F2F' }} />
                          <Box sx={{ position: 'absolute', width: '100%', height: 2, bgcolor: '#D32F2F', transform: 'rotate(-45deg)' }} />
                        </Box>
                        <Typography variant="body2" color="error.main">
                          {t('cd.detail.noGex')}
                        </Typography>
                      </Box>
                      {canContractGex(selectedPackage) && (
                        <Button
                          fullWidth
                          variant="contained"
                          startIcon={<SecurityIcon />}
                          onClick={() => {
                            setSelectedPackageIds([selectedPackage.id]);
                            setGexTargetPackages([selectedPackage]);
                            setGexValorFactura(''); setGexDescripcion(''); setGexQuote(null);
                            setGexModalOpen(true);
                            setPackageDetailOpen(false);
                          }}
                          sx={{ bgcolor: '#D32F2F', '&:hover': { bgcolor: '#C62828' }, fontWeight: 'bold' }}
                        >
                          🛡️ Contratar Garantía Extendida
                        </Button>
                      )}
                    </Paper>
                  )}
                </Box>

                {/* Información de Entrega */}
                <Box sx={{ mb: 2 }}>
                  <Typography variant="subtitle2" fontWeight="bold" sx={{ mb: 1 }}>
                    {t('cd.detail.deliveryInfo')}
                  </Typography>
                  {(selectedPackage.delivery_address_id || 
                    selectedPackage.assigned_address_id || 
                    (selectedPackage.destination_address && 
                     selectedPackage.destination_address !== 'Pendiente de asignar')) ? (
                    <Paper sx={{ p: 2, bgcolor: '#e8f5e9' }}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                        <LocationOnIcon sx={{ color: 'success.main' }} />
                        <Typography variant="body2" fontWeight="bold" color="success.main" sx={{ flexGrow: 1 }}>
                          {selectedPackage.instructions_assigned_by_name
                            ? `Asignadas por ${selectedPackage.instructions_assigned_by_name}`
                            : t('cd.detail.instructionsAssigned')}
                        </Typography>
                        {/* ✏️ Permitir editar instrucciones mientras el paquete no
                            haya salido a ruta / no se haya entregado y aún no tenga
                            la etiqueta nacional impresa. Antes se limitaba a
                            'received_mty', lo que impedía editar cuando el paquete
                            estaba en CDMX (received_cdmx) u otro estado previo.
                            Para DHL `national_tracking` viene desde origen (la guía
                            DHL misma), por eso miramos solo `national_label_url`. */}
                        {!['delivered', 'out_for_delivery', 'sent', 'returned_to_warehouse'].includes(String(selectedPackage.status)) && !selectedPackage.national_label_url && (
                          <Tooltip title="Editar instrucciones de entrega" arrow>
                            <IconButton
                              size="small"
                              color="primary"
                              onClick={() => {
                                setSelectedPackageIds(idsParaInstrucciones(selectedPackage));
                                setSelectedPackage(null);
                                setDeliveryModalOpen(true);
                              }}
                              sx={{
                                bgcolor: 'rgba(255,255,255,0.7)',
                                '&:hover': { bgcolor: 'white' },
                              }}
                            >
                              <EditIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                      </Box>

                      {cajaSubirGuiaPropia(selectedPackage)}
                      {(() => {
                        // Resolver dirección completa desde deliveryAddresses
                        const addrId = selectedPackage.delivery_address_id || selectedPackage.assigned_address_id;
                        const resolvedAddr = (addrId ? deliveryAddresses.find(a => Number(a.id) === Number(addrId)) : null)
                          || (selectedPackage as any).assigned_address
                          || null;
                        
                        if (resolvedAddr) {
                          return (
                            <>
                              {resolvedAddr.alias && (
                                <Typography variant="body2" fontWeight="bold" sx={{ mb: 0.5 }}>
                                  📍 {resolvedAddr.alias}
                                </Typography>
                              )}
                              <Typography variant="body2" sx={{ mb: 0.3, color: 'text.secondary' }}>
                                {resolvedAddr.street} {resolvedAddr.exterior_number}{resolvedAddr.interior_number ? `, Int. ${resolvedAddr.interior_number}` : ''}
                              </Typography>
                              {resolvedAddr.colony && (
                                <Typography variant="body2" sx={{ mb: 0.3, color: 'text.secondary' }}>
                                  Col. {resolvedAddr.colony}
                                </Typography>
                              )}
                              <Typography variant="body2" sx={{ mb: 0.3, color: 'text.secondary' }}>
                                {resolvedAddr.city}, {resolvedAddr.state} C.P. {resolvedAddr.zip_code}
                              </Typography>
                              {resolvedAddr.contact_name && (
                                <Typography variant="body2" sx={{ mb: 0.3, color: 'text.secondary' }}>
                                  👤 {resolvedAddr.contact_name}
                                </Typography>
                              )}
                              {resolvedAddr.phone && (
                                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                                  📞 {resolvedAddr.phone}
                                </Typography>
                              )}
                              {resolvedAddr.reference && (
                                <Typography variant="body2" sx={{ mt: 0.5, fontStyle: 'italic', color: 'text.secondary', fontSize: '0.75rem' }}>
                                  Ref: {resolvedAddr.reference}
                                </Typography>
                              )}
                            </>
                          );
                        }
                        
                        // Fallback: mostrar destination_address del paquete
                        if (selectedPackage.destination_address) {
                          return (
                            <>
                              <Typography variant="body2" sx={{ mb: 0.5 }}>
                                {selectedPackage.destination_address}
                              </Typography>
                              {selectedPackage.destination_city && (
                                <Typography variant="body2" sx={{ mb: 0.5, color: 'text.secondary' }}>
                                  {selectedPackage.destination_city}
                                </Typography>
                              )}
                              {selectedPackage.destination_contact && (
                                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                                  👤 {selectedPackage.destination_contact}
                                </Typography>
                              )}
                            </>
                          );
                        }
                        
                        return (
                          <Typography variant="body2" color="text.secondary">
                            Dirección asignada (ID: {addrId})
                          </Typography>
                        );
                      })()}
                    </Paper>
                  ) : (selectedPackage.status === 'delivered' || selectedPackage.status === 'sent') ? (
                    // Paquete entregado/enviado → mostrar info de entrega final
                    <Paper sx={{ p: 2, bgcolor: '#e8f5e9' }}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                        <CheckCircleIcon sx={{ color: 'success.main' }} />
                        <Typography variant="body2" fontWeight="bold" color="success.main">
                          {selectedPackage.status === 'sent' ? '📦 Enviado a paquetería' : '✅ Entregado'}
                        </Typography>
                      </Box>
                      {selectedPackage.national_carrier && (
                        <Typography variant="body2" sx={{ mb: 0.5 }}>
                          <strong>Paquetería:</strong> {nombreDePaqueteria(selectedPackage.national_carrier)}
                        </Typography>
                      )}
                      {/* Esta vista —la del paquete ya entregado— seguía
                          enseñando el número COMPLETO, con el 001001 de caja
                          pegado: justo lo que Juan reportó que no se puede
                          copiar y pegar para buscar la guía. Se arregló solo en
                          la otra tarjeta (tarea 751). */}
                      {selectedPackage.national_tracking && (
                        <Typography variant="body2" sx={{ mb: 1, fontFamily: 'monospace', color: '#1565C0', fontWeight: 'bold', userSelect: 'all' }}>
                          🏷️ Guía: {guiaNacionalVisible(selectedPackage.national_carrier, selectedPackage.national_tracking).numero}
                        </Typography>
                      )}
                      {selectedPackage.carrier_service_request_code && (
                        <Typography variant="body2" sx={{ mb: 1, fontFamily: 'monospace', color: '#6a1b9a', fontWeight: 'bold' }}>
                          🧾 Solicitud: {selectedPackage.carrier_service_request_code}
                        </Typography>
                      )}
                      {selectedPackage.delivery_recipient_name && (
                        <Typography variant="body2" sx={{ mb: 1 }}>
                          👤 <strong>Recibió:</strong> {selectedPackage.delivery_recipient_name}
                        </Typography>
                      )}
                      {(() => {
                        if (!selectedPackage.national_tracking || !selectedPackage.national_carrier) return null;
                        const url = guiaNacionalVisible(selectedPackage.national_carrier, selectedPackage.national_tracking).url;
                        if (!url) return null;
                        return (
                          <Button
                            variant="contained"
                            size="small"
                            onClick={() => window.open(url, '_blank', 'noopener')}
                            sx={{ bgcolor: '#1976d2', '&:hover': { bgcolor: '#0d47a1' }, textTransform: 'none', fontWeight: 700 }}
                          >
                            🔎 Rastrear en {nombreDePaqueteria(selectedPackage.national_carrier)}
                          </Button>
                        );
                      })()}
                    </Paper>
                  ) : (
                    <Paper sx={{ p: 2, bgcolor: '#ffebee' }}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                        <WarningIcon sx={{ color: 'error.main' }} />
                        <Typography variant="body2" fontWeight="bold" color="error.main">
                          {t('cd.detail.pendingAssignment')}
                        </Typography>
                      </Box>
                      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                        {t('cd.detail.needsInstructions')}
                      </Typography>
                      {/* Subir la guía propia NO depende de haber asignado
                          instrucciones. La caja estaba anidada en la rama de
                          "instrucciones ya asignadas", así que a una caja recién
                          llegada no le aparecía nunca: Christian González lo
                          probó con el cliente S20 y reportó que no salía ni
                          antes ni durante la captura (tarea 718). Son 1,484
                          cajas de 122 clientes en ese estado. */}
                      {cajaSubirGuiaPropia(selectedPackage)}
                      {!hasPrintedLabel(selectedPackage) && (
                        <Button
                          variant="contained"
                          color="primary"
                          size="small"
                          startIcon={<EditIcon />}
                          onClick={() => {
                            setSelectedPackageIds(idsParaInstrucciones(selectedPackage));
                            setSelectedPackage(null);
                            setDeliveryModalOpen(true);
                          }}
                          sx={{ textTransform: 'none', fontWeight: 700 }}
                        >
                          📍 Asignar instrucciones de entrega
                        </Button>
                      )}
                    </Paper>
                  )}
                </Box>

                {/* Servicio y Paquetería Asignada */}
                {(() => {
                  const hasNationalCarrier = !!selectedPackage.national_carrier;
                  const hasCarrier = selectedPackage.carrier && !['BODEGA', 'RACK', 'PISO', 'TARIMA'].includes(selectedPackage.carrier?.toUpperCase?.());
                  const isMar = selectedPackage.shipment_type === 'maritime' || selectedPackage.servicio === 'SEA_CHN_MX' || selectedPackage.servicio === 'FCL_CHN_MX';
                  const isAir = selectedPackage.shipment_type === 'china_air' || selectedPackage.servicio === 'AIR_CHN_MX';
                  const isDhlSvc = selectedPackage.shipment_type === 'dhl' || selectedPackage.servicio === 'AA_DHL' || selectedPackage.servicio === 'DHL_MTY';
                  const isPoboxSvc = selectedPackage.servicio === 'POBOX_USA';

                  // Determine service label and icon
                  let serviceLabel = '';
                  let serviceIcon = '📦';
                  if (isMar) { serviceLabel = selectedPackage.servicio === 'FCL_CHN_MX' ? 'FCL Contenedor Completo' : 'Marítimo China → México'; serviceIcon = '🚢'; }
                  else if (isAir) { serviceLabel = 'Aéreo China → México'; serviceIcon = '✈️'; }
                  else if (isDhlSvc) { serviceLabel = selectedPackage.servicio === 'DHL_MTY' ? 'DHL Monterrey' : 'AA DHL'; serviceIcon = '📮'; }
                  else if (isPoboxSvc) { serviceLabel = 'PO Box USA'; serviceIcon = '📬'; }

                  // PO Box llega a Monterrey: su entrega local SIEMPRE es MTY, nunca CDMX.
                  // Corregimos asignaciones/etiquetas heredadas de "EntregaX Local CDMX".
                  const rawCarrierId = selectedPackage.national_carrier || selectedPackage.carrier;
                  const isLocalCdmxAssigned = String(rawCarrierId || '').toLowerCase() === 'entregax_local_cdmx';
                  const effectiveCarrierId = (isPoboxSvc && isLocalCdmxAssigned) ? 'entregax_local_mty' : rawCarrierId;
                  const nationalCarrierName =
                    carrierServices.find(s => s.id === effectiveCarrierId)?.name
                    || (isPoboxSvc && isLocalCdmxAssigned ? 'EntregaX Local MTY' : (rawCarrierId || ''));

                  return (
                    <Box sx={{ mb: 2 }}>
                      <Typography variant="subtitle2" fontWeight="bold" sx={{ mb: 1 }}>
                        🚚 Servicio de Envío
                      </Typography>
                      <Paper sx={{ p: 2, bgcolor: ((selectedPackage.national_carrier || selectedPackage.carrier || '').toLowerCase().includes('local') ? '#fff3e0' : '#e3f2fd') }}>
                        {/* Tipo de servicio */}
                        {serviceLabel && (
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: (hasNationalCarrier || hasCarrier) ? 1.5 : 0 }}>
                            <Box sx={{ fontSize: '1.5rem' }}>{serviceIcon}</Box>
                            <Box>
                              <Typography variant="body1" fontWeight="bold">{serviceLabel}</Typography>
                              {selectedPackage.tracking_provider && (
                                <Typography variant="caption" color="text.secondary">
                                  {selectedPackage.tracking_provider}
                                </Typography>
                              )}
                            </Box>
                          </Box>
                        )}

                        {/* Paquetería nacional asignada */}
                        {(hasNationalCarrier || hasCarrier) && (
                          <>
                            {serviceLabel && <Divider sx={{ my: 1 }} />}
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                              {/* Solo texto: el logo de la paqueter\u00eda externa se omite
                                  porque las URLs cambian con frecuencia y rompen la UI. */}
                              <Box sx={{ fontSize: '1.5rem' }}>🚚</Box>
                              <Box>
                                <Typography variant="body1" fontWeight="bold" sx={{ color: ((selectedPackage.national_carrier || selectedPackage.carrier || '').toLowerCase().includes('local') ? ORANGE : 'inherit') }}>
                                  {nationalCarrierName}
                                </Typography>
                                {selectedPackage.national_tracking && (
                                  <Typography variant="caption" color="text.secondary">
                                    Guía: {selectedPackage.national_tracking}
                                  </Typography>
                                )}
                                {selectedPackage.carrier_service_request_code && (
                                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                                    Solicitud: {selectedPackage.carrier_service_request_code}
                                  </Typography>
                                )}
                              </Box>
                            </Box>
                          </>
                        )}

                        {/* Costo de envío nacional */}
                        {(() => {
                          const included = selectedPackage.included_guides || [];
                          const shippingFromChildren = included.reduce((sum, g) => sum + (Number(g.national_shipping_cost) || 0), 0);
                          const shippingCostToShow = (Number(selectedPackage.national_shipping_cost) || 0) > 0
                            ? (Number(selectedPackage.national_shipping_cost) || 0)
                            : shippingFromChildren;
                          if (!(shippingCostToShow > 0)) return null;
                          return (
                          <>
                            <Divider sx={{ my: 1 }} />
                            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <Typography variant="body2" color="text.secondary">Costo de envío nacional:</Typography>
                              <Typography variant="body1" fontWeight="bold" color={(selectedPackage.national_carrier || selectedPackage.carrier || '').toLowerCase().includes('local') ? ORANGE : 'primary.main'}>
                                ${Number(shippingCostToShow).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                              </Typography>
                            </Box>
                          </>
                          );
                        })()}
                      </Paper>
                    </Box>
                  );
                })()}

                {/* Estado y Costo — oculto si Pagos EntregaX está desactivado (master o por servicio) */}
                {isEntregaxPaymentEnabledFor(selectedPackage?.servicio || selectedPackage?.shipment_type) && (
                <Box sx={{ mb: 2 }}>
                  <Typography variant="subtitle2" fontWeight="bold" sx={{ mb: 1 }}>
                    💰 {t('cd.detail.serviceCost')}
                  </Typography>
                  {(() => {
                    const displayMonto = Number(selectedPackage.monto) || 0;
                    const isDhl = selectedPackage.shipment_type === 'dhl' || selectedPackage.servicio === 'AA_DHL' || selectedPackage.servicio === 'DHL_MTY';
                    const isMaritime = selectedPackage.shipment_type === 'maritime' || selectedPackage.servicio === 'SEA_CHN_MX' || selectedPackage.servicio === 'FCL_CHN_MX';
                    const isAirChina = selectedPackage.shipment_type === 'china_air' || selectedPackage.servicio === 'AIR_CHN_MX';
                    const isPobox = selectedPackage.servicio === 'POBOX_USA';
                    let isEstimated = false;
                    let costoUSD = 0;
                    let montoMXN = 0;
                    let detailLine = '';
                    let tcToShow = 0; // TC que se muestra al cliente

                    const isFCL = selectedPackage.servicio === 'FCL_CHN_MX' || selectedPackage.merchandise_type === 'FCL';

                    // TC específico por servicio (desde exchange_rate_config)
                    const tcConfig = getTipoCambio(selectedPackage.servicio, selectedPackage.shipment_type);
                    tcToShow = tcConfig; // Por defecto usar el TC de configuración

                    // Determinar labels
                    // ⚠️ Para marítimo, el tipo de mercancía real viene de `brand_type`
                    // (campo que el staff captura en Consolidaciones Marítimas).
                    // `merchandise_type` es metadata legada que casi siempre es "generic".
                    // Si la orden viene con applied_category (backend ya resolvió), usar esa.
                    const appliedCategory = (selectedPackage as any).applied_category;
                    const brandKey = String((selectedPackage as any).brand_type || '').toLowerCase();
                    const merchKey = String(selectedPackage.merchandise_type || '').toLowerCase();
                    const resolveLabel = (k: string) => k === 'sensitive' ? 'Sensible'
                      : k === 'logo' || k === 'branded' ? 'Logotipo'
                      : k === 'startup' ? 'StartUp'
                      : k === 'fcl' ? 'FCL'
                      : k === 'generic' ? 'Genérico'
                      : k === 'pending' || k === 'pending_classification' ? 'Pendiente clasificación'
                      : '';
                    const merchLabel = appliedCategory
                      || resolveLabel(brandKey)
                      || resolveLabel(merchKey)
                      || 'Pendiente clasificación';
                    const airPricePerKg = selectedPackage.air_price_per_kg ? Number(selectedPackage.air_price_per_kg) : 0;
                    const airTariffType = selectedPackage.air_tariff_type || '';
                    const tariffLabel = airTariffType === 'L' ? 'Logo' : airTariffType === 'G' ? 'Genérico' : airTariffType === 'S' ? 'Sensible' : airTariffType === 'F' ? 'Flat' : airTariffType === 'SU' ? 'Start Up' : '';
                    const hasAirFrozenPrice = selectedPackage.air_sale_price && Number(selectedPackage.air_sale_price) > 0;
                    const dhlTypeLabel = selectedPackage.product_type === 'high_value' ? 'Específica' : 'General';

                    // ========================
                    // LÓGICA POR TIPO DE SERVICIO
                    // ========================
                    
                    if (isMaritime && displayMonto > 0) {
                      // MARÍTIMO: monto = assigned_cost_mxn (YA es MXN)
                      // maritime_sale_price_usd = assigned_cost_usd (USD)
                      montoMXN = displayMonto;
                      if (selectedPackage.maritime_sale_price_usd && Number(selectedPackage.maritime_sale_price_usd) > 0) {
                        costoUSD = Number(selectedPackage.maritime_sale_price_usd);
                        // TC real = MXN / USD (el que se usó al asignar)
                        tcToShow = costoUSD > 0 ? montoMXN / costoUSD : tcConfig;
                      } else {
                        costoUSD = tcConfig > 0 ? displayMonto / tcConfig : 0;
                        tcToShow = tcConfig;
                      }
                      detailLine = isFCL 
                        ? `Contenedor completo · ${merchLabel}`
                        : (() => {
                            const cbm = Number(selectedPackage.cbm || 0);
                            // Preferir applied_rate_per_cbm_usd del backend; si no,
                            // derivar la tarifa efectiva costoUSD / cbm.
                            const appliedRate = Number((selectedPackage as any).applied_rate_per_cbm_usd || 0);
                            const ratePerCbm = appliedRate > 0
                              ? appliedRate
                              : (cbm > 0 && costoUSD > 0 ? costoUSD / cbm : 0);
                            return ratePerCbm > 0
                              ? `${cbm.toFixed(2)} m³ × $${ratePerCbm.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD/m³ · ${merchLabel}`
                              : `${cbm.toFixed(3)} m³ · ${merchLabel}`;
                          })();
                    } else if (isPobox) {
                      // 📦 PO BOX — fuente única: helper canónico packageCosts.
                      // Lee pobox_service_cost (MXN) / pobox_venta_usd / pobox_tarifa_nivel /
                      // registered_exchange_rate ya guardados al recibir. NO recalcula.
                      const breakdown = getPackageCostBreakdown(selectedPackage);
                      if (breakdown.poboxServiceMxn > 0) {
                        montoMXN = breakdown.poboxServiceMxn;
                        // TC real usado al recibir (NO el actual)
                        tcToShow = breakdown.exchangeRate > 0 ? breakdown.exchangeRate : tcConfig;
                        costoUSD = tcToShow > 0 ? montoMXN / tcToShow : breakdown.poboxVentaUsd;
                        const nivelLabel = breakdown.tarifaNivel ? ` (Nivel ${breakdown.tarifaNivel})` : '';
                        if (breakdown.isRepack) {
                          // Repack: 1 caja consolidada (aunque contenga N guías). El precio
                          // es el del master, no la suma de las guías originales.
                          const ventaUsd = breakdown.poboxVentaUsd || costoUSD;
                          detailLine = `Repack de ${breakdown.boxCount} guías · $${ventaUsd.toFixed(2)} USD × TC $${tcToShow.toFixed(2)}${nivelLabel}`;
                        } else {
                          const ventaUsdUnit = breakdown.poboxVentaUsd || (breakdown.boxCount > 0 ? costoUSD / breakdown.boxCount : 0);
                          detailLine = breakdown.boxCount > 1
                            ? `${breakdown.boxCount} cajas × $${ventaUsdUnit.toFixed(2)} USD × TC $${tcToShow.toFixed(2)}${nivelLabel}`
                            : `$${ventaUsdUnit.toFixed(2)} USD × TC $${tcToShow.toFixed(2)}${nivelLabel}`;
                        }
                      } else {
                        // Sin precio aún — pendiente de cotizar
                        costoUSD = 0;
                        montoMXN = 0;
                        tcToShow = tcConfig;
                        detailLine = 'PO Box USA — servicio pendiente de cotizar';
                      }
                    } else if (isDhl && selectedPackage.monto_currency === 'USD' && displayMonto > 0) {
                      // AA DHL: monto = import_cost_usd (es USD)
                      // Usar el TC guardado al momento de recibir; si no existe, caer en tcConfig.
                      const dhlStoredTc = Number((selectedPackage as any).exchange_rate || 0);
                      costoUSD = displayMonto;
                      tcToShow = dhlStoredTc > 0 ? dhlStoredTc : tcConfig;
                      montoMXN = costoUSD * tcToShow;
                      if (selectedPackage.product_type) detailLine = dhlTypeLabel;
                    } else if (hasAirFrozenPrice) {
                      // AÉREO CHINA / TDX: air_sale_price es USD.
                      costoUSD = Number(selectedPackage.air_sale_price);
                      // El TC sellado al costear, no el de hoy: la guía ya tiene precio.
                      tcToShow = tcDeLaGuia(selectedPackage) || tcConfig;
                      montoMXN = costoUSD * tcToShow;
                      // La tarifa/kg y el precio congelado se calculan sobre el PESO COBRABLE
                      // (air_chargeable_weight), no el peso real → así la tarifa mostrada
                      // coincide con la publicada (ej. 428.78 / 22 = 19.49, no /22.2 = 19.31).
                      const billKg = Number(selectedPackage.air_chargeable_weight) || Number(selectedPackage.weight || 0);
                      const effectivePpk = airPricePerKg > 0 ? airPricePerKg : (billKg > 0 ? costoUSD / billKg : 0);
                      const tariffSuffix = tariffLabel ? ` (${tariffLabel})` : '';
                      detailLine = `${billKg.toFixed(1)} kg × $${effectivePpk.toFixed(2)} USD/kg${tariffSuffix}`;
                    } else if (isAirChina && selectedPackage.weight && Number(selectedPackage.weight) > 0) {
                      // AÉREO CHINA estimado
                      costoUSD = Number(selectedPackage.weight) * 21;
                      montoMXN = costoUSD * tcConfig;
                      tcToShow = tcConfig;
                      detailLine = `${Number(selectedPackage.weight).toFixed(1)} kg × $21 USD/kg (estimado)`;
                      isEstimated = true;
                    } else if (isMaritime && !isFCL && selectedPackage.cbm && Number(selectedPackage.cbm) > 0) {
                      // MARÍTIMO estimado por CBM (tarifas USD basadas en pricing_tiers)
                      // ⚠️ Solo si la mercancía ya fue recibida/clasificada.
                      // Mientras esté pendiente, NO mostramos costo (depende de la clasificación).
                      const classifiedStatuses = ['received_china','received','in_transit','customs_mx','customs','consolidated','at_port','delivered'];
                      const isClassified = classifiedStatuses.includes(String(selectedPackage.status || ''));
                      // ⚠️ Además: si brand_type/merchandise_type es 'pending_classification' o 'pending',
                      // o el backend explícitamente lo marcó pending_classification,
                      // tampoco mostrar estimado — el staff aún no clasificó la mercancía.
                      const backendPending = !!(selectedPackage as any).pending_classification;
                      const isPendingByType = backendPending
                        || brandKey === 'pending' || brandKey === 'pending_classification'
                        || (brandKey === '' && (merchKey === 'pending' || merchKey === 'pending_classification'));
                      if (!isClassified || isPendingByType) {
                        // Marcar como pendiente de clasificación
                        costoUSD = 0;
                        montoMXN = 0;
                        tcToShow = tcConfig;
                        detailLine = '';
                        isEstimated = true;
                        (selectedPackage as any).__pending_classification = true;
                      } else {
                        const cbm = Number(selectedPackage.cbm);
                        let ratePerCbm = 0;
                        let isFlatFee = false;
                        // < 1 m³: StartUp flat fees (USD)
                        if (cbm <= 0.25) { costoUSD = 399; isFlatFee = true; }
                        else if (cbm <= 0.50) { costoUSD = 549; isFlatFee = true; }
                        else if (cbm <= 0.75) { costoUSD = 699; isFlatFee = true; }
                        else if (cbm < 1) { ratePerCbm = 899; costoUSD = cbm * ratePerCbm; }
                        // >= 1 m³: Genérico por CBM (USD)
                        else if (cbm <= 3) { ratePerCbm = 899; costoUSD = cbm * ratePerCbm; }
                        else if (cbm <= 6) { ratePerCbm = 849; costoUSD = cbm * ratePerCbm; }
                        else if (cbm <= 10) { ratePerCbm = 799; costoUSD = cbm * ratePerCbm; }
                        else if (cbm <= 20) { ratePerCbm = 749; costoUSD = cbm * ratePerCbm; }
                        else { ratePerCbm = 649; costoUSD = cbm * ratePerCbm; }
                        montoMXN = costoUSD * tcConfig;
                        tcToShow = tcConfig;
                        detailLine = (ratePerCbm > 0 && !isFlatFee)
                          ? `${cbm.toFixed(2)} m³ × $${ratePerCbm.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD/m³ · ${merchLabel} (estimado)`
                          : `${cbm.toFixed(4)} m³ · ${merchLabel} (estimado)`;
                        isEstimated = true;
                      }
                    } else if (isDhl && displayMonto > 0) {
                      // DHL MTY: monto es MXN
                      montoMXN = displayMonto;
                      // El tipo de cambio que vale es el que quedó congelado en la
                      // guía al recibirla, no el de hoy. Con el vigente, el monto
                      // que ve el cliente se mueve solo cada vez que cambia el TC,
                      // aunque ya haya pagado: la guía 5535278431 se cobró a 17.43
                      // y la pantalla la dividía entre 17.48 (TKT-2026-2836). Es el
                      // mismo criterio que ya usan la app móvil y la rama de PO Box
                      // de aquí arriba.
                      const tcGuiaDhl = Number((selectedPackage as any).exchange_rate) || 0;
                      tcToShow = tcGuiaDhl > 0 ? tcGuiaDhl : tcConfig;
                      // Y lo que se muestra en dólares es SÓLO la importación. Antes
                      // se dividía el monto completo —importación, impuesto, flete y
                      // garantía— y salía rotulado "Costo de envío", que no es
                      // ninguna de las dos cosas.
                      const importacionMXN = Math.max(0, montoMXN - (Number(selectedPackage.national_shipping_cost) || 0) - (Number(selectedPackage.import_tax_mxn) || 0));
                      costoUSD = tcToShow > 0 ? importacionMXN / tcToShow : 0;
                      if (selectedPackage.product_type) detailLine = dhlTypeLabel;
                    } else if (displayMonto > 0) {
                      // Otros con monto: verificar moneda
                      if (selectedPackage.monto_currency === 'USD') {
                        costoUSD = displayMonto;
                        montoMXN = costoUSD * tcConfig;
                      } else {
                        montoMXN = displayMonto;
                        costoUSD = tcConfig > 0 ? displayMonto / tcConfig : 0;
                      }
                      tcToShow = tcConfig;
                    }

                    if (montoMXN === 0 && selectedPackage.is_master && selectedPackage.included_guides && selectedPackage.included_guides.length > 0) {
                      const childrenMontoMXN = selectedPackage.included_guides.reduce((sum, g) => {
                        const childMonto = Number(g.assigned_cost_mxn ?? g.monto ?? 0) || 0;
                        return sum + childMonto;
                      }, 0);
                      if (childrenMontoMXN > 0) {
                        montoMXN = childrenMontoMXN;
                        costoUSD = tcConfig > 0 ? montoMXN / tcConfig : 0;
                        tcToShow = tcConfig;
                        detailLine = `Suma de ${selectedPackage.included_guides.length} cajas`;
                      }
                    }

                    const isPaid = isPaidPackage(selectedPackage);
                    const accentColor = isPaid ? 'success.main' : 'warning.main';
                    const isPendingClassification = !!(selectedPackage as any).__pending_classification;

                    // 🕐 Mercancía pendiente de clasificación: NO mostrar costo
                    if (isPendingClassification) {
                      return (
                        <Paper sx={{ p: 2, bgcolor: '#fff3e0', textAlign: 'center' }}>
                          <Typography variant="h6" sx={{ color: ORANGE, mb: 1 }}>🕐</Typography>
                          <Typography variant="body1" fontWeight="bold" sx={{ mb: 0.5 }}>
                            Pendiente de recibir clasificación
                          </Typography>
                          <Typography variant="body2" color="text.secondary">
                            El costo se asignará una vez que la mercancía sea recibida y clasificada en bodega China.
                          </Typography>
                        </Paper>
                      );
                    }

                    return (
                      <Paper sx={{ p: 2, bgcolor: isPaid ? '#e8f5e9' : '#fff3e0' }}>
                        {/* Costo de Envío en USD */}
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                          {/* En DHL este renglón es la importación, no el envío: el
                              flete nacional y los impuestos van en su propia línea
                              más abajo. Llamarlo "Costo de envío" hizo que un
                              cliente leyera 271.60 dólares como si fueran pesos de
                              flete y reclamara que salía baratísimo (TKT-2026-2836). */}
                          <Typography variant="body2" color="text.secondary">
                            {isDhl ? '📦 Importación DHL:' : '📦 Costo de envío:'}
                          </Typography>
                          <Typography variant="body1" fontWeight="bold" color={accentColor}>
                            ${costoUSD.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD
                          </Typography>
                        </Box>
                        
                        {/* Detalle de cálculo */}
                        {detailLine && (
                          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1, textAlign: 'right' }}>
                            {detailLine}
                          </Typography>
                        )}

                        <Divider sx={{ my: 1 }} />

                        {/* Tipo de cambio */}
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                          <Typography variant="body2" color="text.secondary">💱 Tipo de cambio:</Typography>
                          <Typography variant="body2" fontWeight="medium">
                            ${tcToShow.toFixed(2)} MXN
                          </Typography>
                        </Box>

                        {/* Desglose de costos */}
                        {(() => {
                          const included = selectedPackage.included_guides || [];
                          const gexFromChildren = included.reduce((sum, g) => sum + (Number(g.gex_total_cost) || 0), 0);
                          const paqFromChildren = included.reduce((sum, g) => sum + (Number(g.national_shipping_cost) || 0), 0);
                          const gexMXN = (Number(selectedPackage.gex_total_cost) || 0) > 0
                            ? (Number(selectedPackage.gex_total_cost) || 0)
                            : gexFromChildren;
                          const paqMXN = (Number(selectedPackage.national_shipping_cost) || 0) > 0
                            ? (Number(selectedPackage.national_shipping_cost) || 0)
                            : paqFromChildren;
                          const importTaxMXN = isDhl ? (Number(selectedPackage.import_tax_mxn) || 0) : 0;
                          const extraChargesMXN = Number(selectedPackage.extra_charges_total) || 0;
                          const extraChargesDesc = (selectedPackage.extra_charges || [])
                            .map((c: any) => c.concepto).filter(Boolean).join(', ');
                          const hasDesglose = gexMXN > 0 || paqMXN > 0 || importTaxMXN > 0 || extraChargesMXN !== 0;
                          // En DHL el monto que manda el backend YA trae dentro la
                          // paquetería nacional y el cargo de impuestos, así que
                          // ponerlo tal cual como "servicio de envío" y volver a
                          // sumar esos dos renglones cobraba dos veces lo mismo: a
                          // Sankie Guo le salió un total de $6,028 sobre una guía de
                          // $5,179 que ya había pagado (TKT-2026-2825). Se restan
                          // para que el renglón sea sólo el servicio y los conceptos
                          // vuelvan a sumar lo que de verdad se cobra.
                          const envioMXN = isDhl
                            ? Math.max(0, montoMXN - paqMXN - importTaxMXN)
                            : montoMXN;
                          const totalMXN = hasDesglose ? envioMXN + gexMXN + paqMXN + importTaxMXN + extraChargesMXN : montoMXN;
                          return (
                            <>
                              {hasDesglose && (
                                <>
                                  <Divider sx={{ my: 1 }} />
                                  <Typography variant="caption" fontWeight="bold" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                                    📋 Desglose:
                                  </Typography>
                                  {envioMXN > 0 && (
                                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                      <Typography variant="caption" color="text.secondary">Servicio de envío{isEstimated ? ' (estimado)' : ''}:</Typography>
                                      <Typography variant="caption" fontWeight="bold">
                                        ${envioMXN.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                                      </Typography>
                                    </Box>
                                  )}
                                  {gexMXN > 0 && (
                                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                      <Typography variant="caption" color="text.secondary">🛡️ Garantía Extendida (GEX):</Typography>
                                      <Typography variant="caption" fontWeight="bold">
                                        ${gexMXN.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                                      </Typography>
                                    </Box>
                                  )}
                                  {paqMXN > 0 && (
                                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                      <Typography variant="caption" color="text.secondary">🚚 Paquetería nacional:</Typography>
                                      <Typography variant="caption" fontWeight="bold">
                                        ${paqMXN.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                                      </Typography>
                                    </Box>
                                  )}
                                  {importTaxMXN > 0 && (
                                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                      <Typography variant="caption" color="text.secondary">🧾 Cargo de impuestos DHL:</Typography>
                                      <Typography variant="caption" fontWeight="bold">
                                        ${importTaxMXN.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                                      </Typography>
                                    </Box>
                                  )}
                                  {extraChargesMXN !== 0 && (
                                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                      <Typography variant="caption" color="text.secondary">{extraChargesMXN < 0 ? '🏷️ Descuento' : '➕ Cargos extra'}{extraChargesDesc ? ` (${extraChargesDesc})` : ''}:</Typography>
                                      <Typography variant="caption" fontWeight="bold" sx={{ color: extraChargesMXN < 0 ? '#2E7D32' : undefined }}>
                                        ${extraChargesMXN.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                                      </Typography>
                                    </Box>
                                  )}
                                </>
                              )}
                              {/* Import tax DHL fuera del desglose (cuando no hay otros conceptos) */}
                              {!hasDesglose && importTaxMXN > 0 && (
                                <>
                                  <Divider sx={{ my: 1 }} />
                                  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <Typography variant="caption" color="text.secondary">🧾 Cargo de impuestos DHL:</Typography>
                                    <Typography variant="caption" fontWeight="bold">
                                      ${importTaxMXN.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                                    </Typography>
                                  </Box>
                                </>
                              )}

                              <Divider sx={{ my: 1 }} />

                              {/* Total en pesos */}
                              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <Typography variant="body2" fontWeight="bold">🇲🇽 Total en pesos:</Typography>
                                <Typography variant="h5" fontWeight="bold" color={accentColor}>
                                  ${totalMXN.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                                </Typography>
                              </Box>
                            </>
                          );
                        })()}

                        <Chip 
                          label={isPaid ? t('cd.detail.paid') : isEstimated ? 'Pendiente de Cotización' : t('cd.detail.pendingPayment')} 
                          size="small" 
                          color={isPaid ? 'success' : 'warning'}
                          sx={{ mt: 1.5 }}
                        />
                      </Paper>
                    );
                  })()}
                </Box>
                )}

                {/* Fechas */}
                <Box>
                  <Typography variant="subtitle2" fontWeight="bold" sx={{ mb: 1 }}>
                    {t('cd.detail.dates')}
                  </Typography>
                  <Grid container spacing={2}>
                    <Grid size={6}>
                      <Paper sx={{ p: 1.5, bgcolor: '#f8f9fa' }}>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('cd.detail.received')}</Typography>
                        <Typography variant="body2" fontWeight="bold">
                          {selectedPackage.created_at ? new Date(selectedPackage.created_at).toLocaleDateString('es-MX', { 
                            day: '2-digit', 
                            month: 'short', 
                            year: 'numeric' 
                          }) : '--'}
                        </Typography>
                      </Paper>
                    </Grid>
                    <Grid size={6}>
                      <Paper sx={{ p: 1.5, bgcolor: '#f8f9fa' }}>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('cd.detail.lastUpdated')}</Typography>
                        <Typography variant="body2" fontWeight="bold">
                          {selectedPackage.updated_at ? new Date(selectedPackage.updated_at).toLocaleDateString('es-MX', { 
                            day: '2-digit', 
                            month: 'short', 
                            year: 'numeric' 
                          }) : '--'}
                        </Typography>
                      </Paper>
                    </Grid>
                  </Grid>
                </Box>

                {/* Estado actual */}
                <Box sx={{ mt: 2, textAlign: 'center' }}>
                  <Chip 
                    label={getStatusDisplayLabel(selectedPackage.status, selectedPackage.status_label, selectedPackage)} 
                    size="medium"
                    sx={{ 
                      fontSize: '1rem', 
                      py: 2.5,
                      bgcolor: '#FFEAD6',
                      color: '#E65100',
                      fontWeight: 700,
                      border: '1px solid #FFD0A8'
                    }}
                  />
                </Box>
              </Box>
            </Box>
          )}

          {/* Recorrido del contenedor — los 12 pasos con sus días (tarea 478).
              Solo aparece si ese contenedor ya tiene algo registrado. */}
          {recorridoCargando && (
            <Box sx={{ px: 3, py: 2 }}>
              <Typography variant="caption" color="text.secondary">Cargando el recorrido del contenedor…</Typography>
            </Box>
          )}
          {recorrido?.con_registro && (
            <Box sx={{ px: 3, py: 2, borderTop: '1px solid #eee' }}>
              <Typography fontWeight={800} fontSize={15} sx={{ mb: 0.5 }}>
                🚢 Recorrido del contenedor {recorrido.contenedor}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
                Un paso sin fecha todavía no se ha registrado.
              </Typography>
              {recorrido.pasos.map((p: any) => (
                <Box key={p.paso} sx={{ display: 'flex', gap: 1.5, alignItems: 'flex-start', py: 0.75,
                  borderBottom: '1px dashed #eee', opacity: p.fecha ? 1 : 0.55 }}>
                  <Box sx={{ width: 22, height: 22, borderRadius: '50%', flexShrink: 0, mt: 0.2,
                    bgcolor: p.fecha ? '#2E7D32' : '#E0E0E0', color: '#fff',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700 }}>
                    {p.fecha ? '✓' : p.paso}
                  </Box>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography fontSize={13.5} fontWeight={p.fecha ? 600 : 400}>{p.etiqueta}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {p.fecha
                        ? new Date(p.fecha).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' })
                        : 'Pendiente'}
                      {p.dias_desde_anterior != null && p.dias_desde_anterior > 0 && ` · ${p.dias_desde_anterior} día(s) desde el paso anterior`}
                      {p.dias_esperando != null && ` · ${p.dias_esperando} día(s) esperando`}
                    </Typography>
                    {p.fotos?.length > 0 && (
                      <Box sx={{ display: 'flex', gap: 1, mt: 0.75, flexWrap: 'wrap' }}>
                        {p.fotos.map((fo: any, i: number) => (
                          <Box key={i} component="a" href={fo.url} target="_blank" rel="noopener noreferrer"
                            sx={{ fontSize: 12, color: '#1565C0' }}>
                            📷 Foto {i + 1}
                          </Box>
                        ))}
                      </Box>
                    )}
                  </Box>
                </Box>
              ))}
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button 
            fullWidth 
            variant="contained" 
            onClick={() => {
              setPackageDetailOpen(false);
              setHighlightedGuideTracking(null);
            }}
            sx={{ bgcolor: ORANGE }}
          >
            {t('common.close')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Modal Trayectoria China (MoJie) - Historial de Movimientos */}
      <Dialog
        open={trajectoryOpen}
        onClose={() => setTrajectoryOpen(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          bgcolor: ORANGE,
          color: 'white',
          py: 2
        }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <HistoryIcon />
            <Typography variant="h6" fontWeight="bold">Movimientos de la Guía</Typography>
          </Box>
          <IconButton onClick={() => setTrajectoryOpen(false)} sx={{ color: 'white' }}>
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 0 }}>
          <Box sx={{ bgcolor: '#f8f9fa', p: 2, borderBottom: '1px solid #e0e0e0' }}>
            <Typography variant="caption" color="text.secondary">Número de Rastreo</Typography>
            <Typography variant="h6" fontFamily="monospace" fontWeight="bold" sx={{ color: ORANGE }}>
              {trajectoryTracking}
            </Typography>
          </Box>

          {trajectoryLoading && (
            <Box sx={{ p: 4, textAlign: 'center' }}>
              <CircularProgress sx={{ color: ORANGE }} />
              <Typography variant="body2" sx={{ mt: 2 }} color="text.secondary">
                Cargando historial...
              </Typography>
            </Box>
          )}

          {/* Contenedor marítimo: los 12 pasos del viaje, en vez del historial
              de cambios de estatus. Lo que ocurrió va en color y con su fecha;
              lo que falta, en gris y diciendo cuánto lleva esperando, que es lo
              que de verdad quiere saber quien pregunta "¿dónde va lo mío?". */}
          {!trajectoryLoading && lineaContenedor && (
            <Box sx={{ p: 2.5 }}>
              {lineaContenedor.eta && (
                <Typography variant="body2" sx={{ mb: 2, color: '#555' }}>
                  Llegada estimada: <b>{new Date(lineaContenedor.eta).toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' })}</b>
                </Typography>
              )}
              {lineaContenedor.pasos.map((p, i) => {
                const hecho = !!p.fecha;
                return (
                  <Box key={p.paso} sx={{ display: 'flex', gap: 1.5, alignItems: 'flex-start' }}>
                    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 'none' }}>
                      <Box sx={{
                        width: 22, height: 22, borderRadius: '50%', flex: 'none',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        bgcolor: hecho ? '#2E7D32' : '#E0E0E0', color: '#fff',
                        fontSize: 12, fontWeight: 800,
                      }}>
                        {hecho ? '✓' : p.paso}
                      </Box>
                      {i < lineaContenedor.pasos.length - 1 && (
                        <Box sx={{ width: 2, flex: 1, minHeight: 26, bgcolor: hecho ? '#2E7D32' : '#E0E0E0' }} />
                      )}
                    </Box>
                    <Box sx={{ pb: 2, flex: 1, minWidth: 0 }}>
                      <Typography sx={{ fontSize: 14, fontWeight: hecho ? 700 : 500, color: hecho ? '#1B1B1B' : '#9A9A9A' }}>
                        {p.etiqueta}
                      </Typography>
                      <Typography sx={{ fontSize: 12, color: hecho ? '#2E7D32' : '#AAA' }}>
                        {hecho
                          ? new Date(p.fecha as string).toLocaleString('es-MX', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
                          : (p.dias_esperando != null ? `Pendiente · lleva ${p.dias_esperando} día(s) esperando` : 'Pendiente')}
                      </Typography>
                      {p.fotos && p.fotos.length > 0 && (
                        <Box sx={{ display: 'flex', gap: 0.75, mt: 1, flexWrap: 'wrap' }}>
                          {p.fotos.slice(0, 6).map((f, k) => (
                            <Box key={k} component="img" src={f} alt=""
                              onClick={() => setPhotoPreviewUrl(f)}
                              sx={{ width: 54, height: 54, objectFit: 'cover', borderRadius: 1, cursor: 'pointer', border: '1px solid #E0E0E0' }} />
                          ))}
                        </Box>
                      )}
                    </Box>
                  </Box>
                );
              })}
              {!lineaContenedor.con_registro && (
                <Typography variant="caption" sx={{ color: '#888', display: 'block', mt: 1 }}>
                  Todavía no hay movimientos registrados de este contenedor.
                </Typography>
              )}
            </Box>
          )}

          {trajectoryError && !trajectoryLoading && (
            <Box sx={{ p: 3 }}>
              <Paper sx={{ p: 2, bgcolor: '#ffebee', border: '1px solid #ef5350' }}>
                <Typography variant="body2" color="error">
                  ❌ {trajectoryError}
                </Typography>
              </Paper>
            </Box>
          )}

          {/* Estado actual (banner superior) */}
          {!trajectoryLoading && !trajectoryError && currentStatus && (() => {
            const statusLabels: Record<string, string> = {
              pending: 'Pendiente',
              received_origin: 'Recibido en Origen',
              received_china: 'En Bodega China',
              in_transit_transfer: 'En Tránsito (Transferencia)',
              in_transit_loading: 'En Proceso a Aeropuerto',
              in_transit_airport_wait: 'Esperando Vuelo',
              in_customs_gz: 'En Proceso de Aduana',
              delivered: 'Entregado',
              in_transit_international: 'Tránsito Internacional',
              arrived_mexico: 'Llegó a México',
              at_cedis: 'En CEDIS',
              dispatched: 'Despachado',
              received: 'Recibido',
              received_mty: 'Recibido en CEDIS MTY',
              in_transit: 'En tránsito',
              customs: 'Aduana',
              processing: 'Procesando',
              ready_pickup: 'Listo para recoger',
              out_for_delivery: 'En ruta',
              returned_to_warehouse: 'Devuelto a CEDIS MTY'
            };
            const currentKey = currentStatus.package_status || currentStatus.receipt_status || '';
            const currentLabel = statusLabels[currentKey] || currentKey || 'Sin estado';
            return (
              <Box sx={{ p: 2, bgcolor: '#fff3e0', borderBottom: '1px solid #ffe0b2' }}>
                <Typography variant="caption" color="text.secondary">Estado actual</Typography>
                <Typography variant="h6" fontWeight="bold" sx={{ color: ORANGE }}>
                  {currentLabel}
                </Typography>
                {currentStatus.trajectory_name && (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.3 }}>
                    {currentStatus.trajectory_name}
                  </Typography>
                )}
                {currentStatus.last_sync_at && (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.3 }}>
                    🔄 Última sincronización: {new Date(currentStatus.last_sync_at).toLocaleString('es-MX', {
                      day: '2-digit', month: 'short', year: 'numeric',
                      hour: '2-digit', minute: '2-digit'
                    })}
                  </Typography>
                )}
              </Box>
            );
          })()}

          {/* Historial interno SOS-X: timeline de cambios */}
          {!trajectoryLoading && !trajectoryError && internalHistory.length === 0 && (
            <Box sx={{ p: 4, textAlign: 'center' }}>
              <Typography variant="body2" color="text.secondary">
                Aún no se han registrado cambios de estado para esta guía.
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                El historial comenzará a registrarse en la siguiente sincronización con el transportista.
              </Typography>
            </Box>
          )}

          {!trajectoryLoading && !trajectoryError && internalHistory.length > 0 && (
            <Box sx={{ p: 2 }}>
              <Typography variant="subtitle2" sx={{ mb: 1.5, color: ORANGE, fontWeight: 'bold' }}>
                📋 Historial de Cambios
              </Typography>
              {internalHistory.map((h, idx) => {
                const statusLabels: Record<string, string> = {
                  pending: 'Pendiente',
                  received_origin: 'Recibido en Origen',
                  received_china: 'En Bodega China',
                  in_transit_transfer: 'En Tránsito (Transferencia)',
                  in_transit_loading: 'En Proceso a Aeropuerto',
                  in_transit_airport_wait: 'Esperando Vuelo',
                  in_customs_gz: 'En Proceso de Aduana',
                  delivered: 'Entregado',
                  in_transit_international: 'Tránsito Internacional',
                  arrived_mexico: 'Llegó a México',
                  at_cedis: 'En CEDIS',
                  dispatched: 'Despachado',
                  received: 'Recibido',
                  received_mty: 'Recibido en CEDIS MTY',
                  in_transit: 'En tránsito',
                  customs: 'Aduana',
                  processing: 'Procesando',
                  ready_pickup: 'Listo para recoger',
                  out_for_delivery: 'En ruta',
                  returned_to_warehouse: 'Devuelto a CEDIS MTY'
                };
                const sourceLabels: Record<string, string> = {
                  mojie_sync: '🔄 Sync automático',
                  mojie_webhook: '📡 Notificación en tiempo real',
                  manual: '✋ Cambio manual',
                  recalc: '🔁 Recalculado',
                  track_fno: '🔍 Rastreo',
                  pull_order: '⬇️ Sync bajo demanda'
                };
                const isFirst = idx === 0;
                const isLast = idx === internalHistory.length - 1;
                return (
                  <Box key={h.id} sx={{ display: 'flex', gap: 2, position: 'relative' }}>
                    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 24 }}>
                      <Box sx={{
                        width: 14, height: 14, borderRadius: '50%',
                        bgcolor: isFirst ? ORANGE : '#9e9e9e',
                        border: isFirst ? '3px solid #fff3e0' : '2px solid #e0e0e0',
                        boxShadow: isFirst ? `0 0 0 2px ${ORANGE}` : 'none',
                        mt: 0.5, flexShrink: 0
                      }} />
                      {!isLast && (
                        <Box sx={{ width: 2, flex: 1, bgcolor: '#e0e0e0', minHeight: 40, mt: 0.5 }} />
                      )}
                    </Box>
                    <Box sx={{ flex: 1, pb: isLast ? 0 : 2.5 }}>
                      <Typography
                        variant="body2"
                        fontWeight={isFirst ? 'bold' : 'medium'}
                        sx={{ color: isFirst ? ORANGE : 'text.primary' }}
                      >
                        {h.old_status
                          ? `${statusLabels[h.old_status] || h.old_status} → ${statusLabels[h.new_status] || h.new_status}`
                          : statusLabels[h.new_status] || h.new_status}
                      </Typography>
                      {h.trajectory_name && (
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.3 }}>
                          {h.trajectory_name}
                        </Typography>
                      )}
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                        🕐 {new Date(h.created_at).toLocaleString('es-MX', {
                          day: '2-digit', month: 'short', year: 'numeric',
                          hour: '2-digit', minute: '2-digit'
                        })}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontStyle: 'italic' }}>
                        {sourceLabels[h.source] || h.source}
                      </Typography>
                      {h.notes && (
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontStyle: 'italic', mt: 0.3 }}>
                          {h.notes}
                        </Typography>
                      )}
                    </Box>
                  </Box>
                );
              })}
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button
            fullWidth
            variant="contained"
            onClick={() => setTrajectoryOpen(false)}
            sx={{ bgcolor: ORANGE }}
          >
            Cerrar
          </Button>
        </DialogActions>
      </Dialog>

      {/* Modal Centro de Ayuda - Opciones de soporte */}
      <Dialog open={helpCenterOpen} onClose={() => setHelpCenterOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ 
          bgcolor: '#2196F3', 
          color: 'white', 
          display: 'flex', 
          alignItems: 'center', 
          gap: 1 
        }}>
          <SupportIcon />
          {t('cd.help.title')}
        </DialogTitle>
        <DialogContent sx={{ p: 0 }}>
          {/* Opción 1: Hablar Ahora */}
          <Box
            onClick={() => {
              setHelpCenterOpen(false);
              setSnackbar({
                open: true,
                message: '🚧 Función en desarrollo. Esta opción aún no está disponible.',
                severity: 'info',
              });
            }}
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 2,
              p: 2,
              cursor: 'pointer',
              borderBottom: '1px solid #eee',
              '&:hover': { bgcolor: '#f5f5f5' }
            }}
          >
            <Box sx={{ 
              bgcolor: '#2196F3', 
              borderRadius: '50%', 
              width: 48, 
              height: 48, 
              display: 'flex', 
              alignItems: 'center', 
              justifyContent: 'center' 
            }}>
              <ChatBubbleIcon sx={{ color: 'white' }} />
            </Box>
            <Box sx={{ flex: 1 }}>
              <Typography fontWeight="bold">{t('cd.help.talkNow')}</Typography>
              <Typography variant="body2" color="text.secondary">
                {t('cd.help.talkNowDesc')}
              </Typography>
            </Box>
            <Typography color="text.secondary">›</Typography>
          </Box>

          {/* Opción 2: Solicitar Asesor */}
          {/* Opción 2: Asesor (muestra info si tiene, o botón para vincular) */}
          {advisorInfo ? (
            // Ya tiene asesor asignado - mostrar info
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 2,
                p: 2,
                borderBottom: '1px solid #eee',
                bgcolor: '#f8fff8'
              }}
            >
              <Avatar 
                src={advisorInfo.photo}
                sx={{ 
                  bgcolor: GREEN, 
                  width: 48, 
                  height: 48,
                }}
              >
                {advisorInfo.name?.charAt(0) || 'A'}
              </Avatar>
              <Box sx={{ flex: 1 }}>
                <Typography variant="caption" color="text.secondary">{t('cd.help.yourAdvisor')}</Typography>
                <Typography fontWeight="bold">{advisorInfo.name}</Typography>
                {advisorInfo.phone && (
                  <Typography variant="body2" color="text.secondary">📱 {advisorInfo.phone}</Typography>
                )}
              </Box>
              {advisorInfo.phone && (
                <IconButton
                  component="a"
                  href={`https://wa.me/${advisorInfo.phone.replace(/\D/g, '')}?text=${encodeURIComponent(t('cd.chat.whatsappGreeting', { name: advisorInfo.name, suite: boxId }))}`}
                  target="_blank"
                  sx={{
                    bgcolor: '#25D366',
                    color: 'white',
                    '&:hover': { bgcolor: '#1da851' }
                  }}
                >
                  <ChatBubbleIcon />
                </IconButton>
              )}
            </Box>
          ) : (
            // No tiene asesor - mostrar botón para vincular
            <Box
              onClick={() => {
                setHelpCenterOpen(false);
                setAdvisorModalOpen(true);
              }}
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 2,
                p: 2,
                cursor: 'pointer',
                borderBottom: '1px solid #eee',
                '&:hover': { bgcolor: '#f5f5f5' }
              }}
            >
              <Box sx={{ 
                bgcolor: '#4CAF50', 
                borderRadius: '50%', 
                width: 48, 
                height: 48, 
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'center' 
              }}>
                <PersonIcon sx={{ color: 'white' }} />
              </Box>
              <Box sx={{ flex: 1 }}>
                <Typography fontWeight="bold">{t('cd.help.requestAdvisor')}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {t('cd.help.requestAdvisorDesc')}
                </Typography>
              </Box>
              <Typography color="text.secondary">›</Typography>
            </Box>
          )}

          {/* Opción 3: Crear Ticket */}
          <Box
            onClick={() => {
              setHelpCenterOpen(false);
              setSupportOpen(true);
            }}
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 2,
              p: 2,
              cursor: 'pointer',
              '&:hover': { bgcolor: '#f5f5f5' }
            }}
          >
            <Box sx={{ 
              bgcolor: ORANGE, 
              borderRadius: '50%', 
              width: 48, 
              height: 48, 
              display: 'flex', 
              alignItems: 'center', 
              justifyContent: 'center' 
            }}>
              <TicketIcon sx={{ color: 'white' }} />
            </Box>
            <Box sx={{ flex: 1 }}>
              <Typography fontWeight="bold">{t('cd.help.createTicket')}</Typography>
              <Typography variant="body2" color="text.secondary">
                {t('cd.help.createTicketDesc')}
              </Typography>
            </Box>
            <Typography color="text.secondary">›</Typography>
          </Box>
        </DialogContent>
        <Box sx={{ p: 2, borderTop: '1px solid #eee', bgcolor: '#fafafa' }}>
          <Typography variant="body2" color="text.secondary" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <InfoIcon fontSize="small" />
            {t('cd.help.supportHours')}
          </Typography>
        </Box>
      </Dialog>

      {/* Modal de Soporte - Crea ticket para Atención Humana */}
      <Dialog open={supportOpen} onClose={() => setSupportOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ 
          bgcolor: ORANGE, 
          color: 'white', 
          display: 'flex', 
          alignItems: 'center', 
          gap: 1 
        }}>
          <SupportIcon />
          {t('cd.support.title')}
        </DialogTitle>
        <DialogContent sx={{ mt: 2 }}>
          <Alert severity="info" sx={{ mb: 2 }}>
            {t('cd.support.info')}
          </Alert>
          
          {/* Categoría */}
          <Typography variant="body2" fontWeight="bold" sx={{ mb: 1 }}>
            {t('cd.support.category')}
          </Typography>
          <TextField
            select
            fullWidth
            value={supportCategory}
            onChange={(e) => setSupportCategory(e.target.value)}
            sx={{ mb: 2 }}
            placeholder="Selecciona una categoría"
          >
            {supportCategories.map((cat) => (
              <MenuItem key={cat.value} value={cat.value}>
                {cat.label}
              </MenuItem>
            ))}
          </TextField>

          {/* Aviso de queja: afecta la puntuación del asesor asignado */}
          {supportCategory === 'complaint' && (
            <Box sx={{ p: 1.5, mb: 2, bgcolor: '#FFF4E5', border: '1px solid #F5C99B', borderRadius: 1.5 }}>
              <Typography variant="body2" sx={{ color: '#8A4B00' }}>
                ⚠️ Esta queja afecta directamente la puntuación de tu asesor asignado{advisorInfo?.name ? <> : <b>{advisorInfo.name}</b></> : ''}.
              </Typography>
            </Box>
          )}

          {/* Número de Guía — oculto para categorías que no lo requieren */}
          {!CATEGORIES_NO_TRACKING.includes(supportCategory) && (
            <>
              <Typography variant="body2" fontWeight="bold" sx={{ mb: 1 }}>
                {t('cd.support.tracking')} *
              </Typography>
              <TextField
                fullWidth
                placeholder={t('cd.support.trackingPlaceholder')}
                value={supportTracking}
                onChange={(e) => {
                  setSupportTracking(e.target.value);
                  if (trackingValidation.status !== 'idle') {
                    setTrackingValidation({ status: 'idle', message: '' });
                  }
                }}
                onBlur={() => {
                  if (supportTracking.trim()) {
                    validateTrackingNumber(supportTracking);
                  }
                }}
                error={trackingValidation.status === 'invalid'}
                helperText={
                  trackingValidation.status === 'validating' ? '⏳ Verificando guía...' :
                  trackingValidation.status === 'valid' ? trackingValidation.message :
                  trackingValidation.status === 'invalid' ? trackingValidation.message : ''
                }
                FormHelperTextProps={{
                  sx: {
                    color: trackingValidation.status === 'valid' ? '#4CAF50' :
                           trackingValidation.status === 'invalid' ? '#D32F2F' : '#666',
                    fontWeight: trackingValidation.status !== 'idle' ? 600 : 400,
                  }
                }}
                sx={{ mb: 2 }}
              />
            </>
          )}

          {/* Campos extra: Número de cliente y Cedis de incidencia */}
          {CATEGORIES_EXTRA_FIELDS.includes(supportCategory) && (
            <>
              <Typography variant="body2" fontWeight="bold" sx={{ mb: 1 }}>
                Número de cliente <Typography component="span" variant="caption" color="text.secondary">(Opcional)</Typography>
              </Typography>
              <TextField
                fullWidth
                placeholder="Ej: CLI-001234"
                value={supportClientNumber}
                onChange={(e) => setSupportClientNumber(e.target.value)}
                sx={{ mb: 2 }}
              />

              <Typography variant="body2" fontWeight="bold" sx={{ mb: 1 }}>
                Cedis de incidencia <Typography component="span" variant="caption" color="text.secondary">(Opcional)</Typography>
              </Typography>
              <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mb: 2 }}>
                {CEDIS_OPTIONS.map((opt) => (
                  <Chip
                    key={opt}
                    label={opt}
                    onClick={() => setSupportCedis(supportCedis === opt ? '' : opt)}
                    variant={supportCedis === opt ? 'filled' : 'outlined'}
                    color={supportCedis === opt ? 'primary' : 'default'}
                    sx={{ cursor: 'pointer' }}
                  />
                ))}
              </Box>
            </>
          )}

          {/* Descripción */}
          <Typography variant="body2" fontWeight="bold" sx={{ mb: 1 }}>
            {t('cd.support.description')}
          </Typography>
          <TextField
            fullWidth
            multiline
            rows={4}
            placeholder={t('cd.support.descriptionPlaceholder')}
            value={supportMessage}
            onChange={(e) => setSupportMessage(e.target.value)}
            sx={{ mb: 2 }}
          />

          {/* Sección de Imágenes */}
          <Typography variant="body2" fontWeight="bold" sx={{ mb: 1 }}>
            {t('cd.support.photos')}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
            {t('cd.support.photosDesc')}
          </Typography>
          
          {/* Input oculto para seleccionar archivos (imágenes / PDF / Excel) */}
          <input
            type="file"
            accept="image/*,video/*,.pdf,.xml,.xls,.xlsx,.csv,application/pdf,text/xml,application/xml,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            multiple
            id="support-image-upload"
            style={{ display: 'none' }}
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              const newImages = files.map(file => ({
                file,
                preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : ''
              }));
              setSupportImages(prev => [...prev, ...newImages]);
              e.target.value = '';
            }}
          />
          
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 2, p: 1, ...estiloZonaSoltar(arrastrandoSoporte) }} {...propsSoltarSoporte}>
            {/* Botón para agregar imágenes */}
            <label htmlFor="support-image-upload">
              <Box
                sx={{
                  width: 80,
                  height: 80,
                  border: '2px dashed #ccc',
                  borderRadius: 2,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  '&:hover': { borderColor: ORANGE, bgcolor: 'rgba(240,90,40,0.05)' }
                }}
              >
                <AddPhotoIcon sx={{ color: '#999', fontSize: 28 }} />
                <Typography variant="caption" color="text.secondary">{t('cd.support.addPhoto')}</Typography>
              </Box>
            </label>
            
            {/* Preview de archivos: imagen o tarjeta de documento */}
            {supportImages.map((img, index) => {
              const isImage = img.file.type.startsWith('image/');
              const isPdf = img.file.type === 'application/pdf' || /\.pdf$/i.test(img.file.name);
              const fileExt = (img.file.name.split('.').pop() || '').toUpperCase();
              const removeFile = () => {
                if (img.preview) URL.revokeObjectURL(img.preview);
                setSupportImages(prev => prev.filter((_, i) => i !== index));
              };
              return (
                <Box
                  key={index}
                  sx={{
                    width: 80,
                    height: 80,
                    borderRadius: 2,
                    overflow: 'hidden',
                    position: 'relative',
                    border: '1px solid #eee',
                    bgcolor: isImage ? 'transparent' : '#FAFAFA',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    p: 0.5,
                  }}
                >
                  {isImage ? (
                    <img
                      src={img.preview}
                      alt={t('cd.support.imageAlt', { number: index + 1 })}
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  ) : (
                    <>
                      <Typography sx={{ fontSize: 26, lineHeight: 1 }}>
                        {isPdf ? '📄' : '📊'}
                      </Typography>
                      <Typography variant="caption" fontWeight={700} sx={{ color: '#555', mt: 0.25 }}>
                        {fileExt || 'DOC'}
                      </Typography>
                      <Typography variant="caption" noWrap sx={{ color: '#888', maxWidth: '100%', fontSize: '0.62rem' }}>
                        {img.file.name}
                      </Typography>
                    </>
                  )}
                  <IconButton
                    size="small"
                    onClick={removeFile}
                    sx={{
                      position: 'absolute',
                      top: 2,
                      right: 2,
                      bgcolor: 'rgba(0,0,0,0.6)',
                      color: 'white',
                      p: 0.3,
                      '&:hover': { bgcolor: 'rgba(220,53,69,0.9)' }
                    }}
                  >
                    <CloseIcon sx={{ fontSize: 14 }} />
                  </IconButton>
                </Box>
              );
            })}
          </Box>
          
          {supportImages.length > 0 && (
            <Typography variant="caption" color="success.main" sx={{ display: 'block', mb: 1 }}>
              {t('cd.support.imagesAttached', { count: supportImages.length })}
            </Typography>
          )}
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button onClick={() => {
            setSupportOpen(false);
            setSupportCategory('');
            setSupportTracking('');
            setSupportMessage('');
            // Limpiar previews de imágenes
            supportImages.forEach(img => { if (img.preview) URL.revokeObjectURL(img.preview); });
            setSupportImages([]);
          }}>{ t('common.cancel')}</Button>
          <Button 
            variant="contained" 
            sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: '#d94d1f' } }}
            onClick={handleSendSupport}
            disabled={!isSupportFormValid()}
            startIcon={<SupportIcon />}
          >
            {t('cd.support.createTicket')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Modal Vincular Asesor */}
      <Dialog open={advisorModalOpen} onClose={() => setAdvisorModalOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ 
          bgcolor: BLACK, 
          color: 'white', 
          display: 'flex', 
          alignItems: 'center', 
          gap: 1 
        }}>
          <PersonIcon />
          {t('cd.advisor.title')}
        </DialogTitle>
        <DialogContent sx={{ mt: 2 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3, textAlign: 'center' }}>
            {t('cd.advisor.description')}
          </Typography>
          
          {/* Tu Suite */}
          <Paper variant="outlined" sx={{ p: 2, mb: 3, bgcolor: '#f5f5f5' }}>
            <Typography variant="caption" color="text.secondary">{t('cd.advisor.yourSuite')}</Typography>
            <Typography variant="h5" fontWeight="bold">{boxId}</Typography>
          </Paper>

          <Divider sx={{ mb: 2 }}>
            <Typography variant="caption" color="text.secondary">{t('cd.advisor.enterAdvisorData')}</Typography>
          </Divider>

          {/* Código del Asesor */}
          <TextField
            fullWidth
            placeholder={t('cd.advisor.advisorIdPlaceholder')}
            value={advisorCode}
            onChange={(e) => setAdvisorCode(e.target.value)}
            sx={{ mb: 2 }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <PersonIcon color="action" />
                </InputAdornment>
              ),
            }}
          />

          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 2 }}>
            * {t('cd.advisor.noAdvisorHelp')}
          </Typography>

          <Button
            fullWidth
            variant="contained"
            size="large"
            onClick={handleNeedHelp}
            disabled={advisorLoading || !!advisorCode.trim()}
            sx={{ 
              bgcolor: ORANGE, 
              '&:hover': { bgcolor: '#d94d1f' },
              '&.Mui-disabled': { bgcolor: '#ccc', color: '#999' },
              py: 1.5,
              mb: 3
            }}
          >
            {advisorLoading ? <CircularProgress size={24} color="inherit" /> : t('cd.advisor.requestPersonalAdvisor')}
          </Button>

          <Divider sx={{ mb: 2 }} />

          {/* Beneficios */}
          <Typography variant="subtitle2" fontWeight="bold" sx={{ mb: 1 }}>
            {t('cd.advisor.benefits')}
          </Typography>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <StarIcon sx={{ color: ORANGE, fontSize: 20 }} />
              <Typography variant="body2">{t('cd.advisor.benefit1')}</Typography>
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <SupportIcon sx={{ color: ORANGE, fontSize: 20 }} />
              <Typography variant="body2">{t('cd.advisor.benefit2')}</Typography>
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <TruckIcon sx={{ color: ORANGE, fontSize: 20 }} />
              <Typography variant="body2">{t('cd.advisor.benefit3')}</Typography>
            </Box>
          </Box>
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button onClick={() => setAdvisorModalOpen(false)}>{t('common.cancel')}</Button>
          <Button 
            variant="contained" 
            sx={{ bgcolor: BLACK, '&:hover': { bgcolor: '#333' } }}
            onClick={handleLinkAdvisor}
            disabled={advisorLoading || !advisorCode.trim()}
          >
            {advisorLoading ? <CircularProgress size={20} color="inherit" /> : t('cd.advisor.link')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Modal Confirmación Vincular Asesor */}
      <Dialog 
        open={advisorConfirmOpen} 
        onClose={() => setAdvisorConfirmOpen(false)} 
        maxWidth="xs" 
        fullWidth
        PaperProps={{
          sx: { 
            borderRadius: 4, 
            overflow: 'hidden',
            boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
          }
        }}
      >
        {/* Header con gradiente */}
        <Box sx={{ 
          background: `linear-gradient(135deg, ${BLACK} 0%, #2a2a2a 100%)`,
          px: 3, 
          py: 3,
          position: 'relative',
          overflow: 'hidden',
        }}>
          {/* Decoración de fondo */}
          <Box sx={{ 
            position: 'absolute', top: -20, right: -20, width: 100, height: 100, 
            borderRadius: '50%', bgcolor: 'rgba(240,90,40,0.15)' 
          }} />
          <Box sx={{ 
            position: 'absolute', bottom: -30, right: 40, width: 60, height: 60, 
            borderRadius: '50%', bgcolor: 'rgba(240,90,40,0.1)' 
          }} />
          
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, position: 'relative', zIndex: 1 }}>
            <Box sx={{ 
              width: 44, height: 44, borderRadius: 2, 
              bgcolor: ORANGE, display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: '0 4px 12px rgba(240,90,40,0.4)',
            }}>
              <SecurityIcon sx={{ color: 'white', fontSize: 24 }} />
            </Box>
            <Box>
              <Typography variant="h6" sx={{ color: 'white', fontWeight: 800, lineHeight: 1.2, letterSpacing: '-0.3px' }}>
                {t('cd.advisorConfirm.title')}
              </Typography>
              <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.6)', fontWeight: 500 }}>
                {t('cd.advisorConfirm.subtitle')}
              </Typography>
            </Box>
          </Box>
        </Box>

        <DialogContent sx={{ px: 3, py: 2.5 }}>
          {/* Nombre del asesor */}
          {advisorLookupName && (
            <Box sx={{ 
              textAlign: 'center', mb: 2.5, p: 2, 
              bgcolor: '#E8F5E9', borderRadius: 2, border: '1px solid #C8E6C9',
            }}>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                Tu asesor será:
              </Typography>
              <Typography variant="h6" fontWeight="bold" color="#2E7D32">
                {advisorLookupName}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Código: {advisorCode.toUpperCase()}
              </Typography>
            </Box>
          )}

          {/* Sección: Lo que tu asesor PUEDE hacer */}
          <Typography variant="overline" sx={{ 
            color: '#4CAF50', fontWeight: 700, letterSpacing: 1.5, fontSize: '0.65rem',
            display: 'block', mb: 1.5
          }}>
            {t('cd.advisorConfirm.advisorCan')}
          </Typography>
          
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mb: 2.5 }}>
            {[
              { text: t('cd.advisorConfirm.canDo1'), detail: t('cd.advisorConfirm.canDo1Detail') },
              { text: t('cd.advisorConfirm.canDo2'), detail: t('cd.advisorConfirm.canDo2Detail') },
              { text: t('cd.advisorConfirm.canDo3'), detail: t('cd.advisorConfirm.canDo3Detail') },
            ].map((item, i) => (
              <Box key={i} sx={{ 
                display: 'flex', alignItems: 'center', gap: 1.5,
                p: 1.5, borderRadius: 2, bgcolor: '#F1F8E9', 
                border: '1px solid #C8E6C9',
              }}>
                <CheckCircleOutlineIcon sx={{ color: '#4CAF50', fontSize: 22, flexShrink: 0 }} />
                <Typography variant="body2" sx={{ lineHeight: 1.4 }}>
                  <b>{item.text}</b>{item.detail ? ' ' : ''}
                  {item.detail && <span style={{ color: '#666' }}>{item.detail}</span>}
                </Typography>
              </Box>
            ))}
          </Box>

          {/* Separador */}
          <Divider sx={{ mb: 2.5 }} />

          {/* Sección: Lo que tu asesor NO puede hacer */}
          <Typography variant="overline" sx={{ 
            color: '#D32F2F', fontWeight: 700, letterSpacing: 1.5, fontSize: '0.65rem',
            display: 'block', mb: 1.5
          }}>
            {t('cd.advisorConfirm.advisorCannot')}
          </Typography>

          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mb: 2.5 }}>
            {[
              { text: t('cd.advisorConfirm.cannotDo1'), detail: t('cd.advisorConfirm.cannotDo1Detail') },
              { text: t('cd.advisorConfirm.cannotDo2'), detail: t('cd.advisorConfirm.cannotDo2Detail') },
              { text: t('cd.advisorConfirm.cannotDo3'), detail: t('cd.advisorConfirm.cannotDo3Detail') },
            ].map((item, i) => (
              <Box key={i} sx={{ 
                display: 'flex', alignItems: 'center', gap: 1.5,
                p: 1.5, borderRadius: 2, bgcolor: '#FFEBEE', 
                border: '1px solid #FFCDD2',
              }}>
                <BlockIcon sx={{ color: '#D32F2F', fontSize: 22, flexShrink: 0 }} />
                <Typography variant="body2" sx={{ lineHeight: 1.4 }}>
                  <b>{item.text}</b>{' '}
                  <span style={{ color: '#666' }}>{item.detail}</span>
                </Typography>
              </Box>
            ))}
          </Box>

          {/* Alerta de seguridad */}
          <Box sx={{ 
            p: 2, 
            borderRadius: 2.5,
            background: `linear-gradient(135deg, #FFF8E1 0%, #FFF3E0 100%)`,
            border: `2px solid ${ORANGE}30`,
            display: 'flex',
            gap: 1.5,
            alignItems: 'flex-start',
          }}>
            <Box sx={{ 
              width: 36, height: 36, borderRadius: '50%', flexShrink: 0,
              bgcolor: `${ORANGE}15`, display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              <WarningAmberIcon sx={{ color: ORANGE, fontSize: 20 }} />
            </Box>
            <Box>
              <Typography variant="caption" sx={{ fontWeight: 800, color: ORANGE, letterSpacing: 0.5, display: 'block', mb: 0.3 }}>
                {t('cd.advisorConfirm.securityNotice')}
              </Typography>
              <Typography variant="body2" sx={{ color: '#5D4037', fontWeight: 500, lineHeight: 1.5, fontSize: '0.8rem' }}>
                {t('cd.advisorConfirm.securityNoticeText')}
              </Typography>
            </Box>
          </Box>
        </DialogContent>

        <Box sx={{ px: 3, pb: 3, pt: 1, display: 'flex', gap: 1.5 }}>
          <Button 
            fullWidth
            onClick={() => setAdvisorConfirmOpen(false)}
            sx={{ 
              color: '#666', border: '1.5px solid #ddd', borderRadius: 2.5, py: 1.2,
              fontWeight: 600, textTransform: 'none', fontSize: '0.9rem',
              '&:hover': { bgcolor: '#f5f5f5', borderColor: '#bbb' },
            }}
          >
            {t('common.cancel')}
          </Button>
          <Button 
            fullWidth
            variant="contained" 
            onClick={handleConfirmLinkAdvisor}
            sx={{ 
              bgcolor: ORANGE, 
              borderRadius: 2.5, py: 1.2,
              fontWeight: 700, textTransform: 'none', fontSize: '0.9rem',
              boxShadow: `0 4px 14px ${ORANGE}50`,
              '&:hover': { bgcolor: '#d94d1f', boxShadow: `0 6px 20px ${ORANGE}60` },
            }}
          >
            {t('cd.advisorConfirm.acceptAndLink')}
          </Button>
        </Box>
      </Dialog>

      {/* Modal Chat Virtual con Orlando */}
      <Dialog 
        open={supportChatOpen} 
        onClose={() => setSupportChatOpen(false)} 
        maxWidth="sm" 
        fullWidth
        PaperProps={{
          sx: { 
            height: '80vh', 
            maxHeight: 600,
            display: 'flex',
            flexDirection: 'column'
          }
        }}
      >
        {/* Header del chat */}
        <DialogTitle sx={{ 
          bgcolor: '#2196F3', 
          color: 'white', 
          display: 'flex', 
          alignItems: 'center', 
          gap: 2,
          p: 1.5,
          flexShrink: 0
        }}>
          <Avatar 
            src="https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&h=150&fit=crop&crop=face"
            sx={{ width: 40, height: 40 }}
          />
          <Box sx={{ flex: 1 }}>
            <Typography fontWeight="bold"></Typography>
            <Typography variant="caption" sx={{ opacity: 0.9 }}>
              {chatLoading ? t('cd.chat.typing') : t('cd.chat.customerService')}
            </Typography>
          </Box>
          <IconButton 
            onClick={() => setSupportChatOpen(false)} 
            sx={{ color: 'white' }}
          >
            <CloseIcon />
          </IconButton>
        </DialogTitle>

        {/* Área de mensajes */}
        <DialogContent sx={{ 
          flex: 1, 
          bgcolor: '#ECE5DD', 
          p: 2,
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          overflowY: 'auto'
        }}>
          {chatMessages.map((msg) => (
            <Box
              key={msg.id}
              sx={{
                display: 'flex',
                justifyContent: msg.type === 'user' ? 'flex-end' : 'flex-start',
                mb: 0.5
              }}
            >
              <Box
                sx={{
                  maxWidth: '80%',
                  bgcolor: msg.type === 'user' ? '#DCF8C6' : 'white',
                  borderRadius: 2,
                  px: 2,
                  py: 1,
                  boxShadow: 1
                }}
              >
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
                  {msg.text}
                </Typography>
                <Typography 
                  variant="caption" 
                  sx={{ 
                    display: 'block', 
                    textAlign: 'right', 
                    color: 'text.secondary',
                    mt: 0.5
                  }}
                >
                  {msg.time}
                </Typography>
              </Box>
            </Box>
          ))}
          {chatLoading && (
            <Box sx={{ display: 'flex', justifyContent: 'flex-start' }}>
              <Box sx={{ bgcolor: 'white', borderRadius: 2, px: 2, py: 1, boxShadow: 1 }}>
                <Typography variant="body2" color="text.secondary">
                  ⏳ {t('cd.chat.isTyping')}
                </Typography>
              </Box>
            </Box>
          )}
        </DialogContent>

        {/* Input de mensaje */}
        <Box sx={{ 
          p: 1.5, 
          bgcolor: '#f0f0f0', 
          display: 'flex', 
          gap: 1,
          alignItems: 'center',
          flexShrink: 0
        }}>
          <TextField
            fullWidth
            placeholder={t('cd.chat.placeholder')}
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            onKeyPress={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSendChatMessage();
              }
            }}
            disabled={chatLoading}
            size="small"
            sx={{ 
              bgcolor: 'white', 
              borderRadius: 3,
              '& .MuiOutlinedInput-root': {
                borderRadius: 3
              }
            }}
          />
          <IconButton 
            onClick={handleSendChatMessage}
            disabled={!chatInput.trim() || chatLoading}
            sx={{ 
              bgcolor: '#2196F3', 
              color: 'white',
              '&:hover': { bgcolor: '#1976D2' },
              '&:disabled': { bgcolor: '#ccc' }
            }}
          >
            <SendIcon />
          </IconButton>
        </Box>
      </Dialog>

      {/* Snackbar para notificaciones */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={4000}
        onClose={() => setSnackbar({ ...snackbar, open: false })}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert 
          onClose={() => setSnackbar({ ...snackbar, open: false })} 
          severity={snackbar.severity}
          sx={{ width: '100%' }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>

      {/* Dialog: Etiqueta personalizada del envío (alias del cliente) */}
      <Dialog
        open={!!labelDialogPkg}
        onClose={() => { if (!savingLabel) { setLabelDialogPkg(null); setLabelText(''); } }}
        maxWidth="xs"
        fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}
      >
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 'bold' }}>
          🏷️ {t('cd.label.title')}
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            {t('cd.label.help')}
          </Typography>
          <TextField
            autoFocus
            fullWidth
            size="small"
            placeholder={t('cd.label.placeholder')}
            value={labelText}
            onChange={(e) => setLabelText(e.target.value.slice(0, 120))}
            inputProps={{ maxLength: 120 }}
            onKeyDown={(e) => { if (e.key === 'Enter') handleSaveLabel(); }}
          />
          {labelDialogPkg?.tracking && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1, fontFamily: 'monospace' }}>
              {labelDialogPkg.tracking}
            </Typography>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          {labelDialogPkg?.custom_label && (
            <Button
              onClick={() => { setLabelText(''); }}
              color="error"
              disabled={savingLabel}
              sx={{ mr: 'auto' }}
            >
              {t('cd.label.remove')}
            </Button>
          )}
          <Button onClick={() => { setLabelDialogPkg(null); setLabelText(''); }} disabled={savingLabel} color="inherit">
            {t('cd.label.cancel')}
          </Button>
          <Button onClick={handleSaveLabel} variant="contained" disabled={savingLabel} sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: '#d94f1f' } }}>
            {savingLabel ? t('cd.label.saving') : t('cd.label.save')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog de Instrucciones de Pago en efectivo */}
      <Dialog 
        open={!!paymentInstructionsDialog?.open} 
        onClose={() => setPaymentInstructionsDialog(null)}
        maxWidth="sm" 
        fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}
      >
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, bgcolor: '#f97316', color: 'white', fontWeight: 'bold' }}>
          🏪 Instrucciones de Pago
          <Box sx={{ ml: 'auto' }}>
            <IconButton size="small" onClick={() => setPaymentInstructionsDialog(null)} sx={{ color: 'white' }}>
              <CloseIcon />
            </IconButton>
          </Box>
        </DialogTitle>
        <DialogContent sx={{ pt: 3 }}>
          {paymentInstructionsDialog && (
            <Box>
              {/* Referencia */}
              <Box sx={{ textAlign: 'center', mb: 3, p: 2, bgcolor: '#fff7ed', borderRadius: 2, border: '2px dashed #f97316' }}>
                <Typography variant="body2" color="text.secondary">Tu referencia de pago:</Typography>
                <Typography variant="h4" fontWeight="bold" color="#f97316" sx={{ my: 1, letterSpacing: 2 }}>
                  {paymentInstructionsDialog.reference}
                </Typography>
                <Button 
                  size="small" 
                  startIcon={<CopyIcon />}
                  onClick={() => { navigator.clipboard.writeText(paymentInstructionsDialog.reference); setSnackbar({ open: true, message: '📋 Referencia copiada', severity: 'success' }); }}
                >
                  Copiar
                </Button>
              </Box>
              <Box sx={{ bgcolor: '#FFF3E0', borderRadius: 2, p: 1.2, mb: 1, borderLeft: '4px solid #E65100' }}>
                <Typography variant="body2" sx={{ color: '#BF360C', fontWeight: 600, fontSize: '0.8rem', textAlign: 'center' }}>
                  ⚠️ Debe incluir el número de referencia para que su pago sea acreditado.
                </Typography>
              </Box>

              {/* Monto */}
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, p: 1.5, bgcolor: '#f0fdf4', borderRadius: 2 }}>
                <Typography variant="body2">Monto a pagar:</Typography>
                <Typography variant="h6" fontWeight="bold" color="success.main">
                  ${paymentInstructionsDialog.amount?.toLocaleString('es-MX', { minimumFractionDigits: 2 })} {paymentInstructionsDialog.currency}
                </Typography>
              </Box>

              {/* Info bancaria — Transferencia muestra solo CLABE; Efectivo solo Cuenta */}
              {paymentInstructionsDialog.bankInfo?.clabe && (() => {
                const isTransferDlg = paymentInstructionsDialog.method === 'transfer';
                return (
                <Box sx={{ mb: 2, p: 2, bgcolor: '#f8fafc', borderRadius: 2, border: '1px solid #e2e8f0' }}>
                  <Typography variant="subtitle2" fontWeight="bold" sx={{ mb: 1 }}>
                    {isTransferDlg ? '🏦 Transferencia bancaria (SPEI):' : '💵 Depósito en efectivo:'}
                  </Typography>
                  <Typography variant="body2">Banco: <strong>{paymentInstructionsDialog.bankInfo.banco}</strong></Typography>
                  {!isTransferDlg && paymentInstructionsDialog.bankInfo.cuenta && (
                    <Typography variant="body2">Cuenta: <strong>{paymentInstructionsDialog.bankInfo.cuenta}</strong></Typography>
                  )}
                  {isTransferDlg && (
                    <Typography variant="body2">CLABE: <strong>{paymentInstructionsDialog.bankInfo.clabe}</strong></Typography>
                  )}
                  <Typography variant="body2">Beneficiario: <strong>{paymentInstructionsDialog.bankInfo.beneficiario}</strong></Typography>
                  <Typography variant="body2">Referencia: <strong>{paymentInstructionsDialog.reference}</strong></Typography>
                </Box>
                );
              })()}

              {/* Info sucursal (solo efectivo, no transferencia) */}
              {paymentInstructionsDialog.method !== 'transfer' && paymentInstructionsDialog.branchInfo?.nombre && (
                <Box sx={{ mb: 2, p: 2, bgcolor: '#f8fafc', borderRadius: 2, border: '1px solid #e2e8f0' }}>
                  <Typography variant="subtitle2" fontWeight="bold" sx={{ mb: 1 }}>🏪 Pago en efectivo:</Typography>
                  <Typography variant="body2">{paymentInstructionsDialog.branchInfo.nombre}</Typography>
                  <Typography variant="body2">{paymentInstructionsDialog.branchInfo.direccion}</Typography>
                  <Typography variant="body2">📞 {paymentInstructionsDialog.branchInfo.telefono}</Typography>
                  <Typography variant="body2">🕐 {paymentInstructionsDialog.branchInfo.horario}</Typography>
                </Box>
              )}

              {/* Vencimiento */}
              {paymentInstructionsDialog.expiresAt && (
                <Box sx={{ p: 1.5, bgcolor: '#fef3c7', borderRadius: 2, mb: 2 }}>
                  <Typography variant="body2" color="warning.dark">
                    ⚠️ Válida hasta: <strong>{new Date(paymentInstructionsDialog.expiresAt).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</strong>
                  </Typography>
                </Box>
              )}

              <Box sx={{ p: 1.5, bgcolor: '#fef2f2', borderRadius: 2, mb: 2 }}>
                <Typography variant="body2" color="error.dark">
                  ⏰ Tu pedido se procesará una vez confirmado el pago. Tiempo de confirmación: 1-24 hrs.
                </Typography>
              </Box>


            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, pt: 1, gap: 1, flexDirection: { xs: 'column', sm: 'row' } }}>
          <Button
            variant="outlined"
            fullWidth
            startIcon={<AttachFileIcon />}
            onClick={openVoucherFromInstructions}
            sx={{
              borderColor: ORANGE,
              color: ORANGE,
              borderRadius: 2,
              py: 1.3,
              fontWeight: 'bold',
              textTransform: 'none',
              '&:hover': { borderColor: '#d65100', bgcolor: 'rgba(255,107,0,0.05)' },
            }}
          >
            Subir Comprobante
          </Button>
          <Button
            variant="contained"
            fullWidth
            startIcon={<CreditCardIcon />}
            onClick={openOnlinePayFromInstructions}
            sx={{
              background: 'linear-gradient(135deg, #1976D2 0%, #0D47A1 100%)',
              borderRadius: 2,
              py: 1.3,
              fontWeight: 'bold',
              textTransform: 'none',
              boxShadow: '0 4px 12px rgba(25,118,210,0.3)',
              '&:hover': { background: 'linear-gradient(135deg, #0D47A1 0%, #002171 100%)' },
            }}
          >
            Pagar en Línea
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog: Pagar en Línea (selector Tarjeta / PayPal / Saldo / Crédito) */}
      <Dialog
        open={!!onlinePayDialog.open}
        onClose={() => { if (!onlinePayLoading) { setOnlinePayDialog({ open: false, order: null }); setOnlinePayInvoice(false); setCreditPartial(null); setWalletPartial(null); } }}
        maxWidth="xs"
        fullWidth
        PaperProps={{ sx: { borderRadius: 3, overflow: 'hidden' } }}
      >
        <Box sx={{ background: `linear-gradient(135deg, ${ORANGE} 0%, ${BLACK} 100%)`, color: 'white', px: 3, py: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <CreditCardIcon />
            <Typography variant="h6" fontWeight="bold">Pagar en Línea</Typography>
          </Box>
          <IconButton
            size="small"
            onClick={() => { if (!onlinePayLoading) { setOnlinePayDialog({ open: false, order: null }); setOnlinePayInvoice(false); setCreditPartial(null); setWalletPartial(null); } }}
            sx={{ color: 'white' }}
            disabled={!!onlinePayLoading}
          >
            <CloseIcon />
          </IconButton>
        </Box>
        <DialogContent sx={{ pt: 3 }}>
          {onlinePayDialog.order && (() => {
            const currentAmount = Number(onlinePayDialog.order.amount) || 0;
            // Si ya hay crédito aplicado en BD, el total original = amount + credit_applied
            const creditAppliedDb = Number(onlinePayDialog.order.credit_applied || 0);
            const walletAppliedDb = Number(onlinePayDialog.order.wallet_applied || 0);
            const originalTotal = currentAmount + creditAppliedDb + walletAppliedDb;
            const showBreakdown = creditAppliedDb > 0 || walletAppliedDb > 0;
            return (
            <Box sx={{ mb: 2, p: 2, bgcolor: '#fafafa', borderRadius: 2, border: '1px solid #e5e7eb' }}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                <Typography variant="caption" color="text.secondary">Referencia</Typography>
                <Typography variant="body2" fontWeight="bold" sx={{ color: ORANGE }}>{onlinePayDialog.order.payment_reference}</Typography>
              </Box>
              {showBreakdown && (
                <>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.25 }}>
                    <Typography variant="caption" color="text.secondary">Total original</Typography>
                    <Typography variant="caption" sx={{ textDecoration: 'line-through', color: '#94a3b8' }}>
                      {formatCurrency(originalTotal)} {onlinePayDialog.order.currency || 'MXN'}
                    </Typography>
                  </Box>
                  {creditAppliedDb > 0 && (
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.25 }}>
                      <Typography variant="caption" sx={{ color: BLACK }}>Crédito aplicado</Typography>
                      <Typography variant="caption" sx={{ color: BLACK, fontWeight: 'bold' }}>
                        − {formatCurrency(creditAppliedDb)}
                      </Typography>
                    </Box>
                  )}
                  {walletAppliedDb > 0 && (
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.25 }}>
                      <Typography variant="caption" sx={{ color: BLACK }}>Saldo a favor aplicado</Typography>
                      <Typography variant="caption" sx={{ color: BLACK, fontWeight: 'bold' }}>
                        − {formatCurrency(walletAppliedDb)}
                      </Typography>
                    </Box>
                  )}
                </>
              )}
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mt: 0.5 }}>
                <Typography variant="body2" sx={{ color: BLACK, fontWeight: 700 }}>
                  {showBreakdown ? 'Restante por pagar' : 'Total a pagar'}
                </Typography>
                <Typography variant="body1" fontWeight={700} sx={{ color: BLACK }}>
                  {formatCurrency(currentAmount)} {onlinePayDialog.order.currency || 'MXN'}
                </Typography>
              </Box>
              {(creditPartial || walletPartial) && (
                <Box sx={{ mt: 0.75, pt: 0.75, borderTop: '1px dashed #e5e7eb' }}>
                  {creditPartial && (
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 0.25 }}>
                      <Typography variant="caption" sx={{ color: ORANGE, fontWeight: 'bold' }}>
                        {creditPartial.applied ? '✓ Crédito aplicado' : 'Crédito a aplicar'}
                      </Typography>
                      {editingCreditAmount ? (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <Box sx={{
                            display: 'flex',
                            alignItems: 'center',
                            border: `2px solid ${ORANGE}`,
                            borderRadius: 1.5,
                            bgcolor: 'white',
                            px: 0.75,
                            height: 32,
                          }}>
                            <Typography sx={{ color: '#94a3b8', fontWeight: 600, fontSize: '0.8rem', mr: 0.25 }}>$</Typography>
                            <TextField
                              variant="standard"
                              value={creditInput}
                              onChange={(e) => { setCreditInput(e.target.value.replace(/[^0-9.]/g, '')); }}
                              onFocus={(e) => e.target.select()}
                              onKeyDown={async (e) => {
                                if (e.key === 'Enter') {
                                  const val = parseFloat(creditInput);
                                  if (!isNaN(val)) await adjustCreditAmount(val);
                                } else if (e.key === 'Escape') {
                                  setEditingCreditAmount(false);
                                  setCreditInput('');
                                }
                              }}
                              disabled={adjustingGateway}
                              autoFocus
                              InputProps={{ disableUnderline: true, inputProps: { inputMode: 'decimal', style: { textAlign: 'right', fontWeight: 700, fontSize: '0.85rem', padding: 0, width: 85 } } }}
                            />
                          </Box>
                          <IconButton
                            size="small"
                            onClick={async () => {
                              const val = parseFloat(creditInput);
                              if (!isNaN(val)) await adjustCreditAmount(val);
                            }}
                            disabled={adjustingGateway}
                            sx={{ bgcolor: ORANGE, color: 'white', width: 28, height: 28, borderRadius: 1.5, '&:hover': { bgcolor: BLACK } }}
                          >
                            {adjustingGateway ? <CircularProgress size={12} sx={{ color: 'white' }} /> : <CheckIcon sx={{ fontSize: 16 }} />}
                          </IconButton>
                          <IconButton
                            size="small"
                            onClick={() => { setEditingCreditAmount(false); setCreditInput(''); }}
                            disabled={adjustingGateway}
                            sx={{ bgcolor: '#f1f5f9', color: '#64748b', width: 28, height: 28, borderRadius: 1.5, '&:hover': { color: '#D32F2F' } }}
                          >
                            <CloseIcon sx={{ fontSize: 16 }} />
                          </IconButton>
                        </Box>
                      ) : (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <Box
                            onClick={() => { if (!onlinePayLoading && !adjustingGateway) { setCreditInput(String(creditPartial.creditAmount.toFixed(2))); setEditingCreditAmount(true); } }}
                            sx={{
                              display: 'flex', alignItems: 'center', gap: 0.5,
                              px: 0.75, py: 0.25, borderRadius: 1,
                              cursor: onlinePayLoading ? 'not-allowed' : 'pointer',
                              border: '1px dashed transparent',
                              '&:hover': onlinePayLoading ? {} : { borderColor: ORANGE, bgcolor: '#fff7ed' },
                            }}
                          >
                            <Typography variant="caption" sx={{ color: ORANGE, fontWeight: 'bold' }}>
                              {formatCurrency(creditPartial.creditAmount)}
                            </Typography>
                            <EditIcon sx={{ fontSize: 12, color: ORANGE, opacity: 0.7 }} />
                          </Box>
                          <Button
                            size="small"
                            onClick={async () => {
                              if (creditPartial.applied) {
                                await revertAppliedCredit();
                              } else {
                                setCreditPartial(null);
                              }
                            }}
                            disabled={!!onlinePayLoading || adjustingGateway}
                            sx={{ textTransform: 'none', color: '#D32F2F', minWidth: 'auto', p: '2px 6px', fontSize: '0.7rem' }}
                          >
                            Quitar
                          </Button>
                        </Box>
                      )}
                    </Box>
                  )}
                  {walletPartial && (
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 0.25 }}>
                      <Typography variant="caption" sx={{ color: ORANGE, fontWeight: 'bold' }}>
                        {walletPartial.applied ? '✓ Saldo a favor aplicado' : 'Saldo a favor a aplicar'}
                      </Typography>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        <Typography variant="caption" sx={{ color: ORANGE, fontWeight: 'bold' }}>
                          {formatCurrency(walletPartial.walletAmount)}
                        </Typography>
                        <Button
                          size="small"
                          onClick={async () => {
                            if (walletPartial.applied) {
                              await revertAppliedWallet();
                            } else {
                              setWalletPartial(null);
                            }
                          }}
                          disabled={!!onlinePayLoading}
                          sx={{ textTransform: 'none', color: '#D32F2F', minWidth: 'auto', p: '2px 6px', fontSize: '0.7rem' }}
                        >
                          Quitar
                        </Button>
                      </Box>
                    </Box>
                  )}
                  {(() => {
                    const creditPending = creditPartial && !creditPartial.applied ? creditPartial.creditAmount : 0;
                    const walletPending = walletPartial && !walletPartial.applied ? walletPartial.walletAmount : 0;
                    const pending = creditPending + walletPending;
                    if (pending <= 0) return null;
                    const remaining = Math.max(0, currentAmount - pending);
                    return (
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 0.5, pt: 0.5, borderTop: '1px dashed #e5e7eb' }}>
                        <Typography variant="caption" sx={{ color: '#D32F2F', fontWeight: 'bold' }}>
                          Restante tras aplicar
                        </Typography>
                        <Typography variant="body2" fontWeight="bold" sx={{ color: remaining > 0 ? '#D32F2F' : BLACK }}>
                          {formatCurrency(remaining)} {onlinePayDialog.order.currency || 'MXN'}
                        </Typography>
                      </Box>
                    );
                  })()}
                </Box>
              )}
            </Box>
            );
          })()}

          <Typography variant="subtitle2" sx={{ mb: 1.5, color: '#555' }}>Selecciona tu método de pago:</Typography>

          {/* Opción Tarjeta — solo si OpenPay está configurado para este servicio */}
          {openpayAvailable && (
          <Paper
            onClick={() => !onlinePayLoading && handlePayOnlineCard()}
            sx={{
              p: 2,
              mb: 1.5,
              cursor: onlinePayLoading ? 'not-allowed' : 'pointer',
              border: '2px solid #e5e7eb',
              borderRadius: 2,
              display: 'flex',
              alignItems: 'center',
              gap: 2,
              transition: 'all 0.2s',
              opacity: onlinePayLoading && onlinePayLoading !== 'card' ? 0.4 : 1,
              '&:hover': onlinePayLoading ? {} : { borderColor: ORANGE, bgcolor: '#fff7ed', transform: 'translateY(-1px)', boxShadow: 2 },
            }}
          >
            <Avatar sx={{ bgcolor: BLACK, width: 48, height: 48 }}>
              <CreditCardIcon />
            </Avatar>
            <Box sx={{ flex: 1 }}>
              <Typography variant="body1" fontWeight="bold">Tarjeta de Crédito/Débito</Typography>
              <Typography variant="caption" color="text.secondary">VISA, Master Card, AMEX</Typography>
            </Box>
            {onlinePayLoading === 'card' ? (
              <CircularProgress size={24} sx={{ color: ORANGE }} />
            ) : (
              <ChevronRightIcon sx={{ color: '#999' }} />
            )}
          </Paper>
          )}

          {/* Opción PayPal */}
          <Paper
            onClick={() => !onlinePayLoading && handlePayOnlinePaypal()}
            sx={{
              p: 2,
              mb: 1,
              cursor: onlinePayLoading ? 'not-allowed' : 'pointer',
              border: '2px solid #e5e7eb',
              borderRadius: 2,
              display: 'flex',
              alignItems: 'center',
              gap: 2,
              transition: 'all 0.2s',
              opacity: onlinePayLoading && onlinePayLoading !== 'paypal' ? 0.4 : 1,
              '&:hover': onlinePayLoading ? {} : { borderColor: ORANGE, bgcolor: '#fff7ed', transform: 'translateY(-1px)', boxShadow: 2 },
            }}
          >
            <Avatar sx={{ bgcolor: BLACK, width: 48, height: 48, fontWeight: 'bold', fontSize: 14 }}>
              PP
            </Avatar>
            <Box sx={{ flex: 1 }}>
              <Typography variant="body1" fontWeight="bold">PayPal</Typography>
              <Typography variant="caption" color="text.secondary">Paga con tu cuenta PayPal o tarjeta</Typography>
            </Box>
            {onlinePayLoading === 'paypal' ? (
              <CircularProgress size={24} sx={{ color: ORANGE }} />
            ) : (
              <ChevronRightIcon sx={{ color: '#999' }} />
            )}
          </Paper>

          {/* Saldo a favor DEL SERVICIO de esta orden. Va primero porque es
              dinero que ya es del cliente y solo sirve aquí: si tiene saldo de
              DHL y está pagando una orden DHL, no tiene sentido ofrecerle antes
              una tarjeta. */}
          {saldoServicioOrden && (
            <Paper
              onClick={() => { if (!aplicandoSaldoServicio) handleAplicarSaldoServicio(); }}
              sx={{
                p: 2, mb: 2, borderRadius: 2, cursor: aplicandoSaldoServicio ? 'default' : 'pointer',
                border: '2px solid ' + GREEN, bgcolor: GREEN + '12',
                display: 'flex', alignItems: 'center', gap: 2,
                transition: 'all 0.2s',
                '&:hover': aplicandoSaldoServicio ? {} : { bgcolor: GREEN + '22', transform: 'translateY(-1px)', boxShadow: 2 },
              }}
            >
              <Avatar sx={{ bgcolor: GREEN, width: 48, height: 48 }}>
                <SavingsIcon />
              </Avatar>
              <Box sx={{ flex: 1 }}>
                <Typography variant="body1" fontWeight="bold">
                  Usar mi saldo a favor de {saldoServicioOrden.servicioNombre}
                </Typography>
                <Typography variant="caption" color="text.secondary" display="block">
                  Disponible {formatCurrency(saldoServicioOrden.disponible)} · se aplicarán{' '}
                  {formatCurrency(saldoServicioOrden.aplicable)} a esta orden
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Este saldo salió de un pago de más en {saldoServicioOrden.servicioNombre} y solo se usa en ese servicio.
                </Typography>
              </Box>
              {aplicandoSaldoServicio
                ? <CircularProgress size={24} sx={{ color: GREEN }} />
                : <ChevronRightIcon sx={{ color: GREEN }} />}
            </Paper>
          )}

          {/* Opción Saldo a Favor (solo si tiene saldo) */}
          {Number(walletStatus?.wallet_balance || 0) > 0 && (() => {
            const bal = Number(walletStatus?.wallet_balance || 0);
            const totalAmount = Number(onlinePayDialog.order?.amount) || 0;
            // creditPartial con applied=false aún no descuenta; si applied=true el amount del order ya es el restante
            const creditPending = creditPartial && !creditPartial.applied ? creditPartial.creditAmount : 0;
            const effectiveAmount = Math.max(0, totalAmount - creditPending);
            const coversFull = bal >= effectiveAmount;
            const selected = !!walletPartial;
            const canApplyPartial = effectiveAmount > 0;
            const disabled = !!onlinePayLoading || !canApplyPartial;
            const borderColor = selected ? ORANGE : '#e5e7eb';
            const bgColor = selected ? '#fff7ed' : 'transparent';
            return (
              <Paper
                onClick={() => {
                  if (disabled) return;
                  if (selected) {
                    if (walletPartial?.applied) {
                      revertAppliedWallet();
                    } else {
                      setWalletPartial(null);
                    }
                    return;
                  }
                  // Si cubre 100% y no hay crédito parcial → pago directo con wallet
                  if (coversFull && !creditPartial) {
                    handlePayInternal('wallet');
                    return;
                  }
                  // Selección parcial: min(saldo, restante)
                  const walletAmount = Math.min(bal, effectiveAmount);
                  if (walletAmount <= 0) return;
                  setWalletPartial({ walletAmount, applied: false });
                }}
                sx={{
                  p: 2,
                  mb: 1.5,
                  cursor: disabled ? 'not-allowed' : 'pointer',
                  border: `2px solid ${borderColor}`,
                  bgcolor: bgColor,
                  borderRadius: 2,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 2,
                  transition: 'all 0.2s',
                  opacity: disabled && onlinePayLoading !== 'wallet' ? 0.5 : 1,
                  '&:hover': disabled ? {} : { borderColor: ORANGE, bgcolor: '#fff7ed', transform: 'translateY(-1px)', boxShadow: 2 },
                }}
              >
                <Avatar sx={{ bgcolor: ORANGE, width: 48, height: 48 }}>
                  <WalletIcon />
                </Avatar>
                <Box sx={{ flex: 1 }}>
                  <Typography variant="body1" fontWeight="bold">
                    Saldo a Favor {selected && '✓'}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                    Disponible: {formatCurrency(bal)}
                  </Typography>
                  {selected && (
                    <Typography variant="caption" sx={{ display: 'block', color: ORANGE, mt: 0.25, fontWeight: 'bold' }}>
                      ✓ Se aplicarán {formatCurrency(walletPartial!.walletAmount)}
                    </Typography>
                  )}
                </Box>
                {onlinePayLoading === 'wallet' ? (
                  <CircularProgress size={24} sx={{ color: ORANGE }} />
                ) : (
                  <ChevronRightIcon sx={{ color: '#999' }} />
                )}
              </Paper>
            );
          })()}

          {/* Opción Crédito Disponible (filtrado por tipo de servicio de la orden) */}
          {(() => {
            const order = onlinePayDialog.order;
            const pkgs: any[] = Array.isArray(order?.packages) ? order.packages : [];
            const orderService = normalizeServiceForCredit(pkgs[0]?.service_type || order?.service_type || 'po_box');

            const svc = (serviceCredits || []).find(
              (c: any) => c?.service === orderService && !c?.is_blocked && Number(c?.credit_limit || 0) > 0
            );
            const serviceAvail = svc ? Number(svc.available_credit || 0) : 0;

            if (!svc || serviceAvail <= 0) return null;
            if (walletStatus?.is_credit_blocked) return null;

            const avail = serviceAvail;
            const amount = Number(order?.amount) || 0;
            const insufficient = avail < amount;
            const selected = !!creditPartial && creditPartial.service === orderService;
            const disabled = !!onlinePayLoading;
            const serviceNames: Record<string, string> = {
              aereo: '✈️ Aéreo',
              maritimo: '🚢 Marítimo',
              terrestre_nacional: '🚚 Terrestre Nacional',
              dhl_liberacion: '📦 DHL Liberación',
              po_box: '📮 PO Box USA',
            };
            const serviceLabel = serviceNames[orderService] || orderService;
            const borderColor = selected ? BLACK : '#e5e7eb';
            const bgColor = selected ? '#fafafa' : 'transparent';
            return (
              <Paper
                onClick={() => {
                  if (disabled) return;
                  if (insufficient) {
                    // Toggle modo parcial (aún no aplicado en backend)
                    if (selected) {
                      if (creditPartial?.applied) {
                        // Ya aplicado en BD: revertir
                        revertAppliedCredit();
                      } else {
                        setCreditPartial(null);
                      }
                    } else {
                      setCreditPartial({ service: orderService, creditAmount: avail, applied: false });
                    }
                  } else {
                    // Crédito suficiente: pagar 100%
                    handlePayInternal('credit');
                  }
                }}
                sx={{
                  p: 2,
                  mb: 1.5,
                  cursor: disabled ? 'not-allowed' : 'pointer',
                  border: `2px solid ${borderColor}`,
                  bgcolor: bgColor,
                  borderRadius: 2,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 2,
                  transition: 'all 0.2s',
                  opacity: disabled && onlinePayLoading !== 'credit' ? 0.5 : 1,
                  '&:hover': disabled ? {} : { borderColor: BLACK, bgcolor: '#fafafa', transform: 'translateY(-1px)', boxShadow: 2 },
                }}
              >
                <Avatar sx={{ bgcolor: BLACK, width: 48, height: 48, fontWeight: 'bold', fontSize: 14 }}>
                  $
                </Avatar>
                <Box sx={{ flex: 1 }}>
                  <Typography variant="body1" fontWeight="bold">
                    Crédito Disponible {selected && '✓'}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                    {serviceLabel} · Disponible: {formatCurrency(avail)}
                  </Typography>
                  {selected && (
                    <Typography variant="caption" sx={{ display: 'block', color: ORANGE, mt: 0.25, fontWeight: 'bold' }}>
                      ✓ Se aplicarán {formatCurrency(creditPartial!.creditAmount)}
                    </Typography>
                  )}
                </Box>
                {onlinePayLoading === 'credit' ? (
                  <CircularProgress size={24} sx={{ color: BLACK }} />
                ) : (
                  <ChevronRightIcon sx={{ color: '#999' }} />
                )}
              </Paper>
            );
          })()}

          {/* Botón: Confirmar pago combinado si wallet + crédito cubren 100% */}
          {(() => {
            const order = onlinePayDialog.order;
            if (!order) return null;
            const currentAmount = Number(order.amount) || 0;
            const creditPending = creditPartial && !creditPartial.applied ? creditPartial.creditAmount : 0;
            const walletPending = walletPartial && !walletPartial.applied ? walletPartial.walletAmount : 0;
            // Monto que aún queda tras aplicar los partials pendientes
            const afterPartials = Math.max(0, currentAmount - creditPending - walletPending);
            const hasPending = (creditPartial && !creditPartial.applied) || (walletPartial && !walletPartial.applied);
            // Mostrar botón sólo cuando hay partials pendientes y cubren 100%
            if (!hasPending || afterPartials > 0.009) return null;
            return (
              <Button
                fullWidth
                variant="contained"
                disabled={!!onlinePayLoading}
                onClick={async () => {
                  setOnlinePayLoading('wallet');
                  try {
                    // Aplicar crédito primero si pendiente
                    if (creditPartial && !creditPartial.applied) {
                      const rc = await applyCreditFirst();
                      if (!rc) { setOnlinePayLoading(null); return; }
                      if (rc.completed) { setOnlinePayLoading(null); return; }
                    }
                    // Aplicar wallet (esto debería cubrir el 100% y cerrar)
                    if (walletPartial && !walletPartial.applied) {
                      const rw = await applyWalletFirst();
                      if (!rw) { setOnlinePayLoading(null); return; }
                    }
                  } finally {
                    setOnlinePayLoading(null);
                  }
                }}
                sx={{
                  mt: 2,
                  py: 1.5,
                  bgcolor: ORANGE,
                  color: 'white',
                  '&:hover': { bgcolor: BLACK },
                  fontWeight: 'bold',
                  fontSize: '0.95rem',
                }}
              >
                {onlinePayLoading === 'wallet' ? <CircularProgress size={22} sx={{ color: 'white' }} /> : '✅ Confirmar pago con Saldo/Crédito'}
              </Button>
            );
          })()}

          {/* Toggle solicitar factura: disponible siempre que exista remanente para pasarela */}
          {(() => {
            const order = onlinePayDialog.order;
            if (!order) return true;
            const currentAmount = Number(order.amount) || 0;
            const creditPending = creditPartial && !creditPartial.applied ? creditPartial.creditAmount : 0;
            const walletPending = walletPartial && !walletPartial.applied ? walletPartial.walletAmount : 0;
            const gatewayRemaining = Math.max(0, currentAmount - creditPending - walletPending);
            return gatewayRemaining > 0.009;
          })() && (
          <Box sx={{ mt: 2, p: 2, bgcolor: '#fafafa', borderRadius: 2, border: '1px dashed #cbd5e1' }}>
            <FormControlLabel
              control={
                <Switch
                  checked={onlinePayInvoice}
                  onChange={(e) => setOnlinePayInvoice(e.target.checked)}
                  disabled={!!onlinePayLoading}
                  sx={{
                    '& .MuiSwitch-switchBase.Mui-checked': { color: ORANGE },
                    '& .MuiSwitch-switchBase.Mui-checked + .MuiSwitch-track': { backgroundColor: ORANGE },
                  }}
                />
              }
              label={
                <Box>
                  <Typography variant="body2" fontWeight="bold">¿Requiero Factura?</Typography>
                  <Typography variant="caption" color="text.secondary">
                    Se emitirá CFDI por el monto pagado con tarjeta.
                  </Typography>
                </Box>
              }
            />
            {onlinePayInvoice && (!fiscalData || !fiscalData.hasCompleteData) && (
              <Alert severity="warning" sx={{ mt: 1, fontSize: '0.78rem' }}
                action={
                  <Button size="small" onClick={() => setFiscalModalOpen(true)} sx={{ color: '#B26A00', fontWeight: 'bold' }}>
                    Completar
                  </Button>
                }
              >
                Datos fiscales incompletos.
              </Alert>
            )}
            {onlinePayInvoice && fiscalData?.hasCompleteData && (
              <Typography variant="caption" sx={{ display: 'block', mt: 1, color: '#2E7D32' }}>
                ✓ Factura a: <b>{fiscalData.fiscal_razon_social}</b> · RFC: {fiscalData.fiscal_rfc}
              </Typography>
            )}
          </Box>
          )}

          <Alert severity="info" sx={{ mt: 2, fontSize: '0.8rem' }}>
            🔒 Tus datos de pago son procesados por proveedores certificados. EntregaX no almacena información de tu tarjeta.
          </Alert>
        </DialogContent>
      </Dialog>

      {/* Carrusel de Servicios - Solo en tab Envíos */}
      {activeTab === 0 && (
      <Box sx={{ mb: 3, textAlign: 'center' }}>
        <Typography variant="h6" fontWeight="bold" sx={{ mb: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 1 }}>
          {t('cd.servicesCarousel.title')}
        </Typography>
        <Box sx={{ display: 'flex', gap: 2, overflowX: 'auto', pb: 1, scrollSnapType: 'x mandatory', justifyContent: { xs: 'flex-start', md: 'center' }, '&::-webkit-scrollbar': { height: 6 }, '&::-webkit-scrollbar-thumb': { bgcolor: ORANGE, borderRadius: 3 } }}>
          {SERVICE_CONFIG.map((service) => (
            <Card 
              key={service.type}
              onClick={() => {
                setTutorialService(service);
                setTutorialOpen(true);
              }}
              sx={{ 
                minWidth: 240,
                maxWidth: 280,
                flex: '0 0 auto',
                cursor: 'pointer',
                scrollSnapAlign: 'start',
                background: '#fff',
                border: '1px solid #e0e0e0',
                borderRadius: 3,
                transition: 'transform 0.2s, box-shadow 0.2s, border-color 0.2s',
                '&:hover': { 
                  transform: 'translateY(-4px)', 
                  boxShadow: '0 12px 24px rgba(240,90,40,0.15)',
                  borderColor: ORANGE,
                },
              }}
            >
              <CardContent sx={{ p: 2 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 1 }}>
                  <Typography variant="subtitle1" fontWeight="bold" sx={{ color: '#333' }}>
                    {service.name}
                  </Typography>
                  <Chip 
                    label={service.timeframe} 
                    size="small" 
                    sx={{ bgcolor: '#fff3e0', color: ORANGE, fontWeight: 600, fontSize: '0.65rem', height: 20, border: `1px solid ${ORANGE}` }} 
                  />
                </Box>
                <Typography variant="caption" sx={{ color: '#666', display: 'block', mb: 1.5, lineHeight: 1.4 }}>
                  {service.tutorial.substring(0, 80)}...
                </Typography>
                <Button 
                  size="small" 
                  variant="contained"
                  fullWidth
                  sx={{ 
                    bgcolor: ORANGE, 
                    color: 'white',
                    textTransform: 'none',
                    fontWeight: 600,
                    py: 0.5,
                    '&:hover': { bgcolor: '#d94d1f' },
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setTutorialService(service);
                    setTutorialOpen(true);
                  }}
                >
                  {t('cd.servicesCarousel.viewAddress')}
                </Button>
              </CardContent>
            </Card>
          ))}
        </Box>
      </Box>
      )}

      {/* Modal de Pago */}
      <Dialog open={paymentModalOpen} onClose={() => setPaymentModalOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ bgcolor: ORANGE, color: 'white', display: 'flex', alignItems: 'center', gap: 1 }}>
          <MoneyIcon />
          {t('cd.payment.title')}
        </DialogTitle>
        <DialogContent sx={{ p: 3 }}>
          {/* Paquetes Seleccionados */}
          <Paper sx={{ p: 2, mb: 3, bgcolor: '#f8f9fa' }}>
            <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
              <Typography variant="subtitle1" fontWeight="bold" sx={{ color: ORANGE }}>
                📦 {t('cd.payment.packagesCount', { count: selectedPackageIds.length })}
              </Typography>
            </Box>
            
            <Box sx={{ maxHeight: 260, overflowY: 'auto', pr: 1 }}>
              {getSelectedPackages().map((pkg) => (
                <Box key={pkg.id} sx={{ mb: 1, pb: 1, borderBottom: '1px solid #eee' }}>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Box>
                      <Typography variant="body2" fontWeight="bold">{pkg.tracking}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {pkg.descripcion || t('cd.payment.noDescription')}{pkg.weight ? ` - ${Number(pkg.weight).toFixed(1)} kg` : ''}
                      </Typography>
                    </Box>
                    <Typography variant="body1" fontWeight="bold" sx={{ color: ORANGE }}>
                      {formatCurrency(getPackageTotalMXN(pkg))}
                    </Typography>
                  </Box>

                  {/* Desglose de kilos × costo/kg = USD × TC para servicios aéreos (TDI / China Air) */}
                  {(() => {
                    const isTdi = pkg.servicio === 'tdi_express' || String(pkg.shipment_type || '').toLowerCase().includes('tdi');
                    const isChinaAir = pkg.servicio === 'AIR_CHN_MX' || pkg.shipment_type === 'china_air';
                    const showAir = isTdi || isChinaAir;
                    const ppk = Number((pkg as any).air_price_per_kg) || 0;
                    const wKg = Number((pkg as any).air_chargeable_weight ?? pkg.weight ?? 0) || 0;
                    const tc = tcDeLaGuia(pkg);
                    if (!showAir || !(ppk > 0) || !(wKg > 0) || !(tc > 0)) return null;
                    const usd = wKg * ppk;
                    const mxn = usd * tc;
                    return (
                      <Box sx={{ mt: 0.5, bgcolor: '#f5f7fa', borderRadius: 1, px: 1, py: 0.5 }}>
                        <Typography variant="caption" sx={{ color: '#334155', display: 'block', fontFamily: 'monospace', fontSize: 11 }}>
                          {wKg.toFixed(2)} kg × ${ppk.toFixed(2)} USD/kg = <b>${usd.toFixed(2)} USD</b> × TC ${tc.toFixed(2)} = <b>${mxn.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN</b>
                        </Typography>
                      </Box>
                    );
                  })()}

                  {(pkg.national_carrier || (pkg.carrier && !['BODEGA', 'RACK', 'PISO', 'TARIMA'].includes(pkg.carrier?.toUpperCase?.()))) && (
                    <Box sx={{ mt: 0.5, display: 'flex', justifyContent: 'space-between', alignItems: 'center', bgcolor: '#e3f2fd', borderRadius: 1, px: 1, py: 0.5 }}>
                      <Typography variant="caption" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                        🚚 {getCarrierDisplayName(pkg.national_carrier || pkg.carrier, pkg)}
                        {pkg.national_tracking && <span style={{ color: '#666' }}> · {pkg.national_tracking}</span>}
                      </Typography>
                      <Typography variant="caption" fontWeight="bold" color={getNationalShippingMXN(pkg) > 0 ? 'primary.main' : 'text.secondary'}>
                        {(pkg.national_carrier || pkg.carrier || '').toLowerCase().includes('local')
                          ? 'Gratis'
                          : ((pkg as any).is_collect === true || (pkg as any).collect_carrier)
                            ? 'Por cobrar'
                            : getNationalShippingMXN(pkg) > 0
                              ? formatCurrency(getNationalShippingMXN(pkg))
                              : 'Costo según cotización'}
                      </Typography>
                    </Box>
                  )}
                  {Number(pkg.gex_total_cost) > 0 && (
                    <Box sx={{ mt: 0.5, display: 'flex', justifyContent: 'space-between', alignItems: 'center', bgcolor: '#e8f5e9', borderRadius: 1, px: 1, py: 0.5 }}>
                      <Typography variant="caption">🛡️ Garantía Extendida (GEX)</Typography>
                      <Typography variant="caption" fontWeight="bold" color="success.main">
                        {formatCurrency(Number(pkg.gex_total_cost))}
                      </Typography>
                    </Box>
                  )}
                  {(pkg.shipment_type === 'dhl' || pkg.servicio === 'AA_DHL' || pkg.servicio === 'DHL_MTY') && Number(pkg.import_tax_mxn) > 0 && (
                    <Box sx={{ mt: 0.5, display: 'flex', justifyContent: 'space-between', alignItems: 'center', bgcolor: '#fff3e0', borderRadius: 1, px: 1, py: 0.5 }}>
                      <Typography variant="caption">🧾 Impuestos DHL</Typography>
                      <Typography variant="caption" fontWeight="bold" sx={{ color: '#C2410C' }}>
                        {formatCurrency(Number(pkg.import_tax_mxn))}
                      </Typography>
                    </Box>
                  )}
                  {Number.isFinite(Number(pkg.extra_charges_total)) && Number(pkg.extra_charges_total) !== 0 && (() => {
                    const conceptos = (pkg.extra_charges || []).map((c: any) => c.concepto).filter(Boolean).join(', ');
                    // Un total negativo es un DESCUENTO, no un cargo extra: se
                    // etiqueta y colorea distinto para que el cliente no lo lea
                    // como un cobro de más (tarea 1222).
                    const esDescuento = Number(pkg.extra_charges_total) < 0;
                    // Si alguno viene en USD, mostrar la conversión (USD × TC = MXN).
                    const usdItems = (pkg.extra_charges || []).filter((c: any) => String(c.moneda || 'MXN').toUpperCase() === 'USD');
                    const totalUsd = usdItems.reduce((s: number, c: any) => s + (Number(c.monto) || 0) * (c.tipo === 'descuento' ? -1 : 1), 0);
                    const tcUsed = Number(usdItems[0]?.tc) || 0;
                    const showConversion = totalUsd !== 0 && tcUsed > 0;
                    return (
                      <Box sx={{ mt: 0.5, bgcolor: esDescuento ? '#E8F5E9' : '#fff3e0', borderRadius: 1, px: 1, py: 0.5 }}>
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <Typography variant="caption">{esDescuento ? '🏷️ Descuento' : '➕ Cargos extra'}{conceptos ? ` (${conceptos})` : ''}</Typography>
                          <Typography variant="caption" fontWeight="bold" sx={{ color: esDescuento ? '#2E7D32' : '#C2410C' }}>
                            {formatCurrency(Number(pkg.extra_charges_total))}
                          </Typography>
                        </Box>
                        {showConversion && (
                          <Typography variant="caption" sx={{ display: 'block', mt: 0.25, color: '#7a3a12', fontFamily: 'monospace', fontSize: 10.5 }}>
                            ${totalUsd.toFixed(2)} USD × TC ${tcUsed.toFixed(2)} = ${(totalUsd * tcUsed).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                          </Typography>
                        )}
                      </Box>
                    );
                  })()}
                </Box>
              ))}
            </Box>
            
            <Divider sx={{ my: 2 }} />
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <Typography variant="h6" fontWeight="bold">TOTAL:</Typography>
              <Typography variant="h5" fontWeight="bold" sx={{ color: ORANGE }}>
                {formatCurrency(getSelectedPackages().reduce((sum, p) => sum + getPackageTotalMXN(p), 0))}
              </Typography>
            </Box>
          </Paper>

          {/* Información de Envío */}
          <Paper sx={{ p: 2, mb: 3 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
              <Box sx={{ color: 'error.main', mr: 1 }}>📍</Box>
              <Typography variant="subtitle1" fontWeight="bold">
                {t('cd.payment.shippingInfo')}
              </Typography>
            </Box>
            <Typography variant="body2" color="text.secondary">
              <strong>{t('cd.payment.nextDestination')}</strong> CEDIS Monterrey
            </Typography>
            <Typography variant="body2" color="text.secondary">
              <strong>{t('cd.payment.country')}:</strong> México
            </Typography>
          </Paper>

          {/* Métodos de Pago */}
          <Paper sx={{ p: 2, mb: 3 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
              <Box sx={{ fontSize: '1.2rem', mr: 1 }}>💳</Box>
              <Typography variant="subtitle1" fontWeight="bold">
                {t('cd.payment.selectMethod')}
              </Typography>
            </Box>

            <FormControl component="fieldset" fullWidth>
              <RadioGroup
                value={selectedPaymentMethod}
                onChange={(e) => {
                  const newMethod = e.target.value as 'card' | 'paypal' | 'branch' | 'transfer';
                  setSelectedPaymentMethod(newMethod);
                  // Pago a cuenta (sucursal) NO permite factura. Transferencia SÍ.
                  if (newMethod === 'branch') {
                    setRequiresInvoice(false);
                  }
                }}
              >
                {(() => {
                  const selectedCount = getSelectedPackages().length;
                  const visibleMethods = paymentGatewayMethods.filter((method) => {
                    // Multi-paquete: solo Pago a cuenta o Transferencia
                    if (selectedCount > 1 && method.id !== 'branch' && method.id !== 'transfer') {
                      return false;
                    }
                    // Tarjeta solo se ofrece si OpenPay está configurado para el servicio
                    if (method.id === 'card' && !openpayAvailable) {
                      return false;
                    }
                    return true;
                  });

                  // Asegurar que Pago en efectivo siempre se muestre para pago individual.
                  if (selectedCount <= 1 && !visibleMethods.some((m) => m.id === 'branch')) {
                    const cashMethod = paymentGatewayMethods.find((m) => m.id === 'branch');
                    if (cashMethod) visibleMethods.push(cashMethod);
                  }

                  // Saldo a favor. Se puede aplicar desde siempre, pero SOLO
                  // despues de que la orden existe: Ordenes de Pago -> Pagar ->
                  // Pagar en Linea. Aqui, que es donde el cliente decide como
                  // paga, no aparecia, y el que tenia dinero a favor concluia
                  // que no se podia usar y lo pedia por ticket (tarea 1043).
                  // Esta tarjeta no inventa un cobro nuevo: genera la orden
                  // igual que efectivo y abre ese mismo dialogo ya existente.
                  const saldoAFavor = Number(walletStatus?.wallet_balance || 0);
                  if (selectedCount <= 1 && saldoAFavor > 0 && !visibleMethods.some((m) => m.id === 'wallet')) {
                    visibleMethods.unshift({
                      id: 'wallet',
                      name: 'Saldo a favor',
                      description: `Disponible: ${formatCurrency(saldoAFavor)}`,
                      icon: '\ud83d\udcb0',
                      color: '#2E7D32',
                      provider: 'EntregaX',
                    });
                  }

                  return visibleMethods.map((method) => (
                  <FormControlLabel
                    key={method.id}
                    value={method.id}
                    control={<Radio color="primary" />}
                    label={
                      <Paper 
                        elevation={selectedPaymentMethod === method.id ? 2 : 0}
                        sx={{ 
                          p: 2, 
                          bgcolor: selectedPaymentMethod === method.id ? '#fff3e0' : 'transparent',
                          border: selectedPaymentMethod === method.id ? `2px solid ${method.color}` : '1px solid #eee',
                          borderRadius: 2,
                          width: '100%'
                        }}
                      >
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                          {selectedPaymentMethod === method.id && (
                            <Box sx={{ color: method.color, fontSize: '1.2rem' }}>✓</Box>
                          )}
                          <Box sx={{ fontSize: '1.5rem' }}>{method.icon}</Box>
                          <Box>
                            <Typography variant="body1" fontWeight="bold">
                              {method.name}
                            </Typography>
                            {method.description && (
                              <Typography variant="body2" color="text.secondary">
                                {method.description}
                              </Typography>
                            )}
                          </Box>
                        </Box>
                      </Paper>
                    }
                    sx={{ m: 0, mb: 1, alignItems: 'flex-start' }}
                  />
                ));
                })()}
              </RadioGroup>
            </FormControl>
          </Paper>

          {/* Tarjetas Openpay (guardadas o nueva) */}
          {selectedPaymentMethod === 'card' && (
            <Paper sx={{ p: 2, mb: 3 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
                <Box sx={{ fontSize: '1.2rem', mr: 1 }}>💳</Box>
                <Typography variant="subtitle1" fontWeight="bold">
                  Tarjeta de pago
                </Typography>
              </Box>
              <OpenpaySavedCards
                service={
                  // Mapear servicio del paquete predominante al ServiceType backend
                  (() => {
                    const sel = getSelectedPackages();
                    const t = sel[0]?.servicio || 'china_air';
                    const map: Record<string, string> = {
                      china_air: 'aereo',
                      china_sea: 'maritimo',
                      usa_pobox: 'po_box',
                      dhl: 'dhl_liberacion',
                    };
                    return map[t] || 'aereo';
                  })()
                }
                onSelectionChange={setOpenpaySelection}
              />
            </Paper>
          )}

          {/* Facturación - oculta en Pago en Sucursal */}
          {selectedPaymentMethod !== 'branch' && (
          <Paper sx={{ p: 2 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
              <Box sx={{ fontSize: '1.2rem', mr: 1 }}>🧾</Box>
              <Typography variant="subtitle1" fontWeight="bold">
                {t('cd.payment.requireInvoice')}
              </Typography>
              <Switch
                checked={requiresInvoice}
                onChange={(e) => setRequiresInvoice(e.target.checked)}
                sx={{ ml: 'auto' }}
              />
            </Box>

            {requiresInvoice && (
              <Box sx={{ mt: 2 }}>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  {!requiresInvoice ? t('cd.payment.noInvoiceLater') : t('cd.payment.completeInvoiceData')}
                </Typography>

                {/* Alert si faltan datos fiscales */}
                {requiresInvoice && fiscalData && !fiscalData.hasCompleteData && (
                  <Alert severity="warning" sx={{ mb: 2 }} icon={<WarningIcon />}>
                    <Typography variant="body2">
                      <strong>Datos fiscales incompletos</strong><br/>
                      Para generar la factura necesitas completar tus datos fiscales en tu perfil.
                      <Button 
                        variant="text" 
                        size="small" 
                        sx={{ color: ORANGE, mt: 0.5 }}
                        onClick={() => {
                          // TODO: Abrir modal de datos fiscales o redirigir
                          setSnackbar({ 
                            open: true, 
                            message: 'Funcionalidad de edición de datos fiscales próximamente', 
                            severity: 'info' 
                          });
                        }}
                      >
                        Actualizar datos fiscales
                      </Button>
                    </Typography>
                  </Alert>
                )}

                {/* Alert si hay datos fiscales completos */}
                {requiresInvoice && fiscalData && fiscalData.hasCompleteData && (
                  <Alert severity="success" sx={{ mb: 2 }} icon={<CheckCircleIcon />}>
                    <Typography variant="body2">
                      <strong>{t('cd.payment.fiscalComplete')}</strong><br/>
                      {t('cd.payment.fiscalCompleteDesc')}
                    </Typography>
                  </Alert>
                )}
                
                <Grid container spacing={2}>
                  <Grid size={12}>
                    <TextField
                      fullWidth
                      size="small"
                      label={`${t('cd.fiscal.razonSocial')} *`}
                      value={fiscalData?.fiscal_razon_social || invoiceData.razon_social}
                      onChange={(e) => setInvoiceData({ ...invoiceData, razon_social: e.target.value })}
                      placeholder="Mi Empresa S.A. de C.V."
                      disabled={fiscalData?.hasCompleteData}
                      helperText={fiscalData?.hasCompleteData ? t('cd.payment.fromFiscalProfile') : ""}
                    />
                  </Grid>
                  <Grid size={6}>
                    <TextField
                      fullWidth
                      size="small"
                      label={`${t('cd.fiscal.rfc')} *`}
                      value={fiscalData?.fiscal_rfc || invoiceData.rfc}
                      onChange={(e) => setInvoiceData({ ...invoiceData, rfc: e.target.value.toUpperCase() })}
                      placeholder="XAXX010101000"
                      disabled={fiscalData?.hasCompleteData}
                      helperText={fiscalData?.hasCompleteData ? t('cd.payment.fromFiscalProfile') : ""}
                    />
                  </Grid>
                  <Grid size={6}>
                    <TextField
                      fullWidth
                      size="small"
                      label={`${t('cd.fiscal.zipCode')} *`}
                      value={fiscalData?.fiscal_codigo_postal || invoiceData.codigo_postal}
                      onChange={(e) => setInvoiceData({ ...invoiceData, codigo_postal: e.target.value })}
                      placeholder="64000"
                      inputProps={{ maxLength: 5, pattern: '[0-9]*' }}
                      disabled={fiscalData?.hasCompleteData}
                      helperText={fiscalData?.hasCompleteData ? t('cd.payment.fromFiscalProfile') : ""}
                    />
                  </Grid>
                  <Grid size={6}>
                    <TextField
                      fullWidth
                      size="small"
                      label={`${t('cd.fiscal.regimenFiscal')} *`}
                      select
                      value={fiscalData?.fiscal_regimen_fiscal || invoiceData.regimen_fiscal}
                      onChange={(e) => setInvoiceData({ ...invoiceData, regimen_fiscal: e.target.value })}
                      disabled={fiscalData?.hasCompleteData}
                      helperText={fiscalData?.hasCompleteData ? t('cd.payment.fromFiscalProfile') : ""}
                    >
                      <MenuItem value="601">601 - General de Ley Personas Morales</MenuItem>
                      <MenuItem value="603">603 - Personas Morales con Fines no Lucrativos</MenuItem>
                      <MenuItem value="605">605 - Sueldos y Salarios e Ingresos Asimilados a Salarios</MenuItem>
                      <MenuItem value="606">606 - Arrendamiento</MenuItem>
                      <MenuItem value="607">607 - Régimen de Enajenación o Adquisición de Bienes</MenuItem>
                      <MenuItem value="608">608 - Demás ingresos</MenuItem>
                      <MenuItem value="610">610 - Residentes en el Extranjero sin Establecimiento Permanente en México</MenuItem>
                      <MenuItem value="611">611 - Ingresos por Dividendos (socios y accionistas)</MenuItem>
                      <MenuItem value="612">612 - Personas Físicas con Actividades Empresariales y Profesionales</MenuItem>
                      <MenuItem value="614">614 - Ingresos por intereses</MenuItem>
                      <MenuItem value="615">615 - Régimen de los ingresos por obtención de premios</MenuItem>
                      <MenuItem value="616">616 - Sin obligaciones fiscales</MenuItem>
                      <MenuItem value="620">620 - Sociedades Cooperativas de Producción que difieren sus ingresos</MenuItem>
                      <MenuItem value="621">621 - Incorporación Fiscal</MenuItem>
                      <MenuItem value="622">622 - Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras</MenuItem>
                      <MenuItem value="623">623 - Opcional para Grupos de Sociedades</MenuItem>
                      <MenuItem value="624">624 - Coordinados</MenuItem>
                      <MenuItem value="625">625 - Actividades Empresariales con ingresos a través de Plataformas Tecnológicas</MenuItem>
                      <MenuItem value="626">626 - Régimen Simplificado de Confianza (RESICO)</MenuItem>
                    </TextField>
                  </Grid>
                  <Grid size={6}>
                    <TextField
                      fullWidth
                      size="small"
                      label={`${t('cd.fiscal.usoCfdi')} *`}
                      select
                      value={fiscalData?.fiscal_uso_cfdi || invoiceData.uso_cfdi}
                      onChange={(e) => setInvoiceData({ ...invoiceData, uso_cfdi: e.target.value })}
                      disabled={fiscalData?.hasCompleteData}
                      helperText={fiscalData?.hasCompleteData ? t('cd.payment.fromFiscalProfile') : ""}
                    >
                      <MenuItem value="G03">Gastos en general</MenuItem>
                      <MenuItem value="G01">Adquisición de mercancías</MenuItem>
                      <MenuItem value="G02">Devoluciones, descuentos o bonificaciones</MenuItem>
                      <MenuItem value="I04">Compra de divisas</MenuItem>
                      <MenuItem value="I05">Construcciones</MenuItem>
                      <MenuItem value="I06">Mobiliario y equipo de oficina por inversiones</MenuItem>
                      <MenuItem value="I07">Equipo de transporte</MenuItem>
                      <MenuItem value="I08">Equipo de cómputo y accesorios</MenuItem>
                      <MenuItem value="D01">Honorarios médicos y dentales</MenuItem>
                      <MenuItem value="D02">Gastos médicos por incapacidad</MenuItem>
                      <MenuItem value="D03">Gastos funerales</MenuItem>
                      <MenuItem value="D04">Donativos</MenuItem>
                      <MenuItem value="D05">Intereses reales efectivamente pagados por créditos hipotecarios</MenuItem>
                      <MenuItem value="D06">Aportaciones voluntarias al SAR</MenuItem>
                      <MenuItem value="D07">Primas por seguros de gastos médicos</MenuItem>
                      <MenuItem value="D08">Gastos de transportación escolar obligatoria</MenuItem>
                      <MenuItem value="D09">Depósitos en cuentas para el ahorro</MenuItem>
                      <MenuItem value="D10">Pagos por servicios educativos</MenuItem>
                    </TextField>
                  </Grid>
                  <Grid size={12}>
                    <TextField
                      fullWidth
                      size="small"
                      label={`${t('cd.fiscal.emailInvoice')} *`}
                      type="email"
                      value={invoiceData.email}
                      onChange={(e) => setInvoiceData({ ...invoiceData, email: e.target.value })}
                      placeholder="facturacion@miempresa.com"
                    />
                  </Grid>
                </Grid>
              </Box>
            )}
          </Paper>
          )}
        </DialogContent>
        <DialogActions sx={{ p: 3, bgcolor: '#f8f9fa' }}>
          <Button 
            onClick={() => setPaymentModalOpen(false)}
            size="large"
          >
            {t('common.cancel')}
          </Button>
          <Button 
            variant="contained" 
            size="large"
            onClick={handleProcessPayment}
            disabled={paymentLoading}
            startIcon={paymentLoading ? <CircularProgress size={20} /> : undefined}
            sx={{ 
              bgcolor: ORANGE, 
              minWidth: 200,
              py: 1.5,
              fontSize: '1.1rem'
            }}
          >
            {paymentLoading ? t('common.processing') : (getSelectedPayablePackages().length > 1
              ? `🧾 ${t('cd.payment.generateButton')}`
              : `💳 ${t('cd.payment.payButton', { amount: formatCurrency(getSelectedPayablePackages().reduce((sum, p) => sum + getPackageTotalMXN(p), 0)) })}`)}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Botón Flotante de Ayuda */}
      <Box
        sx={{
          position: 'fixed',
          bottom: isMobile ? 80 : 24,
          right: isMobile ? 16 : 24,
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          zIndex: 1000,
        }}
      >
        <Tooltip title={t('cd.help.title')} placement="left">
          <IconButton
            onClick={() => setHelpCenterOpen(true)}
            sx={{
              bgcolor: cajitoAvatarResolved ? 'transparent' : BLUE,
              color: 'white',
              width: isMobile ? 56 : 64,
              height: isMobile ? 56 : 64,
              p: 0,
              overflow: 'hidden',
              border: cajitoAvatarResolved ? `3px solid ${ORANGE}` : 'none',
              boxShadow: 3,
              '&:hover': { bgcolor: cajitoAvatarResolved ? 'transparent' : '#1565C0', boxShadow: 6 },
            }}
          >
            {cajitoAvatarResolved ? (
              <Box
                component="img"
                src={cajitoAvatarResolved}
                alt="Centro de Ayuda"
                sx={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : (
              <SupportIcon />
            )}
          </IconButton>
        </Tooltip>
      </Box>

      {/* Modal de Configuración de Datos Fiscales */}
      <Dialog open={fiscalModalOpen} onClose={() => setFiscalModalOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ bgcolor: ORANGE, color: 'white', display: 'flex', alignItems: 'center', gap: 1 }}>
          <ReceiptIcon />
          {t('cd.fiscal.title')}
        </DialogTitle>
        <DialogContent sx={{ p: 3 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
            {t('cd.fiscal.description')}
          </Typography>
          
          <Grid container spacing={2}>
            <Grid size={12}>
              <TextField
                fullWidth
                size="small"
                label={`${t('cd.fiscal.razonSocial')} *`}
                value={invoiceData.razon_social}
                onChange={(e) => setInvoiceData({ ...invoiceData, razon_social: e.target.value })}
                placeholder="Mi Empresa S.A. de C.V."
              />
            </Grid>
            <Grid size={6}>
              <TextField
                fullWidth
                size="small"
                label={`${t('cd.fiscal.rfc')} *`}
                value={invoiceData.rfc}
                onChange={(e) => setInvoiceData({ ...invoiceData, rfc: e.target.value.toUpperCase() })}
                placeholder="XAXX010101000"
                inputProps={{ maxLength: 13 }}
              />
            </Grid>
            <Grid size={6}>
              <TextField
                fullWidth
                size="small"
                label={`${t('cd.fiscal.zipCode')} *`}
                value={invoiceData.codigo_postal}
                onChange={(e) => setInvoiceData({ ...invoiceData, codigo_postal: e.target.value })}
                placeholder="64000"
                inputProps={{ maxLength: 5, pattern: '[0-9]*' }}
              />
            </Grid>
            <Grid size={12}>
              <TextField
                fullWidth
                size="small"
                label={`${t('cd.fiscal.regimenFiscal')} *`}
                select
                value={invoiceData.regimen_fiscal}
                onChange={(e) => setInvoiceData({ ...invoiceData, regimen_fiscal: e.target.value })}
              >
                <MenuItem value="601">601 - General de Ley Personas Morales</MenuItem>
                <MenuItem value="603">603 - Personas Morales con Fines no Lucrativos</MenuItem>
                <MenuItem value="605">605 - Sueldos y Salarios e Ingresos Asimilados a Salarios</MenuItem>
                <MenuItem value="606">606 - Arrendamiento</MenuItem>
                <MenuItem value="607">607 - Régimen de Enajenación o Adquisición de Bienes</MenuItem>
                <MenuItem value="608">608 - Demás ingresos</MenuItem>
                <MenuItem value="610">610 - Residentes en el Extranjero sin Establecimiento Permanente en México</MenuItem>
                <MenuItem value="611">611 - Ingresos por Dividendos (socios y accionistas)</MenuItem>
                <MenuItem value="612">612 - Personas Físicas con Actividades Empresariales y Profesionales</MenuItem>
                <MenuItem value="614">614 - Ingresos por intereses</MenuItem>
                <MenuItem value="615">615 - Régimen de los ingresos por obtención de premios</MenuItem>
                <MenuItem value="616">616 - Sin obligaciones fiscales</MenuItem>
                <MenuItem value="620">620 - Sociedades Cooperativas de Producción que difieren sus ingresos</MenuItem>
                <MenuItem value="621">621 - Incorporación Fiscal</MenuItem>
                <MenuItem value="622">622 - Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras</MenuItem>
                <MenuItem value="623">623 - Opcional para Grupos de Sociedades</MenuItem>
                <MenuItem value="624">624 - Coordinados</MenuItem>
                <MenuItem value="625">625 - Actividades Empresariales con ingresos a través de Plataformas Tecnológicas</MenuItem>
                <MenuItem value="626">626 - Régimen Simplificado de Confianza (RESICO)</MenuItem>
              </TextField>
            </Grid>
            <Grid size={12}>
              <TextField
                fullWidth
                size="small"
                label={`${t('cd.fiscal.usoCfdi')} *`}
                select
                value={invoiceData.uso_cfdi}
                onChange={(e) => setInvoiceData({ ...invoiceData, uso_cfdi: e.target.value })}
              >
                <MenuItem value="G03">G03 - Gastos en general</MenuItem>
                <MenuItem value="G01">G01 - Adquisición de mercancías</MenuItem>
                <MenuItem value="G02">G02 - Devoluciones, descuentos o bonificaciones</MenuItem>
                <MenuItem value="I04">I04 - Compra de divisas</MenuItem>
                <MenuItem value="I05">I05 - Construcciones</MenuItem>
                <MenuItem value="I06">I06 - Mobiliario y equipo de oficina por inversiones</MenuItem>
                <MenuItem value="I07">I07 - Equipo de transporte</MenuItem>
                <MenuItem value="I08">I08 - Equipo de cómputo y accesorios</MenuItem>
                <MenuItem value="D01">D01 - Honorarios médicos y dentales</MenuItem>
                <MenuItem value="D02">D02 - Gastos médicos por incapacidad</MenuItem>
                <MenuItem value="D03">D03 - Gastos funerales</MenuItem>
                <MenuItem value="D04">D04 - Donativos</MenuItem>
                <MenuItem value="D05">D05 - Intereses reales efectivamente pagados por créditos hipotecarios</MenuItem>
              </TextField>
            </Grid>
          </Grid>

          <Alert severity="info" sx={{ mt: 2 }}>
            <Typography variant="body2">
              <strong>{t('cd.fiscal.requiredFields')}</strong><br/>
              {t('cd.fiscal.cfdiNote')}
            </Typography>
          </Alert>
        </DialogContent>
        <DialogActions sx={{ p: 2, bgcolor: '#f5f5f5' }}>
          <Button onClick={() => setFiscalModalOpen(false)} disabled={fiscalLoading}>
            {t('common.cancel')}
          </Button>
          <Button 
            variant="contained" 
            onClick={handleSaveFiscalData}
            disabled={fiscalLoading || !invoiceData.razon_social || !invoiceData.rfc || !invoiceData.codigo_postal || !invoiceData.regimen_fiscal}
            startIcon={fiscalLoading ? <CircularProgress size={20} /> : <ReceiptIcon />}
            sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: '#d94d1f' } }}
          >
            {fiscalLoading ? t('common.saving') : t('cd.fiscal.saveButton')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* =============== DIALOG: AGREGAR MÉTODO DE PAGO =============== */}
      <Dialog 
        open={showAddPaymentMethod} 
        onClose={() => setShowAddPaymentMethod(false)}
        maxWidth="sm" 
        fullWidth
      >
        <DialogTitle sx={{ bgcolor: ORANGE, color: 'white', display: 'flex', alignItems: 'center', gap: 1 }}>
          <CreditCardIcon /> {t('cd.addPayment.title')}
        </DialogTitle>
        <DialogContent sx={{ pt: 3, mt: 2 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
            {t('cd.addPayment.description')}
          </Typography>

          {/* Selector de tipo */}
          <Box sx={{ display: 'flex', gap: 1, mb: 3 }}>
            {[
              { value: 'card' as const, label: `💳 ${t('cd.addPayment.card')}`, icon: <CreditCardIcon /> },
            ].map((opt) => (
              <Button
                key={opt.value}
                variant={newPaymentMethod.type === opt.value ? 'contained' : 'outlined'}
                size="small"
                onClick={() => setNewPaymentMethod({ ...newPaymentMethod, type: opt.value })}
                sx={{ 
                  flex: 1, 
                  textTransform: 'none',
                  ...(newPaymentMethod.type === opt.value && { bgcolor: ORANGE, '&:hover': { bgcolor: '#d94d1f' } })
                }}
              >
                {opt.label}
              </Button>
            ))}
          </Box>

          {/* Alias */}
          <TextField
            fullWidth
            size="small"
            label={t('cd.addPayment.aliasLabel')}
            placeholder={t('cd.addPayment.aliasPlaceholder')}
            value={newPaymentMethod.alias}
            onChange={(e) => setNewPaymentMethod({ ...newPaymentMethod, alias: e.target.value })}
            sx={{ mb: 2 }}
          />

          {/* Campos para TARJETA */}
          {newPaymentMethod.type === 'card' && (
            <>
              <TextField
                fullWidth
                size="small"
                label={t('cd.addPayment.cardNumber')}
                placeholder="4111 1111 1111 1111"
                value={newPaymentMethod.cardNumber}
                onChange={(e) => {
                  const val = e.target.value.replace(/\D/g, '').slice(0, 16);
                  setNewPaymentMethod({ ...newPaymentMethod, cardNumber: val });
                }}
                InputProps={{
                  startAdornment: <InputAdornment position="start"><CreditCardIcon fontSize="small" /></InputAdornment>,
                }}
                sx={{ mb: 2 }}
              />
              <Grid container spacing={2}>
                <Grid size={6}>
                  <TextField
                    fullWidth
                    size="small"
                    label={t('cd.addPayment.expiryDate')}
                    placeholder="MM/AA"
                    value={newPaymentMethod.expiryDate}
                    onChange={(e) => {
                      let val = e.target.value.replace(/\D/g, '').slice(0, 4);
                      if (val.length > 2) val = val.slice(0, 2) + '/' + val.slice(2);
                      setNewPaymentMethod({ ...newPaymentMethod, expiryDate: val });
                    }}
                  />
                </Grid>
                <Grid size={6}>
                  <TextField
                    fullWidth
                    size="small"
                    label="CVV *"
                    placeholder="123"
                    type="password"
                    value={newPaymentMethod.cvv}
                    onChange={(e) => {
                      const val = e.target.value.replace(/\D/g, '').slice(0, 4);
                      setNewPaymentMethod({ ...newPaymentMethod, cvv: val });
                    }}
                    InputProps={{
                      startAdornment: <InputAdornment position="start"><LockIcon fontSize="small" /></InputAdornment>,
                    }}
                  />
                </Grid>
              </Grid>
              <TextField
                fullWidth
                size="small"
                label={t('cd.addPayment.holderName')}
                placeholder={t('cd.addPayment.holderPlaceholder')}
                value={newPaymentMethod.holderName}
                onChange={(e) => setNewPaymentMethod({ ...newPaymentMethod, holderName: e.target.value })}
                sx={{ mt: 2 }}
              />
            </>
          )}

          {/* Campos para TRANSFERENCIA */}
          {newPaymentMethod.type === 'bank_transfer' && (
            <>
              <TextField
                fullWidth
                size="small"
                label={t('cd.addPayment.bankName')}
                placeholder={t('cd.addPayment.bankPlaceholder')}
                value={newPaymentMethod.bankName}
                onChange={(e) => setNewPaymentMethod({ ...newPaymentMethod, bankName: e.target.value })}
                sx={{ mb: 2 }}
              />
              <TextField
                fullWidth
                size="small"
                label={t('cd.addPayment.clabe')}
                placeholder="18 dígitos"
                value={newPaymentMethod.clabe}
                onChange={(e) => {
                  const val = e.target.value.replace(/\D/g, '').slice(0, 18);
                  setNewPaymentMethod({ ...newPaymentMethod, clabe: val });
                }}
                InputProps={{
                  startAdornment: <InputAdornment position="start"><AccountBalanceIcon fontSize="small" /></InputAdornment>,
                }}
                sx={{ mb: 2 }}
              />
              <TextField
                fullWidth
                size="small"
                label={t('cd.addPayment.beneficiary')}
                placeholder={t('cd.addPayment.beneficiaryPlaceholder')}
                value={newPaymentMethod.beneficiary}
                onChange={(e) => setNewPaymentMethod({ ...newPaymentMethod, beneficiary: e.target.value })}
              />
            </>
          )}

          <Alert severity="info" sx={{ mt: 3 }}>
            <Typography variant="caption">
              🔒 Tus datos están protegidos con encriptación. Solo se guardan los últimos 4 dígitos de la tarjeta.
            </Typography>
          </Alert>
        </DialogContent>
        <DialogActions sx={{ p: 2, bgcolor: '#f5f5f5' }}>
          <Button onClick={() => {
            setShowAddPaymentMethod(false);
            setNewPaymentMethod({
              type: 'card', alias: '', cardNumber: '', expiryDate: '', cvv: '',
              holderName: '', paypalEmail: '', bankName: '', clabe: '', beneficiary: '',
            });
          }}>  
            {t('common.cancel')}
          </Button>
          <Button 
            variant="contained" 
            onClick={handleAddPaymentMethod}
            disabled={
              !newPaymentMethod.alias ||
              (newPaymentMethod.type === 'card' && (!newPaymentMethod.cardNumber || newPaymentMethod.cardNumber.length < 15 || !newPaymentMethod.holderName)) ||
              (newPaymentMethod.type === 'bank_transfer' && (!newPaymentMethod.bankName || !newPaymentMethod.clabe || newPaymentMethod.clabe.length < 18))
            }
            startIcon={<AddIcon />}
            sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: '#d94d1f' } }}
          >
            {t('cd.addPayment.addMethod')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* =============== DIALOG: CRÉDITOS POR SERVICIO =============== */}
      <Dialog
        open={showCreditsModal}
        onClose={() => setShowCreditsModal(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle sx={{ bgcolor: ORANGE, color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <WalletIcon /> Mis Créditos por Servicio
          </Box>
          <IconButton onClick={() => setShowCreditsModal(false)} sx={{ color: 'white' }}>
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 0 }}>
          {/* Totales */}
          <Box sx={{ p: 3, bgcolor: `linear-gradient(135deg, ${ORANGE}, #E55A00)`, background: `linear-gradient(135deg, ${ORANGE}, #E55A00)`, color: '#fff', textAlign: 'center' }}>
            <Typography variant="caption" sx={{ opacity: 0.9 }}>Crédito Total Disponible</Typography>
            <Typography variant="h3" fontWeight="bold" sx={{ my: 0.5 }}>
              {formatCurrency(serviceCreditsTotals?.available_credit || 0)}
            </Typography>
            <Typography variant="caption" sx={{ opacity: 0.9 }}>MXN</Typography>
            <Box sx={{ display: 'flex', gap: 2, mt: 2, justifyContent: 'center' }}>
              <Box>
                <Typography variant="caption" sx={{ opacity: 0.85, display: 'block' }}>Límite</Typography>
                <Typography variant="body2" fontWeight="bold">{formatCurrency(serviceCreditsTotals?.credit_limit || 0)}</Typography>
              </Box>
              <Box sx={{ borderLeft: '1px solid rgba(255,255,255,0.3)' }} />
              <Box>
                <Typography variant="caption" sx={{ opacity: 0.85, display: 'block' }}>Utilizado</Typography>
                <Typography variant="body2" fontWeight="bold">{formatCurrency(serviceCreditsTotals?.used_credit || 0)}</Typography>
              </Box>
            </Box>
          </Box>

          {/* Desglose por servicio */}
          <Box sx={{ p: 3 }}>
            {loadingServiceCredits ? (
              <Box sx={{ textAlign: 'center', py: 4 }}>
                <CircularProgress sx={{ color: ORANGE }} />
              </Box>
            ) : serviceCredits.length === 0 ? (
              <Alert severity="info">
                No tienes líneas de crédito activas. Contacta a tu asesor si deseas solicitar crédito.
              </Alert>
            ) : (
              <>
                <Typography variant="subtitle2" sx={{ mb: 2, color: '#666' }}>
                  📊 Detalle por tipo de servicio
                </Typography>
                {/* Deduplicar por servicio (uno por tipo) y excluir terrestre_nacional */}
                {Array.from(
                  new Map(
                    serviceCredits
                      .filter((c: any) => c?.service && c.service !== 'terrestre_nacional')
                      .map((c: any) => [c.service, c])
                  ).values()
                ).map((c: any) => {
                  const limit = Number(c.credit_limit || 0);
                  const used = Number(c.used_credit || 0);
                  const available = Number(c.available_credit || 0);
                  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
                  const serviceNames: Record<string, string> = {
                    aereo: '✈️ Aéreo',
                    maritimo: '🚢 Marítimo',
                    terrestre_nacional: '🚚 Terrestre Nacional',
                    dhl_liberacion: '📦 DHL Liberación',
                    po_box: '📮 PO Box USA',
                  };
                  return (
                    <Paper
                      key={c.service}
                      variant="outlined"
                      sx={{
                        p: 2,
                        mb: 1.5,
                        borderRadius: 3,
                        borderColor: c.is_blocked ? '#f44336' : limit === 0 ? '#e0e0e0' : '#FFE0C0',
                        bgcolor: c.is_blocked ? '#FFEBEE' : '#fff',
                        boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                      }}
                    >
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1.5 }}>
                        <Box>
                          <Typography variant="body1" fontWeight="bold">
                            {serviceNames[c.service] || c.service}
                          </Typography>
                          {c.company_name && (
                            <Typography variant="caption" color="text.secondary">{c.company_name}</Typography>
                          )}
                        </Box>
                        {c.is_blocked ? (
                          <Chip label="🚫 Bloqueado" color="error" size="small" />
                        ) : limit > 0 ? (
                          <Chip label={`${c.credit_days || 15} días`} size="small" sx={{ bgcolor: ORANGE + '20', color: ORANGE, fontWeight: 'bold' }} />
                        ) : (
                          <Chip label="Sin crédito" size="small" sx={{ bgcolor: 'grey.200' }} />
                        )}
                      </Box>

                      {/* 4 chips con los montos */}
                      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 1, mb: 1.25 }}>
                        {/* Disponible (verde) */}
                        <Box sx={{
                          textAlign: 'center', py: 1, px: 0.5, borderRadius: 2,
                          bgcolor: '#E8F5E9', border: '1px solid #C8E6C9',
                        }}>
                          <Typography variant="caption" sx={{ display: 'block', color: '#2E7D32', fontWeight: 600, fontSize: 10 }}>
                            Disponible
                          </Typography>
                          <Typography variant="body2" fontWeight="bold" sx={{ color: '#1B5E20', fontSize: 13 }}>
                            {formatCurrency(available)}
                          </Typography>
                        </Box>
                        {/* Utilizado (naranja) */}
                        <Box sx={{
                          textAlign: 'center', py: 1, px: 0.5, borderRadius: 2,
                          bgcolor: used > 0 ? '#FFF3E0' : '#FAFAFA',
                          border: `1px solid ${used > 0 ? '#FFCC80' : '#E0E0E0'}`,
                        }}>
                          <Typography variant="caption" sx={{ display: 'block', color: used > 0 ? '#E65100' : '#9E9E9E', fontWeight: 600, fontSize: 10 }}>
                            Utilizado
                          </Typography>
                          <Typography variant="body2" fontWeight="bold" sx={{ color: used > 0 ? '#BF360C' : '#9E9E9E', fontSize: 13 }}>
                            {formatCurrency(used)}
                          </Typography>
                        </Box>
                        {/* Límite (gris/azul) */}
                        <Box sx={{
                          textAlign: 'center', py: 1, px: 0.5, borderRadius: 2,
                          bgcolor: '#E3F2FD', border: '1px solid #BBDEFB',
                        }}>
                          <Typography variant="caption" sx={{ display: 'block', color: '#1565C0', fontWeight: 600, fontSize: 10 }}>
                            Límite
                          </Typography>
                          <Typography variant="body2" fontWeight="bold" sx={{ color: '#0D47A1', fontSize: 13 }}>
                            {formatCurrency(limit)}
                          </Typography>
                        </Box>
                        {/* % Uso o Vencido (rojo si vencido, naranja según %) */}
                        {Number(c.overdue_amount || 0) > 0 ? (
                          <Box sx={{
                            textAlign: 'center', py: 1, px: 0.5, borderRadius: 2,
                            bgcolor: '#FFEBEE', border: '1px solid #FFCDD2',
                          }}>
                            <Typography variant="caption" sx={{ display: 'block', color: '#C62828', fontWeight: 600, fontSize: 10 }}>
                              Vencido
                            </Typography>
                            <Typography variant="body2" fontWeight="bold" sx={{ color: '#B71C1C', fontSize: 13 }}>
                              {formatCurrency(Number(c.overdue_amount))}
                            </Typography>
                          </Box>
                        ) : (
                          <Box sx={{
                            textAlign: 'center', py: 1, px: 0.5, borderRadius: 2,
                            bgcolor: pct > 85 ? '#FFEBEE' : pct > 60 ? '#FFF8E1' : '#F1F8E9',
                            border: `1px solid ${pct > 85 ? '#FFCDD2' : pct > 60 ? '#FFE082' : '#DCEDC8'}`,
                          }}>
                            <Typography variant="caption" sx={{ display: 'block', color: pct > 85 ? '#C62828' : pct > 60 ? '#EF6C00' : '#558B2F', fontWeight: 600, fontSize: 10 }}>
                              Uso
                            </Typography>
                            <Typography variant="body2" fontWeight="bold" sx={{ color: pct > 85 ? '#B71C1C' : pct > 60 ? '#E65100' : '#33691E', fontSize: 13 }}>
                              {pct.toFixed(0)}%
                            </Typography>
                          </Box>
                        )}
                      </Box>

                      {limit > 0 && (
                        <Box sx={{ width: '100%', height: 6, bgcolor: 'grey.200', borderRadius: 3, overflow: 'hidden' }}>
                          <Box sx={{
                            width: `${pct}%`,
                            height: '100%',
                            bgcolor: pct > 85 ? '#f44336' : pct > 60 ? '#FF9800' : '#4CAF50',
                            transition: 'width 0.3s',
                          }} />
                        </Box>
                      )}
                    </Paper>
                  );
                })}

                {/* Abonar el saldo a favor a una línea de crédito usada (tarea 1162).
                    Solo aparece si hay saldo a favor Y alguna línea con deuda. */}
                {(() => {
                  const saldoFavor = Number(walletStatus?.wallet_balance || 0);
                  const lineasConDeuda = (serviceCredits || []).filter(
                    (c: any) => c?.service && c.service !== 'terrestre_nacional' && Number(c.used_credit || 0) > 0
                  );
                  if (saldoFavor <= 0 || lineasConDeuda.length === 0) return null;
                  const labels: Record<string, string> = {
                    aereo: '✈️ Aéreo', maritimo: '🚢 Marítimo',
                    dhl_liberacion: '📦 DHL Liberación', po_box: '📮 PO Box USA',
                  };
                  const sel = lineasConDeuda.find((c: any) => c.service === pagoCreditoServicio);
                  return (
                    <Paper variant="outlined" sx={{ p: 2, mt: 1, borderRadius: 3, border: '1px solid #90CAF9', bgcolor: '#F5FAFF' }}>
                      <Typography variant="body1" fontWeight="bold" sx={{ mb: 0.5 }}>
                        💳 Pagar crédito con tu saldo a favor
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
                        Tienes {formatCurrency(saldoFavor)} de saldo a favor. Elige a qué línea abonar.
                      </Typography>
                      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 1.5 }}>
                        {lineasConDeuda.map((c: any) => (
                          <Chip
                            key={c.service}
                            label={`${labels[c.service] || c.service}: ${formatCurrency(Number(c.used_credit || 0))}`}
                            color={pagoCreditoServicio === c.service ? 'primary' : 'default'}
                            variant={pagoCreditoServicio === c.service ? 'filled' : 'outlined'}
                            onClick={() => { setPagoCreditoServicio(c.service); setPagoCreditoMonto(''); }}
                          />
                        ))}
                      </Box>
                      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                        <TextField
                          size="small" label="Monto a abonar" value={pagoCreditoMonto}
                          onChange={(e) => setPagoCreditoMonto(e.target.value.replace(/[^0-9.]/g, ''))}
                          sx={{ flex: 1 }}
                          InputProps={{ startAdornment: <InputAdornment position="start">$</InputAdornment> }}
                        />
                        <Button
                          size="small" variant="outlined" disabled={!sel}
                          onClick={() => {
                            if (!sel) return;
                            // El tope es lo menor entre el saldo a favor y la deuda de esa línea.
                            setPagoCreditoMonto(String(Math.min(saldoFavor, Number(sel.used_credit || 0)).toFixed(2)));
                          }}
                        >Máximo</Button>
                        <Button
                          size="small" variant="contained" disabled={pagandoCredito}
                          onClick={aplicarPagoCreditoCliente}
                          sx={{ bgcolor: ORANGE, '&:hover': { bgcolor: '#d94d1f' } }}
                        >{pagandoCredito ? 'Aplicando…' : 'Abonar'}</Button>
                      </Box>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                        El abono sale de tu saldo a favor y libera tu línea de crédito.
                      </Typography>
                    </Paper>
                  );
                })()}
              </>
            )}
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={() => setShowCreditsModal(false)} sx={{ color: ORANGE }}>
            Cerrar
          </Button>
        </DialogActions>
      </Dialog>

      {/* =============== DIALOG: CUENTAS POR PAGAR =============== */}
      <Dialog 
        open={showPendingPayments} 
        onClose={() => setShowPendingPayments(false)}
        maxWidth="md" 
        fullWidth
      >
        <DialogTitle sx={{ bgcolor: ORANGE, color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <ReceiptIcon /> {t('cd.pending.title')}
          </Box>
          <IconButton onClick={() => setShowPendingPayments(false)} sx={{ color: 'white' }}>
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 0 }}>
          {/* Total Banner */}
          <Paper 
            sx={{ 
              p: 3, 
              background: 'linear-gradient(135deg, #F05A28 0%, #d94d1f 100%)',
              textAlign: 'center', 
              borderRadius: 0 
            }}
          >
            <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.85)' }}>{t('cd.pending.totalPending')}</Typography>
            <Typography variant="h3" fontWeight="bold" sx={{ color: 'white', my: 0.5 }}>
              {formatCurrency(pendingPayments?.totalPending || 0)}
            </Typography>
            <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.7)' }}>MXN</Typography>
          </Paper>

          {/* Tabs: Órdenes activas / Historial */}
          <Box sx={{ display: 'flex', borderBottom: '2px solid #eee', mx: 2, mt: 1 }}>
            <Box
              onClick={() => setPaymentOrderTab('active')}
              sx={{ px: 3, py: 1.5, cursor: 'pointer', fontWeight: 'bold', fontSize: 14, color: paymentOrderTab === 'active' ? '#FF6B00' : '#999', borderBottom: paymentOrderTab === 'active' ? '3px solid #FF6B00' : '3px solid transparent', transition: 'all 0.2s' }}
            >📋 Órdenes de Pago</Box>
            <Box
              onClick={() => setPaymentOrderTab('history')}
              sx={{ px: 3, py: 1.5, cursor: 'pointer', fontWeight: 'bold', fontSize: 14, color: paymentOrderTab === 'history' ? '#2E7D32' : '#999', borderBottom: paymentOrderTab === 'history' ? '3px solid #2E7D32' : '3px solid transparent', transition: 'all 0.2s' }}
            >✅ Historial</Box>
          </Box>

            <Box sx={{ minHeight: 200 }}>
              {loadingPaymentOrders ? (
                <Box sx={{ textAlign: 'center', py: 6 }}>
                  <CircularProgress size={40} sx={{ color: ORANGE }} />
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>Cargando órdenes...</Typography>
                </Box>
              ) : paymentOrders.length === 0 ? (
                <Box sx={{ textAlign: 'center', py: 6 }}>
                  <ReceiptIcon sx={{ fontSize: 60, color: '#CCC', mb: 2 }} />
                  <Typography variant="h6" color="text.secondary" fontWeight="bold">Sin órdenes de pago</Typography>
                  <Typography variant="body2" color="text.secondary">No se han generado órdenes de pago aún</Typography>
                </Box>
              ) : (
                <Table size="small">
                  <TableHead>
                    <TableRow sx={{ bgcolor: '#f8f8f8' }}>
                      <TableCell align="center"><strong>Referencia</strong></TableCell>
                      <TableCell align="center"><strong>Monto</strong></TableCell>
                      <TableCell align="center"><strong>Estado</strong></TableCell>
                      <TableCell align="center"><strong>Fecha</strong></TableCell>
                      <TableCell align="center"><strong>Acciones</strong></TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {paymentOrders.filter((o: any) => {
                      const completedStatuses = ['completed', 'paid'];
                      const isCompleted = completedStatuses.includes(o.status);
                      // 💳 Crédito NO liquidado permanece en "Órdenes de Pago" (activas)
                      //    hasta que se pague; entonces pasa a Historial.
                      const isUnsettledCredit = String(o.payment_method || '').toLowerCase() === 'credit' && !o.credit_settled;
                      if (paymentOrderTab === 'history') return isCompleted && !isUnsettledCredit;
                      return !isCompleted || isUnsettledCredit;
                    }).map((order: any) => {
                      const statusMap: Record<string, { color: string; label: string }> = {
                        pending_payment: { color: '#E65100', label: '⏳ Pendiente' },
                        completed: { color: '#2E7D32', label: '✅ Pagado' },
                        paid: { color: '#2E7D32', label: '✅ Pagado' },
                        vouchers_submitted: { color: '#1565C0', label: '� Procesando' },
                        vouchers_partial: { color: '#F57C00', label: '🔄 Procesando' },
                        failed: { color: '#C62828', label: '❌ Fallido' },
                        expired: { color: '#757575', label: '⏰ Expirado' },
                        pending: { color: '#E65100', label: '⏳ Pendiente' },
                      };
                      let st = statusMap[order.status] || statusMap.pending_payment;
                      // 💳 Pagado con crédito: "Crédito" (sin liquidar) vs "Crédito Pagado" (liquidado).
                      const isCreditPay = String(order.payment_method || '').toLowerCase() === 'credit';
                      const isUnsettledCredit = isCreditPay && !order.credit_settled;
                      const isSettledCredit = isCreditPay && !!order.credit_settled;
                      if (['completed', 'paid'].includes(order.status)) {
                        if (isUnsettledCredit) st = { color: '#AD1457', label: '💳 Crédito' };
                        else if (isSettledCredit) st = { color: '#2E7D32', label: '💳 Crédito Pagado' };
                      }
                      return (
                        <Fragment key={order.id}>
                        <TableRow hover sx={{ cursor: 'pointer' }} onClick={() => setExpandedOrderId(expandedOrderId === order.id ? null : order.id)}>
                          <TableCell>
                            <Typography variant="body2" fontWeight="bold">{order.payment_reference}</Typography>
                            <Typography variant="caption" color="text.secondary">
                              📦 {Array.isArray(order.packages) && order.packages.length > 0 ? order.packages.length : Array.isArray(order.trackings) && order.trackings.length > 0 ? order.trackings.length : 0} guía(s) {expandedOrderId === order.id ? '▴' : '▾'}
                            </Typography>
                          </TableCell>
                          <TableCell align="right">
                            <Typography variant="body2" fontWeight="bold" sx={{ color: ORANGE }}>
                              {formatCurrency(Number(order.amount) || 0)} {order.currency}
                            </Typography>
                          </TableCell>
                          <TableCell>
                            <Chip label={st.label} size="small" sx={{ bgcolor: st.color + '15', color: st.color, fontWeight: 'bold', fontSize: '0.7rem' }} />
                          </TableCell>
                          <TableCell>
                            <Typography variant="caption">
                              {new Date(order.created_at).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' })}
                            </Typography>
                            {order.paid_at && (
                              <Typography variant="caption" display="block" sx={{ color: isUnsettledCredit ? '#AD1457' : '#2E7D32' }}>
                                {isUnsettledCredit ? 'A crédito' : isSettledCredit ? 'Crédito pagado' : 'Pagado'}: {new Date(order.paid_at).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}
                              </Typography>
                            )}
                          </TableCell>
                          <TableCell align="center" onClick={(e: any) => e.stopPropagation()}>
                              <Box sx={{ display: 'flex', gap: 0.25, justifyContent: 'center' }}>
                                {paymentOrderTab === 'active' && (isUnsettledCredit || order.status === 'vouchers_partial') && (
                                  <Tooltip title={order.status === 'vouchers_partial' ? 'Subir comprobante del saldo pendiente' : 'Subir comprobante de pago'} arrow>
                                    <IconButton
                                      size="small"
                                      sx={{ color: '#6A1B9A', '&:hover': { bgcolor: 'rgba(106,27,154,0.08)' } }}
                                      onClick={() => openVoucherForOrder(order)}
                                    ><AttachFileIcon fontSize="small" /></IconButton>
                                  </Tooltip>
                                )}
                                {paymentOrderTab === 'active' && !isCreditPay && (
                                  <Tooltip title="Pagar" arrow>
                                    <IconButton
                                      size="small"
                                      sx={{ color: ORANGE, '&:hover': { bgcolor: 'rgba(255,107,0,0.08)' } }}
                                      onClick={() => {
                                        setPaymentInstructionsDialog({
                                          open: true,
                                          reference: order.payment_reference,
                                          // Si ya abonó, se pide lo que FALTA. Antes mostraba
                                  // el total y el cliente creía que le cobraban de nuevo.
                                  amount: order.status === 'vouchers_partial' && Number(order.saldo_pendiente) > 0
                                    ? Number(order.saldo_pendiente)
                                    : Number(order.amount),
                                          currency: order.currency || 'MXN',
                                          expiresAt: '',
                                          bankInfo: order.bank_info || { banco: '', clabe: '', cuenta: '', beneficiario: '', concepto: order.payment_reference },
                                          branchInfo: order.branch_info || { nombre: 'CEDIS Monterrey', direccion: 'Av. Industrial #123', telefono: '81 1234 5678', horario: 'L-V 9-18' },
                                        });
                                      }}
                                    ><MoneyIcon fontSize="small" /></IconButton>
                                  </Tooltip>
                                )}
                                <Tooltip title="Descargar PDF" arrow>
                                  <IconButton
                                    size="small"
                                    sx={{ color: ORANGE, '&:hover': { bgcolor: 'rgba(255,107,0,0.08)' } }}
                                    onClick={() => downloadPaymentOrderPdf(order)}
                                  ><DownloadIcon fontSize="small" /></IconButton>
                                </Tooltip>
                                {paymentOrderTab === 'active' && !isCreditPay && (
                                  <Tooltip title="Cancelar Orden" arrow>
                                    <IconButton
                                      size="small"
                                      sx={{ color: '#C62828', '&:hover': { bgcolor: 'rgba(198,40,40,0.08)' } }}
                                      onClick={() => cancelPaymentOrder(order.id, order.payment_reference)}
                                    ><DeleteIcon fontSize="small" /></IconButton>
                                  </Tooltip>
                                )}
                              </Box>
                          </TableCell>
                        </TableRow>
                        {expandedOrderId === order.id && (
                          <TableRow>
                            <TableCell colSpan={5} sx={{ bgcolor: '#FFF8F0', py: 0, px: 2 }}>
                              <Table size="small">
                                <TableHead>
                                  <TableRow sx={{ '& th': { py: 0.5, fontSize: '0.7rem', color: '#888', fontWeight: 700, textTransform: 'uppercase', borderBottom: `1px solid ${ORANGE}30` } }}>
                                    <TableCell>#</TableCell>
                                    <TableCell>Guía / Tracking</TableCell>
                                    <TableCell align="center">Nivel</TableCell>
                                    <TableCell align="center">Peso</TableCell>
                                    <TableCell align="center">Medidas</TableCell>
                                  </TableRow>
                                </TableHead>
                                <TableBody>
                                  {Array.isArray(order.packages) && order.packages.length > 0 ? order.packages.map((pkg: any, pi: number) => {
                                    const dims = (Number(pkg.length_cm) > 0 || Number(pkg.width_cm) > 0 || Number(pkg.height_cm) > 0)
                                      ? `${pkg.length_cm}×${pkg.width_cm}×${pkg.height_cm} cm` : '—';
                                    const nivel = pkg.pobox_tarifa_nivel ? `N${pkg.pobox_tarifa_nivel}` : null;
                                    return (
                                      <TableRow key={pkg.id ?? pi} sx={{ '&:last-child td': { borderBottom: 0 } }}>
                                        <TableCell sx={{ py: 0.5, color: '#999', fontSize: '0.75rem' }}>{pi + 1}</TableCell>
                                        <TableCell sx={{ py: 0.5 }}>
                                          <Typography variant="body2" fontWeight="bold" sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}>{pkg.tracking_internal || '—'}</Typography>
                                        </TableCell>
                                        <TableCell align="center" sx={{ py: 0.5 }}>
                                          {nivel && <Chip label={nivel} size="small" sx={{ bgcolor: '#FEE2E2', color: '#B91C1C', fontWeight: 700, fontSize: '0.65rem', height: 18 }} />}
                                        </TableCell>
                                        <TableCell align="center" sx={{ py: 0.5, fontSize: '0.75rem' }}>{pkg.weight ? `${Number(pkg.weight).toFixed(1)} kg` : '—'}</TableCell>
                                        <TableCell align="center" sx={{ py: 0.5, fontSize: '0.75rem', color: '#555' }}>{dims}</TableCell>
                                      </TableRow>
                                    );
                                  }) : Array.isArray(order.trackings) && order.trackings.length > 0 ? order.trackings.map((t: string, ti: number) => (
                                    <TableRow key={ti} sx={{ '&:last-child td': { borderBottom: 0 } }}>
                                      <TableCell sx={{ py: 0.5, color: '#999', fontSize: '0.75rem' }}>{ti + 1}</TableCell>
                                      <TableCell colSpan={4} sx={{ py: 0.5 }}>
                                        <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}>{t}</Typography>
                                      </TableCell>
                                    </TableRow>
                                  )) : (
                                    <TableRow>
                                      <TableCell colSpan={5} sx={{ py: 1, color: '#999', fontSize: '0.75rem', textAlign: 'center' }}>Sin detalle de guías</TableCell>
                                    </TableRow>
                                  )}
                                </TableBody>
                              </Table>
                            </TableCell>
                          </TableRow>
                        )}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
              {!loadingPaymentOrders && paymentOrderTab === 'history' && paymentOrders.filter((o: any) => ['completed', 'paid'].includes(o.status)).length === 0 && (
                <Box sx={{ textAlign: 'center', py: 6 }}>
                  <Typography sx={{ fontSize: 50, mb: 1 }}>📋</Typography>
                  <Typography variant="h6" color="text.secondary" fontWeight="bold">Sin pagos completados</Typography>
                  <Typography variant="body2" color="text.secondary">Los pagos aprobados aparecerán aquí</Typography>
                </Box>
              )}
            </Box>
        </DialogContent>
        <DialogActions sx={{ p: 2, bgcolor: '#f5f5f5' }}>
          <Button onClick={() => setShowPendingPayments(false)}>
            {t('common.close')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* =============== DIALOG: CANCELAR ORDEN DE PAGO =============== */}
      <Dialog
        open={cancelOrderDialog.open}
        onClose={() => !cancelOrderLoading && setCancelOrderDialog({ open: false, orderId: null, reference: '' })}
        maxWidth="xs"
        fullWidth
        PaperProps={{ sx: { borderRadius: 3, overflow: 'hidden' } }}
      >
        <Box sx={{
          background: 'linear-gradient(135deg, #C62828 0%, #E53935 100%)',
          color: '#fff',
          px: 3,
          py: 2.5,
          display: 'flex',
          alignItems: 'center',
          gap: 1.5,
        }}>
          <Box sx={{
            bgcolor: 'rgba(255,255,255,0.2)',
            borderRadius: '50%',
            width: 44,
            height: 44,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 22,
          }}>🗑️</Box>
          <Box>
            <Typography variant="h6" fontWeight={800} sx={{ lineHeight: 1.2 }}>
              Cancelar Orden de Pago
            </Typography>
            <Typography variant="caption" sx={{ opacity: 0.9 }}>
              Esta acción no se puede deshacer
            </Typography>
          </Box>
        </Box>
        <Box sx={{ p: 3 }}>
          <Typography variant="body2" sx={{ mb: 2, color: '#444' }}>
            ¿Estás seguro que deseas cancelar la orden de pago?
          </Typography>
          {cancelOrderDialog.reference && (
            <Box sx={{
              bgcolor: '#FFF3E0',
              border: '1px solid #FFCC80',
              borderRadius: 2,
              px: 2,
              py: 1.5,
              mb: 2,
              display: 'flex',
              alignItems: 'center',
              gap: 1,
            }}>
              <Typography variant="caption" sx={{ color: '#666', fontWeight: 600 }}>Referencia:</Typography>
              <Typography variant="body2" fontWeight={800} sx={{ color: '#E65100', fontFamily: 'monospace' }}>
                {cancelOrderDialog.reference}
              </Typography>
            </Box>
          )}
          <Box sx={{
            bgcolor: '#E3F2FD',
            border: '1px solid #90CAF9',
            borderRadius: 2,
            px: 2,
            py: 1.5,
            display: 'flex',
            gap: 1,
            alignItems: 'flex-start',
          }}>
            <Box sx={{ fontSize: 18 }}>ℹ️</Box>
            <Typography variant="caption" sx={{ color: '#1565C0', lineHeight: 1.5 }}>
              Los paquetes incluidos en esta orden volverán a estar <strong>disponibles para pago</strong> y podrás generar una nueva orden cuando lo desees.
            </Typography>
          </Box>
        </Box>
        <Box sx={{ display: 'flex', gap: 1, px: 3, pb: 3 }}>
          <Button
            fullWidth
            variant="outlined"
            disabled={cancelOrderLoading}
            onClick={() => setCancelOrderDialog({ open: false, orderId: null, reference: '' })}
            sx={{
              color: '#666',
              borderColor: '#DDD',
              fontWeight: 700,
              py: 1.2,
              '&:hover': { borderColor: '#999', bgcolor: '#FAFAFA' },
            }}
          >
            No, mantener
          </Button>
          <Button
            fullWidth
            variant="contained"
            disabled={cancelOrderLoading}
            onClick={confirmCancelPaymentOrder}
            startIcon={cancelOrderLoading ? <CircularProgress size={16} sx={{ color: '#fff' }} /> : <DeleteIcon />}
            sx={{
              background: 'linear-gradient(135deg, #C62828 0%, #E53935 100%)',
              color: '#fff',
              fontWeight: 700,
              py: 1.2,
              boxShadow: '0 4px 12px rgba(198,40,40,0.3)',
              '&:hover': { background: 'linear-gradient(135deg, #B71C1C 0%, #D32F2F 100%)' },
            }}
          >
            {cancelOrderLoading ? 'Cancelando...' : 'Sí, cancelar'}
          </Button>
        </Box>
      </Dialog>

      {/* =============== DIALOG: SUBIR COMPROBANTE =============== */}
      <Dialog
        open={!!voucherDialog?.open}
        onClose={() => { setVoucherDialog(null); setVoucherOcr(null); }}
        maxWidth="sm"
        fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}
      >
        <DialogTitle sx={{ bgcolor: '#4CAF50', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>📎 Subir Comprobante de Pago</Box>
          <IconButton size="small" onClick={() => { setVoucherDialog(null); setVoucherOcr(null); }} sx={{ color: 'white' }}>
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ pt: 3 }}>
          {voucherDialog?.order && (
            <>
              {/* Order info */}
              <Paper sx={{ p: 2, mb: 2, bgcolor: '#f5f5f5', borderRadius: 2 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                  <Typography variant="caption" color="text.secondary">Referencia</Typography>
                  <Typography variant="h6" fontWeight="bold" color="#E65100">{voucherDialog.order.payment_reference}</Typography>
                </Box>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 1 }}>
                  <Box>
                    <Typography variant="caption" color="text.secondary">Total a pagar</Typography>
                    <Typography variant="h6" fontWeight="bold">{formatCurrency(voucherDialog.order.amount)}</Typography>
                  </Box>
                  <Box sx={{ textAlign: 'right' }}>
                    <Typography variant="caption" color="text.secondary">Acumulado</Typography>
                    <Typography variant="h6" fontWeight="bold" color={getVoucherTotal() >= Number(voucherDialog.order.amount) ? '#4CAF50' : '#FF6B00'}>
                      {formatCurrency(getVoucherTotal())}
                    </Typography>
                  </Box>
                </Box>
                {/* Progress bar */}
                <Box sx={{ height: 6, bgcolor: '#E0E0E0', borderRadius: 3 }}>
                  <Box sx={{ height: 6, bgcolor: getVoucherTotal() >= Number(voucherDialog.order.amount) ? '#4CAF50' : '#FF6B00', borderRadius: 3, width: `${Math.min(100, (getVoucherTotal() / Number(voucherDialog.order.amount)) * 100)}%`, transition: 'width 0.3s' }} />
                </Box>
              </Paper>

              {/* OCR result */}
              {voucherOcr && voucherOcr.status === 'pending_confirm' && (
                <Paper sx={{ p: 2, mb: 2, bgcolor: '#E8F5E9', border: '1px solid #A5D6A7', borderRadius: 2 }}>
                  <Typography fontWeight="bold" color="#2E7D32" gutterBottom>🔍 Monto detectado</Typography>
                  {voucherOcr.detected_amount > 0 ? (
                    <Typography variant="body2" sx={{ mb: 1 }}>
                      Detectamos: <strong>${Number(voucherOcr.detected_amount).toFixed(2)}</strong>
                    </Typography>
                  ) : (
                    <Typography variant="body2" color="warning.main" sx={{ mb: 1 }}>No pudimos detectar el monto automáticamente.</Typography>
                  )}
                  <Typography variant="caption" color="text.secondary">Ingresa el monto correcto del depósito:</Typography>
                  <TextField
                    fullWidth size="small" type="number"
                    value={voucherEditAmount}
                    onChange={(e) => setVoucherEditAmount(e.target.value)}
                    sx={{ my: 1, '& input': { textAlign: 'center', fontSize: 18, fontWeight: 'bold' } }}
                    placeholder="0.00"
                  />
                  <Button
                    fullWidth variant="contained"
                    sx={{ bgcolor: '#4CAF50', '&:hover': { bgcolor: '#388E3C' } }}
                    onClick={confirmVoucherWeb}
                    disabled={voucherConfirming || !voucherEditAmount}
                  >
                    {voucherConfirming ? <CircularProgress size={20} sx={{ color: 'white' }} /> : '✅ Confirmar monto'}
                  </Button>
                </Paper>
              )}

              {/* Voucher list */}
              {voucherList.length > 0 && (
                <Box sx={{ mb: 2 }}>
                  <Typography variant="subtitle2" fontWeight="bold" gutterBottom>Comprobantes subidos ({voucherList.length})</Typography>
                  {voucherList.map((v: any, idx: number) => (
                    <Paper key={v.id} sx={{ p: 1.5, mb: 1, display: 'flex', alignItems: 'center', gap: 1.5, bgcolor: '#fafafa' }}>
                      {v.file_url && (
                        <Box component="img" src={v.file_url} sx={{ width: 50, height: 50, borderRadius: 1, objectFit: 'cover' }} />
                      )}
                      <Box sx={{ flex: 1 }}>
                        <Typography variant="body2" fontWeight="bold">Comprobante #{idx + 1}</Typography>
                        <Typography variant="h6" fontWeight="bold" color="#2E7D32" sx={{ fontSize: 16 }}>
                          ${Number(v.declared_amount || v.detected_amount || 0).toFixed(2)}
                        </Typography>
                        <Typography variant="caption" color={v.status === 'approved' ? 'success.main' : v.status === 'rejected' ? 'error.main' : 'warning.main'}>
                          {v.status === 'pending_confirm' ? '⏳ Por confirmar' :
                           v.status === 'pending_review' ? '📋 En revisión' :
                           v.status === 'approved' ? '✅ Aprobado' : '❌ Rechazado'}
                        </Typography>
                      </Box>
                      {(v.status === 'pending_confirm' || v.status === 'pending_review') && (
                        <IconButton size="small" color="error" onClick={async () => {
                          await api.delete(`/payment/voucher/${v.id}`);
                          if (voucherDialog?.order) await loadVoucherList(voucherDialog.order.id);
                        }}>
                          <CloseIcon fontSize="small" />
                        </IconButton>
                      )}
                    </Paper>
                  ))}
                </Box>
              )}

              {/* Upload area */}
              {!voucherUploading && !voucherOcr && (
                <Paper
                  sx={{ p: 3, border: '2px dashed #CCC', borderRadius: 2, textAlign: 'center', cursor: 'pointer', '&:hover': { borderColor: '#4CAF50', bgcolor: '#f9fff9' } }}
                  onClick={() => document.getElementById('voucher-file-input')?.click()}
                >
                  <AddPhotoIcon sx={{ fontSize: 40, color: '#999', mb: 1 }} />
                  <Typography variant="body2" color="text.secondary">
                    Click para seleccionar imagen del comprobante
                  </Typography>
                  <Typography variant="caption" color="text.secondary">JPG, PNG o PDF (máx. 10MB)</Typography>
                  <input
                    id="voucher-file-input"
                    type="file"
                    accept="image/*,.pdf"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) handleVoucherUpload(file);
                      e.target.value = '';
                    }}
                  />
                </Paper>
              )}

              {voucherUploading && (
                <Box sx={{ textAlign: 'center', py: 3 }}>
                  <CircularProgress size={40} sx={{ color: ORANGE }} />
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Analizando comprobante...</Typography>
                </Box>
              )}

              {/* Complete button */}
              {canCompleteVoucher() && (
                <Button
                  fullWidth variant="contained" size="large"
                  sx={{ mt: 2, bgcolor: '#4CAF50', '&:hover': { bgcolor: '#388E3C' }, fontWeight: 'bold', fontSize: 16 }}
                  onClick={completeVoucherPayment}
                  disabled={voucherCompleting}
                >
                  {voucherCompleting ? <CircularProgress size={24} sx={{ color: 'white' }} /> : '🚀 Enviar comprobantes'}
                </Button>
              )}

              {getVoucherTotal() > 0 && getVoucherTotal() < Number(voucherDialog.order.amount) && (
                <Typography variant="body2" color="warning.main" sx={{ textAlign: 'center', mt: 1 }}>
                  Falta: {formatCurrency(Number(voucherDialog.order.amount) - getVoucherTotal())}
                </Typography>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Bottom Navigation - Mobile Only */}
      {isMobile && (
        <Paper 
          sx={{ 
            position: 'fixed', 
            bottom: 0, 
            left: 0, 
            right: 0, 
            zIndex: 1200,
            borderRadius: '16px 16px 0 0',
            boxShadow: '0 -4px 20px rgba(0,0,0,0.1)',
          }} 
          elevation={3}
        >
          <BottomNavigation
            value={(() => {
              // Mapear activeTab a índice de BottomNav
              // activeTab: 0=Envíos, 1=Cotizador, 2=MiCuenta, 3=Facturas, 4=Direcciones
              // BottomNav: 0=Envíos, 1=Pagos, 2=Cotizar, 3=Direcciones, 4=Facturas, 5=Cuenta
              const reverseMapping: {[key: number]: number} = {
                0: 0,  // Envíos → Envíos
                1: 2,  // Cotizador → Cotizar
                2: 5,  // Mi Cuenta → Cuenta
                3: 4,  // Facturas → Facturas
                4: 3,  // Direcciones → Direcciones
                7: 6,  // Mis Tickets → Tickets
                8: 1,  // Pago a Proveedores → Pagos
              };
              return reverseMapping[activeTab] ?? 0;
            })()}
            onChange={(_, newValue) => {
              // newValue 1 es "Pago a proveedores" - redirigir a x-pay.direct
              if (newValue === 1) {
                if (!advisorInfo) {
                  alert('X-Pay está disponible solo para clientes con asesor asignado.');
                  return;
                }
                if (!paymentsEnabled) {
                  alert('Función temporalmente no disponible');
                  return;
                }
                const token = localStorage.getItem('token');
                const url = new URL('https://x-pay.direct');
                if (token) url.searchParams.set('token', token);
                window.location.href = url.toString();
                return;
              }
              // Mapear índices: 0=envíos, 2=cotizador, 3=direcciones, 4=facturas, 5=cuenta
              const tabMapping: {[key: number]: number} = {
                0: 0,  // Mis Envíos
                2: 1,  // Cotizador
                3: 4,  // Direcciones de Envío
                4: 3,  // Facturas
                5: 2,  // Mi Cuenta
                6: 7,  // Mis Tickets
              };
              setActiveTab(tabMapping[newValue] ?? 0);
            }}
            showLabels
            sx={{
              height: 64,
              '& .MuiBottomNavigationAction-root': {
                minWidth: 'auto',
                px: 0.5,
                py: 0.5,
                '&.Mui-selected': {
                  color: ORANGE,
                },
              },
              '& .MuiBottomNavigationAction-label': {
                fontSize: '0.55rem',
                mt: 0.25,
                '&.Mui-selected': {
                  fontSize: '0.6rem',
                },
              },
            }}
          >
            <BottomNavigationAction label="Envíos" icon={<ShippingIcon sx={{ fontSize: 22 }} />} />
            <BottomNavigationAction label="X-Pay" icon={<PaymentsIcon sx={{ fontSize: 22 }} />} disabled={!advisorInfo} />
            <BottomNavigationAction label="Cotizar" icon={<CalculateIcon sx={{ fontSize: 22 }} />} />
            <BottomNavigationAction label="Direcciones" icon={<HomeIcon sx={{ fontSize: 22 }} />} />
            <BottomNavigationAction label="Facturas" icon={<ReceiptIcon sx={{ fontSize: 22 }} />} />
            <BottomNavigationAction label="Cuenta" icon={<PersonIcon sx={{ fontSize: 22 }} />} />
            <BottomNavigationAction label="Tickets" icon={<TicketIcon sx={{ fontSize: 22 }} />} />
          </BottomNavigation>
        </Paper>
      )}

      {/* Dialog: Solicitar Cotización Formal */}
      <Dialog open={formalQuoteOpen} onClose={() => !formalQuoteSubmitting && setFormalQuoteOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>📝 Solicitar Cotización Formal</DialogTitle>
        <DialogContent dividers>
          <Alert severity="info" sx={{ mb: 2 }}>
            Adjunta fotos del producto y el <b>packing list</b> (lista de empaque con cantidad de cajas, dimensiones, peso, contenido y valor por caja en formato PDF o Excel). Tu solicitud se enviará <b>directo a tu asesor</b> si tienes uno asignado, o a Servicio a Cliente para que un asesor responda.
          </Alert>

          <Typography variant="subtitle2" sx={{ mt: 1, mb: 0.5 }}>📷 Fotos del producto (1 o más)</Typography>
          <Button
            variant="outlined"
            component="label"
            fullWidth
            sx={{ mb: 1 }}
            disabled={formalQuoteSubmitting}
          >
            Seleccionar fotos
            <input
              hidden
              type="file"
              accept="image/*"
              multiple
              onChange={(e) => {
                const files = Array.from(e.target.files || []);
                setFormalQuotePhotos(prev => [...prev, ...files].slice(0, 10));
                e.target.value = '';
              }}
            />
          </Button>
          {formalQuotePhotos.length > 0 && (
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mb: 2 }}>
              {formalQuotePhotos.map((f, idx) => (
                <Chip
                  key={idx}
                  label={f.name.length > 20 ? f.name.substring(0, 17) + '...' : f.name}
                  size="small"
                  onDelete={() => setFormalQuotePhotos(prev => prev.filter((_, i) => i !== idx))}
                />
              ))}
            </Box>
          )}

          <Typography variant="subtitle2" sx={{ mt: 2, mb: 0.5 }}>📄 Packing List (PDF o Excel)</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
            Documento con la lista detallada de la mercancía: número de cajas/bultos, dimensiones, peso, descripción y valor declarado de cada uno.
          </Typography>
          <Button
            variant="outlined"
            component="label"
            fullWidth
            sx={{ mb: 1 }}
            disabled={formalQuoteSubmitting}
          >
            {formalQuotePackingList ? `✅ ${formalQuotePackingList.name}` : 'Seleccionar packing list'}
            <input
              hidden
              type="file"
              accept=".pdf,.xls,.xlsx,.csv,application/pdf,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
              onChange={(e) => {
                const f = e.target.files?.[0] || null;
                setFormalQuotePackingList(f);
                e.target.value = '';
              }}
            />
          </Button>

          <TextField
            fullWidth
            label="Descripción del producto"
            multiline
            rows={2}
            value={formalQuoteDesc}
            onChange={(e) => setFormalQuoteDesc(e.target.value)}
            sx={{ mt: 2 }}
            disabled={formalQuoteSubmitting}
            placeholder="Ej. 50 cajas de calzado deportivo"
          />
          <TextField
            fullWidth
            label="Observaciones (opcional)"
            multiline
            rows={2}
            value={formalQuoteNotes}
            onChange={(e) => setFormalQuoteNotes(e.target.value)}
            sx={{ mt: 2 }}
            disabled={formalQuoteSubmitting}
            placeholder="Notas adicionales para tu asesor"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setFormalQuoteOpen(false)} disabled={formalQuoteSubmitting}>Cancelar</Button>
          <Button
            variant="contained"
            color="success"
            onClick={handleSubmitFormalQuote}
            disabled={formalQuoteSubmitting || formalQuotePhotos.length === 0 || !formalQuotePackingList}
            startIcon={formalQuoteSubmitting ? <CircularProgress size={16} color="inherit" /> : null}
          >
            {formalQuoteSubmitting ? 'Enviando...' : 'Enviar solicitud'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Lightbox foto paquete */}
      <Dialog open={!!photoPreviewUrl} onClose={() => setPhotoPreviewUrl(null)} maxWidth="md" fullWidth>
        <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', py: 1.5, px: 2 }}>
          <Typography variant="subtitle1" fontWeight="bold">📷 Foto del paquete</Typography>
          <IconButton onClick={() => setPhotoPreviewUrl(null)} size="small"><CloseIcon /></IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 1, textAlign: 'center', bgcolor: '#000' }}>
          {photoPreviewUrl && (
            <Box
              component="img"
              src={photoPreviewUrl}
              alt="Foto del paquete"
              sx={{ maxWidth: '100%', maxHeight: '75vh', objectFit: 'contain', borderRadius: 1 }}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* Footer corporativo: privacidad, contacto, redes sociales.
          En mobile dejamos un margen extra abajo para que la BottomNavigation
          no tape el último renglón del footer. */}
      <Box sx={{ mt: { xs: 4, md: 0 }, mx: { xs: -1.5, md: -4 }, mb: isMobile ? -10 : -4, pb: isMobile ? 10 : 0 }}>
        <CorporateFooter />
      </Box>
    </Box>
  );
}
