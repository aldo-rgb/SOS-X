import React, { useState, useCallback, useEffect } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet,
  RefreshControl, Alert, ActivityIndicator, Linking, Modal, ScrollView, TextInput,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { API_URL } from '../services/api';

const ORANGE = '#F05A28';
const BLACK  = '#111111';

const STATUS_LABEL: Record<string, { label: string; color: string; bg: string }> = {
  pendiente:  { label: 'Pendiente',  color: '#C2410C', bg: '#FEF3C7' },
  en_proceso: { label: 'En proceso', color: '#1D4ED8', bg: '#DBEAFE' },
  pagado:     { label: 'Pagado',     color: '#15803D', bg: '#DCFCE7' },
  cancelado:  { label: 'Cancelado',  color: '#6B7280', bg: '#F3F4F6' },
};

interface PaymentOrder {
  id: number;
  folio: string | null;
  payment_reference: string | null;
  pobox_payment_id?: number | null;
  client_id: number;
  client_name: string;
  client_box_id: string;
  trackings: string[];
  total_mxn: number;
  saldo_pendiente?: number;
  wallet_applied?: number;
  payment_method?: string | null;
  status: string;
  created_by: string;
  created_at: string;
  paid_at?: string | null;
  facturada?: boolean | null;
  requiere_factura?: boolean | null;
  factura_pdf?: string | null;
  factura_xml?: string | null;
  bank_clabe: string | null;
  bank_name: string | null;
  beneficiario: string | null;
}

// ── WhatsApp template ─────────────────────────────────────────────────────────
const buildWhatsAppUrl = (order: PaymentOrder): string => {
  const mxn = Number(order.total_mxn).toLocaleString('es-MX', { minimumFractionDigits: 2 });
  const ref  = order.payment_reference || order.folio || '—';
  const name = (order.client_name || '').split(' ')[0];
  const lines = [
    `Hola ${name}! 👋`,
    '',
    `Tienes una orden de pago pendiente en *EntregaX*.`,
    '',
    `💰 Monto: *$${mxn} MXN*`,
    `📋 Referencia: *${ref}*`,
    '',
    `Abre la app EntregaX → *Mis Pagos* para ver el desglose y realizar tu pago. 💳`,
    '',
    `📱 Si no tienes la app descárgala aquí:`,
    `iOS → https://apps.apple.com/mx/app/entregax/id6443608707`,
    `Android → https://play.google.com/store/apps/details?id=com.entregax.mobile`,
  ];
  const text = encodeURIComponent(lines.join('\n'));
  return `https://wa.me/?text=${text}`;
};

// ── HTML template for PDF ─────────────────────────────────────────────────────
interface OrderDetailItem {
  id: number;
  tracking: string | null;
  service_type: string;
  description?: string | null;
  weight?: number;
  total_boxes?: number;
  tipo: 'POBOX' | 'MARITIMO' | 'DHL';
  venta_usd?: number;
  venta_mxn?: number;
  exchange_rate?: number;
  // De que se compone el importe de la guia: dolares, precio por kilo, peso
  // cobrable y el tipo de cambio con el que se cotizo la orden (tarea 1086).
  costo_usd?: number;
  precio_por_kg_usd?: number;
  peso_real?: number;
  peso_volumetrico?: number;
  peso_cobrable?: number;
  tc?: number;
  tipo_tarifa?: string | null;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  // DHL: de qué se compone el monto de la guía (tarea 282).
  import_cost_usd?: number;
  import_tax_mxn?: number;
  national_cost_mxn?: number;
  cbm?: number;
  children?: Array<{
    id: number;
    tracking: string | null;
    child_no: string | null;
    n_level: string | null;
    venta_usd: number;
    venta_mxn: number;
    weight: number;
    lengthCm?: number;
    widthCm?: number;
    heightCm?: number;
    description?: string | null;
    costo_usd?: number;
    precio_por_kg_usd?: number;
    peso_real?: number;
    peso_volumetrico?: number;
    peso_cobrable?: number;
    tc?: number;
    tipo_tarifa?: string | null;
  }>;
}

interface CostBreakdown {
  pobox?: number; paqueteria?: number; gex?: number; extra?: number;
  cargos_extra?: number; descuento?: number; ajuste?: number;
  dhl_importacion?: number; dhl_impuesto?: number; dhl_paqueteria?: number;
  dhl_total_guias?: number; dhl_ajuste?: number; dhl_tc?: number;
}

const buildPdfHtml = (order: PaymentOrder, items: OrderDetailItem[] = [], costBreakdown?: CostBreakdown, destino?: string): string => {
  const fmt = (n: number) => '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const ref   = order.payment_reference || order.folio || '—';
  const today = new Date().toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' });
  const pkgCount = items.length > 0 ? items.length : (order.trackings || []).length;

  // Servicio real (era fijo "PO Box USA - Carga Aerea" incluso para DHL).
  const isDhlOp = items.some((it: any) => String(it.service_type || '').toUpperCase() === 'AA_DHL')
    || String((order as any).service_type_cfg || '').toUpperCase() === 'AA_DHL';
  // El servicio de la cotizacion se leia de un literal: cualquier orden que no
  // fuera DHL decia "PO Box USA - Carga Aerea", aunque las quince guias fueran
  // de carga aerea. Ahora sale de lo que la orden trae de verdad, con los
  // nombres con los que la casa ya nombra sus servicios (tarea 1084).
  const NOMBRE_SERVICIO: Record<string, string> = {
    POBOX_USA: 'PO Box USA - Carga Aérea',
    AIR_CHN_MX: 'TDI Aéreo',
    TDI_EXPRESS: 'TDI Express',
    SEA_CHN_MX: 'Marítimo',
  };
  const serviciosDeLaOrden = Array.from(new Set(
    (items || []).map((i: any) => NOMBRE_SERVICIO[String(i.service_type || '').toUpperCase()])
                 .filter(Boolean)));
  // 🌎 El origen se leia de un literal: toda cotizacion decia "Estados
  // Unidos", incluso una de carga aerea que sale de China (tarea 1086).
  // Sale del mismo dato que el nombre del servicio: el service_type de
  // las guias. Si la orden mezcla servicios, se nombran los dos.
  const PAIS_DE_ORIGEN: Record<string, string> = {
    POBOX_USA: 'Estados Unidos', AA_DHL: 'Estados Unidos',
    AIR_CHN_MX: 'China', TDI_EXPRESS: 'China', SEA_CHN_MX: 'China', CHINA_SEA: 'China',
  };
  const origenDeLaOrden = Array.from(new Set(
    (items || []).map((i: any) => PAIS_DE_ORIGEN[String(i.service_type || '').toUpperCase()])
                 .filter(Boolean)));
  const origenLabel = origenDeLaOrden.length > 0 ? origenDeLaOrden.join(' + ') : 'Estados Unidos';
  const svcLabel = isDhlOp
    ? 'DHL — Liberación y Envío Nacional'
    : (serviciosDeLaOrden.length > 0 ? serviciosDeLaOrden.join(' + ') : 'PO Box USA - Carga Aérea');

  // En DHL la tabla abre el desglose en columnas, asi que lleva dos mas.
  // Las dos tablas abren el importe en columnas: ocho en DHL (importacion,
  // impuestos, envio, total) y ocho en las demas (servicio, dolares, precio por
  // kilo, peso cobrable, tipo de cambio, total) — tarea 1086.
  const totalCols = 8;
  // Columnas de desglose de una guia DHL: importacion, impuestos, envio y total.
  // La importacion se saca restando, para que los renglones siempre sumen lo que
  // se esta cobrando aunque el tipo de cambio traiga redondeos (tarea 282).
  const celdasDhl = (it: any): string => {
    const celda = (contenido: string, extra = '') => `<td style="padding:6px 5px;border-bottom:1px solid #eee;font-size:10.5px;text-align:right;white-space:nowrap;${extra}">${contenido}</td>`;
    const chica = (t: string) => `<br><span style="font-size:8.5px;color:#666">${t}</span>`;
    const total = Number(it.venta_mxn) || 0;
    const impuestos = Number(it.import_tax_mxn) || 0;
    const envio = Number(it.national_cost_mxn) || 0;
    const importacion = Math.max(0, total - impuestos - envio);
    const usd = Number(it.import_cost_usd) || 0;
    const tc = Number(it.exchange_rate) || 0;
    return celda(fmt(importacion) + (usd > 0 && tc > 0 ? chica(`${usd.toFixed(2)} USD x $${tc.toFixed(2)}`) : ''))
      + celda(impuestos > 0 ? fmt(impuestos) : '—')
      + celda((envio > 0 ? fmt(envio) : '—') + (envio > 0 && it.tipo && it.tipo !== '—' ? chica(it.tipo) : ''))
      + celda(fmt(total), 'font-weight:600');
  };

  // Que se le ensena al cliente de cada guia. Antes solo salia el total en
  // pesos: para saber de donde venia —cuantos dolares, a que precio por kilo,
  // sobre que peso y con que tipo de cambio— habia que entrar a la guia una por
  // una (tarea 1086).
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
  // Lo que no merece columna propia va en letra chica bajo la guia.
  const bajoLaGuia = (it: any): string => {
    const partes: string[] = [];
    const real = Number(it.peso_real != null ? it.peso_real : it.weight) || 0;
    if (real > 0) partes.push(kgTxt(real) + ' real');
    if (Number(it.peso_volumetrico) > 0) partes.push(kgTxt(it.peso_volumetrico) + ' vol');
    if (Number(it.lengthCm) > 0 || Number(it.widthCm) > 0 || Number(it.heightCm) > 0) {
      partes.push(it.lengthCm + '×' + it.widthCm + '×' + it.heightCm + ' cm');
    }
    // Cuando la tarifa por kilo no explica el precio con el peso cobrable, el
    // peso que sí lo explica se dice aquí: la columna enseña la tarifa y esta
    // línea enseña sobre qué se cobró, en vez de dejar un renglón que no
    // multiplica sin explicación (tarea 1086).
    if (Number(it.peso_cobrado) > 0) partes.push('cobrado sobre ' + kgTxt(it.peso_cobrado));
    return partes.join(' · ');
  };
  const celdasAereo = (it: any, chico = false): string => {
    const px = chico ? '4px 5px' : '6px 5px';
    const fs = chico ? '10px' : '10.5px';
    const borde = chico ? '1px solid #F5E6D0' : '1px solid #eee';
    const celda = (c: string, extra = '') =>
      '<td style="padding:' + px + ';border-bottom:' + borde + ';font-size:' + fs
      + ';text-align:right;white-space:nowrap;' + extra + '">' + c + '</td>';
    const porKg = Number(it.precio_por_kg_usd) || 0;
    // Start Up es un precio PLANO por tramo de peso: no hay precio por kilo que
    // cobrar, y poner el derivado se leeria como una tarifa que no existe.
    const esStartUp = String(it.tipo_tarifa || '') === 'SU';
    const tc = Number(it.tc) || 0;
    const total = it.venta_mxn == null ? null : (Number(it.venta_mxn) || 0);
    const cobrable = Number(it.peso_cobrable) || 0;
    return celda(usdTxt(it.costo_usd))
      + celda(esStartUp ? 'plano' : (porKg > 0 ? '$' + porKg.toFixed(2) : '—'))
      + celda(cobrable > 0 ? kgTxt(cobrable) : '—')
      + celda(tc > 0 ? '$' + tc.toFixed(2) : '—')
      + celda(total == null ? '' : fmt(total), chico ? 'color:#999' : 'font-weight:600');
  };
  let pkgRows = '';
  if (items.length > 0) {
    items.forEach((it, idx) => {
      const peso  = it.weight ? `${Number(it.weight).toFixed(1)} kg` : '—';
      const tipo  = it.total_boxes ? `${it.tipo} (${it.total_boxes} cajas)` : (it.tipo || '—');
      const dims = ((it as any).lengthCm || 0) > 0 || ((it as any).widthCm || 0) > 0 || ((it as any).heightCm || 0) > 0
        ? `${(it as any).lengthCm}×${(it as any).widthCm}×${(it as any).heightCm} cm` : '—';
      const chica = bajoLaGuia(it);
      const comunesDhl = `
        <td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px">${idx + 1}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px;font-weight:600">${it.tracking || '—'}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px;text-align:center">${peso}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px;text-align:center">${dims}</td>`;
      // En aereo y PO Box el peso y las medidas bajan a la letra chica: las dos
      // columnas que se liberan son las que abren el importe.
      const comunes = `
        <td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px">${idx + 1}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:11px;font-weight:600">${it.tracking || '—'}${chica ? `<br><span style="font-size:8.5px;color:#666;font-weight:400">${chica}</span>` : ''}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:10px;text-align:center">${tipo}</td>`;
      // El monto de la guia DHL junta importacion, impuesto y paqueteria: cada
      // concepto va en su columna para que se lea de que se compone (tarea 282).
      pkgRows += isDhlOp
        ? `<tr>${comunesDhl}${celdasDhl(it)}</tr>`
        : `<tr>${comunes}${celdasAereo(it)}</tr>`;
      (it.children || []).forEach((c, ci) => {
        const cdims = (c.lengthCm || 0) > 0 || (c.widthCm || 0) > 0 || (c.heightCm || 0) > 0
          ? `${c.lengthCm}×${c.widthCm}×${c.heightCm} cm` : '—';
        const cpeso = c.weight ? `${Number(c.weight).toFixed(1)} kg` : '—';
        const nivel = c.n_level ? `<span style="background:#FEE2E2;color:#B91C1C;font-size:9px;padding:1px 5px;border-radius:3px;font-weight:700">${c.n_level}</span>` : '';
        const cchica = bajoLaGuia(c);
        pkgRows += isDhlOp
          ? `<tr style="background:#FFF8F0">
          <td style="padding:4px 8px;border-bottom:1px solid #F5E6D0;font-size:10px;color:#000">&nbsp;↳ ${ci + 1}</td>
          <td style="padding:4px 8px;border-bottom:1px solid #F5E6D0;font-size:10px;font-family:monospace">${c.tracking || '—'} ${nivel}</td>
          <td style="padding:4px 8px;border-bottom:1px solid #F5E6D0;font-size:10px;text-align:center">${cpeso}</td>
          <td style="padding:4px 8px;border-bottom:1px solid #F5E6D0;font-size:10px;text-align:center">${cdims}</td>
          <td style="padding:4px 8px;border-bottom:1px solid #F5E6D0"></td>
          <td style="padding:4px 8px;border-bottom:1px solid #F5E6D0"></td>
          <td style="padding:4px 8px;border-bottom:1px solid #F5E6D0;font-size:10px;text-align:center">—</td>
          <td style="padding:4px 8px;border-bottom:1px solid #F5E6D0;font-size:10px;text-align:right">${fmt(c.venta_mxn)}</td>
        </tr>`
          : `<tr style="background:#FFF8F0">
          <td style="padding:4px 8px;border-bottom:1px solid #F5E6D0;font-size:10px;color:#000">&nbsp;↳ ${ci + 1}</td>
          <td style="padding:4px 8px;border-bottom:1px solid #F5E6D0;font-size:10px;font-family:monospace">${c.tracking || '—'} ${nivel}${cchica ? `<br><span style="font-size:8px;color:#888;font-family:inherit">${cchica}</span>` : ''}</td>
          <td style="padding:4px 8px;border-bottom:1px solid #F5E6D0"></td>
          ${celdasAereo(c, true)}
        </tr>`;
      });
    });
  } else {
    (order.trackings || []).forEach((t, i) => {
      pkgRows += `<tr><td style="padding:6px 8px;font-size:11px">${i + 1}</td><td colspan="${totalCols - 1}" style="padding:6px 8px;font-size:11px;font-family:monospace">${t}</td></tr>`;
    });
  }

  const totalMxn = fmt(Number(order.total_mxn) || 0);
  // Saldo a favor y linea de credito que ya se descontaron. total_mxn es el
  // NETO: lo que al cliente le queda por transferir. Sin estos dos renglones el
  // documento lista guias que suman mas que el total y la diferencia aparece
  // rotulada como "Descuento aplicado" por el monto completo (TKT-2026-3299).
  const saldoAplicado = Number((order as any).wallet_applied) || 0;
  const creditoAplicado = Number((order as any).credit_applied) || 0;
  // Filas de desglose (Paquetería / GEX / Cargos Extra), igual que el PDF del
  // cliente. PO Box queda implícito en las filas por guía.
  const bd = costBreakdown || {};
  const brkRow = (label: string, val: number, color?: string) => Number(val) !== 0 ? `<tr><td style="border-bottom:1px solid #f0f0f0"></td><td colspan="${totalCols - 2}" style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;color:${color || '#000'}">${label}</td><td style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;text-align:right;font-weight:600;color:${color || '#000'}">${fmt(val)}</td></tr>` : '';
  const ajusteDhl = Number(bd.dhl_ajuste) || 0;
  const breakdownRows = isDhlOp
    // DHL: las guias ya vienen abiertas arriba; aqui la suma y el ajuste.
    ? (items.length > 1 ? brkRow('Suma de guias', Number(bd.dhl_total_guias) || 0) : '')
      + brkRow(ajusteDhl < 0 ? 'Descuento aplicado' : 'Ajuste', ajusteDhl, ajusteDhl < 0 ? '#2E7D32' : '#C2410C')
    : brkRow('Paqueteria (Envio Nacional)', Number(bd.paqueteria) || 0)
      + brkRow('GEX - Garantia Extendida', Number(bd.gex) || 0, '#2E7D32')
      // Cargos y descuentos separados: un descuento bajo "Cargos Extra" se leia
      // como un cobro (tarea 282). Cae al neto si el servidor no los manda abiertos.
      + (bd.cargos_extra != null || bd.descuento != null
          ? brkRow('Cargos Extra', Number(bd.cargos_extra) || 0, '#C2410C')
            + brkRow('Descuento aplicado', Number(bd.descuento) || 0, '#2E7D32')
          : brkRow('Cargos Extra', Number(bd.extra) || 0, '#C2410C'))
      // Ajuste de reconciliacion (tarea 1209): cuando el total cobrado no cuadra
      // con el servicio + flete actual de la guia, la diferencia va aqui en vez
      // de dejar PO Box en negativo. Normalmente 0.
      + (Math.abs(Number(bd.ajuste) || 0) >= 0.5
          ? brkRow((Number(bd.ajuste) || 0) < 0 ? 'Ajuste (a favor)' : 'Ajuste',
              Number(bd.ajuste) || 0, (Number(bd.ajuste) || 0) < 0 ? '#2E7D32' : '#C2410C')
          : '');
  const CSS = `@page{margin:30px 40px;size:A4}*{margin:0;padding:0;box-sizing:border-box}body{font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;color:#000;font-size:12px;line-height:1.5}.header{display:flex;justify-content:space-between;align-items:center;padding-bottom:15px;border-bottom:3px solid #FF6B00;margin-bottom:20px}.logo-text{font-size:26px;font-weight:900;color:#FF6B00;letter-spacing:1px;line-height:1}.logo-sub{font-size:11px;color:#000;margin-top:3px}.company-info{text-align:right;font-size:10px;color:#000}.company-info strong{color:#000;font-size:11px}.title-bar{background:linear-gradient(135deg,#FF6B00,#E55A00);color:white;padding:12px 20px;border-radius:6px;margin-bottom:20px}.title-bar h1{font-size:16px;font-weight:700}.title-bar .ref{font-size:11px;opacity:.9;margin-top:2px}.section{margin-bottom:16px}.section-title{font-size:12px;font-weight:700;color:#FF6B00;text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px;padding-bottom:4px;border-bottom:1px solid #FFE0C0}.info-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 20px}.info-row{display:flex;gap:8px}.info-label{color:#000;font-size:11px;min-width:120px}.info-value{font-weight:600;font-size:11px;color:#000}table{width:100%;border-collapse:collapse;margin-top:6px}th{background:#F8F8F8;padding:8px 10px;text-align:left;font-size:10px;font-weight:700;color:#000;text-transform:uppercase;border-bottom:2px solid #FF6B00}th:last-child{text-align:right}.total-row td{padding:10px;font-weight:700;font-size:13px;border-top:2px solid #FF6B00;background:#FFF8F0}.payment-box{background:#F9FBF5;border:1px solid #C8E6C9;border-radius:8px;padding:16px;margin-top:8px}.bank-row{margin-bottom:4px;font-size:11px}.bank-label{color:#000;display:inline-block;min-width:100px}.bank-value{font-weight:700;color:#000}.warning-box{background:#FFF3E0;border-left:4px solid #FF9800;padding:10px 14px;margin-top:12px;border-radius:0 6px 6px 0;font-size:10px;color:#E65100}.important-box{background:#D32F2F;color:#fff;padding:14px 18px;margin-top:12px;border-radius:6px;text-align:center;font-size:12px;font-weight:700;letter-spacing:.3px}.instructions-box{background:#F3F8FF;border:1px solid #BBDEFB;border-radius:8px;padding:14px;margin-top:12px}.instructions-box h3{font-size:11px;color:#1565C0;margin-bottom:8px}.instructions-box ol{padding-left:18px;font-size:10px;color:#000}.instructions-box ol li{margin-bottom:4px}.footer{margin-top:24px;padding-top:12px;border-top:1px solid #ddd;font-size:9px;color:#000;text-align:center}.terms{margin-top:16px;padding:12px;background:#FAFAFA;border-radius:6px;font-size:8.5px;color:#000;line-height:1.6}.terms strong{color:#000}`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>
  <div class="header">
    <div><div class="logo-text">EntregaX</div><div class="logo-sub">Paqueteria Internacional</div></div>
    <div class="company-info"><strong>ENTREGAX</strong><br>Monterrey, Nuevo Leon, Mexico<br>contacto@entregax.com<br>www.entregax.com</div>
  </div>
  <div class="title-bar">
    <h1>COTIZACION DE SERVICIOS LOGISTICOS</h1>
    <div class="ref">Folio de Referencia: <strong>${ref}</strong> &nbsp;|&nbsp; Fecha de Emision: ${today}</div>
  </div>
  <div class="section">
    <div class="section-title">1. Datos del Cliente</div>
    <div class="info-grid">
      <div class="info-row"><span class="info-label">Nombre / Razon Social:</span><span class="info-value">${order.client_name || '—'}</span></div>
      <div class="info-row"><span class="info-label">Casillero:</span><span class="info-value">${order.client_box_id || '—'}</span></div>
    </div>
  </div>
  <div class="section">
    <div class="section-title">2. Detalle del Embarque</div>
    <div class="info-grid">
      <div class="info-row"><span class="info-label">Servicio:</span><span class="info-value">${svcLabel}</span></div>
      <div class="info-row"><span class="info-label">Origen:</span><span class="info-value">${origenLabel}</span></div>
      <div class="info-row"><span class="info-label">Destino:</span><span class="info-value">${destino ? `${destino}, Mexico` : 'Por asignar'}</span></div>
      <div class="info-row"><span class="info-label">Paquetes:</span><span class="info-value">${pkgCount} paquete(s)</span></div>
    </div>
  </div>
  <div class="section">
    <div class="section-title">3. Desglose de Costos (MXN)</div>
    <table>
      <thead><tr>
        <th style="width:30px">#</th>
        <th>Guia / Tracking</th>
        ${isDhlOp
          ? `<th style="text-align:center">Peso</th>
        <th style="text-align:center">Medidas</th>
        <th style="text-align:right;padding:8px 5px">Importacion</th>
        <th style="text-align:right;padding:8px 5px">Impuestos</th>
        <th style="text-align:right;padding:8px 5px">Envio</th>
        <th style="text-align:right;padding:8px 5px">Total (MXN)</th>`
          : `<th style="text-align:center;padding:8px 5px">Servicio</th>
        <th style="text-align:right;padding:8px 5px">Costo USD</th>
        <th style="text-align:right;padding:8px 5px">USD / kg</th>
        <th style="text-align:right;padding:8px 5px">Peso cobrable</th>
        <th style="text-align:right;padding:8px 5px">T. cambio</th>
        <th style="text-align:right;padding:8px 5px">Total (MXN)</th>`}
      </tr></thead>
      <tbody>
        ${pkgRows}
        ${breakdownRows}
        ${saldoAplicado > 0 ? `<tr><td style="border-bottom:1px solid #f0f0f0"></td><td colspan="${totalCols - 2}" style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;color:#2E7D32">Saldo a favor aplicado</td><td style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;text-align:right;font-weight:600;color:#2E7D32">-${fmt(saldoAplicado)}</td></tr>` : ''}
        ${creditoAplicado > 0 ? `<tr><td style="border-bottom:1px solid #f0f0f0"></td><td colspan="${totalCols - 2}" style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;color:#1565C0">Cargado a su linea de credito</td><td style="padding:5px 8px;border-bottom:1px solid #f0f0f0;font-size:11px;text-align:right;font-weight:600;color:#1565C0">-${fmt(creditoAplicado)}</td></tr>` : ''}
        <tr class="total-row">
          <td colspan="${totalCols - 1}" style="text-align:right;padding-right:10px">TOTAL A PAGAR:</td>
          <td style="text-align:right;color:#E65100;font-size:14px">${totalMxn} MXN</td>
        </tr>
      </tbody>
    </table>
  </div>
  ${order.bank_name || order.bank_clabe ? `
  <div class="section">
    <div class="section-title">Instrucciones de Pago</div>
    <p style="font-size:11px;color:#000;margin-bottom:8px">Para garantizar el despacho de su mercancia, le solicitamos realizar el pago correspondiente:</p>
    <div class="payment-box">
      <div class="bank-row"><span class="bank-label">Banco:</span> <span class="bank-value">${order.bank_name || '—'}</span></div>
      <div class="bank-row"><span class="bank-label">Beneficiario:</span> <span class="bank-value">${order.beneficiario || '—'}</span></div>
      <div class="bank-row"><span class="bank-label">CLABE:</span> <span class="bank-value">${order.bank_clabe || '—'}</span></div>
      <div class="bank-row"><span class="bank-label">Concepto / Referencia:</span> <span class="bank-value" style="color:#E65100;font-size:13px">${ref}</span></div>
    </div>
    <div class="warning-box">Favor de realizar depositos de no mas de $90,000 pesos por deposito.</div>
    <div class="important-box">IMPORTANTE: Debe incluir el numero de referencia <span style="background:#fff;color:#D32F2F;padding:2px 8px;border-radius:4px;font-size:14px">${ref}</span> en el concepto de pago. Sin esta referencia, su pago NO podra ser acreditado.</div>
  </div>` : ''}
  <div class="section">
    <div class="instructions-box">
      <h3>Confirmacion de Pago</h3>
      <ol>
        <li>Una vez realizado el pago, ingrese a su portal en <strong>www.entregax.app</strong></li>
        <li>Dirijase a la seccion <strong>"Mis Cuentas por Pagar"</strong></li>
        <li>Seleccione la opcion <strong>"Ordenes de Pago"</strong></li>
        <li>Envie el comprobante de pago en formato PDF o JPG</li>
        <li>Para depositos en efectivo, puede tardar de <strong>24 a 48 horas</strong> en verse reflejado</li>
      </ol>
    </div>
  </div>
  <div class="terms"><strong>Terminos y Condiciones:</strong><br>Los tiempos de transito son estimados y estan sujetos a revisiones aduanales, clima y disponibilidad de espacio en aerolineas/navieras. Los costos aduanales pueden variar segun el dictamen final de la autoridad. Esta cotizacion no incluye almacenajes prolongados en destino ni maniobras especiales. Los precios estan expresados en Moneda Nacional (MXN) y son validos al momento de la emision de este documento.</div>
  <div class="footer">ENTREGAX &nbsp;|&nbsp; Monterrey, N.L., Mexico &nbsp;|&nbsp; contacto@entregax.com &nbsp;|&nbsp; www.entregax.com<br>Documento generado el ${today}. Este documento es una cotizacion informativa y no representa un comprobante fiscal.</div>
  </body></html>`;
};

export default function AdvisorPaymentOrdersScreen({ navigation, route }: any) {
  const { token } = route.params;
  const insets = useSafeAreaInsets();
  const [orders, setOrders]       = useState<PaymentOrder[]>([]);
  const [tab, setTab]             = useState<'pending' | 'history'>('pending');
  const [loading, setLoading]     = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [pdfLoadingId, setPdfLoadingId] = useState<number | null>(null);
  const [payingWalletId, setPayingWalletId] = useState<number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
  const [orderDetails, setOrderDetails] = useState<Record<number, { loading: boolean; items: OrderDetailItem[] }>>({});
  const [showProofModal, setShowProofModal] = useState(false);
  const [selectedOrderForProof, setSelectedOrderForProof] = useState<PaymentOrder | null>(null);
  const [proofs, setProofs] = useState<any[]>([]);
  const [proofsLoading, setProofsLoading] = useState(false);
  const [uploadingProof, setUploadingProof] = useState(false);
  const [declaredAmount, setDeclaredAmount] = useState<string>('');
  const [proofFile, setProofFile] = useState<{ uri: string; name: string; type: string } | null>(null);
  const [deletingProofId, setDeletingProofId] = useState<number | null>(null);
  // ── Solicitar factura ──
  const EMPTY_FISCAL = { razon_social: '', rfc: '', codigo_postal: '', regimen_fiscal: '', uso_cfdi: 'G03' };
  // Catálogos SAT (régimen / uso CFDI) para los selectores
  const [satRegimenes, setSatRegimenes] = useState<Array<{ clave: string; descripcion: string }>>([]);
  const [satUsos, setSatUsos] = useState<Array<{ clave: string; descripcion: string }>>([]);
  const [pickerOpen, setPickerOpen] = useState<null | 'regimen' | 'uso'>(null);
  useEffect(() => {
    fetch(`${API_URL}/api/fiscal/catalogos/regimenes`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json()).then((d) => setSatRegimenes(d.regimenes || [])).catch(() => {});
    fetch(`${API_URL}/api/fiscal/catalogos/usos-cfdi`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json()).then((d) => setSatUsos(d.usos || [])).catch(() => {});
  }, [token]);
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [invoiceOrder, setInvoiceOrder] = useState<PaymentOrder | null>(null);
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [invoiceSubmitting, setInvoiceSubmitting] = useState(false);
  const [invoiceInfo, setInvoiceInfo] = useState<any | null>(null);
  const [invoiceResult, setInvoiceResult] = useState<{ uuid?: string; pdfUrl?: string } | null>(null);
  const [invoiceFiscal, setInvoiceFiscal] = useState(EMPTY_FISCAL);
  const [invoiceProfiles, setInvoiceProfiles] = useState<any[]>([]);
  const [invoiceProfileId, setInvoiceProfileId] = useState<number | null>(null);
  const [invoiceAddingProfile, setInvoiceAddingProfile] = useState(false);
  const [invoiceSavingProfile, setInvoiceSavingProfile] = useState(false);

  const applyInvoiceInfo = (data: any) => {
    setInvoiceInfo(data);
    const profiles: any[] = Array.isArray(data?.profiles) ? data.profiles : [];
    setInvoiceProfiles(profiles);
    if (profiles.length > 0) {
      const def = profiles.find((p) => p.is_default) || profiles[0];
      setInvoiceProfileId(def.id);
      setInvoiceFiscal({ razon_social: def.razon_social, rfc: def.rfc, codigo_postal: def.codigo_postal, regimen_fiscal: def.regimen_fiscal, uso_cfdi: def.uso_cfdi || 'G03' });
      setInvoiceAddingProfile(false);
    } else {
      const f = data?.fiscal || {};
      setInvoiceProfileId(null);
      setInvoiceFiscal({ razon_social: f.razon_social || '', rfc: f.rfc || '', codigo_postal: f.codigo_postal || '', regimen_fiscal: f.regimen_fiscal || '', uso_cfdi: f.uso_cfdi || 'G03' });
      setInvoiceAddingProfile(true);
    }
  };

  const openInvoiceModal = async (order: PaymentOrder) => {
    setInvoiceOrder(order);
    setInvoiceInfo(null);
    setInvoiceResult(null);
    setInvoiceProfiles([]);
    setInvoiceProfileId(null);
    setInvoiceAddingProfile(false);
    setShowInvoiceModal(true);
    setInvoiceLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/advisor/payment-orders/${order.id}/invoice-info?source=${order.created_by}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Error');
      applyInvoiceInfo(data);
      if (data?.alreadyInvoiced) setInvoiceResult({ uuid: data.alreadyInvoiced.uuid, pdfUrl: data.alreadyInvoiced.pdf });
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'No se pudo cargar la información de facturación');
      setShowInvoiceModal(false);
    } finally {
      setInvoiceLoading(false);
    }
  };

  const reloadInvoiceInfo = async () => {
    if (!invoiceOrder) return;
    const res = await fetch(`${API_URL}/api/advisor/payment-orders/${invoiceOrder.id}/invoice-info?source=${invoiceOrder.created_by}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (res.ok) applyInvoiceInfo(data);
  };

  const saveFiscalProfile = async () => {
    if (!invoiceInfo?.clientId) return;
    setInvoiceSavingProfile(true);
    try {
      const res = await fetch(`${API_URL}/api/advisor/clients/${invoiceInfo.clientId}/fiscal-profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(invoiceFiscal),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Error');
      await reloadInvoiceInfo();
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'No se pudieron guardar los datos fiscales');
    } finally {
      setInvoiceSavingProfile(false);
    }
  };

  const deleteFiscalProfile = async (profileId: number) => {
    if (!invoiceInfo?.clientId) return;
    try {
      await fetch(`${API_URL}/api/advisor/clients/${invoiceInfo.clientId}/fiscal-profiles/${profileId}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
      });
      await reloadInvoiceInfo();
    } catch (e: any) {
      Alert.alert('Error', 'No se pudo eliminar');
    }
  };

  const submitInvoice = async () => {
    if (!invoiceOrder) return;
    setInvoiceSubmitting(true);
    try {
      const res = await fetch(`${API_URL}/api/advisor/payment-orders/${invoiceOrder.id}/request-invoice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ source: invoiceOrder.created_by, fiscalData: invoiceFiscal }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Error');
      if (data?.pending) {
        setShowInvoiceModal(false);
        Alert.alert('Factura solicitada', 'en proceso de timbrado.');
      } else {
        setInvoiceResult({ uuid: data.uuid, pdfUrl: data.pdfUrl });
      }
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'No se pudo generar la factura');
    } finally {
      setInvoiceSubmitting(false);
    }
  };

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/advisor/payment-orders`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      const STATUS_ORDER: Record<string, number> = { pendiente: 0, en_proceso: 1, pagado: 2, cancelado: 3 };
      const sorted = (Array.isArray(data) ? data : []).sort((a: PaymentOrder, b: PaymentOrder) =>
        (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9)
      );
      setOrders(sorted);
    } catch {
      Alert.alert('Error', 'No se pudieron cargar las órdenes de pago');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  const loadOrderDetail = useCallback(async (order: PaymentOrder) => {
    setOrderDetails(prev => ({ ...prev, [order.id]: { loading: true, items: prev[order.id]?.items || [] } }));
    try {
      const res = await fetch(`${API_URL}/api/advisor/payment-orders/${order.id}/detail?source=${order.created_by}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setOrderDetails(prev => ({ ...prev, [order.id]: { loading: false, items: Array.isArray(data.items) ? data.items : [] } }));
    } catch {
      setOrderDetails(prev => ({ ...prev, [order.id]: { loading: false, items: [] } }));
    }
  }, [token]);

  const toggleExpand = (order: PaymentOrder) => {
    const willExpand = !expandedIds.has(order.id);
    if (willExpand && !orderDetails[order.id]) loadOrderDetail(order);
    setExpandedIds(prev => {
      const next = new Set(prev);
      next.has(order.id) ? next.delete(order.id) : next.add(order.id);
      return next;
    });
  };

  const handleDelete = (order: PaymentOrder) => {
    Alert.alert(
      'Cancelar orden',
      '¿Estás seguro de que deseas cancelar esta orden? El cliente dejará de verla en Mis Pagos.',
      [
        { text: 'No, conservar', style: 'cancel' },
        {
          text: 'Sí, cancelar', style: 'destructive',
          onPress: async () => {
            setDeletingId(order.id);
            try {
              const res = await fetch(`${API_URL}/api/advisor/payment-orders/${order.id}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}` },
              });
              if (!res.ok) throw new Error('Error al cancelar');
              setOrders(prev => prev.map(o => o.id === order.id ? { ...o, status: 'cancelado' } : o));
            } catch {
              Alert.alert('Error', 'No se pudo cancelar la orden');
            } finally {
              setDeletingId(null);
            }
          },
        },
      ]
    );
  };

  const handlePdf = async (order: PaymentOrder) => {
    setPdfLoadingId(order.id);
    try {
      // Intentar obtener detalle con desglose por guía hija
      let items: OrderDetailItem[] = [];
      let costBreakdown: CostBreakdown | undefined;
      let destino = '';
      try {
        const res = await fetch(`${API_URL}/api/advisor/payment-orders/${order.id}/detail`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json();
          items = Array.isArray(data?.items) ? data.items : [];
          costBreakdown = data?.cost_breakdown;
          destino = data?.destino || '';
        }
      } catch (e) {
        // Si falla el detail, seguimos con el PDF básico (fallback a trackings)
        console.warn('[PDF] detail fetch failed', e);
      }
      const html = buildPdfHtml(order, items, costBreakdown, destino);
      const { uri } = await Print.printToFileAsync({ html, base64: false });

      // printToFileAsync deja el PDF con un nombre aleatorio del temporal
      // (.../Print/a1b2c3-....pdf) y shareAsync comparte ESE archivo: el
      // dialogTitle es solo el título del diálogo, no el nombre. Así que el
      // asesor recibía un archivo imposible de rastrear. Se copia a un nombre
      // con el folio antes de compartir (tarea 293).
      const folio = String(order.payment_reference || order.folio || `orden-${order.id}`)
        .replace(/[^A-Za-z0-9_-]/g, '');
      let paraCompartir = uri;
      try {
        const destinoUri = `${FileSystem.cacheDirectory}${folio}.pdf`;
        // Si ya existe de una descarga anterior hay que borrarlo: copyAsync no
        // sobrescribe y dejaría el archivo viejo con datos desactualizados.
        await FileSystem.deleteAsync(destinoUri, { idempotent: true });
        await FileSystem.copyAsync({ from: uri, to: destinoUri });
        paraCompartir = destinoUri;
      } catch (e) {
        // Si el copiado falla se comparte el temporal: mejor un nombre feo que
        // no poder compartir.
        console.warn('[PDF] no se pudo renombrar:', e);
      }

      await Sharing.shareAsync(paraCompartir, {
        mimeType: 'application/pdf',
        dialogTitle: `Orden ${order.payment_reference || order.folio}`,
        UTI: 'com.adobe.pdf',
      });
    } catch {
      Alert.alert('Error', 'No se pudo generar el PDF');
    } finally {
      setPdfLoadingId(null);
    }
  };

  const handleWhatsApp = (order: PaymentOrder) => {
    const url = buildWhatsAppUrl(order);
    Linking.canOpenURL(url).then(ok => {
      if (ok) Linking.openURL(url);
      else Alert.alert('WhatsApp no disponible', 'Instala WhatsApp para compartir esta orden.');
    });
  };

  const loadProofs = async (orderId: number) => {
    setProofsLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/advisor/payment-orders/${orderId}/proofs`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setProofs(Array.isArray(data?.proofs) ? data.proofs : []);
    } catch (err) {
      Alert.alert('Error', 'No se pudieron cargar los comprobantes');
      console.error(err);
    } finally {
      setProofsLoading(false);
    }
  };

  const handleProofsPress = async (order: PaymentOrder) => {
    setSelectedOrderForProof(order);
    setDeclaredAmount('');
    setProofFile(null);
    setShowProofModal(true);
    await loadProofs(order.pobox_payment_id || order.id);
  };

  const handlePickProofFile = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['image/*', 'application/pdf'],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled) return;
      const file = result.assets?.[0];
      if (!file?.uri) return;

      setProofFile({
        uri: file.uri,
        name: file.name || 'comprobante.pdf',
        type: file.mimeType || (file.name?.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
      });
    } catch (error) {
      console.error('Error selecting proof file:', error);
      Alert.alert('Error', 'No se pudo abrir el selector de archivos');
    }
  };

  const takeProofFromSource = async (source: 'camera' | 'library') => {
    try {
      if (source === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) { Alert.alert('Error', 'Se necesita permiso para usar la cámara'); return; }
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) { Alert.alert('Error', 'Se necesita permiso para acceder a la galería'); return; }
      }
      const result = source === 'camera'
        ? await ImagePicker.launchCameraAsync({ quality: 0.8, mediaTypes: ImagePicker.MediaTypeOptions.Images })
        : await ImagePicker.launchImageLibraryAsync({ quality: 0.8, mediaTypes: ImagePicker.MediaTypeOptions.Images });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      setProofFile({
        uri: asset.uri,
        name: asset.fileName || 'comprobante.jpg',
        type: asset.mimeType || 'image/jpeg',
      });
    } catch (error) {
      console.error('Error selecting photo:', error);
      Alert.alert('Error', source === 'camera' ? 'No se pudo abrir la cámara' : 'No se pudo abrir la galería');
    }
  };

  const handlePickProofPhoto = () => {
    Alert.alert(
      'Subir comprobante',
      '¿De dónde quieres obtener la foto?',
      [
        { text: '📷 Cámara', onPress: () => takeProofFromSource('camera') },
        { text: '🖼️ Galería', onPress: () => takeProofFromSource('library') },
        { text: 'Cancelar', style: 'cancel' },
      ],
      { cancelable: true }
    );
  };

  const handleUploadProof = async () => {
    if (!selectedOrderForProof || !declaredAmount) {
      Alert.alert('Error', 'Por favor ingresa el monto del comprobante');
      return;
    }
    if (!proofFile) {
      Alert.alert('Error', 'Selecciona un archivo de comprobante');
      return;
    }

    try {
      setUploadingProof(true);

      // Crear FormData
      const formData = new FormData();
      formData.append('proof', proofFile as any);
      formData.append('declared_amount', declaredAmount);
      formData.append('currency', 'MXN');

      const poboxId = selectedOrderForProof.pobox_payment_id || selectedOrderForProof.id;
      const res = await fetch(
        `${API_URL}/api/advisor/payment-orders/${poboxId}/proof`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: formData,
        }
      );

      if (res.ok) {
        setDeclaredAmount('');
        setProofFile(null);
        await loadProofs(poboxId);
        await load();
      } else {
        const err = await res.json().catch(() => null);
        Alert.alert('Error', err?.error || 'No se pudo subir el comprobante');
      }
    } catch (err) {
      Alert.alert('Error', 'Error al subir el comprobante');
      console.error(err);
    } finally {
      setUploadingProof(false);
    }
  };

  const handleDeleteProof = (proofId: number) => {
    Alert.alert(
      'Eliminar comprobante',
      '¿Seguro que deseas eliminar este comprobante? Esta acción no se puede deshacer.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Eliminar', style: 'destructive',
          onPress: async () => {
            if (!selectedOrderForProof) return;
            const poboxId = selectedOrderForProof.pobox_payment_id || selectedOrderForProof.id;
            setDeletingProofId(proofId);
            try {
              const res = await fetch(
                `${API_URL}/api/advisor/payment-orders/${poboxId}/proof/${proofId}`,
                { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }
              );
              if (!res.ok) throw new Error('Error al eliminar');
              await loadProofs(poboxId);
              await load();
            } catch {
              Alert.alert('Error', 'No se pudo eliminar el comprobante');
            } finally {
              setDeletingProofId(null);
            }
          },
        },
      ]
    );
  };

  // Tarea 1183: el asesor paga la orden del cliente con el SALDO A FAVOR del
  // cliente (su monedero). Mismo endpoint que el panel web; el backend valida el
  // saldo del cliente y topa el monto a lo que falta por cobrar. Esta opción solo
  // existía en el web; en la app el asesor no tenía forma de aplicar el monedero.
  const handlePayWithWallet = async (o: PaymentOrder) => {
    if (payingWalletId) return;
    const saldoPendiente = Number((o as any).saldo_pendiente) || 0;
    setPayingWalletId(o.id);
    const fmtMoney = (n: number) => `$${n.toLocaleString('es-MX', { minimumFractionDigits: 2 })}`;
    try {
      const wRes = await fetch(`${API_URL}/api/advisor/clients/${o.client_id}/wallet`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const wData = await wRes.json().catch(() => ({}));
      const saldoFavor = Number(wData?.cartera?.saldo_favor ?? wData?.saldo_favor) || 0;
      if (saldoFavor <= 0) {
        Alert.alert('Sin saldo a favor', 'Este cliente no tiene saldo a favor en su monedero para aplicar.');
        setPayingWalletId(null);
        return;
      }
      const base = saldoPendiente > 0 ? saldoPendiente : (Number(o.total_mxn) || 0);
      const aplicar = Math.min(saldoFavor, base);
      if (!(aplicar > 0)) {
        Alert.alert('Nada por aplicar', 'Esta orden no tiene saldo por cobrar.');
        setPayingWalletId(null);
        return;
      }
      Alert.alert(
        'Pagar con saldo del cliente',
        `Saldo a favor disponible: ${fmtMoney(saldoFavor)}\nSe aplicarán ${fmtMoney(aplicar)} a esta orden.`,
        [
          { text: 'Cancelar', style: 'cancel', onPress: () => setPayingWalletId(null) },
          {
            text: 'Aplicar',
            onPress: async () => {
              try {
                const res = await fetch(`${API_URL}/api/advisor/payment-orders/${o.id}/apply-wallet`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                  // source distingue de qué tabla es el id (apo vs pobox): sus ids
                  // se traslapan y sin esto el backend resolvía la orden equivocada
                  // (tarea 1183).
                  body: JSON.stringify({ wallet_amount: aplicar, source: (o as any).created_by || 'advisor' }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                  Alert.alert('No se pudo aplicar', data?.message || data?.error || 'Intenta de nuevo.');
                  return;
                }
                Alert.alert('Listo', data?.completed
                  ? 'Orden cubierta totalmente con el saldo a favor del cliente.'
                  : `Se aplicaron ${fmtMoney(Number(data?.wallet_applied) || aplicar)}. Restante: ${fmtMoney(Number(data?.new_amount) || 0)}.`);
                load(true);
              } catch (e: any) {
                Alert.alert('Error', e?.message || 'No se pudo aplicar el saldo.');
              } finally {
                setPayingWalletId(null);
              }
            },
          },
        ],
      );
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'No se pudo consultar el saldo del cliente.');
      setPayingWalletId(null);
    }
  };

  const renderOrder = ({ item: o }: { item: PaymentOrder }) => {
    const st     = STATUS_LABEL[o.status] ?? { label: o.status, color: '#888', bg: '#EEE' };
    const isPending = o.status === 'pendiente';
    const isAdvisor = o.created_by === 'advisor';
    const isPaidStatus = o.status === 'pagado' || o.status === 'completed' || o.status === 'paid';
    const yaFacturada = !!o.facturada;
    const facturaPendiente = !!o.requiere_factura && !yaFacturada; // ya solicitada (cliente o asesor)
    // El plazo lo manda el backend en invoice_deadline: 15 días desde el pago y
    // nunca pasando el fin del mes en que se pagó (tarea 449). Aquí decía 2 días,
    // la web 3 y el servidor otra cosa: tres reglas distintas para lo mismo, así
    // que el botón salía cuando el servidor ya lo rechazaba. Ahora hay una sola.
    const limiteFactura = (o as any).invoice_deadline
      ? new Date((o as any).invoice_deadline).getTime()
      : (o.paid_at ? new Date(o.paid_at as string).getTime() + 2 * 24 * 60 * 60 * 1000 : 0);
    const canInvoice = isPaidStatus && !!limiteFactura && Date.now() <= limiteFactura &&
      !yaFacturada && !facturaPendiente;
    const expanded  = expandedIds.has(o.id);
    const mxn       = Number(o.total_mxn).toLocaleString('es-MX', { minimumFractionDigits: 2 });
    // ¿Se puede pagar con el saldo a favor del cliente? Solo si queda saldo por
    // cobrar y la orden no está cerrada (pagada/cancelada). El backend vuelve a
    // topar el monto y rechaza las que ya tienen comprobante por el total.
    const isClosed  = isPaidStatus || o.status === 'cancelado' || o.status === 'cancelled' || o.status === 'expired';
    const saldoPend = Number((o as any).saldo_pendiente) || 0;
    const puedePagarConSaldo = saldoPend > 0 && !isClosed;
    const guides    = o.trackings || [];
    const date      = new Date(o.created_at).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' });

    return (
      <View style={styles.card}>
        {/* Reference row */}
        <View style={styles.cardHeader}>
          <Text style={styles.ref}>{o.payment_reference || o.folio || '—'}</Text>
          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
            <View style={[styles.statusChip, { backgroundColor: st.bg }]}>
              <Text style={[styles.statusText, { color: st.color }]}>{st.label}</Text>
            </View>
            <View style={[styles.originChip, { borderColor: isAdvisor ? ORANGE : '#0288d1' }]}>
              <Text style={[styles.originText, { color: isAdvisor ? ORANGE : '#0288d1' }]}>{isAdvisor ? 'Asesor' : 'Cliente'}</Text>
            </View>
          </View>
        </View>

        {/* Client + amount */}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
          <View>
            <Text style={styles.clientName}>{o.client_name}</Text>
            <Text style={styles.clientBox}>{o.client_box_id}</Text>
          </View>
          <Text style={styles.amount}>${mxn} MXN</Text>
        </View>

        {/* Guides row */}
        {guides.length > 0 && (
          <TouchableOpacity style={styles.guidesRow} onPress={() => toggleExpand(o)}>
            <Text style={styles.guidesCount}>{guides.length} guía{guides.length !== 1 ? 's' : ''}</Text>
            <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color="#888" />
          </TouchableOpacity>
        )}
        {expanded && (() => {
          const detail = orderDetails[o.id];
          const items = detail?.items || [];
          const dimsOf = (l?: number, w?: number, h?: number) =>
            (Number(l) > 0 || Number(w) > 0 || Number(h) > 0) ? `${l}×${w}×${h} cm` : '';
          // Aplanar: item; si tiene hijas, mostrar las hijas con peso/medidas
          //
          // Faltaba el IMPORTE de cada guia, que es la mitad de lo que se pidio
          // ("peso, costo etc"): para ver cuanto cuesta cada guia dentro de la
          // orden habia que generar el PDF de la cotizacion. El detalle ya traia
          // el dato —el PDF lo usa— nada mas no se mostraba en pantalla (1084).
          //
          // Importe vacio NO es dato faltante: en una caja reempacada se cobra el
          // master completo y las hijas van adentro sin precio propio.
          const importeDe = (x: any): number | null =>
            x?.venta_mxn === null || x?.venta_mxn === undefined ? null : (Number(x.venta_mxn) || 0);
          const dinero = (v: number) =>
            `$${v.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
          const dolares = (v: number) => v > 0
            ? `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : '';
          // De que se compone el importe: dolares, precio por kilo, peso cobrable
          // y tipo de cambio. En el telefono no caben cinco columnas, asi que van
          // en dos renglones de texto bajo la guia (tarea 1086).
          const partesDe = (x: any) => ({
            usd: Number(x?.costo_usd) || 0,
            porKg: Number(x?.precio_por_kg_usd) || 0,
            cobrable: Number(x?.peso_cobrable) || 0,
            volumetrico: Number(x?.peso_volumetrico) || 0,
            cobrado: Number(x?.peso_cobrado) || 0,
            tc: Number(x?.tc) || 0,
            startUp: String(x?.tipo_tarifa || '') === 'SU',
          });
          type Renglon = {
            tracking: string; weight: number; dims: string; importe: number | null;
            nivel?: string | null; child?: boolean;
            usd: number; porKg: number; cobrable: number; volumetrico: number;
            cobrado: number; tc: number; startUp: boolean;
          };
          const rows: Renglon[] = [];
          for (const it of items) {
            const kids = it.children || [];
            rows.push({ tracking: it.tracking || '—', weight: Number(it.weight) || 0, dims: dimsOf((it as any).lengthCm, (it as any).widthCm, (it as any).heightCm), importe: importeDe(it), ...partesDe(it) });
            for (const c of kids) {
              rows.push({ tracking: c.tracking || '—', weight: Number(c.weight) || 0, dims: dimsOf(c.lengthCm, c.widthCm, c.heightCm), importe: importeDe(c), nivel: c.n_level, child: true, ...partesDe(c) });
            }
          }
          const sumaImportes = rows.reduce((a, r) => a + (r.importe || 0), 0);
          const sumaUsd = rows.reduce((a, r) => a + (r.child ? 0 : r.usd), 0);
          return (
            <View style={[styles.guidesExpanded, (detail?.loading || rows.length > 0) && styles.guidesDetailWrap]}>
              {detail?.loading ? (
                <Text style={styles.guideDetailMeta}>Cargando detalle…</Text>
              ) : rows.length > 0 ? (
                rows.map((r, i) => (
                  <View key={i} style={[styles.guideDetailBloque, r.child && { paddingLeft: 14 }]}>
                    <View style={styles.guideDetailRowTop}>
                    <Text style={[styles.guideDetailTracking, r.child && { fontWeight: '400', color: '#555' }]} numberOfLines={1}>
                      {r.child ? '↳ ' : ''}{r.tracking}{r.nivel ? `  ${r.nivel}` : ''}
                    </Text>
                    <Text style={styles.guideDetailMeta}>
                      {[
                        r.cobrable > 0 ? `${r.cobrable.toFixed(1)} kg cobrable` : '',
                        r.usd > 0 && r.tc > 0 ? `${dolares(r.usd)} USD × $${r.tc.toFixed(2)}` : (r.usd > 0 ? `${dolares(r.usd)} USD` : ''),
                        r.importe === null ? '' : dinero(r.importe),
                      ].filter(Boolean).join('  ·  ') || '—'}
                    </Text>
                    </View>
                    {/* Peso real, volumetrico, precio por kilo y medidas: de ahi
                        sale el peso cobrable, pero no caben en el renglon de
                        arriba. Start Up es precio plano: no lleva por-kilo. */}
                    <Text style={styles.guideDetailSub}>
                      {[
                        r.weight > 0 ? `${r.weight.toFixed(1)} kg real` : '',
                        r.volumetrico > 0 ? `${r.volumetrico.toFixed(1)} kg vol` : '',
                        r.startUp ? 'tarifa plana' : (r.porKg > 0 ? `$${r.porKg.toFixed(2)}/kg` : ''),
                        r.dims || '',
                        // La tarifa por kilo no explica el precio con el peso
                        // cobrable: se dice sobre que peso se cobro (1086).
                        r.cobrado > 0 ? `cobrado sobre ${r.cobrado.toFixed(1)} kg` : '',
                      ].filter(Boolean).join('  ·  ')}
                    </Text>
                  </View>
                ))
              ) : (
                guides.map((t, i) => (
                  <View key={i} style={styles.guideChip}>
                    <Text style={styles.guideChipText}>{t}</Text>
                  </View>
                ))
              )}
              {!detail?.loading && rows.length > 0 && (
                <View style={[styles.guideDetailRow, { borderTopWidth: 1, borderTopColor: '#E0E0E0' }]}>
                  <Text style={[styles.guideDetailTracking, { fontWeight: '700' }]}>Total</Text>
                  <Text style={[styles.guideDetailMeta, { fontWeight: '700' }]}>
                    {sumaUsd > 0 ? `${dolares(sumaUsd)} USD  ·  ` : ''}{dinero(sumaImportes)}
                  </Text>
                </View>
              )}
            </View>
          );
        })()}

        {/* Pagar con el saldo a favor del cliente (tarea 1183) */}
        {puedePagarConSaldo && (
          <TouchableOpacity
            onPress={() => handlePayWithWallet(o)}
            disabled={payingWalletId === o.id}
            style={styles.walletPayBtn}
            activeOpacity={0.85}
          >
            {payingWalletId === o.id
              ? <ActivityIndicator size="small" color="#fff" />
              : <Ionicons name="wallet-outline" size={16} color="#fff" />}
            <Text style={styles.walletPayText}>Pagar con saldo del cliente</Text>
          </TouchableOpacity>
        )}

        {/* Date + actions */}
        <View style={styles.cardFooter}>
          <Text style={styles.date}>{date}</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TouchableOpacity onPress={() => handleWhatsApp(o)} style={styles.actionBtn}>
              <Ionicons name="logo-whatsapp" size={18} color="#25D366" />
            </TouchableOpacity>
            <TouchableOpacity onPress={() => handlePdf(o)} style={styles.actionBtn} disabled={pdfLoadingId === o.id}>
              {pdfLoadingId === o.id
                ? <ActivityIndicator size="small" color={ORANGE} />
                : <Ionicons name="download-outline" size={18} color={ORANGE} />
              }
            </TouchableOpacity>
            <TouchableOpacity onPress={() => handleProofsPress(o)} style={styles.actionBtn}>
              <Ionicons name="document-text-outline" size={18} color="#6366f1" />
            </TouchableOpacity>
            {canInvoice && (
              <TouchableOpacity onPress={() => openInvoiceModal(o)} style={styles.actionBtn}>
                <Ionicons name="receipt-outline" size={18} color="#7B1FA2" />
              </TouchableOpacity>
            )}
            {yaFacturada && !!o.factura_pdf && (
              <TouchableOpacity onPress={() => Linking.openURL(o.factura_pdf as string)} style={styles.actionBtn}>
                <Ionicons name="receipt-outline" size={18} color="#C62828" />
              </TouchableOpacity>
            )}
            {yaFacturada && !!o.factura_xml && (
              <TouchableOpacity onPress={() => Linking.openURL(o.factura_xml as string)} style={styles.actionBtn}>
                <Ionicons name="code-slash-outline" size={18} color="#2E7D32" />
              </TouchableOpacity>
            )}
            {isPending && isAdvisor && !String(o.payment_reference || '').startsWith('CEX-') && (
              <TouchableOpacity onPress={() => handleDelete(o)} style={styles.actionBtn} disabled={deletingId === o.id}>
                {deletingId === o.id
                  ? <ActivityIndicator size="small" color="#e53e3e" />
                  : <Ionicons name="close-circle-outline" size={18} color="#e53e3e" />
                }
              </TouchableOpacity>
            )}
          </View>
        </View>
      </View>
    );
  };

  // Las órdenes PAGADAS/CANCELADAS pasan a "Historial"; la vista "Por pagar"
  // (por defecto) muestra solo lo que sigue pendiente — así el número cuadra
  // con "Por Pagar" del dashboard y las pagadas no estorban.
  const isHistoryStatus = (s: string) => s === 'pagado' || s === 'completed' || s === 'paid' || s === 'cancelado';
  const pendingOrders = orders.filter(o => !isHistoryStatus(o.status));
  const historyOrders = orders.filter(o => isHistoryStatus(o.status));
  const visibleOrders = tab === 'pending' ? pendingOrders : historyOrders;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={{ padding: 8 }}>
          <Ionicons name="arrow-back" size={24} color="#fff" />
        </TouchableOpacity>
        <View style={{ flex: 1, marginLeft: 8 }}>
          <Text style={styles.headerTitle}>Órdenes de Pago</Text>
          <Text style={styles.headerSub}>
            {tab === 'pending' ? `${pendingOrders.length} por pagar` : `${historyOrders.length} en historial`}
          </Text>
        </View>
      </View>

      {/* Segmentado: Por pagar / Historial */}
      <View style={styles.tabsRow}>
        <TouchableOpacity
          style={[styles.tabBtn, tab === 'pending' && styles.tabBtnActive]}
          onPress={() => setTab('pending')}
          activeOpacity={0.8}
        >
          <Text style={[styles.tabText, tab === 'pending' && styles.tabTextActive]}>
            Por pagar{pendingOrders.length > 0 ? ` (${pendingOrders.length})` : ''}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tabBtn, tab === 'history' && styles.tabBtnActive]}
          onPress={() => setTab('history')}
          activeOpacity={0.8}
        >
          <Text style={[styles.tabText, tab === 'history' && styles.tabTextActive]}>
            Historial{historyOrders.length > 0 ? ` (${historyOrders.length})` : ''}
          </Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <ActivityIndicator size="large" color={ORANGE} style={{ marginTop: 60 }} />
      ) : (
        <FlatList
          data={visibleOrders}
          keyExtractor={o => `${o.created_by}-${o.id}`}
          renderItem={renderOrder}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} colors={[ORANGE]} />}
          contentContainerStyle={{ padding: 12, paddingBottom: 24 }}
          ListEmptyComponent={
            <View style={{ alignItems: 'center', marginTop: 60 }}>
              <Ionicons name={tab === 'pending' ? 'checkmark-done-circle-outline' : 'receipt-outline'} size={48} color="#ccc" />
              <Text style={{ color: '#999', marginTop: 12, fontSize: 14 }}>
                {tab === 'pending' ? 'No hay órdenes por pagar 🎉' : 'No hay órdenes en historial'}
              </Text>
            </View>
          }
        />
      )}

      {/* Proofs Modal */}
      <Modal visible={showProofModal} transparent={false} animationType="slide">
        <View style={{ flex: 1, backgroundColor: '#fff' }}>
          <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 16, paddingBottom: 14, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: '#eee' }}>
            <Text style={{ fontSize: 16, fontWeight: '600', flex: 1, paddingRight: 12 }}>Comprobantes de Pago</Text>
            <TouchableOpacity onPress={() => setShowProofModal(false)} hitSlop={20} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="close" size={28} color={BLACK} />
            </TouchableOpacity>
          </View>

          <ScrollView style={{ flex: 1, padding: 12 }} contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
            {/* Existing proofs */}
            {proofsLoading ? (
              <ActivityIndicator size="large" color={ORANGE} />
            ) : proofs.length > 0 ? (
              <View style={{ marginBottom: 20 }}>
                <Text style={{ fontSize: 14, fontWeight: '600', marginBottom: 8, color: '#666' }}>Comprobantes Subidos</Text>
                {proofs.map((proof, idx) => (
                  <View key={idx} style={{ backgroundColor: '#f5f5f5', padding: 12, borderRadius: 8, marginBottom: 8 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 13, fontWeight: '500', color: BLACK }}>
                          {proof.uploader_type === 'advisor' ? '👤 Asesor' : '🧑 Cliente'}
                        </Text>
                        <Text style={{ fontSize: 12, color: '#888', marginTop: 2 }}>
                          {new Date(proof.created_at).toLocaleDateString('es-MX')}
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end', flexDirection: 'row', gap: 10 }}>
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={{ fontSize: 13, fontWeight: '500', color: ORANGE }}>
                            ${Number(proof.declared_amount || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN
                          </Text>
                          <Text style={{ fontSize: 11, color: '#888', marginTop: 2 }}>
                            Estado: {proof.status}
                          </Text>
                        </View>
                        <TouchableOpacity
                          onPress={() => handleDeleteProof(proof.id)}
                          disabled={deletingProofId === proof.id}
                          style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fee2e2', borderRadius: 6 }}
                        >
                          {deletingProofId === proof.id
                            ? <ActivityIndicator size="small" color="#e53e3e" />
                            : <Ionicons name="trash-outline" size={16} color="#e53e3e" />
                          }
                        </TouchableOpacity>
                      </View>
                    </View>
                    <TouchableOpacity onPress={() => Linking.openURL(proof.file_url)} style={{ marginTop: 8 }}>
                      <Text style={{ color: '#0288d1', fontSize: 12, fontWeight: '500' }}>Ver archivo →</Text>
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            ) : (
              <View style={{ alignItems: 'center', marginTop: 20, marginBottom: 20 }}>
                <Ionicons name="document-outline" size={32} color="#ccc" />
                <Text style={{ color: '#999', marginTop: 8, fontSize: 12 }}>Sin comprobantes todavía</Text>
              </View>
            )}

            {/* Upload section */}
            <View style={{ backgroundColor: '#f9f9f9', padding: 16, borderRadius: 8, borderWidth: 1, borderColor: '#eee' }}>
              <Text style={{ fontSize: 14, fontWeight: '600', marginBottom: 12, color: BLACK }}>Subir Comprobante de Pago</Text>
              
              <View style={{ marginBottom: 12 }}>
                <Text style={{ fontSize: 12, fontWeight: '500', color: '#666', marginBottom: 6 }}>Monto Declarado (MXN)</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#ddd', borderRadius: 6, paddingHorizontal: 10 }}>
                  <Text style={{ fontSize: 16, color: ORANGE, fontWeight: '600' }}>$</Text>
                  <TextInput
                    placeholder="0.00"
                    keyboardType="decimal-pad"
                    value={declaredAmount}
                    onChangeText={setDeclaredAmount}
                    style={{ flex: 1, paddingVertical: 10, paddingHorizontal: 8, fontSize: 14 }}
                  />
                </View>
              </View>

              {/* File picker buttons */}
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
                <TouchableOpacity
                  onPress={handlePickProofFile}
                  style={{ flex: 1, borderWidth: 1, borderColor: proofFile ? ORANGE : '#ddd', borderRadius: 6, paddingVertical: 10, paddingHorizontal: 8, backgroundColor: '#fff', alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6 }}
                >
                  <Ionicons name="document-attach-outline" size={18} color={ORANGE} />
                  <Text style={{ fontSize: 12, color: BLACK, fontWeight: '500' }}>Archivo</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handlePickProofPhoto}
                  style={{ flex: 1, borderWidth: 1, borderColor: '#ddd', borderRadius: 6, paddingVertical: 10, paddingHorizontal: 8, backgroundColor: '#fff', alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6 }}
                >
                  <Ionicons name="camera-outline" size={18} color={ORANGE} />
                  <Text style={{ fontSize: 12, color: BLACK, fontWeight: '500' }}>Foto</Text>
                </TouchableOpacity>
              </View>

              {/* Selected file name */}
              {proofFile && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10, backgroundColor: '#FFF3EC', borderRadius: 6, padding: 8 }}>
                  <Ionicons name="checkmark-circle" size={14} color={ORANGE} />
                  <Text style={{ fontSize: 12, color: BLACK, flex: 1 }} numberOfLines={1}>{proofFile.name}</Text>
                  <TouchableOpacity onPress={() => setProofFile(null)}>
                    <Ionicons name="close-circle" size={16} color="#999" />
                  </TouchableOpacity>
                </View>
              )}

              <TouchableOpacity
                onPress={handleUploadProof}
                disabled={uploadingProof || !declaredAmount || !proofFile}
                style={{
                  backgroundColor: uploadingProof || !declaredAmount || !proofFile ? '#ddd' : ORANGE,
                  padding: 12,
                  borderRadius: 6,
                  alignItems: 'center',
                }}
              >
                {uploadingProof ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="paper-plane-outline" size={16} color="#fff" />
                    <Text style={{ color: '#fff', fontWeight: '600', fontSize: 13 }}>Subir Comprobante</Text>
                  </View>
                )}
              </TouchableOpacity>

              <Text style={{ fontSize: 11, color: '#888', marginTop: 8 }}>
                Puedes subir varios comprobantes. Ingresa el monto de cada uno antes de subir.
              </Text>
            </View>
          </ScrollView>
        </View>
      </Modal>

      {/* Invoice Modal */}
      <Modal visible={showInvoiceModal} transparent={false} animationType="slide">
        <View style={{ flex: 1, backgroundColor: '#fff' }}>
          <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 16, paddingBottom: 14, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: '#eee' }}>
            <Text style={{ fontSize: 16, fontWeight: '700', flex: 1, paddingRight: 12 }}>🧾 Solicitar factura</Text>
            <TouchableOpacity onPress={() => { if (!invoiceSubmitting) setShowInvoiceModal(false); }} hitSlop={20} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="close" size={28} color={BLACK} />
            </TouchableOpacity>
          </View>

          <ScrollView style={{ flex: 1, padding: 16 }} contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
            {invoiceLoading || !invoiceInfo ? (
              <ActivityIndicator size="large" color={ORANGE} style={{ marginTop: 40 }} />
            ) : (
              <>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                  <Text style={{ color: '#666' }}>Monto a facturar</Text>
                  <Text style={{ fontWeight: '700', color: '#E65100' }}>
                    ${Number(invoiceInfo.amount).toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 12 }}>
                  <Text style={{ color: '#666' }}>Empresa emisora</Text>
                  <Text style={{ fontWeight: '700', flex: 1, textAlign: 'right' }}>
                    {invoiceInfo.company ? (invoiceInfo.company.legal_name || invoiceInfo.company.alias) : '— sin emisor —'}
                  </Text>
                </View>
                <View style={{ height: 1, backgroundColor: '#eee', marginBottom: 14 }} />

                {invoiceResult ? (
                  <View style={{ backgroundColor: '#E8F5E9', borderRadius: 12, padding: 16, alignItems: 'center' }}>
                    <Text style={{ fontWeight: '700', color: '#2E7D32', marginBottom: 6 }}>✅ Factura emitida</Text>
                    {!!invoiceResult.uuid && <Text style={{ fontSize: 11, fontFamily: 'monospace', marginBottom: 10, textAlign: 'center' }}>UUID: {invoiceResult.uuid}</Text>}
                    {!!invoiceResult.pdfUrl && (
                      <TouchableOpacity onPress={() => Linking.openURL(invoiceResult.pdfUrl!)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: '#2E7D32', borderRadius: 8, paddingVertical: 8, paddingHorizontal: 16 }}>
                        <Ionicons name="download-outline" size={18} color="#2E7D32" />
                        <Text style={{ color: '#2E7D32', fontWeight: '600' }}>Ver PDF</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                ) : invoiceAddingProfile ? (
                  <>
                    <Text style={{ fontWeight: '600', color: '#666', marginBottom: 8 }}>
                      {invoiceProfiles.length > 0 ? 'Nuevos datos fiscales del cliente' : 'Datos fiscales del cliente'}
                    </Text>
                    {[
                      { k: 'razon_social', label: 'Razón social' },
                      { k: 'rfc', label: 'RFC', upper: true },
                      { k: 'codigo_postal', label: 'Código postal' },
                    ].map((fld) => (
                      <TextInput
                        key={fld.k}
                        placeholder={fld.label}
                        value={(invoiceFiscal as any)[fld.k]}
                        onChangeText={(t) => setInvoiceFiscal((p) => ({ ...p, [fld.k]: fld.upper ? t.toUpperCase() : t }))}
                        style={{ borderWidth: 1, borderColor: '#ddd', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 10, fontSize: 14 }}
                      />
                    ))}
                    <TouchableOpacity onPress={() => setPickerOpen('regimen')} style={{ borderWidth: 1, borderColor: '#ddd', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 12, marginBottom: 10, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ fontSize: 14, color: invoiceFiscal.regimen_fiscal ? '#111' : '#999', flex: 1 }} numberOfLines={1}>
                        {invoiceFiscal.regimen_fiscal ? `${invoiceFiscal.regimen_fiscal} — ${satRegimenes.find(r => r.clave === invoiceFiscal.regimen_fiscal)?.descripcion || ''}` : 'Régimen fiscal'}
                      </Text>
                      <Ionicons name="chevron-down" size={18} color="#888" />
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => setPickerOpen('uso')} style={{ borderWidth: 1, borderColor: '#ddd', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 12, marginBottom: 10, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ fontSize: 14, color: '#111', flex: 1 }} numberOfLines={1}>
                        {`${invoiceFiscal.uso_cfdi} — ${satUsos.find(u => u.clave === invoiceFiscal.uso_cfdi)?.descripcion || 'Uso CFDI'}`}
                      </Text>
                      <Ionicons name="chevron-down" size={18} color="#888" />
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={saveFiscalProfile}
                      disabled={invoiceSavingProfile || !invoiceFiscal.razon_social || !invoiceFiscal.rfc || !invoiceFiscal.codigo_postal || !invoiceFiscal.regimen_fiscal}
                      style={{ backgroundColor: '#7B1FA2', borderRadius: 8, paddingVertical: 12, alignItems: 'center', opacity: (invoiceSavingProfile || !invoiceFiscal.razon_social || !invoiceFiscal.rfc || !invoiceFiscal.codigo_postal || !invoiceFiscal.regimen_fiscal) ? 0.5 : 1 }}>
                      {invoiceSavingProfile ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: '700' }}>Guardar datos fiscales</Text>}
                    </TouchableOpacity>
                    {invoiceProfiles.length > 0 && (
                      <TouchableOpacity onPress={() => setInvoiceAddingProfile(false)} style={{ paddingVertical: 12, alignItems: 'center' }}>
                        <Text style={{ color: '#666' }}>Cancelar</Text>
                      </TouchableOpacity>
                    )}
                  </>
                ) : (
                  <>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <Text style={{ fontWeight: '600', color: '#666' }}>Datos fiscales del cliente</Text>
                      <TouchableOpacity onPress={() => { setInvoiceProfileId(null); setInvoiceFiscal(EMPTY_FISCAL); setInvoiceAddingProfile(true); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <Ionicons name="add-circle-outline" size={18} color="#7B1FA2" />
                        <Text style={{ color: '#7B1FA2', fontWeight: '600' }}>Agregar</Text>
                      </TouchableOpacity>
                    </View>
                    {invoiceProfiles.map((p) => {
                      const sel = invoiceProfileId === p.id;
                      return (
                        <TouchableOpacity key={p.id} onPress={() => { setInvoiceProfileId(p.id); setInvoiceFiscal({ razon_social: p.razon_social, rfc: p.rfc, codigo_postal: p.codigo_postal, regimen_fiscal: p.regimen_fiscal, uso_cfdi: p.uso_cfdi || 'G03' }); }}
                          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 10, marginBottom: 8, borderWidth: sel ? 2 : 1, borderColor: sel ? '#7B1FA2' : '#E0E0E0', backgroundColor: sel ? '#F3E5F5' : '#fff' }}>
                          <Ionicons name={sel ? 'radio-button-on' : 'radio-button-off'} size={20} color="#7B1FA2" />
                          <View style={{ flex: 1 }}>
                            <Text style={{ fontWeight: '700' }} numberOfLines={1}>{p.razon_social}</Text>
                            <Text style={{ color: '#666', fontSize: 12 }}>{p.rfc} · CP {p.codigo_postal} · Rég. {p.regimen_fiscal} · {p.uso_cfdi}</Text>
                          </View>
                          <TouchableOpacity onPress={() => deleteFiscalProfile(p.id)} hitSlop={12}>
                            <Ionicons name="trash-outline" size={18} color="#999" />
                          </TouchableOpacity>
                        </TouchableOpacity>
                      );
                    })}
                    <Text style={{ color: '#888', fontSize: 12, marginTop: 6 }}>
                      Se generará un CFDI por el monto indicado, con el RFC seleccionado. Esta acción no se puede deshacer.
                    </Text>
                    <TouchableOpacity
                      onPress={submitInvoice}
                      disabled={invoiceSubmitting || !invoiceProfileId || !invoiceInfo.company}
                      style={{ backgroundColor: '#7B1FA2', borderRadius: 8, paddingVertical: 14, alignItems: 'center', marginTop: 16, opacity: (invoiceSubmitting || !invoiceProfileId || !invoiceInfo.company) ? 0.5 : 1 }}>
                      {invoiceSubmitting ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: '700', fontSize: 15 }}>Generar factura</Text>}
                    </TouchableOpacity>
                  </>
                )}
              </>
            )}
          </ScrollView>
        </View>
      </Modal>

      {/* Picker régimen / uso CFDI */}
      <Modal visible={pickerOpen !== null} transparent animationType="slide" onRequestClose={() => setPickerOpen(null)}>
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)' }}>
          <View style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '70%' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderBottomColor: '#eee' }}>
              <Text style={{ fontSize: 16, fontWeight: '700' }}>{pickerOpen === 'regimen' ? 'Régimen fiscal' : 'Uso CFDI'}</Text>
              <TouchableOpacity onPress={() => setPickerOpen(null)} hitSlop={20}><Ionicons name="close" size={26} color="#111" /></TouchableOpacity>
            </View>
            <ScrollView>
              {(pickerOpen === 'regimen' ? satRegimenes : satUsos).map((o) => (
                <TouchableOpacity key={o.clave}
                  onPress={() => { setInvoiceFiscal((p) => ({ ...p, [pickerOpen === 'regimen' ? 'regimen_fiscal' : 'uso_cfdi']: o.clave })); setPickerOpen(null); }}
                  style={{ paddingVertical: 14, paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: '#f2f2f2' }}>
                  <Text style={{ fontSize: 14 }}><Text style={{ fontWeight: '700' }}>{o.clave}</Text> — {o.descripcion}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F5F5' },
  header: {
    backgroundColor: BLACK, flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 8, paddingVertical: 12,
  },
  headerTitle: { color: '#fff', fontWeight: '800', fontSize: 16 },
  headerSub:   { color: 'rgba(255,255,255,0.6)', fontSize: 11, marginTop: 1 },
  tabsRow: {
    flexDirection: 'row', backgroundColor: '#fff', paddingHorizontal: 12, paddingTop: 10, paddingBottom: 8,
    gap: 8, borderBottomWidth: 1, borderBottomColor: '#EEE',
  },
  tabBtn: {
    flex: 1, paddingVertical: 9, borderRadius: 999, alignItems: 'center',
    backgroundColor: '#F3F4F6', borderWidth: 1, borderColor: '#E5E7EB',
  },
  tabBtnActive: { backgroundColor: ORANGE, borderColor: ORANGE },
  tabText: { fontSize: 13, fontWeight: '700', color: '#6B7280' },
  tabTextActive: { color: '#fff' },
  card: {
    backgroundColor: '#fff', borderRadius: 12, padding: 14, marginBottom: 10,
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06,
    shadowRadius: 4, elevation: 2,
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  ref:  { fontFamily: 'monospace', fontSize: 15, fontWeight: '800', color: ORANGE },
  statusChip: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3 },
  statusText: { fontSize: 11, fontWeight: '700' },
  originChip: { borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2, borderWidth: 1 },
  originText: { fontSize: 10, fontWeight: '600' },
  clientName: { fontSize: 13, fontWeight: '700', color: BLACK },
  clientBox:  { fontSize: 11, color: '#888', marginTop: 1 },
  amount:     { fontSize: 16, fontWeight: '800', color: ORANGE },
  guidesRow:  { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#F0F0F0' },
  guidesCount: { fontSize: 12, color: '#666', flex: 1 },
  guidesExpanded: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 6 },
  guideChip:  { backgroundColor: '#F5F5F5', borderRadius: 4, paddingHorizontal: 6, paddingVertical: 3, borderWidth: 1, borderColor: '#E5E5E5' },
  guideChipText: { fontSize: 10, color: '#555', fontFamily: 'monospace' },
  guidesDetailWrap: { flexDirection: 'column', flexWrap: 'nowrap', alignItems: 'stretch', width: '100%' },
  guideDetailRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: '#F0F0F0' },
  // El renglon de una guia son dos lineas: arriba la guia y lo que se cobra,
  // abajo de donde sale el peso cobrable (tarea 1086).
  guideDetailBloque: { paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: '#F0F0F0' },
  guideDetailRowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  guideDetailSub: { fontSize: 9.5, color: '#AAA', marginTop: 1 },
  guideDetailTracking: { fontSize: 11, color: '#222', fontWeight: '600', fontFamily: 'monospace', flexShrink: 1, marginRight: 8 },
  guideDetailMeta: { fontSize: 11, color: '#888' },
  cardFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#F0F0F0' },
  date:       { fontSize: 11, color: '#999' },
  actionBtn:  { width: 34, height: 34, borderRadius: 8, backgroundColor: '#F5F5F5', alignItems: 'center', justifyContent: 'center' },
  walletPayBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#2E7D32', borderRadius: 10, paddingVertical: 10, marginTop: 10 },
  walletPayText: { color: '#fff', fontWeight: '700', fontSize: 13 },
});
