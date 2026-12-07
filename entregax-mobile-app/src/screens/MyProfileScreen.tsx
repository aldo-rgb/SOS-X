import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  TextInput,
  Switch,
  Modal,
  FlatList,
  Image,
  ActionSheetIOS,
  Platform,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import {
  Appbar,
  Card,
  ActivityIndicator,
  Divider,
  Avatar,
} from 'react-native-paper';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import QRCode from 'react-native-qrcode-svg';
import { API_URL } from '../services/api';
import { usePaymentStatus } from '../hooks/usePaymentStatus';
import { useTranslation } from 'react-i18next';

const ORANGE = '#F05A28';
const BLACK = '#111111';

// Roles que pueden tener PIN de supervisor
const SUPERVISOR_ROLES = ['super_admin', 'admin', 'director', 'gerente_sucursal', 'branch_manager'];
// Roles que pueden tener PIN de Administrador (6 dígitos numéricos)
const ADMIN_PIN_ROLES = ['accountant', 'contador', 'finanzas', 'admin', 'super_admin', 'director'];

type RootStackParamList = {
  Home: { user: any; token: string };
  MyProfile: { user: any; token: string; openQr?: boolean };
  Verification: { user: any; token: string };
  EmployeeOnboarding: { user: any; token: string };
  DeleteAccount: { user: any; token: string };
};

type Props = NativeStackScreenProps<RootStackParamList, 'MyProfile'>;

export default function MyProfileScreen({ navigation, route }: Props) {
  const { t } = useTranslation();
  const { user: initialUser, token } = route.params;
  const [user, setUser] = useState(initialUser);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [twoFactorEnabled, setTwoFactorEnabled] = useState<boolean>(
    (initialUser as any).twoFactorEnabled === true || (initialUser as any).two_factor_enabled === true
  );
  // Modal 2FA
  const [show2FAModal, setShow2FAModal] = useState(false);
  const [twoFAAction, setTwoFAAction] = useState<'enable' | 'disable'>('enable');
  const [twoFAPassword, setTwoFAPassword] = useState('');
  const [twoFACode, setTwoFACode] = useState('');
  const [twoFASending, setTwoFASending] = useState(false);
  const [twoFACodeSent, setTwoFACodeSent] = useState(false);
  const [twoFASaving, setTwoFASaving] = useState(false);
  // Modal cambiar email
  const [showChangeEmailModal, setShowChangeEmailModal] = useState(false);
  const [changeEmailNew, setChangeEmailNew] = useState('');
  const [changeEmailPassword, setChangeEmailPassword] = useState('');
  const [changeEmailCode, setChangeEmailCode] = useState('');
  const [changeEmailCodeSent, setChangeEmailCodeSent] = useState(false);
  const [changeEmailSaving, setChangeEmailSaving] = useState(false);

  // GEX auto-config
  const { gexEnabled } = usePaymentStatus();
  const [gexAutoEnabled, setGexAutoEnabled] = useState(false);
  const [gexAutoLoading, setGexAutoLoading] = useState(false);

  // Tarea 1189: "enviar mis cajas aunque no tengan instrucciones".
  // bloqueado=false (default) -> la caja viaja y espera el destino en MTY.
  // bloqueado=true            -> exige instrucciones antes de que salga (reempaque/pickup).
  const [envioSinInstrBloqueado, setEnvioSinInstrBloqueado] = useState<boolean>(
    !!(initialUser as any)?.bloquear_envio_sin_instrucciones
  );
  const [envioSinInstrLoading, setEnvioSinInstrLoading] = useState(false);
  const [gexPolicyModalVisible, setGexPolicyModalVisible] = useState(false);
  const [gexPolicyScrolled, setGexPolicyScrolled] = useState(false);
  const [gexPolicyAccepted, setGexPolicyAccepted] = useState(false);

  // Password form
  const [passwordForm, setPasswordForm] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [showPasswords, setShowPasswords] = useState(false);

  // Estados para editar teléfono y RFC
  const [showEditPhoneModal, setShowEditPhoneModal] = useState(false);
  const [showEditRefModal, setShowEditRefModal] = useState(false);
  const [editPhone, setEditPhone] = useState(user.phone || '');
  const [editRef, setEditRef] = useState(user.rfc || '');
  const [editPassword, setEditPassword] = useState('');
  const [edit2FACode, setEdit2FACode] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Estados para verificación de teléfono (WhatsApp)
  const [showPhoneVerifModal, setShowPhoneVerifModal] = useState(false);
  const [phoneVerifCode, setPhoneVerifCode] = useState('');
  const [phoneVerifSending, setPhoneVerifSending] = useState(false);
  const [phoneVerifVerifying, setPhoneVerifVerifying] = useState(false);
  const [phoneVerifSent, setPhoneVerifSent] = useState(false);
  // Estado de verificación obtenido directamente del perfil (no del user object de nav)
  const [isPhoneVerified, setIsPhoneVerified] = useState<boolean>(
    (initialUser as any).phoneVerified === true || (initialUser as any).phone_verified === true
  );

  // Estados para PIN de supervisor (solo lectura, codigo asignado por admin)
  const [showPinModal, setShowPinModal] = useState(false);
  const [hasSupervisorPin, setHasSupervisorPin] = useState(user.has_supervisor_pin || false);
  // QR del PIN (codigo cifrado largo asignado por admin)
  const [supervisorPinCode, setSupervisorPinCode] = useState<string | null>(null);
  // PIN de Administrador (6 dígitos)
  const [showAdminPinModal, setShowAdminPinModal] = useState(false);
  const [adminPinCode, setAdminPinCode] = useState<string | null>(null);
  const [adminPinInput, setAdminPinInput] = useState('');
  const [adminPinSaving, setAdminPinSaving] = useState(false);
  const [loadingPinCode, setLoadingPinCode] = useState(false);

  // 🧾 Estados para datos fiscales
  const [showFiscalModal, setShowFiscalModal] = useState(false);
  const [fiscalLoading, setFiscalLoading] = useState(false);
  const [savingFiscal, setSavingFiscal] = useState(false);

  // 👷 Datos de empleado (contacto de emergencia + tallas) — autoservicio.
  const [empData, setEmpData] = useState({ emergency_contact: '', pants_size: '', shirt_size: '', shoe_size: '' });
  const [showEmpModal, setShowEmpModal] = useState(false);
  const [savingEmp, setSavingEmp] = useState(false);
  const [empForm, setEmpForm] = useState({ emgName: '', emgPhone: '', pantsSize: '', shirtSize: '' });
  const SHIRT_SIZES = ['Chica', 'Mediana', 'Grande', 'Extra Grande'];
  const [fiscalData, setFiscalData] = useState({
    razon_social: '',
    rfc: '',
    codigo_postal: '',
    regimen_fiscal: '',
    uso_cfdi: 'G03'
  });
  
  // Catálogos SAT con valores por defecto
  const [regimenesFiscales, setRegimenesFiscales] = useState<Array<{ clave: string; descripcion: string }>>([
    { clave: '601', descripcion: 'General de Ley Personas Morales' },
    { clave: '603', descripcion: 'Personas Morales con Fines no Lucrativos' },
    { clave: '605', descripcion: 'Sueldos y Salarios e Ingresos Asimilados a Salarios' },
    { clave: '606', descripcion: 'Arrendamiento' },
    { clave: '607', descripcion: 'Régimen de Enajenación o Adquisición de Bienes' },
    { clave: '608', descripcion: 'Demás ingresos' },
    { clave: '610', descripcion: 'Residentes en el Extranjero sin Establecimiento Permanente en México' },
    { clave: '611', descripcion: 'Ingresos por Dividendos (socios y accionistas)' },
    { clave: '612', descripcion: 'Personas Físicas con Actividades Empresariales y Profesionales' },
    { clave: '614', descripcion: 'Ingresos por intereses' },
    { clave: '615', descripcion: 'Régimen de los ingresos por obtención de premios' },
    { clave: '616', descripcion: 'Sin obligaciones fiscales' },
    { clave: '620', descripcion: 'Sociedades Cooperativas de Producción que optan por diferir sus ingresos' },
    { clave: '621', descripcion: 'Incorporación Fiscal' },
    { clave: '622', descripcion: 'Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras' },
    { clave: '623', descripcion: 'Opcional para Grupos de Sociedades' },
    { clave: '624', descripcion: 'Coordinados' },
    { clave: '625', descripcion: 'Régimen de las Actividades Empresariales con ingresos a través de Plataformas Tecnológicas' },
    { clave: '626', descripcion: 'Régimen Simplificado de Confianza' },
  ]);
  const [usosCFDI, setUsosCFDI] = useState<Array<{ clave: string; descripcion: string }>>([
    { clave: 'G01', descripcion: 'Adquisición de mercancías' },
    { clave: 'G02', descripcion: 'Devoluciones, descuentos o bonificaciones' },
    { clave: 'G03', descripcion: 'Gastos en general' },
    { clave: 'I01', descripcion: 'Construcciones' },
    { clave: 'I02', descripcion: 'Mobiliario y equipo de oficina por inversiones' },
    { clave: 'I03', descripcion: 'Equipo de transporte' },
    { clave: 'I04', descripcion: 'Equipo de cómputo y accesorios' },
    { clave: 'I05', descripcion: 'Dados, troqueles, moldes, matrices y herramental' },
    { clave: 'I06', descripcion: 'Comunicaciones telefónicas' },
    { clave: 'I07', descripcion: 'Comunicaciones satelitales' },
    { clave: 'I08', descripcion: 'Otra maquinaria y equipo' },
    { clave: 'D01', descripcion: 'Honorarios médicos, dentales y gastos hospitalarios' },
    { clave: 'D02', descripcion: 'Gastos médicos por incapacidad o discapacidad' },
    { clave: 'D03', descripcion: 'Gastos funerales' },
    { clave: 'D04', descripcion: 'Donativos' },
    { clave: 'D05', descripcion: 'Intereses reales efectivamente pagados por créditos hipotecarios' },
    { clave: 'D06', descripcion: 'Aportaciones voluntarias al SAR' },
    { clave: 'D07', descripcion: 'Primas por seguros de gastos médicos' },
    { clave: 'D08', descripcion: 'Gastos de transportación escolar obligatoria' },
    { clave: 'D09', descripcion: 'Depósitos en cuentas para el ahorro, primas de pensiones' },
    { clave: 'D10', descripcion: 'Pagos por servicios educativos (colegiaturas)' },
    { clave: 'P01', descripcion: 'Por definir' },
    { clave: 'S01', descripcion: 'Sin efectos fiscales' },
    { clave: 'CP01', descripcion: 'Pagos' },
    { clave: 'CN01', descripcion: 'Nómina' },
  ]);
  const [showRegimenPicker, setShowRegimenPicker] = useState(false);
  const [showUsoCFDIPicker, setShowUsoCFDIPicker] = useState(false);
  
  // 📸 Estado para foto de perfil
  const [profilePhoto, setProfilePhoto] = useState<string | null>(user.profilePhotoUrl || null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  // 🔔 Preferencias de notificaciones
  const [notifPrefs, setNotifPrefs] = useState({
    whatsapp: true,
    push: true,
    air: true,
    maritime: true,
    dhl: true,
    pobox: true,
  });
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifSaving, setNotifSaving] = useState(false);

  // Verificar si el usuario puede tener PIN de supervisor
  const canHaveSupervisorPin = SUPERVISOR_ROLES.includes(user.role);
  const canHaveAdminPin = ADMIN_PIN_ROLES.includes(user.role);

  // ¿Es cliente? (no es empleado). Las secciones de cliente — GEX Automático y
  // Centro de Notificaciones — solo aplican a clientes; los empleados no las ven.
  const EMPLOYEE_ROLES = ['super_admin', 'admin', 'director', 'branch_manager', 'operaciones', 'warehouse_ops', 'counter_staff', 'accountant', 'finanzas', 'customer_service', 'advisor', 'asesor', 'asesor_lider', 'sub_advisor', 'repartidor', 'monitoreo', 'abogado', 'soporte_tecnico'];
  const isClient = !EMPLOYEE_ROLES.includes(user.role);

  // 📸 Cargar foto de perfil al montar
  useEffect(() => {
    fetchProfilePhoto();
    fetchGexAutoConfig();
    fetchEnvioSinInstrConfig();
    fetchNotifPrefs();
    if (!isClient) fetchEmployeeData();
    // Obtener phone_verified directamente del perfil (no depender del user object de nav)
    fetch(`${API_URL}/api/auth/profile`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data?.phone_verified != null) setIsPhoneVerified(data.phone_verified === true); })
      .catch(() => {});
  }, []);

  // 👷 Datos de empleado
  const fetchEmployeeData = async () => {
    try {
      const r = await fetch(`${API_URL}/api/hr/my-employee-data`, { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) setEmpData(await r.json());
    } catch { /* */ }
  };
  // Separa "Nombre 8112345678" en nombre + teléfono (heurística: teléfono al final).
  const splitEmergency = (raw: string): { name: string; phone: string } => {
    const s = (raw || '').trim();
    const m = s.match(/^(.*?)[\s-]*(\+?[\d][\d\s()-]{6,})$/);
    if (m) return { name: (m[1] || '').trim(), phone: (m[2] || '').trim() };
    return { name: s, phone: '' };
  };
  const openEmpModal = () => {
    const { name, phone } = splitEmergency(empData.emergency_contact);
    setEmpForm({ emgName: name, emgPhone: phone, pantsSize: empData.pants_size || '', shirtSize: empData.shirt_size || '' });
    setShowEmpModal(true);
  };
  const saveEmployeeData = async () => {
    setSavingEmp(true);
    try {
      const emergencyContact = [empForm.emgName.trim(), empForm.emgPhone.trim()].filter(Boolean).join(' ');
      const r = await fetch(`${API_URL}/api/hr/my-employee-data`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ emergencyContact, pantsSize: empForm.pantsSize, shirtSize: empForm.shirtSize }),
      });
      if (!r.ok) throw new Error();
      setEmpData(await r.json());
      setShowEmpModal(false);
    } catch { Alert.alert('Error', 'No se pudieron guardar tus datos'); }
    finally { setSavingEmp(false); }
  };

  // Auto-abrir QR de supervisor si se navega con openQr=true
  useEffect(() => {
    if ((route.params as any)?.openQr && canHaveSupervisorPin) {
      openSupervisorQr();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchGexAutoConfig = async () => {
    try {
      const response = await fetch(`${API_URL}/api/gex/auto-config`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) {
        const data = await response.json();
        setGexAutoEnabled(!!data.gex_auto_enabled);
      }
    } catch (error) {
      console.log('Error fetching GEX config:', error);
    }
  };

  const fetchEnvioSinInstrConfig = async () => {
    try {
      const response = await fetch(`${API_URL}/api/pobox/envio-auto`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) {
        const data = await response.json();
        setEnvioSinInstrBloqueado(!!data.bloquear);
      }
    } catch (error) {
      console.log('Error fetching envio-auto config:', error);
    }
  };

  // permitir=true  -> las cajas pueden salir sin instrucciones (guardamos bloquear=false)
  // permitir=false -> bloquear: exigir instrucciones (guardamos bloquear=true)
  const handleToggleEnvioSinInstr = async (permitir: boolean) => {
    const bloquear = !permitir;
    setEnvioSinInstrLoading(true);
    setEnvioSinInstrBloqueado(bloquear); // optimista
    try {
      const response = await fetch(`${API_URL}/api/pobox/envio-auto`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ bloquear }),
      });
      if (!response.ok) throw new Error('fallo');
      Alert.alert('✅', permitir
        ? 'Tus cajas podrán salir a tránsito sin esperar instrucciones. El destino se captura al llegar a Monterrey.'
        : 'Listo. Tus cajas esperarán a que les pongas instrucciones antes de salir.');
    } catch (error) {
      setEnvioSinInstrBloqueado(!bloquear); // revertir
      Alert.alert('Error', 'No se pudo actualizar la configuración');
    } finally {
      setEnvioSinInstrLoading(false);
    }
  };

  const handleToggleGexAuto = (enabled: boolean) => {
    if (enabled) {
      setGexPolicyScrolled(false);
      setGexPolicyAccepted(false);
      setGexPolicyModalVisible(true);
    } else {
      confirmGexAutoToggle(false);
    }
  };

  const confirmGexAutoToggle = async (enabled: boolean) => {
    setGexAutoLoading(true);
    try {
      const response = await fetch(`${API_URL}/api/gex/auto-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ enabled }),
      });
      if (response.ok) {
        setGexAutoEnabled(enabled);
        setGexPolicyModalVisible(false);
        Alert.alert('✅', enabled ? 'GEX automático activado para todos tus embarques' : 'GEX automático desactivado');
      }
    } catch (error) {
      Alert.alert('Error', 'No se pudo actualizar la configuración');
    } finally {
      setGexAutoLoading(false);
    }
  };

  const fetchNotifPrefs = async () => {
    setNotifLoading(true);
    try {
      const r = await fetch(`${API_URL}/api/notifications/preferences`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (r.ok) {
        const data = await r.json();
        setNotifPrefs(data);
      }
    } catch {}
    setNotifLoading(false);
  };

  const updateNotifPref = async (key: keyof typeof notifPrefs, value: boolean) => {
    const updated = { ...notifPrefs, [key]: value };
    setNotifPrefs(updated);
    setNotifSaving(true);
    try {
      await fetch(`${API_URL}/api/notifications/preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ [key]: value }),
      });
    } catch {
      setNotifPrefs(notifPrefs);
    }
    setNotifSaving(false);
  };

  const handleWhatsappToggle = (value: boolean) => {
    if (value && !isPhoneVerified) {
      // Antes de mostrar el modal, revalidamos contra backend por si el flag
      // local está stale (p.ej. el usuario verificó en otro device).
      ensurePhoneVerified().then(verified => {
        if (verified) {
          updateNotifPref('whatsapp', value);
        } else {
          setPhoneVerifCode('');
          setPhoneVerifSent(false);
          setShowPhoneVerifModal(true);
        }
      });
      return;
    }
    updateNotifPref('whatsapp', value);
  };

  // Helper: refresca el flag phone_verified desde el backend.
  // Si el backend confirma que ya está verificado, sincroniza el estado local
  // y devuelve true (para que el caller no muestre el flujo de verificación).
  const ensurePhoneVerified = async (): Promise<boolean> => {
    try {
      const r = await fetch(`${API_URL}/api/auth/profile`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (r.ok) {
        const data = await r.json();
        const verified = data?.phone_verified === true;
        setIsPhoneVerified(verified);
        if (verified) {
          setUser((prev: any) => ({ ...prev, phoneVerified: true, phone_verified: true }));
        }
        return verified;
      }
    } catch { /* ignore */ }
    return isPhoneVerified;
  };

  const handleSendPhoneVerifCode = async () => {
    if (!user.phone) {
      Alert.alert('Sin teléfono', 'Primero agrega un número de teléfono en tu perfil.');
      return;
    }
    setPhoneVerifSending(true);
    try {
      const r = await fetch(`${API_URL}/api/auth/phone/send-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ phone: user.phone }),
      });
      const data = await r.json();
      if (r.ok) {
        // Si el backend nos dice que ya está verificado, no hay que pedir código:
        // sincronizamos estado local y cerramos el modal con un mensaje amable.
        if (data.alreadyVerified) {
          setUser((prev: any) => ({ ...prev, phoneVerified: true, phone_verified: true }));
          setShowPhoneVerifModal(false);
          setPhoneVerifSent(false);
          setPhoneVerifCode('');
          Alert.alert('Ya verificado', 'Este número ya está verificado en tu cuenta.');
          // Activamos preferencia de WhatsApp ya que el usuario quería hacerlo.
          try { updateNotifPref('whatsapp', true); } catch {}
          return;
        }
        setPhoneVerifSent(true);
      } else {
        Alert.alert('Error', data.error || 'No se pudo enviar el código.');
      }
    } catch {
      Alert.alert('Error', 'Problema de conexión. Intenta de nuevo.');
    }
    setPhoneVerifSending(false);
  };

  const handleVerifyPhoneCode = async () => {
    if (phoneVerifCode.length !== 6) {
      Alert.alert('Código inválido', 'Ingresa el código de 6 dígitos.');
      return;
    }
    setPhoneVerifVerifying(true);
    try {
      const r = await fetch(`${API_URL}/api/auth/phone/verify-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ phone: user.phone, code: phoneVerifCode }),
      });
      const data = await r.json();
      if (r.ok && data.verified) {
        setIsPhoneVerified(true);
        setShowPhoneVerifModal(false);
        updateNotifPref('whatsapp', true);
        Alert.alert('✅ Verificado', 'Tu WhatsApp fue verificado y las notificaciones están activadas.');
      } else {
        Alert.alert('Código incorrecto', data.error || 'Verifica el código e intenta de nuevo.');
      }
    } catch {
      Alert.alert('Error', 'Problema de conexión. Intenta de nuevo.');
    }
    setPhoneVerifVerifying(false);
  };

  const fetchProfilePhoto = async () => {
    try {
      const response = await fetch(`${API_URL}/api/auth/profile`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) {
        const data = await response.json();
        if (data.profile_photo_url) {
          setProfilePhoto(data.profile_photo_url);
        }
      }
    } catch (error) {
      console.log('Error fetching profile photo:', error);
    }
  };

  const handlePickProfilePhoto = () => {
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: ['Cancelar', '📷 Tomar Foto', '🖼️ Elegir de Galería', '🗑️ Eliminar Foto'],
          destructiveButtonIndex: 3,
          cancelButtonIndex: 0,
        },
        async (buttonIndex) => {
          if (buttonIndex === 1) {
            await pickImage('camera');
          } else if (buttonIndex === 2) {
            await pickImage('gallery');
          } else if (buttonIndex === 3) {
            await removeProfilePhoto();
          }
        }
      );
    } else {
      Alert.alert(
        'Foto de Perfil',
        'Elige una opción',
        [
          { text: 'Cancelar', style: 'cancel' },
          { text: '📷 Tomar Foto', onPress: () => pickImage('camera') },
          { text: '🖼️ Galería', onPress: () => pickImage('gallery') },
          ...(profilePhoto ? [{ text: '🗑️ Eliminar', style: 'destructive' as const, onPress: removeProfilePhoto }] : []),
        ]
      );
    }
  };

  const pickImage = async (source: 'camera' | 'gallery') => {
    try {
      let permResult;
      if (source === 'camera') {
        permResult = await ImagePicker.requestCameraPermissionsAsync();
      } else {
        permResult = await ImagePicker.requestMediaLibraryPermissionsAsync();
      }

      if (permResult.status !== 'granted') {
        Alert.alert('Permisos requeridos', 'Necesitamos acceso para seleccionar una foto.');
        return;
      }

      const pickerFn = source === 'camera'
        ? ImagePicker.launchCameraAsync
        : ImagePicker.launchImageLibraryAsync;

      const result = await pickerFn({
        mediaTypes: 'images',
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.6,
      });

      if (!result.canceled && result.assets && result.assets[0]) {
        const uri = result.assets[0].uri;
        await uploadProfilePhoto(uri);
      }
    } catch (error) {
      console.error('Error picking image:', error);
      Alert.alert('Error', 'No se pudo obtener la imagen');
    }
  };

  const uploadProfilePhoto = async (uri: string) => {
    setUploadingPhoto(true);
    try {
      const base64 = await FileSystem.readAsStringAsync(uri, {
        encoding: FileSystem.EncodingType.Base64,
      });

      const photoData = `data:image/jpeg;base64,${base64}`;

      // Verificar tamaño (máx ~2MB)
      if (photoData.length > 3 * 1024 * 1024) {
        Alert.alert('Error', 'La imagen es demasiado grande. Intenta con una foto más pequeña.');
        return;
      }

      const response = await fetch(`${API_URL}/api/auth/profile-photo`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ photo: photoData }),
      });

      const data = await response.json();

      if (response.ok) {
        setProfilePhoto(photoData);
        Alert.alert('✅ Listo', 'Foto de perfil actualizada');
      } else {
        Alert.alert('Error', data.error || 'No se pudo actualizar la foto');
      }
    } catch (error) {
      console.error('Error uploading photo:', error);
      Alert.alert('Error', 'No se pudo subir la foto');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const removeProfilePhoto = async () => {
    setUploadingPhoto(true);
    try {
      const response = await fetch(`${API_URL}/api/auth/profile-photo`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ photo: null }),
      });

      if (response.ok) {
        setProfilePhoto(null);
        Alert.alert('✅ Listo', 'Foto de perfil eliminada');
      }
    } catch (error) {
      Alert.alert('Error', 'No se pudo eliminar la foto');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const refreshVerificationStatus = async () => {
    setRefreshingStatus(true);
    try {
      // Sin logs de token ni URL para no filtrar PII en producción.
      const response = await fetch(`${API_URL}/api/verify/status`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (response.ok) {
        const data = await response.json();

        setUser((prevUser: any) => ({
          ...prevUser,
          isVerified: data.isVerified,
          verificationStatus: data.status,
        }));
        if (data.isVerified) {
          Alert.alert(t('profile.congratulations'), t('profile.accountVerifiedMsg'));
        } else if (data.status === 'rejected') {
          Alert.alert(t('profile.verificationRejected'), data.rejectionReason || t('profile.rejectedDesc'));
        } else {
          Alert.alert(t('profile.statusUpdated'), t('profile.stillInReview'));
        }
      } else {
        const errorData = await response.json().catch(() => ({}));
        if (__DEV__) console.warn('[Profile] verify/status non-ok');
        Alert.alert('Error', errorData.error || 'Error al actualizar');
      }
    } catch (error) {
      if (__DEV__) console.warn('[Profile] verify/status fetch error');
      Alert.alert(t('common.error'), t('profile.couldNotUpdate'));
    } finally {
      setRefreshingStatus(false);
    }
  };

  const handleChangePassword = async () => {
    if (!passwordForm.currentPassword || !passwordForm.newPassword || !passwordForm.confirmPassword) {
      Alert.alert(t('common.error'), t('profile.fillAllFields'));
      return;
    }

    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      Alert.alert(t('common.error'), t('profile.passwordMismatch'));
      return;
    }

    if (passwordForm.newPassword.length < 8) {
      Alert.alert(t('common.error'), t('profile.passwordTooShort'));
      return;
    }

    setSaving(true);
    try {
      const response = await fetch(`${API_URL}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: passwordForm.currentPassword,
          newPassword: passwordForm.newPassword,
        }),
      });

      const data = await response.json();

      if (response.ok) {
        Alert.alert(t('common.success'), t('profile.passwordChanged'));
        setShowPasswordModal(false);
        setPasswordForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      } else {
        Alert.alert(t('common.error'), data.error || t('profile.couldNotUpdate'));
      }
    } catch (error) {
      Alert.alert(t('common.error'), t('errors.networkError'));
    } finally {
      setSaving(false);
    }
  };

  // Abrir QR del PIN de supervisor (lo asigna el administrador, solo lectura)
  const openSupervisorQr = async () => {
    setShowPinModal(true);
    setLoadingPinCode(true);
    try {
      const response = await fetch(`${API_URL}/api/warehouse/my-supervisor-pin`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (response.ok) {
        setSupervisorPinCode(data.supervisor_pin || null);
        setHasSupervisorPin(!!data.supervisor_pin);
      } else {
        setSupervisorPinCode(null);
      }
    } catch (error) {
      setSupervisorPinCode(null);
    } finally {
      setLoadingPinCode(false);
    }
  };

  // Abrir modal del PIN de Administrador (6 dígitos) — el usuario lo define.
  const openAdminPin = async () => {
    setShowAdminPinModal(true);
    setAdminPinInput('');
    try {
      const response = await fetch(`${API_URL}/api/warehouse/my-admin-pin`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      setAdminPinCode(response.ok ? (data.admin_pin || null) : null);
    } catch { setAdminPinCode(null); }
  };
  const saveAdminPin = async () => {
    if (!/^\d{6}$/.test(adminPinInput)) {
      Alert.alert('PIN inválido', 'El PIN debe ser de 6 dígitos numéricos.');
      return;
    }
    setAdminPinSaving(true);
    try {
      const response = await fetch(`${API_URL}/api/warehouse/set-admin-pin`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: adminPinInput }),
      });
      const data = await response.json();
      if (response.ok) {
        setAdminPinCode(data.admin_pin || adminPinInput);
        setAdminPinInput('');
        Alert.alert('Listo', 'Tu PIN de administrador se guardó.');
      } else {
        Alert.alert('Error', data.error || 'No se pudo guardar el PIN.');
      }
    } catch { Alert.alert('Error', 'No se pudo guardar el PIN.'); }
    finally { setAdminPinSaving(false); }
  };

  // 🧾 Cargar datos fiscales del usuario
  const loadFiscalData = async () => {
    setFiscalLoading(true);
    try {
      const [fiscalRes, regimenesRes, usosRes] = await Promise.all([
        fetch(`${API_URL}/api/fiscal/data`, {
          headers: { Authorization: `Bearer ${token}` }
        }),
        fetch(`${API_URL}/api/fiscal/catalogos/regimenes`, {
          headers: { Authorization: `Bearer ${token}` }
        }),
        fetch(`${API_URL}/api/fiscal/catalogos/usos-cfdi`, {
          headers: { Authorization: `Bearer ${token}` }
        })
      ]);

      if (fiscalRes.ok) {
        const data = await fiscalRes.json();
        if (data.success) {
          setFiscalData(data.fiscal);
        }
      }

      if (regimenesRes.ok) {
        const data = await regimenesRes.json();
        setRegimenesFiscales(data.regimenes || []);
      }

      if (usosRes.ok) {
        const data = await usosRes.json();
        setUsosCFDI(data.usos || []);
      }
    } catch (error) {
      console.error('Error loading fiscal data:', error);
    } finally {
      setFiscalLoading(false);
    }
  };

  // 🧾 Guardar datos fiscales
  const handleSaveFiscalData = async () => {
    if (!fiscalData.razon_social || !fiscalData.rfc || !fiscalData.codigo_postal || !fiscalData.regimen_fiscal) {
      Alert.alert('Error', 'Por favor completa todos los campos obligatorios');
      return;
    }

    // Validar RFC
    const rfcUpper = fiscalData.rfc.toUpperCase().trim();
    if (rfcUpper.length !== 12 && rfcUpper.length !== 13) {
      Alert.alert('Error', 'El RFC debe tener 12 caracteres (persona moral) o 13 caracteres (persona física)');
      return;
    }

    // Validar código postal
    if (!/^\d{5}$/.test(fiscalData.codigo_postal)) {
      Alert.alert('Error', 'El código postal debe tener 5 dígitos');
      return;
    }

    setSavingFiscal(true);
    try {
      const response = await fetch(`${API_URL}/api/fiscal/data`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(fiscalData),
      });

      const data = await response.json();

      if (response.ok && data.success) {
        Alert.alert('✅ Éxito', 'Datos fiscales guardados correctamente');
        setShowFiscalModal(false);
      } else {
        Alert.alert('Error', data.error || 'No se pudieron guardar los datos');
      }
    } catch (error) {
      Alert.alert('Error', 'Error de conexión');
    } finally {
      setSavingFiscal(false);
    }
  };

  // Obtener nombre del régimen fiscal seleccionado
  const getRegimenNombre = () => {
    const regimen = regimenesFiscales.find(r => r.clave === fiscalData.regimen_fiscal);
    return regimen ? `${regimen.clave} - ${regimen.descripcion}` : 'Seleccionar régimen';
  };

  // Obtener nombre del uso CFDI seleccionado
  const getUsoCFDINombre = () => {
    const uso = usosCFDI.find(u => u.clave === fiscalData.uso_cfdi);
    return uso ? `${uso.clave} - ${uso.descripcion}` : 'G03 - Gastos en general';
  };

  const handleToggle2FA = async (value: boolean) => {
    // Revalidar contra backend si el flag local dice no-verificado: puede
    // estar stale (verificado en otro dispositivo, snapshot viejo en nav).
    if (!isPhoneVerified) {
      const verified = await ensurePhoneVerified();
      if (!verified) {
        Alert.alert('Teléfono requerido', 'Debes verificar tu número de teléfono antes de activar 2FA.');
        return;
      }
    }
    setTwoFAAction(value ? 'enable' : 'disable');
    setTwoFAPassword(''); setTwoFACode(''); setTwoFACodeSent(false);
    setShow2FAModal(true);
  };

  const handleSend2FACode = async () => {
    setTwoFASending(true);
    try {
      const r = await fetch(`${API_URL}/api/auth/2fa/send-code`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      const data = await r.json();
      if (!r.ok) { Alert.alert('Error', data.error || 'No se pudo enviar el código'); return; }
      setTwoFACodeSent(true);
      Alert.alert('Código enviado', `Se envió un código de 6 dígitos a tu WhatsApp. Expira en 10 minutos.`);
    } catch { Alert.alert('Error', 'Error de conexión'); }
    finally { setTwoFASending(false); }
  };

  const handleConfirm2FA = async () => {
    if (!twoFAPassword) { Alert.alert('Error', 'Ingresa tu contraseña'); return; }
    if (!twoFACode) { Alert.alert('Error', 'Ingresa el código recibido'); return; }
    setTwoFASaving(true);
    try {
      const r = await fetch(`${API_URL}/api/auth/2fa/toggle`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: twoFAAction, password: twoFAPassword, code: twoFACode }),
      });
      const data = await r.json();
      if (!r.ok) { Alert.alert('Error', data.error || 'No se pudo actualizar 2FA'); return; }
      setTwoFactorEnabled(data.two_factor_enabled);
      setShow2FAModal(false);
      Alert.alert('✅ Listo', `Autenticación 2FA ${data.two_factor_enabled ? 'activada' : 'desactivada'} correctamente`);
    } catch { Alert.alert('Error', 'Error de conexión'); }
    finally { setTwoFASaving(false); }
  };

  // Cambiar correo electrónico
  const handleSendEmailChangeCode = async () => {
    if (!isPhoneVerified) {
      const verified = await ensurePhoneVerified();
      if (!verified) {
        Alert.alert('Teléfono requerido', 'Debes tener un número de teléfono verificado para cambiar tu correo.');
        return;
      }
    }
    setChangeEmailSaving(true);
    try {
      const r = await fetch(`${API_URL}/api/auth/2fa/send-code`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      const data = await r.json();
      if (!r.ok) { Alert.alert('Error', data.error || 'No se pudo enviar el código'); return; }
      setChangeEmailCodeSent(true);
      Alert.alert('Código enviado', 'Se envió un código de verificación a tu WhatsApp.');
    } catch { Alert.alert('Error', 'Error de conexión'); }
    finally { setChangeEmailSaving(false); }
  };

  const handleSaveEmail = async () => {
    if (!changeEmailNew.trim()) { Alert.alert('Error', 'Ingresa el nuevo correo'); return; }
    if (!changeEmailPassword) { Alert.alert('Error', 'Ingresa tu contraseña'); return; }
    if (twoFactorEnabled && !changeEmailCode) { Alert.alert('Error', 'Ingresa el código 2FA'); return; }
    setChangeEmailSaving(true);
    try {
      const body: any = { newEmail: changeEmailNew.trim(), password: changeEmailPassword };
      if (twoFactorEnabled) body.twoFactorCode = changeEmailCode;
      const r = await fetch(`${API_URL}/api/auth/change-email`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      if (!r.ok) {
        Alert.alert('Error', data.error || 'No se pudo cambiar el correo');
        return;
      }
      setUser((prev: any) => ({ ...prev, email: data.email }));
      setShowChangeEmailModal(false);
      Alert.alert('✅ Correo actualizado', `Tu correo es ahora ${data.email}. Recibirás una notificación de confirmación.`);
    } catch { Alert.alert('Error', 'Error de conexión'); }
    finally { setChangeEmailSaving(false); }
  };

  // Guardar teléfono (requiere contraseña y 2FA si está activo)
  const handleSavePhone = async () => {
    if (!editPassword) {
      Alert.alert(t('common.error'), t('profile.passwordRequired'));
      return;
    }

    if (twoFactorEnabled && !edit2FACode) {
      Alert.alert(t('common.error'), t('profile.code2FARequired'));
      return;
    }

    setSavingEdit(true);
    try {
      const response = await fetch(`${API_URL}/api/auth/update-profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          phone: editPhone,
          password: editPassword,
          twoFactorCode: twoFactorEnabled ? edit2FACode : undefined,
        }),
      });

      const data = await response.json();

      if (response.ok) {
        setUser((prevUser: any) => ({ ...prevUser, phone: editPhone }));
        setShowEditPhoneModal(false);
        setEditPassword('');
        setEdit2FACode('');
        Alert.alert(t('common.success'), t('profile.phoneUpdated'));
      } else {
        Alert.alert(t('common.error'), data.error || t('errors.serverError'));
      }
    } catch (error) {
      Alert.alert(t('common.error'), t('errors.networkError'));
    } finally {
      setSavingEdit(false);
    }
  };

  // Guardar RFC
  const handleSaveRef = async () => {
    if (!editRef.trim()) {
      Alert.alert(t('common.error'), t('errors.requiredField'));
      return;
    }

    setSavingEdit(true);
    try {
      const response = await fetch(`${API_URL}/api/auth/update-profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          rfc: editRef.trim().toUpperCase(),
        }),
      });

      const data = await response.json();

      if (response.ok) {
        setUser((prevUser: any) => ({ ...prevUser, rfc: editRef.trim().toUpperCase() }));
        setShowEditRefModal(false);
        Alert.alert(t('common.success'), t('profile.rfcUpdated'));
      } else {
        Alert.alert(t('common.error'), data.error || t('errors.serverError'));
      }
    } catch (error) {
      Alert.alert(t('common.error'), t('errors.networkError'));
    } finally {
      setSavingEdit(false);
    }
  };

  const getVerificationStatusInfo = () => {
    const status = user.verificationStatus || 'not_started';
    const isVerified = user.isVerified === true;

    // 👷 Detectar si es empleado (incluye asesores — tienen expediente digital como empleados)
    const employeeRoles = ['repartidor', 'monitoreo', 'warehouse_ops', 'counter_staff', 'customer_service', 'branch_manager', 'advisor', 'asesor', 'asesor_lider', 'sub_advisor'];
    const isEmployee = employeeRoles.includes(user.role);
    // El alta se considera completa si:
    //  • ya se marcó is_employee_onboarded (wizard de empleado de campo), O
    //  • el expediente quedó verificado (asesores completan por verificación:
    //    su is_employee_onboarded nunca se pone en true — ver checkOnboardingStatus
    //    en el backend, que NO exige onboarding a asesores).
    const isEmployeeOnboarded = user.isEmployeeOnboarded === true || isVerified || status === 'verified';

    // Si es empleado, mostrar estado de onboarding de empleado
    if (isEmployee) {
      if (isEmployeeOnboarded) {
        return {
          icon: 'checkmark-circle',
          color: '#4CAF50',
          title: '✅ Alta Completada',
          subtitle: 'Tu registro como empleado está completo',
          action: null,
          isEmployee: true,
        };
      } else {
        return {
          icon: 'person-add',
          color: '#1976D2',
          title: '👷 Alta de Empleado Pendiente',
          subtitle: 'Completa tu registro para comenzar a trabajar',
          action: 'employee_onboarding',
          isEmployee: true,
        };
      }
    }

    // Para clientes, usar la lógica normal de verificación
    if (isVerified) {
      return {
        icon: 'checkmark-circle',
        color: '#4CAF50',
        title: t('profile.verified'),
        subtitle: t('profile.verifiedDesc'),
        action: null,
        isEmployee: false,
      };
    }

    switch (status) {
      case 'pending_review':
        return {
          icon: 'time',
          color: '#ff9800',
          title: t('profile.pending'),
          subtitle: t('profile.pendingDesc'),
          action: null,
          isEmployee: false,
        };
      case 'rejected':
        return {
          icon: 'close-circle',
          color: '#f44336',
          title: t('profile.rejected'),
          subtitle: t('profile.rejectedDesc'),
          action: 'retry',
          isEmployee: false,
        };
      default:
        return {
          icon: 'alert-circle',
          color: '#ff9800',
          title: t('profile.notVerified'),
          subtitle: t('profile.notVerifiedDesc'),
          action: 'start',
          isEmployee: false,
        };
    }
  };

  const verificationInfo = getVerificationStatusInfo();

  const handleBack = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
      return;
    }

    // Fallback cuando la pantalla se abrió sin historial en el stack
    const nav = navigation as any;
    if (user?.role === 'repartidor' || user?.role === 'monitoreo') {
      nav.replace('DriverHome', { user, token });
      return;
    }

    const employeeRoles = ['warehouse_ops', 'counter_staff', 'customer_service', 'branch_manager'];
    if (employeeRoles.includes(user?.role)) {
      nav.replace('EmployeeHome', { user, token });
      return;
    }

    nav.replace('Home', { user, token });
  };

  return (
    <View style={styles.container}>
      <Appbar.Header style={styles.appbar}>
        <Appbar.BackAction onPress={handleBack} color="white" />
        <Appbar.Content title={t('profile.title')} titleStyle={styles.appbarTitle} />
      </Appbar.Header>

      <ScrollView contentContainerStyle={styles.content}>
        {/* Información del Usuario */}
        <Card style={styles.card}>
          <Card.Content>
            <View style={styles.profileHeader}>
              <TouchableOpacity onPress={handlePickProfilePhoto} activeOpacity={0.7} disabled={uploadingPhoto}>
                <View style={styles.avatarContainer}>
                  {profilePhoto ? (
                    <Image source={{ uri: profilePhoto }} style={styles.avatarImage} />
                  ) : (
                    <Text style={styles.avatarText}>
                      {user.name?.charAt(0)?.toUpperCase() || 'U'}
                    </Text>
                  )}
                  {uploadingPhoto ? (
                    <View style={styles.avatarOverlay}>
                      <ActivityIndicator color="white" size="small" />
                    </View>
                  ) : (
                    <View style={styles.cameraIconContainer}>
                      <Ionicons name="camera" size={14} color="white" />
                    </View>
                  )}
                </View>
              </TouchableOpacity>
              <View style={styles.profileInfo}>
                <Text style={styles.profileName}>{user.name}</Text>
                <Text style={styles.profileEmail}>{user.email}</Text>
                {!['advisor', 'asesor', 'asesor_lider', 'sub_advisor'].includes(user.role) && (
                  <Text style={styles.profileBoxId}>🏠 {t('profile.boxId')}: {user.boxId}</Text>
                )}
              </View>
            </View>
          </Card.Content>
        </Card>

        {/* Estado de Verificación */}
        <Text style={styles.sectionTitle}>{verificationInfo.isEmployee ? '👷 Alta de Empleado' : t('profile.verificationStatus')}</Text>
        <Card style={styles.card}>
          <TouchableOpacity
            onPress={() => {
              if (verificationInfo.action) {
                // Navegar a EmployeeOnboarding o Verification según corresponda
                if (verificationInfo.action === 'employee_onboarding') {
                  navigation.navigate('EmployeeOnboarding', { user, token });
                } else {
                  navigation.navigate('Verification', { user, token });
                }
              }
            }}
            disabled={!verificationInfo.action}
          >
            <Card.Content>
              <View style={styles.verificationRow}>
                <Ionicons 
                  name={verificationInfo.icon as any} 
                  size={40} 
                  color={verificationInfo.color} 
                />
                <View style={styles.verificationInfo}>
                  <Text style={[styles.verificationTitle, { color: verificationInfo.color }]}>
                    {verificationInfo.title}
                  </Text>
                  <Text style={styles.verificationSubtitle}>
                    {verificationInfo.subtitle}
                  </Text>
                </View>
                {verificationInfo.action && (
                  <Ionicons name="chevron-forward" size={24} color="#999" />
                )}
              </View>
              {verificationInfo.action && (
                <TouchableOpacity
                  style={[styles.verifyButton, verificationInfo.isEmployee && { backgroundColor: '#1976D2' }]}
                  onPress={() => {
                    if (verificationInfo.action === 'employee_onboarding') {
                      navigation.navigate('EmployeeOnboarding', { user, token });
                    } else {
                      navigation.navigate('Verification', { user, token });
                    }
                  }}
                >
                  <Text style={styles.verifyButtonText}>
                    {verificationInfo.action === 'employee_onboarding' 
                      ? '👷 Completar Alta'
                      : verificationInfo.action === 'retry' 
                        ? t('verification.rejected') 
                        : t('profile.startVerification')}
                  </Text>
                </TouchableOpacity>
              )}
              {/* Botón Refrescar solo cuando NO está verificado y NO es empleado */}
              {!verificationInfo.isEmployee && !user.isVerified && (
                <TouchableOpacity
                  style={[styles.verifyButton, { backgroundColor: '#2196F3', marginTop: verificationInfo.action ? 8 : 12 }]}
                  onPress={refreshVerificationStatus}
                  disabled={refreshingStatus}
                >
                  {refreshingStatus ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : (
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>
                      <Ionicons name="refresh" size={18} color="#fff" style={{ marginRight: 8 }} />
                      <Text style={[styles.verifyButtonText, { color: '#fff' }]}>{t('profile.refreshStatus')}</Text>
                    </View>
                  )}
                </TouchableOpacity>
              )}
            </Card.Content>
          </TouchableOpacity>
        </Card>

        {/* Seguridad */}
        <Text style={styles.sectionTitle}>{t('profile.security')}</Text>
        <Card style={styles.card}>
          <Card.Content>
            {/* Cambiar Contraseña */}
            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => setShowPasswordModal(true)}
            >
              <Ionicons name="lock-closed-outline" size={24} color={BLACK} />
              <View style={styles.menuItemContent}>
                <Text style={styles.menuItemTitle}>{t('profile.changePassword')}</Text>
                <Text style={styles.menuItemSubtitle}>{t('profile.changePasswordDesc')}</Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color="#999" />
            </TouchableOpacity>

            <Divider style={styles.divider} />

            {/* 2FA */}
            <View style={styles.menuItem}>
              <Ionicons name="shield-checkmark-outline" size={24} color={BLACK} />
              <View style={styles.menuItemContent}>
                <Text style={styles.menuItemTitle}>{t('profile.twoFactorAuth')}</Text>
                <Text style={styles.menuItemSubtitle}>
                  {twoFactorEnabled ? t('profile.enable2FA') : t('profile.twoFactorAuthDesc')}
                </Text>
              </View>
              <Switch
                value={twoFactorEnabled}
                onValueChange={handleToggle2FA}
                trackColor={{ false: '#ddd', true: ORANGE + '80' }}
                thumbColor={twoFactorEnabled ? ORANGE : '#f4f3f4'}
              />
            </View>

            {/* GEX Automático — SOLO clientes (los empleados no lo ven). Además
                requiere que el sistema GEX esté activo a nivel global (toggle del
                super_admin). Si ya estaba activo en la cuenta del cliente, lo
                dejamos visible para que pueda desactivarlo aunque GEX global esté
                apagado. */}
            {isClient && (gexEnabled || gexAutoEnabled) && (
              <View style={styles.menuItem}>
                <Ionicons name="shield-outline" size={24} color={ORANGE} />
                <View style={styles.menuItemContent}>
                  <Text style={styles.menuItemTitle}>🛡️ GEX Automático</Text>
                  <Text style={styles.menuItemSubtitle}>
                    {gexAutoEnabled ? 'Garantía Extendida activa para cada embarque' : 'Contratar GEX automáticamente en cada embarque'}
                  </Text>
                </View>
                <Switch
                  value={gexAutoEnabled}
                  disabled={gexAutoLoading || (!gexEnabled && !gexAutoEnabled)}
                  onValueChange={handleToggleGexAuto}
                  trackColor={{ false: '#ddd', true: ORANGE + '80' }}
                  thumbColor={gexAutoEnabled ? ORANGE : '#f4f3f4'}
                />
              </View>
            )}

            {/* Envío sin instrucciones (tarea 1189) — SOLO clientes. Prendido por
                default: la caja viaja a Monterrey sin esperar instrucciones y el
                destino se captura al llegar. Apagarlo sirve para reempaque/pickup. */}
            {isClient && (
              <View style={styles.menuItem}>
                <Ionicons name="rocket-outline" size={24} color={ORANGE} />
                <View style={styles.menuItemContent}>
                  <Text style={styles.menuItemTitle}>🚚 Enviar sin instrucciones</Text>
                  <Text style={styles.menuItemSubtitle}>
                    {envioSinInstrBloqueado
                      ? 'Apagado: tus cajas esperan instrucciones antes de salir'
                      : 'Encendido: tus cajas viajan a MTY y el destino se captura al llegar'}
                  </Text>
                </View>
                <Switch
                  value={!envioSinInstrBloqueado}
                  disabled={envioSinInstrLoading}
                  onValueChange={handleToggleEnvioSinInstr}
                  trackColor={{ false: '#ddd', true: ORANGE + '80' }}
                  thumbColor={!envioSinInstrBloqueado ? ORANGE : '#f4f3f4'}
                />
              </View>
            )}

            {/* PIN de Supervisor - Solo para roles autorizados */}
            {canHaveSupervisorPin && (
              <>
                <Divider style={styles.divider} />
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={openSupervisorQr}
                >
                  <Ionicons name="qr-code-outline" size={24} color={ORANGE} />
                  <View style={styles.menuItemContent}>
                    <Text style={styles.menuItemTitle}>🔐 PIN de Supervisor</Text>
                    <Text style={styles.menuItemSubtitle}>
                      {hasSupervisorPin
                        ? 'Ver mi código QR de autorización'
                        : 'Solicita a tu administrador que te genere uno'}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={20} color="#999" />
                </TouchableOpacity>
              </>
            )}

            {/* PIN de Administrador (6 dígitos) - Contador/Admin/Super Admin/Director */}
            {canHaveAdminPin && (
              <>
                <Divider style={styles.divider} />
                <TouchableOpacity style={styles.menuItem} onPress={openAdminPin}>
                  <Ionicons name="keypad-outline" size={24} color={ORANGE} />
                  <View style={styles.menuItemContent}>
                    <Text style={styles.menuItemTitle}>🔢 PIN de Administrador</Text>
                    <Text style={styles.menuItemSubtitle}>
                      {adminPinCode ? 'PIN de 6 dígitos configurado · toca para cambiar' : 'Crea tu PIN de 6 dígitos'}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={20} color="#999" />
                </TouchableOpacity>
              </>
            )}
          </Card.Content>
        </Card>

        {/* 👤 Datos Personales — SOLO empleados (contacto de emergencia + tallas) */}
        {!isClient && (
        <>
        <Text style={styles.sectionTitle}>👤 Datos Personales</Text>
        <Card style={styles.card}>
          <Card.Content>
            <TouchableOpacity style={styles.menuItem} onPress={openEmpModal}>
              <Ionicons name="people-outline" size={24} color={ORANGE} />
              <View style={styles.menuItemContent}>
                <Text style={styles.menuItemTitle}>Contacto de emergencia</Text>
                <Text style={styles.menuItemSubtitle}>{empData.emergency_contact || 'Agrega nombre y teléfono'}</Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color="#999" />
            </TouchableOpacity>
            <Divider style={styles.divider} />
            <TouchableOpacity style={styles.menuItem} onPress={openEmpModal}>
              <Ionicons name="shirt-outline" size={24} color={ORANGE} />
              <View style={styles.menuItemContent}>
                <Text style={styles.menuItemTitle}>Tallas</Text>
                <Text style={styles.menuItemSubtitle}>
                  Camiseta: {empData.shirt_size || '—'}  ·  Pantalón: {empData.pants_size || '—'}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color="#999" />
            </TouchableOpacity>
          </Card.Content>
        </Card>
        </>
        )}

        {/* Información de la Cuenta */}
        <Text style={styles.sectionTitle}>{t('profile.accountInfo')}</Text>
        <Card style={styles.card}>
          <Card.Content>
            {/* Correo electrónico - Editable */}
            <TouchableOpacity
              style={styles.infoRow}
              onPress={() => {
                setChangeEmailNew('');
                setChangeEmailPassword('');
                setChangeEmailCode('');
                setChangeEmailCodeSent(false);
                setShowChangeEmailModal(true);
              }}
            >
              <Text style={styles.infoLabel}>Correo electrónico</Text>
              <View style={styles.editableValue}>
                <Text style={styles.infoValue}>{user.email || '—'}</Text>
                <Ionicons name="pencil" size={16} color={ORANGE} style={{ marginLeft: 8 }} />
              </View>
            </TouchableOpacity>

            <Divider style={styles.divider} />

            {/* Teléfono - Editable */}
            <TouchableOpacity
              style={styles.infoRow}
              onPress={() => {
                setEditPhone(user.phone || '');
                setEditPassword('');
                setEdit2FACode('');
                setShowEditPhoneModal(true);
              }}
            >
              <Text style={styles.infoLabel}>{t('profile.phone')}</Text>
              <View style={styles.editableValue}>
                <Text style={styles.infoValue}>{user.phone || t('profile.notVerified')}</Text>
                <Ionicons name="pencil" size={16} color={ORANGE} style={{ marginLeft: 8 }} />
              </View>
            </TouchableOpacity>
          </Card.Content>
        </Card>

        {/* 🧾 Datos Fiscales — SOLO clientes (los empleados no facturan). */}
        {isClient && (
        <>
        <Text style={styles.sectionTitle}>🧾 Datos Fiscales</Text>
        <Card style={styles.card}>
          <Card.Content>
            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => {
                loadFiscalData();
                setShowFiscalModal(true);
              }}
            >
              <Ionicons name="receipt-outline" size={24} color={ORANGE} />
              <View style={styles.menuItemContent}>
                <Text style={styles.menuItemTitle}>Configurar Datos de Facturación</Text>
                <Text style={styles.menuItemSubtitle}>
                  {fiscalData.rfc
                    ? `RFC: ${fiscalData.rfc}`
                    : 'Agrega tus datos para solicitar facturas'}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color="#999" />
            </TouchableOpacity>
          </Card.Content>
        </Card>
        </>
        )}

        {/* 🔔 Notificaciones — SOLO clientes (los empleados no ven este centro). */}
        {isClient && (
        <>
        <Text style={styles.sectionTitle}>🔔 Centro de Notificaciones</Text>
        <Card style={styles.card}>
          <Card.Content>
            {notifLoading ? (
              <ActivityIndicator size="small" color={ORANGE} style={{ paddingVertical: 12 }} />
            ) : (
              <>
                {/* Canal */}
                <Text style={{ fontSize: 12, color: '#999', marginBottom: 8, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 }}>Canal</Text>
                <View style={styles.menuItem}>
                  <Ionicons name="logo-whatsapp" size={22} color="#25D366" />
                  <View style={styles.menuItemContent}>
                    <Text style={styles.menuItemTitle}>WhatsApp</Text>
                    <Text style={styles.menuItemSubtitle}>
                      {isPhoneVerified ? 'Recibir notificaciones por WhatsApp' : '🔒 Requiere teléfono verificado'}
                    </Text>
                  </View>
                  <Switch
                    value={notifPrefs.whatsapp && isPhoneVerified === true}
                    onValueChange={handleWhatsappToggle}
                    trackColor={{ false: '#ddd', true: ORANGE + '80' }}
                    thumbColor={notifPrefs.whatsapp && isPhoneVerified ? ORANGE : '#f4f3f4'}
                  />
                </View>

                <Divider style={styles.divider} />

                <View style={styles.menuItem}>
                  <Ionicons name="notifications-outline" size={22} color={ORANGE} />
                  <View style={styles.menuItemContent}>
                    <Text style={styles.menuItemTitle}>Notificaciones en app</Text>
                    <Text style={styles.menuItemSubtitle}>Push y alertas dentro de la app</Text>
                  </View>
                  <Switch
                    value={notifPrefs.push}
                    onValueChange={(v) => updateNotifPref('push', v)}
                    trackColor={{ false: '#ddd', true: ORANGE + '80' }}
                    thumbColor={notifPrefs.push ? ORANGE : '#f4f3f4'}
                  />
                </View>

                <Divider style={{ ...styles.divider, marginVertical: 14 }} />

                {/* Servicios */}
                <Text style={{ fontSize: 12, color: '#999', marginBottom: 8, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 }}>Servicios</Text>

                <View style={styles.menuItem}>
                  <Ionicons name="airplane-outline" size={22} color="#555" />
                  <View style={styles.menuItemContent}>
                    <Text style={styles.menuItemTitle}>Aéreo China</Text>
                  </View>
                  <Switch
                    value={notifPrefs.air}
                    onValueChange={(v) => updateNotifPref('air', v)}
                    trackColor={{ false: '#ddd', true: ORANGE + '80' }}
                    thumbColor={notifPrefs.air ? ORANGE : '#f4f3f4'}
                  />
                </View>

                <Divider style={styles.divider} />

                <View style={styles.menuItem}>
                  <Ionicons name="boat-outline" size={22} color="#555" />
                  <View style={styles.menuItemContent}>
                    <Text style={styles.menuItemTitle}>Marítimo China</Text>
                  </View>
                  <Switch
                    value={notifPrefs.maritime}
                    onValueChange={(v) => updateNotifPref('maritime', v)}
                    trackColor={{ false: '#ddd', true: ORANGE + '80' }}
                    thumbColor={notifPrefs.maritime ? ORANGE : '#f4f3f4'}
                  />
                </View>

                <Divider style={styles.divider} />

                <View style={styles.menuItem}>
                  <Ionicons name="cube-outline" size={22} color="#555" />
                  <View style={styles.menuItemContent}>
                    <Text style={styles.menuItemTitle}>Despacho Aduanal</Text>
                  </View>
                  <Switch
                    value={notifPrefs.dhl}
                    onValueChange={(v) => updateNotifPref('dhl', v)}
                    trackColor={{ false: '#ddd', true: ORANGE + '80' }}
                    thumbColor={notifPrefs.dhl ? ORANGE : '#f4f3f4'}
                  />
                </View>

                <Divider style={styles.divider} />

                <View style={styles.menuItem}>
                  <Ionicons name="home-outline" size={22} color="#555" />
                  <View style={styles.menuItemContent}>
                    <Text style={styles.menuItemTitle}>Terrestre USA / Suite</Text>
                  </View>
                  <Switch
                    value={notifPrefs.pobox}
                    onValueChange={(v) => updateNotifPref('pobox', v)}
                    trackColor={{ false: '#ddd', true: ORANGE + '80' }}
                    thumbColor={notifPrefs.pobox ? ORANGE : '#f4f3f4'}
                  />
                </View>
              </>
            )}
          </Card.Content>
        </Card>
        </>
        )}

        {/* Eliminar cuenta — acceso discreto (requisito Google Play / App Store) */}
        <TouchableOpacity
          style={{ alignItems: 'center', paddingVertical: 24, paddingHorizontal: 20 }}
          onPress={() => navigation.navigate('DeleteAccount', { user, token })}
        >
          <Text style={{ fontSize: 12, color: '#9CA3AF', textDecorationLine: 'underline' }}>
            Eliminar mi cuenta
          </Text>
        </TouchableOpacity>
      </ScrollView>

      {/* Modal Editar Teléfono */}
      <Modal visible={showEditPhoneModal} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Editar Teléfono</Text>
              <TouchableOpacity onPress={() => setShowEditPhoneModal(false)}>
                <Ionicons name="close" size={24} color={BLACK} />
              </TouchableOpacity>
            </View>

            <View style={styles.modalForm}>
              <Text style={styles.inputLabel}>Nuevo Teléfono</Text>
              <TextInput
                style={styles.inputFull}
                placeholder="Ej: +52 81 1234 5678"
                value={editPhone}
                onChangeText={setEditPhone}
                keyboardType="phone-pad"
              />

              <Text style={styles.inputLabel}>Contraseña (para confirmar)</Text>
              <TextInput
                style={styles.inputFull}
                placeholder="Tu contraseña actual"
                secureTextEntry
                value={editPassword}
                onChangeText={setEditPassword}
              />

              {twoFactorEnabled && (
                <>
                  <Text style={styles.inputLabel}>Código 2FA</Text>
                  <TextInput
                    style={styles.inputFull}
                    placeholder="Código de 6 dígitos"
                    value={edit2FACode}
                    onChangeText={setEdit2FACode}
                    keyboardType="number-pad"
                    maxLength={6}
                  />
                  <Text style={styles.helperText}>
                    Ingresa el código enviado a tu correo electrónico
                  </Text>
                </>
              )}

              <TouchableOpacity
                style={[styles.saveButton, savingEdit && styles.saveButtonDisabled]}
                onPress={handleSavePhone}
                disabled={savingEdit}
              >
                {savingEdit ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <Text style={styles.saveButtonText}>Guardar Teléfono</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal Datos de Empleado */}
      <Modal visible={showEmpModal} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>👤 Datos Personales</Text>
              <TouchableOpacity onPress={() => setShowEmpModal(false)}>
                <Ionicons name="close" size={24} color={BLACK} />
              </TouchableOpacity>
            </View>

            <View style={styles.modalForm}>
              <Text style={styles.inputLabel}>Contacto de emergencia — Nombre</Text>
              <TextInput
                style={styles.inputFull}
                placeholder="Ej: Laura Martínez"
                value={empForm.emgName}
                onChangeText={(v) => setEmpForm({ ...empForm, emgName: v })}
              />

              <Text style={styles.inputLabel}>Contacto de emergencia — Teléfono</Text>
              <TextInput
                style={styles.inputFull}
                placeholder="Ej: 8112345678"
                value={empForm.emgPhone}
                onChangeText={(v) => setEmpForm({ ...empForm, emgPhone: v })}
                keyboardType="phone-pad"
              />

              <Text style={styles.inputLabel}>Talla de camiseta</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 4 }}>
                {SHIRT_SIZES.map((s) => {
                  const on = empForm.shirtSize === s;
                  return (
                    <TouchableOpacity
                      key={s}
                      onPress={() => setEmpForm({ ...empForm, shirtSize: s })}
                      style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, borderWidth: 1, borderColor: on ? ORANGE : '#ccc', backgroundColor: on ? ORANGE : 'transparent' }}
                    >
                      <Text style={{ color: on ? '#fff' : '#555', fontWeight: '700', fontSize: 13 }}>{s}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={styles.inputLabel}>Talla de pantalón</Text>
              <TextInput
                style={styles.inputFull}
                placeholder="Ej: 30, 32, 36…"
                value={empForm.pantsSize}
                onChangeText={(v) => setEmpForm({ ...empForm, pantsSize: v })}
                keyboardType="numbers-and-punctuation"
              />

              <TouchableOpacity
                style={[styles.saveButton, savingEmp && styles.saveButtonDisabled]}
                onPress={saveEmployeeData}
                disabled={savingEmp}
              >
                {savingEmp ? <ActivityIndicator color="white" /> : <Text style={styles.saveButtonText}>Guardar</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal Editar REF */}
      <Modal visible={showEditRefModal} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Editar RFC</Text>
              <TouchableOpacity onPress={() => setShowEditRefModal(false)}>
                <Ionicons name="close" size={24} color={BLACK} />
              </TouchableOpacity>
            </View>

            <View style={styles.modalForm}>
              <Text style={styles.inputLabel}></Text>
              <TextInput
                style={styles.inputFull}
                placeholder="Ej: MICODIGO123"
                value={editRef}
                onChangeText={setEditRef}
                autoCapitalize="characters"
              />
              <Text style={styles.helperText}>
                Este código lo pueden usar otros usuarios para referirte como su asesor
              </Text>

              <TouchableOpacity
                style={[styles.saveButton, savingEdit && styles.saveButtonDisabled]}
                onPress={handleSaveRef}
                disabled={savingEdit}
              >
                {savingEdit ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <Text style={styles.saveButtonText}>Guardar Código</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* 🧾 Modal Datos Fiscales */}
      <Modal visible={showFiscalModal} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '90%' }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>🧾 Datos Fiscales</Text>
              <TouchableOpacity onPress={() => setShowFiscalModal(false)}>
                <Ionicons name="close" size={24} color={BLACK} />
              </TouchableOpacity>
            </View>

            {fiscalLoading ? (
              <View style={{ padding: 40, alignItems: 'center' }}>
                <ActivityIndicator size="large" color={ORANGE} />
                <Text style={{ marginTop: 12, color: '#666' }}>Cargando datos...</Text>
              </View>
            ) : (
              <ScrollView style={styles.modalForm}>
                <Text style={styles.inputLabel}>Razón Social *</Text>
                <TextInput
                  style={styles.inputFull}
                  placeholder="Nombre o razón social para facturar"
                  value={fiscalData.razon_social}
                  onChangeText={(text) => setFiscalData({ ...fiscalData, razon_social: text })}
                  autoCapitalize="characters"
                />

                <Text style={styles.inputLabel}>RFC *</Text>
                <TextInput
                  style={styles.inputFull}
                  placeholder="12 o 13 caracteres"
                  value={fiscalData.rfc}
                  onChangeText={(text) => setFiscalData({ ...fiscalData, rfc: text.toUpperCase() })}
                  autoCapitalize="characters"
                  maxLength={13}
                />

                <Text style={styles.inputLabel}>Código Postal Fiscal *</Text>
                <TextInput
                  style={styles.inputFull}
                  placeholder="5 dígitos"
                  value={fiscalData.codigo_postal}
                  onChangeText={(text) => setFiscalData({ ...fiscalData, codigo_postal: text.replace(/\D/g, '') })}
                  keyboardType="number-pad"
                  maxLength={5}
                />

                <Text style={styles.inputLabel}>Régimen Fiscal *</Text>
                <TouchableOpacity
                  style={styles.pickerButton}
                  onPress={() => {
                    setShowFiscalModal(false);
                    setTimeout(() => setShowRegimenPicker(true), 300);
                  }}
                >
                  <Text style={fiscalData.regimen_fiscal ? styles.pickerText : styles.pickerPlaceholder}>
                    {getRegimenNombre()}
                  </Text>
                  <Ionicons name="chevron-down" size={20} color="#666" />
                </TouchableOpacity>

                <Text style={styles.inputLabel}>Uso CFDI</Text>
                <TouchableOpacity
                  style={styles.pickerButton}
                  onPress={() => {
                    setShowFiscalModal(false);
                    setTimeout(() => setShowUsoCFDIPicker(true), 300);
                  }}
                >
                  <Text style={styles.pickerText}>
                    {getUsoCFDINombre()}
                  </Text>
                  <Ionicons name="chevron-down" size={20} color="#666" />
                </TouchableOpacity>

                <Text style={[styles.helperText, { marginTop: 12 }]}>
                  * Campos obligatorios para solicitar facturas
                </Text>

                <TouchableOpacity
                  style={[styles.saveButton, { marginTop: 20, marginBottom: 30 }, savingFiscal && styles.saveButtonDisabled]}
                  onPress={handleSaveFiscalData}
                  disabled={savingFiscal}
                >
                  {savingFiscal ? (
                    <ActivityIndicator color="white" />
                  ) : (
                    <Text style={styles.saveButtonText}>Guardar Datos Fiscales</Text>
                  )}
                </TouchableOpacity>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      {/* Modal Selector de Régimen Fiscal */}
      <Modal visible={showRegimenPicker} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '70%' }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Régimen Fiscal</Text>
              <TouchableOpacity onPress={() => {
                setShowRegimenPicker(false);
                setTimeout(() => setShowFiscalModal(true), 300);
              }}>
                <Ionicons name="close" size={24} color={BLACK} />
              </TouchableOpacity>
            </View>
            <FlatList
              data={regimenesFiscales}
              keyExtractor={(item) => item.clave}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={[
                    styles.pickerItem,
                    fiscalData.regimen_fiscal === item.clave && styles.pickerItemSelected
                  ]}
                  onPress={() => {
                    setFiscalData({ ...fiscalData, regimen_fiscal: item.clave });
                    setShowRegimenPicker(false);
                    setTimeout(() => setShowFiscalModal(true), 300);
                  }}
                >
                  <Text style={styles.pickerItemCode}>{item.clave}</Text>
                  <Text style={styles.pickerItemDesc}>{item.descripcion}</Text>
                </TouchableOpacity>
              )}
            />
          </View>
        </View>
      </Modal>

      {/* Modal Selector de Uso CFDI */}
      <Modal visible={showUsoCFDIPicker} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '70%' }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Uso CFDI</Text>
              <TouchableOpacity onPress={() => {
                setShowUsoCFDIPicker(false);
                setTimeout(() => setShowFiscalModal(true), 300);
              }}>
                <Ionicons name="close" size={24} color={BLACK} />
              </TouchableOpacity>
            </View>
            <FlatList
              data={usosCFDI}
              keyExtractor={(item) => item.clave}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={[
                    styles.pickerItem,
                    fiscalData.uso_cfdi === item.clave && styles.pickerItemSelected
                  ]}
                  onPress={() => {
                    setFiscalData({ ...fiscalData, uso_cfdi: item.clave });
                    setShowUsoCFDIPicker(false);
                    setTimeout(() => setShowFiscalModal(true), 300);
                  }}
                >
                  <Text style={styles.pickerItemCode}>{item.clave}</Text>
                  <Text style={styles.pickerItemDesc}>{item.descripcion}</Text>
                </TouchableOpacity>
              )}
            />
          </View>
        </View>
      </Modal>

      {/* Modal Cambiar Contraseña */}
      <Modal visible={showPasswordModal} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Cambiar Contraseña</Text>
              <TouchableOpacity onPress={() => setShowPasswordModal(false)}>
                <Ionicons name="close" size={24} color={BLACK} />
              </TouchableOpacity>
            </View>

            <View style={styles.modalForm}>
              <Text style={styles.inputLabel}>Contraseña Actual</Text>
              <View style={styles.passwordInput}>
                <TextInput
                  style={styles.input}
                  placeholder="Tu contraseña actual"
                  secureTextEntry={!showPasswords}
                  value={passwordForm.currentPassword}
                  onChangeText={(text) => setPasswordForm({ ...passwordForm, currentPassword: text })}
                />
                <TouchableOpacity onPress={() => setShowPasswords(!showPasswords)}>
                  <Ionicons 
                    name={showPasswords ? 'eye-off' : 'eye'} 
                    size={24} 
                    color="#666" 
                  />
                </TouchableOpacity>
              </View>

              <Text style={styles.inputLabel}>Nueva Contraseña</Text>
              <TextInput
                style={styles.inputFull}
                placeholder="Mínimo 8 caracteres"
                secureTextEntry={!showPasswords}
                value={passwordForm.newPassword}
                onChangeText={(text) => setPasswordForm({ ...passwordForm, newPassword: text })}
              />

              <Text style={styles.inputLabel}>Confirmar Nueva Contraseña</Text>
              <TextInput
                style={styles.inputFull}
                placeholder="Repite la nueva contraseña"
                secureTextEntry={!showPasswords}
                value={passwordForm.confirmPassword}
                onChangeText={(text) => setPasswordForm({ ...passwordForm, confirmPassword: text })}
              />

              <TouchableOpacity
                style={[styles.saveButton, saving && styles.saveButtonDisabled]}
                onPress={handleChangePassword}
                disabled={saving}
              >
                {saving ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <Text style={styles.saveButtonText}>Cambiar Contraseña</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal PIN de Supervisor */}
      <Modal visible={showPinModal} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>🔐 PIN de Supervisor</Text>
              <TouchableOpacity onPress={() => setShowPinModal(false)}>
                <Ionicons name="close" size={24} color={BLACK} />
              </TouchableOpacity>
            </View>

            <View style={styles.modalForm}>
              <Text style={styles.helperText}>
                Muestra este código QR al lector del CEDIS para autorizar operaciones especiales (recepción de guías DHL, etc.). Cada uso queda registrado con tu nombre.
              </Text>

              {loadingPinCode ? (
                <View style={{ alignItems: 'center', padding: 24 }}>
                  <ActivityIndicator color={ORANGE} />
                </View>
              ) : supervisorPinCode ? (
                <>
                  <View style={{ alignItems: 'center', padding: 16, backgroundColor: '#fff', borderRadius: 12, marginVertical: 12 }}>
                    <QRCode value={supervisorPinCode} size={240} />
                  </View>
                  <Text style={{ fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace', fontSize: 12, textAlign: 'center', color: '#444', marginTop: 4 }}>
                    {supervisorPinCode}
                  </Text>
                  <Text style={{ fontSize: 11, color: '#888', textAlign: 'center', marginTop: 6 }}>
                    No compartas este código. Si lo pierdes, solicita uno nuevo a tu administrador.
                  </Text>
                </>
              ) : (
                <View style={{ alignItems: 'center', padding: 24 }}>
                  <Ionicons name="alert-circle-outline" size={48} color="#999" />
                  <Text style={{ textAlign: 'center', color: '#666', marginTop: 12, fontSize: 14 }}>
                    Aún no tienes un código de supervisor asignado.{'\n'}
                    Solicita a tu administrador que te lo genere.
                  </Text>
                </View>
              )}

              <TouchableOpacity
                style={[styles.saveButton, { backgroundColor: ORANGE, marginTop: 16 }]}
                onPress={() => setShowPinModal(false)}
              >
                <Text style={styles.saveButtonText}>Cerrar</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal PIN de Administrador (6 dígitos) */}
      <Modal visible={showAdminPinModal} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>🔢 PIN de Administrador</Text>
              <TouchableOpacity onPress={() => setShowAdminPinModal(false)}>
                <Ionicons name="close" size={24} color={BLACK} />
              </TouchableOpacity>
            </View>
            <View style={styles.modalForm}>
              <Text style={styles.helperText}>
                PIN de 6 dígitos numéricos para autorizar operaciones administrativas. No lo compartas.
              </Text>
              {adminPinCode ? (
                <View style={{ alignItems: 'center', marginVertical: 12 }}>
                  <Text style={{ fontSize: 12, color: '#888' }}>Tu PIN actual</Text>
                  <Text style={{ fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace', fontSize: 34, letterSpacing: 8, fontWeight: '800', color: BLACK, marginTop: 4 }}>
                    {adminPinCode}
                  </Text>
                </View>
              ) : (
                <Text style={{ textAlign: 'center', color: '#666', marginVertical: 12 }}>Aún no tienes PIN. Crea uno.</Text>
              )}
              <Text style={[styles.helperText, { marginTop: 6 }]}>{adminPinCode ? 'Escribe uno nuevo para cambiarlo:' : 'Escribe tu PIN de 6 dígitos:'}</Text>
              <TextInput
                style={[styles.input, { textAlign: 'center', fontSize: 26, letterSpacing: 8, fontWeight: '700' }]}
                value={adminPinInput}
                onChangeText={t => setAdminPinInput(t.replace(/\D/g, '').slice(0, 6))}
                keyboardType="number-pad"
                maxLength={6}
                placeholder="••••••"
                placeholderTextColor="#bbb"
                secureTextEntry={false}
              />
              <TouchableOpacity
                style={[styles.saveButton, { backgroundColor: ORANGE, marginTop: 16 }, (adminPinInput.length !== 6 || adminPinSaving) && { opacity: 0.5 }]}
                onPress={saveAdminPin}
                disabled={adminPinInput.length !== 6 || adminPinSaving}
              >
                {adminPinSaving ? <ActivityIndicator color="white" /> : <Text style={styles.saveButtonText}>{adminPinCode ? 'Cambiar PIN' : 'Guardar PIN'}</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal Políticas GEX Automático */}
      <Modal visible={gexPolicyModalVisible} animationType="slide" presentationStyle="pageSheet">
        <View style={{ flex: 1, backgroundColor: '#fff' }}>
          <View style={{ backgroundColor: ORANGE, padding: 16, paddingTop: 50, flexDirection: 'row', alignItems: 'center' }}>
            <TouchableOpacity onPress={() => setGexPolicyModalVisible(false)}>
              <Ionicons name="close" size={24} color="white" />
            </TouchableOpacity>
            <Text style={{ color: 'white', fontSize: 18, fontWeight: '700', marginLeft: 12, flex: 1 }}>Contrato GEX Automático</Text>
          </View>
          <ScrollView
            style={{ flex: 1, padding: 16 }}
            onScroll={({ nativeEvent }) => {
              const { layoutMeasurement, contentOffset, contentSize } = nativeEvent;
              if (layoutMeasurement.height + contentOffset.y >= contentSize.height - 50) setGexPolicyScrolled(true);
            }}
            scrollEventThrottle={16}
          >
            <Text style={{ fontSize: 16, fontWeight: '700', textAlign: 'center', marginBottom: 16 }}>
              CONTRATO DE GARANTÍA EXTENDIDA DE TIEMPO DE ENTREGA - MODALIDAD AUTOMÁTICA
            </Text>
            <Text style={{ fontSize: 13, color: '#333', lineHeight: 20, marginBottom: 12 }}>
              En Logisti-k Systems Development S.A. de C.V. (en adelante "Grupo LSD") nos preocupamos por que nuestros clientes reciban sus cargas en tiempo, forma y en sus mejores condiciones. El presente contrato establece los términos de la contratación automática de la Garantía Extendida de Tiempo de Entrega (en adelante "GEX") para todos los embarques del Cliente.
            </Text>
            <Text style={{ fontSize: 14, fontWeight: '700', color: ORANGE, marginBottom: 4 }}>CLÁUSULA PRIMERA: OBJETO</Text>
            <Text style={{ fontSize: 13, color: '#333', lineHeight: 20, marginBottom: 12 }}>
              El Cliente autoriza que en cada nuevo embarque registrado en la plataforma EntregaX se contrate automáticamente la Garantía Extendida de Tiempo de Entrega de 90 días naturales. El costo de cada póliza será calculado al momento del registro del embarque con base en el valor declarado de la mercancía y el tipo de cambio vigente, y se sumará al saldo pendiente del embarque correspondiente.
            </Text>
            <Text style={{ fontSize: 14, fontWeight: '700', color: ORANGE, marginBottom: 4 }}>CLÁUSULA SEGUNDA: VIGENCIA DEL CONTRATO</Text>
            <Text style={{ fontSize: 13, color: '#333', lineHeight: 20, marginBottom: 12 }}>
              El presente contrato tiene vigencia indefinida a partir de la fecha de firma. Permanecerá activo mientras el Cliente mantenga habilitada la opción de GEX Automático en su perfil. El Cliente podrá desactivar esta funcionalidad en cualquier momento desde la configuración de su perfil, sin penalización alguna. La desactivación surtirá efecto para los embarques registrados a partir de ese momento, sin afectar las pólizas ya contratadas.
            </Text>
            <Text style={{ fontSize: 14, fontWeight: '700', color: ORANGE, marginBottom: 4 }}>CLÁUSULA TERCERA: CÁLCULO DEL COSTO</Text>
            <Text style={{ fontSize: 13, color: '#333', lineHeight: 20, marginBottom: 12 }}>
              El costo de cada póliza GEX se calculará como el 5% del valor asegurado en MXN (valor de factura en USD multiplicado por el tipo de cambio vigente) más una cuota fija de $625.00 MXN. El valor de la mercancía será determinado por el valor declarado en cada embarque individual.
            </Text>
            <Text style={{ fontSize: 14, fontWeight: '700', color: ORANGE, marginBottom: 4 }}>CLÁUSULA CUARTA: COBERTURA</Text>
            <Text style={{ fontSize: 13, color: '#333', lineHeight: 20, marginBottom: 12 }}>
              Cada póliza GEX contratada automáticamente cubrirá el tiempo de entrega de hasta 90 días naturales contados a partir de la fecha de embarque. En caso de incumplimiento del plazo, el Cliente podrá iniciar un proceso de reclamación presentando la factura original.
            </Text>
            <Text style={{ fontSize: 14, fontWeight: '700', color: ORANGE, marginBottom: 4 }}>CLÁUSULA QUINTA: EXCLUSIONES</Text>
            <Text style={{ fontSize: 13, color: '#333', lineHeight: 20, marginBottom: 4 }}>• Retrasos por trámites aduanales o retenciones gubernamentales.</Text>
            <Text style={{ fontSize: 13, color: '#333', lineHeight: 20, marginBottom: 4 }}>• Fraude o negligencia del Cliente.</Text>
            <Text style={{ fontSize: 13, color: '#333', lineHeight: 20, marginBottom: 4 }}>• Mercancía perecedera o de naturaleza frágil no declarada.</Text>
            <Text style={{ fontSize: 13, color: '#333', lineHeight: 20, marginBottom: 4 }}>• Guerras, actos de terrorismo o desastres naturales.</Text>
            <Text style={{ fontSize: 13, color: '#333', lineHeight: 20, marginBottom: 12 }}>• Mercancía prohibida o restringida por la ley.</Text>
            <Text style={{ fontSize: 14, fontWeight: '700', color: ORANGE, marginBottom: 4 }}>CLÁUSULA SEXTA: CANCELACIÓN</Text>
            <Text style={{ fontSize: 13, color: '#333', lineHeight: 20, marginBottom: 24 }}>
              El Cliente puede cancelar este contrato en cualquier momento desactivando la opción "GEX Automático" en su perfil de usuario. Las pólizas ya generadas no serán canceladas y mantendrán su cobertura hasta el vencimiento del plazo de 90 días de cada embarque.
            </Text>
          </ScrollView>
          {!gexPolicyScrolled && (
            <View style={{ backgroundColor: '#FFEBEE', padding: 12, marginHorizontal: 16, borderRadius: 8 }}>
              <Text style={{ color: '#D32F2F', fontSize: 13, textAlign: 'center' }}>⚠️ Desplázate hacia abajo para leer todo el contrato</Text>
            </View>
          )}
          <View style={{ padding: 16, borderTopWidth: 1, borderTopColor: '#eee' }}>
            <TouchableOpacity
              onPress={() => setGexPolicyAccepted(!gexPolicyAccepted)}
              disabled={!gexPolicyScrolled}
              style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 16, opacity: gexPolicyScrolled ? 1 : 0.4 }}
            >
              <View style={{ width: 22, height: 22, borderRadius: 4, borderWidth: 2, borderColor: gexPolicyAccepted ? ORANGE : '#999', backgroundColor: gexPolicyAccepted ? ORANGE : 'transparent', alignItems: 'center', justifyContent: 'center', marginRight: 10 }}>
                {gexPolicyAccepted && <Ionicons name="checkmark" size={16} color="white" />}
              </View>
              <Text style={{ flex: 1, fontSize: 13, color: '#333' }}>He leído y acepto los términos del contrato de Garantía Extendida Automática con vigencia indefinida</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => confirmGexAutoToggle(true)}
              disabled={!gexPolicyAccepted || gexAutoLoading}
              style={{ backgroundColor: gexPolicyAccepted ? '#10B981' : '#ccc', borderRadius: 12, padding: 16, alignItems: 'center' }}
            >
              <Text style={{ color: 'white', fontSize: 16, fontWeight: '700' }}>
                {gexAutoLoading ? 'Activando...' : '✓ Activar GEX Automático'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Modal verificación WhatsApp */}
      <Modal visible={showPhoneVerifModal} animationType="slide" transparent>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', padding: 24 }}>
          <View style={{ backgroundColor: '#fff', borderRadius: 16, padding: 24, width: '100%' }}>
            <Text style={{ fontSize: 18, fontWeight: '700', color: BLACK, marginBottom: 8 }}>
              📱 Verificar WhatsApp
            </Text>
            {!phoneVerifSent ? (
              <>
                <Text style={{ color: '#555', marginBottom: 20, lineHeight: 20 }}>
                  Para activar notificaciones por WhatsApp necesitas verificar tu número.{'\n\n'}
                  Te enviaremos un código de 6 dígitos al número:{'\n'}
                  <Text style={{ fontWeight: '700', color: BLACK }}>{user.phone || '(sin teléfono)'}</Text>
                </Text>
                {!user.phone && (
                  <Text style={{ color: '#e53935', marginBottom: 16, fontSize: 13 }}>
                    ⚠️ Primero agrega un número en tu perfil.
                  </Text>
                )}
                <TouchableOpacity
                  onPress={handleSendPhoneVerifCode}
                  disabled={phoneVerifSending || !user.phone}
                  style={{ backgroundColor: user.phone ? '#25D366' : '#ccc', borderRadius: 10, padding: 14, alignItems: 'center', marginBottom: 12 }}>
                  <Text style={{ color: '#fff', fontWeight: '700' }}>
                    {phoneVerifSending ? 'Enviando...' : 'Enviar código por WhatsApp'}
                  </Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <Text style={{ color: '#555', marginBottom: 16, lineHeight: 20 }}>
                  Código enviado a <Text style={{ fontWeight: '700' }}>{user.phone}</Text>.{'\n'}Ingresa los 6 dígitos:
                </Text>
                <TextInput
                  value={phoneVerifCode}
                  onChangeText={setPhoneVerifCode}
                  placeholder="000000"
                  keyboardType="number-pad"
                  maxLength={6}
                  style={{ borderWidth: 1, borderColor: '#ddd', borderRadius: 10, padding: 14, fontSize: 24, textAlign: 'center', letterSpacing: 8, marginBottom: 12 }}
                />
                <TouchableOpacity
                  onPress={handleVerifyPhoneCode}
                  disabled={phoneVerifVerifying || phoneVerifCode.length !== 6}
                  style={{ backgroundColor: phoneVerifCode.length === 6 ? ORANGE : '#ccc', borderRadius: 10, padding: 14, alignItems: 'center', marginBottom: 8 }}>
                  <Text style={{ color: '#fff', fontWeight: '700' }}>
                    {phoneVerifVerifying ? 'Verificando...' : 'Verificar código'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={handleSendPhoneVerifCode} disabled={phoneVerifSending}>
                  <Text style={{ color: ORANGE, textAlign: 'center', fontSize: 13, marginBottom: 4 }}>
                    {phoneVerifSending ? 'Reenviando...' : 'Reenviar código'}
                  </Text>
                </TouchableOpacity>
              </>
            )}
            <TouchableOpacity onPress={() => setShowPhoneVerifModal(false)} style={{ marginTop: 8 }}>
              <Text style={{ color: '#999', textAlign: 'center' }}>Cancelar</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* ── Modal: Activar / Desactivar 2FA ──────────────────────────── */}
      <Modal visible={show2FAModal} animationType="slide" transparent>
        <View style={modalStyles.overlay}>
          <View style={modalStyles.sheet}>
            <Text style={modalStyles.title}>
              {twoFAAction === 'enable' ? '🔐 Activar 2FA' : '🔓 Desactivar 2FA'}
            </Text>
            <Text style={modalStyles.subtitle}>
              {twoFAAction === 'enable'
                ? 'Protege tu cuenta con verificación en dos pasos via WhatsApp.'
                : 'Se desactivará la verificación en dos pasos.'}
            </Text>

            <Text style={modalStyles.label}>Contraseña actual</Text>
            <TextInput
              style={modalStyles.input}
              secureTextEntry
              value={twoFAPassword}
              onChangeText={setTwoFAPassword}
              placeholder="Tu contraseña"
            />

            {!twoFACodeSent ? (
              <TouchableOpacity
                style={[modalStyles.btn, { backgroundColor: ORANGE, marginBottom: 8 }]}
                onPress={handleSend2FACode}
                disabled={twoFASending || !twoFAPassword}
              >
                <Text style={modalStyles.btnText}>
                  {twoFASending ? 'Enviando...' : 'Enviar código por WhatsApp'}
                </Text>
              </TouchableOpacity>
            ) : (
              <>
                <Text style={modalStyles.label}>Código recibido (6 dígitos)</Text>
                <TextInput
                  style={modalStyles.input}
                  keyboardType="number-pad"
                  maxLength={6}
                  value={twoFACode}
                  onChangeText={setTwoFACode}
                  placeholder="000000"
                />
                <TouchableOpacity
                  style={[modalStyles.btn, { backgroundColor: ORANGE }]}
                  onPress={handleConfirm2FA}
                  disabled={twoFASaving}
                >
                  <Text style={modalStyles.btnText}>
                    {twoFASaving ? 'Procesando...' : twoFAAction === 'enable' ? 'Activar 2FA' : 'Desactivar 2FA'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={handleSend2FACode} disabled={twoFASending} style={{ marginTop: 8 }}>
                  <Text style={{ color: ORANGE, textAlign: 'center', fontSize: 13 }}>
                    {twoFASending ? 'Reenviando...' : 'Reenviar código'}
                  </Text>
                </TouchableOpacity>
              </>
            )}
            <TouchableOpacity onPress={() => setShow2FAModal(false)} style={{ marginTop: 12 }}>
              <Text style={{ color: '#999', textAlign: 'center' }}>Cancelar</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* ── Modal: Cambiar correo electrónico ────────────────────────── */}
      <Modal visible={showChangeEmailModal} animationType="slide" transparent>
        <View style={modalStyles.overlay}>
          <View style={modalStyles.sheet}>
            <Text style={modalStyles.title}>✉️ Cambiar correo</Text>
            {!isPhoneVerified ? (
              <>
                <Text style={{ color: '#c00', textAlign: 'center', marginBottom: 16 }}>
                  Debes verificar tu número de teléfono antes de poder cambiar el correo.
                </Text>
                <TouchableOpacity onPress={() => setShowChangeEmailModal(false)} style={[modalStyles.btn, { backgroundColor: '#eee' }]}>
                  <Text style={{ color: BLACK, textAlign: 'center', fontWeight: '600' }}>Entendido</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <Text style={modalStyles.subtitle}>
                  Se requiere contraseña{twoFactorEnabled ? ' y código 2FA' : ''}. Recibirás una notificación por WhatsApp y correo.
                </Text>

                <Text style={modalStyles.label}>Nuevo correo electrónico</Text>
                <TextInput
                  style={modalStyles.input}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  value={changeEmailNew}
                  onChangeText={setChangeEmailNew}
                  placeholder="nuevo@correo.com"
                />

                <Text style={modalStyles.label}>Contraseña actual</Text>
                <TextInput
                  style={modalStyles.input}
                  secureTextEntry
                  value={changeEmailPassword}
                  onChangeText={setChangeEmailPassword}
                  placeholder="Tu contraseña"
                />

                {twoFactorEnabled && (
                  <>
                    {!changeEmailCodeSent ? (
                      <TouchableOpacity
                        style={[modalStyles.btn, { backgroundColor: '#555', marginBottom: 8 }]}
                        onPress={handleSendEmailChangeCode}
                        disabled={changeEmailSaving}
                      >
                        <Text style={modalStyles.btnText}>
                          {changeEmailSaving ? 'Enviando...' : 'Enviar código 2FA por WhatsApp'}
                        </Text>
                      </TouchableOpacity>
                    ) : (
                      <>
                        <Text style={modalStyles.label}>Código 2FA (6 dígitos)</Text>
                        <TextInput
                          style={modalStyles.input}
                          keyboardType="number-pad"
                          maxLength={6}
                          value={changeEmailCode}
                          onChangeText={setChangeEmailCode}
                          placeholder="000000"
                        />
                      </>
                    )}
                  </>
                )}

                <TouchableOpacity
                  style={[modalStyles.btn, { backgroundColor: ORANGE }]}
                  onPress={handleSaveEmail}
                  disabled={changeEmailSaving || (twoFactorEnabled && !changeEmailCodeSent)}
                >
                  <Text style={modalStyles.btnText}>
                    {changeEmailSaving ? 'Guardando...' : 'Cambiar correo'}
                  </Text>
                </TouchableOpacity>
              </>
            )}
            <TouchableOpacity onPress={() => setShowChangeEmailModal(false)} style={{ marginTop: 12 }}>
              <Text style={{ color: '#999', textAlign: 'center' }}>Cancelar</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

    </View>
  );
}

const modalStyles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: 'white', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 24, paddingBottom: 40 },
  title: { fontSize: 20, fontWeight: 'bold', color: BLACK, marginBottom: 6 },
  subtitle: { fontSize: 14, color: '#666', marginBottom: 16 },
  label: { fontSize: 13, color: '#555', fontWeight: '600', marginBottom: 4, marginTop: 12 },
  input: { borderWidth: 1, borderColor: '#ddd', borderRadius: 10, padding: 12, fontSize: 15, backgroundColor: '#fafafa' },
  btn: { borderRadius: 12, paddingVertical: 14, marginTop: 16 },
  btnText: { color: 'white', fontWeight: 'bold', textAlign: 'center', fontSize: 16 },
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f5f5f5',
  },
  appbar: {
    backgroundColor: BLACK,
  },
  appbarTitle: {
    color: 'white',
    fontWeight: 'bold',
  },
  content: {
    padding: 16,
    paddingBottom: 40,
  },
  card: {
    marginBottom: 16,
    backgroundColor: 'white',
  },
  profileHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatarContainer: {
    width: 70,
    height: 70,
    borderRadius: 35,
    backgroundColor: ORANGE,
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
    position: 'relative',
  },
  avatarImage: {
    width: 70,
    height: 70,
    borderRadius: 35,
  },
  avatarText: {
    fontSize: 28,
    fontWeight: 'bold',
    color: 'white',
  },
  avatarOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 35,
  },
  cameraIconContainer: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    backgroundColor: '#333',
    borderRadius: 12,
    width: 24,
    height: 24,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: 'white',
  },
  profileInfo: {
    marginLeft: 16,
    flex: 1,
  },
  profileName: {
    fontSize: 20,
    fontWeight: 'bold',
    color: BLACK,
  },
  profileEmail: {
    fontSize: 14,
    color: '#666',
    marginTop: 2,
  },
  profileBoxId: {
    fontSize: 14,
    color: ORANGE,
    fontWeight: '600',
    marginTop: 4,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#666',
    marginBottom: 8,
    marginTop: 8,
    textTransform: 'uppercase',
  },
  verificationRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  verificationInfo: {
    flex: 1,
    marginLeft: 16,
  },
  verificationTitle: {
    fontSize: 18,
    fontWeight: 'bold',
  },
  verificationSubtitle: {
    fontSize: 14,
    color: '#666',
    marginTop: 2,
  },
  verifyButton: {
    backgroundColor: ORANGE,
    padding: 12,
    borderRadius: 8,
    marginTop: 16,
    alignItems: 'center',
  },
  verifyButtonText: {
    color: 'white',
    fontWeight: 'bold',
    fontSize: 14,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
  },
  menuItemContent: {
    flex: 1,
    marginLeft: 16,
  },
  menuItemTitle: {
    fontSize: 16,
    color: BLACK,
    fontWeight: '500',
  },
  menuItemSubtitle: {
    fontSize: 12,
    color: '#666',
    marginTop: 2,
  },
  divider: {
    marginVertical: 8,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 12,
  },
  infoLabel: {
    fontSize: 14,
    color: '#666',
  },
  infoValue: {
    fontSize: 14,
    color: BLACK,
    fontWeight: '500',
  },
  editableValue: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  helperText: {
    fontSize: 12,
    color: '#666',
    marginTop: 6,
    fontStyle: 'italic',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    padding: 20,
  },
  modalContent: {
    backgroundColor: 'white',
    borderRadius: 16,
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#eee',
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: BLACK,
  },
  modalForm: {
    padding: 16,
  },
  inputLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: '#333',
    marginBottom: 6,
    marginTop: 12,
  },
  passwordInput: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    paddingHorizontal: 12,
    backgroundColor: '#fafafa',
  },
  input: {
    flex: 1,
    padding: 12,
    fontSize: 16,
  },
  inputFull: {
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    padding: 12,
    fontSize: 16,
    backgroundColor: '#fafafa',
  },
  saveButton: {
    backgroundColor: ORANGE,
    padding: 16,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 24,
  },
  saveButtonDisabled: {
    opacity: 0.7,
  },
  saveButtonText: {
    color: 'white',
    fontSize: 16,
    fontWeight: 'bold',
  },
  // Estilos de Asesor
  advisorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  advisorInfo: {
    flex: 1,
  },
  advisorName: {
    fontSize: 16,
    fontWeight: '600',
    color: BLACK,
  },
  advisorEmail: {
    fontSize: 14,
    color: '#666',
  },
  advisorCode: {
    fontSize: 12,
    color: ORANGE,
    marginTop: 2,
  },
  changeAdvisorButton: {
    marginTop: 12,
    paddingVertical: 8,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: ORANGE,
    borderRadius: 8,
  },
  changeAdvisorText: {
    color: ORANGE,
    fontWeight: '600',
  },
  advisorModalSubtitle: {
    fontSize: 14,
    color: '#666',
    marginBottom: 16,
    textAlign: 'center',
  },
  loadingContainer: {
    padding: 40,
    alignItems: 'center',
  },
  loadingText: {
    marginTop: 12,
    color: '#666',
  },
  emptyContainer: {
    padding: 40,
    alignItems: 'center',
  },
  emptyText: {
    marginTop: 12,
    color: '#999',
    fontSize: 16,
  },
  advisorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    backgroundColor: '#fafafa',
    borderRadius: 12,
    marginBottom: 10,
    gap: 12,
  },
  advisorCardSelected: {
    backgroundColor: '#E8F5E9',
    borderWidth: 1,
    borderColor: '#4CAF50',
  },
  advisorCardInfo: {
    flex: 1,
  },
  advisorCardName: {
    fontSize: 16,
    fontWeight: '600',
    color: BLACK,
  },
  advisorCardEmail: {
    fontSize: 13,
    color: '#666',
  },
  advisorCardMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
    gap: 4,
  },
  advisorCardCode: {
    fontSize: 12,
    color: '#666',
  },
  advisorCardClients: {
    fontSize: 12,
    color: '#666',
  },
  // 🧾 Estilos para datos fiscales
  pickerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#f5f5f5',
    borderRadius: 8,
    padding: 14,
    marginBottom: 12,
  },
  pickerText: {
    fontSize: 14,
    color: BLACK,
    flex: 1,
  },
  pickerPlaceholder: {
    fontSize: 14,
    color: '#999',
    flex: 1,
  },
  pickerItem: {
    padding: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#eee',
  },
  pickerItemSelected: {
    backgroundColor: '#FFF3E0',
  },
  pickerItemCode: {
    fontSize: 14,
    fontWeight: '600',
    color: ORANGE,
    marginBottom: 4,
  },
  pickerItemDesc: {
    fontSize: 13,
    color: '#666',
  },
});
