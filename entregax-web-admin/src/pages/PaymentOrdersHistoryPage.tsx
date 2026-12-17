// ============================================================================
// HISTORIAL DE ÓRDENES DE PAGO
// ----------------------------------------------------------------------------
// Vista unificada de las órdenes de pago que viven distribuidas en varias
// tablas del backend (PO Box, Marítimo, DHL, TDI Aéreo, TDI Express, X-Pay,
// GEX). Es de consulta, con una sola excepción: en X-Pay se puede marcar una
// orden EN CORRECCIÓN (tarea 874).
//
// Esa marca no cambia la orden: habilita al asesor a arreglar los datos
// bancarios del beneficiario de una orden que el cliente YA pagó, sin tener
// que cancelarla. Vive aquí porque ésta es la pantalla donde servicio a
// cliente ya ve las órdenes X-Pay, que es donde se entera del problema.
// ============================================================================
import { useState, useEffect, useMemo, useCallback, Fragment } from 'react';
import {
  Box, Paper, Typography, Tabs, Tab, TextField, MenuItem, Chip,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  CircularProgress, Alert, InputAdornment, Stack, IconButton, Tooltip,
  Dialog, DialogTitle, DialogContent, DialogActions, Button, Divider,
  Snackbar,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import PictureAsPdfIcon from '@mui/icons-material/PictureAsPdf';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import ReceiptIcon from '@mui/icons-material/Receipt';
import VerifiedIcon from '@mui/icons-material/Verified';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import EditNoteIcon from '@mui/icons-material/EditNote';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ScaleIcon from '@mui/icons-material/Scale';
import HistoryIcon from '@mui/icons-material/History';
import RecosteoAereoDialog from '../components/RecosteoAereoDialog';

interface BitacoraMov {
  fuente: string;
  campo: string;
  valor_antes: string | null;
  valor_despues: string | null;
  moneda: string | null;
  actor_nombre: string | null;
  origen: string | null;
  motivo: string | null;
  fecha: string;
  guia_tracking: string | null;
}

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

// La columna "Origen" mostraba el nombre interno de la tabla de donde salía la
// orden: "pobox_payments", "advisor_payment_orders", "warranty" y "entangled".
// Lo último era lo grave: ésa es la marca del proveedor de X-Pay y no debe
// circular —esta pantalla la ve servicio a cliente, no solo dirección—. Ahora
// cada origen se nombra como lo nombra la operación, y en X-Pay se dice con
// qué proveedor se operó, que es el dato que sí sirve aquí.
const ORIGEN_LABEL: Record<string, string> = {
  pobox_payments: 'Orden de pago',
  advisor_payment_orders: 'Orden de asesor',
  warranty: 'Garantía',
};
const origenLabel = (r: OrderRow): string => {
  if (r.source === 'entangled') {
    if (r.provider_name) return r.provider_name;
    if (r.provider_inferred) return `${r.provider_inferred} (?)`;
    return 'X-Pay';
  }
  return ORIGEN_LABEL[r.source] || '—';
};

type ServiceKey = 'ALL' | 'POBOX_USA' | 'MARITIMO' | 'AA_DHL' | 'AIR_CHN_MX' | 'TDI_EXPRESS' | 'XPAY' | 'GEX';

interface OrderRow {
  source: 'pobox_payments' | 'advisor_payment_orders' | 'entangled' | 'warranty';
  service: ServiceKey;
  service_label: string;
  id: number;
  folio: string | null;
  reference: string | null;
  client_id: number | null;
  client_name: string | null;
  client_box_id: string | null;
  amount: number;
  currency: string;
  status: string;
  status_label: string;
  created_at: string;
  paid_at: string | null;
  items_count: number;
  has_pdf?: boolean;
  /** Solo X-Pay: el proveedor con el que se operó (dato guardado). */
  provider_name?: string | null;
  /** Solo X-Pay: deducido del porcentaje cobrado, cuando no hay dato guardado. */
  provider_inferred?: string | null;
  /** Solo X-Pay: los tres documentos de la operación (columna Documentos). */
  comprobante_proveedor_url?: string | null;
  factura_url?: string | null;
  comprobante_cliente_url?: string | null;
  /** Solo X-Pay: detalle operativo de la operación (sin cifras de margen). */
  xpay_detail?: Record<string, any>;
}

/** Una guía dentro de la orden, como la devuelve el detalle. */
interface DetalleItem {
  tracking: string;
  weight?: number | null;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  venta_mxn?: number | null;
  description?: string | null;
  tipo?: string | null;
  // De qué se compone el importe: dólares, precio por kilo, peso cobrable y el
  // tipo de cambio con el que se cotizó la orden (tarea 1086).
  costo_usd?: number | null;
  precio_por_kg_usd?: number | null;
  peso_real?: number | null;
  peso_volumetrico?: number | null;
  peso_cobrable?: number | null;
  peso_cobrado?: number | null;
  tc?: number | null;
  tipo_tarifa?: string | null;
  children?: DetalleItem[];
}

interface DetalleOrden {
  loading: boolean;
  items: DetalleItem[];
  fallo?: boolean;
}

// De qué órdenes se puede abrir el desglose. Las de X-Pay ya tienen su propio
// diálogo (que es operativo, no de guías) y las de garantía no traen guías.
const FUENTE_DETALLE: Record<string, 'advisor' | 'client'> = {
  advisor_payment_orders: 'advisor',
  pobox_payments: 'client',
};

interface ApiResponse {
  success: boolean;
  filters: { service: ServiceKey; date_from: string; date_to: string; search: string; status: string; limit: number };
  totals: { rows: number; total_mxn: number; total_usd: number };
  summary: Record<string, { count: number; total_mxn: number; total_usd: number }>;
  rows: OrderRow[];
}

const SERVICE_TABS: { key: ServiceKey; label: string; color: string; emoji: string }[] = [
  { key: 'ALL',         label: 'Todos',       color: '#455A64', emoji: '📋' },
  { key: 'GEX',         label: 'GEX',         color: '#00838F', emoji: '🛡️' },
  { key: 'XPAY',        label: 'X-Pay',       color: '#5E35B1', emoji: '💱' },
  { key: 'AIR_CHN_MX',  label: 'TDI Aéreo',   color: '#1565C0', emoji: '✈️' },
  { key: 'TDI_EXPRESS', label: 'TDI Express', color: '#7B1FA2', emoji: '🚀' },
  { key: 'POBOX_USA',   label: 'PO Box',      color: '#BF360C', emoji: '📦' },
  { key: 'AA_DHL',      label: 'DHL',         color: '#F9A825', emoji: '🚚' },
  { key: 'MARITIMO',    label: 'Marítimo',    color: '#00695C', emoji: '🚢' },
];

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: 'all',       label: 'Todos los status' },
  { value: 'paid',      label: 'Pagadas' },
  { value: 'pending',   label: 'Pendientes' },
  { value: 'cancelled', label: 'Canceladas / rechazadas' },
];

const moneyFmt = (v: number, currency = 'MXN') => {
  if (!Number.isFinite(v)) return '—';
  const symbol = currency === 'MXN' ? '$' : (currency === 'USD' ? 'US$' : currency + ' ');
  return `${symbol}${v.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const dateFmt = (s: string | null | undefined) => {
  if (!s) return '—';
  try {
    return new Date(s).toLocaleString('es-MX', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch { return String(s); }
};

const dateInput = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const statusColor = (raw: string): 'default' | 'success' | 'warning' | 'error' | 'info' => {
  const s = raw.toLowerCase();
  if (['paid','pagado','completed','completado','active'].includes(s)) return 'success';
  if (['pending','pendiente','en_proceso','generated','draft'].includes(s)) return 'warning';
  if (['cancelled','cancelado','canceled','expired','expirado','rejected','rechazado','error_envio','refunded'].includes(s)) return 'error';
  return 'default';
};

export default function PaymentOrdersHistoryPage() {
  const token = localStorage.getItem('token') || '';
  const [service, setService] = useState<ServiceKey>('ALL');
  // Revisar medidas y recostear, desde la orden cuya cotizacion sale mal. La
  // herramienta vivia solo en el panel de administracion de China Aereo, tres
  // niveles adentro, y la gente que atiende estos tickets no entra ahi: el
  // panel que si tienen es este (tarea 1108).
  const [recosteo, setRecosteo] = useState<{ open: boolean; inicial: string }>({
    open: false,
    inicial: '',
  });
  const today = useMemo(() => new Date(), []);
  const defaultFrom = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 90);
    return d;
  }, []);
  const [dateFrom, setDateFrom] = useState(dateInput(defaultFrom));
  const [dateTo, setDateTo] = useState(dateInput(today));
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ApiResponse | null>(null);
  // Operación abierta en "Ver detalles". Se dibuja con lo que ya trae la fila,
  // sin pedir nada más al backend.
  const [detalle, setDetalle] = useState<OrderRow | null>(null);
  // Marcar / desmarcar EN CORRECCIÓN (tarea 874). El motivo es obligatorio:
  // es lo único que el asesor va a leer para saber qué arreglar.
  const [marcando, setMarcando] = useState<OrderRow | null>(null);
  const [motivo, setMotivo] = useState('');
  const [guardandoMarca, setGuardandoMarca] = useState(false);
  const [avisoMarca, setAvisoMarca] = useState<{ sev: 'success' | 'error' | 'warning'; msg: string } | null>(null);

  // ── Desglose de la orden (tarea 1084) ──────────────────────────────────────
  // La fila solo decía "N piezas" y un monto: para saber qué guías trae la
  // orden, con qué peso y con qué importe, había que generar o abrir el PDF de
  // la cotización, y el PDF solo existe si alguien ya lo compartió. Esto abre
  // el mismo desglose que ya usa el asesor, aquí, sin generar nada.
  //
  // Es el PRECIO AL CLIENTE repartido por guía: el mismo monto que ya muestra
  // la fila, desarmado. No trae costo interno, comisión ni utilidad — eso sigue
  // viviendo en el panel de administración, como dice la nota de abajo.
  const [expandidas, setExpandidas] = useState<Set<string>>(new Set());
  const [detalles, setDetalles] = useState<Record<string, DetalleOrden>>({});
  // Bitácora de cambios (tarea 1245): historial por orden.
  const [bitacora, setBitacora] = useState<{ ref: string; loading: boolean; movimientos: BitacoraMov[]; fallo?: boolean } | null>(null);
  const cargarBitacora = useCallback(async (ref: string) => {
    setBitacora({ ref, loading: true, movimientos: [] });
    try {
      const res = await fetch(`${API_URL}/api/admin/bitacora?orden_ref=${encodeURIComponent(ref)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(String(res.status));
      const json = await res.json();
      setBitacora({ ref, loading: false, movimientos: json.movimientos || [] });
    } catch {
      setBitacora({ ref, loading: false, movimientos: [], fallo: true });
    }
  }, [token]);

  // Generar el PDF de la orden BAJO DEMANDA para cualquier orden (tarea 1241).
  // El PDF "oficial" (cotizacion-<ref>.pdf) solo existe si el asesor lo compartio
  // al crear la orden; muchas ordenes no lo tienen y nadie (ni CS) podia bajarlo.
  // Aqui se arma una ventana imprimible con los datos de la orden (mismo detalle
  // que ya consulta esta pantalla) para que se pueda guardar/imprimir como PDF.
  const generarPdfOrden = useCallback(async (r: OrderRow) => {
    const fuente = FUENTE_DETALLE[r.source];
    if (!fuente) { setError('Esta orden no tiene PDF generable desde aquí.'); return; }
    const ref = String(r.reference || r.folio || '');
    const win = window.open('', '_blank', 'width=800,height=900');
    if (!win) { setError('Permite ventanas emergentes para generar el PDF.'); return; }
    win.document.write('<!doctype html><meta charset="utf-8"><body style="font-family:Arial,sans-serif;padding:40px;color:#333">Generando PDF…</body>');
    try {
      const res = await fetch(`${API_URL}/api/advisor/payment-orders/${r.id}/detail?source=${fuente}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(String(res.status));
      const json = await res.json();
      const order = json.order || {};
      const items: any[] = Array.isArray(json.items) ? json.items : [];
      const cb: any = json.cost_breakdown || {};
      const fmt = (n: any) => '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 });
      const esc = (s: any) => String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] as string));
      const hoy = new Date().toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' });
      const banco = order.bank_name || order.banco || '';
      const clabe = order.bank_clabe || order.clabe || '';
      const benef = order.beneficiario || '';
      const filas = items.filter((it) => it.venta_mxn != null).map((it) => {
        const hijas = Array.isArray(it.children) && it.children.length
          ? `<div style="font-size:10px;color:#777">${it.children.map((c: any) => esc(c.tracking)).join(' · ')}</div>` : '';
        return `<tr>
          <td style="padding:6px 8px;border-bottom:1px solid #eee">${esc(it.tracking)}${hijas}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:center">${it.weight ? Number(it.weight).toFixed(1) + ' kg' : '—'}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:center">${it.total_boxes || 1}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${fmt(it.venta_mxn)}</td>
        </tr>`;
      }).join('');
      // Desglose del total (tarea 1241): el PDF integraba la paquetería dentro
      // del total y no se podía auditar. Aquí se separan los conceptos tal como
      // los expone el backend en cost_breakdown, igual que el desglose de Cajito.
      const esDhl = Number(cb.dhl_total_guias || 0) > 0 || items.some((it) => it.service_type === 'AA_DHL');
      const lineasBd: string[] = [];
      const bdRow = (k: string, v: string) => lineasBd.push(`<div class="bdr"><span class="bk">${esc(k)}</span><span class="bv">${v}</span></div>`);
      if (esDhl) {
        if (Number(cb.dhl_importacion)) bdRow('Importación', fmt(cb.dhl_importacion));
        if (Number(cb.dhl_impuesto)) bdRow('Impuesto de aduana', fmt(cb.dhl_impuesto));
        bdRow('Paquetería (última milla)', fmt(cb.dhl_paqueteria || 0));
        if (Math.abs(Number(cb.dhl_ajuste) || 0) >= 0.5) bdRow('Ajuste', fmt(cb.dhl_ajuste));
      } else {
        if (Number(cb.pobox)) bdRow('Servicio', fmt(cb.pobox));
        // Paquetería SIEMPRE visible, aunque sea 0 o "por cobrar" (es lo que pide auditoría).
        bdRow('Paquetería (envío nacional)', cb.paqueteria_collect
          ? ('Por cobrar' + (cb.paqueteria_carrier ? ' · ' + esc(cb.paqueteria_carrier) : ''))
          : fmt(cb.paqueteria || 0));
        if (Number(cb.gex)) bdRow('Seguro de envío (GEX)', fmt(cb.gex));
        if (Number(cb.cargos_extra)) bdRow('Cargos extra', fmt(cb.cargos_extra));
        if (Number(cb.descuento)) bdRow('Descuento', fmt(cb.descuento));
        if (Math.abs(Number(cb.ajuste) || 0) >= 0.5) bdRow('Ajuste', fmt(cb.ajuste));
      }
      const desglose = `<div class="bd"><div class="bdt">Desglose del total</div>${lineasBd.join('')}
<div class="bdr bdtot"><span class="bk">TOTAL A PAGAR</span><span class="bv">${fmt(r.amount)} ${esc(r.currency || 'MXN')}</span></div></div>`;
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>Orden ${esc(ref)}</title>
<style>@page{size:A4;margin:28px 36px}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#222;font-size:12px}
.h{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #FF6B00;padding-bottom:10px;margin-bottom:16px}
.logo{font-size:22px;font-weight:900;color:#FF6B00}.logo span{color:#111}.title{background:#FF6B00;color:#fff;padding:8px 14px;border-radius:6px;margin-bottom:14px}
.title h1{font-size:15px;margin:0}.grid{display:grid;grid-template-columns:1fr 1fr;gap:4px 18px;margin-bottom:14px}
.lbl{color:#666}.v{font-weight:600}table{width:100%;border-collapse:collapse;margin-top:6px}
th{background:#f5f5f5;padding:7px 8px;text-align:left;font-size:10px;text-transform:uppercase;border-bottom:2px solid #FF6B00}
th:last-child{text-align:right}.tot{background:#FFF8F0;font-weight:700;font-size:13px}.tot td{padding:9px 8px;border-top:2px solid #FF6B00}
.pay{background:#F9FBF5;border:1px solid #C8E6C9;border-radius:8px;padding:12px;margin-top:14px;font-size:11px}
.pay .row{margin-bottom:3px}.pay .k{color:#666;display:inline-block;min-width:110px}.foot{margin-top:18px;font-size:9px;color:#888;text-align:center}
.bd{margin-top:14px;max-width:320px;margin-left:auto}.bdt{font-size:10px;text-transform:uppercase;color:#666;border-bottom:1px solid #eee;padding-bottom:4px;margin-bottom:4px}
.bdr{display:flex;justify-content:space-between;padding:4px 0;font-size:12px}.bk{color:#555}.bv{font-weight:600;text-align:right}
.bdtot{border-top:2px solid #FF6B00;margin-top:4px;padding-top:7px;font-size:13px;font-weight:800}.bdtot .bv{color:#E65100}</style></head>
<body>
<div class="h"><div class="logo">Entrega<span>X</span></div><div style="text-align:right;font-size:10px;color:#555">Monterrey, N.L., México<br>www.entregax.com</div></div>
<div class="title"><h1>ORDEN DE PAGO / COTIZACIÓN</h1><div style="font-size:11px">Folio: <b>${esc(ref)}</b> &nbsp;·&nbsp; ${hoy}</div></div>
<div class="grid">
  <div><span class="lbl">Cliente: </span><span class="v">${esc(r.client_name || order.client_name || '-')}</span></div>
  <div><span class="lbl">Casillero: </span><span class="v">${esc(r.client_box_id || order.client_box_id || '-')}</span></div>
  <div><span class="lbl">Servicio: </span><span class="v">${esc(r.service_label || '-')}</span></div>
  <div><span class="lbl">Estado: </span><span class="v">${esc(r.status_label || r.status || '-')}</span></div>
</div>
<table><thead><tr><th>Guía</th><th style="text-align:center">Peso</th><th style="text-align:center">Cajas</th><th style="text-align:right">Importe (MXN)</th></tr></thead>
<tbody>${filas || `<tr><td colspan="4" style="padding:10px;color:#777">Sin desglose por guía.</td></tr>`}</tbody></table>
${desglose}
${(banco || clabe) ? `<div class="pay"><b>Datos de pago</b>
  ${banco ? `<div class="row"><span class="k">Banco:</span> ${esc(banco)}</div>` : ''}
  ${benef ? `<div class="row"><span class="k">Beneficiario:</span> ${esc(benef)}</div>` : ''}
  ${clabe ? `<div class="row"><span class="k">CLABE:</span> ${esc(clabe)}</div>` : ''}
  <div class="row"><span class="k">Concepto:</span> <b style="color:#E65100">${esc(ref)}</b></div>
  <div style="margin-top:6px;color:#C62828;font-size:10px">Incluye el folio ${esc(ref)} en el concepto para que el pago se acredite.</div></div>` : ''}
<div class="foot">Documento informativo generado el ${hoy}. No es un comprobante fiscal.</div>
<script>window.onload=function(){setTimeout(function(){window.print()},300)}</script>
</body></html>`;
      win.document.open(); win.document.write(html); win.document.close();
    } catch (e: any) {
      try { win.document.body.innerHTML = 'No se pudo generar el PDF de la orden.'; } catch { /* */ }
      setError('No se pudo generar el PDF de la orden.');
    }
  }, [token]);

  const cargarDetalle = useCallback(async (r: OrderRow, rowKey: string) => {
    const fuente = FUENTE_DETALLE[r.source];
    if (!fuente) return;
    setDetalles((prev) => ({ ...prev, [rowKey]: { loading: true, items: prev[rowKey]?.items || [] } }));
    try {
      const res = await fetch(
        `${API_URL}/api/advisor/payment-orders/${r.id}/detail?source=${fuente}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!res.ok) throw new Error(String(res.status));
      const json = await res.json();
      setDetalles((prev) => ({ ...prev, [rowKey]: { loading: false, items: json.items || [] } }));
    } catch {
      setDetalles((prev) => ({ ...prev, [rowKey]: { loading: false, items: [], fallo: true } }));
    }
  }, [token]);

  const alternarDesglose = useCallback((r: OrderRow, rowKey: string) => {
    setExpandidas((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else {
        next.add(rowKey);
        if (!detalles[rowKey]) void cargarDetalle(r, rowKey);
      }
      return next;
    });
  }, [detalles, cargarDetalle]);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const qs = new URLSearchParams({
        service,
        date_from: dateFrom,
        date_to: dateTo,
        search,
        status,
        limit: '500',
      });
      const res = await fetch(`${API_URL}/api/admin/payment-orders-history?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const d = await res.json();
      if (!res.ok || !d.success) {
        throw new Error(d?.error || 'No se pudo cargar el historial');
      }
      setData(d as ApiResponse);
    } catch (e: any) {
      setError(e?.message || 'Error de red');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [service, dateFrom, dateTo, search, status, token]);

  useEffect(() => { load(); }, [load]);

  const marcarCorreccion = async () => {
    if (!marcando || !motivo.trim()) return;
    setGuardandoMarca(true);
    try {
      const res = await fetch(`${API_URL}/api/admin/xpay/payment-requests/${marcando.id}/correccion`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: motivo.trim() }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d?.error || 'No se pudo marcar');
      setAvisoMarca({
        sev: d.proveedor_ya_pagado ? 'warning' : 'success',
        msg: d.aviso || 'Orden marcada. El asesor ya puede corregir los datos del beneficiario.',
      });
      setMarcando(null); setMotivo(''); setDetalle(null);
      load();
    } catch (e: any) {
      setAvisoMarca({ sev: 'error', msg: e?.message || 'No se pudo marcar' });
    } finally {
      setGuardandoMarca(false);
    }
  };

  const quitarCorreccion = async (r: OrderRow) => {
    setGuardandoMarca(true);
    try {
      const res = await fetch(`${API_URL}/api/admin/xpay/payment-requests/${r.id}/correccion`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d?.error || 'No se pudo quitar la marca');
      setAvisoMarca({ sev: 'success', msg: 'Se quitó la marca de corrección.' });
      setDetalle(null);
      load();
    } catch (e: any) {
      setAvisoMarca({ sev: 'error', msg: e?.message || 'No se pudo quitar la marca' });
    } finally {
      setGuardandoMarca(false);
    }
  };

  const rows = data?.rows || [];

  return (
    <Box>
      {/* Encabezado + filtros */}
      <Paper sx={{ p: 2, borderRadius: 2, mb: 2 }}>
        <Stack direction="row" alignItems="center" spacing={1.5} sx={{ mb: 1.5 }}>
          <ReceiptLongIcon sx={{ color: '#F05A28' }} />
          <Box>
            <Typography variant="h6" fontWeight={700}>Historial de Órdenes de Pago</Typography>
            <Typography variant="caption" color="text.secondary">
              Consulta unificada por servicio. Lo único que se cambia desde aquí es marcar una orden X-Pay en corrección.
            </Typography>
          </Box>
        </Stack>

        <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ flexWrap: 'wrap' }}>
          <TextField
            label="Desde" type="date" size="small"
            value={dateFrom} onChange={(e) => setDateFrom(e.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
            sx={{ minWidth: 150 }}
          />
          <TextField
            label="Hasta" type="date" size="small"
            value={dateTo} onChange={(e) => setDateTo(e.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
            sx={{ minWidth: 150 }}
          />
          <TextField
            select size="small" label="Status" value={status}
            onChange={(e) => setStatus(e.target.value)}
            sx={{ minWidth: 200 }}
          >
            {STATUS_OPTIONS.map((s) => (
              <MenuItem key={s.value} value={s.value}>{s.label}</MenuItem>
            ))}
          </TextField>
          <TextField
            size="small" placeholder="Buscar por folio, referencia, cliente o box"
            value={search} onChange={(e) => setSearch(e.target.value)}
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon sx={{ fontSize: 18, color: '#888' }} />
                  </InputAdornment>
                ),
              },
            }}
            sx={{ minWidth: 260, flex: 1 }}
          />
        </Stack>
      </Paper>

      {/* Tabs por servicio */}
      <Paper sx={{ borderRadius: 2, mb: 2 }}>
        <Tabs
          value={service} onChange={(_, v) => setService(v as ServiceKey)}
          variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile
          textColor="primary" indicatorColor="primary"
          sx={{ px: 1 }}
        >
          {SERVICE_TABS.map((t) => {
            const summary = data?.summary?.[t.key];
            const count = summary?.count || (t.key === 'ALL' ? (data?.totals?.rows || 0) : 0);
            return (
              <Tab
                key={t.key}
                value={t.key}
                label={
                  <Stack direction="row" spacing={0.75} alignItems="center">
                    <span>{t.emoji}</span>
                    <span>{t.label}</span>
                    {t.key === 'ALL' ? null : (
                      <Chip
                        size="small"
                        label={count}
                        sx={{
                          height: 18, fontSize: 10, fontWeight: 700,
                          bgcolor: t.color, color: '#fff',
                        }}
                      />
                    )}
                  </Stack>
                }
                sx={{ textTransform: 'none', fontWeight: 700, minHeight: 44 }}
              />
            );
          })}
        </Tabs>
      </Paper>

      {/* Resumen del filtro actual */}
      {data && !loading && (
        <Paper sx={{ p: 1.5, borderRadius: 2, mb: 2, display: 'flex', gap: 3, flexWrap: 'wrap' }}>
          <Box>
            <Typography variant="caption" color="text.secondary">Órdenes en el rango</Typography>
            <Typography variant="h6" fontWeight={800}>{data.totals.rows.toLocaleString('es-MX')}</Typography>
          </Box>
        </Paper>
      )}

      {/* Tabla */}
      <Paper sx={{ borderRadius: 2, overflow: 'hidden' }}>
        {loading ? (
          <Box sx={{ py: 6, display: 'flex', justifyContent: 'center' }}>
            <CircularProgress />
          </Box>
        ) : error ? (
          <Alert severity="error" sx={{ m: 2 }}>{error}</Alert>
        ) : rows.length === 0 ? (
          <Box sx={{ py: 6, textAlign: 'center', color: '#888' }}>
            Sin órdenes en el rango seleccionado.
          </Box>
        ) : (
          <TableContainer>
            <Table size="small" stickyHeader>
              <TableHead>
                <TableRow sx={{ '& th': { bgcolor: '#111', color: '#fff', fontWeight: 700 } }}>
                  <TableCell>Fecha</TableCell>
                  <TableCell>Servicio</TableCell>
                  <TableCell>Folio / Referencia</TableCell>
                  <TableCell>Cliente</TableCell>
                  <TableCell align="right">Monto</TableCell>
                  <TableCell align="center">Guías</TableCell>
                  <TableCell>Status</TableCell>
                  <TableCell>Pagado</TableCell>
                  <TableCell>Origen</TableCell>
                  <TableCell align="center">Accesos</TableCell>
                  <TableCell align="center">PDF</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((r) => {
                  const tab = SERVICE_TABS.find((t) => t.key === r.service);
                  const rowKey = `${r.source}-${r.id}`;
                  const puedeDesglosar = !!FUENTE_DETALLE[r.source] && (r.items_count || 0) > 0;
                  const abierta = expandidas.has(rowKey);
                  return (
                    <Fragment key={rowKey}>
                    <TableRow hover sx={{ '& td': { borderBottom: abierta ? 'none' : undefined } }}>
                      <TableCell><Typography variant="caption">{dateFmt(r.created_at)}</Typography></TableCell>
                      <TableCell>
                        <Chip
                          size="small"
                          label={`${tab?.emoji || ''} ${r.service_label}`}
                          sx={{ bgcolor: tab?.color || '#666', color: '#fff', fontWeight: 700, fontSize: 11 }}
                        />
                      </TableCell>
                      <TableCell>
                        <Typography variant="caption" fontFamily="monospace" fontWeight={700}>
                          {r.folio || r.reference || '—'}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" fontWeight={600}>{r.client_name || '—'}</Typography>
                        {r.client_box_id && (
                          <Typography variant="caption" color="text.secondary">{r.client_box_id}</Typography>
                        )}
                      </TableCell>
                      <TableCell align="right">
                        <Typography variant="body2" fontWeight={700}>
                          {moneyFmt(r.amount, r.currency)}
                        </Typography>
                      </TableCell>
                      {/* El desglose se abria con un numero azul y una flechita, y
                          nadie lo encontraba: parecia un dato, no un boton. Ahora
                          dice lo que hace. */}
                      <TableCell align="center">
                        {puedeDesglosar ? (
                          <Tooltip title={abierta ? 'Ocultar el desglose' : 'Ver guías, peso e importe'}>
                            <Button
                              size="small"
                              variant={abierta ? 'contained' : 'outlined'}
                              onClick={() => alternarDesglose(r, rowKey)}
                              endIcon={abierta ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
                              sx={{
                                py: 0, px: 1, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap',
                                textTransform: 'none', borderRadius: 1.5,
                                ...(abierta
                                  ? { bgcolor: '#1565C0', '&:hover': { bgcolor: '#0D47A1' } }
                                  : { color: '#1565C0', borderColor: '#90CAF9' }),
                              }}
                            >
                              Ver {r.items_count}
                            </Button>
                          </Tooltip>
                        ) : (
                          <Typography variant="caption">{r.items_count || '—'}</Typography>
                        )}
                      </TableCell>
                      <TableCell>
                        <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap" useFlexGap>
                          <Chip size="small" color={statusColor(r.status)} label={r.status_label} sx={{ fontWeight: 700 }} />
                          {/* La marca no reemplaza al estatus: la orden sigue
                              en la etapa que iba, nomás con los datos del
                              beneficiario abiertos para el asesor. */}
                          {r.xpay_detail?.correccion_abierta && (
                            <Tooltip title={String(r.xpay_detail?.correccion_motivo || 'En corrección')}>
                              <Chip size="small" label="EN CORRECCIÓN"
                                sx={{ fontWeight: 800, fontSize: 10, bgcolor: '#7B1FA2', color: '#fff' }} />
                            </Tooltip>
                          )}
                        </Stack>
                      </TableCell>
                      <TableCell><Typography variant="caption">{dateFmt(r.paid_at)}</Typography></TableCell>
                      <TableCell>
                        <Typography variant="caption" color="text.secondary" sx={{ fontSize: 10 }}>
                          {origenLabel(r)}
                        </Typography>
                      </TableCell>
                      {/* Documentos de la operación. Los mismos accesos que ya
                          tiene el panel de administración: el comprobante del
                          pago al proveedor —que es el que se pide—, la factura
                          y el comprobante que subió el cliente. Antes esta
                          pantalla no los traía y había que ir a pedirlos. */}
                      <TableCell align="center">
                        {(r.xpay_detail || r.comprobante_proveedor_url || r.factura_url || r.comprobante_cliente_url || r.reference || r.folio) ? (
                          <Stack direction="row" spacing={0} justifyContent="center">
                            {(r.reference || r.folio) && (
                              <Tooltip title="Bitácora de cambios">
                                <IconButton size="small" onClick={() => cargarBitacora(String(r.reference || r.folio))}>
                                  <HistoryIcon fontSize="small" />
                                </IconButton>
                              </Tooltip>
                            )}
                            {r.xpay_detail && (
                              <Tooltip title="Ver detalles">
                                <IconButton size="small" color="primary" onClick={() => setDetalle(r)}>
                                  <InfoOutlinedIcon fontSize="small" />
                                </IconButton>
                              </Tooltip>
                            )}
                            {r.comprobante_cliente_url && (
                              <Tooltip title="Comprobante del cliente">
                                <IconButton size="small" component="a"
                                  href={r.comprobante_cliente_url} target="_blank" rel="noopener">
                                  <OpenInNewIcon fontSize="small" />
                                </IconButton>
                              </Tooltip>
                            )}
                            {r.comprobante_proveedor_url && (
                              <Tooltip title="Comprobante de pago al proveedor">
                                <IconButton size="small" color="success" component="a"
                                  href={r.comprobante_proveedor_url} target="_blank" rel="noopener">
                                  <VerifiedIcon fontSize="small" />
                                </IconButton>
                              </Tooltip>
                            )}
                            {r.factura_url && (
                              <Tooltip title="Factura">
                                <IconButton size="small" color="primary" component="a"
                                  href={r.factura_url} target="_blank" rel="noopener">
                                  <ReceiptIcon fontSize="small" />
                                </IconButton>
                              </Tooltip>
                            )}
                          </Stack>
                        ) : <Typography variant="caption" color="text.disabled">—</Typography>}
                      </TableCell>
                      <TableCell align="center">
                        {(r.reference || r.folio) ? (
                          r.has_pdf ? (
                            <Tooltip title="Descargar orden en PDF (compartido por el asesor)">
                              <IconButton size="small" sx={{ color: '#C62828' }}
                                onClick={() => window.open(`/orden-de-pago/${encodeURIComponent(String(r.reference || r.folio))}`, '_blank')}>
                                <PictureAsPdfIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>
                          ) : FUENTE_DETALLE[r.source] ? (
                            <Tooltip title="Generar PDF de la orden">
                              <IconButton size="small" sx={{ color: '#C62828' }} onClick={() => generarPdfOrden(r)}>
                                <PictureAsPdfIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>
                          ) : <Typography variant="caption" color="text.disabled">—</Typography>
                        ) : <Typography variant="caption" color="text.disabled">—</Typography>}
                      </TableCell>
                    </TableRow>
                    {abierta && (() => {
                      const det = detalles[rowKey];
                      // Aplanar: el master y, debajo, sus hijas. Una caja
                      // consolidada cobra el reempaque completo y sus hijas van
                      // adentro sin importe propio, por eso el importe de una
                      // hija puede venir vacío: no es un dato faltante.
                      const lineas: Array<DetalleItem & { hija?: boolean }> = [];
                      for (const it of det?.items || []) {
                        lineas.push(it);
                        for (const c of (Array.isArray(it.children) ? it.children : [])) {
                          lineas.push({ ...c, hija: true });
                        }
                      }
                      const medidas = (i: DetalleItem) => {
                        const l = Number(i.lengthCm) || 0, w = Number(i.widthCm) || 0, h = Number(i.heightCm) || 0;
                        return (l > 0 || w > 0 || h > 0) ? `${l}×${w}×${h} cm` : '—';
                      };
                      const suma = lineas.reduce((a, i) => a + (Number(i.venta_mxn) || 0), 0);
                      const sumaUsd = lineas.reduce((a, i) => a + (i.hija ? 0 : (Number(i.costo_usd) || 0)), 0);
                      const dolares = (v: number) => v > 0
                        ? '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                        : '—';
                      // Peso real, volumétrico y medidas: de ahí sale el peso cobrable,
                      // pero ninguno merece columna propia.
                      // Los decimales con los que se COBRA: el peso cobrable
                      // multiplica a la tarifa, y redondeado a uno el renglón no
                      // cuadraba — 26.44 × 16.40 = 433.62, impreso como 26.4
                      // parecía 432.96 (tarea 1086).
                      const kgTxt = (n: any) => {
                        const v = Number(n || 0);
                        return (Math.abs(v - Number(v.toFixed(1))) < 0.005 ? v.toFixed(1) : v.toFixed(2)) + ' kg';
                      };
                      const bajoLaGuia = (i: DetalleItem) => [
                        Number(i.weight) > 0 ? kgTxt(i.weight) + ' real' : '',
                        Number(i.peso_volumetrico) > 0 ? kgTxt(i.peso_volumetrico) + ' vol' : '',
                        medidas(i) !== '—' ? medidas(i) : '',
                        // La tarifa por kilo no explica el precio con el peso cobrable:
                        // se dice sobre que peso se cobro (1086).
                        Number(i.peso_cobrado) > 0
                          ? 'cobrado sobre ' + kgTxt(i.peso_cobrado) : '',
                      ].filter(Boolean).join(' · ');
                      return (
                        <TableRow>
                          <TableCell colSpan={11} sx={{ bgcolor: '#FAFAFA', pt: 0, pb: 1.5 }}>
                            <Box sx={{ px: 2 }}>
                              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
                                <Typography variant="caption" fontWeight={700} color="text.secondary">
                                  Guías de esta orden
                                </Typography>
                                <Box sx={{ flexGrow: 1 }} />
                                {/* Solo aéreo: el peso cobrable y su tarifa son de
                                    este servicio. */}
                                {r.service === 'AIR_CHN_MX' && lineas.length > 0 && (
                                  <Button
                                    size="small"
                                    startIcon={<ScaleIcon fontSize="small" />}
                                    onClick={() => setRecosteo({
                                      open: true,
                                      inicial: lineas
                                        .filter((i) => !i.hija && i.tracking)
                                        .map((i) => i.tracking)
                                        .join(' '),
                                    })}
                                    sx={{ fontSize: 11 }}
                                  >
                                    Revisar medidas y recostear
                                  </Button>
                                )}
                              </Box>
                              {det?.loading ? (
                                <Typography variant="caption" color="text.secondary">Cargando desglose…</Typography>
                              ) : det?.fallo ? (
                                <Typography variant="caption" color="error">
                                  No se pudo cargar el desglose de esta orden.
                                </Typography>
                              ) : lineas.length === 0 ? (
                                <Typography variant="caption" color="text.secondary">
                                  Esta orden no tiene guías con detalle disponible.
                                </Typography>
                              ) : (
                                <Table size="small"
                                  sx={{ '& td, & th': { py: 0.25, fontSize: 12, borderBottom: '1px solid #EEE' } }}>
                                  <TableHead>
                                    <TableRow>
                                      <TableCell>Guía</TableCell>
                                      <TableCell>Contenido</TableCell>
                                      <TableCell align="right">Costo USD</TableCell>
                                      <TableCell align="right">USD / kg</TableCell>
                                      <TableCell align="right">Peso cobrable</TableCell>
                                      <TableCell align="right">T. cambio</TableCell>
                                      <TableCell align="right">Importe</TableCell>
                                    </TableRow>
                                  </TableHead>
                                  <TableBody>
                                    {lineas.map((i, k) => (
                                      <TableRow key={k} sx={i.hija ? { bgcolor: '#FFF8F0' } : undefined}>
                                        <TableCell sx={{ pl: i.hija ? 3 : 1 }}>
                                          <Box component="span" sx={{ fontFamily: 'monospace' }}>
                                            {i.hija ? '↳ ' : ''}{i.tracking || '—'}
                                          </Box>
                                          <Typography variant="caption" sx={{ display: 'block', color: 'text.disabled', fontSize: '0.62rem' }}>
                                            {bajoLaGuia(i) || '—'}
                                          </Typography>
                                        </TableCell>
                                        <TableCell sx={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                          {i.description || '—'}
                                        </TableCell>
                                        <TableCell align="right">{dolares(Number(i.costo_usd) || 0)}</TableCell>
                                        {/* Start Up es un precio PLANO por tramo de peso: el
                                            por-kilo que saldría aquí es derivado. */}
                                        <TableCell align="right">
                                          {String(i.tipo_tarifa || '') === 'SU'
                                            ? 'plano'
                                            : (Number(i.precio_por_kg_usd) > 0 ? '$' + Number(i.precio_por_kg_usd).toFixed(2) : '—')}
                                        </TableCell>
                                        <TableCell align="right">
                                          {Number(i.peso_cobrable) > 0 ? kgTxt(i.peso_cobrable) : '—'}
                                        </TableCell>
                                        <TableCell align="right">
                                          {Number(i.tc) > 0 ? '$' + Number(i.tc).toFixed(2) : '—'}
                                        </TableCell>
                                        <TableCell align="right" sx={{ fontWeight: 600 }}>
                                          {i.venta_mxn == null ? '—' : moneyFmt(Number(i.venta_mxn) || 0, 'MXN')}
                                        </TableCell>
                                      </TableRow>
                                    ))}
                                    <TableRow>
                                      <TableCell colSpan={2} align="right" sx={{ fontWeight: 700, border: 0 }}>
                                        Suma de las guías
                                      </TableCell>
                                      <TableCell align="right" sx={{ fontWeight: 700, border: 0 }}>
                                        {dolares(sumaUsd)}
                                      </TableCell>
                                      <TableCell colSpan={3} sx={{ border: 0 }} />
                                      <TableCell align="right" sx={{ fontWeight: 800, border: 0 }}>
                                        {moneyFmt(suma, 'MXN')}
                                      </TableCell>
                                    </TableRow>
                                    {Math.abs(suma - Number(r.amount || 0)) > 1 && (
                                      <TableRow>
                                        <TableCell colSpan={7} sx={{ border: 0, pt: 0 }}>
                                          {/* La orden puede cobrar menos que la suma de sus guías
                                              cuando se aplicó saldo a favor o línea de crédito, y
                                              más cuando trae cargos extra. Se dice en lugar de
                                              dejar dos números que no cuadran a la vista. */}
                                          <Typography variant="caption" color="text.secondary">
                                            La orden cobra {moneyFmt(Number(r.amount || 0), r.currency)}: la diferencia
                                            contra la suma de las guías son cargos extra, descuentos, saldo a favor o
                                            línea de crédito aplicados a la orden.
                                          </Typography>
                                        </TableCell>
                                      </TableRow>
                                    )}
                                  </TableBody>
                                </Table>
                              )}
                            </Box>
                          </TableCell>
                        </TableRow>
                      );
                    })()}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </Paper>

      {/* Revisar medidas y recostear las guías de una orden aérea */}
      <RecosteoAereoDialog
        open={recosteo.open}
        inicial={recosteo.inicial}
        onClose={() => setRecosteo({ open: false, inicial: '' })}
        onAplicado={() => { setDetalles({}); }}
      />

      {/* Ver detalles. Es el detalle OPERATIVO de la operación: quién recibe el
          dinero, en qué banco, en qué etapa va y con qué fechas. No lleva
          porcentajes de costo, comisión de asesor ni utilidad —eso vive en el
          panel de administración, que pide nivel dirección, y esta pantalla la
          abre servicio a cliente—. */}
      <Dialog open={!!detalle} onClose={() => setDetalle(null)} maxWidth="sm" fullWidth>
        {detalle && (() => {
          const d = detalle.xpay_detail || {};
          const carril = d.es_hibrida ? 'Híbrida' : (d.es_pesos ? 'En pesos' : 'Normal');
          const campos: [string, any][] = [
            ['Referencia', detalle.reference],
            ['Cliente', [detalle.client_name, detalle.client_box_id].filter(Boolean).join(' · ')],
            ['Asesor', d.advisor_name],
            ['Monto de la operación', moneyFmt(detalle.amount, detalle.currency)],
            ['Total pagado por el cliente', d.monto_mxn_total != null ? moneyFmt(d.monto_mxn_total, 'MXN') : null],
            ['Tipo de cambio al cliente', d.tc_cliente_final != null ? String(d.tc_cliente_final) : null],
            ['Beneficiario', d.beneficiario_nombre],
            ['Banco del beneficiario', d.beneficiario_banco],
            ['Cuenta / IBAN', d.beneficiario_cuenta],
            ['SWIFT / BIC', d.beneficiario_swift],
            ['Servicio', d.servicio === 'pago_con_factura' ? 'Pago con factura' : (d.servicio === 'pago_sin_factura' ? 'Pago sin factura' : d.servicio)],
            ['Carril', carril],
            ['Razón social a facturar', d.cf_razon_social],
            ['RFC', d.cf_rfc],
            ['Operado con', origenLabel(detalle)],
            ['Creada', dateFmt(detalle.created_at)],
            ['Comprobante del cliente', dateFmt(d.comprobante_subido_at)],
            ['Pagado al proveedor', dateFmt(d.proveedor_pagado_at)],
            ['Factura emitida', dateFmt(d.factura_emitida_at)],
            ['Enviado al proveedor', d.proveedor_monto_enviado != null
              ? `${d.proveedor_monto_enviado} ${d.proveedor_moneda_enviada || ''}`.trim() : null],
            ['Referencia del proveedor', d.referencia_proveedor],
            ['Error', d.error_message],
            ['En corrección desde', d.correccion_abierta ? dateFmt(d.correccion_abierta_at) : null],
            ['Marcada por', d.correccion_abierta ? d.correccion_marcada_por : null],
            ['Qué hay que corregir', d.correccion_abierta ? d.correccion_motivo : null],
            ['Correcciones hechas', Number(d.correccion_numero) > 0 ? String(d.correccion_numero) : null],
          ];
          return (
            <>
              <DialogTitle sx={{ pb: 1 }}>
                <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                  <Typography variant="h6" fontWeight={800}>{detalle.reference || '—'}</Typography>
                  <Chip size="small" color={statusColor(detalle.status)} label={detalle.status_label} sx={{ fontWeight: 700 }} />
                  {d.estatus_factura && <Chip size="small" variant="outlined" label={`Factura: ${d.estatus_factura}`} />}
                  {d.estatus_proveedor && <Chip size="small" variant="outlined" label={`Proveedor: ${d.estatus_proveedor}`} />}
                  {d.correccion_abierta && (
                    <Chip size="small" label="EN CORRECCIÓN" sx={{ fontWeight: 800, bgcolor: '#7B1FA2', color: '#fff' }} />
                  )}
                </Stack>
              </DialogTitle>
              <DialogContent dividers>
                <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.2 }}>
                  {campos.filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== '—').map(([k, v]) => (
                    <Box key={k}>
                      <Typography variant="caption" color="text.secondary">{k}</Typography>
                      <Typography variant="body2" fontWeight={600} sx={{ wordBreak: 'break-word' }}>{String(v)}</Typography>
                    </Box>
                  ))}
                </Box>
                {(detalle.comprobante_proveedor_url || detalle.factura_url || detalle.comprobante_cliente_url) && (
                  <>
                    <Divider sx={{ my: 2 }} />
                    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                      {detalle.comprobante_cliente_url && (
                        <Button size="small" variant="outlined" startIcon={<OpenInNewIcon />}
                          component="a" href={detalle.comprobante_cliente_url} target="_blank" rel="noopener">
                          Comprobante del cliente
                        </Button>
                      )}
                      {detalle.factura_url && (
                        <Button size="small" variant="outlined" startIcon={<ReceiptIcon />}
                          component="a" href={detalle.factura_url} target="_blank" rel="noopener">
                          Factura
                        </Button>
                      )}
                      {detalle.comprobante_proveedor_url && (
                        <Button size="small" variant="outlined" color="success" startIcon={<VerifiedIcon />}
                          component="a" href={detalle.comprobante_proveedor_url} target="_blank" rel="noopener">
                          Comprobante de pago al proveedor
                        </Button>
                      )}
                    </Stack>
                  </>
                )}
              </DialogContent>
              <DialogActions sx={{ justifyContent: 'space-between' }}>
                {/* Marcar en corrección solo tiene sentido en X-Pay y cuando el
                    cliente ya pagó: antes de eso la orden se cancela y se
                    levanta de nuevo, que es más limpio (tarea 874). */}
                <Box>
                  {detalle.source === 'entangled' && (
                    d.correccion_abierta ? (
                      <Button size="small" color="secondary" disabled={guardandoMarca}
                        onClick={() => quitarCorreccion(detalle)}>
                        Quitar la marca de corrección
                      </Button>
                    ) : (d.comprobante_pagado && detalle.status !== 'cancelado') ? (
                      <Button size="small" variant="outlined" startIcon={<EditNoteIcon />}
                        onClick={() => { setMarcando(detalle); setMotivo(''); }}>
                        Marcar en corrección
                      </Button>
                    ) : null
                  )}
                </Box>
                <Button onClick={() => setDetalle(null)}>Cerrar</Button>
              </DialogActions>
            </>
          );
        })()}
      </Dialog>

      {/* Marcar EN CORRECCIÓN. El motivo es obligatorio porque es lo único que
          el asesor va a leer para saber qué dato está mal (tarea 874). */}
      <Dialog open={!!marcando} onClose={() => setMarcando(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Marcar {marcando?.reference || 'la orden'} en corrección</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            El asesor va a poder arreglar los datos del beneficiario —banco, cuenta, SWIFT,
            nombre, direcciones— sin cancelar la orden. Los montos, el tipo de cambio y las
            comisiones no se tocan. Al guardar, el proveedor recibe el aviso con lo que cambió.
          </Typography>
          <TextField
            autoFocus fullWidth multiline minRows={3} size="small"
            label="¿Qué hay que corregir?"
            placeholder="Ej.: el SWIFT no corresponde al banco; el proveedor mandó otra cuenta"
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
            helperText="Lo lee el asesor en su aviso"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setMarcando(null)}>Cancelar</Button>
          <Button variant="contained" disabled={!motivo.trim() || guardandoMarca} onClick={marcarCorreccion}>
            {guardandoMarca ? 'Marcando…' : 'Marcar en corrección'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Bitácora de cambios de la orden (tarea 1245) */}
      <Dialog open={!!bitacora} onClose={() => setBitacora(null)} maxWidth="md" fullWidth>
        <DialogTitle sx={{ pb: 0.5 }}>
          Bitácora de cambios
          <Typography variant="caption" color="text.secondary" display="block" fontFamily="monospace">
            {bitacora?.ref}
          </Typography>
        </DialogTitle>
        <DialogContent dividers>
          {bitacora?.loading ? (
            <Box sx={{ textAlign: 'center', py: 3 }}><CircularProgress size={28} /></Box>
          ) : bitacora?.fallo ? (
            <Alert severity="error">No se pudo cargar la bitácora.</Alert>
          ) : (bitacora?.movimientos.length === 0) ? (
            <Typography color="text.secondary" variant="body2" sx={{ py: 1 }}>
              Sin cambios registrados para esta orden. La bitácora registra los cambios de
              aquí en adelante; los cargos y descuentos ya aplicados sí aparecen.
            </Typography>
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Fecha</TableCell>
                  <TableCell>Cambio</TableCell>
                  <TableCell>Antes</TableCell>
                  <TableCell>Después</TableCell>
                  <TableCell>Quién</TableCell>
                  <TableCell>Detalle</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {(bitacora?.movimientos || []).map((m, i) => (
                  <TableRow key={i}>
                    <TableCell><Typography variant="caption">{dateFmt(m.fecha)}</Typography></TableCell>
                    <TableCell>
                      <Chip size="small" label={m.campo}
                        color={m.campo === 'descuento' ? 'success' : m.campo === 'cargo_extra' ? 'warning' : 'default'} />
                      {m.guia_tracking && (
                        <Typography variant="caption" display="block" fontFamily="monospace" color="text.secondary">
                          {m.guia_tracking}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell><Typography variant="caption">{m.valor_antes ?? '—'}</Typography></TableCell>
                    <TableCell><Typography variant="caption" fontWeight={700}>{m.valor_despues ?? '—'}</Typography></TableCell>
                    <TableCell><Typography variant="caption">{m.actor_nombre || '—'}</Typography></TableCell>
                    <TableCell><Typography variant="caption" color="text.secondary">{m.motivo || m.origen || ''}</Typography></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setBitacora(null)}>Cerrar</Button>
        </DialogActions>
      </Dialog>

      <Snackbar open={!!avisoMarca} autoHideDuration={8000} onClose={() => setAvisoMarca(null)}>
        <Alert severity={avisoMarca?.sev || 'success'} onClose={() => setAvisoMarca(null)}>
          {avisoMarca?.msg}
        </Alert>
      </Snackbar>
    </Box>
  );
}
