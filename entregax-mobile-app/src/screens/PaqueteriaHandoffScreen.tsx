/**
 * PaqueteriaHandoffScreen — Escaneo de guías para entrega a paquetería
 *
 * Modos:
 *  - mostrador / recoleccion: scan interno → scan guía carrier → "Enviado"
 *  - cargar_unidad: scan interno → "En Ruta" (out_for_delivery)
 *
 * Basado en LoadingVanScreen.
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  Alert, ActivityIndicator, Vibration, TextInput, Keyboard,
  FlatList, Modal, BackHandler,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { setStringAsync as copyToClipboard } from 'expo-clipboard';
import { MaterialIcons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CameraView, useCameraPermissions, BarcodeScanningResult } from 'expo-camera';

import api from '../services/api';

const PAQUETERIA_SCAN_KEY = 'scanMethod:paqueteria';

// Normaliza códigos escaneados con layout de teclado ES (scanner HID)
// Ñ→:  '→-  ¿→/  ¡→!  y extrae tracking de URL si es QR
const normalizeBarcode = (raw: string): string => {
  // Sin espacios ni saltos en ningún lugar: la etiqueta de Paquetexpress llega
  // partida ("P2609B⏎41E2F") y la misma guía terminó en dos cajas de S20.
  let v = raw.replace(/\s+/g, '')
    .replace(/Ñ/g, ':')
    .replace(/ñ/g, ':')
    .replace(/'/g, '-')
    .replace(/¿/g, '/')
    .replace(/¡/g, '!');

  // Reparar URLs rotas por layout (httpsÑ--... → https://...)
  if (/^https?:-+/i.test(v)) {
    v = v.replace(/^(https?):-+/i, '$1://');
    v = v.replace(/([a-z]{2,}\.[a-z]{2,})-/gi, '$1/');
    v = v.replace(/track-/gi, 'track/');
  }

  // Extraer tracking de URL .../track/CODIGO o .../t/CODIGO.
  // OJO: "track|t" DEBE ir pegado a inicio de cadena, "/" o ".", para que sea un
  // segmento de URL y no una letra en medio de la guia. Sin ese ancla, la "t"
  // suelta mordia cualquier guia que terminara en "t-NNN": AIR2623539uirgt-001
  // se truncaba a "001" (solo el numero de caja) y la carga de eVISA no avanzaba
  // (tarea 1203, TKT-2026-4158).
  const urlMatch = v.match(/(?:^|[/.])(?:track|t)[/-]([A-Z0-9'_-]+)/i);
  if (urlMatch) v = urlMatch[1].replace(/'/g, '-');

  // Auto-insertar guion si viene pegado (US2722344044 → US-2722344044)
  const prefixMatch = v.toUpperCase().match(/^(US|AIR|LOG|TRK)(\d+)$/);
  if (prefixMatch) return `${prefixMatch[1]}-${prefixMatch[2]}`;

  return v.toUpperCase().trim();
};

type Mode = 'mostrador' | 'recoleccion' | 'cargar_unidad';
type ScanPhase = 'internal' | 'external';

interface HandoffPackage {
  id: number;
  tracking_number: string;
  national_carrier?: string | null;
  national_tracking?: string | null;
  delivery_address?: string;
  delivery_city?: string;
  recipient_name?: string;
  has_label?: boolean;
  client_number?: string | null;
  delivery_status?: string | null;
}

interface CompletedPkg {
  // number para packages; 'dhl-<id>' (string) para guías DHL (dhl_shipments)
  packageId: number | string;
  tracking: string;
  externalTracking?: string;
}

const ORANGE = '#F05A28';

function carrierLabel(carrier: string): string {
  return carrier.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
}

export default function PaqueteriaHandoffScreen({ navigation, route }: any) {
  const { carrier, mode, packages: initialPackages = [], token } = route.params as {
    carrier: string; mode: Mode; packages: HandoffPackage[]; token: string;
  };

  const [scanPhase, setScanPhase] = useState<ScanPhase>('internal');
  const [confirmedPackageId, setConfirmedPackageId] = useState<number | string | null>(null);
  const [confirmedTracking, setConfirmedTracking] = useState<string>('');
  const [manualCode, setManualCode] = useState('');
  const [completed, setCompleted] = useState<CompletedPkg[]>([]);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err' | 'warn'; msg: string; ayuda?: string } | null>(null);
  const [showList, setShowList] = useState(false);
  const [copiedGuideId, setCopiedGuideId] = useState<number | null>(null);

  // Modo de captura
  const [scanMode, setScanMode] = useState<'scanner' | 'camera' | null>(null); // null = aún no elegido
  const [showModeModal, setShowModeModal] = useState(false);
  const [rememberMode, setRememberMode] = useState(false);
  const [scannerActive, setScannerActive] = useState(true);
  const [permission, requestPermission] = useCameraPermissions();

  const inputRef = useRef<TextInput | null>(null);
  const autoSubmitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Espejos en ref del estado que necesita el auto-validado.
  //
  // El auto-validado corre dentro de un setTimeout, y el setTimeout se queda
  // con la versión de processCode que existía cuando se programó. Si el
  // siguiente escaneo entra antes de que React vuelva a renderizar, esa copia
  // vieja todavía cree que va en la fase anterior y con el envío anterior: la
  // guía del courier terminaba escrita sobre OTRO envío. Así salieron 33 guías
  // cruzadas entre sí en las salidas de eVisa y Paquete Express. Con refs, el
  // temporizador siempre lee el valor de AHORA.
  const scanPhaseRef = useRef<ScanPhase>('internal');
  const confirmedIdRef = useRef<number | string | null>(null);
  const confirmedTrackingRef = useRef<string>('');
  // 1263: destino de la caja en curso, para agrupar la guía sugerida por
  // embarque + destino (un embarque partido a 2 ciudades lleva 2 guías).
  const confirmedDestinoRef = useRef<string>('');
  const enVueloRef = useRef(false);
  // Espejo de la lista de procesados.
  //
  // El candado de "esta caja ya la escaneaste" preguntaba por el estado
  // `completed`, y processCode se construye una sola vez (sus dependencias
  // nunca cambian), así que esa copia veía la lista VACÍA para siempre: el
  // candado no detuvo nunca a nadie. Una caja escaneada dos veces entraba dos
  // veces y el contador cerraba 18 con 17 cajas reales. Con el ref el candado
  // lee la lista de AHORA, y agregar pasa por un solo lugar que mantiene a las
  // dos versiones de acuerdo.
  // Guía que le toca a esta caja cuando el embarque entero viaja con UNA sola.
  //
  // Sale de dos lados: la que la caja ya trae escrita (las guías multipieza se
  // generan así — el mismo número queda en el master y en todas sus cajas) y la
  // que se registró en esta sesión para otra caja del mismo embarque. Hace
  // falta porque la etiqueta del courier va pegada en UNA caja: en las demás no
  // hay nada que escanear, y antes de esto no había forma de capturarlas.
  const [guiaSugerida, setGuiaSugerida] = useState<string>('');
  const guiaPorEmbarque = useRef<Record<string, string>>({});
  const raizEmbarque = (t: string): string =>
    String(t || '').toUpperCase().trim().replace(/-\d{1,4}$/, '');
  // 1263: clave de la guía sugerida = raíz del embarque + destino. Así la
  // sugerencia de "usar la misma guía" solo salta entre cajas del MISMO
  // embarque que van al MISMO destino. Sin destino (app/servidor viejo) la
  // clave queda solo con la raíz, igual que antes (sin regresión).
  const claveEmbarque = (t: string, destino: string | null | undefined): string => {
    const d = String(destino || '').toLowerCase().trim();
    return d ? `${raizEmbarque(t)}|${d}` : raizEmbarque(t);
  };

  const completedRef = useRef<CompletedPkg[]>([]);
  const yaEstaProcesada = (id: number | string): boolean =>
    completedRef.current.some(c => c.packageId === id);
  const agregarProcesada = (item: CompletedPkg) => {
    completedRef.current = [...completedRef.current, item];
    setCompleted(completedRef.current);
  };
  // Espejo de processCode. La camara lo llamaba ANTES de que estuviera
  // declarado (se declara mas abajo con const), y leer una const antes de su
  // declaracion revienta en JavaScript. Se usa el mismo recurso que ya usa
  // esta pantalla para los demas valores: el ref siempre apunta a la version
  // de AHORA, y ademas evita que la camara se quede con una copia vieja.
  const processCodeRef = useRef<((rawCode: string) => Promise<void>) | null>(null);

  // Filtrar por modo:
  // recoleccion → solo paquetes en bodega (NO cargados en camioneta)
  // cargar_unidad → solo paquetes en bodega (pendientes)
  // mostrador → todos (bodega + cargados en camioneta)
  const isLoaded = (p: HandoffPackage) => {
    const s = String(p.delivery_status || '').toLowerCase();
    return s.includes('out_for_delivery') || s.includes('in_transit');
  };
  const filteredInitial = mode === 'mostrador'
    ? initialPackages
    : initialPackages.filter(p => !isLoaded(p));

  const pendingPackages = filteredInitial.filter(
    p => !completed.find(c => c.packageId === p.id)
  );

  // El formato de la guía interna depende del servicio: PO Box es US-, pero las
  // cajas aéreas/marítimas (CDMX: Evisa Pre, TDI, etc.) son AIR-/LOG-/TDX-. El
  // texto estaba fijo en "US-XXXX" y mandaba a CDMX a escanear la etiqueta
  // equivocada. Se deduce el prefijo real de las cajas de esta lista.
  const guiaFormato = (() => {
    const prefs = [...new Set(
      filteredInitial
        .map(p => (String(p.tracking_number || '').toUpperCase().match(/^(US|AIR|LOG|TDX|TRK)/) || [])[1])
        .filter(Boolean) as string[]
    )];
    if (prefs.length === 1) return `${prefs[0]}-XXXX`;
    if (prefs.length > 1) return prefs.map(x => `${x}-`).join(' o ') + 'XXXX';
    return 'US-, AIR- o LOG-';
  })();

  useEffect(() => {
    AsyncStorage.getItem(PAQUETERIA_SCAN_KEY).then(saved => {
      if (saved === 'scanner' || saved === 'camera') {
        setScanMode(saved);
        if (saved === 'scanner') setTimeout(() => inputRef.current?.focus(), 300);
      } else {
        setShowModeModal(true);
      }
    });
  }, []);

  // Los errores ya no se borran solos a los 4 segundos: con la caja en la mano
  // el operador no alcanzaba a leerlos. Se quedan hasta el siguiente escaneo o
  // hasta que los toque. Los aciertos sí se van solos.
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showFeedback = (type: 'ok' | 'err' | 'warn', msg: string, ayuda?: string) => {
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    setFeedback({ type, msg, ...(ayuda ? { ayuda } : {}) });
    if (type === 'err' || type === 'warn') Vibration.vibrate([0, 200, 100, 200]);
    else {
      Vibration.vibrate(80);
      feedbackTimer.current = setTimeout(() => setFeedback(null), 2000);
    }
  };

  const handleSelectMode = async (mode: 'scanner' | 'camera') => {
    if (rememberMode) await AsyncStorage.setItem(PAQUETERIA_SCAN_KEY, mode);
    setScanMode(mode);
    setShowModeModal(false);
    if (mode === 'scanner') setTimeout(() => inputRef.current?.focus(), 300);
    else if (!permission?.granted) requestPermission();
  };

  const handleCameraBarcode = useCallback((result: BarcodeScanningResult) => {
    if (!scannerActive || loading) return;
    setScannerActive(false);
    const code = normalizeBarcode(result.data);
    setManualCode(code);
    (processCodeRef.current?.(code) ?? Promise.resolve()).finally(() => {
      setTimeout(() => setScannerActive(true), 1500);
    });
  }, [scannerActive, loading]);

  /**
   * Candado de salida.
   *
   * La pistola integrada del celular no solo teclea el código: manda teclas de
   * control alrededor, y Android interpreta una de ellas como BACK. Con 23
   * cajas escaneadas eso sacaba de la pantalla y tiraba el avance en el peor
   * momento —a media entrega en mostrador—. Ahora salir de aquí con trabajo sin
   * cerrar exige confirmarlo, venga de la tecla o de un toque.
   */
  const salirConAviso = useCallback((): boolean => {
    // Sin nada escaneado y sin guía a medias, salir es inofensivo.
    if (completed.length === 0 && scanPhaseRef.current === 'internal') { navigation.goBack(); return false; }
    const enMedio = scanPhaseRef.current === 'external';
    Alert.alert(
      '¿Salir del escaneo?',
      enMedio
        ? `Tienes ${confirmedTrackingRef.current} a medias: falta escanear la guía de ${carrierLabel(carrier)}. Si sales, esa guía no queda registrada.`
        : `Llevas ${completed.length} guía(s) escaneadas en esta sesión.`,
      [
        { text: 'Seguir escaneando', style: 'cancel' },
        { text: 'Salir', style: 'destructive', onPress: () => navigation.goBack() },
      ]
    );
    return true;   // bloquea el back
  }, [completed.length, carrier, navigation]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', salirConAviso);
    return () => sub.remove();
  }, [salirConAviso]);

  const resetToInternal = () => {
    scanPhaseRef.current = 'internal';
    confirmedIdRef.current = null;
    confirmedTrackingRef.current = '';
    confirmedDestinoRef.current = '';
    setScanPhase('internal');
    setConfirmedPackageId(null);
    setConfirmedTracking('');
    setGuiaSugerida('');
    setManualCode('');
    if (scanMode === 'scanner') setTimeout(() => inputRef.current?.focus(), 200);
    else setScannerActive(true);
  };

  // Forma canónica del tracking: normaliza el sufijo de caja con ceros para que
  // "US-3959222906-01", "-001" y "-0001" se consideren la misma guía.
  const canonTracking = (s: string): string => {
    const up = String(s || '').toUpperCase().trim();
    const idx = up.lastIndexOf('-');
    if (idx > 0) {
      const base = up.slice(0, idx);
      const suf = up.slice(idx + 1);
      if (/^\d{1,5}$/.test(suf)) return `${base}-${parseInt(suf, 10)}`;
    }
    return up;
  };

  // Buscar en lista local por código truncado, compacto o sufijo con ceros.
  // Evita ir al backend cuando el scanner corta el código o el sufijo difiere.
  // `code` llega CON guiones (código original normalizado).
  const findLocalMatch = (code: string): HandoffPackage | null => {
    const orig = code.toUpperCase().trim();
    const normalUpper = orig.replace(/-/g, '');
    const canon = canonTracking(orig);
    // 1. Match exacto (compacto o con guiones)
    let m = filteredInitial.find(p =>
      p.tracking_number.replace(/-/g, '').toUpperCase() === normalUpper ||
      p.tracking_number.toUpperCase() === orig
    );
    if (m) return m;
    // 2. Sufijo de caja tolerante a ceros: -01 == -0001
    m = filteredInitial.find(p => canonTracking(p.tracking_number) === canon);
    if (m) return m;
    // 3. El código escaneado es prefijo del tracking (truncado al final)
    m = filteredInitial.find(p => {
      const t = p.tracking_number.toUpperCase();
      const tCompact = t.replace(/-/g, '');
      return tCompact.startsWith(normalUpper) || t.startsWith(orig);
    });
    if (m) return m;
    // 4. El tracking es prefijo del código escaneado (código tiene extra)
    m = filteredInitial.find(p => {
      const t = p.tracking_number.replace(/-/g, '').toUpperCase();
      return normalUpper.startsWith(t) || normalUpper.startsWith(p.tracking_number.toUpperCase().replace(/-/g,''));
    });
    return m || null;
  };

  const processCode = useCallback(async (rawCode: string, opts?: { skipNormalize?: boolean }) => {
    // skipNormalize: el codigo viene de los datos de la app (boton "Cargar" de la
    // lista), no de un escaneo, asi que es una guia completa confiable y no se le
    // aplica la normalizacion de barcodes (que podria truncarla). Tarea 1203.
    const code = opts?.skipNormalize ? rawCode.trim() : normalizeBarcode(rawCode);
    // El candado es un ref, no el estado `loading`: una copia vieja de esta
    // función veía loading=false aunque hubiera una petición en vuelo y mandaba
    // el código de todos modos.
    if (!code.trim()) return;
    // Escaneo que llega con una petición en vuelo: se descarta, pero SE LIMPIA
    // el campo. Antes se salía sin limpiarlo y el texto rechazado se quedaba
    // adentro, así que la siguiente etiqueta se pegaba a la anterior y viajaba
    // un solo código de 20 dígitos —"60300484151536054590"—. De ahí salieron
    // las 103 guías nacionales con dos códigos encimados.
    if (enVueloRef.current) {
      setManualCode('');
      showFeedback('warn', '⏳ Espera a que termine el escaneo anterior');
      setTimeout(() => inputRef.current?.focus(), 200);
      return;
    }
    enVueloRef.current = true;
    setLoading(true);
    Keyboard.dismiss();
    setManualCode('');
    try {
      if (scanPhaseRef.current === 'internal' || mode === 'cargar_unidad') {
        // Intentar match local primero para evitar error con scanner truncado
        const localMatch = findLocalMatch(code);
        const effectiveBarcode = localMatch ? localMatch.tracking_number : code.trim();

        const res = await api.post('/api/driver/paqueteria-handoff/scan', {
          barcode: effectiveBarcode,
          carrier,
          mode,
          phase: 'internal',
        }, { headers: token ? { Authorization: `Bearer ${token}` } : undefined });

        if (res.data.phase === 'complete') {
          // Escaneo único: solo 'cargar_unidad' (subir a la camioneta). Antes esta
          // rama también atrapaba TODO lo DHL (`|| res.data.isDhl`), así que en
          // mostrador/recolección nunca se pedía la guía del courier y esa guía
          // no se guardaba. Ahora DHL respeta el phase que manda el backend.
          if (yaEstaProcesada(res.data.packageId)) {
            showFeedback('warn', `⚠️ ${res.data.tracking} ya la escaneaste; no se cuenta otra vez`);
            setTimeout(() => inputRef.current?.focus(), 200);
            return;
          }
          agregarProcesada({
            packageId: res.data.packageId,
            tracking: res.data.tracking,
            externalTracking: res.data.tracking,
          });
          if (res.data?.avisoCobro) {
            showFeedback('warn', `⚠️ ${res.data.tracking} — Salida registrada, falta cobrar el flete`, res.data.avisoCobro);
          } else {
            showFeedback('ok', res.data.message || `✅ ${res.data.tracking} — Salida registrada`);
          }
          setManualCode('');
          setTimeout(() => inputRef.current?.focus(), 100);
        } else if (mode === 'cargar_unidad') {
          // Verificar duplicado
          if (yaEstaProcesada(res.data.packageId)) {
            showFeedback('warn', `⚠️ ${res.data.tracking} ya la escaneaste; no se cuenta otra vez`);
            setTimeout(() => inputRef.current?.focus(), 200);
            return;
          }
          // Single scan complete
          agregarProcesada({
            packageId: res.data.packageId,
            tracking: res.data.tracking,
          });
          showFeedback('ok', `✅ ${res.data.tracking} — Cargado a unidad`);
          setManualCode('');
          setTimeout(() => inputRef.current?.focus(), 100);
        } else {
          // Phase 1 done — ask for carrier guide
          confirmedIdRef.current = res.data.packageId;
          confirmedTrackingRef.current = res.data.tracking;
          confirmedDestinoRef.current = String(res.data.destino || '');
          scanPhaseRef.current = 'external';
          setConfirmedPackageId(res.data.packageId);
          setConfirmedTracking(res.data.tracking);
          setScanPhase('external');
          setManualCode('');
          const yaLaTrae = String(res.data.nationalTracking || '').trim();
          const deSuEmbarque = guiaPorEmbarque.current[claveEmbarque(res.data.tracking, res.data.destino)] || '';
          setGuiaSugerida(yaLaTrae || deSuEmbarque);
          showFeedback('ok', `✅ ${res.data.tracking} — Ahora escanea guía de ${carrierLabel(carrier)}`);
          setTimeout(() => inputRef.current?.focus(), 300);
        }
      } else if (scanPhaseRef.current === 'external' && confirmedIdRef.current) {
        // Se congelan aquí: si la respuesta tarda, el ref pudo cambiar y el
        // registro quedaría a nombre de otro envío.
        const destinoId = confirmedIdRef.current;
        const destinoTracking = confirmedTrackingRef.current;
        const res = await api.post('/api/driver/paqueteria-handoff/scan', {
          barcode: code.trim(),
          carrier,
          mode,
          phase: 'external',
          packageId: destinoId,
          externalTracking: code.trim(),
        }, { headers: token ? { Authorization: `Bearer ${token}` } : undefined });

        // Aquí nunca hubo candado: una caja que pasara dos veces por las dos
        // fases quedaba dos veces en la lista. El envío ya se registró en el
        // servidor, así que solo se evita contarla de nuevo.
        if (!yaEstaProcesada(destinoId)) {
          agregarProcesada({
            packageId: destinoId,
            tracking: destinoTracking,
            externalTracking: code.trim(),
          });
        }
        guiaPorEmbarque.current[claveEmbarque(destinoTracking, confirmedDestinoRef.current)] = code.trim();
        // Si la guía iba "por cobrar" y salió por una paquetería prepagada, el
        // servidor devuelve el cargo que falta por cobrar: hay que verlo aquí,
        // no enterarse días después (TKT-2026-2709).
        if (res.data?.avisoCobro) {
          showFeedback('warn', `⚠️ ${destinoTracking} — Enviado, pero falta cobrar el flete`, res.data.avisoCobro);
        } else {
          showFeedback('ok', `✅ ${destinoTracking} → ${code.trim()} — Enviado`);
        }
        resetToInternal();
      }
    } catch (e: any) {
      const msg = e.response?.data?.error || e.message || 'Error';
      let ayuda = e.response?.data?.ayuda as string | undefined;
      const isWarn = msg.includes('⚠️');
      // Caja sin etiqueta con guía completa (eVISA/local CDMX): el escáner solo
      // leyó el número de caja. En vez de dejar al operador atorado, se le manda
      // a la lista a tocar "Cargar", que carga con la guía completa que la app
      // ya tiene. Se abre la lista sola para que sea un paso.
      if (mode === 'cargar_unidad' && /número de caja|guía completa/i.test(msg)) {
        ayuda = 'Abre la lista de guías (ícono de arriba a la derecha) y toca "Cargar" en la caja que corresponde. Ahí se carga con la guía completa sin escanear.';
        setShowList(true);
      }
      showFeedback(isWarn ? 'warn' : 'err', msg, ayuda);
      setTimeout(() => inputRef.current?.focus(), 200);
    } finally {
      enVueloRef.current = false;
      setLoading(false);
    }
  }, [mode, carrier, token]);
  processCodeRef.current = processCode;

  const handleTextChange = (text: string) => {
    setManualCode(text);
    if (autoSubmitTimer.current) clearTimeout(autoSubmitTimer.current);
    // En modo escáner el lector externo teclea el código en ráfaga y termina.
    // Tras una breve pausa sin nuevo input, auto-validamos (auto-click en
    // "Validar") para que el flujo avance solo sin tocar la pantalla. Muchos
    // lectores también envían Enter → onSubmitEditing valida de inmediato.
    if (scanMode === 'scanner' && text.trim().length >= 4) {
      autoSubmitTimer.current = setTimeout(() => {
        processCode(text.trim());
      }, 180);
    }
  };

  const handleManualSubmit = () => {
    if (autoSubmitTimer.current) clearTimeout(autoSubmitTimer.current);
    if (manualCode.trim()) processCode(manualCode.trim());
  };

  const handleFinalize = () => {
    if (completed.length === 0) {
      Alert.alert('Sin escaneos', 'No has escaneado ninguna guía todavía.');
      return;
    }
    Alert.alert(
      mode === 'cargar_unidad' ? '✅ Finalizar Carga' : '✅ Finalizar Entrega',
      `${completed.length} guía(s) procesadas. ¿Confirmar y salir?`,
      [
        { text: 'Seguir escaneando', style: 'cancel' },
        {
          text: 'Confirmar',
          onPress: () => navigation.goBack(),
        },
      ]
    );
  };

  const modeLabel = mode === 'mostrador' ? 'Mostrador' : mode === 'recoleccion' ? 'Recolección' : 'Cargar Unidad';
  const statusColor = '#F05A28';

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={{ paddingBottom: 120 }} keyboardShouldPersistTaps="handled">
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={salirConAviso} style={styles.backBtn}>
          <MaterialIcons name="arrow-back" size={24} color="#333" />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{carrierLabel(carrier)}</Text>
          <Text style={styles.subtitle}>{modeLabel} · {completed.length}/{filteredInitial.length} listas</Text>
        </View>
        <TouchableOpacity onPress={() => setShowList(true)} style={styles.listBtn}>
          <MaterialIcons name="list" size={26} color={ORANGE} />
        </TouchableOpacity>
      </View>

      {/* Counter */}
      <View style={styles.counterSection}>
        <Text style={[styles.counterText, { color: statusColor }]}>
          {completed.length} / {filteredInitial.length}
        </Text>
        <Text style={styles.counterLabel}>
          {mode === 'cargar_unidad' ? 'Cargados' : 'Enviados'}
        </Text>
        <View style={styles.progressBar}>
          <View style={[styles.progressFill, {
            width: `${filteredInitial.length > 0 ? (completed.length / filteredInitial.length) * 100 : 0}%`,
            backgroundColor: statusColor,
          }]} />
        </View>
      </View>

      {/* Scan phase indicator */}
      <View style={styles.phaseBox}>
        {mode !== 'cargar_unidad' && (
          <View style={styles.phaseRow}>
            <View style={[styles.phaseDot, scanPhase === 'internal' && styles.phaseDotActive]} />
            <Text style={[styles.phaseLabel, scanPhase === 'internal' && styles.phaseLabelActive]}>
              1. Guía interna ({guiaFormato})
            </Text>
          </View>
        )}
        {mode !== 'cargar_unidad' && (
          <View style={[styles.phaseRow, { marginTop: 6 }]}>
            <View style={[styles.phaseDot, scanPhase === 'external' && styles.phaseDotActive]} />
            <Text style={[styles.phaseLabel, scanPhase === 'external' && styles.phaseLabelActive]}>
              2. Guía {carrierLabel(carrier)}
            </Text>
          </View>
        )}
        {mode === 'cargar_unidad' && (
          <Text style={[styles.phaseLabel, styles.phaseLabelActive]}>
            Escanea guía interna ({guiaFormato})
          </Text>
        )}
        {scanPhase === 'external' && confirmedTracking ? (
          <View style={styles.confirmedBox}>
            <MaterialIcons name="check-circle" size={16} color="#4CAF50" />
            <Text style={styles.confirmedText}>{confirmedTracking}</Text>
            <TouchableOpacity onPress={resetToInternal}>
              <MaterialIcons name="close" size={16} color="#999" />
            </TouchableOpacity>
          </View>
        ) : null}
        {scanPhase === 'external' && guiaSugerida ? (
          <TouchableOpacity
            style={styles.mismaGuiaBtn}
            disabled={loading}
            onPress={() => processCode(guiaSugerida)}
          >
            <MaterialIcons name="content-copy" size={16} color="#1976d2" />
            <View style={{ flex: 1 }}>
              <Text style={styles.mismaGuiaTitulo}>Usar la guía del embarque</Text>
              <Text style={styles.mismaGuiaCodigo}>{guiaSugerida}</Text>
            </View>
            <MaterialIcons name="arrow-forward" size={18} color="#1976d2" />
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Scanner input */}
      <View style={styles.scannerBox}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%', marginBottom: 10 }}>
          <Text style={[styles.scanPrompt, { color: scanPhase === 'external' ? '#1976d2' : ORANGE, marginBottom: 0 }]}>
            {scanPhase === 'external' ? `Escanea guía de ${carrierLabel(carrier)}` : 'Escanea guía interna'}
          </Text>
          <TouchableOpacity onPress={() => setShowModeModal(true)} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <MaterialIcons name={scanMode === 'camera' ? 'photo-camera' : 'qr-code-scanner'} size={18} color="#999" />
            <Text style={{ fontSize: 11, color: '#999' }}>{scanMode === 'camera' ? 'Cámara' : 'Escáner'}</Text>
          </TouchableOpacity>
        </View>

        {scanMode === 'camera' ? (
          permission?.granted ? (
            <TouchableOpacity activeOpacity={1} onPress={() => setScannerActive(true)} style={{ width: '100%', height: 200, borderRadius: 10, overflow: 'hidden', position: 'relative' }}>
              <CameraView
                style={{ width: '100%', height: '100%' }}
                barcodeScannerSettings={{ barcodeTypes: ['code128', 'code39', 'qr', 'ean13'] }}
                onBarcodeScanned={scannerActive ? handleCameraBarcode : undefined}
              />
              <View style={{ position: 'absolute', bottom: 8, left: 0, right: 0, alignItems: 'center' }}>
                {loading ? (
                  <View style={{ backgroundColor: 'rgba(0,0,0,0.7)', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 6, flexDirection: 'row', gap: 6 }}>
                    <ActivityIndicator size="small" color="#fff" />
                    <Text style={{ color: '#fff', fontSize: 12 }}>{manualCode || 'Verificando...'}</Text>
                  </View>
                ) : !scannerActive ? (
                  <View style={{ backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 6 }}>
                    <Text style={{ color: '#fff', fontSize: 12 }}>Toca para escanear</Text>
                  </View>
                ) : null}
              </View>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity onPress={requestPermission} style={{ padding: 20, alignItems: 'center' }}>
              <MaterialIcons name="camera-alt" size={40} color="#ccc" />
              <Text style={{ color: ORANGE, marginTop: 8 }}>Otorgar permiso de cámara</Text>
            </TouchableOpacity>
          )
        ) : (
          <>
            <MaterialIcons name="qr-code-scanner" size={36} color={scanPhase === 'external' ? '#1976d2' : ORANGE} />
            <TextInput
              ref={inputRef}
              style={styles.input}
              value={manualCode}
              onChangeText={handleTextChange}
              onSubmitEditing={handleManualSubmit}
              placeholder="Escanea o escribe el código"
              placeholderTextColor="#bbb"
              autoCapitalize="characters"
              autoCorrect={false}
              returnKeyType="done"
              editable={!loading}
              blurOnSubmit={false}
              // En modo escáner externo NO abrimos el teclado del celular (el
              // lector teclea como HID); el campo conserva el foco para capturar.
              showSoftInputOnFocus={scanMode !== 'scanner'}
              caretHidden={scanMode === 'scanner'}
            />
            <TouchableOpacity style={styles.validateBtn} onPress={handleManualSubmit} disabled={loading}>
              {loading
                ? <ActivityIndicator color="#fff" size="small" />
                : <><MaterialIcons name="check-circle" size={20} color="#fff" /><Text style={styles.validateBtnText}>Validar</Text></>
              }
            </TouchableOpacity>
          </>
        )}
      </View>

      {/* Lista inline de ya cargados */}
      {completed.length > 0 && (
        <View style={{ marginHorizontal: 12, marginTop: 8, marginBottom: 80 }}>
          <Text style={{ fontSize: 12, fontWeight: '700', color: '#666', marginBottom: 6 }}>
            ✅ YA PROCESADOS ({completed.length})
          </Text>
          <ScrollView style={{ maxHeight: 200 }} nestedScrollEnabled>
            {[...completed].reverse().map((c, i) => (
              <View key={`${c.packageId}-${i}`} style={{
                flexDirection: 'row', alignItems: 'center', gap: 8,
                backgroundColor: '#E8F5E9', borderRadius: 8, padding: 10, marginBottom: 4,
              }}>
                <MaterialIcons name="check-circle" size={16} color="#4CAF50" />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: '#2E7D32', fontFamily: 'monospace' }}>
                    {c.tracking}
                  </Text>
                  {c.externalTracking ? (
                    <Text style={{ fontSize: 11, color: '#666', fontFamily: 'monospace' }}>
                      → {c.externalTracking}
                    </Text>
                  ) : null}
                </View>
                <Text style={{ fontSize: 11, color: '#999' }}>#{completed.length - i}</Text>
              </View>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Feedback */}
      {feedback && (
        <TouchableOpacity activeOpacity={0.8} onPress={() => setFeedback(null)} style={[styles.feedbackBox, {
          backgroundColor: feedback.type === 'ok' ? '#E8F5E9' : feedback.type === 'warn' ? '#FFF8E1' : '#FFEBEE',
          borderColor: feedback.type === 'ok' ? '#4CAF50' : feedback.type === 'warn' ? '#FFC107' : '#F44336',
        }]}>
          <MaterialIcons
            name={feedback.type === 'ok' ? 'check-circle' : 'error'}
            size={18}
            color={feedback.type === 'ok' ? '#4CAF50' : feedback.type === 'warn' ? '#FFC107' : '#F44336'}
          />
          <Text style={[styles.feedbackText, {
            color: feedback.type === 'ok' ? '#2E7D32' : feedback.type === 'warn' ? '#F57F17' : '#C62828',
          }]}>{feedback.msg}</Text>
          {feedback.ayuda ? (
            <Text style={styles.feedbackAyuda}>👉 {feedback.ayuda}</Text>
          ) : null}
          {feedback.type !== 'ok' ? (
            <Text style={styles.feedbackCerrar}>Toca para cerrar</Text>
          ) : null}
        </TouchableOpacity>
      )}

      </ScrollView>

      {/* Finalizar — siempre visible (fuera del ScrollView) */}
      <TouchableOpacity style={styles.finalizeBtn} onPress={handleFinalize}>
        <MaterialIcons name="check" size={22} color="#fff" />
        <Text style={styles.finalizeBtnText}>Finalizar ({completed.length})</Text>
      </TouchableOpacity>

      {/* Modal lista de guías */}
      {showList && (
        <View style={styles.listModal}>
          <View style={styles.listModalContent}>
            <View style={styles.listModalHeader}>
              <Text style={styles.listModalTitle}>📦 Guías {carrierLabel(carrier)}</Text>
              <TouchableOpacity onPress={() => setShowList(false)}>
                <MaterialIcons name="close" size={24} color="#333" />
              </TouchableOpacity>
            </View>
            <FlatList
              data={filteredInitial}
              keyExtractor={item => String(item.id)}
              renderItem={({ item }) => {
                const done = !!completed.find(c => c.packageId === item.id);
                return (
                  <View style={[styles.listItem, done && styles.listItemDone]}>
                    <MaterialIcons
                      name={done ? 'check-circle' : 'radio-button-unchecked'}
                      size={20}
                      color={done ? '#4CAF50' : '#ccc'}
                    />
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={[styles.listItemTracking, done && { color: '#999' }]}>
                          {item.tracking_number}
                        </Text>
                        <TouchableOpacity
                          onPress={async () => {
                            await copyToClipboard(item.tracking_number);
                            setCopiedGuideId(item.id);
                            setTimeout(() => setCopiedGuideId(null), 1500);
                          }}
                          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                        >
                          <MaterialIcons
                            name={copiedGuideId === item.id ? 'check' : 'content-copy'}
                            size={14}
                            color={copiedGuideId === item.id ? '#4CAF50' : '#ccc'}
                          />
                        </TouchableOpacity>
                        {item.client_number ? (
                          <View style={{ backgroundColor: '#FFF5F2', borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1 }}>
                            <Text style={{ fontSize: 10, fontWeight: '700', color: ORANGE }}>{item.client_number}</Text>
                          </View>
                        ) : null}
                      </View>
                      {done && completed.find(c => c.packageId === item.id)?.externalTracking && (
                        <Text style={styles.listItemExt}>
                          → {completed.find(c => c.packageId === item.id)?.externalTracking}
                        </Text>
                      )}
                    </View>
                    {/* Cargar desde la lista: para cajas que salen SIN etiqueta con
                        guía completa (eVISA/local de CDMX), el escáner solo lee el
                        número de caja (001) y lo rechaza por ambiguo. Aquí la app ya
                        tiene la guía completa, así que tocar "Cargar" la manda tal
                        cual y el backend la carga con toda su validación. Solo en
                        cargar_unidad (un escaneo); mostrador/recolección necesitan la
                        2ª fase del courier. */}
                    {mode === 'cargar_unidad' && !done && (
                      <TouchableOpacity
                        disabled={loading}
                        onPress={() => { setShowList(false); processCode(item.tracking_number, { skipNormalize: true }); }}
                        style={{ backgroundColor: loading ? '#A5D6A7' : '#2E7D32', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 4 }}
                      >
                        <MaterialIcons name="local-shipping" size={15} color="#fff" />
                        <Text style={{ color: '#fff', fontWeight: '700', fontSize: 12 }}>Cargar</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                );
              }}
            />
          </View>
        </View>
      )}
      {/* Modal selección de modo de captura */}
      <Modal visible={showModeModal} transparent animationType="fade" onRequestClose={() => scanMode && setShowModeModal(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24 }}>
          <View style={{ backgroundColor: '#fff', borderRadius: 14, padding: 20, width: '100%' }}>
            <Text style={{ fontSize: 17, fontWeight: '700', color: '#1A1A1A', marginBottom: 6 }}>
              Selecciona método de captura
            </Text>
            <Text style={{ fontSize: 14, color: '#6B7280', marginBottom: 16 }}>
              ¿Deseas usar escáner externo o cámara del celular?
            </Text>

            <TouchableOpacity
              style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 16 }}
              onPress={() => setRememberMode(!rememberMode)}
            >
              <View style={{ width: 20, height: 20, borderRadius: 4, borderWidth: 1.5, borderColor: rememberMode ? ORANGE : '#C0C0C0', backgroundColor: rememberMode ? ORANGE : '#fff', alignItems: 'center', justifyContent: 'center', marginRight: 10 }}>
                {rememberMode && <MaterialIcons name="check" size={14} color="#fff" />}
              </View>
              <Text style={{ fontSize: 14, color: '#1A1A1A', fontWeight: '500' }}>No volver a preguntar</Text>
            </TouchableOpacity>

            <View style={{ flexDirection: 'row', gap: 8 }}>
              {scanMode && (
                <TouchableOpacity
                  style={{ flex: 0.4, paddingVertical: 10, borderRadius: 8, backgroundColor: '#F5F5F5', alignItems: 'center' }}
                  onPress={() => setShowModeModal(false)}
                >
                  <Text style={{ color: '#6B7280', fontWeight: '600', fontSize: 14 }}>Cancelar</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderRadius: 8, backgroundColor: '#F5F5F5', borderWidth: 1, borderColor: '#ECECEC' }}
                onPress={() => handleSelectMode('scanner')}
              >
                <MaterialIcons name="qr-code-scanner" size={18} color="#1A1A1A" />
                <Text style={{ color: '#1A1A1A', fontWeight: '600', fontSize: 14 }}>Escáner</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderRadius: 8, backgroundColor: ORANGE }}
                onPress={() => handleSelectMode('camera')}
              >
                <MaterialIcons name="photo-camera" size={18} color="#fff" />
                <Text style={{ color: '#fff', fontWeight: '700', fontSize: 14 }}>Cámara</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F5F5' },
  header: { flexDirection: 'row', alignItems: 'center', padding: 16, backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: '#eee' },
  backBtn: { marginRight: 12 },
  listBtn: { padding: 4 },
  title: { fontSize: 18, fontWeight: '800', color: '#111' },
  subtitle: { fontSize: 12, color: '#666', marginTop: 1 },
  counterSection: { alignItems: 'center', paddingVertical: 20, backgroundColor: '#fff', marginTop: 1 },
  counterText: { fontSize: 48, fontWeight: '900' },
  counterLabel: { fontSize: 13, color: '#666', marginBottom: 8 },
  progressBar: { width: '80%', height: 6, backgroundColor: '#eee', borderRadius: 3, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 3 },
  phaseBox: { margin: 12, backgroundColor: '#fff', borderRadius: 12, padding: 14, elevation: 1 },
  phaseRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  phaseDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#ddd' },
  phaseDotActive: { backgroundColor: ORANGE },
  phaseLabel: { fontSize: 14, color: '#999' },
  phaseLabelActive: { color: ORANGE, fontWeight: '700' },
  mismaGuiaBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8,
    backgroundColor: '#E3F2FD', borderWidth: 1, borderColor: '#90CAF9',
    borderRadius: 8, paddingVertical: 8, paddingHorizontal: 10,
  },
  mismaGuiaTitulo: { fontSize: 12, fontWeight: '700', color: '#1976d2' },
  mismaGuiaCodigo: { fontSize: 13, color: '#0D47A1', fontFamily: 'monospace' },
  confirmedBox: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10, backgroundColor: '#E8F5E9', borderRadius: 8, padding: 8 },
  confirmedText: { flex: 1, fontSize: 13, fontWeight: '700', color: '#2E7D32', fontFamily: 'monospace' },
  scannerBox: { margin: 12, backgroundColor: '#fff', borderRadius: 12, padding: 20, alignItems: 'center', elevation: 1 },
  scanPrompt: { fontSize: 15, fontWeight: '700', marginVertical: 10 },
  input: { width: '100%', borderWidth: 1, borderColor: '#ddd', borderRadius: 10, padding: 12, fontSize: 15, fontFamily: 'monospace', marginBottom: 10, backgroundColor: '#fafafa' },
  validateBtn: { width: '100%', backgroundColor: ORANGE, borderRadius: 10, padding: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  validateBtnText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  feedbackBox: { marginHorizontal: 12, borderRadius: 10, padding: 12, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, borderWidth: 1 },
  feedbackText: { flex: 1, fontSize: 14, fontWeight: '700' },
  feedbackAyuda: { width: '100%', fontSize: 13, color: '#37474F', lineHeight: 19, marginTop: 2 },
  feedbackCerrar: { width: '100%', fontSize: 11, color: '#90A4AE', textAlign: 'right' },
  finalizeBtn: { position: 'absolute', bottom: 24, left: 20, right: 20, backgroundColor: '#2E7D32', borderRadius: 14, padding: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, elevation: 4 },
  finalizeBtnText: { color: '#fff', fontWeight: '900', fontSize: 16 },
  listModal: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  listModalContent: { backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '75%' },
  listModalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 18, borderBottomWidth: 1, borderBottomColor: '#f0f0f0' },
  listModalTitle: { fontSize: 16, fontWeight: '800' },
  listItem: { flexDirection: 'row', alignItems: 'center', padding: 14, borderBottomWidth: 1, borderBottomColor: '#f5f5f5' },
  listItemDone: { opacity: 0.7 },
  listItemTracking: { fontSize: 14, fontWeight: '700', fontFamily: 'monospace', color: ORANGE },
  listItemExt: { fontSize: 12, color: '#666', fontFamily: 'monospace', marginTop: 2 },
});
