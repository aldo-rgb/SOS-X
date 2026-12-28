import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { ensureDesktopNotificationPermission, showDesktopNotification } from './utils/desktopNotifications';
import {
  Box,
  Drawer,
  AppBar,
  Toolbar,
  List,
  Typography,
  Divider,
  IconButton,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  CssBaseline,
  ThemeProvider,
  createTheme,
  Paper,
  Avatar,
  Menu,
  MenuItem,
  Tooltip,
  Collapse,
  Badge,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Checkbox,
  TextField,
  Alert,
  CircularProgress,
  InputAdornment,
} from '@mui/material';
import MenuIcon from '@mui/icons-material/Menu';
import TaskAltIcon from '@mui/icons-material/TaskAlt';
import MenuOpenIcon from '@mui/icons-material/MenuOpen';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import DashboardIcon from '@mui/icons-material/Dashboard';
import ArchiveIcon from '@mui/icons-material/Archive';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import PeopleIcon from '@mui/icons-material/People';
import AssignmentTurnedInIcon from '@mui/icons-material/AssignmentTurnedIn';
import ChecklistIcon from '@mui/icons-material/Checklist';
import CalendarMonthIcon from '@mui/icons-material/CalendarMonth';
// StoreIcon, AssessmentIcon, InventoryIcon removidos - secciones eliminadas del sidebar
import SettingsIcon from '@mui/icons-material/Settings';
import LogoutIcon from '@mui/icons-material/Logout';
import LanguageIcon from '@mui/icons-material/Language';
import MonetizationOnIcon from '@mui/icons-material/MonetizationOn';
// VerifiedUserIcon removido - Verificaciones ahora en Paneles > Admin
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import ReportProblemIcon from '@mui/icons-material/ReportProblem';
import ManageSearchIcon from '@mui/icons-material/ManageSearch';
import MenuBookIcon from '@mui/icons-material/MenuBook';
// PaymentsIcon removido - Pago Proveedores ahora en Paneles > Admin
import LoginPage from './pages/LoginPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import AssetDetailPage from './pages/AssetDetailPage';
import PublicTrackingPage from './pages/PublicTrackingPage';
import ClientsPage from './pages/ClientsPage';
import TareasPage from './pages/TareasPage';
import MisTareasPage from './pages/MisTareasPage';
import CalendarioPage from './pages/CalendarioPage';
import CajitoFab from './components/CajitoFab';
// QuotesPage removido - ahora se accede desde PanelsHubPage > Nacional México
// ConsolidationsPage removido - ahora se accede desde PanelsHubPage > PO Box USA > Salida
import CommissionsPage from './pages/CommissionsPage';
import PermissionsPage from './pages/PermissionsPage';
// VerificationsPage removido - ahora se accede desde PanelsHubPage > Paneles Admin
import FiscalPage from './pages/FiscalPage';
// SupplierPaymentsPage removido - ahora se accede desde PanelsHubPage > Paneles Admin
import SettingsPage from './pages/SettingsPage';
// PricingPage removido - tarifas se manejarán por cada tipo de servicio desde Panel de Admin
// WarrantiesPage removido - ahora se accede desde AdminHubPage > Paneles Administrativos
// PanelsHubPage removido - ahora todo se accede desde el sidebar con submenús
// ServiceTypesPage - ahora oculto del sidebar
// SupportBoardPage, UnifiedLeadsPage, CRMClientsPage - ahora en CustomerServiceHubPage
import SalesReportPage from './pages/SalesReportPage';
import CustomerServiceHubPage from './pages/CustomerServiceHubPage';
// SellIcon removido - tarifas ya no está en sidebar
// SecurityIcon removido - warranties ahora está en AdminHubPage
// WhatshotIcon, HeadsetMicIcon, PersonSearchIcon - ahora en CustomerServiceHubPage
// CategoryIcon removido - tipo de servicio oculto
// SupportAgentIcon removido - no se usa
import DashboardCustomizeIcon from '@mui/icons-material/DashboardCustomize';
import BarChartIcon from '@mui/icons-material/BarChart';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import BuildIcon from '@mui/icons-material/Build';
import InventoryIcon from '@mui/icons-material/Inventory';
import HeadsetMicIcon from '@mui/icons-material/HeadsetMic';
import LocalAtmIcon from '@mui/icons-material/LocalAtm';
import AdminHubPage from './pages/AdminHubPage';
import CajaChicaPage from './pages/CajaChicaPage';
import PettyCashHubPage from './pages/PettyCashHubPage';
import FinanceDashboardPage from './pages/FinanceDashboardPage';
import TesoreriaSucursalPage from './pages/TesoreriaSucursalPage';
import WarehouseHubPage from './pages/WarehouseHubPage';
import AccountingHubPage from './pages/AccountingHubPage';
import CobroExcepcionesPage from './pages/CobroExcepcionesPage';
import ImpactoErroresPage from './pages/ImpactoErroresPage';
import GuiasCompensadasPage from './pages/GuiasCompensadasPage';
import VolunteerActivismIcon from '@mui/icons-material/VolunteerActivism';
import PaymentOrdersHistoryPage from './pages/PaymentOrdersHistoryPage';
import ReglasCobroPage from './pages/ReglasCobroPage';
import SecurityIcon from '@mui/icons-material/Security';
import NotificationsIcon from '@mui/icons-material/Notifications';
import DescriptionIcon from '@mui/icons-material/Description';
import LegalDocumentsPage from './pages/LegalDocumentsPage';
// Dashboards específicos por rol
import DashboardBranchManager from './pages/DashboardBranchManager';
import DashboardCustomerService from './pages/DashboardCustomerService';
import DashboardCounterStaff from './pages/DashboardCounterStaff';
import DashboardOperations from './pages/DashboardOperations';
import DashboardClient from './pages/DashboardClient';
import DashboardAdvisor from './pages/DashboardAdvisor';
import DashboardAccountant from './pages/DashboardAccountant';
import ExternalProviderPage from './pages/ExternalProviderPage';
import ProfileClient from './pages/ProfileClient';
import ClientTicketsPage from './pages/ClientTicketsPage';
import MyProfilePage from './pages/MyProfilePage';
import DownloadPage from './pages/DownloadPage';
import PersonIcon from '@mui/icons-material/Person';
import ConfirmationNumberIcon from '@mui/icons-material/ConfirmationNumber';

const drawerWidth = 280;

// 🎨 ENTREGAX: Sistema de Diseño Corporativo
// Paleta basada en el logo: Naranja Energético + Negro Corporativo
const theme = createTheme({
  palette: {
    primary: { 
      main: '#F05A28',      // 🟠 Action Orange - El héroe del logo
      light: '#FF7043',
      dark: '#C1272D',      // Rojo profundo para degradados
      contrastText: '#FFFFFF',
    },
    secondary: { 
      main: '#111111',      // ⬛ Deep Tech Black
      light: '#1F2937',
      contrastText: '#FFFFFF',
    },
    success: { 
      main: '#10B981',      // 🟢 Verde Esmeralda - Entregado
      light: '#D1FAE5',
      contrastText: '#FFFFFF',
    },
    warning: { 
      main: '#F05A28',      // 🟠 En Tránsito usa nuestro naranja
      light: '#FEF3C7',
    },
    error: { 
      main: '#EF4444',      // 🔴 Alerta/Pago Pendiente
      light: '#FEE2E2',
    },
    background: { 
      default: '#F4F6F8',   // Canvas - Gris casi blanco
      paper: '#FFFFFF',     // Blanco puro para tarjetas
    },
    text: {
      primary: '#111827',   // Gris muy oscuro para lectura
      secondary: '#6B7280', // Gris suave para subtítulos
    },
  },
  typography: {
    fontFamily: '"Inter", "Roboto", "Helvetica", "Arial", sans-serif',
    h4: { fontWeight: 700, letterSpacing: -0.5 },
    h5: { fontWeight: 600, letterSpacing: -0.3 },
    h6: { fontWeight: 600 },
    body1: { fontSize: '0.95rem' },
    body2: { fontSize: '0.875rem' },
    button: {
      textTransform: 'none',
      fontWeight: 700,
    },
  },
  shape: {
    borderRadius: 8, // Bordes modernos
  },
  components: {
    MuiPaper: {
      styleOverrides: {
        root: {
          boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)',
        },
      },
    },
    MuiButton: {
      styleOverrides: {
        root: {
          textTransform: 'none',
          fontWeight: 700,
          padding: '12px 24px',
          borderRadius: 8,
        },
        containedPrimary: {
          background: 'linear-gradient(90deg, #C1272D 0%, #F05A28 100%)',
          '&:hover': {
            background: 'linear-gradient(90deg, #A01F25 0%, #D94A20 100%)',
          },
        },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        head: {
          fontWeight: 600,
          backgroundColor: '#111111',
          color: '#FFFFFF',
          fontSize: '0.75rem',
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
        },
      },
    },
  },
});

// Menu items with translation keys
const menuItemsConfig: Array<{
  key: string;
  icon: React.ReactElement;
  subItems?: Array<{ key: string; icon: React.ReactElement }>;
}> = [
  { key: 'dashboard', icon: <DashboardIcon /> },
  { key: 'calendar', icon: <CalendarMonthIcon /> }, // Calendario - todos los empleados
  { key: 'myTasks', icon: <ChecklistIcon /> }, // Mis Tareas - todos los empleados
  { key: 'tasks', icon: <AssignmentTurnedInIcon /> }, // Tareas - super_admin/admin/director
  { key: 'salesReport', icon: <BarChartIcon /> }, // CRM - Reportes de Ventas
  { key: 'clients', icon: <PeopleIcon /> },
  { 
    key: 'panels', 
    icon: <DashboardCustomizeIcon />, 
    subItems: [
      { key: 'panelsAdmin', icon: <BuildIcon /> },         // Herramientas Administrativas
      { key: 'accounting', icon: <ReceiptLongIcon /> },     // Portal Contable multi-empresa
      { key: 'panelsOperations', icon: <InventoryIcon /> }, // Herramientas de Operación
      { key: 'panelsService', icon: <HeadsetMicIcon /> },   // Servicio a Cliente
      // { key: 'tesoreriaSucursal', icon: <AccountBalanceWalletIcon /> }, // Tesorería Sucursal - OCULTO
      // referidosAdmin movido a CustomerServiceHubPage (Centro de Soporte)
    ]
  },
  {
    key: 'cajaChicaGroup',
    icon: <LocalAtmIcon />,
    subItems: [
      { key: 'cajaChica', icon: <LocalAtmIcon /> },        // Caja CC (Control Cobros)
      { key: 'pettyCash', icon: <LocalAtmIcon /> },         // Caja Chica Sucursales
      { key: 'cobranza', icon: <ReceiptLongIcon /> },         // Dashboard de Cobranza
    ]
  },
  { key: 'reglasCobro', icon: <MenuBookIcon /> }, // Reglas de cobro (1247)
  { key: 'ordenesHistorial', icon: <ManageSearchIcon /> }, // Consulta de órdenes/cotizaciones (1241)
  { key: 'cobroExcepciones', icon: <ReportProblemIcon /> }, // Excepciones de cobro (1242)
  { key: 'impactoErrores', icon: <MonetizationOnIcon /> }, // Impacto de errores por familia (1248)
  { key: 'guiasCompensadas', icon: <VolunteerActivismIcon /> }, // Guías compensadas (1282)
  { key: 'commissions', icon: <MonetizationOnIcon /> },
  { key: 'permissions', icon: <SecurityIcon /> },
  { key: 'legalDocs', icon: <DescriptionIcon /> }, // Documentos Legales - super_admin y abogado
  { key: 'fiscal', icon: <ReceiptLongIcon /> },
  { key: 'systemSettings', icon: <SettingsIcon /> }, // Solo super_admin — toggles X-Pay/EntregaX y tipos de servicio
];

interface User {
  id: number;
  full_name: string;
  email: string;
  box_id: string;
  role: string;
  created_at?: string;
}

interface AuthUser {
  id: number;
  name: string;
  email: string;
  boxId: string;
  role: string;
  isVerified?: boolean;
  verificationStatus?: string;
}

const API_URL = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : 'http://localhost:3001/api';
const XPAY_HOSTS = new Set(['x-pay.direct', 'www.x-pay.direct']);

function App() {
  const { t, i18n } = useTranslation();
  const isXPayHost = typeof window !== 'undefined' && XPAY_HOSTS.has(window.location.hostname);
  const isLocalXPayPreview = typeof window !== 'undefined'
    && ['localhost', '127.0.0.1'].includes(window.location.hostname)
    && new URLSearchParams(window.location.search).get('xpay') === '1';
  const isXPayContext = isXPayHost || isLocalXPayPreview;
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [desktopOpen, setDesktopOpen] = useState<boolean>(() => {
    try { return localStorage.getItem('sidebarOpen') !== '0'; } catch { return true; }
  });
  useEffect(() => {
    try { localStorage.setItem('sidebarOpen', desktopOpen ? '1' : '0'); } catch {}
  }, [desktopOpen]);
  // Para asesores: cerrar sidebar por defecto al iniciar sesión (una vez por sesión)
  const advisorSidebarInitRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isAuthenticated || !currentUser) return;
    const role = currentUser.role;
    if (role !== 'advisor' && role !== 'sub_advisor') return;
    const userKey = String(currentUser.id ?? currentUser.email ?? 'unknown');
    if (advisorSidebarInitRef.current === userKey) return;
    advisorSidebarInitRef.current = userKey;
    try {
      const sessionKey = `sidebarInit:${userKey}`;
      if (sessionStorage.getItem(sessionKey) === '1') return;
      sessionStorage.setItem(sessionKey, '1');
    } catch { /* ignore */ }
    setDesktopOpen(false);
  }, [isAuthenticated, currentUser]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [selectedSubIndex, setSelectedSubIndex] = useState<number | null>(null); // Para submenús
  const [panelsExpanded, setPanelsExpanded] = useState(false); // Estado del submenú expandido
  const [csHubPendingView, setCsHubPendingView] = useState<'hub' | 'leads' | 'clients' | 'support' | 'cartera' | 'delayed' | 'assign_client' | 'cargos_validar' | null>(null);
  const [cajaChicaExpanded, setCajaChicaExpanded] = useState(false); // Estado del submenú Caja Chica
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const [langAnchorEl, setLangAnchorEl] = useState<null | HTMLElement>(null);
  const [showClientProfile, setShowClientProfile] = useState(false);
  const [showClientTickets, setShowClientTickets] = useState(false);
  const [showMyProfile, setShowMyProfile] = useState(false);
  const [notifAnchorEl, setNotifAnchorEl] = useState<null | HTMLElement>(null);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  // Tareas que YO asigné y ya terminó el responsable: esperan MI confirmación.
  // Es estado, no notificación: no se "marca como leído" ni se archiva, vive
  // mientras la tarea siga parada. El aviso in-app se perdía entre decenas de
  // notificaciones de tickets y la tarea se quedaba días sin cerrar.
  const [porConfirmar, setPorConfirmar] = useState<any[]>([]);
  const [porConfirmarAnchor, setPorConfirmarAnchor] = useState<null | HTMLElement>(null);
  // Capa A: banner nativo de escritorio por notificaciones nuevas (pestaña abierta).
  const desktopSeenIds = useRef<Set<number>>(new Set());
  const desktopInit = useRef(false);
  const [notifModalOpen, setNotifModalOpen] = useState(false);
  const [selectedNotifIds, setSelectedNotifIds] = useState<Set<number>>(new Set());
  const [userPanelPermissions, setUserPanelPermissions] = useState<Record<string, boolean>>({});
  const [forcePwdOpen, setForcePwdOpen] = useState(false);
  const [forcePwdNew, setForcePwdNew] = useState('');
  const [forcePwdConfirm, setForcePwdConfirm] = useState('');
  const [forcePwdLoading, setForcePwdLoading] = useState(false);
  const [forcePwdError, setForcePwdError] = useState('');
  const [showForcePwdNew, setShowForcePwdNew] = useState(false);
  const [showForcePwdConfirm, setShowForcePwdConfirm] = useState(false);
  const [permissionsLoaded, setPermissionsLoaded] = useState(false);
  const [authResolved, setAuthResolved] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (isXPayContext) {
      document.title = 'X-Pay';
      let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
      if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        link.type = 'image/png';
        document.head.appendChild(link);
      }
      link.href = '/favicon-xpay.png';
    }
  }, [isXPayContext]);

  const isSuperAdmin = currentUser?.role === 'super_admin';

  // Cargar notificaciones para clientes
  useEffect(() => {
    const loadNotifications = async () => {
      if (!isAuthenticated || !currentUser) return;
      
      const token = localStorage.getItem('token');
      try {
        const res = await fetch(`${API_URL}/notifications?limit=50`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json();
          let loadedNotifications = data.notifications || [];
          let loadedUnread = data.unreadCount || 0;
          
          // Agregar notificación de verificación pendiente si no está verificado (solo clientes)
          if (currentUser.role === 'client' && !currentUser.isVerified) {
            const isPendingReview = currentUser.verificationStatus === 'pending_review';
            const verificationNotif = {
              id: -1, // ID especial para no confundir con reales
              title: isPendingReview ? 'Verificación en revisión' : 'Verificación pendiente',
              message: isPendingReview 
                ? 'Tu perfil está siendo revisado por nuestro equipo. Te notificaremos cuando sea aprobado.'
                : 'Completa tu verificación de identidad para poder recibir paquetes y realizar envíos.',
              icon: isPendingReview ? 'clock-outline' : 'alert-circle',
              is_read: false,
              created_at: new Date().toISOString(),
              type: 'VERIFICATION_PENDING'
            };
            // Agregar al inicio de notificaciones
            loadedNotifications = [verificationNotif, ...loadedNotifications];
            loadedUnread += 1;
          }
          
          setNotifications(loadedNotifications);
          setUnreadCount(loadedUnread);

          // ─── Capa A: banner nativo de escritorio por notificaciones NUEVAS ───
          try {
            const withId = (loadedNotifications as any[]).filter(n => typeof n.id === 'number' && n.id > 0);
            if (!desktopInit.current) {
              // Primera carga: solo marcar como vistas (no notificar lo ya existente).
              withId.forEach(n => desktopSeenIds.current.add(n.id));
              desktopInit.current = true;
            } else {
              const nuevas = withId.filter(n => !desktopSeenIds.current.has(n.id) && !n.is_read);
              for (const n of nuevas) {
                desktopSeenIds.current.add(n.id);
                showDesktopNotification({ title: n.title || 'EntregaX', body: n.message || '', tag: `notif-${n.id}` });
              }
              // marcar también las ya-leídas nuevas para no re-notificar
              withId.forEach(n => desktopSeenIds.current.add(n.id));
            }
          } catch { /* noop */ }
        }
      } catch (error) {
        console.error('Error cargando notificaciones:', error);
      }
    };

    // Pedir permiso de notificaciones de escritorio al autenticar.
    ensureDesktopNotificationPermission();
    loadNotifications();
    // Recargar cada 30 segundos (más ágil para los banners de escritorio).
    const interval = setInterval(loadNotifications, 30000);
    return () => clearInterval(interval);
  }, [isAuthenticated, currentUser]);

  // Tareas por confirmar. Se consulta aparte de las notificaciones porque es
  // estado vivo de la tarea, no un aviso: si la persona no la confirma, el
  // indicador sigue ahí mañana.
  useEffect(() => {
    if (!isAuthenticated || !currentUser) return;
    const cargar = async () => {
      const token = localStorage.getItem('token');
      try {
        const res = await fetch(`${API_URL}/tasks/awaiting-confirmation`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json();
          setPorConfirmar(Array.isArray(data.tasks) ? data.tasks : []);
        }
      } catch { /* si falla, simplemente no se pinta el indicador */ }
    };
    cargar();
    const iv = setInterval(cargar, 60000);
    return () => clearInterval(iv);
  }, [isAuthenticated, currentUser]);

  // Abre Mis Tareas y despliega el detalle de una tarea concreta.
  const abrirTarea = (taskId: number) => {
    setPorConfirmarAnchor(null);
    const idx = menuItems.findIndex(i => i.key === 'myTasks');
    if (idx < 0) return;
    setSelectedIndex(idx);
    setSelectedSubIndex(null);
    localStorage.setItem('pending_open_task_id', String(taskId));
    window.dispatchEvent(new CustomEvent('open-task-detail', { detail: { taskId: Number(taskId) } }));
  };

  // "hace 3 días" / "hace 5 h" a partir de cuándo quedó en espera.
  const esperandoDesde = (iso: string | null): string => {
    if (!iso) return '';
    const h = (Date.now() - new Date(iso).getTime()) / 3600000;
    if (h < 1) return 'hace unos minutos';
    if (h < 24) return `hace ${Math.round(h)} h`;
    const d = Math.floor(h / 24);
    return `hace ${d} día${d === 1 ? '' : 's'}`;
  };

  // Permitir que DashboardClient solicite abrir el perfil (para iniciar verificación)
  useEffect(() => {
    const openProfileHandler = () => {
      setShowClientProfile(true);
      setShowClientTickets(false);
    };
    window.addEventListener('open-client-profile', openProfileHandler);
    return () => window.removeEventListener('open-client-profile', openProfileHandler);
  }, []);

  // Función para marcar notificación como leída
  const markNotificationAsRead = async (notifId: number) => {
    const token = localStorage.getItem('token');
    try {
      await fetch(`${API_URL}/notifications/${notifId}/read`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
      });
      // Actualizar estado local
      setNotifications(prev => prev.map(n => n.id === notifId ? { ...n, is_read: true } : n));
      setUnreadCount(prev => Math.max(0, prev - 1));
    } catch (error) {
      console.error('Error marcando notificación como leída:', error);
    }
  };

  // Función para marcar todas como leídas
  const markAllNotificationsAsRead = async () => {
    const token = localStorage.getItem('token');
    try {
      await fetch(`${API_URL}/notifications/read-all`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
      });
      // Actualizar estado local
      setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
      setUnreadCount(0);
    } catch (error) {
      console.error('Error marcando todas como leídas:', error);
    }
  };

  // Archivar notificación individual
  const archiveNotification = async (notifId: number) => {
    if (notifId < 0) {
      // Notificación virtual (verificación pendiente): solo ocultar localmente
      setNotifications(prev => prev.filter(n => n.id !== notifId));
      setUnreadCount(prev => Math.max(0, prev - 1));
      return;
    }
    const token = localStorage.getItem('token');
    try {
      await fetch(`${API_URL}/notifications/${notifId}/archive`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
      });
      setNotifications(prev => {
        const target = prev.find(n => n.id === notifId);
        if (target && !target.is_read) {
          setUnreadCount(c => Math.max(0, c - 1));
        }
        return prev.filter(n => n.id !== notifId);
      });
      setSelectedNotifIds(prev => {
        const next = new Set(prev);
        next.delete(notifId);
        return next;
      });
    } catch (error) {
      console.error('Error archivando notificación:', error);
    }
  };

  // Archivar todas
  const archiveAllNotifications = async () => {
    const token = localStorage.getItem('token');
    try {
      await fetch(`${API_URL}/notifications/archive-all`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
      });
      // Mantener solo notificaciones virtuales (id < 0)
      setNotifications(prev => prev.filter(n => n.id < 0));
      setUnreadCount(() => {
        // Recalcular: contar virtuales no leídas
        return 0; // Se recargará en el próximo poll
      });
      setSelectedNotifIds(new Set());
    } catch (error) {
      console.error('Error archivando todas:', error);
    }
  };

  // Archivar las seleccionadas
  const archiveSelectedNotifications = async () => {
    const ids = Array.from(selectedNotifIds).filter(id => id > 0);
    if (ids.length === 0) {
      setSelectedNotifIds(new Set());
      return;
    }
    const token = localStorage.getItem('token');
    try {
      await fetch(`${API_URL}/notifications/archive-bulk`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ids }),
      });
      setNotifications(prev => {
        const removed = prev.filter(n => ids.includes(n.id));
        const unreadRemoved = removed.filter(n => !n.is_read).length;
        if (unreadRemoved > 0) {
          setUnreadCount(c => Math.max(0, c - unreadRemoved));
        }
        return prev.filter(n => !ids.includes(n.id));
      });
      setSelectedNotifIds(new Set());
    } catch (error) {
      console.error('Error archivando seleccionadas:', error);
    }
  };

  const toggleNotifSelection = (id: number) => {
    setSelectedNotifIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllNotifs = () => {
    const archivableIds = notifications.filter(n => n.id > 0).map(n => n.id as number);
    setSelectedNotifIds(prev => {
      if (prev.size === archivableIds.length && archivableIds.length > 0) {
        return new Set();
      }
      return new Set(archivableIds);
    });
  };

  // Navegar al action_url de una notificación (para panel admin index-based)
  const handleNotificationNavigate = (actionUrl: string) => {
    if (!actionUrl) return;
    // Despachar evento para que las páginas/App escuchen y enruten
    window.dispatchEvent(new CustomEvent('notification-navigate', { detail: { url: actionUrl } }));
    // Mapeo básico de rutas comunes para el panel admin (index-based)
    // Las páginas que requieran apertura específica pueden escuchar el evento.
    try {
      // Si el url empieza con http(s)://, abrir en pestaña nueva
      if (/^https?:\/\//.test(actionUrl)) {
        window.open(actionUrl, '_blank');
      }
    } catch (e) {
      console.warn('Error procesando action_url:', e);
    }
  };

  const handleNotificationClick = (notif: any) => {
    if (notif.id > 0 && !notif.is_read) markNotificationAsRead(notif.id);
    setNotifAnchorEl(null);
    setNotifModalOpen(false);

    // Client verification pending (existing behavior)
    if (notif.type === 'VERIFICATION_PENDING') {
      setShowClientProfile(true);
      return;
    }

    const titleLower = (notif.title || '').toLowerCase();

    // Employee/client verification pending → navigate to verifications
    if (notif.action_url === '/admin/verifications' || titleLower.includes('pendiente de verifi')) {
      window.dispatchEvent(new CustomEvent('branch-manager-quick-nav', { detail: { action: 'verifications' } }));
      return;
    }

    // Repartidor bloqueado → navigate to HR section with driver detail
    if (titleLower.includes('repartidor bloqueado') || titleLower.includes('bloqueado')) {
      const driverId = notif.data?.driverId;
      window.dispatchEvent(new CustomEvent('branch-manager-quick-nav', { detail: { action: 'open_hr', employeeId: driverId } }));
      return;
    }

    // Alertas de flotilla → abrir Gestión de Flotilla (pestaña Alertas)
    if (titleLower.includes('flotilla') || titleLower.includes('flotil ')) {
      window.dispatchEvent(new CustomEvent('branch-manager-quick-nav', { detail: { action: 'open_fleet' } }));
      return;
    }

    // Notificaciones de TAREA (comentario, nueva tarea asignada, mención,
    // involucrado, meta) → ir a Mis Tareas y abrir el detalle de esa tarea.
    const taskId = notif.data?.task_id ?? notif.data?.taskId;
    if (taskId || notif.action_url === '/tareas') {
      const idx = menuItems.findIndex(i => i.key === 'myTasks');
      if (idx >= 0) {
        setSelectedIndex(idx);
        setSelectedSubIndex(null);
        if (taskId) {
          // localStorage para el caso "recién montado"; evento para "ya montado".
          localStorage.setItem('pending_open_task_id', String(taskId));
          window.dispatchEvent(new CustomEvent('open-task-detail', { detail: { taskId: Number(taskId) } }));
        }
        return;
      }
    }

    // 💰 Aviso diario de pagos por autorizar → abrir Caja › Autorizar Pagos.
    // Sin esto la notificación llega y no lleva a ningún lado, que es la forma
    // más rápida de que dejen de leerla.
    if (notif.action_url === '/comprobantes' || notif.data?.screen === 'ComprobantesPendientes') {
      // Va al dashboard de Cobranza, pestaña "Por autorizar". El contador no ve
      // el menú Caja: entra por Herramientas › Administrativas. Quien sí ve Caja
      // llega al mismo lugar, porque ahora la pantalla es una sola.
      const idx = menuItems.findIndex(i => i.key === 'panels');
      const sub = menuItems[idx]?.subItems?.findIndex(si => si.key === 'panelsAdmin') ?? -1;
      if (idx >= 0 && sub >= 0) {
        setSelectedIndex(idx);
        setSelectedSubIndex(sub);
        setTimeout(() => window.dispatchEvent(new CustomEvent('open-finance-dashboard')), 60);
        return;
      }
      const idxCaja = menuItems.findIndex(i => i.key === 'cajaChicaGroup');
      const subCob = menuItems[idxCaja]?.subItems?.findIndex(si => si.key === 'cobranza') ?? -1;
      if (idxCaja >= 0 && subCob >= 0) { setSelectedIndex(idxCaja); setSelectedSubIndex(subCob); return; }
    }

    // 🎫 Notificaciones de TICKET → abrir el ticket en el tablero de soporte.
    // El aviso traía el folio y el id pero nadie los usaba: al darle click no
    // pasaba nada y había que ir a buscarlo a mano.
    // Cargos por validar: el aviso trae action_url '/cargos-por-validar'.
    if (String(notif.action_url || '') === '/cargos-por-validar'
        || notif.data?.screen === 'CargosPorValidar') {
      window.dispatchEvent(new CustomEvent('branch-manager-quick-nav', {
        detail: { action: 'cargos_validar' },
      }));
      return;
    }

    // Excepciones de cobro (1242/1243): el aviso lleva a la pantalla de su menú.
    if (String(notif.action_url || '') === '/cobro-excepciones'
        || notif.data?.screen === 'CobroExcepciones') {
      const idx = menuItems.findIndex(i => i.key === 'cobroExcepciones');
      if (idx >= 0) { setSelectedIndex(idx); setSelectedSubIndex(null); }
      return;
    }

    const ticketFolio = notif.data?.ticket_folio
      || (String(notif.title || '').match(/TKT-\d{4}-\d+/) || [])[0]
      || (String(notif.message || '').match(/TKT-\d{4}-\d+/) || [])[0];
    const ticketId = notif.data?.ticket_id ?? notif.data?.ticketId;
    if (ticketFolio || ticketId) {
      window.dispatchEvent(new CustomEvent('branch-manager-quick-nav', {
        detail: { action: 'service_tickets', ...(ticketFolio ? { ticketFolio } : {}), ...(ticketId ? { ticketId } : {}) },
      }));
      return;
    }

    if (notif.action_url) {
      handleNotificationNavigate(notif.action_url);
    }
  };

  // Cargar permisos del usuario para filtrar menú
  useEffect(() => {
    const loadMenuPermissions = async () => {
      if (!isAuthenticated) {
        setPermissionsLoaded(false);
        return;
      }
      if (isSuperAdmin) {
        setPermissionsLoaded(true);
        return;
      }
      const token = localStorage.getItem('token');
      
      try {
        const url = `${API_URL}/panels/me`;
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json();
          const permsMap: Record<string, boolean> = {};
          // El backend retorna "panels" no "permissions"
          (data.panels || []).forEach((p: { panel_key: string; can_view: boolean }) => {
            if (p.can_view) {
              permsMap[p.panel_key] = true;
            }
          });
          setUserPanelPermissions(permsMap);
          setPermissionsLoaded(true);
        } else {
          setPermissionsLoaded(true);
        }
      } catch (err) {
        console.error('Error loading menu permissions:', err);
        setPermissionsLoaded(true);
      }
    };
    loadMenuPermissions();
  }, [isAuthenticated, isSuperAdmin]);

  // Función para verificar si el usuario tiene permisos en una categoría
  const hasPermissionInCategory = (category: string): boolean => {
    if (isSuperAdmin) return true;

    // Mostrador ya NO tiene pase libre a Operaciones. Lo tenía para garantizarle
    // Etiquetado y Escáner Multi-Sucursal, pero con ese rol también entran
    // cuentas de terceros —el operador de TCG— que no operan bodega y a las que
    // el botón les abría un panel vacío. De los 8 usuarios de mostrador, 7 ya
    // traen su permiso ops_ y no notan el cambio; el único sin ninguno es TCG,
    // que es justo al que se le debe ocultar.

    // Accounting: accountant siempre tiene acceso; otros roles lo ven si tienen permiso de panel
    if (category === 'accounting') {
      const role = currentUser?.role || '';
      if (['super_admin', 'admin', 'director', 'finanzas', 'accountant', 'abogado'].includes(role)) return true;
      return Object.keys(userPanelPermissions).some(key => key.startsWith('accounting_'));
    }

    // Submenus de Caja (cajaChica, pettyCash, cobranza).
    //
    // El respaldo por permisos buscaba llaves con prefijo 'caja_' o 'cobranza_'
    // y NINGUNA existe: los paneles reales se llaman 'admin_petty_cash' y
    // 'admin_finance_dashboard'. O sea que el acceso era solo por rol y
    // otorgar el permiso en Permisos no servía de nada — por eso Leonardo
    // reiniciaba sesión y seguía sin ver el cambio (tarea 374).
    if (['cajaChica', 'pettyCash', 'cobranza'].includes(category)) {
      const role = currentUser?.role || '';
      if (['super_admin', 'admin', 'director', 'finanzas'].includes(role)) return true;
      // El contador concilia el estado de cuenta completo: el backend ya se lo
      // permite desde el 26-ago, faltaba que el menú lo dejara entrar.
      if (category === 'cobranza' && role === 'accountant') return true;
      const llave = category === 'cobranza' ? 'admin_finance_dashboard' : 'admin_petty_cash';
      return !!userPanelPermissions[llave];
    }

    const categoryPrefixes: Record<string, string[]> = {
      'panelsAdmin': ['admin_'],
      'panelsOperations': ['ops_'],
      'panelsService': ['cs_'],
      'tesoreriaSucursal': ['tesoreria_', 'finanzas_'],
      'accounting': ['accounting_'],
    };
    
    const prefixes = categoryPrefixes[category] || [];
    return Object.keys(userPanelPermissions).some(key => 
      prefixes.some(prefix => key.startsWith(prefix))
    );
  };

  // Menu items with translated text - filtrado por rol
  const menuItems = menuItemsConfig
    .filter(item => {
      const role = currentUser?.role || '';

      // Mis Tareas y Calendario: empleados sí, clientes no, y mostrador
      // tampoco. Mostrador incluye cuentas de terceros —el operador de TCG
      // entra con ese rol— y ahí no hay nada suyo que hacer: lo que veía era
      // el trabajo de toda la empresa.
      if (item.key === 'myTasks' || item.key === 'calendar') {
        return role !== '' && role !== 'client' && role !== 'counter_staff';
      }

      // Excepciones de Cobro: además de los roles de gerencia que ya la ven por
      // rol, la muestra a CUALQUIERA con el permiso de panel concedido —Servicio
      // a Cliente (Yliana, Ricardo, Ángel) lo tiene para revisar las alertas—.
      // Sin esto recibían el aviso pero el menú no les abría la pantalla y no
      // podían llegar a validarlas (tarea 1243).
      if (item.key === 'cobroExcepciones' && userPanelPermissions['cobro_excepciones']) {
        return true;
      }

      // super_admin ve todo
      if (role === 'super_admin') {
        return true;
      }
      
      // admin: Dashboard, Reportes Ventas, Usuarios, Herramientas (incluye Contabilidad/Tesoreria), Caja, Comisiones, Permisos
      if (role === 'admin') {
        return ['dashboard', 'salesReport', 'clients', 'tasks', 'panels', 'cajaChicaGroup', 'commissions', 'permissions', 'cobroExcepciones', 'impactoErrores', 'guiasCompensadas', 'ordenesHistorial', 'reglasCobro'].includes(item.key);
      }

      // director: Dashboard, Herramientas (incluye Contabilidad/Tesorería), Caja CC, Comisiones, Empresas (solo Banco/Syncfy)
      if (role === 'director') {
        return ['dashboard', 'tasks', 'panels', 'cajaChicaGroup', 'commissions', 'fiscal', 'cobroExcepciones', 'impactoErrores', 'guiasCompensadas', 'ordenesHistorial', 'reglasCobro'].includes(item.key);
      }

      // finanzas: Dashboard, Herramientas (incluye Contabilidad/Tesorería), Caja CC
      if (role === 'finanzas') {
        return ['dashboard', 'panels', 'cajaChicaGroup', 'cobroExcepciones', 'impactoErrores', 'ordenesHistorial', 'reglasCobro'].includes(item.key);
      }

      // accountant (contador): Dashboard + Herramientas + Empresas (solo columna Syncfy)
      if (role === 'accountant' || role === 'contador') {
        return ['dashboard', 'panels', 'fiscal', 'cobroExcepciones', 'impactoErrores', 'ordenesHistorial', 'reglasCobro'].includes(item.key);
      }

      // abogado: Dashboard + Herramientas + Documentos Legales
      if (role === 'abogado') {
        return ['dashboard', 'panels', 'legalDocs'].includes(item.key);
      }
      
      // advisor / sub_advisor: su panel completo vive en el Dashboard, así que
      // por omisión solo ven eso. Pero si a alguno se le concedió un permiso de
      // panel, tiene que poder llegar: Christian —Gerente de Ventas en el
      // organigrama— ya tenía cs_support desde hacía tiempo y el menú se lo
      // ignoraba porque el rol decidía antes que el permiso. Hoy es el único
      // asesor con permisos de panel, así que a nadie más le cambia nada.
      if (role === 'advisor' || role === 'sub_advisor') {
        if (item.key === 'dashboard') return true;
        // Reglas de cobro: consultable por asesores (tarea 1247).
        if (item.key === 'reglasCobro') return true;
        return item.key === 'panels' && (item.subItems || []).some(sub => hasPermissionInCategory(sub.key));
      }

      // counter_staff (Mostrador): Dashboard + Herramientas (subItems filtrados por permisos: Etiquetado y Escáner Multi-Sucursal)
      if (role === 'counter_staff') {
        return ['dashboard', 'panels'].includes(item.key);
      }
      
      // Todos los demás: Dashboard, Herramientas
      return ['dashboard', 'panels'].includes(item.key);
    })
    .map(item => {
      // Filtrar subItems según permisos del usuario
      let filteredSubItems = item.subItems;

      // director/finanzas tienen acceso al grupo Caja por rol, sin permisos granulares.
      const bypassSubPerms = item.key === 'cajaChicaGroup' && (currentUser?.role === 'director' || currentUser?.role === 'finanzas');

      if (item.subItems && !isSuperAdmin && !bypassSubPerms && permissionsLoaded) {
        filteredSubItems = item.subItems.filter(sub => {
          // Verificar si tiene permisos en esa categoría
          return hasPermissionInCategory(sub.key);
        });
      }
      
      return {
        ...item,
        text: t(`menu.${item.key}`),
        subItems: filteredSubItems?.map(sub => ({
          ...sub,
          text: t(`menu.${sub.key}`)
        }))
      };
    })
    // Ocultar menús colapsables si no tienen subItems disponibles
    .filter(item => {
      if ((item.key === 'panels' || item.key === 'cajaChicaGroup') && item.subItems && item.subItems.length === 0) {
        return false;
      }
      return true;
    });

  // Navegación rápida desde DashboardBranchManager
  useEffect(() => {
    const quickNavHandler = (rawEvent: Event) => {
      const event = rawEvent as CustomEvent<{ action?: string; employeeId?: number; emitterId?: number; service?: string; ticketFolio?: string; ticketId?: number }>;
      const action = event.detail?.action;
      if (!action) return;

      // Acceso directo a Empresas → Syncfy para conectar el banco de una empresa.
      if (action === 'connect_syncfy') {
        const fiscalIndex = menuItems.findIndex((item) => item.key === 'fiscal');
        if (fiscalIndex < 0) return; // el rol no tiene acceso a Empresas
        const emitterId = event.detail?.emitterId;
        if (emitterId != null) {
          localStorage.setItem('pending_syncfy_emitter_id', String(emitterId));
        }
        setSelectedIndex(fiscalIndex);
        setSelectedSubIndex(null);
        return;
      }

      // Mis Tareas no vive bajo Herramientas, así que tiene que resolverse
      // ANTES del guard de abajo. Estaba después y por eso el widget "Tareas
      // pendientes" no hacía nada para los asesores: su menú solo trae
      // Dashboard, panelsIndex daba -1 y el handler se salía antes de llegar
      // aquí. Le pasaba a cualquier rol sin Herramientas — incluidos los que la
      // pierden por quedarse sin submenús con permiso.
      if (action === 'mytasks') {
        const mtIdx = menuItems.findIndex((item) => item.key === 'myTasks');
        if (mtIdx >= 0) { setSelectedIndex(mtIdx); setSelectedSubIndex(null); }
        return;
      }

      // De aquí para abajo, todas las acciones navegan dentro de Herramientas.
      const panelsIndex = menuItems.findIndex((item) => item.key === 'panels');
      if (panelsIndex < 0) return;

      const subItems = menuItems[panelsIndex]?.subItems || [];
      const operationsSubIndex = subItems.findIndex((s) => s.key === 'panelsOperations');
      const serviceSubIndex = subItems.findIndex((s) => s.key === 'panelsService');

      const openOperations = (panelCode?: string, lockToMyBranch = false) => {
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(operationsSubIndex >= 0 ? operationsSubIndex : null);

        if (panelCode) {
          setTimeout(() => {
            window.dispatchEvent(new CustomEvent('open-operations-panel', {
              detail: { panelCode, lockToMyBranch }
            }));
          }, 80);
        }
      };

      if (action === 'operations') {
        openOperations();
        return;
      }

      if (action === 'service_history') {
        if (event.detail?.service) localStorage.setItem('svc_history_service', String(event.detail.service));
        openOperations('service_history');
        return;
      }

      if (action === 'relabeling') {
        openOperations('reetiquetado');
        return;
      }

      // Widget "Listos para salida" del dashboard → abre PO Box USA en el módulo
      // de Control de Salidas (submenu 'exit').
      if (action === 'outbound') {
        openOperations('usa_pobox');
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('open-pobox-tool', { detail: { tool: 'exit' } }));
        }, 200);
        return;
      }

      if (action === 'branch_inventory') {
        openOperations('inventario_sucursal', true);
        return;
      }

      // Acceso directo a TDI Express (hub Aéreo China dentro de Operaciones)
      if (action === 'tdi_express') {
        openOperations('china_air');
        return;
      }

      // Acceso directo a un panel específico del hub Aéreo China (Enviar DHL /
      // Actualizar AWB) desde los widgets del dashboard de bodega China.
      if (action === 'tdi_outbound' || action === 'awb_update') {
        openOperations('china_air');
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('open-china-air-panel', { detail: { panel: action } }));
        }, 150);
        return;
      }

      // Acceso directo al Módulo TCG (Administración → Marítimo China). Mismo
      // camino que consolidaciones, solo cambia el módulo que se abre.
      if (action === 'tcg') {
        const adminSubIndex = subItems.findIndex((s) => s.key === 'panelsAdmin');
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(adminSubIndex >= 0 ? adminSubIndex : null);
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('open-admin-panel', {
            detail: { service: 'china_sea', module: 'tcg' },
          }));
        }, 120);
        return;
      }

      // Acceso directo a Consolidaciones Marítimas LCL (Administración → Marítimo China)
      if (action === 'maritime_consolidations') {
        const adminSubIndex = subItems.findIndex((s) => s.key === 'panelsAdmin');
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(adminSubIndex >= 0 ? adminSubIndex : null);
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('open-admin-panel', {
            detail: { service: 'china_sea', module: 'consolidations' },
          }));
        }, 120);
        return;
      }

      // Acceso directo a Pagos a Proveedor (Administración → Paneles Admin → Proveedores)
      if (action === 'supplier_payments') {
        const adminSubIndex = subItems.findIndex((s) => s.key === 'panelsAdmin');
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(adminSubIndex >= 0 ? adminSubIndex : null);
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('open-admin-panel', {
            detail: { service: 'usa_pobox', module: 'suppliers' },
          }));
        }, 120);
        return;
      }

      // Acceso directo a Costeo Marítimo con el filtro "Solo sin referencia"
      // activo (desde el widget "Contenedores sin referencia" del dashboard).
      if (action === 'maritime_costing_no_ref') {
        const adminSubIndex = subItems.findIndex((s) => s.key === 'panelsAdmin');
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(adminSubIndex >= 0 ? adminSubIndex : null);
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('open-admin-panel', {
            detail: { service: 'china_sea', module: 'costing', costingFilter: 'no_reference' },
          }));
        }, 120);
        return;
      }

      // Acceso directo a Gestión Aérea con el filtro "Sin AWB" activo
      // (desde el widget "AIR sin AWB" del dashboard).
      if (action === 'air_no_awb') {
        const adminSubIndex = subItems.findIndex((s) => s.key === 'panelsAdmin');
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(adminSubIndex >= 0 ? adminSubIndex : null);
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('open-admin-panel', {
            detail: { service: 'china_air', module: 'air_management', airFilter: 'no_awb' },
          }));
        }, 120);
        return;
      }

      // Aviso diario de cargos de impuestos DHL por validar (tarea 482): al
      // tocarlo abre la bandeja, no el hub. Un aviso que no lleva a ningun lado
      // obliga a buscar la pantalla a mano y se deja de leer.
      if (action === 'cargos_validar') {
        setCsHubPendingView('cargos_validar');
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(serviceSubIndex >= 0 ? serviceSubIndex : null);
        return;
      }

      if (action === 'service_tickets') {
        setCsHubPendingView('support');
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(serviceSubIndex >= 0 ? serviceSubIndex : null);
        // Si viene un folio (p.ej. desde una tarea que nace de un ticket),
        // abrimos ese ticket una vez montado el tablero de soporte. Como el
        // tablero puede tardar en montarse (transiciones/carga), dejamos el
        // folio en localStorage; SupportBoardPage lo recoge en su onMount
        // aunque el evento haya llegado antes de que el listener existiera.
        // Puede llegar folio (tareas) o id (notificaciones): con el id se busca
        // el folio para reusar el mismo mecanismo del tablero.
        let ticketFolio = event.detail?.ticketFolio;
        const ticketId = event.detail?.ticketId;
        if (!ticketFolio && ticketId) {
          (async () => {
            try {
              const r = await fetch(`${API_URL}/admin/support/tickets?search=${encodeURIComponent(String(ticketId))}&limit=5`, {
                headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
              });
              const d = await r.json();
              const lista = Array.isArray(d) ? d : (d.tickets || []);
              const t = lista.find((x: any) => Number(x.id) === Number(ticketId));
              if (t?.ticket_folio) {
                localStorage.setItem('pending_open_ticket_folio', String(t.ticket_folio));
                window.dispatchEvent(new CustomEvent('open-support-ticket', { detail: { folio: t.ticket_folio } }));
              }
            } catch { /* el tablero queda abierto igual */ }
          })();
        }
        if (ticketFolio) {
          try { localStorage.setItem('pending_open_ticket_folio', String(ticketFolio)); } catch { /* quota */ }
          // Reintentos: si el tablero se monta rápido, el evento lo abre
          // enseguida; si tarda, el onMount lo abrirá desde localStorage.
          setTimeout(() => {
            window.dispatchEvent(new CustomEvent('open-support-ticket', { detail: { folio: ticketFolio } }));
          }, 600);
          setTimeout(() => {
            window.dispatchEvent(new CustomEvent('open-support-ticket', { detail: { folio: ticketFolio } }));
          }, 1600);
        }
      }

      if (action === 'verifications') {
        const adminSubIndex = subItems.findIndex((s) => s.key === 'panelsAdmin');
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(adminSubIndex >= 0 ? adminSubIndex : null);
        setTimeout(() => {
          window.dispatchEvent(new Event('open-admin-verifications'));
        }, 120);
      }

      // Alertas de flotilla → Administración → Gestión de Flotilla (Alertas)
      if (action === 'open_fleet') {
        const adminSubIndex = subItems.findIndex((s) => s.key === 'panelsAdmin');
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(adminSubIndex >= 0 ? adminSubIndex : null);
        setTimeout(() => {
          window.dispatchEvent(new Event('open-admin-fleet'));
        }, 150);
      }

      if (action === 'accounting') {
        // Navega al Portal Contable. El emitter a preseleccionar va por localStorage
        // (AccountingHubPage lo lee al cargar sus empresas).
        const accountingSubIndex = subItems.findIndex((s) => s.key === 'accounting');
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(accountingSubIndex >= 0 ? accountingSubIndex : null);
        return;
      }

      if (action === 'open_hr') {
        const employeeId = event.detail?.employeeId;
        const adminSubIndex = subItems.findIndex((s) => s.key === 'panelsAdmin');
        setPanelsExpanded(true);
        setSelectedIndex(panelsIndex);
        setSelectedSubIndex(adminSubIndex >= 0 ? adminSubIndex : null);
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('open-admin-hr', { detail: { employeeId } }));
        }, 120);
      }
    };

    window.addEventListener('branch-manager-quick-nav', quickNavHandler as EventListener);
    return () => window.removeEventListener('branch-manager-quick-nav', quickNavHandler as EventListener);
  }, [menuItems]);

  // Toggle language
  const toggleLanguage = (lang: string) => {
    i18n.changeLanguage(lang);
    setLangAnchorEl(null);
  };

  // Verificar autenticación al cargar
  useEffect(() => {
    let cancelled = false;

    const bootstrapAuth = async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const tokenFromUrl = params.get('token');

        if (tokenFromUrl) {
          localStorage.setItem('token', tokenFromUrl);
          params.delete('token');
          const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
          window.history.replaceState({}, '', nextUrl);
        }

        const token = localStorage.getItem('token');
        const savedUser = localStorage.getItem('user');

        // En dominio X-Pay no dependemos del profile bootstrap para renderizar;
        // conservamos token para que EntangledPaymentRequest cargue datos.
        if (isXPayContext) {
          if (savedUser && !cancelled) {
            setCurrentUser(JSON.parse(savedUser));
          }
          if (!cancelled) {
            setIsAuthenticated(Boolean(token));
          }
          return;
        }

        if (token && savedUser) {
          if (!cancelled) {
            setCurrentUser(JSON.parse(savedUser));
            setIsAuthenticated(true);
          }
          return;
        }

        if (token) {
          const response = await fetch(`${API_URL}/auth/profile`, {
            headers: { Authorization: `Bearer ${token}` },
          });

          if (response.ok) {
            const user = await response.json();
            localStorage.setItem('user', JSON.stringify(user));
            if (!cancelled) {
              setCurrentUser(user);
              setIsAuthenticated(true);
            }
            return;
          }

          localStorage.removeItem('token');
          localStorage.removeItem('user');
        }

        if (!cancelled) {
          setCurrentUser(null);
          setIsAuthenticated(false);
        }
      } catch (error) {
        console.error('Error resolving auth session:', error);
        if (!cancelled) {
          setCurrentUser(null);
          setIsAuthenticated(false);
        }
      } finally {
        if (!cancelled) {
          setAuthResolved(true);
        }
      }
    };

    bootstrapAuth();

    return () => {
      cancelled = true;
    };
  }, [isXPayContext]);

  const handleLoginSuccess = (data: { user: AuthUser; access: any }) => {
    setCurrentUser(data.user);
    setIsAuthenticated(true);
    setSelectedIndex(0);
    setSelectedSubIndex(null);
    setPanelsExpanded(false);
    if (data.access?.mustChangePassword) {
      setForcePwdOpen(true);
    }
  };

  const handleForcePwdChange = async () => {
    if (forcePwdNew.length < 6) { setForcePwdError('La contraseña debe tener al menos 6 caracteres'); return; }
    if (forcePwdNew !== forcePwdConfirm) { setForcePwdError('Las contraseñas no coinciden'); return; }
    setForcePwdError('');
    setForcePwdLoading(true);
    try {
      const token = localStorage.getItem('token');
      await axios.post(`${import.meta.env.VITE_API_URL || 'http://localhost:3001'}/api/auth/change-password`,
        { currentPassword: 'Entregax123', newPassword: forcePwdNew },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setForcePwdOpen(false);
      setForcePwdNew('');
      setForcePwdConfirm('');
    } catch (e: any) {
      setForcePwdError(e.response?.data?.error || 'Error al cambiar contraseña');
    } finally {
      setForcePwdLoading(false);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    localStorage.removeItem('permissions');
    setCurrentUser(null);
    setIsAuthenticated(false);
    setSelectedIndex(0);
    setSelectedSubIndex(null);
    setPanelsExpanded(false);
    setAnchorEl(null);
  };

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const token = localStorage.getItem('token');
      const response = await axios.get(`${API_URL}/users`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setUsers(response.data.users || response.data);
    } catch (error) {
      console.error('Error:', error);
    } finally {
      setLoading(false);
    }
  };

  // Roles que pueden ver la lista de usuarios
  const canFetchUsers = currentUser?.role && ['super_admin', 'Super Admin', 'branch_manager', 'Branch Manager', 'admin', 'Admin', 'director', 'Director'].includes(currentUser.role);
  
  useEffect(() => {
    if (isAuthenticated && currentUser) {
      // Solo cargar usuarios si el rol tiene permisos
      if (canFetchUsers) {
        fetchUsers();
      } else {
        setLoading(false); // No intentar cargar, marcar como terminado
      }
    }
  }, [isAuthenticated, currentUser?.role]);

  if (!authResolved) {
    return (
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <Box sx={{ minHeight: '100vh', bgcolor: '#050505', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Typography sx={{ color: '#fff', fontWeight: 700, letterSpacing: '0.08em' }}>
            Cargando X-Pay...
          </Typography>
        </Box>
      </ThemeProvider>
    );
  }

  if (isXPayContext) {
    return (
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <ExternalProviderPage
          onBack={() => window.location.href = 'https://entregax.app'}
          userName={currentUser?.name || currentUser?.email || ''}
          isAuthenticated={isAuthenticated}
          forcePreview={isLocalXPayPreview}
        />
      </ThemeProvider>
    );
  }

  // /rastrear — página pública de rastreo de paquetes (sin auth)
  if (typeof window !== 'undefined' && (
    window.location.pathname === '/rastrear' ||
    window.location.pathname.startsWith('/rastrear/')
  )) {
    return (
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <PublicTrackingPage />
      </ThemeProvider>
    );
  }

  // /asset/:id — ficha pública del activo (QR landing). Va antes del
  // check de auth para que el QR pegado al equipo se pueda escanear
  // sin necesidad de iniciar sesión.
  if (typeof window !== 'undefined' && window.location.pathname.startsWith('/asset/')) {
    return (
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <AssetDetailPage />
      </ThemeProvider>
    );
  }

  // /reset-password?token=... o /reset-password/TOKEN — landing del email
  // de recuperación. Se atiende ANTES del check de auth para que el link
  // funcione aunque haya sesión previa.
  if (
    typeof window !== 'undefined' &&
    (window.location.pathname === '/reset-password' ||
      window.location.pathname.startsWith('/reset-password/'))
  ) {
    return (
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <ResetPasswordPage />
      </ThemeProvider>
    );
  }

  // / — página de descarga de la app (pública, sin auth requerida)
  if (typeof window !== 'undefined' && window.location.pathname === '/') {
    if (!isAuthenticated) {
      return (
        <ThemeProvider theme={theme}>
          <CssBaseline />
          <DownloadPage />
        </ThemeProvider>
      );
    }
    // Si ya está autenticado en /, redirigir al dashboard
    window.location.replace('/dashboard');
    return null;
  }

  // /login — página de inicio de sesión
  if (typeof window !== 'undefined' && window.location.pathname === '/login') {
    if (!isAuthenticated) {
      return (
        <ThemeProvider theme={theme}>
          <CssBaseline />
          <LoginPage onLoginSuccess={handleLoginSuccess} />
        </ThemeProvider>
      );
    }
    window.location.replace('/dashboard');
    return null;
  }

  // Si no está autenticado, mostrar página de login
  if (!isAuthenticated) {
    return (
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <LoginPage onLoginSuccess={handleLoginSuccess} />
      </ThemeProvider>
    );
  }


  // Función para obtener las iniciales del nombre
  const getInitials = (name: string) => {
    return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
  };

  // Función para traducir el rol usando i18n
  const translateRole = (role: string): string => {
    return t(`roles.${role}`, role);
  };

  // UI de notificaciones (campana + menú + modal) reutilizable en portal cliente y panel admin
  const renderNotificationsUI = (iconColor: string = 'text.secondary', hoverColor: string = 'primary.main') => (
    <>
      <Tooltip title="Notificaciones">
        <IconButton
          onClick={(e) => setNotifAnchorEl(e.currentTarget)}
          sx={{ color: iconColor, '&:hover': { color: hoverColor } }}
        >
          <Badge badgeContent={unreadCount} color="error">
            <NotificationsIcon />
          </Badge>
        </IconButton>
      </Tooltip>
      <Menu
        anchorEl={notifAnchorEl}
        open={Boolean(notifAnchorEl)}
        onClose={() => setNotifAnchorEl(null)}
        PaperProps={{ sx: { width: 360, maxHeight: 480, mt: 1 } }}
        transformOrigin={{ horizontal: 'right', vertical: 'top' }}
        anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
      >
        <Box sx={{ p: 2, borderBottom: '1px solid #eee', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
          <Typography variant="subtitle1" fontWeight="bold">🔔 Notificaciones</Typography>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            {unreadCount > 0 && (
              <Typography variant="caption" sx={{ bgcolor: '#F05A28', color: 'white', px: 1, py: 0.25, borderRadius: 1 }}>
                {unreadCount} nuevas
              </Typography>
            )}
            {notifications.filter(n => n.id > 0).length > 0 && (
              <Tooltip title="Archivar todas">
                <Button size="small" variant="text" onClick={archiveAllNotifications} sx={{ minWidth: 'auto', color: '#F05A28', fontSize: '0.7rem', textTransform: 'none' }}>
                  Archivar todas
                </Button>
              </Tooltip>
            )}
          </Box>
        </Box>
        {notifications.length === 0 ? (
          <Box sx={{ p: 3, textAlign: 'center' }}>
            <Typography variant="body2" color="text.secondary">No tienes notificaciones</Typography>
          </Box>
        ) : (
          notifications.slice(0, 5).map((notif, index) => {
            const fecha = new Date(notif.created_at);
            const ahora = new Date();
            const diffMs = ahora.getTime() - fecha.getTime();
            const diffMins = Math.floor(diffMs / 60000);
            const diffHours = Math.floor(diffMs / 3600000);
            const diffDays = Math.floor(diffMs / 86400000);
            let tiempoRelativo = '';
            if (diffMins < 60) tiempoRelativo = `Hace ${diffMins} min`;
            else if (diffHours < 24) tiempoRelativo = `Hace ${diffHours} hora${diffHours > 1 ? 's' : ''}`;
            else tiempoRelativo = `Hace ${diffDays} día${diffDays > 1 ? 's' : ''}`;

            const titleLower = (notif.title || '').toLowerCase();
            const messageLower = (notif.message || '').toLowerCase();
            const esMaritimo = titleLower.includes('marítimo') || titleLower.includes('maritimo') || notif.message?.includes('LOG');
            const esAereo = titleLower.includes('aéreo') || titleLower.includes('aereo') || (notif.message?.includes('CN') && !notif.message?.includes('LOG'));
            const esPOBox = titleLower.includes('po box') || titleLower.includes('pobox') || messageLower.includes('po box') || messageLower.includes('pobox');

            let emoji = '📦';
            if (notif.type === 'VERIFICATION_PENDING') {
              emoji = notif.icon === 'clock-outline' ? '⏳' : '⚠️';
            } else if (esMaritimo) emoji = '🚢';
            else if (esAereo) emoji = '✈️';
            else if (esPOBox) emoji = '🚚';
            else if (notif.icon === 'cash-check') emoji = '💳';
            else if (notif.icon === 'check-circle') emoji = '✅';
            else if (notif.icon === 'truck-delivery') emoji = '🚚';

            const isVerificationNotif = notif.type === 'VERIFICATION_PENDING';

            return (
              <MenuItem
                key={notif.id}
                onClick={() => handleNotificationClick(notif)}
                sx={{
                  py: 1.5,
                  borderBottom: index < notifications.length - 1 ? '1px solid #f5f5f5' : 'none',
                  bgcolor: isVerificationNotif ? 'rgba(255,152,0,0.1)' : (notif.is_read ? 'transparent' : 'rgba(240,90,40,0.05)'),
                  borderLeft: isVerificationNotif ? '3px solid #ff9800' : 'none',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 1,
                }}
              >
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="body2" fontWeight="600" noWrap>
                    {emoji} {notif.title}
                  </Typography>
                  {/* Antes se cortaba a 60 caracteres con substring, que parte
                      la frase a media palabra y deja fuera el dato que importa
                      (tarea 439). Ahora se recorta por RENGLONES: se ven dos
                      completos y el texto íntegro queda en "Ver todas". */}
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                      mt: 0.25,
                    }}
                  >
                    {notif.message}
                  </Typography>
                  <Typography variant="caption" display="block" color="primary" sx={{ mt: 0.5 }}>
                    {tiempoRelativo}
                  </Typography>
                </Box>
                {!isVerificationNotif && !notif.is_read && (
                  <Tooltip title="Marcar como leída">
                    <IconButton
                      size="small"
                      onClick={(e) => { e.stopPropagation(); markNotificationAsRead(notif.id); }}
                      sx={{ ml: 0.5, color: '#F05A28', '&:hover': { bgcolor: 'rgba(240,90,40,0.12)' } }}
                    >
                      <CheckIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                )}
                {!isVerificationNotif && (
                  <Tooltip title="Archivar">
                    <IconButton
                      size="small"
                      onClick={(e) => { e.stopPropagation(); archiveNotification(notif.id); }}
                      sx={{ ml: 0.5, color: 'text.secondary', '&:hover': { color: '#F05A28' } }}
                    >
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                )}
              </MenuItem>
            );
          })
        )}
        <Divider />
        <Box sx={{ p: 1, textAlign: 'center' }}>
          <Typography
            variant="body2"
            sx={{ color: '#F05A28', cursor: 'pointer', '&:hover': { textDecoration: 'underline' } }}
            onClick={() => { setNotifAnchorEl(null); setNotifModalOpen(true); }}
          >
            Ver todas las notificaciones
          </Typography>
        </Box>
      </Menu>

      <Dialog
        open={notifModalOpen}
        onClose={() => { setNotifModalOpen(false); setSelectedNotifIds(new Set()); }}
        maxWidth="sm"
        fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}
      >
        <DialogTitle sx={{ bgcolor: '#F05A28', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            🔔 Todas las Notificaciones
            {unreadCount > 0 && <Badge badgeContent={unreadCount} color="error" sx={{ ml: 1 }} />}
          </Box>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            {unreadCount > 0 && (
              <Button size="small" variant="outlined" onClick={markAllNotificationsAsRead} sx={{ color: 'white', borderColor: 'white', '&:hover': { borderColor: 'white', bgcolor: 'rgba(255,255,255,0.1)' } }}>
                Marcar todas leídas
              </Button>
            )}
            {notifications.some(n => n.id > 0) && (
              <Button size="small" variant="outlined" startIcon={<ArchiveIcon />} onClick={archiveAllNotifications} sx={{ color: 'white', borderColor: 'white', '&:hover': { borderColor: 'white', bgcolor: 'rgba(255,255,255,0.1)' } }}>
                Archivar todas
              </Button>
            )}
          </Box>
        </DialogTitle>
        {notifications.some(n => n.id > 0) && (
          <Box sx={{ px: 2, py: 1, borderBottom: '1px solid #f0f0f0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', bgcolor: '#fafafa' }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Checkbox
                size="small"
                checked={selectedNotifIds.size > 0 && selectedNotifIds.size === notifications.filter(n => n.id > 0).length}
                indeterminate={selectedNotifIds.size > 0 && selectedNotifIds.size < notifications.filter(n => n.id > 0).length}
                onChange={toggleSelectAllNotifs}
              />
              <Typography variant="caption" color="text.secondary">
                {selectedNotifIds.size > 0 ? `${selectedNotifIds.size} seleccionada(s)` : 'Seleccionar todas'}
              </Typography>
            </Box>
            {selectedNotifIds.size > 0 && (
              <Button size="small" variant="contained" color="warning" startIcon={<ArchiveIcon />} onClick={archiveSelectedNotifications}>
                Archivar seleccionadas
              </Button>
            )}
          </Box>
        )}
        <DialogContent sx={{ p: 0, maxHeight: '70vh' }}>
          {notifications.length === 0 ? (
            <Box sx={{ p: 4, textAlign: 'center' }}>
              <Typography variant="body1" color="text.secondary">No tienes notificaciones</Typography>
            </Box>
          ) : (
            notifications.map((notif, index) => {
              const fecha = new Date(notif.created_at);
              const ahora = new Date();
              const diffMs = ahora.getTime() - fecha.getTime();
              const diffMins = Math.floor(diffMs / 60000);
              const diffHours = Math.floor(diffMs / 3600000);
              const diffDays = Math.floor(diffMs / 86400000);
              let tiempoRelativo = '';
              if (diffMins < 60) tiempoRelativo = `Hace ${diffMins} min`;
              else if (diffHours < 24) tiempoRelativo = `Hace ${diffHours} hora${diffHours > 1 ? 's' : ''}`;
              else tiempoRelativo = `Hace ${diffDays} día${diffDays > 1 ? 's' : ''}`;
              const isVirtual = notif.id < 0;
              const isSelected = selectedNotifIds.has(notif.id);
              return (
                <Box
                  key={notif.id}
                  sx={{
                    px: 1,
                    py: 1.5,
                    borderBottom: index < notifications.length - 1 ? '1px solid #f0f0f0' : 'none',
                    bgcolor: isSelected ? 'rgba(240,90,40,0.12)' : (notif.is_read ? 'transparent' : 'rgba(240,90,40,0.05)'),
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 1,
                    '&:hover': { bgcolor: isSelected ? 'rgba(240,90,40,0.18)' : 'rgba(240,90,40,0.08)' },
                  }}
                >
                  {!isVirtual && (
                    <Checkbox
                      size="small"
                      checked={isSelected}
                      onChange={() => toggleNotifSelection(notif.id)}
                      onClick={(e) => e.stopPropagation()}
                      sx={{ mt: -0.5 }}
                    />
                  )}
                  <Box
                    onClick={() => handleNotificationClick(notif)}
                    sx={{ flex: 1, minWidth: 0, cursor: 'pointer', pl: isVirtual ? 1 : 0 }}
                  >
                    <Typography variant="body2" fontWeight="600">{notif.title}</Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                      {notif.message}
                    </Typography>
                    <Typography variant="caption" color="primary" sx={{ display: 'block', mt: 0.5 }}>
                      {tiempoRelativo}
                      {notif.action_url && <span style={{ marginLeft: 8, color: '#888' }}>· Click para abrir</span>}
                    </Typography>
                  </Box>
                  {/* Palomita: acusa de leída y la deja en la lista. Sin esto,
                      la única forma de quitar el resaltado era archivarla
                      —perderla de vista— o barrer todas de un golpe. */}
                  {!isVirtual && !notif.is_read && (
                    <Tooltip title="Marcar como leída">
                      <IconButton
                        size="small"
                        onClick={(e) => { e.stopPropagation(); markNotificationAsRead(notif.id); }}
                        sx={{ color: '#F05A28', '&:hover': { bgcolor: 'rgba(240,90,40,0.12)' } }}
                      >
                        <CheckIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  )}
                  {!isVirtual && (
                    <Tooltip title="Archivar">
                      <IconButton
                        size="small"
                        onClick={(e) => { e.stopPropagation(); archiveNotification(notif.id); }}
                        sx={{ color: 'text.secondary', '&:hover': { color: '#F05A28' } }}
                      >
                        <ArchiveIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  )}
                </Box>
              );
            })
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setNotifModalOpen(false); setSelectedNotifIds(new Set()); }} sx={{ color: '#666' }}>Cerrar</Button>
        </DialogActions>
      </Dialog>
    </>
  );

  // Si es un cliente, mostrar portal de cliente simplificado (sin sidebar completo)
  const isClient = currentUser?.role && ['client', 'Client', 'cliente', 'Cliente'].includes(currentUser.role);
  if (isClient) {
    return (
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
          {/* AppBar simplificado para clientes */}
          <AppBar 
            position="fixed" 
            elevation={0}
            sx={{ 
              bgcolor: '#111111',
              borderBottom: 1,
              borderColor: 'divider',
            }}
          >
            <Toolbar sx={{ justifyContent: 'space-between' }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <Box
                  component="img"
                  src="/logo-paqeteria.png"
                  alt="EntregaX"
                  sx={{
                    width: 120,
                    height: 'auto',
                    objectFit: 'contain',
                  }}
                />
                <Typography variant="body2" sx={{ color: 'rgba(255,255,255,0.6)' }}>
                  Mi Portal
                </Typography>
              </Box>

              {/* User Menu */}
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Tooltip title="Cambiar idioma">
                  <IconButton 
                    onClick={(e) => setLangAnchorEl(e.currentTarget)}
                    sx={{ color: 'rgba(255,255,255,0.7)', '&:hover': { color: 'white' } }}
                  >
                    <LanguageIcon />
                  </IconButton>
                </Tooltip>
                {/* Menú de Idiomas */}
                <Menu
                  anchorEl={langAnchorEl}
                  open={Boolean(langAnchorEl)}
                  onClose={() => setLangAnchorEl(null)}
                  PaperProps={{
                    sx: {
                      width: 200,
                      mt: 1,
                    }
                  }}
                  transformOrigin={{ horizontal: 'right', vertical: 'top' }}
                  anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
                >
                  <Box sx={{ p: 1.5, borderBottom: '1px solid #eee' }}>
                    <Typography variant="subtitle2" fontWeight="bold">🌐 Idioma</Typography>
                  </Box>
                  <MenuItem 
                    onClick={() => toggleLanguage('es')}
                    selected={i18n.language === 'es'}
                    sx={{ py: 1.5 }}
                  >
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                      <Typography>🇲🇽</Typography>
                      <Typography variant="body2">Español</Typography>
                    </Box>
                  </MenuItem>
                  <MenuItem 
                    onClick={() => toggleLanguage('en')}
                    selected={i18n.language === 'en'}
                    sx={{ py: 1.5 }}
                  >
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                      <Typography>🇺🇸</Typography>
                      <Typography variant="body2">English</Typography>
                    </Box>
                  </MenuItem>
                  <MenuItem 
                    onClick={() => toggleLanguage('zh')}
                    selected={i18n.language === 'zh'}
                    sx={{ py: 1.5 }}
                  >
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                      <Typography>🇨🇳</Typography>
                      <Typography variant="body2">中文</Typography>
                    </Box>
                  </MenuItem>
                </Menu>
                {renderNotificationsUI('rgba(255,255,255,0.7)', 'white')}
                <Tooltip title={currentUser?.name || 'Usuario'}>
                  <IconButton onClick={(e) => setAnchorEl(e.currentTarget)}>
                    <Avatar sx={{ bgcolor: '#F05A28', width: 36, height: 36 }}>
                      {getInitials(currentUser?.name || 'U')}
                    </Avatar>
                  </IconButton>
                </Tooltip>
                <Menu
                  anchorEl={anchorEl}
                  open={Boolean(anchorEl)}
                  onClose={() => setAnchorEl(null)}
                >
                  <MenuItem disabled>
                    <Typography variant="body2">{currentUser?.email}</Typography>
                  </MenuItem>
                  <Divider />
                  <MenuItem onClick={() => { setAnchorEl(null); setShowClientProfile(true); setShowClientTickets(false); }}>
                    <PersonIcon sx={{ mr: 1 }} /> Mi Perfil
                  </MenuItem>
                  <MenuItem onClick={() => { setAnchorEl(null); setShowClientTickets(true); setShowClientProfile(false); }}>
                    <ConfirmationNumberIcon sx={{ mr: 1 }} /> Mis Tickets
                  </MenuItem>
                  <MenuItem onClick={handleLogout}>
                    <LogoutIcon sx={{ mr: 1 }} /> Cerrar Sesión
                  </MenuItem>
                </Menu>
              </Box>
            </Toolbar>
          </AppBar>

          {/* Contenido principal para cliente */}
          <Box sx={{ pt: 8 }}>
            {showClientProfile ? (
              <ProfileClient onBack={() => setShowClientProfile(false)} />
            ) : showClientTickets ? (
              <ClientTicketsPage onBack={() => setShowClientTickets(false)} />
            ) : (
              <DashboardClient />
            )}
          </Box>
        </Box>
      </ThemeProvider>
    );
  }

  const drawer = (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', bgcolor: '#111111' }}>
      {/* Logo Header - Negro Corporativo */}
      <Box
        sx={{
          p: 2.5,
          bgcolor: '#111111',
          color: 'white',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <Box
            component="img"
            src="/logo-paqeteria.png"
            alt="EntregaX"
            sx={{
              width: 140,
              height: 'auto',
              objectFit: 'contain',
            }}
          />
        </Box>
        <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.5)', display: 'block', mt: 0.5 }}>
          Panel Administrativo
        </Typography>
      </Box>

      <Divider sx={{ borderColor: 'rgba(255,255,255,0.1)' }} />

      {/* Navigation — scroll interno para que TODAS las opciones sean alcanzables
          sin que se corten (header y footer quedan fijos). */}
      <List sx={{ flex: 1, minHeight: 0, overflowY: 'auto', py: 2, px: 1.5 }}>
        {menuItems.map((item, index) => (
          <Box key={item.key}>
            <ListItem disablePadding sx={{ mb: 0.5 }}>
              <ListItemButton
                selected={selectedIndex === index && selectedSubIndex === null}
                onClick={() => {
                  if (item.subItems) {
                    if (item.key === 'cajaChicaGroup') setCajaChicaExpanded(!cajaChicaExpanded);
                    else setPanelsExpanded(!panelsExpanded);
                  } else {
                    setSelectedIndex(index);
                    setSelectedSubIndex(null);
                  }
                }}
                sx={{
                  borderRadius: 2,
                  py: 1.25,
                  color: 'rgba(255,255,255,0.7)',
                  '&.Mui-selected': {
                    bgcolor: '#F05A28',
                    color: 'white',
                    '& .MuiListItemIcon-root': { color: 'white' },
                    '&:hover': { bgcolor: '#D94A20' },
                  },
                  '&:hover': { bgcolor: 'rgba(255, 255, 255, 0.08)' },
                }}
              >
                <ListItemIcon sx={{ minWidth: 40, color: 'inherit' }}>
                  {item.icon}
                </ListItemIcon>
                <ListItemText 
                  primary={item.text} 
                  primaryTypographyProps={{ fontWeight: 500, fontSize: '0.9rem' }}
                />
                {item.subItems && (
                  (item.key === 'cajaChicaGroup' ? cajaChicaExpanded : panelsExpanded)
                    ? <ExpandLess sx={{ color: 'rgba(255,255,255,0.5)' }} />
                    : <ExpandMore sx={{ color: 'rgba(255,255,255,0.5)' }} />
                )}
              </ListItemButton>
            </ListItem>
            
            {/* Submenú */}
            {item.subItems && (
              <Collapse in={item.key === 'cajaChicaGroup' ? cajaChicaExpanded : panelsExpanded} timeout="auto" unmountOnExit>
                <List component="div" disablePadding>
                  {item.subItems.map((subItem, subIndex) => (
                    <ListItem key={subItem.key} disablePadding sx={{ mb: 0.5 }}>
                      <ListItemButton
                        selected={selectedIndex === index && selectedSubIndex === subIndex}
                        onClick={() => {
                          setSelectedIndex(index);
                          setSelectedSubIndex(subIndex);
                        }}
                        sx={{
                          borderRadius: 2,
                          py: 1,
                          pl: 4,
                          color: 'rgba(255,255,255,0.6)',
                          '&.Mui-selected': {
                            bgcolor: 'rgba(240, 90, 40, 0.3)',
                            color: 'white',
                            '& .MuiListItemIcon-root': { color: 'white' },
                            '&:hover': { bgcolor: 'rgba(240, 90, 40, 0.4)' },
                          },
                          '&:hover': { bgcolor: 'rgba(255, 255, 255, 0.05)' },
                        }}
                      >
                        <ListItemIcon sx={{ minWidth: 36, color: 'inherit' }}>
                          {subItem.icon}
                        </ListItemIcon>
                        <ListItemText 
                          primary={subItem.text} 
                          primaryTypographyProps={{ fontWeight: 500, fontSize: '0.85rem' }}
                        />
                      </ListItemButton>
                    </ListItem>
                  ))}
                </List>
              </Collapse>
            )}
          </Box>
        ))}
      </List>

      {/* User Info Footer */}
      <Box sx={{ p: 2, borderTop: 1, borderColor: 'rgba(255,255,255,0.1)', flexShrink: 0, bgcolor: '#111111' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <Avatar sx={{ background: 'linear-gradient(135deg, #C1272D 0%, #F05A28 100%)', width: 36, height: 36, fontSize: '0.875rem' }}>
            {currentUser ? getInitials(currentUser.name) : 'U'}
          </Avatar>
          <Box sx={{ flex: 1, overflow: 'hidden' }}>
            <Typography variant="body2" fontWeight={600} noWrap sx={{ color: 'white' }}>
              {currentUser?.name}
            </Typography>
            <Typography variant="caption" noWrap sx={{ color: 'rgba(255,255,255,0.5)' }}>
              {currentUser ? translateRole(currentUser.role) : ''}
            </Typography>
          </Box>
        </Box>
      </Box>
    </Box>
  );

  const renderContent = () => {
    const currentMenuKey = menuItems[selectedIndex]?.key;
    
    // Si hay un submenú seleccionado y estamos en panels
    if (selectedSubIndex !== null && currentMenuKey === 'panels') {
      const currentSubKey = menuItems[selectedIndex]?.subItems?.[selectedSubIndex]?.key;
      switch (currentSubKey) {
        case 'panelsAdmin': return <AdminHubPage users={users} loading={loading} onRefresh={fetchUsers} panelPermissions={userPanelPermissions} permissionsReady={permissionsLoaded} />; // Administración
        case 'accounting': return <AccountingHubPage />; // Contabilidad
        case 'panelsOperations': return <WarehouseHubPage users={users} />; // Operaciones (Bodegas)
        case 'panelsService': return <CustomerServiceHubPage users={users} loading={loading} onRefresh={fetchUsers} pendingView={csHubPendingView} onViewApplied={() => setCsHubPendingView(null)} />; // Servicio a Cliente
        case 'tesoreriaSucursal': return <TesoreriaSucursalPage />;
        default: return null;
      }
    }

    // Submenú Caja Chica
    if (selectedSubIndex !== null && currentMenuKey === 'cajaChicaGroup') {
      const currentSubKey = menuItems[selectedIndex]?.subItems?.[selectedSubIndex]?.key;
      switch (currentSubKey) {
        case 'cajaChica': return <CajaChicaPage />;
        case 'pettyCash': return <PettyCashHubPage />;
        case 'cobranza': return <FinanceDashboardPage />;
        default: return null;
      }
    }
    
    // Renderizar según el key del menú actual
    switch (currentMenuKey) {
      case 'dashboard': 
        // Dashboard específico según rol del usuario
        const userRole = currentUser?.role || '';
        switch (userRole) {
          case 'branch_manager':
          case 'Branch Manager':
            return <DashboardBranchManager />;
          case 'customer_service':
          case 'Customer Service':
          case 'soporte_tecnico':
          case 'Soporte Técnico':
            return <DashboardCustomerService
              onNavigateToSupport={() => {
                window.dispatchEvent(new CustomEvent('branch-manager-quick-nav', { detail: { action: 'service_tickets' } }));
              }}
              onNavigateToVerifications={() => {
                window.dispatchEvent(new CustomEvent('branch-manager-quick-nav', { detail: { action: 'verifications' } }));
              }}
            />;
          case 'counter_staff':
          case 'Counter Staff':
          case 'mostrador':
          case 'Mostrador':
            return <DashboardCounterStaff />;
          case 'warehouse_ops':
          case 'Warehouse Ops':
          case 'operaciones':
          case 'Operaciones':
            return <DashboardOperations />;
          case 'client':
          case 'Client':
          case 'cliente':
          case 'Cliente':
            return <DashboardClient />;
          case 'advisor':
          case 'sub_advisor':
            return <DashboardAdvisor />;
          case 'accountant':
          case 'contador':
            return <DashboardAccountant />;
          // super_admin, admin, director, finanzas ven el dashboard general
          default:
            return <DashboardBranchManager />; // Mostrar DashboardOperations por defecto
        }
      case 'salesReport': return <SalesReportPage />; // CRM - Reportes de Ventas
      case 'clients': return <ClientsPage users={users} loading={loading} onRefresh={fetchUsers} currentUser={currentUser} />;
      case 'myTasks': return <MisTareasPage />; // Mis Tareas (todos los empleados)
      case 'calendar': return <CalendarioPage />; // Calendario (eventos + tareas)
      case 'tasks': return <TareasPage />; // Módulo Tareas (Fase 1)
      case 'panels':
        // Si panels está seleccionado pero no hay submenú, expandir automáticamente
        if (!panelsExpanded) {
          setPanelsExpanded(true);
        }
        return null; // No renderiza nada, debe seleccionar un submenú
      case 'cajaChicaGroup':
        // Si cajaChicaGroup está seleccionado pero no hay submenú, expandir automáticamente
        if (!cajaChicaExpanded) {
          setCajaChicaExpanded(true);
        }
        return null;
      case 'reglasCobro': return <ReglasCobroPage />; // Reglas de cobro (1247)
      case 'ordenesHistorial': return <PaymentOrdersHistoryPage />; // Consulta de órdenes/cotizaciones (1241)
      case 'cobroExcepciones': return <CobroExcepcionesPage />; // Excepciones de cobro (1242)
      case 'impactoErrores': return <ImpactoErroresPage />; // Impacto de errores (1248)
      case 'guiasCompensadas': return <GuiasCompensadasPage />; // Guías compensadas (1282)
      case 'commissions': return <CommissionsPage />; // Comisiones (incluye tipos de servicio)
      case 'cajaChica': return <CajaChicaPage />; // Caja CC (fallback legacy)
      case 'accounting': return <AccountingHubPage />; // Portal Contable multi-empresa
      case 'tesoreriaSucursal': return <TesoreriaSucursalPage />; // Tesorería por Sucursal
      case 'permissions': return <PermissionsPage />; // Matriz de Permisos
      case 'legalDocs': return <LegalDocumentsPage />; // Documentos Legales (Contratos y Aviso Privacidad)
      case 'fiscal': return <FiscalPage />; // Facturación
      case 'systemSettings': return <SettingsPage />; // Toggles X-Pay/EntregaX + tipos de servicio (super_admin)
      default: 
        return (
          <Box sx={{ py: 8, textAlign: 'center' }}>
            <Typography variant="h5" color="text.secondary" fontWeight={500}>
              {menuItems[selectedIndex]?.text}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
              {i18n.language === 'es' ? 'Esta sección está en desarrollo' : 'This section is under development'}
            </Typography>
          </Box>
        );
    }
  };

  return (
    <ThemeProvider theme={theme}>
      <Box sx={{ display: 'flex' }}>
        <CssBaseline />
        
        {/* AppBar */}
        <AppBar 
          position="fixed" 
          elevation={0}
          sx={{ 
            width: { xs: '100%', sm: desktopOpen ? `calc(100% - ${drawerWidth}px)` : '100%' }, 
            ml: { xs: 0, sm: desktopOpen ? `${drawerWidth}px` : 0 },
            bgcolor: 'background.paper',
            borderBottom: 1,
            borderColor: 'divider',
            transition: (theme) => theme.transitions.create(['width', 'margin'], {
              easing: theme.transitions.easing.sharp,
              duration: theme.transitions.duration.leavingScreen,
            }),
          }}
        >
          <Toolbar sx={{ justifyContent: 'space-between' }}>
            <Box sx={{ display: 'flex', alignItems: 'center' }}>
              <IconButton 
                edge="start" 
                onClick={() => setMobileOpen(!mobileOpen)} 
                sx={{ mr: 2, display: { sm: 'none' }, color: 'text.primary' }}
              >
                <MenuIcon />
              </IconButton>
              <Tooltip title={desktopOpen ? 'Ocultar menú' : 'Mostrar menú'}>
                <IconButton
                  edge="start"
                  onClick={() => setDesktopOpen(v => !v)}
                  sx={{
                    mr: 2,
                    display: { xs: 'none', sm: 'inline-flex' },
                    color: '#F05A28',
                    bgcolor: 'rgba(240, 90, 40, 0.08)',
                    border: '1px solid rgba(240, 90, 40, 0.3)',
                    borderRadius: 1.5,
                    width: 40,
                    height: 40,
                    '&:hover': {
                      bgcolor: 'rgba(240, 90, 40, 0.16)',
                      borderColor: '#F05A28',
                    },
                  }}
                  aria-label={desktopOpen ? 'Ocultar menú lateral' : 'Mostrar menú lateral'}
                >
                  {desktopOpen ? <MenuOpenIcon /> : <MenuIcon />}
                </IconButton>
              </Tooltip>
              <Typography variant="h6" color="text.primary" fontWeight={600}>
                {selectedSubIndex !== null && menuItems[selectedIndex]?.subItems 
                  ? menuItems[selectedIndex].subItems[selectedSubIndex]?.text 
                  : menuItems[selectedIndex]?.text}
              </Typography>
            </Box>

            {/* Language & User Menu */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              {/* Language Selector */}
              <Tooltip title={i18n.language === 'es' ? 'Change language' : 'Cambiar idioma'}>
                <IconButton onClick={(e) => setLangAnchorEl(e.currentTarget)} sx={{ color: 'text.secondary' }}>
                  <LanguageIcon />
                </IconButton>
              </Tooltip>
              <Menu
                anchorEl={langAnchorEl}
                open={Boolean(langAnchorEl)}
                onClose={() => setLangAnchorEl(null)}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
              >
                <MenuItem onClick={() => toggleLanguage('es')} selected={i18n.language === 'es'}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                    <span>🇲🇽</span> Español
                  </Box>
                </MenuItem>
                <MenuItem onClick={() => toggleLanguage('en')} selected={i18n.language === 'en'}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                    <span>🇺🇸</span> English
                  </Box>
                </MenuItem>
                <MenuItem onClick={() => toggleLanguage('zh')} selected={i18n.language === 'zh'}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                    <span>🇨🇳</span> 中文
                  </Box>
                </MenuItem>
              </Menu>

              {/* Tareas por confirmar — solo aparece si hay algo detenido
                  esperando a esta persona. A diferencia de la campana, no se
                  puede marcar como leído: se va cuando la tarea se confirma. */}
              {porConfirmar.length > 0 && (
                <>
                  <Tooltip title={`${porConfirmar.length} tarea(s) terminada(s) esperando tu confirmación`}>
                    <IconButton
                      onClick={(e) => setPorConfirmarAnchor(e.currentTarget)}
                      sx={{
                        color: '#B45309',
                        bgcolor: 'rgba(245, 158, 11, 0.12)',
                        border: '1px solid rgba(245, 158, 11, 0.4)',
                        borderRadius: 1.5,
                        '&:hover': { bgcolor: 'rgba(245, 158, 11, 0.22)' },
                      }}
                      aria-label="Tareas esperando tu confirmación"
                    >
                      <Badge badgeContent={porConfirmar.length} color="warning">
                        <TaskAltIcon />
                      </Badge>
                    </IconButton>
                  </Tooltip>
                  <Menu
                    anchorEl={porConfirmarAnchor}
                    open={Boolean(porConfirmarAnchor)}
                    onClose={() => setPorConfirmarAnchor(null)}
                    anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                    transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                    PaperProps={{ sx: { borderRadius: 2, mt: 1, minWidth: 340, maxWidth: 420 } }}
                  >
                    <Box sx={{ px: 2, py: 1.5 }}>
                      <Typography variant="subtitle2" fontWeight={700}>
                        Esperan tu confirmación
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        El responsable ya las terminó. Revísalas y ciérralas.
                      </Typography>
                    </Box>
                    <Divider />
                    {porConfirmar.map((t: any) => (
                      <MenuItem
                        key={t.id}
                        onClick={() => abrirTarea(t.id)}
                        sx={{ py: 1.25, whiteSpace: 'normal', alignItems: 'flex-start' }}
                      >
                        <Box sx={{ minWidth: 0 }}>
                          <Typography variant="body2" fontWeight={600} sx={{ lineHeight: 1.3 }}>
                            {t.eisenhower === 'fuego' ? '🔥 ' : ''}#{t.id} {t.title}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {t.assignee_name || 'El responsable'} la terminó {esperandoDesde(t.awaiting_since)}
                          </Typography>
                        </Box>
                      </MenuItem>
                    ))}
                  </Menu>
                </>
              )}

              {/* Notificaciones */}
              {renderNotificationsUI('text.secondary', 'primary.main')}

              {/* User Menu */}
              <IconButton onClick={(e) => setAnchorEl(e.currentTarget)}>
                <Avatar sx={{ background: 'linear-gradient(135deg, #C1272D 0%, #F05A28 100%)', width: 36, height: 36, fontSize: '0.875rem' }}>
                  {currentUser ? getInitials(currentUser.name) : 'U'}
                </Avatar>
              </IconButton>
            <Menu
              anchorEl={anchorEl}
              open={Boolean(anchorEl)}
              onClose={() => setAnchorEl(null)}
              transformOrigin={{ horizontal: 'right', vertical: 'top' }}
              anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
              PaperProps={{
                sx: { borderRadius: 2, mt: 1, minWidth: 200 }
              }}
            >
              <MenuItem disabled>
                <Box>
                  <Typography variant="body2" fontWeight={600}>{currentUser?.name}</Typography>
                  <Typography variant="caption" color="text.secondary">{currentUser?.email}</Typography>
                </Box>
              </MenuItem>
              <Divider />
              <MenuItem onClick={() => { setAnchorEl(null); setShowMyProfile(true); }}>
                <PersonIcon sx={{ mr: 1, fontSize: 20, color: '#F05A28' }} />
                Mi Perfil
              </MenuItem>
              <MenuItem onClick={handleLogout} sx={{ color: '#EF4444' }}>
                <LogoutIcon sx={{ mr: 1, fontSize: 20 }} />
                {t('auth.logout')}
              </MenuItem>
            </Menu>
            </Box>
          </Toolbar>
        </AppBar>

        {/* Sidebar */}
        <Box
          component="nav"
          sx={{
            width: { sm: desktopOpen ? drawerWidth : 0 },
            flexShrink: { sm: 0 },
            transition: (theme) => theme.transitions.create('width', {
              easing: theme.transitions.easing.sharp,
              duration: theme.transitions.duration.leavingScreen,
            }),
          }}
        >
          <Drawer
            variant="temporary"
            open={mobileOpen}
            onClose={() => setMobileOpen(false)}
            ModalProps={{ keepMounted: true }}
            sx={{
              display: { xs: 'block', sm: 'none' },
              '& .MuiDrawer-paper': { boxSizing: 'border-box', width: drawerWidth },
            }}
          >
            {drawer}
          </Drawer>
          <Drawer
            variant="permanent"
            open
            sx={{
              display: { xs: 'none', sm: desktopOpen ? 'block' : 'none' },
              '& .MuiDrawer-paper': { boxSizing: 'border-box', width: drawerWidth, borderRight: 'none' },
            }}
          >
            {drawer}
          </Drawer>
        </Box>

        {/* Main Content */}
        <Box
          component="main"
          sx={{
            flexGrow: 1,
            p: 3,
            width: { xs: '100%', sm: desktopOpen ? `calc(100% - ${drawerWidth}px)` : '100%' },
            mt: 8,
            bgcolor: 'background.default',
            // El AppBar es position:fixed y mt:8 (64px) lo compensa. Acotamos el
            // área de contenido al viewport restante con scroll propio para que
            // pantallas altas (p.ej. Verificaciones) puedan desplazarse.
            height: 'calc(100vh - 64px)',
            overflowY: 'auto',
            transition: (theme) => theme.transitions.create(['width', 'margin'], {
              easing: theme.transitions.easing.sharp,
              duration: theme.transitions.duration.leavingScreen,
            }),
          }}
        >
          <Paper sx={{ p: 4, borderRadius: 2, minHeight: 'calc(100vh - 140px)' }}>
            {showMyProfile ? (
              <MyProfilePage onBack={() => setShowMyProfile(false)} />
            ) : (
              renderContent()
            )}
          </Paper>
        </Box>
      </Box>

      {/* Cambio de contraseña obligatorio */}
      <Dialog open={forcePwdOpen} maxWidth="xs" fullWidth disableEscapeKeyDown>
        <DialogTitle>🔒 Debes cambiar tu contraseña</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Por seguridad, debes establecer una nueva contraseña antes de continuar.
          </Typography>
          {forcePwdError && <Alert severity="error" sx={{ mb: 2 }}>{forcePwdError}</Alert>}
          <TextField
            fullWidth label="Nueva contraseña"
            type={showForcePwdNew ? 'text' : 'password'}
            value={forcePwdNew} onChange={e => setForcePwdNew(e.target.value)}
            sx={{ mb: 2 }} autoFocus
            InputProps={{
              endAdornment: (
                <InputAdornment position="end">
                  <IconButton onClick={() => setShowForcePwdNew(v => !v)} edge="end">
                    {showForcePwdNew ? <VisibilityOffIcon /> : <VisibilityIcon />}
                  </IconButton>
                </InputAdornment>
              )
            }}
          />
          <TextField
            fullWidth label="Confirmar contraseña"
            type={showForcePwdConfirm ? 'text' : 'password'}
            value={forcePwdConfirm} onChange={e => setForcePwdConfirm(e.target.value)}
            InputProps={{
              endAdornment: (
                <InputAdornment position="end">
                  <IconButton onClick={() => setShowForcePwdConfirm(v => !v)} edge="end">
                    {showForcePwdConfirm ? <VisibilityOffIcon /> : <VisibilityIcon />}
                  </IconButton>
                </InputAdornment>
              )
            }}
          />
        </DialogContent>
        <DialogActions>
          <Button
            variant="contained"
            onClick={handleForcePwdChange}
            disabled={forcePwdLoading || !forcePwdNew || !forcePwdConfirm}
            fullWidth
          >
            {forcePwdLoading ? <CircularProgress size={20} /> : 'Guardar nueva contraseña'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Cajito · FAB flotante (solo si cajito_enabled === true) */}
      <CajitoFab />
    </ThemeProvider>
  );
}

export default App;
