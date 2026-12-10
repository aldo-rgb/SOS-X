// ============================================
// PACKAGE DETAIL SCREEN
// Pantalla de detalles de paquete PO Box USA
// ============================================

import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Image,
  Dimensions,
  ActivityIndicator,
  TouchableOpacity,
  Modal,
  Alert,
} from 'react-native';
import {
  Appbar,
  Card,
  Divider,
  Button,
  Chip,
} from 'react-native-paper';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { API_URL, Package } from '../services/api';
import { shortPqtxGuide } from '../utils/pqtx';
import { usePaymentStatus } from '../hooks/usePaymentStatus';
import * as DocumentPicker from 'expo-document-picker';

const ORANGE = '#F05A28';
const BLACK = '#111111';
const PURPLE = '#9C27B0';
const { width } = Dimensions.get('window');

type RootStackParamList = {
  Home: { user: any; token: string };
  PackageDetail: { package: Package; user: any; token: string };
  GEXContract: { package: Package; user: any; token: string; childPackages?: ChildPackage[] };
};

type Props = NativeStackScreenProps<RootStackParamList, 'PackageDetail'>;

// Interface para paquetes hijos
interface ChildPackage {
  id: number;
  tracking: string;
  trackingCourier?: string;
  boxNumber: number;
  weight: number;
  dimensions?: {
    length: number;
    width: number;
    height: number;
    formatted?: string;
  };
  status: string;
  imageUrl?: string;
  poboxVentaUsd?: number | null;
  poboxTarifaNivel?: number | null;
}

interface PackageDetails {
  id: number;
  tracking_internal: string;
  tracking_provider?: string;
  international_tracking?: string;
  child_no?: string | null;
  dhl_awb?: string;
  description?: string;
  weight?: number;
  dimensions?: string | {
    length?: number;
    width?: number;
    height?: number;
  };
  cbm?: number;
  declared_value?: number;
  status: string;
  carrier?: string;
  national_carrier?: string;
  national_tracking?: string;
  national_folio_porte?: string;
  image_url?: string;
  has_gex?: boolean;
  gex_folio?: string;
  gex_insurance_cost?: number;
  gex_fixed_cost?: number;
  gex_total_cost?: number;
  // Multi-guía
  is_master?: boolean;
  total_boxes?: number;
  // Costos
  assigned_cost_mxn?: number;
  saldo_pendiente?: number;
  monto_pagado?: number;
  client_paid?: boolean;
  payment_status?: string;
  pobox_service_cost?: number;
  pobox_cost_usd?: number;
  pobox_venta_usd?: number;
  pobox_tarifa_nivel?: number;
  registered_exchange_rate?: number;
  national_shipping_cost?: number;
  // Cargos extra (guias_ajustes_financieros): cargo_extra suma, descuento resta
  extra_charges_total?: number;
  extra_charges_desc?: string;
  // Servicio / ruta
  service_type?: string;
  air_source?: string;
  // Instrucciones de entrega
  delivery_instructions?: string;
  assigned_address_id?: number;
  national_delivery_zip?: string;
  assigned_address?: {
    zip?: string;
    city?: string;
    street?: string;
    neighborhood?: string;
    exterior_number?: string;
    interior_number?: string;
    state?: string;
    reference?: string;
    recipient_name?: string;
    alias?: string;
    phone?: string;
  } | null;
  // Fechas
  created_at?: string;
  updated_at?: string;
}

interface PackageMovement {
  id: number;
  status: string;
  status_label?: string;
  notes?: string | null;
  created_at: string;
  created_by_name?: string | null;
}

// 💰 Tarifas PO Box por nivel (USD)
const TARIFAS_POBOX_USD: Record<number, number> = { 1: 19.99, 2: 29.99, 3: 49.99, 4: 750 };

// 🚚 Nombres legibles de paqueterías
const CARRIER_DISPLAY_NAMES: Record<string, string> = {
  paquete_express: 'Paquete Express',
  paquete_express_pc: 'Paquete Express (Por Cobrar)',
  entregax_local: 'EntregaX Local',
  entregax_local_mty: 'EntregaX Local MTY',
  entregax_local_cdmx: 'EntregaX Local CDMX',
  fedex: 'FedEx',
  estafeta: 'Estafeta',
  dhl: 'DHL',
  ups: 'UPS',
  pickup_hidalgo: 'Recoger en Sucursal',
};

export default function PackageDetailScreen({ navigation, route }: Props) {
  const { package: pkg, user, token } = route.params;
  const { gexEnabled, entregaxPaymentsEnabled, isEntregaxPaymentEnabledFor } = usePaymentStatus();
  const entregaxPayForThis = isEntregaxPaymentEnabledFor((pkg as any)?.servicio || (pkg as any)?.shipment_type);
  const [loading, setLoading] = useState(true);
  const [details, setDetails] = useState<PackageDetails | null>(null);
  const [imageLoadError, setImageLoadError] = useState(false);
  const [childPackages, setChildPackages] = useState<ChildPackage[]>([]);
  const [selectedChildImage, setSelectedChildImage] = useState<string | null>(null);
  const [showChildren, setShowChildren] = useState(false);
  const [movementsOpen, setMovementsOpen] = useState(false);
  const [movementsLoading, setMovementsLoading] = useState(false);
  const [movementsError, setMovementsError] = useState<string | null>(null);

  // ── Guía nacional propia del cliente (tarea 718) ──────────────────────────
  // Esto ya existía en el portal web y en la pantalla del asesor, pero NO en la
  // app del cliente, que es justo donde Christian González lo buscó. El
  // endpoint y el módulo de etiquetado ya estaban: faltaba la puerta de este
  // lado.
  const [subiendoGuia, setSubiendoGuia] = useState(false);
  const [deshaciendoRepack, setDeshaciendoRepack] = useState(false);

  /**
   * Puede subir la suya mientras el envío no haya salido y la etiqueta no sea
   * NUESTRA. Puede reemplazar la que él mismo subió —se equivocó de archivo, la
   * paquetería se la cambió— pero no pisar una que EntregaX ya generó y pagó.
   *
   * Mismo criterio que puedeSubirGuiaPropia() en el portal web. Si cambia allá,
   * cambia aquí.
   */
  const puedeSubirGuiaPropia = (): boolean => {
    const d: any = details || {};
    // FCL NO: un contenedor vive en `containers` y su id COLISIONA con el de
    // packages, así que mandarlo por la ruta de paquetes le escribiría la
    // etiqueta a la guía de otro cliente que por casualidad tenga ese número.
    const svc = String(d.service_type || (pkg as any)?.shipment_type || (pkg as any)?.servicio || '').toLowerCase();
    if (svc.includes('fcl')) return false;

    const estado = String(d.status || (pkg as any)?.status || '');
    if (['delivered', 'out_for_delivery', 'sent', 'returned_to_warehouse'].includes(estado)) return false;

    const fuente = String(d.nationalLabelInfo?.source || d.national_label_source || '').toLowerCase();
    if (fuente === 'generated') return false;
    // national_tracking sin etiqueta propia = paquetería ya contratada por nosotros.
    if (d.national_tracking && fuente !== 'uploaded') return false;
    return true;
  };

  const subirGuiaPropia = async () => {
    try {
      const sel = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf', 'image/png', 'image/jpeg'],
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (sel.canceled) return;
      const archivos = (sel.assets || []).map((a: any) => ({
        uri: a.uri, name: a.name || 'guia', mimeType: a.mimeType,
      }));
      if (archivos.length === 0) return;

      setSubiendoGuia(true);
      const fd = new FormData();
      archivos.forEach(f => fd.append('files', {
        uri: f.uri, name: f.name, type: f.mimeType || 'application/octet-stream',
      } as any));

      // Cada servicio vive en su tabla y tiene su propia ruta, igual que en el
      // panel del asesor y en la web.
      const svc = String((details as any)?.service_type || (pkg as any)?.shipment_type || (pkg as any)?.servicio || '').toLowerCase();
      const base = svc.includes('sea') || svc.includes('maritim') ? 'maritime'
        : svc.includes('dhl') ? 'dhl'
        : 'packages';

      const r = await fetch(`${API_URL}/api/${base}/${pkg.id}/national-guide`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || `Error ${r.status}`);
      }
      Alert.alert('Listo', 'Tu guía quedó subida. La usaremos para enviar tu paquete.');
      navigation.goBack();
    } catch (e: any) {
      Alert.alert('No se pudo subir', e?.message || 'Intenta de nuevo');
    } finally {
      setSubiendoGuia(false);
    }
  };
  const [movements, setMovements] = useState<PackageMovement[]>([]);

  // 📦 Detectar si es un paquete REPACK (consolidación física = 1 caja)
  const isRepackPackage = (): boolean => {
    const tracking = details?.tracking_internal || pkg.tracking_internal || '';
    return tracking.includes('REPACK') || tracking.startsWith('US-REPACK');
  };

  // 🚚 Detectar si es Pick Up (el cliente recoge en sucursal, no paga servicio PO Box)
  const isPickUpService = (): boolean => {
    const carrier = details?.carrier || (pkg as any).carrier || '';
    return carrier.toLowerCase().includes('pick up') || carrier.toLowerCase().includes('pickup');
  };

  // ✈️ Detectar si es TDI Express (ruta de envío China → México vía TDI)
  const isTdiExpress = (): boolean => {
    const st = details?.service_type || (pkg as any).service_type || '';
    const airSrc = details?.air_source || (pkg as any).air_source || '';
    const tracking = details?.tracking_internal || pkg.tracking_internal || '';
    return st === 'tdi_express' || airSrc === 'tdi_express' || tracking.startsWith('TDX-');
  };

  // ✅ Detectar si ya está pagado.
  // El cobro PO Box deja saldo_pendiente=0 y client_paid=TRUE / payment_status='paid'
  // SIN escribir monto_pagado, asi que exigir monto_pagado>0 marcaba como pendientes
  // guias ya pagadas (tarea 1190). Se consideran pagadas cuando el backend lo dice
  // (client_paid / payment_status) o hay abono, siempre que ya no quede saldo.
  const isPaid = (): boolean => {
    const saldo = Number(details?.saldo_pendiente ?? 0);
    const paidSignal = details?.client_paid === true
      || details?.payment_status === 'paid'
      || Number(details?.monto_pagado ?? 0) > 0;
    return saldo <= 0 && paidSignal;
  };

  // Autoservicio: el cliente puede DESHACER su propio reempaque mientras la caja
  // siga "fresca". El backend revalida (no deja si ya salió, está pagada o en una
  // orden/embarque); aquí solo decidimos si mostrar el botón para no ofrecerlo
  // cuando a simple vista ya no aplica.
  const puedeDeshacerReempaque = (): boolean => {
    if (!isRepackPackage()) return false;
    const st = String(details?.status || (pkg as any)?.status || '').toLowerCase();
    const bloqueado = ['shipped', 'in_transit', 'delivered', 'out_for_delivery', 'dispatched'].includes(st);
    return !bloqueado && !isPaid();
  };

  const deshacerMiReempaque = () => {
    Alert.alert(
      'Deshacer reempaque',
      'Se desarmará esta caja y tus guías volverán a quedar por separado, cada una con su costo. ¿Continuar?',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Sí, deshacer',
          style: 'destructive',
          onPress: async () => {
            setDeshaciendoRepack(true);
            try {
              const r = await fetch(`${API_URL}/api/packages/my-repack/${pkg.id}/undo`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
              });
              const data = await r.json().catch(() => ({}));
              if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
              Alert.alert(
                'Listo',
                'Deshicimos el reempaque. Tus guías volvieron a quedar por separado.',
                [{ text: 'OK', onPress: () => navigation.goBack() }],
              );
            } catch (e: any) {
              Alert.alert('No se pudo deshacer', e?.message || 'Intenta de nuevo');
            } finally {
              setDeshaciendoRepack(false);
            }
          },
        },
      ],
    );
  };

  // Determinar si es multi-guía
  const isMultiPackage = (pkg as any).is_master && ((pkg as any).total_boxes || 1) > 1;

  // 💰 Calcular costo PO Box correcto.
  // ⚠️ El backend ya calcula el precio real según la tabla pobox_tarifas_volumen
  // (basado en CBM por caja). NO debemos recalcular con tarifas hardcoded.
  // Preferimos siempre los valores del backend (pobox_service_cost MXN, pobox_venta_usd).
  const calcularCostoPOBox = () => {
    if (!details) return { costoMxn: 0, costoTotal: 0, saldo: 0, totalBoxes: 1, precioUnitarioUsd: 39, tc: 18.09, nivel: 1, gexInsurance: 0, gexFixed: 0, gexTotal: 0 };

    // 🎯 Cantidad de cajas (informativo)
    let totalBoxes: number;
    if (isRepackPackage()) {
      totalBoxes = 1;
    } else {
      totalBoxes = childPackages.length > 0
        ? childPackages.length
        : (details.total_boxes || (pkg as any).total_boxes || 1);
    }

    const tc = Number(details.registered_exchange_rate) || 18.09;
    const nivel = details.pobox_tarifa_nivel || 1;

    // 🚚 Pick Up: el cliente recoge en sucursal. Se cobra SOLO la tarifa de pickup
    //   ($3 USD/caja × TC), NO el servicio PO Box. La fuente de verdad es el saldo
    //   ya asignado por el backend (assigned_cost_mxn / saldo_pendiente). NUNCA se
    //   recalcula con pobox_service_cost, que queda "stale" de la recepción y
    //   inflaba el saldo (p. ej. $582.27 en vez de $52.95).
    if (isPickUpService()) {
      const paid = Number(details.monto_pagado) || 0;
      const feeMxn = Number(details.assigned_cost_mxn)
        || Number(details.national_shipping_cost)
        || (totalBoxes * 3 * tc);
      const saldoPickup = details.saldo_pendiente != null
        ? Number(details.saldo_pendiente)
        : Math.max(feeMxn - paid, 0);
      const pickupUsdTotal = tc > 0 ? feeMxn / tc : totalBoxes * 3;
      return {
        costoMxn: 0,
        costoTotal: feeMxn,
        saldo: saldoPickup,
        totalBoxes,
        precioUnitarioUsd: totalBoxes > 0 ? pickupUsdTotal / totalBoxes : 3,
        tc,
        nivel: 0,
        gexInsurance: 0,
        gexFixed: 0,
        gexTotal: 0,
        extraCharges: 0,
      };
    }

    // ✅ Fuente de verdad: pobox_service_cost (MXN ya calculado por el backend al recibir).
    // pobox_venta_usd es el total USD para todas las cajas (NO por caja), así que NO se
    // multiplica por totalBoxes.
    const serviceCostBackend = Number((details as any).pobox_service_cost) || 0;
    const ventaUsdBackend = Number((details as any).pobox_venta_usd) || 0;

    // Usar MXN guardado como fuente de verdad (igual que la web con getPackageCostBreakdown).
    // REPACK: siempre el precio del master consolidado (venta_usd × TC), NO un
    // pobox_service_cost que pueda venir stale ni la suma de las guías.
    let costoPoboxMxn: number;
    let costoPoboxUsd: number;
    if (isRepackPackage() && ventaUsdBackend > 0 && tc > 0) {
      costoPoboxMxn = ventaUsdBackend * tc;
      costoPoboxUsd = ventaUsdBackend;
    } else {
      costoPoboxMxn = serviceCostBackend > 0 ? serviceCostBackend : (ventaUsdBackend * tc);
      costoPoboxUsd = costoPoboxMxn > 0 && tc > 0 ? costoPoboxMxn / tc : ventaUsdBackend;
    }

    // Si el master no trae costo pero sí hay hijas con costo, sumar hijas.
    const childrenCostMxn = childPackages.reduce(
      (sum, child: any) => {
        const cServ = Number(child?.pobox_service_cost) || 0;
        if (cServ > 0) return sum + cServ;
        const cUsd = Number(child?.pobox_venta_usd) || 0;
        const cTc = Number(child?.registered_exchange_rate) || tc;
        if (cUsd > 0 && cTc > 0) return sum + cUsd * cTc;
        return sum + (Number(child?.assigned_cost_mxn) || 0);
      },
      0
    );

    if (costoPoboxMxn <= 0 && !isRepackPackage() && childrenCostMxn > 0) {
      costoPoboxMxn = childrenCostMxn;
      costoPoboxUsd = tc > 0 ? costoPoboxMxn / tc : 0;
    }

    // Fallback solo si el backend no devolvió el dato (paquetes legacy)
    if (costoPoboxMxn <= 0) {
      const precioUnitarioFallback = TARIFAS_POBOX_USD[nivel] || 39;
      costoPoboxUsd = totalBoxes * precioUnitarioFallback;
      costoPoboxMxn = costoPoboxUsd * tc;
    } else if (costoPoboxUsd <= 0) {
      // Derivar USD desde MXN si solo viene MXN
      costoPoboxUsd = tc > 0 ? costoPoboxMxn / tc : 0;
    }

    // Precio unitario USD = total USD / cajas (para mostrar el desglose)
    const precioUnitarioUsd = totalBoxes > 0 ? costoPoboxUsd / totalBoxes : costoPoboxUsd;

    const declaredValue = Number(details.declared_value) || 0;
    const gexInsuranceFromDb = Number((details as any).gex_insurance_cost) || 0;
    const gexFixedFromDb = Number((details as any).gex_fixed_cost) || 0;
    const gexTotalFromDb = Number((details as any).gex_total_cost) || 0;
    // ⚠️ Fuente de verdad: DB (gex_total_cost). Si no existe, calcular con fórmula
    //   GEX = (valor declarado USD × 0.05 × TC) + 625 MXN (póliza fija)
    const gexInsuranceFallback = declaredValue * 0.05 * tc;
    const gexFixedFallback = 625;
    const gexTotal = details.has_gex
      ? (gexTotalFromDb > 0 ? gexTotalFromDb : (gexInsuranceFallback + gexFixedFallback))
      : 0;
    // Para el desglose: usar valores específicos de DB si están; si no, fallback
    const gexInsurance = gexInsuranceFromDb > 0 ? gexInsuranceFromDb : gexInsuranceFallback;
    const gexFixed = gexFixedFromDb > 0 ? gexFixedFromDb : gexFixedFallback;
    const nationalShipping = Number(details.national_shipping_cost) || 0;
    const extraCharges = Number(details.extra_charges_total) || 0;
    const costoTotal = costoPoboxMxn + nationalShipping + gexTotal + extraCharges;
    const saldo = costoTotal - (Number(details.monto_pagado) || 0);

    console.log('💰 calcularCostoPOBox:', { totalBoxes, tc, nivel, precioUnitarioUsd, costoPoboxMxn, gexInsurance, gexFixed, gexTotal, nationalShipping, extraCharges, costoTotal, saldo });

    return { costoMxn: costoPoboxMxn, costoTotal, saldo, totalBoxes, precioUnitarioUsd, tc, nivel, gexInsurance, gexFixed, gexTotal, extraCharges };
  };

  useEffect(() => {
    const fetchDetails = async () => {
      try {
        console.log('📦 Fetching package details for ID:', pkg.id);
        console.log('📦 API_URL:', API_URL);
        const response = await fetch(`${API_URL}/api/packages/${pkg.id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await response.json();
        console.log('📦 Response status:', response.status);
        console.log('📦 Response data:', JSON.stringify(data, null, 2));
        if (response.ok) {
          const packageData = data.package || data;
          console.log('📦 assigned_cost_mxn:', packageData.assigned_cost_mxn);
          console.log('📦 saldo_pendiente:', packageData.saldo_pendiente);
          setDetails(packageData);
        } else {
          // Si no hay endpoint de detalle, usar los datos del paquete con los costos que ya trae
          console.log('📦 Using fallback data from pkg');
          console.log('📦 pkg.assigned_cost_mxn:', (pkg as any).assigned_cost_mxn);
          console.log('📦 pkg.saldo_pendiente:', (pkg as any).saldo_pendiente);
          setDetails({
            ...pkg,
            assigned_cost_mxn: (pkg as any).assigned_cost_mxn || 0,
            saldo_pendiente: (pkg as any).saldo_pendiente || 0,
            monto_pagado: (pkg as any).monto_pagado || 0,
            is_master: (pkg as any).is_master,
            total_boxes: (pkg as any).total_boxes,
          } as any);
        }
        
        // Si es multi-guía, obtener los paquetes hijos
        if (isMultiPackage) {
          await fetchChildPackages();
        }
      } catch (error) {
        console.error('Error fetching package details:', error);
        setDetails({
          ...pkg,
          assigned_cost_mxn: (pkg as any).assigned_cost_mxn || 0,
          saldo_pendiente: (pkg as any).saldo_pendiente || 0,
          monto_pagado: (pkg as any).monto_pagado || 0,
        } as any);
      } finally {
        setLoading(false);
      }
    };
    
    // Obtener paquetes hijos para multi-guía
    const fetchChildPackages = async () => {
      try {
        const response = await fetch(`${API_URL}/api/packages/track/${pkg.tracking_internal}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        
        if (response.ok) {
          const data = await response.json();
          if (data.shipment?.children && data.shipment.children.length > 0) {
            setChildPackages(data.shipment.children);
          }
        }
      } catch (error) {
        console.error('Error fetching child packages:', error);
      }
    };

    fetchDetails();
  }, [pkg.id, token, isMultiPackage]);

  const getStatusInfo = (status: string) => {
    const NEUTRAL_GRAY = '#6B7280';
    switch (status) {
      case 'received':
        return { label: 'En Bodega', color: NEUTRAL_GRAY, icon: 'package-variant' };
      case 'processing':
        return { label: 'Procesando', color: NEUTRAL_GRAY, icon: 'cog' };
      case 'received_china':
      case 'received_china_air':
        return { label: 'Recibido en China', color: NEUTRAL_GRAY, icon: 'package-variant' };
      case 'in_transit':
      case 'in_transit_mty':
        return { label: 'En Tránsito a MTY', color: NEUTRAL_GRAY, icon: 'truck-delivery' };
      case 'in_transit_china':
      case 'in_flight':
        return { label: 'En Vuelo', color: NEUTRAL_GRAY, icon: 'airplane' };
      case 'shipped':
        return { label: 'Enviado', color: NEUTRAL_GRAY, icon: 'airplane' };
      case 'received_mty':
      case 'received_cedis':
        return { label: 'Recibido en MTY', color: NEUTRAL_GRAY, icon: 'package-variant' };
      case 'received_cdmx':
      case 'received_cdx':
        return { label: 'Recibido en CDMX', color: NEUTRAL_GRAY, icon: 'package-variant' };
      case 'ready_pickup':
      case 'ready_for_pickup':
        return { label: 'Listo para Recoger', color: '#0EA5E9', icon: 'package-check' };
      case 'out_for_delivery':
      case 'en_ruta_entrega':
        return { label: 'En Ruta de Entrega', color: '#F59E0B', icon: 'truck-fast' };
      case 'delivered':
        return { label: 'Entregado', color: '#4CAF50', icon: 'check-circle' };
      case 'returned_to_warehouse':
        return { label: 'Devuelto a Bodega', color: '#EF4444', icon: 'undo' };
      default:
        return {
          label: status.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
          color: NEUTRAL_GRAY,
          icon: 'package',
        };
    }
  };

  const statusInfo = details ? getStatusInfo(details.status) : { label: '', color: '#999', icon: 'package' };

  const getMovementStatusLabel = (status: string, statusLabel?: string) => {
    if (statusLabel) return statusLabel;
    return getStatusInfo(status).label;
  };

  const openMovements = async () => {
    try {
      setMovementsOpen(true);
      setMovementsLoading(true);
      setMovementsError(null);

      const response = await fetch(`${API_URL}/api/packages/${pkg.id}/movements`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();

      if (!response.ok || !data?.success) {
        setMovementsError(data?.error || 'No se pudieron cargar los movimientos');
        setMovements([]);
        return;
      }

      setMovements(Array.isArray(data.movements) ? data.movements : []);
    } catch (error: any) {
      setMovementsError(error?.message || 'Error de conexión');
      setMovements([]);
    } finally {
      setMovementsLoading(false);
    }
  };

  // Contratar GEX para master + hijas
  const handleContractGEX = () => {
    navigation.navigate('GEXContract', {
      package: pkg,
      user,
      token,
      childPackages: childPackages.length > 0 ? childPackages : undefined,
    });
  };

  // Calcular peso total (master + hijas)
  const getTotalWeight = () => {
    if (childPackages.length > 0) {
      const childSum = childPackages.reduce((sum, child) => sum + (child.weight || 0), 0);
      if (childSum > 0) return childSum;
    }
    return details?.weight || 0;
  };

  // Calcular volumen CBM
  const getCBM = () => {
    // Usar CBM del backend si existe
    if (details?.cbm) return details.cbm;
    // Sino calcular desde dimensiones
    if (!details?.dimensions) return 0;
    
    let length = 0, width = 0, height = 0;
    
    if (typeof details.dimensions === 'string') {
      // Parsear formato "LxWxH" como "54x64x84"
      const parts = details.dimensions.toLowerCase().replace(/cm/g, '').trim().split(/x/);
      if (parts.length === 3) {
        length = parseFloat(parts[0]) || 0;
        width = parseFloat(parts[1]) || 0;
        height = parseFloat(parts[2]) || 0;
      }
    } else {
      length = details.dimensions.length || 0;
      width = details.dimensions.width || 0;
      height = details.dimensions.height || 0;
    }
    
    return (length * width * height) / 1000000; // cm³ a m³
  };

  // Calcular total a pagar (saldo pendiente)
  const calculateTotal = () => {
    return details?.saldo_pendiente || details?.assigned_cost_mxn || 0;
  };

  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={ORANGE} />
      </View>
    );
  }

  if (!details) {
    return (
      <View style={styles.container}>
        <Appbar.Header style={styles.header}>
          <Appbar.BackAction onPress={() => navigation.goBack()} color="white" />
          <Appbar.Content title="Detalle del Paquete" titleStyle={styles.headerTitle} />
        </Appbar.Header>
        <View style={styles.errorContainer}>
          <Text>No se encontraron detalles del paquete</Text>
        </View>
      </View>
    );
  }

  const cbm = getCBM();
  const total = calculateTotal();
  const costSummary = calcularCostoPOBox();

  return (
    <View style={styles.container}>
      <Appbar.Header style={styles.header}>
        <Appbar.BackAction onPress={() => navigation.goBack()} color="white" size={28} />
        <Appbar.Content title="Detalle del Paquete" titleStyle={styles.headerTitle} />
      </Appbar.Header>

      <ScrollView style={styles.content} showsVerticalScrollIndicator={false}>
        {/* Imagen del paquete - Solo mostrar para paquetes individuales (no multi/repack) */}
        {!isMultiPackage && details.image_url && !imageLoadError && (
          <Image
            source={{ uri: details.image_url }}
            style={styles.packageImage}
            resizeMode="cover"
            onError={() => setImageLoadError(true)}
          />
        )}
        {!isMultiPackage && (!details.image_url || imageLoadError) && (
          <View style={styles.noImageContainer}>
            <MaterialCommunityIcons name="camera-off" size={48} color="#ccc" />
            <Text style={styles.noImageText}>Sin foto disponible</Text>
            <Text style={[styles.noImageText, { fontSize: 11, marginTop: 4, color: '#999' }]}>
              Las fotos solo se capturan al pasar el paquete por el módulo de salida.
            </Text>
          </View>
        )}

        {/* Info principal */}
        <Card style={styles.infoCard}>
          <Card.Content>
            <View style={styles.titleRow}>
              <View style={styles.titleInfo}>
                <View style={styles.trackingRowDetail}>
                  {/* Aéreo China: se muestra la guía larga (child_no
                      "AIR2618019APiJB-003"). El "CN-..." es un código interno
                      que el cliente no reconoce: no viene en su etiqueta ni en
                      el rastreo. */}
                  <Text style={styles.trackingNumber}>
                    {(details.child_no && /^AIR/i.test(String(details.child_no)))
                      ? details.child_no
                      : details.tracking_internal}
                  </Text>
                  {/* Badge de Multi-Guía */}
                  {isMultiPackage && (
                    <View style={styles.multiPackageBadge}>
                      <Ionicons name="layers" size={14} color="#fff" />
                      <Text style={styles.multiPackageText}>
                        {(pkg as any).total_boxes || 2} cajas
                      </Text>
                    </View>
                  )}
                </View>
                {/* Guía origen + Proveedor — el tracking del courier (UPS,
                    FedEx, USPS, Amazon...) y opcionalmente el nombre del
                    proveedor con el que el paquete llegó a nuestra bodega
                    Hidalgo TX. Siempre los mostramos: si no se capturó al
                    recibir, dejamos un placeholder explícito. */}
                {!!(details as any).origin_carrier && (
                  <Text style={styles.providerTracking}>
                    Proveedor: <Text style={{ fontWeight: '700' }}>{(details as any).origin_carrier}</Text>
                  </Text>
                )}
                <Text style={styles.providerTracking}>
                  Guía origen: <Text style={{ fontWeight: '700' }}>
                    {details.tracking_provider || '— No capturada en recepción'}
                  </Text>
                </Text>
              </View>
              {/* Chip de status con gradiente corporativo naranja → rojo
                  (los colores de la X del logo) — mismo look que el badge
                  multi-guía. Reemplaza el Chip de Paper con backgroundColor
                  fijo gris. */}
              <LinearGradient
                colors={['#F05A28', '#C1272D']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.statusChip}
              >
                <Text style={styles.statusChipText}>{statusInfo.label}</Text>
              </LinearGradient>
            </View>

            <Divider style={styles.divider} />

            <TouchableOpacity style={styles.movementsButton} onPress={openMovements}>
              <MaterialCommunityIcons name="history" size={18} color="#111" />
              <Text style={styles.movementsButtonText}>Ver Movimientos</Text>
            </TouchableOpacity>

            {/* Descripción */}
            {details.description && (
              <View style={styles.infoRow}>
                <MaterialCommunityIcons name="text-box-outline" size={20} color="#666" />
                <Text style={styles.infoLabel}>Descripción:</Text>
                <Text style={styles.infoValue}>{details.description}</Text>
              </View>
            )}

            {/* Peso */}
            {(details.weight ?? 0) > 0 && (
              <View style={styles.infoRow}>
                <MaterialCommunityIcons name="scale" size={20} color="#666" />
                <Text style={styles.infoLabel}>Peso:</Text>
                <Text style={styles.infoValue}>{details.weight} kg</Text>
              </View>
            )}

            {/* Dimensiones */}
            {details.dimensions && (
              <View style={styles.infoRow}>
                <MaterialCommunityIcons name="cube-outline" size={20} color="#666" />
                <Text style={styles.infoLabel}>Dimensiones:</Text>
                <Text style={styles.infoValue}>
                  {(() => {
                    // Si es string en formato "LxWxH", formatearlo bien
                    if (typeof details.dimensions === 'string') {
                      const formatted = details.dimensions.replace(/x/gi, '×');
                      return formatted.includes('cm') ? formatted : `${formatted} cm`;
                    }
                    // Si es objeto con length/width/height
                    return `${details.dimensions.length || 0}×${details.dimensions.width || 0}×${details.dimensions.height || 0} cm`;
                  })()}
                </Text>
              </View>
            )}

            {/* CBM */}
            {cbm > 0 && (
              <View style={styles.infoRow}>
                <MaterialCommunityIcons name="cube-scan" size={20} color="#666" />
                <Text style={styles.infoLabel}>Volumen (CBM):</Text>
                <Text style={styles.infoValue}>{cbm.toFixed(4)} m³</Text>
              </View>
            )}

            {/* Valor declarado */}
            {(details.declared_value ?? 0) > 0 && (
              <View style={styles.infoRow}>
                <MaterialCommunityIcons name="currency-usd" size={20} color="#666" />
                <Text style={styles.infoLabel}>Valor Declarado:</Text>
                <Text style={styles.infoValue}>${details.declared_value} USD</Text>
              </View>
            )}

            {/* Carrier - mostrar paquetería nacional asignada si existe, o la de origen si no */}
            {(() => {
              const raw = details.national_carrier || details.carrier || (isTdiExpress() ? 'TDI Express' : null);
              if (!raw) return null;
              if (['BODEGA', 'RACK', 'PISO', 'TARIMA'].includes(raw.toUpperCase())) return null;
              const displayName = CARRIER_DISPLAY_NAMES[raw.toLowerCase()] || raw;
              return (
                <View style={styles.infoRow}>
                  <MaterialCommunityIcons name="truck" size={20} color="#666" />
                  <Text style={styles.infoLabel}>Paquetería:</Text>
                  <Text style={styles.infoValue}>{displayName}</Text>
                </View>
              );
            })()}

            {/* 📦 Guía DHL / AWB (TDI Express) — asignada en el panel de
                operaciones "Actualizar Guía AWB DHL". Vive en international_tracking. */}
            {(() => {
              const awb = details.dhl_awb || (isTdiExpress() ? details.international_tracking : null);
              if (!awb) return null;
              return (
                <View style={styles.infoRow}>
                  <MaterialCommunityIcons name="airplane" size={20} color="#666" />
                  <Text style={styles.infoLabel}>Guía DHL:</Text>
                  <Text style={styles.infoValue}>{awb}</Text>
                </View>
              );
            })()}

            {/* Dirección / Sucursal de entrega */}
            {!!details.national_delivery_zip && (
              <View style={styles.infoRow}>
                <MaterialCommunityIcons name="store-marker" size={20} color="#666" />
                <Text style={styles.infoLabel}>Sucursal Ocurre:</Text>
                <Text style={styles.infoValue}>CP {details.national_delivery_zip}</Text>
              </View>
            )}
            {!details.national_delivery_zip && details.assigned_address?.city && (() => {
              const a = details.assigned_address!;
              const line1 = [a.street, a.exterior_number, a.interior_number ? `Int. ${a.interior_number}` : null].filter(Boolean).join(' ');
              const cityLine = [[a.city, a.state].filter(Boolean).join(', '), a.zip ? `CP ${a.zip}` : null].filter(Boolean).join(' ');
              const addressLines = [line1, a.neighborhood || null, cityLine].filter(Boolean);
              return (
                <View style={[styles.infoRow, { alignItems: 'flex-start' }]}>
                  <MaterialCommunityIcons name="map-marker" size={20} color="#666" style={{ marginTop: 1 }} />
                  <Text style={styles.infoLabel}>Entrega en:</Text>
                  <View style={{ flex: 1 }}>
                    {a.recipient_name ? (
                      <Text style={[styles.infoValue, { flex: undefined }]}>{a.recipient_name}</Text>
                    ) : null}
                    {addressLines.map((ln, i) => (
                      <Text key={i} style={[styles.infoValue, { flex: undefined, fontWeight: a.recipient_name ? '400' : '600' }]}>{ln}</Text>
                    ))}
                    {a.reference ? (
                      <Text style={{ fontSize: 12, color: '#888', marginTop: 2 }}>Ref: {a.reference}</Text>
                    ) : null}
                    {a.phone ? (
                      <Text style={{ fontSize: 12, color: '#888' }}>Tel: {a.phone}</Text>
                    ) : null}
                  </View>
                </View>
              );
            })()}

            {/* Tracking nacional — muestra folio PQTX (MTY...) si existe, si no el número de rastreo */}
            {!!details.national_tracking && (
              <View style={styles.infoRow}>
                <MaterialCommunityIcons name="barcode-scan" size={20} color="#666" />
                <Text style={styles.infoLabel}>Guía Nacional:</Text>
                <Text style={styles.infoValue}>{details.national_folio_porte || shortPqtxGuide(details.national_tracking)}</Text>
              </View>
            )}

            {/* Subir mi propia guía de paquetería.

                Va aquí, pegado al renglón de la guía nacional, porque es donde
                el cliente viene a mirar cómo se va a enviar su caja. Ponerlo en
                otra pantalla obliga a buscarlo, y lo que no se encuentra no
                existe: Christian González lo buscó en la app y no estaba. */}
            {puedeSubirGuiaPropia() && (
              <View style={styles.guiaPropiaBox}>
                <Text style={styles.guiaPropiaTitulo}>📤 ¿Tienes tu propia guía de paquetería?</Text>
                <Text style={styles.guiaPropiaTexto}>
                  {(details as any)?.nationalLabelInfo?.source === 'uploaded'
                    ? 'Ya subiste una. Si te equivocaste de archivo o la paquetería te la cambió, puedes reemplazarla.'
                    : 'Súbela y la usamos para enviar tu paquete. Acepta PDF o foto, y si son varias páginas puedes mandarlas juntas.'}
                </Text>
                <Button
                  mode="contained"
                  icon="upload"
                  onPress={subirGuiaPropia}
                  loading={subiendoGuia}
                  disabled={subiendoGuia}
                  style={styles.guiaPropiaBoton}
                  buttonColor={ORANGE}
                >
                  {subiendoGuia
                    ? 'Subiendo…'
                    : ((details as any)?.nationalLabelInfo?.source === 'uploaded' ? 'Reemplazar mi guía' : 'Subir mi guía')}
                </Button>
              </View>
            )}
          </Card.Content>
        </Card>

        {/* ============================================ */}
        {/* SECCIÓN DE GUÍAS HIJAS (MULTI-GUÍA) */}
        {/* ============================================ */}
        {isMultiPackage && (
          <Card style={styles.childrenCard}>
            <Card.Content>
              <TouchableOpacity 
                style={styles.childrenHeader}
                onPress={() => setShowChildren(!showChildren)}
              >
                <View style={styles.childrenTitleRow}>
                  <Ionicons name="layers" size={22} color={ORANGE} />
                  <Text style={styles.childrenTitle}>
                    📦 Guías Incluidas ({(pkg as any).total_boxes || childPackages.length})
                  </Text>
                </View>
                <Ionicons
                  name={showChildren ? "chevron-up" : "chevron-down"}
                  size={24}
                  color={ORANGE}
                />
              </TouchableOpacity>
              
              {/* Resumen total */}
              <View style={styles.childrenSummary}>
                <View style={styles.summaryItem}>
                  <Text style={styles.summaryLabel}>Peso Total</Text>
                  <Text style={styles.summaryValue}>
                    {getTotalWeight() > 0 ? `${getTotalWeight().toFixed(1)} kg` : '--'}
                  </Text>
                </View>
                <View style={styles.summaryItem}>
                  <Text style={styles.summaryLabel}>Cajas</Text>
                  <Text style={styles.summaryValue}>{(pkg as any).total_boxes || childPackages.length}</Text>
                </View>
              </View>

              {/* Lista de guías hijas */}
              {showChildren && childPackages.length > 0 && (
                <View style={styles.childrenList}>
                  {childPackages.map((child, index) => (
                    <View key={child.id} style={styles.childItem}>
                      <View style={styles.childNumber}>
                        <Text style={styles.childNumberText}>{child.boxNumber || index + 1}</Text>
                      </View>
                      <View style={styles.childInfo}>
                        <Text style={styles.childTracking}>{child.tracking}</Text>
                        {child.trackingCourier && (
                          <Text style={styles.childCourierTracking}>📦 {child.trackingCourier}</Text>
                        )}
                        <View style={styles.childStats}>
                          <Text style={styles.childStat}>⚖️ {child.weight || '--'} kg</Text>
                          {child.dimensions && (
                            <Text style={styles.childStat}>
                              📐 {child.dimensions.formatted || 
                                `${child.dimensions.length}×${child.dimensions.width}×${child.dimensions.height} cm`}
                            </Text>
                          )}
                        </View>
                        {(child.poboxTarifaNivel != null || (child.poboxVentaUsd != null && Number(child.poboxVentaUsd) > 0)) && (
                          <Text style={[styles.childStat, { color: '#2E7D32', fontWeight: '700', marginTop: 2 }]}>
                            💰 {child.poboxTarifaNivel != null ? `N${child.poboxTarifaNivel}` : ''}
                            {child.poboxTarifaNivel != null && child.poboxVentaUsd != null ? ' · ' : ''}
                            {child.poboxVentaUsd != null && Number(child.poboxVentaUsd) > 0 ? `$${Number(child.poboxVentaUsd).toFixed(2)} USD` : ''}
                          </Text>
                        )}
                      </View>
                      <View style={styles.childActions}>
                        {/* Miniatura de foto del paquete hijo */}
                        {child.imageUrl && (
                          <TouchableOpacity 
                            style={styles.childPhotoThumbnail}
                            onPress={() => setSelectedChildImage(child.imageUrl!)}
                          >
                            <Image 
                              source={{ uri: child.imageUrl }} 
                              style={styles.childThumbnailImage}
                            />
                            <View style={styles.childPhotoOverlay}>
                              <Ionicons name="expand" size={14} color="#fff" />
                            </View>
                          </TouchableOpacity>
                        )}
                        <View style={[styles.childStatusBadge, { backgroundColor: getStatusInfo(child.status).color + '20' }]}>
                          <Text style={[styles.childStatusText, { color: getStatusInfo(child.status).color }]}>
                            {getStatusInfo(child.status).label}
                          </Text>
                        </View>
                      </View>
                    </View>
                  ))}
                </View>
              )}
              
              {/* Si no hay hijos cargados pero sabemos que es master */}
              {showChildren && childPackages.length === 0 && (
                <View style={styles.childrenLoading}>
                  <Text style={styles.childrenLoadingText}>
                    Esta guía contiene {(pkg as any).total_boxes} cajas.
                  </Text>
                </View>
              )}
            </Card.Content>
          </Card>
        )}

        {/* Servicios Contratados */}
        <Card style={styles.servicesCard}>
          <Card.Content>
            <Text style={styles.sectionTitle}>🛡️ Servicios Contratados</Text>
            <Divider style={styles.divider} />

            {/* GEX */}
            <View style={styles.serviceRow}>
              <View style={styles.serviceInfo}>
                <MaterialCommunityIcons 
                  name={details.has_gex ? "shield-check" : "shield-off-outline"} 
                  size={24} 
                  color={details.has_gex ? "#4CAF50" : "#f44336"} 
                />
                <View style={styles.serviceText}>
                  <Text style={styles.serviceName}>
                    Garantía Extendida GEX
                  </Text>
                  {details.has_gex ? (
                    <Text style={styles.serviceStatus}>
                      ✅ Contratada{details.gex_folio ? ` - Folio: ${details.gex_folio}` : ''}
                      {isMultiPackage && (isRepackPackage() 
                        ? ` • 1 caja con ${(pkg as any).total_boxes} paquetes dentro cubierta por GEX`
                        : ` • ${(pkg as any).total_boxes} cajas cubiertas`
                      )}
                    </Text>
                  ) : (
                    <Text style={[styles.serviceStatus, { color: '#f44336' }]}>
                      ❌ Sin Garantía
                      {isMultiPackage && (isRepackPackage()
                        ? ` • 1 caja con ${(pkg as any).total_boxes} paquetes sin cobertura`
                        : ` • ${(pkg as any).total_boxes} cajas sin cobertura`
                      )}
                    </Text>
                  )}
                </View>
              </View>
              {!details.has_gex && gexEnabled && !isTdiExpress() && ['received', 'processing'].includes(details.status) && (
                <Button
                  mode="contained"
                  onPress={handleContractGEX}
                  style={styles.contractButton}
                  labelStyle={styles.contractButtonLabel}
                  compact
                >
                  Contratar
                </Button>
              )}
            </View>
          </Card.Content>
        </Card>

        {/* Costos — oculto si Pagos EntregaX está desactivado (master o por servicio) */}
        {entregaxPayForThis && (        <Card style={styles.costsCard}>
          <Card.Content>
            <Text style={styles.sectionTitle}>💰 Desglose de Costos</Text>
            <Divider style={styles.divider} />

            {/* ✈️ TDI Express — costo por kg, no por caja PO Box */}
            {isTdiExpress() ? (
              <>
                {(details.assigned_cost_mxn ?? 0) > 0 ? (
                  <>
                    <View style={styles.costRow}>
                      <Text style={styles.costLabel}>{'✈️ Servicio TDI Express'}</Text>
                      <Text style={styles.costValue}>{`$${(details.assigned_cost_mxn ?? 0).toFixed(2)} MXN`}</Text>
                    </View>
                    {(details.weight ?? 0) > 0 && (
                      <View style={[styles.costRow, { paddingLeft: 16, marginTop: -4 }]}>
                        <Text style={[styles.costLabel, { fontSize: 12, color: '#666' }]}>
                          {`⚖️ ${(details.weight ?? 0).toFixed(1)} kg`}
                          {((pkg as any).total_boxes ?? 1) > 1
                            ? ` · ${(pkg as any).total_boxes} cajas`
                            : ''}
                        </Text>
                      </View>
                    )}
                  </>
                ) : (
                  <View style={styles.noCostsContainer}>
                    <MaterialCommunityIcons name="information-outline" size={24} color="#666" />
                    <Text style={styles.noCostsText}>
                      {'El costo se asignará cuando el paquete sea procesado'}
                    </Text>
                  </View>
                )}
                {(details.national_shipping_cost ?? 0) > 0 && (
                  <View style={styles.costRow}>
                    <Text style={styles.costLabel}>
                      {`🚚 Envío Nacional (${details.national_carrier ?? 'Paquetería'})`}
                    </Text>
                    <Text style={styles.costValue}>{`$${(details.national_shipping_cost ?? 0).toFixed(2)} MXN`}</Text>
                  </View>
                )}
                {(details.monto_pagado ?? 0) > 0 && (
                  <View style={styles.costRow}>
                    <Text style={styles.costLabel}>{'Monto Pagado'}</Text>
                    <Text style={[styles.costValue, { color: ORANGE }]}>{`-$${(details.monto_pagado ?? 0).toFixed(2)} MXN`}</Text>
                  </View>
                )}
              </>

            ) : isPickUpService() ? (
              <>
                {/* Para Pick Up: tarifa de recolección en sucursal ($3 USD/caja × TC) */}
                <View style={styles.costRow}>
                  <Text style={styles.costLabel}>{`🚚 Pick Up (${details.carrier ?? ''})`}</Text>
                  <Text style={styles.costValue}>
                    {`$${costSummary.costoTotal.toFixed(2)} MXN`}
                  </Text>
                </View>
                <View style={[styles.costRow, { paddingLeft: 16, marginTop: -4 }]}>
                  <Text style={[styles.costLabel, { fontSize: 12, color: '#666' }]}>
                    {`💵 ${costSummary.totalBoxes > 1 ? `${costSummary.totalBoxes} cajas × ` : ''}$${costSummary.precioUnitarioUsd.toFixed(2)} USD × TC $${costSummary.tc.toFixed(2)}`}
                  </Text>
                </View>
                {isPaid() && (
                  <View style={styles.costRow}>
                    <Text style={[styles.costLabel, { color: '#4CAF50', fontWeight: '600' }]}>{'✅ Pagado'}</Text>
                    <Text style={[styles.costValue, { color: '#4CAF50' }]}>
                      {`$${(details.monto_pagado ?? 0).toFixed(2)} MXN`}
                    </Text>
                  </View>
                )}
              </>

            ) : (
              <>
                {/* Precio de Venta del servicio PO Box con desglose USD y TC */}
                {costSummary.costoMxn > 0 && (
                  <>
                    <View style={styles.costRow}>
                      <Text style={styles.costLabel}>{'📦 Servicio PO Box'}</Text>
                      <Text style={styles.costValue}>
                        {`$${costSummary.costoMxn.toFixed(2)} MXN`}
                      </Text>
                    </View>
                    {(() => {
                      // Costo real de la caja en USA:
                      // - REPACK: precio consolidado (venta USD del master)
                      // - Regular: tarifa por caja × #cajas
                      const isRepack = isRepackPackage();
                      const baseUsd = TARIFAS_POBOX_USD[costSummary.nivel] || 39;
                      const ventaUsdReal = costSummary.tc > 0
                        ? costSummary.costoMxn / costSummary.tc
                        : (costSummary.precioUnitarioUsd * (costSummary.totalBoxes || 1));
                      const repackFee = isRepack
                        ? Math.max(0, ventaUsdReal - baseUsd)
                        : 0;
                      return (
                        <>
                          {/* Costo de la caja en USA (USD real, no la tarifa nivel) */}
                          <View style={[styles.costRow, { paddingLeft: 16, marginTop: -4 }]}>
                            <Text style={[styles.costLabel, { fontSize: 12, color: '#666' }]}>
                              {isRepack
                                ? `💵 Costo caja (USA)`
                                : `💵 ${costSummary.totalBoxes > 1 ? `${costSummary.totalBoxes} cajas × ` : ''}Costo caja (USA)`}
                            </Text>
                            <Text style={[styles.costValue, { fontSize: 12, color: '#666' }]}>
                              {isRepack
                                ? `$${ventaUsdReal.toFixed(2)} USD`
                                : `$${baseUsd.toFixed(2)} USD${costSummary.totalBoxes > 1 ? ` × ${costSummary.totalBoxes}` : ''}`}
                            </Text>
                          </View>
                          {/* Tipo de cambio */}
                          <View style={[styles.costRow, { paddingLeft: 16, marginTop: -2 }]}>
                            <Text style={[styles.costLabel, { fontSize: 12, color: '#666' }]}>
                              {`💱 Tipo de cambio`}
                            </Text>
                            <Text style={[styles.costValue, { fontSize: 12, color: '#666' }]}>
                              {`× $${costSummary.tc.toFixed(2)}`}
                            </Text>
                          </View>
                          {/* Nivel de tarifa */}
                          <View style={[styles.costRow, { paddingLeft: 16, marginTop: -2 }]}>
                            <Text style={[styles.costLabel, { fontSize: 12, color: '#666' }]}>
                              {`📊 Nivel de tarifa`}
                            </Text>
                            <Text style={[styles.costValue, { fontSize: 12, color: '#666' }]}>
                              {`Nivel ${costSummary.nivel}`}
                            </Text>
                          </View>
                          {repackFee > 0 && (
                            <View style={[styles.costRow, { paddingLeft: 16, marginTop: -2 }]}>
                              <Text style={[styles.costLabel, { fontSize: 12, color: '#666' }]}>
                                {`📦 Servicio de reempaque`}
                              </Text>
                              <Text style={[styles.costValue, { fontSize: 12, color: '#666' }]}>
                                {`+$${repackFee.toFixed(2)} USD`}
                              </Text>
                            </View>
                          )}
                        </>
                      );
                    })()}
                  </>
                )}

                {/* GEX si está contratado */}
                {details.has_gex && (costSummary.gexTotal > 0 || (details.declared_value ?? 0) > 0) && (
                  <View style={styles.costRow}>
                    <Text style={[styles.costLabel, { paddingLeft: 8 }]}>
                      {`• Valor Asegurado ($${(details.declared_value ?? 0).toFixed(2)} USD)`}
                    </Text>
                    <Text style={styles.costValue}>
                      {`$${(Number((details as any).gex_total_cost) > 0 ? Number((details as any).gex_total_cost) : costSummary.gexTotal).toFixed(2)} MXN`}
                    </Text>
                  </View>
                )}

                {/* Envío nacional */}
                {(details.national_shipping_cost ?? 0) > 0 && (
                  <View style={styles.costRow}>
                    <Text style={styles.costLabel}>
                      {`🚚 Envío Nacional (${details.national_carrier ?? 'Paquetería'})`}
                    </Text>
                    <Text style={styles.costValue}>{`$${(details.national_shipping_cost ?? 0).toFixed(2)} MXN`}</Text>
                  </View>
                )}

                {(details.monto_pagado ?? 0) > 0 && (
                  <View style={styles.costRow}>
                    <Text style={styles.costLabel}>{'Monto Pagado'}</Text>
                    <Text style={[styles.costValue, { color: ORANGE }]}>{`-$${(details.monto_pagado ?? 0).toFixed(2)} MXN`}</Text>
                  </View>
                )}

                {/* Sin costos aún */}
                {costSummary.costoTotal <= 0 && !isPaid() && (
                  <View style={styles.noCostsContainer}>
                    <MaterialCommunityIcons name="information-outline" size={24} color="#666" />
                    <Text style={styles.noCostsText}>
                      {'Los costos se calcularán cuando el paquete sea procesado'}
                    </Text>
                  </View>
                )}
              </>
            )}

            {/* Cargos extra (cargo_extra suma, descuento resta). Un total
                negativo es un DESCUENTO: se etiqueta y colorea distinto para
                que el cliente no lo lea como cobro de más (tarea 1222). */}
            {Number(details.extra_charges_total) !== 0 && (() => {
              const ex = Number(details.extra_charges_total);
              const esDesc = ex < 0;
              return (
                <View style={styles.costRow}>
                  <Text style={styles.costLabel}>
                    {`${esDesc ? '🏷️ Descuento' : '➕ Cargos extra'}${details.extra_charges_desc ? ` (${details.extra_charges_desc})` : ''}`}
                  </Text>
                  <Text style={[styles.costValue, esDesc ? { color: '#15803D' } : null]}>{`${esDesc ? '-' : ''}$${Math.abs(ex).toFixed(2)} MXN`}</Text>
                </View>
              );
            })()}

            {/* Saldo Pendiente / Total a Pagar */}
            {(() => {
              const tdi = isTdiExpress();
              const extra = Number(details.extra_charges_total) || 0;
              const totalCost = tdi
                ? (details.assigned_cost_mxn ?? 0) + (details.national_shipping_cost ?? 0) + extra
                : costSummary.costoTotal;
              const saldo = tdi
                ? (details.saldo_pendiente ?? totalCost - (details.monto_pagado ?? 0))
                : (costSummary.saldo > 0 ? costSummary.saldo : (details.saldo_pendiente ?? costSummary.costoTotal));
              if (totalCost <= 0 && !isPaid()) return null;
              return (
                <>
                  <Divider style={styles.divider} />
                  <View style={styles.totalRow}>
                    <Text style={styles.totalLabel}>
                      {isPaid() ? 'PAGADO' : 'SALDO PENDIENTE'}
                    </Text>
                    {isPaid() ? (
                      <Text style={[styles.totalValue, { color: ORANGE }]}>
                        {'Completado'}
                      </Text>
                    ) : (
                      <Text style={[styles.totalValue, { color: ORANGE }]}>
                        {`$${saldo.toFixed(2)} MXN`}
                      </Text>
                    )}
                  </View>
                </>
              );
            })()}
          </Card.Content>
        </Card>
        )}

        {/* Fechas */}
        <Card style={styles.datesCard}>
          <Card.Content>
            <Text style={styles.sectionTitle}>📅 Fechas</Text>
            <Divider style={styles.divider} />

            {details.created_at && (
              <View style={styles.dateRow}>
                <Text style={styles.dateLabel}>Recibido:</Text>
                <Text style={styles.dateValue}>
                  {new Date(details.created_at).toLocaleDateString('es-MX', {
                    day: '2-digit',
                    month: 'long',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </Text>
              </View>
            )}

            {details.updated_at && details.updated_at !== details.created_at && (
              <View style={styles.dateRow}>
                <Text style={styles.dateLabel}>Última actualización:</Text>
                <Text style={styles.dateValue}>
                  {new Date(details.updated_at).toLocaleDateString('es-MX', {
                    day: '2-digit',
                    month: 'long',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </Text>
              </View>
            )}
          </Card.Content>
        </Card>

        {/* Autoservicio: deshacer mi propio reempaque (tarea 1221) */}
        {puedeDeshacerReempaque() && (
          <View style={styles.guiaPropiaBox}>
            <Text style={styles.guiaPropiaTitulo}>↩️ ¿Te equivocaste en el reempaque?</Text>
            <Text style={styles.guiaPropiaTexto}>
              Puedes deshacerlo mientras la caja no haya salido, no esté pagada ni en una orden.
              Tus guías volverán a quedar por separado, cada una con su costo.
            </Text>
            <Button
              mode="contained"
              icon="undo"
              onPress={deshacerMiReempaque}
              loading={deshaciendoRepack}
              disabled={deshaciendoRepack}
              style={styles.guiaPropiaBoton}
              buttonColor="#C0392B"
            >
              {deshaciendoRepack ? 'Deshaciendo…' : 'Deshacer reempaque'}
            </Button>
          </View>
        )}

        <View style={{ height: 40 }} />
      </ScrollView>

      {/* Modal de movimientos de la guía */}
      <Modal
        visible={movementsOpen}
        transparent={true}
        animationType="slide"
        onRequestClose={() => setMovementsOpen(false)}
      >
        <View style={styles.movementsOverlay}>
          <View style={styles.movementsModal}>
            <View style={styles.movementsHeader}>
              <Text style={styles.movementsTitle}>Movimientos de la Guía</Text>
              <TouchableOpacity onPress={() => setMovementsOpen(false)}>
                <Ionicons name="close-circle" size={28} color="#fff" />
              </TouchableOpacity>
            </View>

            <View style={styles.movementsTrackingBox}>
              <Text style={styles.movementsTrackingLabel}>Guía</Text>
              <Text style={styles.movementsTrackingValue}>{details?.tracking_internal || pkg.tracking_internal}</Text>
            </View>

            {movementsLoading && (
              <View style={styles.movementsLoadingWrap}>
                <ActivityIndicator size="large" color={ORANGE} />
                <Text style={styles.movementsLoadingText}>Cargando movimientos...</Text>
              </View>
            )}

            {!movementsLoading && movementsError && (
              <View style={styles.movementsErrorWrap}>
                <Text style={styles.movementsErrorText}>❌ {movementsError}</Text>
              </View>
            )}

            {!movementsLoading && !movementsError && (
              <ScrollView style={styles.movementsList} showsVerticalScrollIndicator={false}>
                {movements.length === 0 ? (
                  <Text style={styles.movementsEmptyText}>Aún no hay movimientos registrados para esta guía.</Text>
                ) : (
                  movements.map((m, index) => (
                    <View key={`${m.id}-${index}`} style={styles.movementItem}>
                      <View style={styles.movementDot} />
                      <View style={styles.movementContent}>
                        <Text style={styles.movementStatusText}>{getMovementStatusLabel(m.status, m.status_label)}</Text>
                        {!!m.notes && <Text style={styles.movementNotesText}>{m.notes}</Text>}
                        <Text style={styles.movementDateText}>
                          {new Date(m.created_at).toLocaleString('es-MX', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </Text>
                        {!!m.created_by_name && (
                          <Text style={styles.movementUserText}>Por: {m.created_by_name}</Text>
                        )}
                      </View>
                    </View>
                  ))
                )}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      {/* Modal para mostrar foto del paquete hijo */}
      <Modal
        visible={!!selectedChildImage}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setSelectedChildImage(null)}
      >
        <TouchableOpacity 
          style={styles.imageModalOverlay}
          activeOpacity={1}
          onPress={() => setSelectedChildImage(null)}
        >
          <View style={styles.imageModalContent}>
            <TouchableOpacity 
              style={styles.imageModalClose}
              onPress={() => setSelectedChildImage(null)}
            >
              <Ionicons name="close-circle" size={36} color="#fff" />
            </TouchableOpacity>
            {selectedChildImage && (
              <Image
                source={{ uri: selectedChildImage }}
                style={styles.imageModalImage}
                resizeMode="contain"
              />
            )}
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  guiaPropiaBox: {
    marginTop: 14,
    padding: 14,
    borderRadius: 10,
    backgroundColor: '#FFF6F2',
    borderWidth: 1,
    borderColor: '#FBD6C7',
  },
  guiaPropiaTitulo: { fontSize: 15, fontWeight: '700', color: BLACK, marginBottom: 4 },
  guiaPropiaTexto: { fontSize: 13, color: '#666', lineHeight: 18, marginBottom: 12 },
  guiaPropiaBoton: { borderRadius: 8 },
  container: {
    flex: 1,
    backgroundColor: '#f5f5f5',
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#f5f5f5',
  },
  errorContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  header: {
    backgroundColor: BLACK,
    elevation: 4,
  },
  headerTitle: {
    color: 'white',
    fontWeight: 'bold',
    fontSize: 18,
  },
  content: {
    flex: 1,
  },
  packageImage: {
    width: width,
    height: 200,
    backgroundColor: '#e0e0e0',
  },
  noImageContainer: {
    width: width,
    height: 150,
    backgroundColor: '#f0f0f0',
    justifyContent: 'center',
    alignItems: 'center',
  },
  noImageText: {
    color: '#999',
    marginTop: 8,
    fontSize: 14,
  },
  infoCard: {
    margin: 16,
    marginTop: -20,
    borderRadius: 12,
    elevation: 4,
  },
  titleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 8,
    gap: 8,
  },
  titleInfo: {
    flex: 1,
    flexShrink: 1,
  },
  trackingNumber: {
    fontSize: 20,
    fontWeight: 'bold',
    color: BLACK,
  },
  providerTracking: {
    fontSize: 14,
    color: '#666',
    marginTop: 2,
  },
  statusChip: {
    marginLeft: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#111',
  },
  statusChipText: {
    color: 'white',
    fontWeight: 'bold',
    fontSize: 12,
  },
  divider: {
    marginVertical: 12,
    backgroundColor: '#e0e0e0',
  },
  movementsButton: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#C1272D',
    backgroundColor: ORANGE,
    marginBottom: 12,
  },
  movementsButtonText: {
    color: '#111',
    fontSize: 13,
    fontWeight: '700',
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  infoLabel: {
    fontSize: 14,
    color: '#666',
    marginLeft: 8,
    marginRight: 4,
  },
  infoValue: {
    fontSize: 14,
    fontWeight: '600',
    color: BLACK,
    flex: 1,
  },
  servicesCard: {
    marginHorizontal: 16,
    marginBottom: 16,
    borderRadius: 12,
    elevation: 2,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: BLACK,
  },
  serviceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 8,
  },
  serviceInfo: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    flex: 1,
    flexShrink: 1,
  },
  serviceText: {
    marginLeft: 12,
    flex: 1,
    flexShrink: 1,
  },
  serviceName: {
    fontSize: 14,
    fontWeight: '600',
    color: BLACK,
    flexWrap: 'wrap',
  },
  serviceStatus: {
    fontSize: 12,
    color: '#4CAF50',
    flexWrap: 'wrap',
    marginTop: 2,
  },
  contractButton: {
    backgroundColor: ORANGE,
    borderRadius: 8,
    flexShrink: 0,
    minWidth: 90,
  },
  contractButtonLabel: {
    fontSize: 12,
    fontWeight: 'bold',
  },
  costsCard: {
    marginHorizontal: 16,
    marginBottom: 16,
    borderRadius: 12,
    elevation: 2,
    // Gris neutro corporativo (antes era #E3F2FD celeste). Se alinea con
    // los demás cards del detalle.
    backgroundColor: '#F3F4F6',
  },
  costRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
  },
  costLabel: {
    fontSize: 14,
    color: '#333',
  },
  costValue: {
    fontSize: 14,
    fontWeight: '600',
    color: BLACK,
  },
  noCostsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
  },
  noCostsText: {
    marginLeft: 12,
    fontSize: 13,
    color: '#666',
    flex: 1,
  },
  totalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
  },
  totalLabel: {
    fontSize: 16,
    fontWeight: 'bold',
    color: BLACK,
  },
  totalValue: {
    fontSize: 18,
    fontWeight: 'bold',
    color: ORANGE,
  },
  datesCard: {
    marginHorizontal: 16,
    marginBottom: 16,
    borderRadius: 12,
    elevation: 2,
  },
  dateRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  dateLabel: {
    fontSize: 14,
    color: '#666',
  },
  dateValue: {
    fontSize: 14,
    color: BLACK,
  },
  // ============================================
  // ESTILOS PARA MULTI-GUÍA / GUÍAS HIJAS
  // ============================================
  trackingRowDetail: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 4,
  },
  multiPackageBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: ORANGE,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
    gap: 4,
    flexShrink: 0,
  },
  multiPackageText: {
    fontSize: 11,
    fontWeight: 'bold',
    color: '#fff',
  },
  childrenCard: {
    marginHorizontal: 16,
    marginBottom: 16,
    borderRadius: 12,
    elevation: 2,
    backgroundColor: '#FFF3E0',
  },
  childrenHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingBottom: 12,
  },
  childrenTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  childrenTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: ORANGE,
  },
  childrenSummary: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
    gap: 24,
  },
  summaryItem: {
    alignItems: 'center',
  },
  summaryLabel: {
    fontSize: 12,
    color: '#666',
  },
  summaryValue: {
    fontSize: 18,
    fontWeight: 'bold',
    color: BLACK,
  },
  childrenList: {
    gap: 8,
  },
  childItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 12,
    borderLeftWidth: 3,
    borderLeftColor: ORANGE,
  },
  childNumber: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: ORANGE + '30',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
  },
  childNumberText: {
    fontSize: 14,
    fontWeight: 'bold',
    color: ORANGE,
  },
  childInfo: {
    flex: 1,
  },
  childTracking: {
    fontSize: 13,
    fontWeight: '600',
    color: BLACK,
    marginBottom: 2,
  },
  childCourierTracking: {
    fontSize: 11,
    color: ORANGE,
    fontFamily: 'monospace',
    marginBottom: 4,
  },
  childStats: {
    flexDirection: 'row',
    gap: 12,
  },
  childStat: {
    fontSize: 11,
    color: '#666',
  },
  childStatusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  childStatusText: {
    fontSize: 10,
    fontWeight: '600',
  },
  childrenLoading: {
    padding: 16,
    alignItems: 'center',
  },
  childrenLoadingText: {
    fontSize: 13,
    color: '#666',
    textAlign: 'center',
  },
  // ============================================
  // ESTILOS PARA FOTO DE PAQUETES HIJOS
  // ============================================
  childActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  childPhotoButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: ORANGE + '15',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: ORANGE + '30',
  },
  childPhotoThumbnail: {
    width: 44,
    height: 44,
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: ORANGE,
    position: 'relative',
  },
  childThumbnailImage: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  childPhotoOverlay: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderTopLeftRadius: 6,
    padding: 2,
  },
  movementsOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  movementsModal: {
    height: '75%',
    backgroundColor: '#fff',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    overflow: 'hidden',
  },
  movementsHeader: {
    backgroundColor: ORANGE,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  movementsTitle: {
    color: '#fff',
    fontWeight: 'bold',
    fontSize: 18,
  },
  movementsTrackingBox: {
    backgroundColor: '#f8f9fa',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#eee',
  },
  movementsTrackingLabel: {
    color: '#777',
    fontSize: 12,
  },
  movementsTrackingValue: {
    color: ORANGE,
    fontWeight: 'bold',
    fontSize: 17,
  },
  movementsLoadingWrap: {
    paddingTop: 40,
    alignItems: 'center',
  },
  movementsLoadingText: {
    marginTop: 8,
    color: '#666',
  },
  movementsErrorWrap: {
    margin: 16,
    padding: 12,
    borderRadius: 8,
    backgroundColor: '#ffebee',
    borderWidth: 1,
    borderColor: '#ef5350',
  },
  movementsErrorText: {
    color: '#c62828',
    fontSize: 13,
  },
  movementsList: {
    flex: 1,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  movementsEmptyText: {
    color: '#777',
    textAlign: 'center',
    marginTop: 24,
  },
  movementItem: {
    flexDirection: 'row',
    marginBottom: 16,
  },
  movementDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: ORANGE,
    marginTop: 6,
    marginRight: 10,
  },
  movementContent: {
    flex: 1,
    borderBottomWidth: 1,
    borderBottomColor: '#f0f0f0',
    paddingBottom: 10,
  },
  movementStatusText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#222',
  },
  movementNotesText: {
    fontSize: 13,
    color: '#555',
    marginTop: 2,
  },
  movementDateText: {
    fontSize: 12,
    color: '#777',
    marginTop: 4,
  },
  movementUserText: {
    fontSize: 12,
    color: '#888',
    marginTop: 2,
    fontStyle: 'italic',
  },
  imageModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.9)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  imageModalContent: {
    width: '90%',
    maxHeight: '80%',
    backgroundColor: '#000',
    borderRadius: 12,
    overflow: 'hidden',
  },
  imageModalClose: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.2)',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 10,
  },
  imageModalImage: {
    width: '100%',
    height: 400,
    resizeMode: 'contain',
  },
});
