import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Typography,
  Paper,
  IconButton,
  Alert,
  Badge,
  Chip,
  Tabs,
  Tab,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import WhatshotIcon from '@mui/icons-material/Whatshot';
import PersonSearchIcon from '@mui/icons-material/PersonSearch';
import HeadsetMicIcon from '@mui/icons-material/HeadsetMic';
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet';
import LocalShippingIcon from '@mui/icons-material/LocalShipping';
import AssignmentIndIcon from '@mui/icons-material/AssignmentInd';
import PeopleOutlineIcon from '@mui/icons-material/PeopleOutline';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import SyncIcon from '@mui/icons-material/Sync';

// Importar las páginas individuales
import UnifiedLeadsPage from './UnifiedLeadsPage';
import CRMClientsPage from './CRMClientsPage';
import SupportBoardPage from './SupportBoardPage';
import CarteraVencidaPage from './CarteraVencidaPage';
import DelayedPackagesPage from './DelayedPackagesPage';
import AssignClientPage from './AssignClientPage';
import ReferidosAdminPage from './ReferidosAdminPage';
import LegacyClientsPage from './LegacyClientsPage';
import ChartbackManagementPage from './ChartbackManagementPage';
import WelcomeKitPage from './WelcomeKitPage';
import LeadRegistrationPage from './LeadRegistrationPage';
import PaymentOrdersHistoryPage from './PaymentOrdersHistoryPage';
import MarcasRegistradasPage from './MarcasRegistradasPage';
import MojieDisputesPage from './MojieDisputesPage';
import ScaleIcon from '@mui/icons-material/Scale';
import VerifiedIcon from '@mui/icons-material/Verified';
import CardGiftcardIcon from '@mui/icons-material/CardGiftcard';
import PersonAddIcon from '@mui/icons-material/PersonAdd';
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import PercentIcon from '@mui/icons-material/Percent';
import GavelIcon from '@mui/icons-material/Gavel';
import DescuentosPanel from './DescuentosPanel';
import CargosPorValidarPanel from './CargosPorValidarPanel';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

// Mapeo de herramientas a panel_key de permisos
const TOOL_PERMISSIONS: Record<string, string> = {
  'leads': 'cs_leads',
  'clients': 'cs_clients',
  'support': 'cs_support',
  'cartera': 'cs_cartera',
  'delayed': 'cs_delayed',
  'cargos_validar': 'cs_cargos_validar',
  'descuentos': 'cs_descuentos',
  'assign_client': 'cs_assign_client',
  'lead_registration': 'cs_lead_registration',
  'referidos': 'cs_referidos',
  'legacy_clients': 'cs_legacy_clients',
  'chartback': 'cs_chartback',
  'welcome_kit': 'cs_welcome_kit',
  'payment_orders_history': 'cs_payment_orders_history',
  'marcas': 'cs_marcas',
  'disputas_mojie': 'cs_disputas_mojie',
};

interface User {
  id: number;
  full_name: string;
  email: string;
  box_id: string;
  role: string;
}

interface CustomerServiceHubPageProps {
  users: User[];
  loading: boolean;
  onRefresh: () => void;
  pendingView?: ActiveView | null;
  onViewApplied?: () => void;
}

type ActiveView = 'hub' | 'leads' | 'clients' | 'support' | 'cartera' | 'delayed' | 'assign_client' | 'referidos' | 'legacy_clients' | 'chartback' | 'welcome_kit' | 'lead_registration' | 'payment_orders_history' | 'descuentos' | 'cargos_validar' | 'marcas' | 'disputas_mojie';

export default function CustomerServiceHubPage({ users: _users, loading: _loading, onRefresh: _onRefresh, pendingView, onViewApplied }: CustomerServiceHubPageProps) {
  const { t } = useTranslation();
  const [activeView, setActiveView] = useState<ActiveView>(pendingView || 'hub');
  const [delayedTab, setDelayedTab] = useState<'pobox' | 'air' | 'sea'>('pobox');
  const [userPermissions, setUserPermissions] = useState<Record<string, { can_view: boolean; can_edit: boolean }>>({});
  const [hubStats, setHubStats] = useState<{
    pendingLeads: number;
    activeClients: number;
    atRiskClients: number;
    openTickets: number;
    escalatedTickets: number;
    delayedPackages: number;
    unassignedPackages: number;
  }>({ pendingLeads: 0, activeClients: 0, atRiskClients: 0, openTickets: 0, escalatedTickets: 0, delayedPackages: 0, unassignedPackages: 0 });

  const token = localStorage.getItem('token');
  const savedUser = localStorage.getItem('user');
  const currentUser = savedUser ? JSON.parse(savedUser) : null;
  const isSuperAdmin = currentUser?.role === 'super_admin';
  // Los descuentos son dinero que se deja de cobrar: la vista de conjunto se
  // limita a dirección para arriba, sin pasar por la matriz de permisos.
  const esDireccion = ['super_admin', 'admin', 'director'].includes(String(currentUser?.role || ''));

  // Navegar directamente a una vista cuando el prop pendingView cambia (sin depender de timing)
  useEffect(() => {
    if (pendingView) {
      setActiveView(pendingView);
      onViewApplied?.();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingView]);

  // Fallback: también escucha el evento para navegación desde otros contextos
  useEffect(() => {
    const handler = (e: Event) => {
      const view = (e as CustomEvent).detail?.view as ActiveView | undefined;
      if (view) setActiveView(view);
    };
    window.addEventListener('cs-hub-navigate', handler);
    return () => window.removeEventListener('cs-hub-navigate', handler);
  }, []);

  // Cargar permisos del usuario
  useEffect(() => {
    const loadPermissions = async () => {
      if (isSuperAdmin) return; // Super admin tiene todos los permisos
      try {
        const res = await fetch(`${API_URL}/api/panels/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json();
          const permsMap: Record<string, { can_view: boolean; can_edit: boolean }> = {};
          // La respuesta tiene data.panels con can_view/can_edit
          (data.panels || []).forEach((p: { panel_key: string; can_view: boolean; can_edit: boolean }) => {
            permsMap[p.panel_key] = { can_view: p.can_view, can_edit: p.can_edit };
          });
          setUserPermissions(permsMap);
        }
      } catch (err) {
        console.error('Error fetching permissions:', err);
      }
    };
    loadPermissions();
  }, [token, isSuperAdmin]);

  // Cargar estadísticas del hub
  useEffect(() => {
    if (activeView !== 'hub') return;
    let cancelled = false;

    const fetchStats = async () => {
      try {
        // Cargar leads pendientes
        const leadsRes = await fetch(`${API_URL}/api/admin/crm/leads`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        let pendingLeads = 0;
        if (leadsRes.ok) {
          const leadsData = await leadsRes.json();
          pendingLeads = Number(leadsData.stats?.pending || 0);
        }

        // Cargar stats de soporte
        const supportRes = await fetch(`${API_URL}/api/admin/support/stats`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        let openTickets = 0;
        let escalatedTickets = 0;
        if (supportRes.ok) {
          const supportData = await supportRes.json();
          if (currentUser?.role === 'soporte_tecnico') {
            const dept = (supportData.departments || []).find((d: any) => d.name === 'Soporte Técnico');
            openTickets = Number(dept?.open_count || 0);
          } else {
            openTickets = Number(supportData.ai_handling || 0) + Number(supportData.needs_human || 0) + Number(supportData.waiting_client || 0);
          }
          // Lo que espera respuesta nuestra, no todo lo abierto con dias
          // encima: ese numero mandaba a atender una bandeja vacia (tarea 890).
          escalatedTickets = Number(supportData.esperan_respuesta ?? supportData.needs_human ?? 0);
        }

        // Cargar clientes activos
        const clientsRes = await fetch(`${API_URL}/api/admin/crm/clients/stats`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        let activeClients = 0;
        let atRiskClients = 0;
        if (clientsRes.ok) {
          const clientsData = await clientsRes.json();
          activeClients = Number(clientsData.active || clientsData.total || 0);
          atRiskClients = Number(clientsData.atRisk || clientsData.at_risk || 0);
        }

        if (!cancelled) {
          setHubStats({ pendingLeads, activeClients, atRiskClients, openTickets, escalatedTickets, delayedPackages: 0, unassignedPackages: 0 });
        }

        // Cargar paquetes con retraso
        try {
          const delayedRes = await fetch(`${API_URL}/api/admin/customer-service/delayed-packages`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (delayedRes.ok && !cancelled) {
            const delayedData = await delayedRes.json();
            setHubStats((prev) => ({ ...prev, delayedPackages: (delayedData.packages || []).length }));
          }
        } catch {}

        // Cargar paquetes sin cliente
        try {
          const unassignedRes = await fetch(`${API_URL}/api/packages/unassigned`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (unassignedRes.ok && !cancelled) {
            const unassignedData = await unassignedRes.json();
            const list = Array.isArray(unassignedData) ? unassignedData : (unassignedData.packages || []);
            // Solo cuentan los que no tienen cliente asignado NI legacy match
            const pending = list.filter((p: any) => !p.currentBoxId && !p.legacyMatch);
            setHubStats((prev) => ({ ...prev, unassignedPackages: pending.length }));
          }
        } catch {}
      } catch (err) {
        console.error('Error loading hub stats:', err);
      }
    };

    fetchStats();
    const interval = setInterval(fetchStats, 60000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [activeView, token]);

  // Función para verificar permiso
  const hasPermission = (toolKey: string): boolean => {
    if (isSuperAdmin) return true;
    const panelKey = TOOL_PERMISSIONS[toolKey];
    return panelKey ? userPermissions[panelKey]?.can_view === true : false;
  };

  // Cards de las herramientas de servicio al cliente
  const serviceTools = [
    {
      key: 'leads',
      title: t('customerService.leads.title', 'Central de Leads'),
      description: t('customerService.leads.description', 'Gestión de prospectos, solicitudes de asesor y seguimiento comercial'),
      icon: <WhatshotIcon sx={{ fontSize: 40 }} />,
      color: '#FF6B35',
      bgColor: 'rgba(255, 107, 53, 0.1)',
    },
    {
      key: 'clients',
      title: t('customerService.clients.title', 'Control de Clientes'),
      description: t('customerService.clients.description', 'Análisis de clientes, detección de riesgo y acciones de recuperación'),
      icon: <PersonSearchIcon sx={{ fontSize: 40 }} />,
      color: '#2196F3',
      bgColor: 'rgba(33, 150, 243, 0.1)',
    },
    {
      key: 'support',
      title: t('customerService.support.title', 'Centro de Soporte'),
      description: t('customerService.support.description', 'Soporte al cliente con IA, escalamiento y resolución de tickets'),
      icon: <HeadsetMicIcon sx={{ fontSize: 40 }} />,
      color: '#10B981',
      bgColor: 'rgba(16, 185, 129, 0.1)',
    },
    {
      key: 'cartera',
      title: t('customerService.cartera.title', 'Ajustes y Abandonos'),
      description: t('customerService.cartera.description', 'Cargos, descuentos, cobranza y abandono de mercancía'),
      icon: <AccountBalanceWalletIcon sx={{ fontSize: 40 }} />,
      color: '#EF4444',
      bgColor: 'rgba(239, 68, 68, 0.1)',
    },
    {
      key: 'descuentos',
      title: 'Descuentos Aplicados',
      description: 'Cuánto se deja de cobrar, en qué guías y quién lo autoriza',
      icon: <PercentIcon sx={{ fontSize: 40 }} />,
      color: '#EF4444',
      bgColor: 'rgba(239, 68, 68, 0.1)',
    },
    {
      key: 'cargos_validar',
      title: 'Cargos por Validar',
      description: 'Impuestos DHL que el sistema calculó y esperan tu visto bueno antes de cobrarse',
      icon: <GavelIcon sx={{ fontSize: 40 }} />,
      color: '#F05A28',
      bgColor: 'rgba(240, 90, 40, 0.1)',
    },
    {
      key: 'delayed',
      title: t('customerService.delayed.title', 'Guías con Retraso'),
      description: t('customerService.delayed.description', 'Paquetes cuya consolidación llegó a MTY sin ellos'),
      icon: <LocalShippingIcon sx={{ fontSize: 40 }} />,
      color: '#F05A28',
      bgColor: 'rgba(240, 90, 40, 0.1)',
    },
    {
      key: 'assign_client',
      title: t('customerService.assignClient.title', 'Asignar Cliente'),
      description: t('customerService.assignClient.description', 'Guías en bodega PO Box sin cliente asignado'),
      icon: <AssignmentIndIcon sx={{ fontSize: 40 }} />,
      color: '#FF6F00',
      bgColor: 'rgba(255, 111, 0, 0.1)',
    },
    {
      key: 'referidos',
      title: 'Gestión de Referidos',
      description: 'Programa "Trae un amigo" — ver referidos, estados y configurar bonos',
      icon: <PeopleOutlineIcon sx={{ fontSize: 40 }} />,
      color: '#9C27B0',
      bgColor: 'rgba(156, 39, 176, 0.1)',
    },
    {
      key: 'legacy_clients',
      title: 'Migración de Clientes',
      description: 'Importar y gestionar clientes de la base de datos anterior',
      icon: <UploadFileIcon sx={{ fontSize: 40 }} />,
      color: '#795548',
      bgColor: 'rgba(121, 85, 72, 0.1)',
    },
    {
      key: 'chartback',
      title: 'Chartback — Reactivación',
      description: 'Asignar asesores a clientes chartback para que los contacten',
      icon: <SyncIcon sx={{ fontSize: 40 }} />,
      color: '#00897B',
      bgColor: 'rgba(0, 137, 123, 0.1)',
    },
    {
      key: 'welcome_kit',
      title: 'Kit de Bienvenida',
      description: 'Quién solicitó su kit (báscula + PO Box) y a dónde enviarlo',
      icon: <CardGiftcardIcon sx={{ fontSize: 40 }} />,
      color: '#F59E0B',
      bgColor: 'rgba(245, 158, 11, 0.1)',
    },
    {
      key: 'lead_registration',
      title: 'Registro de LEADS',
      description: 'Alimenta la Central de Leads: nuevo prospecto, subir Excel o descargar plantilla',
      icon: <PersonAddIcon sx={{ fontSize: 40 }} />,
      color: '#3F51B5',
      bgColor: 'rgba(63, 81, 181, 0.1)',
    },
    {
      key: 'marcas',
      title: 'Catálogo de Marcas Registradas',
      description: 'Qué marcas sí podemos manejar, de qué cliente son y con qué respaldo',
      icon: <VerifiedIcon sx={{ fontSize: 40 }} />,
      color: '#0EA5E9',
      bgColor: 'rgba(14, 165, 233, 0.1)',
    },
    {
      key: 'payment_orders_history',
      title: 'Historial de Órdenes de Pago',
      description: 'Consulta unificada de órdenes de pago por servicio: GEX, X-Pay, TDI Aéreo, TDI Express, PO Box, DHL y Marítimo',
      icon: <ReceiptLongIcon sx={{ fontSize: 40 }} />,
      color: '#F05A28',
      bgColor: 'rgba(240, 90, 40, 0.1)',
    },
    {
      key: 'disputas_mojie',
      title: 'Disputas de Peso (Mojie)',
      description: 'Casos donde el peso cobrado difiere del de Mojie: control para reclamar al proveedor',
      icon: <ScaleIcon sx={{ fontSize: 40 }} />,
      color: '#7C3AED',
      bgColor: 'rgba(124, 58, 237, 0.1)',
    },
  ];

  // Renderizar página activa
  if (activeView === 'leads') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>
            {t('customerService.leads.title', 'Central de Leads')}
          </Typography>
        </Box>
        <UnifiedLeadsPage />
      </Box>
    );
  }

  if (activeView === 'lead_registration') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>Registro de LEADS</Typography>
        </Box>
        <LeadRegistrationPage />
      </Box>
    );
  }

  if (activeView === 'clients') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>
            {t('customerService.clients.title', 'Control de Clientes')}
          </Typography>
        </Box>
        <CRMClientsPage canEdit={isSuperAdmin || userPermissions['cs_clients']?.can_edit === true} />
      </Box>
    );
  }

  if (activeView === 'marcas') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>Catálogo de Marcas Registradas</Typography>
        </Box>
        <MarcasRegistradasPage />
      </Box>
    );
  }

  if (activeView === 'support') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>
            {t('customerService.support.title', 'Centro de Soporte')}
          </Typography>
        </Box>
        <SupportBoardPage />
      </Box>
    );
  }

  // Solo dirección para arriba. La comprobación se repite aquí y no solo en la
  // tarjeta: sin esto, alguien con la URL entraría igual.
  if (activeView === 'descuentos') {
    if (!esDireccion) return null;
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>Descuentos Aplicados</Typography>
        </Box>
        <DescuentosPanel />
      </Box>
    );
  }

  // Vista propia y NO bajo Descuentos: esa es solo de Dirección, y quien valida
  // estos cargos es Servicio a Cliente —Ricardo Méndez, que la pidió, es
  // customer_service—. Metida ahí no habría podido ni abrirla.
  if (activeView === 'cargos_validar') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>Cargos por Validar</Typography>
        </Box>
        <CargosPorValidarPanel />
      </Box>
    );
  }

  if (activeView === 'cartera') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>
            {t('customerService.cartera.title', 'Ajustes y Cartera Vencida')}
          </Typography>
        </Box>
        <CarteraVencidaPage />
      </Box>
    );
  }

  if (activeView === 'delayed') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 2 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>
            {t('customerService.delayed.title', 'Guías con Retraso')}
          </Typography>
        </Box>
        <Paper sx={{ mb: 2 }}>
          <Tabs
            value={delayedTab}
            onChange={(_, v) => setDelayedTab(v)}
            indicatorColor="primary"
            textColor="primary"
            sx={{ borderBottom: 1, borderColor: 'divider' }}
          >
            <Tab value="pobox" label="PO Box" />
            <Tab value="air" label="Aéreo" />
            <Tab value="sea" label="Marítimo" />
          </Tabs>
        </Paper>
        <DelayedPackagesPage service={delayedTab} />
      </Box>
    );
  }

  if (activeView === 'assign_client') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>
            {t('customerService.assignClient.title', 'Asignar Cliente')}
          </Typography>
        </Box>
        <AssignClientPage onBack={() => setActiveView('hub')} />
      </Box>
    );
  }

  if (activeView === 'referidos') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>Gestión de Referidos</Typography>
        </Box>
        <ReferidosAdminPage />
      </Box>
    );
  }

  if (activeView === 'legacy_clients') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>Migración de Clientes</Typography>
        </Box>
        <LegacyClientsPage />
      </Box>
    );
  }

  if (activeView === 'chartback') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>Chartback — Reactivación</Typography>
        </Box>
        <ChartbackManagementPage />
      </Box>
    );
  }

  if (activeView === 'welcome_kit') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>Kit de Bienvenida</Typography>
        </Box>
        <WelcomeKitPage />
      </Box>
    );
  }

  if (activeView === 'payment_orders_history') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>Historial de Órdenes de Pago</Typography>
        </Box>
        <PaymentOrdersHistoryPage />
      </Box>
    );
  }

  if (activeView === 'disputas_mojie') {
    return (
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
          <IconButton onClick={() => setActiveView('hub')} sx={{ bgcolor: 'rgba(0,0,0,0.05)' }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h5" fontWeight={700}>Disputas de Peso (Mojie)</Typography>
        </Box>
        <MojieDisputesPage />
      </Box>
    );
  }

  // Hub principal
  // Filtrar herramientas según permisos
  // 'cargos_validar' se filtra por PERMISO como el resto: quien valida cambia
  // con el organigrama y debe poder moverse desde la pantalla de Permisos, sin
  // tocar codigo. Dirección entra por rol, igual que en los demás paneles.
  // 'descuentos' tambien se filtra por PERMISO: antes estaba cableado a
  // direccion y por eso ni siquiera aparecia en la pantalla de Permisos.
  const filteredTools = serviceTools.filter(tool => esDireccion || hasPermission(tool.key));

  // Si no tiene permisos para ninguna herramienta
  if (filteredTools.length === 0) {
    return (
      <Box>
        <Box sx={{ mb: 4 }}>
          <Typography variant="h5" fontWeight={700} color="text.primary">
            {t('customerService.title', 'Servicio a Cliente')}
          </Typography>
        </Box>
        <Alert severity="warning">
          No tienes permisos para acceder a las herramientas de Servicio a Cliente.
        </Alert>
      </Box>
    );
  }

  return (
    <Box>
      {/* Header */}
      <Box sx={{ mb: 4 }}>
        <Typography variant="h5" fontWeight={700} color="text.primary">
          {t('customerService.title', 'Servicio a Cliente')}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {t('customerService.subtitle', 'Herramientas de CRM, gestión de leads y soporte al cliente')}
        </Typography>
      </Box>

      {/* Grid de herramientas */}
      <Box sx={{ 
        display: 'grid', 
        gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, 
        gap: 3 
      }}>
        {filteredTools.map((tool) => {
          const badgeCount = tool.key === 'leads' ? hubStats.pendingLeads
            : tool.key === 'support' ? hubStats.openTickets
            : tool.key === 'clients' ? hubStats.atRiskClients
            : tool.key === 'delayed' ? hubStats.delayedPackages
            : tool.key === 'assign_client' ? hubStats.unassignedPackages
            : 0;
          return (
            <Paper
              key={tool.key}
              onClick={() => setActiveView(tool.key as ActiveView)}
              sx={{
                p: 3,
                borderRadius: 3,
                cursor: 'pointer',
                transition: 'all 0.2s ease',
                border: '2px solid transparent',
                position: 'relative',
                '&:hover': {
                  transform: 'translateY(-4px)',
                  boxShadow: '0 12px 24px -10px rgba(0,0,0,0.15)',
                  borderColor: tool.color,
                },
              }}
            >
              {badgeCount > 0 && (
                <Chip
                  label={`${badgeCount} ${t('customerService.pending', 'pendientes')}`}
                  size="small"
                  sx={{
                    position: 'absolute',
                    top: 12,
                    right: 12,
                    bgcolor: tool.color,
                    color: '#fff',
                    fontWeight: 700,
                    fontSize: '0.7rem',
                    animation: 'pulse 2s infinite',
                    '@keyframes pulse': {
                      '0%': { boxShadow: `0 0 0 0 ${tool.color}40` },
                      '70%': { boxShadow: `0 0 0 8px ${tool.color}00` },
                      '100%': { boxShadow: `0 0 0 0 ${tool.color}00` },
                    },
                  }}
                />
              )}
              <Badge
                badgeContent={badgeCount}
                color="error"
                invisible={badgeCount === 0}
                sx={{ '& .MuiBadge-badge': { fontSize: '0.75rem', fontWeight: 700 } }}
              >
                <Box
                  sx={{
                    width: 72,
                    height: 72,
                    borderRadius: 3,
                    bgcolor: tool.bgColor,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: tool.color,
                  }}
                >
                  {tool.icon}
                </Box>
              </Badge>
              <Box sx={{ mt: 2 }}>
                <Typography variant="h6" fontWeight={700} sx={{ mb: 1 }}>
                  {tool.title}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {tool.description}
                </Typography>
              </Box>
            </Paper>
          );
        })}
      </Box>

      {/* Estadísticas rápidas */}
      <Box sx={{ mt: 4 }}>
        <Typography variant="h6" fontWeight={600} sx={{ mb: 2 }}>
          {t('customerService.quickStats', 'Resumen Rápido')}
        </Typography>
        <Box sx={{ 
          display: 'grid', 
          gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', md: 'repeat(4, 1fr)' }, 
          gap: 2 
        }}>
          <Paper sx={{ p: 2, borderRadius: 2, textAlign: 'center' }}>
            <Typography variant="h4" fontWeight={700} color="#FF6B35">
              {hubStats.pendingLeads}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {t('customerService.stats.pendingLeads', 'Leads Pendientes')}
            </Typography>
          </Paper>
          <Paper sx={{ p: 2, borderRadius: 2, textAlign: 'center' }}>
            <Typography variant="h4" fontWeight={700} color="#2196F3">
              {hubStats.activeClients}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {t('customerService.stats.activeClients', 'Clientes Activos')}
            </Typography>
          </Paper>
          <Paper sx={{ p: 2, borderRadius: 2, textAlign: 'center' }}>
            <Typography variant="h4" fontWeight={700} color="#EF4444">
              {hubStats.atRiskClients}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {t('customerService.stats.atRiskClients', 'Clientes en Riesgo')}
            </Typography>
          </Paper>
          <Paper sx={{ p: 2, borderRadius: 2, textAlign: 'center' }}>
            <Typography variant="h4" fontWeight={700} color="#10B981">
              {hubStats.openTickets}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {t('customerService.stats.openTickets', 'Tickets Abiertos')}
            </Typography>
          </Paper>
        </Box>
      </Box>
    </Box>
  );
}
