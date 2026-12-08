/**
 * 📦 packageCosts.ts — Fuente única de verdad para mostrar costos PO Box.
 *
 * REGLA: Toda pantalla que muestre "Servicio PO Box", "Envío Nacional",
 * "Total", "Saldo Pendiente" o "Desglose de Costos" DEBE usar este helper.
 *
 * Prioridad de campos (de mayor a menor confianza):
 *   1) MASTER multipieza con hijas → Σ hijas (cada hija guarda su pobox_service_cost
 *      MXN según su tarifa por caja)
 *   2) pobox_service_cost (MXN ya guardado en BD)
 *   3) pobox_venta_usd × registered_exchange_rate
 *   4) assigned_cost_mxn (fallback)
 *
 * NO se debe recalcular con tipo de cambio actual ni con tarifas dinámicas.
 */

const num = (v: any): number => {
  const n = parseFloat(String(v ?? 0));
  return Number.isFinite(n) ? n : 0;
};

export interface CostBreakdown {
  /** Servicio PO Box en MXN (lo que cobra EntregaX por almacén/recepción) */
  poboxServiceMxn: number;
  /** Envío nacional (paquetería) en MXN */
  nationalShippingMxn: number;
  /** Garantía Extendida en MXN */
  gexMxn: number;
  /** Cargos extra en MXN (cargo_extra suma, descuento resta) */
  extraChargesMxn: number;
  /** Total a pagar (suma de los 4) */
  totalMxn: number;
  /** Monto ya pagado (de monto_pagado) */
  paidMxn: number;
  /** Saldo pendiente = max(0, total − pagado) */
  pendingMxn: number;
  /** Tipo de cambio registrado al momento de recibir */
  exchangeRate: number;
  /** Nivel de tarifa PO Box (1, 2, 3) si está guardado */
  tarifaNivel: number | null;
  /** Venta unitaria USD (ej: $39) si está guardada */
  poboxVentaUsd: number;
  /** Costo PO Box por caja (solo aplica a hijas / scanner multisucursal) */
  poboxPerBoxMxn: number;
  /** Paquetería por caja (solo aplica a hijas / scanner multisucursal) */
  nationalPerBoxMxn: number;
  /** Número de cajas / piezas (de boxes JSON o total_boxes) */
  boxCount: number;
  /** true si es un REPACK (varias guías consolidadas en 1 caja) */
  isRepack: boolean;
}

const sumChildren = (children: any[] | undefined, picker: (c: any) => number): number => {
  if (!Array.isArray(children) || children.length === 0) return 0;
  return children.reduce((s, c) => s + picker(c), 0);
};

const getBoxCount = (pkg: any): number => {
  if (Array.isArray(pkg?.boxes) && pkg.boxes.length > 0) return pkg.boxes.length;
  const tb = num(pkg?.total_boxes ?? pkg?.totalBoxes);
  if (tb > 0) return tb;
  if (Array.isArray(pkg?.child_packages)) return pkg.child_packages.length || 1;
  return 1;
};

/**
 * Calcula el desglose canónico para mostrar en cualquier pantalla.
 * @param pkg paquete (puede ser master, hijo o standalone)
 * @param opts.children paquetes hijos si pkg es master (sólo necesario si master no tiene valores propios)
 */
export function getPackageCostBreakdown(pkg: any, opts: { children?: any[] } = {}): CostBreakdown {
  const children = opts.children ?? pkg?.child_packages ?? pkg?.included_guides ?? [];
  const tc = num(pkg?.registered_exchange_rate);

  // Resolver costo PO Box MXN de un paquete individual
  const resolvePobox = (p: any, fallbackTc: number): number => {
    const s = num(p?.pobox_service_cost);
    if (s > 0) return s;
    const u = num(p?.pobox_venta_usd);
    const t = num(p?.registered_exchange_rate) || fallbackTc;
    if (u > 0 && t > 0) return u * t;
    return num(p?.assigned_cost_mxn);
  };

  // 1) PO Box service (MXN).
  //   - REPACK (varias guías consolidadas en 1 caja): precio del master
  //     consolidado (pobox_venta_usd × TC), NO la suma de las guías.
  //   - Master multipieza (multi-caja): Σ hijas.
  //   - Resto: resolver propio.
  let poboxServiceMxn = 0;
  const isMaster = !!pkg?.is_master;
  const hasChildren = Array.isArray(children) && children.length > 0;
  const isRepack = String(pkg?.tracking_internal ?? pkg?.tracking ?? '')
    .toUpperCase()
    .startsWith('US-REPACK-');
  if (isRepack) {
    const u = num(pkg?.pobox_venta_usd);
    const t = num(pkg?.registered_exchange_rate) || tc;
    poboxServiceMxn = (u > 0 && t > 0)
      ? u * t
      : (num(pkg?.assigned_cost_mxn) || resolvePobox(pkg, tc));
  } else if (isMaster && hasChildren) {
    poboxServiceMxn = children.reduce((s: number, c: any) => s + resolvePobox(c, tc), 0);
    if (poboxServiceMxn === 0) poboxServiceMxn = resolvePobox(pkg, tc);
  } else {
    poboxServiceMxn = resolvePobox(pkg, tc);
  }

  // 2) Envío nacional (MXN)
  let nationalShippingMxn = num(pkg?.national_shipping_cost);
  if (nationalShippingMxn === 0) {
    nationalShippingMxn = sumChildren(children, (c) => num(c.national_shipping_cost));
  }

  // 3) GEX (MXN)
  let gexMxn = num(pkg?.gex_total_cost);
  if (gexMxn === 0) {
    gexMxn = sumChildren(children, (c) => num(c.gex_total_cost));
  }

  // 4) Cargos extra (MXN). El master ya trae el total agregado (incluye hijas);
  //    fallback a Σ hijas si no viene en el master.
  let extraChargesMxn = num(pkg?.extra_charges_total);
  if (extraChargesMxn === 0) {
    extraChargesMxn = sumChildren(children, (c) => num(c.extra_charges_total));
  }

  // Pick-up en mostrador: el paquete no viaja a Mexico, asi que NO se cobra el
  // servicio PO Box ni la ultima milla normal --solo la maniobra de $3 USD por
  // caja, que es lo que quedo en el costo asignado. Sin esto una guia marcada
  // como pick-up seguia cotizando el flete completo (tarea 291).
  const esPickup = String(pkg?.status ?? '') === 'ready_pickup'
    || /pick\s*_?up/i.test(String(pkg?.national_carrier ?? pkg?.carrier ?? ''));
  if (esPickup) {
    const maniobra = num(pkg?.assigned_cost_mxn) || nationalShippingMxn;
    poboxServiceMxn = 0;
    gexMxn = 0;
    nationalShippingMxn = maniobra;
  }

  const totalMxn = poboxServiceMxn + nationalShippingMxn + gexMxn + extraChargesMxn;
  // Pagado: la verdad del pago del cliente vive en client_paid (booleano que
  // marca la orden liquidada), NO en monto_pagado — esa columna quedó en 0 en
  // muchas órdenes ya pagadas por transferencia. Si ya pagó, el saldo es 0.
  const clienteLiquido = !!(pkg?.client_paid ?? pkg?.clientPaid);
  const paidMxn = clienteLiquido ? totalMxn : num(pkg?.monto_pagado);
  const pendingMxn = Math.max(0, totalMxn - paidMxn);

  const boxCount = getBoxCount(pkg);
  const poboxPerBoxMxn = boxCount > 0 ? poboxServiceMxn / boxCount : poboxServiceMxn;
  const nationalPerBoxMxn = boxCount > 0 ? nationalShippingMxn / boxCount : nationalShippingMxn;

  return {
    poboxServiceMxn,
    nationalShippingMxn,
    gexMxn,
    extraChargesMxn,
    totalMxn,
    paidMxn,
    pendingMxn,
    exchangeRate: tc,
    tarifaNivel: pkg?.pobox_tarifa_nivel != null ? Number(pkg.pobox_tarifa_nivel) : null,
    poboxVentaUsd: num(pkg?.pobox_venta_usd),
    poboxPerBoxMxn,
    nationalPerBoxMxn,
    boxCount,
    isRepack,
  };
}

/**
 * Para el escáner multisucursal:
 *   - Si scaneas la guía MASTER → retorna totales.
 *   - Si scaneas una guía HIJA → retorna costos POR CAJA (split del master).
 *
 * `scannedIsChild` debe pasarse según el contexto del escáner.
 */
export function getScannerBreakdown(masterPkg: any, scannedIsChild: boolean, children?: any[]): CostBreakdown {
  const full = getPackageCostBreakdown(masterPkg, { children });
  if (!scannedIsChild) return full;
  return {
    ...full,
    poboxServiceMxn: full.poboxPerBoxMxn,
    nationalShippingMxn: full.nationalPerBoxMxn,
    totalMxn: full.poboxPerBoxMxn + full.nationalPerBoxMxn + (full.gexMxn / Math.max(1, full.boxCount)),
  };
}

/** Formato MXN consistente: "$5,616.00 MXN" */
export const fmtMXN = (n: number): string =>
  `$${n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN`;
