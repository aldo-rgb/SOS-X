import { Request, Response } from 'express';
import { pool, asegurarColumna } from './db';
import { cobroDhlMxn } from './dhlCosting';
import { isMtyMetroZip } from './mtyMetroController';
import { PoolClient, Pool } from 'pg';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import axios from 'axios';
import { paqueteriaSinFlete } from './fleteNacional';
import { envioYaEtiquetado, noPuedeCambiarTrasEtiqueta, LEYENDA_TICKET } from './cambioDeInstrucciones';
import { esAereoChina, MOTIVO_SIN_POR_COBRAR } from './porCobrarAereo';
import { carrilDe, FUERA_DE_CARRIL } from './carrilDeMostrador';

/**
 * Quien puede poner instrucciones A NOMBRE DE UN CLIENTE.
 *
 * Las dos pantallas de instrucciones le pegan `AND user_id = <quien pide>` a
 * cada UPDATE para que un cliente no toque la guia de otro. La lista de
 * personal que se salta ese candado traia los roles de oficina pero NO al
 * asesor ni al sub-asesor, que son justo quienes usan la pantalla a nombre de
 * su cliente: sus UPDATE no tocaban ninguna fila, asi que la paqueteria, su
 * flete y el total recalculado nunca se escribian —aunque la pantalla ya le
 * hubiera ensenado el precio con flete al asesor—. Y como la orden de pago
 * rearma su total con el flete GUARDADO en la guia, el flete desaparecia del
 * cobro: la guia del TKT-2026-3849 se enseno en $1,437.31 y su orden salio en
 * $961.31, exactamente los $476.00 de la paqueteria.
 *
 * Medido el 25-nov-2026 sobre 20 dias de PO Box: de 210 guias instruidas por
 * un asesor, 165 (79%) se quedaron pidiendo instrucciones y 175 con el total
 * en cero; de las 168 que instruyo el propio cliente, NINGUNA (tarea 1113).
 *
 * Se resuelve por la jerarquia en vez de por lista: personal es todo el que
 * esta por encima del cliente.
 */
/**
 * El flete de Paquete Express de UNA guia, cotizado en el servidor.
 *
 * `assignDeliveryInstructions` ya hace esto ("Ultima milla AUTORITATIVA"):
 * si la pantalla no manda el costo, el servidor cotiza y, si la cotizadora no
 * contesta, cobra el piso de $400 por caja. La asignacion en LOTE no lo tenia,
 * asi que por ahi una guia de Paquete Express podia guardarse con flete en
 * cero —y la orden de pago, que rearma su total con el flete guardado en la
 * guia, no lo cobraba nunca (tarea 1113).
 */
export async function fleteDePqtxDeLaGuia(
    db: { query: (sql: string, params?: any[]) => Promise<any> },
    packageId: number,
    addressId: number | null,
    cajas: number,
    userId: number | null,
): Promise<number> {
    const PISO_POR_CAJA = 400;
    const n = Math.max(1, Number(cajas) || 1);
    try {
        const d = (await db.query(
            `SELECT COALESCE(p.weight, 1) AS peso,
                    COALESCE(p.pkg_length, 30) AS l,
                    COALESCE(p.width_cm, p.pkg_width, 30) AS w,
                    COALESCE(p.height_cm, p.pkg_height, 30) AS h,
                    p.service_type::text AS svc,
                    (p.pkg_length IS NULL
                     AND p.width_cm IS NULL AND p.pkg_width IS NULL
                     AND p.height_cm IS NULL AND p.pkg_height IS NULL) AS sin_dims,
                    (SELECT zip_code FROM addresses WHERE id = $2) AS zip
               FROM packages p WHERE p.id = $1`,
            [packageId, addressId],
        )).rows[0] || {};
        // 🛫 Aereo / TDI: la ultima milla ya va DENTRO del flete aereo, aun a
        // destino foraneo por paqueteria. Cobrar aqui el flete PQTX lo DUPLICA
        // (tarea 1235: una orden AIR_CHN_MX a Culiacan cargaba $476/guia de mas,
        // $2,856 en 6 guias). Para estos servicios el flete al cliente es 0.
        if (['AIR_CHN_MX', 'TDI_EXPRESS', 'TDI_AEREO'].includes(String(d.svc || '').toUpperCase())) return 0;
        // 📦 PIEZA SOBREDIMENSIONADA (tarea 1262): si una pieza es muy grande
        // (algun lado >= 150 cm) o muy pesada (>= 70 kg por pieza), la API de
        // Paquete Express no la dimensiona y cae al piso de $400 aunque el envio
        // real cueste decenas de miles (un huacal de 371x35x43 cm cobraba el
        // piso cuando el envio real sale en decenas de miles). No sellamos ese piso
        // enganoso: se marca la guia "requiere cotizacion manual", se levanta una
        // excepcion de cobro para Gerencia y el flete queda PENDIENTE (0) hasta
        // cotizar a mano.
        {
            const pesoPorPieza = Math.max(0.5, (Number(d.peso) || 1) / n);
            const sobre = clasificaSobredimension(
                d.sin_dims ? 0 : Number(d.l), d.sin_dims ? 0 : Number(d.w),
                d.sin_dims ? 0 : Number(d.h), pesoPorPieza,
            );
            if (sobre.sobre) {
                await marcarGuiaRequiereCotizacion(db, packageId, sobre.motivo);
                console.warn(`[flete PQTX] guia ${packageId} sobredimensionada (${sobre.motivo}): flete pendiente de cotizacion manual`);
                return 0;
            }
        }
        if (!d.zip) return PISO_POR_CAJA * n;
        // Sin dimensiones reales NO cotizamos: el default 30x30x30 mete un peso
        // volumetrico fantasma (~5.4 kg) que, en zonas lejanas, inflaba la tarifa
        // a miles de pesos para una caja de 1 kg (tarea 1222: guias en $3,501
        // cuando debian ser $400). El piso es lo que el negocio honra para una
        // caja sin medir; cuando se capturen las dimensiones reales, se recotiza.
        if (d.sin_dims) return PISO_POR_CAJA * n;
        const { quotePqtxClientPrice } = await import('./paqueteExpressController');
        const q = await quotePqtxClientPrice({
            destZipCode: String(d.zip),
            packageCount: n,
            weight: Math.max(0.5, (Number(d.peso) || 1) / n),
            length: Number(d.l) || 30, width: Number(d.w) || 30, height: Number(d.h) || 30,
            packageId, userId,
        });
        const porCaja = q && q.available && Number(q.pricePerBox) > 0
            ? Number(q.pricePerBox) : PISO_POR_CAJA;
        return Math.round(porCaja * n * 100) / 100;
    } catch (e: any) {
        console.warn(`[flete PQTX] no pude cotizar la guia ${packageId}, cobro el piso:`, e?.message);
        return PISO_POR_CAJA * n;
    }
}

/**
 * PIEZA SOBREDIMENSIONADA (tarea 1262). Umbrales acordados: una pieza cuenta
 * como sobredimensionada si CUALQUIER lado llega a 150 cm O si pesa 70 kg o
 * mas por pieza (lo que se cumpla primero). Es carga de tarima/montacargas que
 * la paqueteria no cobra con el minimo de API; debe cotizarse antes de cobrar.
 */
export const LADO_SOBREDIM_CM = 150;
export const PESO_SOBREDIM_KG = 70;
export function clasificaSobredimension(
    l?: number | null, w?: number | null, h?: number | null, pesoPorPieza?: number | null,
): { sobre: boolean; motivo: string } {
    const maxLado = Math.max(Number(l) || 0, Number(w) || 0, Number(h) || 0);
    const peso = Number(pesoPorPieza) || 0;
    if (maxLado >= LADO_SOBREDIM_CM) return { sobre: true, motivo: `lado ${Math.round(maxLado)} cm (>=${LADO_SOBREDIM_CM} cm)` };
    if (peso >= PESO_SOBREDIM_KG) return { sobre: true, motivo: `${peso.toFixed(1)} kg por pieza (>=${PESO_SOBREDIM_KG} kg)` };
    return { sobre: false, motivo: '' };
}

/**
 * Marca una guia como "requiere cotizacion manual" y levanta una excepcion de
 * cobro (tipo 'pieza_sobredimensionada') que llega al panel de Excepciones de
 * Cobro de Gerencia/Direccion. NO sella flete: el llamador deja el flete en 0
 * (pendiente). Idempotente por order_reference 'SOBREDIM:<tracking>'. No lanza.
 */
export async function marcarGuiaRequiereCotizacion(
    db: { query: (sql: string, params?: any[]) => Promise<any> },
    packageId: number,
    motivo: string,
): Promise<void> {
    try {
        await asegurarColumna('packages', 'requiere_cotizacion_manual', 'BOOLEAN DEFAULT FALSE');
        await asegurarColumna('packages', 'cotizacion_manual_motivo', 'TEXT');
        const r = await db.query(
            `UPDATE packages
                SET requiere_cotizacion_manual = TRUE, cotizacion_manual_motivo = $2
              WHERE id = $1
            RETURNING tracking_internal, service_type::text AS svc, user_id, total_boxes,
                      pkg_length AS l, COALESCE(width_cm, pkg_width) AS w,
                      COALESCE(height_cm, pkg_height) AS h, weight`,
            [packageId, motivo],
        );
        const p = r.rows[0];
        if (!p) return;
        const { ensureCobroExcepcionesTable } = await import('./cobroExcepciones');
        await ensureCobroExcepcionesTable();
        const ref = 'SOBREDIM:' + String(p.tracking_internal || packageId);
        const detalle = {
            motivo,
            dims_cm: { l: p.l, w: p.w, h: p.h },
            peso_kg: p.weight,
            cajas: p.total_boxes,
            nota: 'Cotizar el envio con la paqueteria antes de cobrar; el piso de API no cubre la pieza.',
        };
        await db.query(
            `INSERT INTO cobro_excepciones
               (tipo, order_reference, service_type, client_id, guias, carriers, detalle, order_status, estado)
             VALUES ('pieza_sobredimensionada', $1, $2, $3, 1, 'Paquete Express', $4, 'pendiente_cotizacion', 'abierta')
             ON CONFLICT (order_reference) DO NOTHING`,
            [ref, p.svc, p.user_id || null, JSON.stringify(detalle)],
        );
        console.warn(`📦 [SOBREDIM][1262] guia ${p.tracking_internal} marcada requiere_cotizacion_manual (${motivo})`);
    } catch (e: any) {
        console.warn(`[sobredimension][1262] no pude marcar guia ${packageId}:`, e?.message);
    }
}

/**
 * LOGGING TEMPORAL (tarea 1181). Tras asignar instrucciones, verifica si una guia
 * PO Box con Paquete Express PAGADO quedo con national_shipping_cost en 0 (el flete
 * no se sello). Si pasa, deja un warning identificando la RUTA (`origen`) para cazar
 * cual handler deja el flete sin sellar. Quitar cuando se identifique la causa.
 */
export async function logFleteCeroSiAplica(
    db: { query: (sql: string, params?: any[]) => Promise<any> },
    packageId: number | string,
    origen: string,
): Promise<void> {
    try {
        const r = await db.query(
            `SELECT tracking_internal, national_carrier, is_collect, national_shipping_cost, total_boxes, service_type::text AS svc
               FROM packages WHERE id = $1`,
            [packageId],
        );
        const p = r.rows[0];
        if (!p) return;
        const norm = String(p.national_carrier || '').toLowerCase().replace(/[_\s]+/g, '');
        const esPqtxPagado = norm === 'paqueteexpress' && !p.is_collect;
        if (p.svc === 'POBOX_USA' && esPqtxPagado && !(Number(p.national_shipping_cost) > 0)) {
            console.warn(
                `🩺 [FLETE-CERO][1181] origen=${origen} guia=${p.tracking_internal} ` +
                `national_shipping_cost=${p.national_shipping_cost} cajas=${p.total_boxes} ` +
                `collect=${p.is_collect} — Paquete Express pagado quedo SIN flete sellado`,
            );
            // Persistir para poder revisarlo con SQL (tabla creada al vuelo, temporal).
            try {
                await db.query(`CREATE TABLE IF NOT EXISTS flete_cero_log_1181 (
                    id SERIAL PRIMARY KEY, package_id INTEGER, tracking TEXT, origen TEXT,
                    national_carrier TEXT, national_shipping_cost NUMERIC, total_boxes INTEGER,
                    created_at TIMESTAMP DEFAULT NOW())`);
                await db.query(
                    `INSERT INTO flete_cero_log_1181 (package_id, tracking, origen, national_carrier, national_shipping_cost, total_boxes)
                     VALUES ($1,$2,$3,$4,$5,$6)`,
                    [packageId, p.tracking_internal, origen, p.national_carrier, p.national_shipping_cost, p.total_boxes],
                );
            } catch (e: any) { console.warn('[FLETE-CERO][1181] no se pudo persistir:', e?.message); }
        }
    } catch (e: any) {
        console.warn('[FLETE-CERO][1181] no se pudo verificar:', e?.message);
    }
}

const INSTRUYEN_POR_OTRO = new Set([
    // los que ya estaban
    'admin', 'super_admin', 'superadmin', 'ops_mx', 'ops_usa', 'ops_usa_pobox',
    'branch_manager', 'director', 'warehouse_ops', 'counter_staff',
    // los que faltaban: atienden al cliente y la pantalla es suya
    'advisor', 'sub_advisor', 'customer_service', 'operaciones',
]);

export function puedeInstruirPorOtro(role?: string | null): boolean {
    // Se enumeran a proposito en vez de pedir "nivel por encima del cliente":
    // por nivel entrarian tambien monitoreo —que es un rol de solo mirar—, el
    // contador, el abogado y el repartidor, y ninguno pone instrucciones a
    // nombre de nadie.
    const r = String(role || '').toLowerCase().replace(/[\s-]+/g, '_');
    return INSTRUYEN_POR_OTRO.has(r);
}

// Guía CORTA de Paquete Express (PQTX) para MOSTRAR al cliente: el national_tracking
// se guarda como folio (14) + sufijo de caja/pieza (6) → 'MTY01WE6018254001001'.
// El cliente debe ver solo el folio → 'MTY01WE6018254'. Solo aplica a vistas del
// cliente/rastreo; NO se toca el valor operativo (etiqueta física / repartidor).
/**
 * Dos codigos encimados en un solo campo.
 *
 * El lector mete la guia del courier en el mismo renglon donde ya iba la
 * nuestra, o lee dos veces la misma etiqueta, y el campo termina con las dos
 * pegadas: "US-5700997849MTY01WE6652560001001" o
 * "MTY01WE6804365001001MTY01WE6804365001001". El enlace de rastreo que se arma
 * con eso lleva al cliente a una pagina que no existe (tarea 850, la reporto
 * Juan Segura). Hay 9 guias con la nuestra pegada adelante y 113 con el codigo
 * del courier repetido.
 *
 * Esto NO corrige el dato guardado: corrige lo que se ensena y a donde lleva el
 * enlace, que es lo que el cliente sufre hoy. Lo que impide que entren nuevas
 * es el candado del escaneo, en el servidor.
 *
 * Se recorta solo cuando lo que queda es un codigo de verdad (8 o mas
 * caracteres). Asi la "L" del tipo de tarifa de una guia aerea no se confunde
 * con una guia de courier.
 */
export const limpiarGuiaPegada = (valor?: string | null): string => {
  const t = String(valor || '').trim();
  if (!t) return '';

  // 1. El mismo codigo dos veces, pegado.
  const mitad = Math.floor(t.length / 2);
  if (t.length % 2 === 0 && t.slice(0, mitad) === t.slice(mitad)) return t.slice(0, mitad);

  // 2. Nuestra guia interna pegada adelante.
  const m = t.match(/^(?:US-REPACK-\d+|US-\d{10}(?:-\d{1,4})?|(?:AIR|CN|TDX|LOG)[A-Za-z0-9]*-\d{1,4})(.+)$/i);
  if (m && m[1] && m[1].trim().length >= 8) return m[1].trim();

  return t;
};

export const shortPqtxTracking = (t?: string | null): string | null => {
  if (!t) return t ?? null;
  const limpio = limpiarGuiaPegada(t);
  const m = limpio.match(/^(MTY\d{2}[A-Z]{2}\d{7})\d{6}$/i);
  return m && m[1] ? m[1].toUpperCase() : limpio;
};

// ============ TIPOS ============
type PackageStatus =
    | 'received'
    | 'received_mty'
    | 'in_transit'
    | 'customs'
    | 'ready_pickup'
    | 'out_for_delivery'
    | 'shipped'
    | 'returned_to_warehouse'
    | 'delivered'
    | 'reempacado'
    | 'processing';

export interface BoxItem {
    weight: number;
    length: number;
    width: number;
    height: number;
    trackingCourier?: string;  // Guía del proveedor para multi-guía
}

interface DestinationInfo {
    country: string;
    city: string;
    address: string;
    zip?: string;
    phone?: string;
    contact?: string;
}

interface CreateShipmentBody {
    boxId: string;
    description: string;
    boxes: BoxItem[];
    trackingProvider?: string;
    declaredValue?: number;
    carrier?: string;           // Paquetería de envío (FedEx, UPS, DHL, etc.) - opcional si leaveInWarehouse
    destination?: DestinationInfo; // Destino - opcional si leaveInWarehouse
    notes?: string;
    imageUrl?: string;         // Foto del paquete (base64 o URL)
    warehouseLocation?: string; // Ubicación de bodega (usa_pobox, china_air, etc.)
    leaveInWarehouse?: boolean; // Si true, se deja en bodega sin envío (cliente asignará desde app)
    gex?: {                    // Garantía Extendida GEX
        included: boolean;
        invoiceValueUsd: number;
        exchangeRate: number;
        insuredValueMxn: number;
        costMxn: number;
    };
    skydropxQuote?: {          // Cotización de envío nacional (Skydropx)
        shipmentId?: string;
        rateId?: string;
        provider: string;
        serviceName: string;
        totalPrice: number;
        currency: string;
        deliveryDays?: number;
    };
}

// Lista de paqueterías disponibles
const CARRIERS = ['FedEx', 'UPS', 'DHL', 'Estafeta', 'Redpack', 'Paquetexpress', 'JT Express', 'Otro'] as const;

// ============ GENERADOR DE TRACKING (Prefijo US) ============
const generateTracking = (): string => {
    // US- + 10 dígitos numéricos
    const digits = Date.now().toString().slice(-6) + String(Math.floor(1000 + Math.random() * 9000));
    return `US-${digits}`;
};

// ============ HELPERS ============
const getStatusLabel = (status: string, nationalCarrier?: string | null): string => {
    // Para paquetería EXTERNA (Sendex, Paquete Express, etc.) 'delivered' significa
    // entregado al carrier = "Enviado", no entregado al cliente final (eso lo hace
    // la paquetería). Las entregas locales/EntregaX sí muestran "Entregado".
    if (status === 'delivered' && nationalCarrier) {
        const c = String(nationalCarrier).toLowerCase();
        const isExternal = !!c && !(c.includes('local') || c.includes('entregax') || c.includes('pickup') || c.includes('bodega'));
        if (isExternal) return '📮 Enviado';
    }
    const labels: Record<string, string> = {
        received: '📦 En Bodega',
        received_mty: '📦 Recibido en CEDIS MTY',
        in_transit: '🚚 En Tránsito',
        customs: '🛃 En Aduana',
        ready_pickup: '✅ Listo para Recoger',
        out_for_delivery: '🛣️ En Ruta',
        returned_to_warehouse: '↩️ Devuelto a Bodega',
        delivered: '🎉 Entregado',
        shipped: '📮 Enviado a destino',
        reempacado: '📦 Reempacado',
        processing: '📋 Procesando'
    };
    return labels[status] || status;
};

const formatDimensions = (length?: number, width?: number, height?: number): string | null => {
    if (length && width && height) {
        return `${length} × ${width} × ${height} cm`;
    }
    return null;
};

const calculateVolume = (length?: number, width?: number, height?: number): number | null => {
    if (length && width && height) {
        return Math.round((length * width * height) / 1000 * 100) / 100;
    }
    return null;
};

// ============ CALCULAR COSTO PO BOX USA ============
// COSTO INTERNO (lo que nos cuesta): Fórmula de pie³
// PRECIO VENTA (lo que cobra al cliente): Según tarifas pobox_tarifas_volumen
interface POBoxCostResult {
    totalMxn: number;              // Precio venta + GEX (lo que paga cliente)
    cbm: number;
    poboxServiceCost: number;      // COSTO INTERNO en MXN
    poboxCostUsd: number;          // COSTO INTERNO en USD
    registeredExchangeRate: number; // TC usado al momento del registro
    gexInsuranceCost: number;      // 5% valor asegurado
    gexFixedCost: number;          // Cargo fijo GEX
    gexTotalCost: number;          // Total GEX
    declaredValueMxn: number;      // Valor declarado en MXN
    precioVentaUsd?: number;       // PRECIO VENTA USD (según tarifa)
    precioVentaMxn?: number;       // PRECIO VENTA MXN (según tarifa)
    nivelTarifa?: number;          // Nivel de tarifa aplicado (1, 2, 3)
    cantidadCajas?: number;        // Número de cajas
    desglosePorCaja?: { cbm: number; costoUsd: number; nivel: number; costoInternoUsd: number; costoInternoMxn: number }[];  // Desglose por caja
    tcFinal?: number;              // TC usado (para hijas multi-pieza)
}

export const calculatePOBoxCost = async (
    client: PoolClient | Pool,
    boxes: BoxItem[],
    gexData?: { included: boolean; costMxn?: number; insuranceCost?: number; fixedCost?: number; declaredValueMxn?: number },
    clientUserId?: number | null
): Promise<POBoxCostResult> => {
    try {
        // 1. Obtener configuración de costeo PO Box (COSTO INTERNO)
        const configResult = await client.query(
            'SELECT * FROM pobox_costing_config WHERE is_active = TRUE LIMIT 1'
        );
        const config = configResult.rows[0] || {
            dimensional_divisor: 10780,
            base_rate: 75,
            min_cost: 10
        };
        
        // 2. Obtener TC CON SOBREPRECIO (tipo_cambio_final = tc_api + sobreprecio)
        const tcResult = await client.query(
            "SELECT tipo_cambio_final, ultimo_tc_api, sobreprecio FROM exchange_rate_config WHERE servicio = 'pobox_usa' AND estado = TRUE LIMIT 1"
        );
        const tcFinal = parseFloat(tcResult.rows[0]?.tipo_cambio_final) || 17.65;

        // 3. Obtener tarifas de venta al cliente (pobox_tarifas_volumen)
        const tarifasResult = await client.query(
            'SELECT * FROM pobox_tarifas_volumen WHERE estado = TRUE ORDER BY nivel'
        );
        const tarifas = tarifasResult.rows;

        // 3b. 🎯 TARIFA PREFERENCIAL POR CLIENTE: si este cliente tiene precios
        // especiales configurados por nivel (pobox_client_tarifas), sobrescribimos
        // el costo/tipo de cobro del nivel correspondiente. Los rangos de CBM
        // (cbm_min/cbm_max) se mantienen de la tarifa global. Si algún nivel no
        // está personalizado, ese cliente paga el precio global para ese nivel.
        if (clientUserId) {
            try {
                const ovRes = await client.query(
                    'SELECT nivel, costo, tipo_cobro, moneda FROM pobox_client_tarifas WHERE client_user_id = $1 AND estado = TRUE',
                    [clientUserId]
                );
                if (ovRes.rows.length > 0) {
                    const porNivel = new Map<number, any>(ovRes.rows.map((r: any) => [Number(r.nivel), r]));
                    for (const t of tarifas) {
                        const o = porNivel.get(Number(t.nivel));
                        if (o) {
                            t.costo = o.costo;
                            t.tipo_cobro = o.tipo_cobro || t.tipo_cobro;
                            if (o.moneda) t.moneda = o.moneda;
                        }
                    }
                }
            } catch (ovErr) {
                // Si la tabla aún no existe en este entorno, se ignora y se usa la tarifa global.
                console.warn('[calculatePOBoxCost] No se pudieron aplicar tarifas por cliente:', (ovErr as any)?.message);
            }
        }

        // 4. 🎯 CALCULAR PRECIO POR CAJA INDIVIDUAL (no CBM combinado)
        let totalCostUsd = 0;
        let totalCbm = 0;
        let totalVentaUsd = 0;
        let nivelPredominante = 1;
        const desglosePorCaja: { cbm: number; costoUsd: number; nivel: number; costoInternoUsd: number; costoInternoMxn: number }[] = [];
        const costosInternosUsdPorCaja: number[] = [];
        
        for (const box of boxes) {
            const length_cm = box.length || 0;
            const width_cm = box.width || 0;
            const height_cm = box.height || 0;
            
            // CBM de esta caja individual
            const boxCbm = (length_cm * width_cm * height_cm) / 1000000;
            totalCbm += boxCbm;
            
            // CBM mínimo cobrable por caja
            let cbmParaTarifa = boxCbm;
            if (cbmParaTarifa < 0.010) cbmParaTarifa = 0.010;
            
            // PRECIO DE VENTA para esta caja individual
            let boxVentaUsd = 0;
            let boxNivel = 1;

            // Buscar el nivel cuyo rango contiene al CBM. Si los rangos de
            // pobox_tarifas_volumen quedaron con huecos (p.ej. N3 hasta 0.0990
            // y N4 desde 0.1000, dejando muerto 0.0990–0.1000), un CBM que caiga
            // en el hueco NO hace match y la venta se quedaría en $0 — es decir,
            // la guía se generaría gratis. Por eso el no-match se resuelve
            // explícitamente contra el nivel inmediato superior y se loguea.
            let tarifaAplicada: any = tarifas.find((t: any) => {
                const cbmMin = parseFloat(t.cbm_min) || 0;
                // Rango semiabierto [min, max): el cbm_max de un nivel es el
                // cbm_min del siguiente, así no quedan huecos entre niveles.
                const cbmMax = t.cbm_max ? parseFloat(t.cbm_max) : Infinity;
                return cbmParaTarifa >= cbmMin && cbmParaTarifa < cbmMax;
            });

            if (!tarifaAplicada && tarifas.length > 0) {
                // Hueco en el tabulador: cobrar el nivel inmediato superior
                // (el de menor cbm_min por encima del CBM). Si el CBM quedó por
                // encima de todos los rangos, usar el último nivel.
                const superiores = tarifas
                    .filter((t: any) => (parseFloat(t.cbm_min) || 0) > cbmParaTarifa)
                    .sort((a: any, b: any) => (parseFloat(a.cbm_min) || 0) - (parseFloat(b.cbm_min) || 0));
                tarifaAplicada = superiores[0] || tarifas[tarifas.length - 1];
                console.error(
                    `🚨 [calculatePOBoxCost] HUECO EN TABULADOR: CBM ${cbmParaTarifa.toFixed(5)} no cae en ningún ` +
                    `rango de pobox_tarifas_volumen. Se aplica Nivel ${tarifaAplicada.nivel} ($${tarifaAplicada.costo}) ` +
                    `por fallback. Revisar cbm_min/cbm_max — los rangos deben ser contiguos.`
                );
            }

            if (tarifaAplicada) {
                boxNivel = tarifaAplicada.nivel;
                if (tarifaAplicada.tipo_cobro === 'fijo') {
                    boxVentaUsd = parseFloat(tarifaAplicada.costo);
                } else {
                    // Por unidad (m³)
                    boxVentaUsd = cbmParaTarifa * parseFloat(tarifaAplicada.costo);

                    // Protección: no cobrar menos que el nivel anterior.
                    //
                    // El piso es lo MÁXIMO que ese nivel llegaría a cobrar, no su
                    // `costo` a secas: en un nivel 'por_unidad' ese número es un
                    // precio POR m³, no un total, y usarlo como piso dispara el
                    // cobro. Le pasó a S2730, que tiene el N3 personalizado en
                    // $650/m³: una caja de 0.1525 m³ debía costar 0.1525 × $750
                    // = $114.37 y se le cobraron $650 —$11,147.50 MXN—, casi seis
                    // veces de más (TKT-2026-2347). Solo se salvó porque ninguna
                    // de las tres guías afectadas se había pagado.
                    const nivelAnterior = tarifas.find((t: any) => t.nivel === tarifaAplicada.nivel - 1);
                    if (nivelAnterior) {
                        const pisoAnterior = nivelAnterior.tipo_cobro === 'fijo'
                            ? parseFloat(nivelAnterior.costo)
                            : (nivelAnterior.cbm_max
                                ? parseFloat(nivelAnterior.cbm_max) * parseFloat(nivelAnterior.costo)
                                : parseFloat(nivelAnterior.costo));
                        if (boxVentaUsd < pisoAnterior) {
                            boxVentaUsd = pisoAnterior;
                            console.warn(
                                `[calculatePOBoxCost] Caja de CBM ${cbmParaTarifa.toFixed(5)} (N${tarifaAplicada.nivel}) ` +
                                `sube al piso del nivel anterior: $${pisoAnterior.toFixed(2)} USD.`
                            );
                        }
                    }
                }
            } else {
                console.error(
                    `🚨 [calculatePOBoxCost] Sin tarifas de venta activas en pobox_tarifas_volumen. ` +
                    `La caja de CBM ${cbmParaTarifa.toFixed(5)} quedaría en $0.`
                );
            }

            totalVentaUsd += boxVentaUsd;
            if (boxNivel > nivelPredominante) nivelPredominante = boxNivel;
            
            // COSTO INTERNO (para cálculo de margen) por caja
            const length_pulg = length_cm / 2.54;
            const width_pulg = width_cm / 2.54;
            const height_pulg = height_cm / 2.54;
            const volumePulg = length_pulg * width_pulg * height_pulg;
            const pie3 = volumePulg / parseFloat(config.dimensional_divisor);
            const boxCostUsd = pie3 * parseFloat(config.base_rate);
            totalCostUsd += boxCostUsd;
            costosInternosUsdPorCaja.push(boxCostUsd);
            
            desglosePorCaja.push({
                cbm: boxCbm,
                costoUsd: boxVentaUsd,
                nivel: boxNivel,
                costoInternoUsd: boxCostUsd,
                costoInternoMxn: 0 // se llena después con tcFinal
            });
        }

        // 5. COSTO INTERNO: Convertir a MXN
        let poboxServiceCost = totalCostUsd * tcFinal;
        const minCost = parseFloat(config.min_cost) || 10;
        if (poboxServiceCost < minCost) {
            poboxServiceCost = minCost;
            totalCostUsd = minCost / tcFinal;
        }
        // Llenar costo interno MXN por caja con el tcFinal
        desglosePorCaja.forEach((d) => { d.costoInternoMxn = d.costoInternoUsd * tcFinal; });

        // 6. Precio de venta total en MXN
        const precioVentaMxn = totalVentaUsd * tcFinal;
        
        // 7. Extraer desglose de GEX
        const gexInsuranceCost = gexData?.insuranceCost || 0;
        const gexFixedCost = gexData?.fixedCost || 0;
        const gexTotalCost = gexData?.costMxn || 0;
        const declaredValueMxn = gexData?.declaredValueMxn || 0;
        
        // 8. Total a cobrar al cliente = Precio Venta + GEX
        const totalMxn = precioVentaMxn + gexTotalCost;

        console.log(`💰 PO Box: ${boxes.length} cajas, CBM total=${totalCbm.toFixed(4)}`);
        if (boxes.length > 1) {
            console.log(`   📦 DESGLOSE POR CAJA:`);
            desglosePorCaja.forEach((d, i) => console.log(`      Caja ${i+1}: CBM=${d.cbm.toFixed(4)}, USD=$${d.costoUsd.toFixed(2)} (Nivel ${d.nivel})`));
        }
        console.log(`   COSTO interno: USD=$${totalCostUsd.toFixed(2)} × TC ${tcFinal} = $${poboxServiceCost.toFixed(2)} MXN`);
        console.log(`   VENTA cliente: USD=$${totalVentaUsd.toFixed(2)} × TC ${tcFinal} = $${precioVentaMxn.toFixed(2)} MXN`);
        console.log(`   GEX=$${gexTotalCost.toFixed(2)}, Total=$${totalMxn.toFixed(2)}`);

        return { 
            totalMxn,  // Precio de venta + GEX
            cbm: totalCbm,
            poboxServiceCost,  // Costo interno
            poboxCostUsd: totalCostUsd,  // Costo interno USD
            registeredExchangeRate: tcFinal,
            gexInsuranceCost,
            gexFixedCost,
            gexTotalCost,
            declaredValueMxn,
            // Campos para mostrar en app
            precioVentaUsd: totalVentaUsd,  // SUMA de todas las cajas
            precioVentaMxn,
            nivelTarifa: nivelPredominante,  // Nivel más alto aplicado
            // Nuevo: desglose para la app
            cantidadCajas: boxes.length,
            desglosePorCaja,
            tcFinal
        };
    } catch (error) {
        console.error('Error calculando costo PO Box:', error);
        return { totalMxn: 0, cbm: 0, poboxServiceCost: 0, poboxCostUsd: 0, registeredExchangeRate: 0, gexInsuranceCost: 0, gexFixedCost: 0, gexTotalCost: 0, declaredValueMxn: 0 };
    }
};

// ============ CREAR ENVÍO (MASTER + HIJAS) ============
export const createShipment = async (req: Request, res: Response): Promise<void> => {
    console.log('📦 [createShipment] Iniciando...');
    console.log('📦 [createShipment] Body:', JSON.stringify(req.body, null, 2).substring(0, 500));
    
    const client = await pool.connect();
    
    try {
        const { boxId, description, boxes, trackingProvider, declaredValue, carrier, destination, notes, imageUrl, warehouseLocation, leaveInWarehouse, gex, skydropxQuote }: CreateShipmentBody = req.body;

        // 🛡️ GEX - Determinar si incluye garantía
        const hasGex = gex?.included || false;
        
        // 🚚 Costo de envío nacional (se calcula con PQTX si auto-asignado)
        let nationalShippingCost = skydropxQuote?.totalPrice || 0;

        // Determinar service_type basado en warehouseLocation
        const getServiceType = (location?: string): string => {
            const serviceMap: Record<string, string> = {
                'usa_pobox': 'POBOX_USA',
                'china_air': 'AIR_CHN_MX',
                'china_sea': 'SEA_CHN_MX',
                'mx_cedis': 'AA_DHL',
                'mx_national': 'NATIONAL',
            };
            return serviceMap[location || ''] || 'AIR_CHN_MX';
        };
        const serviceType = getServiceType(warehouseLocation);
        const wLocation = warehouseLocation || 'china_air';

        // boxId ya no es obligatorio - se puede crear sin cliente
        // Descripción ya no es obligatoria
        if (!boxes || boxes.length === 0) {
            res.status(400).json({ error: 'Debe agregar al menos una caja' });
            return;
        }
        // Carrier y destination solo requeridos si NO se deja en bodega
        if (!leaveInWarehouse) {
            if (!carrier) {
                res.status(400).json({ error: 'Selecciona la paquetería de envío' });
                return;
            }
            if (!destination || !destination.country || !destination.city || !destination.address) {
                res.status(400).json({ error: 'La dirección de destino es requerida (país, ciudad, dirección)' });
                return;
            }
        }

        for (let i = 0; i < boxes.length; i++) {
            const box = boxes[i] as BoxItem;
            if (!box || !box.weight || box.weight <= 0) {
                res.status(400).json({ error: `Caja ${i + 1}: El peso es requerido` });
                return;
            }
            if (!box.length || !box.width || !box.height) {
                res.status(400).json({ error: `Caja ${i + 1}: Las dimensiones son requeridas` });
                return;
            }
        }

        // Buscar usuario solo si se proporciona boxId
        let user: { id: number | null; full_name: string; email: string; box_id: string; is_verified: boolean; verification_status: string } | null = null;
        
        if (boxId && boxId.trim()) {
            const userQuery = await client.query(
                'SELECT id, full_name, email, box_id, is_verified, verification_status FROM users WHERE UPPER(box_id) = $1',
                [(boxId as string).toUpperCase()]
            );

            if (userQuery.rows.length === 0) {
                // Fallback: buscar en legacy_clients
                const legacyQuery = await client.query(
                    'SELECT id, full_name, box_id FROM legacy_clients WHERE UPPER(box_id) = $1',
                    [(boxId as string).toUpperCase()]
                );

                if (legacyQuery.rows.length === 0) {
                    res.status(404).json({ 
                        error: 'Box ID no encontrado',
                        message: `No existe cliente con casillero ${boxId}.`
                    });
                    return;
                }

                // Cliente legacy encontrado — usar datos parciales (sin user.id real)
                const legacy = legacyQuery.rows[0];
                user = {
                    id: null,
                    full_name: legacy.full_name,
                    email: '',
                    box_id: legacy.box_id,
                    is_verified: false,
                    verification_status: 'legacy',
                };
                console.log(`📦 [createShipment] Cliente legacy encontrado: ${legacy.full_name} (${legacy.box_id})`);
            } else {
                user = userQuery.rows[0];
            }

            // ⚠️ NOTA: La verificación de cliente se aplicará más adelante en el flujo (al enviar/cobrar)
            // Por ahora permitimos recibir paquetes aunque el cliente no esté verificado
            // Solo logueamos el estado para tracking
            if (user && !user.is_verified) {
                console.log(`⚠️ Cliente ${user.box_id} no verificado (status: ${user.verification_status || 'not_started'}) - Permitiendo recepción de paquete`);
            }
        }
        const masterTracking = generateTracking();
        const totalBoxes = boxes.length;
        const totalWeight = boxes.reduce((sum, box) => sum + box.weight, 0);
        const totalVolume = boxes.reduce((sum, box) => sum + (calculateVolume(box.length, box.width, box.height) || 0), 0);

        // 📦 Valores seguros para cuando se deja en bodega (leaveInWarehouse)
        const safeCarrier = leaveInWarehouse ? 'BODEGA' : (carrier || 'Sin asignar');
        const safeDestination: DestinationInfo = leaveInWarehouse ? {
            country: 'México',
            city: 'En Bodega',
            address: 'Pendiente de asignar'
        } : destination!;

        // 🚚 Determinar si es envío con paquetería de última milla (auto-consolidar)
        const lastMileCarriers = ['FedEx', 'UPS', 'DHL', 'Estafeta', 'Redpack', 'Paquetexpress', 'JT Express', 'Otro'];
        const isLastMileShipment = !leaveInWarehouse && lastMileCarriers.includes(carrier || '');

        // 📦 Verificar si cliente tiene dirección asignada para USA (auto-procesar)
        let hasDefaultUsaAddress = false;
        let defaultAddressId: number | null = null;
        let autoAssignedCarrier: string | null = null;

        // 🚚 ¿El operador seleccionó explícitamente una tarifa en el wizard?
        // Si sí, RESPETAR su elección (carrier + costo nacional) y NO auto-cotizar con PQTX
        // aunque el cliente tenga paquete_express configurado en su dirección.
        const operatorSelectedRate = !!skydropxQuote && skydropxQuote.rateId != null;

        if (user && serviceType === 'POBOX_USA') {
            const addressCheck = await client.query(
                `SELECT id, carrier_config, zip_code FROM addresses 
                 WHERE user_id = $1 
                 AND default_for_service IS NOT NULL 
                 AND (default_for_service ILIKE '%po_box%' OR default_for_service ILIKE '%usa%' OR default_for_service ILIKE '%all%')
                 LIMIT 1`,
                [user.id]
            );
            if (addressCheck.rows.length > 0) {
                hasDefaultUsaAddress = true;
                defaultAddressId = addressCheck.rows[0].id;
                
                // 🚚 Extraer paquetería asignada de carrier_config
                // Solo usar como "auto-asignada" si el operador NO eligió explícitamente algo distinto
                const carrierConfig = addressCheck.rows[0].carrier_config;
                if (carrierConfig && !operatorSelectedRate) {
                    const CARRIER_NAMES: Record<string, string> = {
                        'entregax_local': 'EntregaX Local',
                        'paquete_express': 'Paquete Express',
                    };
                    const SERVICE_CONFIG_KEY: Record<string, string> = {
                        'POBOX_USA': 'usa_pobox', 'AIR': 'air', 'MARITIME': 'maritime', 'CHINA_AIR': 'air',
                    };
                    // La paqueteria de PO Box vive bajo la llave 'usa_pobox' (228
                    // direcciones); unas viejas la tienen bajo 'usa' (56). Antes se
                    // leia solo 'usa', asi que la mayoria no tomaba su paqueteria y
                    // caia al local gratis en MTY (tarea 1236). Se lee la llave
                    // correcta con respaldo a la vieja.
                    const configKey = SERVICE_CONFIG_KEY[serviceType] || 'usa_pobox';
                    const carrierId = carrierConfig[configKey] ?? carrierConfig['usa'];
                    if (carrierId) {
                        autoAssignedCarrier = CARRIER_NAMES[carrierId] || carrierId;
                    }
                }
                
                console.log(`📦 Cliente ${user.box_id} tiene dirección USA asignada (ID: ${defaultAddressId}, Carrier: ${autoAssignedCarrier}) - auto-asignando instrucciones`);
                
                // 🚚 AUTO-COTIZAR con Paquete Express si la paquetería asignada es paquete_express
                // PERO: si el operador ya seleccionó una tarifa en el wizard (skydropxQuote),
                // respetar su elección y NO sobrescribir el costo nacional.
                if (!operatorSelectedRate && carrierConfig && (carrierConfig['usa_pobox'] === 'paquete_express' || carrierConfig['usa'] === 'paquete_express' || autoAssignedCarrier === 'Paquete Express')) {
                    const destZip = addressCheck.rows[0].zip_code;
                    if (destZip) {
                        try {
                            const PQTX_BASE_URL = process.env.PQTX_BASE_URL || 'https://qaglp.paquetexpress.com.mx';
                            const PQTX_QUOTE_USER = process.env.PQTX_QUOTE_USER || 'WSQURBANWOD';
                            const PQTX_QUOTE_PASSWORD = process.env.PQTX_QUOTE_PASSWORD || '1234';
                            const PQTX_QUOTE_TOKEN = process.env.PQTX_QUOTE_TOKEN || '4DB7391907B749C5E063350AA8C0215D';
                            // 64860 estaba MAL: el CP de CEDIS Monterrey es 64410,
                            // como consta en su direccion registrada (Jacaranda 112,
                            // Col Del Prado). Con dos numeros distintos en dos
                            // archivos, el sistema cotizaba diferente segun por donde
                            // entrara el calculo. Ahora sale del remitente de la
                            // sucursal, igual que la guia.
                            const { sucursalDelOperador: sucOpQ, remitenteDeSucursal: remSucQ } = await import('./pqtxSucursal');
                            const sucCotiza = await sucOpQ((req as any).user?.userId || (req as any).user?.id || null);
                            const PQTX_ORIGIN_ZIP = (await remSucQ(sucCotiza)).zip;

                            // Construir paquetes para cotización
                            const shipments = boxes.map((box: BoxItem, idx: number) => ({
                                sequence: idx + 1,
                                quantity: 1,
                                shpCode: '2',
                                weight: box.weight || 1,
                                longShip: box.length || 30,
                                widthShip: box.width || 30,
                                highShip: box.height || 30,
                            }));

                            const quoteUrl = `${PQTX_BASE_URL}/WsQuotePaquetexpress/api/apiQuoter/v2/getQuotation`;
                            const quoteBody = {
                                header: {
                                    security: { user: PQTX_QUOTE_USER, password: PQTX_QUOTE_PASSWORD, type: 1, token: PQTX_QUOTE_TOKEN },
                                    device: { appName: 'EntregaX', type: 'Web', ip: '', idDevice: '' },
                                    target: { module: 'QUOTER', version: '1.0', service: 'quoter', uri: 'quotes', event: 'R' },
                                    output: 'JSON',
                                    language: null,
                                },
                                body: {
                                    request: {
                                        data: {
                                            clientAddrOrig: { zipCode: PQTX_ORIGIN_ZIP, colonyName: 'CENTRO' },
                                            clientAddrDest: { zipCode: destZip, colonyName: 'CENTRO' },
                                            services: { dlvyType: '1', ackType: 'N', totlDeclVlue: 1000, invType: 'A', radType: '1' },
                                            otherServices: { otherServices: [] },
                                            shipmentDetail: { shipments },
                                            quoteServices: ['ALL'],
                                        },
                                        objectDTO: null,
                                    },
                                    response: null,
                                },
                            };

                            console.log(`🚚 [PQTX-AUTO] Cotizando envío: origen=${PQTX_ORIGIN_ZIP}, destino=${destZip}, cajas=${boxes.length}`);
                            const pqtxResponse = await axios.post(quoteUrl, quoteBody, {
                                headers: { 'Content-Type': 'application/json' },
                                timeout: 20000,
                            });

                            const respBody = pqtxResponse.data?.body?.response;
                            const quotations = respBody?.data?.quotations;

                            if (respBody?.success && Array.isArray(quotations) && quotations.length > 0) {
                                // Tomar la cotización más económica
                                const cheapest = quotations.reduce((min: any, q: any) => {
                                    const qTotal = parseFloat(q.amount?.totalAmnt || q.totalAmnt || q.totalAmount || q.total || '0');
                                    const mTotal = parseFloat(min.amount?.totalAmnt || min.totalAmnt || min.totalAmount || min.total || '0');
                                    return qTotal < mTotal ? q : min;
                                }, quotations[0]);

                                const pqtxTotal = parseFloat(cheapest.amount?.totalAmnt || cheapest.totalAmnt || cheapest.totalAmount || cheapest.total || '0');
                                const packageCount = boxes.length;
                                const pqtxPerBox = packageCount > 1 ? pqtxTotal / packageCount : pqtxTotal;

                                // REGLA DE UTILIDAD:
                                // - Si cotización por caja < $300 → cobrar $400 por caja
                                // - Si cotización por caja >= $300 → agregar $100 por caja
                                let pricePerBox: number;
                                let rule: string;
                                if (pqtxPerBox < 300) {
                                    pricePerBox = 400;
                                    rule = 'min_400_per_box';
                                } else {
                                    pricePerBox = Math.round(pqtxPerBox + 100);
                                    rule = 'plus_100_per_box';
                                }

                                nationalShippingCost = pricePerBox * packageCount;
                                console.log(`🚚 [PQTX-AUTO] Cotización: PQTX=$${pqtxTotal}, perBox=$${pqtxPerBox}, clientPerBox=$${pricePerBox}, clientTotal=$${nationalShippingCost}, rule=${rule}`);
                            } else {
                                // Sin cotización disponible → fallback $400 por caja
                                nationalShippingCost = 400 * boxes.length;
                                console.log(`🚚 [PQTX-AUTO] Sin cotización PQTX, usando fallback: $${nationalShippingCost} ($400 x ${boxes.length} cajas)`);
                            }
                        } catch (pqtxError: any) {
                            // Error en API → fallback $400 por caja
                            nationalShippingCost = 400 * boxes.length;
                            console.error(`🚚 [PQTX-AUTO] Error cotización: ${pqtxError.message}, usando fallback: $${nationalShippingCost}`);
                        }
                    } else {
                        // Sin CP destino → fallback $400 por caja
                        nationalShippingCost = 400 * boxes.length;
                        console.log(`🚚 [PQTX-AUTO] Sin CP destino, usando fallback: $${nationalShippingCost}`);
                    }
                }
            }
        }

        // Si tiene carrier última milla O tiene dirección USA asignada, auto-procesar
        // Si leaveInWarehouse, NO auto-procesar (queda en received para que cliente asigne)
        // Si no hay usuario, queda en 'received' para asignar después
        //
        // ⚠️ IMPORTANTE: aunque el cliente tenga dirección e instrucciones por defecto
        // guardadas, el paquete debe permanecer en "Recibido en bodega" (received)
        // hasta que un operador imprima la guía / despache. Saltar a "processing"
        // automáticamente confunde al cliente porque muestra "Procesando - Guía impresa"
        // sin que se haya impreso nada todavía. Por eso hasDefaultUsaAddress YA NO
        // dispara el auto-procesado; solo lo hace isLastMileShipment (se eligió un
        // carrier de última milla explícito al registrar la recepción).
        const shouldAutoProcess = user && !leaveInWarehouse && isLastMileShipment;
        const initialStatus = shouldAutoProcess ? 'processing' : 'received';

        // 💰 Calcular costo para PO Box USA con desglose
        let costResult: POBoxCostResult = { 
            totalMxn: 0, cbm: 0, poboxServiceCost: 0, poboxCostUsd: 0, registeredExchangeRate: 0,
            gexInsuranceCost: 0, gexFixedCost: 0, gexTotalCost: 0, declaredValueMxn: 0 
        };
        
        if (serviceType === 'POBOX_USA') {
            // Calcular desglose de GEX: costMxn = 5% * insuredValueMxn + 625
            // Entonces: insuranceCost = costMxn - 625, fixedCost = 625
            const GEX_FIXED = 625;
            const gexTotalCost = gex?.included ? (gex.costMxn || 0) : 0;
            const gexInsuranceCost = gex?.included ? Math.max(0, gexTotalCost - GEX_FIXED) : 0;
            const gexFixedCost = gex?.included ? GEX_FIXED : 0;
            const declaredValueMxn = gex?.insuredValueMxn || 0;
            
            // Preparar datos de GEX con desglose
            const gexData = gex?.included ? {
                included: true,
                costMxn: gexTotalCost,
                insuranceCost: gexInsuranceCost,
                fixedCost: gexFixedCost,
                declaredValueMxn: declaredValueMxn
            } : undefined;
            
            costResult = await calculatePOBoxCost(client, boxes as BoxItem[], gexData, user?.id || null);
        }

        await client.query('BEGIN');

        // � El consolidation_id se asigna SOLO cuando se crea la salida, no al recibir
        // Los paquetes en 'processing' están listos para salida pero sin consolidación aún
        let consolidationId: number | null = null;

        // 🚚 Carrier nacional efectivo: prioridad a la elección explícita del operador
        // (skydropxQuote.provider / carrier del wizard) sobre el auto-asignado de carrier_config.
        const operatorChosenCarrier = operatorSelectedRate
            ? (skydropxQuote?.provider || carrier || null)
            : null;
        const effectiveNationalCarrier = operatorChosenCarrier || autoAssignedCarrier;

        let masterPackage;
        const childPackages = [];
        const allLabels = [];

        if (totalBoxes === 1) {
            const box = boxes[0] as BoxItem;
            // Calcular totales incluyendo envío nacional
            const totalCostMxn = costResult.totalMxn + nationalShippingCost;
            const result = await client.query(
                `INSERT INTO packages 
                 (user_id, box_id, tracking_internal, tracking_provider, description, weight, 
                  pkg_length, pkg_width, pkg_height, declared_value, notes, status,
                  is_master, box_number, total_boxes, carrier,
                  destination_country, destination_city, destination_address, destination_zip, destination_phone, destination_contact, image_url,
                  service_type, warehouse_location, has_gex, consolidation_id,
                  assigned_cost_mxn, single_cbm, saldo_pendiente, long_cm, width_cm, height_cm,
                  pobox_service_cost, gex_insurance_cost, gex_fixed_cost, gex_total_cost, declared_value_mxn,
                  registered_exchange_rate, pobox_cost_usd, pobox_tarifa_nivel, pobox_venta_usd, national_shipping_cost,
                  assigned_address_id, needs_instructions, national_carrier,
                  pobox_provider_cost_mxn, pobox_provider_cost_usd)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, false, 1, 1, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24,
                         $25, $26, $25, $7, $8, $9, $27, $28, $29, $30, $31, $32, $33, $34, $35, $36,
                         $37, $38, $39, $40, $41) 
                 RETURNING *`,
                [user?.id || null, user?.box_id || null, masterTracking, box.trackingCourier || trackingProvider || null, description, box.weight, 
                 box.length, box.width, box.height, declaredValue || null, notes || null, initialStatus,
                 safeCarrier, safeDestination.country, safeDestination.city, safeDestination.address, 
                 safeDestination.zip || null, safeDestination.phone || null, safeDestination.contact || null, imageUrl || null,
                 serviceType, wLocation, hasGex, consolidationId,
                 totalCostMxn, costResult.cbm,
                 // pobox_service_cost = PRECIO VENTA MXN = venta_usd × tc
                 (costResult.precioVentaUsd || 0) * (costResult.registeredExchangeRate || 0),
                 costResult.gexInsuranceCost, costResult.gexFixedCost, costResult.gexTotalCost, costResult.declaredValueMxn,
                 costResult.registeredExchangeRate, costResult.poboxCostUsd, costResult.nivelTarifa || null, costResult.precioVentaUsd || null, nationalShippingCost,
                 defaultAddressId, defaultAddressId ? false : true, effectiveNationalCarrier,
                 // pobox_provider_cost_mxn / _usd = COSTO INTERNO
                 costResult.poboxServiceCost, costResult.poboxCostUsd]
            );
            masterPackage = result.rows[0];
            
            allLabels.push({
                boxNumber: 1, totalBoxes: 1, tracking: masterTracking, labelCode: masterTracking,
                isMaster: false, weight: box.weight,
                dimensions: formatDimensions(box.length, box.width, box.height),
                clientName: user?.full_name || 'SIN CLIENTE', clientBoxId: user?.box_id || 'PENDIENTE', description,
                carrier: safeCarrier, destination: `${safeDestination.city}, ${safeDestination.country}`,
                destinationCity: safeDestination.city, destinationCountry: safeDestination.country,
                receivedAt: new Date().toISOString()
            });
        } else {
            // 🟦 MULTI-PIEZA: el master se guarda con costos en 0.
            // Cada caja hija lleva su propio costo individual (desglosePorCaja[i]).
            // Esto evita doble cobro y permite que el reporte de pagos a proveedor
            // sume correctamente caja por caja.
            const totalCostMxn = costResult.totalMxn + nationalShippingCost;
            const masterResult = await client.query(
                `INSERT INTO packages 
                 (user_id, box_id, tracking_internal, tracking_provider, description, weight, 
                  declared_value, notes, status, is_master, box_number, total_boxes, carrier,
                  destination_country, destination_city, destination_address, destination_zip, destination_phone, destination_contact, image_url,
                  service_type, warehouse_location, has_gex, consolidation_id,
                  assigned_cost_mxn, single_cbm, saldo_pendiente,
                  pobox_service_cost, gex_insurance_cost, gex_fixed_cost, gex_total_cost, declared_value_mxn,
                  registered_exchange_rate, pobox_cost_usd, pobox_tarifa_nivel, pobox_venta_usd, national_shipping_cost,
                  assigned_address_id, needs_instructions, national_carrier)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, 0, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22,
                         $23, $24, $23, 0, $25, $26, $27, $28, $29, 0, NULL, 0, $30, $31, $32, $33)
                 RETURNING *`,
                [user?.id || null, user?.box_id || null, masterTracking, trackingProvider || null, description, totalWeight, 
                 declaredValue || null, notes || null, initialStatus, totalBoxes, safeCarrier,
                 safeDestination.country, safeDestination.city, safeDestination.address,
                 safeDestination.zip || null, safeDestination.phone || null, safeDestination.contact || null, imageUrl || null,
                 serviceType, wLocation, hasGex, consolidationId,
                 totalCostMxn, costResult.cbm,
                 costResult.gexInsuranceCost, costResult.gexFixedCost, costResult.gexTotalCost, costResult.declaredValueMxn,
                 costResult.registeredExchangeRate, nationalShippingCost,
                 defaultAddressId, defaultAddressId ? false : true, effectiveNationalCarrier]
            );
            masterPackage = masterResult.rows[0];

            allLabels.push({
                boxNumber: 0, totalBoxes, tracking: masterTracking, labelCode: masterTracking,
                isMaster: true, weight: totalWeight, volume: Math.round(totalVolume * 100) / 100,
                dimensions: `${totalBoxes} bultos`,
                clientName: user?.full_name || 'SIN CLIENTE', clientBoxId: user?.box_id || 'PENDIENTE', description,
                carrier: safeCarrier, destination: `${safeDestination.city}, ${safeDestination.country}`,
                destinationCity: safeDestination.city, destinationCountry: safeDestination.country,
                receivedAt: new Date().toISOString()
            });

            for (let i = 0; i < boxes.length; i++) {
                const box = boxes[i] as BoxItem;
                const boxNumber = i + 1;
                const childTracking = `${masterTracking}-${String(boxNumber).padStart(4, '0')}`;
                // 💰 Costo individual de esta caja (calculado en calculatePOBoxCost)
                const desglose = costResult.desglosePorCaja?.[i];
                const childPoboxCostUsd = desglose?.costoInternoUsd || 0;
                const childPoboxCostMxn = desglose?.costoInternoMxn || 0;
                const childPoboxVentaUsd = desglose?.costoUsd || 0;
                const childNivelTarifa = desglose?.nivel || null;
                const childTcFinal = costResult.tcFinal || costResult.registeredExchangeRate || 0;

                const childResult = await client.query(
                    `INSERT INTO packages 
                     (user_id, box_id, tracking_internal, tracking_provider, description, weight, 
                      pkg_length, pkg_width, pkg_height, status,
                      is_master, master_id, box_number, total_boxes, carrier,
                      destination_country, destination_city, destination_address,
                      service_type, warehouse_location, consolidation_id,
                      pobox_service_cost, pobox_cost_usd, pobox_tarifa_nivel, pobox_venta_usd, registered_exchange_rate,
                      pobox_provider_cost_mxn, pobox_provider_cost_usd)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, false, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
                             $21, $22, $23, $24, $25, $26, $27) 
                     RETURNING *`,
                    [user?.id || null, user?.box_id || null, childTracking, box.trackingCourier || trackingProvider || null, description, box.weight, 
                     box.length, box.width, box.height, initialStatus, masterPackage.id, boxNumber, totalBoxes,
                     safeCarrier, safeDestination.country, safeDestination.city, safeDestination.address,
                     serviceType, wLocation, consolidationId,
                     // pobox_service_cost = VENTA MXN = venta_usd × tc
                     (childPoboxVentaUsd || 0) * (childTcFinal || 0),
                     childPoboxCostUsd, childNivelTarifa, childPoboxVentaUsd, childTcFinal,
                     // pobox_provider_cost_mxn / _usd = COSTO INTERNO
                     childPoboxCostMxn, childPoboxCostUsd]
                );
                childPackages.push(childResult.rows[0]);

                allLabels.push({
                    boxNumber, totalBoxes, tracking: childTracking, labelCode: childTracking,
                    masterTracking, isMaster: false, weight: box.weight,
                    dimensions: formatDimensions(box.length, box.width, box.height),
                    volume: calculateVolume(box.length, box.width, box.height),
                    clientName: user?.full_name || 'SIN CLIENTE', clientBoxId: user?.box_id || 'PENDIENTE', description,
                    carrier: safeCarrier, destination: `${safeDestination.city}, ${safeDestination.country}`,
                    destinationCity: safeDestination.city, destinationCountry: safeDestination.country,
                    receivedAt: new Date().toISOString()
                });
            }
        }

        await client.query('COMMIT');

        res.status(201).json({
            message: shouldAutoProcess 
                ? `📦 Paquete registrado y procesando automáticamente`
                : (totalBoxes > 1 ? `📦 Envío con ${totalBoxes} bultos registrado` : '📦 Paquete registrado'),
            autoProcessed: shouldAutoProcess,
            shipment: {
                master: {
                    id: masterPackage.id, tracking: masterPackage.tracking_internal,
                    isMaster: totalBoxes > 1, totalBoxes,
                    totalWeight: Math.round(totalWeight * 100) / 100,
                    totalVolume: Math.round(totalVolume * 100) / 100,
                    trackingProvider: trackingProvider || null,
                    declaredValue: declaredValue || null,
                    carrier: safeCarrier,
                    destination: {
                        country: safeDestination.country,
                        city: safeDestination.city,
                        address: safeDestination.address,
                        zip: safeDestination.zip || null,
                        phone: safeDestination.phone || null,
                        contact: safeDestination.contact || null
                    },
                    status: initialStatus, statusLabel: getStatusLabel(initialStatus as 'received' | 'in_transit'),
                    consolidationId: consolidationId,
                    receivedAt: masterPackage.received_at
                },
                children: childPackages.map((child, idx) => ({
                    id: child.id, tracking: child.tracking_internal, boxNumber: idx + 1,
                    weight: parseFloat(child.weight),
                    dimensions: formatDimensions(parseFloat(child.pkg_length), parseFloat(child.pkg_width), parseFloat(child.pkg_height))
                })),
                labels: allLabels
            },
            client: user ? { id: user.id, name: user.full_name, email: user.email, boxId: user.box_id } : null
        });

        // Notificar al CLIENTE cuando llega su paquete (respetando preferencias)
        if (user?.id) {
            const serviceLabels: Record<string, string> = { POBOX_USA: 'PO Box USA', AIR_CHN_MX: 'Aéreo China', SEA_CHN_MX: 'Marítimo China', AA_DHL: 'DHL' };
            const serviceLabel = serviceLabels[serviceType] || serviceType;
            const serviceKey = serviceType === 'POBOX_USA' ? 'notif_pobox'
                : serviceType === 'AIR_CHN_MX' ? 'notif_air'
                : serviceType === 'SEA_CHN_MX' ? 'notif_maritime'
                : serviceType === 'AA_DHL' ? 'notif_dhl'
                : 'notif_push';
            const weightStr = totalWeight > 0 ? ` · ${Math.round(totalWeight * 100) / 100} kg` : '';

            pool.query(
                `SELECT notif_push, notif_whatsapp, ${serviceKey} AS notif_service, phone, phone_verified, whatsapp_verified FROM users WHERE id = $1`,
                [user.id]
            ).then(async (prefRow: any) => {
                const prefs = prefRow.rows[0] || {};
                const wantPush = prefs.notif_push !== false;
                const wantService = prefs.notif_service !== false;
                // Acepta phone_verified (app) o whatsapp_verified (web) — cualquiera habilita WA
                const wantWhatsapp = prefs.notif_whatsapp !== false && (prefs.phone_verified === true || prefs.whatsapp_verified === true);

                const notifTitle = `📦 Paquete recibido · ${serviceLabel}`;
                const notifBody = `Tu paquete ${masterTracking}${weightStr} llegó a la bodega.`;
                const notifData = { screen: 'Home', tracking: masterTracking };

                // Siempre crear notificación in-app
                const { createCustomNotification } = await import('./notificationController');
                await createCustomNotification(user.id!, notifTitle, notifBody, 'info', 'package', notifData);

                // Push FCM según preferencias
                if (wantPush && wantService) {
                    const { sendPushToUsers } = await import('./pushService');
                    await sendPushToUsers([user.id!], { title: notifTitle, body: notifBody, data: notifData, notificationType: 'package_received' });
                }

                // WhatsApp según preferencias (requiere template aprobado en Meta)
                if (wantWhatsapp && wantService && prefs.phone) {
                    const { sendPackageArrival } = await import('./whatsappService').catch(() => ({ sendPackageArrival: undefined })) as any;
                    if (typeof sendPackageArrival === 'function') {
                        await sendPackageArrival(prefs.phone, user.full_name, masterTracking, serviceLabel).catch(() => {});
                    }
                }
            }).catch((e: any) => console.warn('[notif] client notify failed:', e?.message));
        }

        // Notificar a asesores cuando se da de alta una guía sin cliente
        if (!user) {
            const weightStr = totalWeight > 0 ? ` · ${Math.round(totalWeight * 100) / 100} kg` : '';
            const carrierStr = safeCarrier ? ` · ${safeCarrier}` : '';
            const serviceLabels: Record<string, string> = { POBOX_USA: 'PO Box USA', AIR_CHN_MX: 'Aéreo China', SEA_CHN_MX: 'Marítimo China', AA_DHL: 'DHL' };
            const serviceLabel = serviceLabels[serviceType] || serviceType;
            const notifTitle = `📦 Guía sin identificar · ${serviceLabel}`;
            const notifBody = `${masterTracking}${carrierStr}${weightStr} — Sin cliente asignado`;
            const notifData = { screen: 'AdvisorPackages', filter: 'unidentified', tracking: masterTracking };

            // Insertar en tabla notifications para el centro de notificaciones
            pool.query(
                `SELECT id FROM users WHERE role IN ('asesor','sub_advisor','advisor')`
            ).then(async (r: any) => {
                const { createCustomNotification } = await import('./notificationController');
                await Promise.all(r.rows.map((row: any) =>
                    createCustomNotification(row.id, notifTitle, notifBody, 'info', 'search', notifData)
                ));
            }).catch(() => {});

            // Push FCM
            import('./pushService').then(({ sendPushToRole }) => {
                sendPushToRole(['asesor', 'sub_advisor', 'advisor'], {
                    title: notifTitle, body: notifBody, data: notifData,
                }).catch(() => {});
            }).catch(() => {});
        }

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error al crear envío:', error);
        res.status(500).json({ error: 'Error al registrar el envío' });
    } finally {
        client.release();
    }
};

// ============ LISTAR PAQUETES ============
export const getPackages = async (req: Request, res: Response): Promise<void> => {
    console.log('📦 getPackages llamado');
    try {
        const { status, boxId, limit = 50, sinCliente } = req.query;

        // Solo mostrar paquetes POBOX USA - usar LEFT JOIN para incluir paquetes sin cliente y legacy
        // status_date: fecha en que el paquete entró en su estado ACTUAL (desde
        // package_history). Sirve para que el filtro "Día recibido" del
        // inventario web refleje la recepción real en el almacén actual (p.ej.
        // CEDIS MTY) y no la fecha del primer received_at (Hidalgo), que en
        // `packages.received_at` queda fija por el COALESCE del flujo de
        // recepción en MTY.
        let query = `
            SELECT p.*, u.id as user_id, u.full_name, u.email, u.box_id as user_box_id,
                   lc.full_name as legacy_name, lc.box_id as legacy_box_id,
                   du.full_name as driver_full_name,
                   v.economic_number as vehicle_economic_number,
                   v.license_plates as vehicle_license_plates,
                   (
                       SELECT MAX(ph.created_at)
                         FROM package_history ph
                        WHERE ph.package_id = p.id
                          AND ph.status::text = p.status::text
                   ) AS status_date,
                   (SELECT COUNT(*) FROM packages c WHERE c.master_id = p.id) AS real_children_count,
                   -- Guía(s) de paquetería del INBOUND (tracking_provider). En un
                   -- multipieza la guía vive en cada caja hija, no en el master, así
                   -- que su fila salía sin guía. Se juntan las de las hijas para que
                   -- el master muestre la paquetería igual que una guía de 1 caja
                   -- (tarea 1212).
                   CASE WHEN p.is_master = true AND NULLIF(p.tracking_provider,'') IS NULL THEN (
                     SELECT string_agg(cp.tracking_provider, ', ' ORDER BY cp.box_number)
                       FROM packages cp WHERE cp.master_id = p.id AND NULLIF(cp.tracking_provider,'') IS NOT NULL
                   ) ELSE NULL END AS children_provider_guides,
                   CASE
                     WHEN p.image_url IS NOT NULL THEN p.image_url
                     WHEN p.is_master = true AND (SELECT COUNT(*) FROM packages c WHERE c.master_id = p.id) > 0
                          AND (SELECT COUNT(*) = COUNT(c2.image_url) FROM packages c2 WHERE c2.master_id = p.id)
                     THEN (SELECT image_url FROM packages c3 WHERE c3.master_id = p.id ORDER BY box_number ASC LIMIT 1)
                     ELSE NULL
                   END AS effective_image_url
            FROM packages p
            LEFT JOIN users u ON p.user_id = u.id
            LEFT JOIN legacy_clients lc ON p.user_id IS NULL AND UPPER(p.box_id) = UPPER(lc.box_id)
            LEFT JOIN users du ON p.assigned_driver_id = du.id
            LEFT JOIN vehicles v ON p.loaded_vehicle_id = v.id
            WHERE (p.is_master = true OR p.master_id IS NULL)
            AND (p.service_type = 'POBOX_USA' OR p.service_type = 'air' OR (p.service_type IS NULL AND p.tracking_internal LIKE 'US-%'))
            -- 🩹 Anti-duplicado: si el tracking termina en "-NNNN" se trata
            -- de una CAJA HIJA. Tres casos posibles:
            --  (a) Existe el master base con el tracking sin sufijo → ese ya
            --      se muestra; ocultamos TODAS las hijas.
            --  (b) No hay master base pero hay múltiples hermanas con el
            --      mismo prefijo (bug legacy donde cada caja se registró
            --      como master independiente con sufijo -NNNN). Mostramos
            --      solo UNA representante (la de menor id).
            --  (c) Es un tracking suelto que solo casualmente termina en
            --      -NNNN (sin hermanos ni master) → se muestra normal.
            AND (
              p.tracking_internal !~ '-[0-9]{4}$'
              OR (
                NOT EXISTS (
                  SELECT 1 FROM packages pm
                   WHERE pm.tracking_internal = regexp_replace(p.tracking_internal, '-[0-9]{4}$', '')
                     AND pm.id <> p.id
                )
                AND p.id = (
                  SELECT MIN(ps.id) FROM packages ps
                   WHERE regexp_replace(ps.tracking_internal, '-[0-9]{4}$', '')
                       = regexp_replace(p.tracking_internal, '-[0-9]{4}$', '')
                     AND ps.tracking_internal ~ '-[0-9]{4}$'
                )
              )
            )
        `;
        const params: (string | number)[] = [];

        if (status) {
            params.push(status as string);
            query += ` AND p.status = $${params.length}`;
        }
        if (boxId) {
            params.push((boxId as string).toUpperCase());
            query += ` AND u.box_id = $${params.length}`;
        }
        // Filtrar solo paquetes sin cliente
        if (sinCliente === 'true') {
            query += ` AND p.user_id IS NULL`;
        }

        params.push(Number(limit));
        query += ` ORDER BY p.created_at DESC LIMIT $${params.length}`;

        console.log('📦 Ejecutando query...');
        const result = await pool.query(query, params);
        console.log('📦 Query completada, filas:', result.rows.length);

        const { signS3UrlIfNeeded } = await import('./s3Service');
        const packages = await Promise.all(result.rows.map(async pkg => ({
            id: pkg.id, tracking: pkg.tracking_internal, trackingProvider: pkg.tracking_provider || pkg.children_provider_guides || null,
            description: pkg.description,
            weight: pkg.weight ? parseFloat(pkg.weight) : null,
            dimensions: pkg.is_master ? null : {
                length: pkg.pkg_length ? parseFloat(pkg.pkg_length) : null,
                width: pkg.pkg_width ? parseFloat(pkg.pkg_width) : null,
                height: pkg.pkg_height ? parseFloat(pkg.pkg_height) : null,
                formatted: formatDimensions(parseFloat(pkg.pkg_length), parseFloat(pkg.pkg_width), parseFloat(pkg.pkg_height))
            },
            isMaster: pkg.is_master,
            totalBoxes: parseInt(pkg.real_children_count) > 0 ? parseInt(pkg.real_children_count) : (pkg.total_boxes || 1),
            declaredValue: pkg.declared_value ? parseFloat(pkg.declared_value) : null,
            status: pkg.status, statusLabel: getStatusLabel(pkg.status, pkg.national_carrier),
            imageUrl: await signS3UrlIfNeeded(pkg.effective_image_url || pkg.image_url || null),
            receivedAt: pkg.received_at, deliveredAt: pkg.delivered_at,
            // Fecha en la que el paquete entró en su estado actual (recepción
            // en Hidalgo, en MTY, salida a ruta, etc.). Cae a received_at /
            // created_at si no hay historial todavía.
            statusDate: pkg.status_date || pkg.received_at || pkg.created_at,
            consolidationId: pkg.consolidation_id,
            supplierId: pkg.supplier_id,
            hasInstructions: !!pkg.assigned_address_id,
            driverName: pkg.driver_full_name || null,
            vehicleNumber: pkg.vehicle_economic_number || null,
            vehiclePlates: pkg.vehicle_license_plates || null,
            client: pkg.user_id
                ? { id: pkg.user_id, name: pkg.full_name || 'Sin nombre', email: pkg.email || '', boxId: pkg.user_box_id || 'N/A' }
                : pkg.legacy_name
                    ? { id: 0, name: pkg.legacy_name, email: '', boxId: pkg.legacy_box_id || pkg.box_id || 'N/A', isLegacy: true }
                    : { id: 0, name: pkg.box_id ? `Casillero ${pkg.box_id}` : 'Sin Cliente', email: '', boxId: pkg.box_id || 'N/A' }
        })));

        res.json({ success: true, total: packages.length, packages });
    } catch (error: any) {
        console.error('❌ Error en getPackages:', error?.message || error);
        console.error('Stack:', error?.stack);
        res.status(500).json({ error: 'Error al consultar paquetes', details: error?.message });
    }
};

// ============ GUÍAS HIJAS DE UNA GUÍA MASTER ============
// GET /api/packages/:id/children — devuelve las cajas (guías hijas) de un master
// para poder ver/cambiar su estado individualmente desde el inventario.
export const getPackageChildren = async (req: Request, res: Response): Promise<void> => {
    try {
        const masterId = Number(req.params.id);
        if (!Number.isFinite(masterId) || masterId <= 0) {
            res.status(400).json({ error: 'id inválido' });
            return;
        }
        const result = await pool.query(`
            SELECT p.id, p.tracking_internal, p.tracking_provider, p.description, p.weight,
                   p.pkg_length, p.pkg_width, p.pkg_height, p.box_number, p.status,
                   p.national_carrier, p.received_at, p.delivered_at, p.created_at,
                   (SELECT MAX(ph.created_at) FROM package_history ph
                     WHERE ph.package_id = p.id AND ph.status::text = p.status::text) AS status_date
              FROM packages p
             WHERE p.master_id = $1
             ORDER BY p.box_number ASC NULLS LAST, p.id ASC
        `, [masterId]);

        const children = result.rows.map((pkg: any) => ({
            id: pkg.id,
            tracking: pkg.tracking_internal,
            trackingProvider: pkg.tracking_provider,
            description: pkg.description,
            boxNumber: pkg.box_number,
            weight: pkg.weight ? parseFloat(pkg.weight) : null,
            dimensions: {
                length: pkg.pkg_length ? parseFloat(pkg.pkg_length) : null,
                width: pkg.pkg_width ? parseFloat(pkg.pkg_width) : null,
                height: pkg.pkg_height ? parseFloat(pkg.pkg_height) : null,
            },
            status: pkg.status,
            statusLabel: getStatusLabel(pkg.status, pkg.national_carrier),
            receivedAt: pkg.received_at,
            deliveredAt: pkg.delivered_at,
            statusDate: pkg.status_date || pkg.received_at || pkg.created_at,
        }));

        res.json({ success: true, children });
    } catch (error: any) {
        console.error('❌ Error en getPackageChildren:', error?.message || error);
        res.status(500).json({ error: 'Error al obtener guías hijas', details: error?.message });
    }
};

// ============ LISTAR PAQUETES POBOX SIN CLIENTE ASIGNADO ============
// GET /api/packages/unassigned
// Devuelve paquetes POBOX_USA que no tienen user_id válido vinculado.
// Incluye días desde que se recibió en bodega (Hidalgo TX).
export const getUnassignedPackages = async (_req: Request, res: Response): Promise<void> => {
    try {
        const query = `
            SELECT
                p.id,
                p.tracking_internal,
                p.tracking_provider,
                p.origin_carrier,
                p.description,
                p.weight,
                p.pkg_length, p.pkg_width, p.pkg_height,
                p.status,
                p.box_id,
                p.received_at,
                p.created_at,
                COALESCE(p.received_at, p.created_at) AS arrival_date,
                EXTRACT(DAY FROM (NOW() - COALESCE(p.received_at, p.created_at))) AS days_in_warehouse,
                -- Cuántos bultos trae. En un master el conteo vive en dos lados y
                -- no siempre coinciden: total_boxes es lo que se capturó al recibir
                -- y las hijas son las cajas que de verdad existen. Se toma el mayor
                -- para no reportar de menos.
                p.is_master,
                GREATEST(
                    COALESCE(p.total_boxes, 1),
                    (SELECT COUNT(*) FROM packages h WHERE h.master_id = p.id)
                ) AS bultos,
                lc.full_name AS legacy_name,
                lc.box_id AS legacy_box_id
            FROM packages p
            LEFT JOIN legacy_clients lc
                ON p.user_id IS NULL AND p.box_id IS NOT NULL AND UPPER(p.box_id) = UPPER(lc.box_id)
            WHERE p.user_id IS NULL
                AND (p.box_id IS NULL OR p.box_id = '')
                AND (p.is_master = true OR p.master_id IS NULL)
                AND (
                    p.service_type = 'POBOX_USA'
                    OR p.service_type = 'air'
                    OR p.service_type = 'tdi_express'
                    OR p.air_source = 'tdi_express'
                    OR (p.service_type IS NULL AND p.tracking_internal LIKE 'US-%')
                )
                AND p.status NOT IN ('delivered', 'lost', 'returned_to_warehouse')
            ORDER BY arrival_date DESC
        `;
        const result = await pool.query(query);

        const packages = result.rows.map((pkg) => ({
            id: pkg.id,
            tracking: pkg.tracking_internal,
            trackingProvider: pkg.tracking_provider,
            originCarrier: pkg.origin_carrier,
            description: pkg.description,
            weight: pkg.weight ? parseFloat(pkg.weight) : null,
            dimensions: {
                length: pkg.pkg_length ? parseFloat(pkg.pkg_length) : null,
                width: pkg.pkg_width ? parseFloat(pkg.pkg_width) : null,
                height: pkg.pkg_height ? parseFloat(pkg.pkg_height) : null,
            },
            status: pkg.status,
            statusLabel: getStatusLabel(pkg.status, pkg.national_carrier),
            arrivalDate: pkg.arrival_date,
            daysInWarehouse: Number(pkg.days_in_warehouse) || 0,
            isMaster: pkg.is_master === true,
            bultos: Number(pkg.bultos) || 1,
            currentBoxId: pkg.box_id,
            legacyMatch: pkg.legacy_name
                ? { name: pkg.legacy_name, boxId: pkg.legacy_box_id }
                : null,
        }));

        res.json({ success: true, total: packages.length, packages });
    } catch (error: any) {
        console.error('❌ Error en getUnassignedPackages:', error?.message || error);
        res.status(500).json({ error: 'Error al consultar paquetes sin cliente', details: error?.message });
    }
};

// ============ BÚSQUEDA LIBRE DE CLIENTES (users + legacy_clients) ============
// GET /api/packages/search-clients?q=...
// Busca por nombre, email o casillero en users y legacy_clients.
export const searchClients = async (req: Request, res: Response): Promise<void> => {
    try {
        const q = String(req.query.q || '').trim();
        if (!q || q.length < 2) {
            res.json({ success: true, results: [] });
            return;
        }
        const pattern = `%${q}%`;
        const upperQ = q.toUpperCase();

        const usersRes = await pool.query(
            `SELECT id, full_name, email, box_id, phone
             FROM users
             WHERE UPPER(box_id) = $2
                OR full_name ILIKE $1
                OR email ILIKE $1
                OR phone ILIKE $1
             ORDER BY (UPPER(box_id) = $2) DESC, full_name ASC
             LIMIT 20`,
            [pattern, upperQ]
        );
        const legacyRes = await pool.query(
            `SELECT id, full_name, box_id
             FROM legacy_clients
             WHERE UPPER(box_id) = $2
                OR full_name ILIKE $1
             ORDER BY (UPPER(box_id) = $2) DESC, full_name ASC
             LIMIT 20`,
            [pattern, upperQ]
        );

        const results = [
            ...usersRes.rows.map((r) => ({
                source: 'users' as const,
                id: r.id,
                fullName: r.full_name,
                email: r.email || null,
                boxId: r.box_id,
                phone: r.phone || null,
            })),
            ...legacyRes.rows.map((r) => ({
                source: 'legacy' as const,
                id: r.id,
                fullName: r.full_name,
                email: null,
                boxId: r.box_id,
                phone: null,
            })),
        ];

        res.json({ success: true, results });
    } catch (error: any) {
        console.error('❌ Error en searchClients:', error?.message || error);
        res.status(500).json({ error: 'Error al buscar clientes', details: error?.message });
    }
};

// ============ OBTENER ENVÍO POR TRACKING ============
export const getShipmentByTracking = async (req: Request, res: Response): Promise<void> => {
    try {
        const tracking = req.params.tracking as string;
        if (!tracking) { res.status(400).json({ error: 'Tracking requerido' }); return; }

        let trackingUpper = tracking.toUpperCase().trim();
        let trackingCompact = trackingUpper.replace(/[^A-Z0-9]/g, '');

        // 🔎 Si el input es una REFERENCIA DE PAGO (RO-/PP-/CTZ:...), resolverla a la
        // guía (master) para que el rastreo muestre los detalles completos de las guías.
        // Guardamos TODAS las guías de la referencia: una referencia puede agrupar
        // varias guías independientes (no un master con hijas), y el rastreo debe
        // mostrarlas todas, no solo una.
        let refPackageIds: number[] = [];
        // Metadatos de la ORDEN buscada (si el input fue una referencia RO-/PP-).
        // Permite avisar en el rastreo cuando esa orden está cancelada/expirada.
        let searchedOrder: any = null;
        try {
            const refKey = trackingUpper.replace(/^CTZ:\s*/i, '').trim();
            const refRes = await pool.query(
                `SELECT package_ids AS ids, payment_reference, status, amount::text AS amount, created_at, payment_method, 'pobox' AS src
                   FROM pobox_payments WHERE UPPER(payment_reference) = $1
                 UNION ALL
                 SELECT package_uids AS ids, payment_reference, status, NULL::text AS amount, created_at, NULL::text AS payment_method, 'advisor' AS src
                   FROM advisor_payment_orders WHERE UPPER(payment_reference) = $1
                 ORDER BY created_at DESC
                 LIMIT 1`,
                [refKey]
            );
            if (refRes.rows[0]) {
                const orow = refRes.rows[0];
                const ost = String(orow.status || '').toLowerCase();
                searchedOrder = {
                    referencia: orow.payment_reference,
                    status: orow.status,
                    cancelada: ost === 'cancelled' || ost === 'expired',
                    monto: orow.amount != null ? parseFloat(orow.amount) : null,
                    created_at: orow.created_at,
                    payment_method: orow.payment_method || null,
                };
            }
            // 🧾 CARGO EXTRA (CEX-): su orden no referencia guías —package_ids va
            // vacío— porque nace de un costo real sobre una guía YA pagada. Sin
            // esto, rastrear un CEX no encontraba nada. La guía y el motivo
            // viven en la bitácora de ajustes.
            if (searchedOrder && /^CEX-/i.test(String(searchedOrder.referencia || ''))) {
                try {
                    const aj = await pool.query(
                        `SELECT guia_tracking, servicio, monto::text AS monto, concepto, fecha_registro, guia_id
                           FROM guias_ajustes_financieros
                          WHERE UPPER(payment_reference) = $1 AND activo = TRUE
                          ORDER BY id DESC LIMIT 1`,
                        [String(searchedOrder.referencia).toUpperCase()]
                    );
                    const a = aj.rows[0];
                    if (a) {
                        searchedOrder.cargoExtra = {
                            guia: a.guia_tracking,
                            servicio: a.servicio,
                            monto: a.monto != null ? parseFloat(a.monto) : null,
                            concepto: a.concepto,
                            fecha: a.fecha_registro,
                            // Un cargo extra SIEMPRE lo genera el sistema a partir de
                            // un costo ya registrado; nadie lo captura a mano.
                            automatico: true,
                        };
                        // Se rastrea la guía a la que pertenece, para que además del
                        // cargo se vea el envío completo.
                        if (a.guia_tracking) {
                            trackingUpper = String(a.guia_tracking).toUpperCase();
                            trackingCompact = trackingUpper.replace(/[^A-Z0-9]/g, '');
                        }
                    }
                } catch (e: any) { console.warn('[track] CEX:', e?.message); }
            }

            if (refRes.rows[0]?.ids) {
                const orow0 = refRes.rows[0];
                const rawIds = typeof orow0.ids === 'string' ? JSON.parse(orow0.ids) : orow0.ids;
                const ids = (Array.isArray(rawIds) ? rawIds : [])
                    .map((x: any) => parseInt(String(x).replace(/^[A-Za-z]+-/, ''), 10))
                    .filter((n: number) => Number.isFinite(n));
                if (ids.length > 0) {
                    refPackageIds = ids;
                    // 🔧 COLISIÓN DE ID: en una orden DHL, package_ids apunta a
                    // dhl_shipments, pero esos ids COLISIONAN con ids de la tabla
                    // packages (aéreo/PO Box). Resolver siempre contra packages
                    // devolvía una guía AÉREA equivocada al rastrear la orden. El
                    // service_type autoritativo vive en openpay_webhook_logs
                    // (por payment_reference / transaction_id).
                    let isDhlRef = false;
                    try {
                        const svc = await pool.query(
                            `SELECT service_type FROM openpay_webhook_logs
                              WHERE transaction_id = $1 AND service_type IS NOT NULL
                              ORDER BY id DESC LIMIT 1`,
                            [orow0.payment_reference]
                        );
                        isDhlRef = String(svc.rows[0]?.service_type || '').toUpperCase() === 'AA_DHL';
                    } catch { /* si falla, seguimos como packages */ }

                    let resolved: string | null = null;
                    if (isDhlRef) {
                        // Guía DHL: tomar su inbound/secondary_tracking desde dhl_shipments.
                        // Así el query principal (packages) no la encuentra y cae al
                        // fallback DHL que la renderiza correctamente.
                        const dr = await pool.query(
                            `SELECT COALESCE(inbound_tracking, secondary_tracking) AS tk
                               FROM dhl_shipments WHERE id = ANY($1::int[])
                               ORDER BY id ASC LIMIT 1`,
                            [ids]
                        );
                        resolved = dr.rows[0]?.tk || null;
                    }
                    if (!resolved) {
                        const tr = await pool.query(
                            `SELECT tracking_internal FROM packages
                             WHERE id = ANY($1::int[])
                             ORDER BY (master_id IS NULL) DESC, COALESCE(is_master, FALSE) DESC, id ASC
                             LIMIT 1`,
                            [ids]
                        );
                        resolved = tr.rows[0]?.tracking_internal || null;
                    }
                    if (resolved) {
                        trackingUpper = String(resolved).toUpperCase().trim();
                        trackingCompact = trackingUpper.replace(/[^A-Z0-9]/g, '');
                    }
                }
            }
        } catch { /* si falla, seguimos con el tracking tal cual */ }

        const cityCodeFor = (city?: string | null, state?: string | null): string | null => {
            const c = (city || '').toLowerCase();
            const s = (state || '').toLowerCase();
            if (!c && !s) return null;
            if (s.includes('nuevo le') || /monterrey|guadalupe|san pedro|san nicol|apodaca|santa catarina|garc[ií]a|escobedo|ju[aá]rez/.test(c)) return 'MTY';
            if (s.includes('ciudad de m') || s === 'cdmx' || /ciudad de m[eé]xico|cdmx|m[eé]xico d\.?f\.?/.test(c)) return 'CDMX';
            if (s.includes('jalisco') || /guadalajara|zapopan|tlaquepaque|tonal[aá]/.test(c)) return 'GDL';
            if (/quer[eé]taro/.test(c) || /quer[eé]taro/.test(s)) return 'QRO';
            if (/puebla/.test(c)) return 'PUE';
            if (/le[oó]n/.test(c)) return 'LEO';
            if (/tijuana/.test(c)) return 'TIJ';
            if (/canc[uú]n/.test(c)) return 'CUN';
            if (/m[eé]rida/.test(c)) return 'MID';
            const clean = (city || state || '').replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '').toUpperCase();
            return clean.slice(0, 3) || null;
        };

        const result = await pool.query(`
            SELECT p.*, u.full_name, u.email, u.box_id as user_box_id,
                   u.is_verified AS user_is_verified,
                   u.verification_status AS user_verification_status,
                   lc.full_name as legacy_name, lc.box_id as legacy_box_id,
                   adv.id as advisor_id, adv.full_name as advisor_name,
                   iu.full_name as instr_by_name, iu.role as instr_by_role,
                   a.alias as addr_alias, a.recipient_name as addr_recipient, a.street as addr_street,
                   a.exterior_number as addr_ext, a.interior_number as addr_int,
                   a.neighborhood as addr_neighborhood, a.city as addr_city,
                   a.state as addr_state, a.zip_code as addr_zip,
                   a.phone as addr_phone, a.reference as addr_reference,
                   a.carrier_config as addr_carrier_config,
                   a.is_ocurre as addr_is_ocurre,
                   p.national_delivery_zip,
                   br.id as branch_id_val, br.code as branch_code, br.name as branch_name,
                   (COALESCE(p.missing_on_arrival, FALSE) OR EXISTS(
                       SELECT 1 FROM packages mp
                        WHERE mp.id = p.master_id
                          AND COALESCE(mp.missing_on_arrival, FALSE) = TRUE
                   )) AS missing_on_arrival_eff,
                   (COALESCE(p.is_lost, FALSE) OR EXISTS(
                       SELECT 1 FROM packages mp
                        WHERE mp.id = p.master_id
                          AND COALESCE(mp.is_lost, FALSE) = TRUE
                   )) AS is_lost_eff
            ,du.full_name AS driver_full_name,
             v.economic_number AS vehicle_economic_number,
             v.license_plates AS vehicle_license_plates
            FROM packages p
            LEFT JOIN users u ON p.user_id = u.id
            LEFT JOIN users adv ON adv.id = COALESCE(u.advisor_id, u.referred_by_id)
            LEFT JOIN users iu ON p.instructions_assigned_by_id = iu.id
            LEFT JOIN legacy_clients lc ON p.user_id IS NULL AND UPPER(p.box_id) = UPPER(lc.box_id)
            LEFT JOIN addresses a ON p.assigned_address_id = a.id
            LEFT JOIN branches br ON p.current_branch_id = br.id
            LEFT JOIN users du ON p.assigned_driver_id = du.id
            LEFT JOIN vehicles v ON p.loaded_vehicle_id = v.id
            WHERE UPPER(COALESCE(p.tracking_internal, '')) = $1
               OR UPPER(COALESCE(p.tracking_provider, '')) = $1
               OR UPPER(COALESCE(p.child_no, '')) = $1
               OR UPPER(COALESCE(p.international_tracking, '')) = $1
               OR REGEXP_REPLACE(UPPER(COALESCE(p.tracking_internal, '')), '[^A-Z0-9]', '', 'g') = $2
               OR REGEXP_REPLACE(UPPER(COALESCE(p.tracking_provider, '')), '[^A-Z0-9]', '', 'g') = $2
               OR REGEXP_REPLACE(UPPER(COALESCE(p.child_no, '')), '[^A-Z0-9]', '', 'g') = $2
               OR REGEXP_REPLACE(UPPER(COALESCE(p.international_tracking, '')), '[^A-Z0-9]', '', 'g') = $2
            ORDER BY
              CASE WHEN UPPER(COALESCE(p.tracking_internal, '')) = $1 THEN 0
                   WHEN UPPER(COALESCE(p.child_no, '')) = $1 THEN 1
                   WHEN REGEXP_REPLACE(UPPER(COALESCE(p.tracking_internal, '')), '[^A-Z0-9]', '', 'g') = $2 THEN 2
                   WHEN REGEXP_REPLACE(UPPER(COALESCE(p.child_no, '')), '[^A-Z0-9]', '', 'g') = $2 THEN 3
                   ELSE 4 END ASC,
              CASE WHEN p.user_id IS NOT NULL THEN 0 ELSE 1 END ASC,
              -- AWB compartido (international_tracking) → preferir el master
              COALESCE(p.is_master, FALSE) DESC,
              p.id DESC
            LIMIT 1
        `, [trackingUpper, trackingCompact]);

        // 🚨 AWB COMPARTIDO POR VARIOS CLIENTES.
        // Un waybill aéreo es un CONSOLIDADO: puede traer cajas de varios
        // clientes. La consulta de arriba termina en LIMIT 1, así que al buscar
        // por el waybill elegía una caja en silencio —la de id más alto— y
        // podía imprimirse la etiqueta de OTRO cliente. Pasó con el AWB
        // 6088741190 (S693 y S2346): CEDIS escaneó el waybill de la caja de
        // S693 y salió la etiqueta de S2346.
        // Sólo aplica cuando lo buscado es un waybill y NO es la guía de una
        // caja concreta; si escanean la guía TDX/interna, esa manda y no hay
        // ambigüedad que resolver.
        if (result.rows.length > 0) {
            const amb = await pool.query(`
                SELECT COUNT(DISTINCT p.user_id) AS clientes,
                       STRING_AGG(DISTINCT COALESCE(u.box_id, '?'), ', ' ORDER BY COALESCE(u.box_id, '?')) AS casilleros
                  FROM packages p
                  LEFT JOIN users u ON u.id = p.user_id
                 WHERE UPPER(COALESCE(p.international_tracking, '')) = $1
                   AND p.user_id IS NOT NULL
                   AND NOT EXISTS (
                         SELECT 1 FROM packages q
                          WHERE UPPER(COALESCE(q.tracking_internal, '')) = $1
                             OR UPPER(COALESCE(q.tracking_provider, '')) = $1
                             OR UPPER(COALESCE(q.child_no, '')) = $1)
            `, [trackingUpper]);
            const nClientes = Number(amb.rows[0]?.clientes || 0);
            if (nClientes > 1) {
                res.status(409).json({
                    success: false,
                    ambiguous: true,
                    error: `El waybill ${trackingUpper} trae cajas de ${nClientes} clientes (${amb.rows[0].casilleros}). Escanea la guía de la caja, no el waybill, para no imprimir la etiqueta de otro cliente.`,
                });
                return;
            }
        }

        // Rescue: paquete encontrado pero SIN CLIENTE → buscar en china_receipts por FNO
        // Soporta: user_id directo (users) y legacy_clients via shipping_mark
        if (result.rows.length > 0 && !result.rows[0].user_id) {
            const fnoCandidate = trackingUpper.replace(/-\d{1,4}$/, '');
            const rescueRes = await pool.query(`
                SELECT
                  COALESCE(cr.user_id, lc.claimed_by_user_id) as user_id,
                  COALESCE(u.full_name, cu.full_name, lc.full_name) as full_name,
                  COALESCE(u.email, cu.email) as email,
                  COALESCE(u.box_id, cu.box_id, lc.box_id) as user_box_id
                FROM china_receipts cr
                LEFT JOIN users u ON cr.user_id = u.id
                LEFT JOIN legacy_clients lc ON UPPER(cr.shipping_mark) = UPPER(lc.box_id)
                LEFT JOIN users cu ON lc.claimed_by_user_id = cu.id
                WHERE (UPPER(cr.fno) = $1 OR UPPER(cr.fno) = $2)
                  AND (cr.user_id IS NOT NULL OR lc.id IS NOT NULL)
                ORDER BY (cr.user_id IS NOT NULL) DESC
                LIMIT 1
            `, [fnoCandidate, trackingUpper]);
            if (rescueRes.rows.length > 0) {
                const r = rescueRes.rows[0];
                result.rows[0].user_id = r.user_id;
                result.rows[0].full_name = r.full_name;
                result.rows[0].email = r.email;
                result.rows[0].user_box_id = r.user_box_id;
                console.log(`🔦 Scanner rescue china_receipts: tracking=${trackingUpper} → user_id=${r.user_id} (${r.full_name})`);
            }
        }

        // Fallback: si no se encontró match exacto, buscar por prefijo (caso master AIR
        // sin sufijo "-NNN" — el usuario escribió la guía maestra y queremos resolver
        // al package master para listar todas las hijas).
        if (result.rows.length === 0) {
            const prefixLike = `${trackingUpper}-%`;
            const childByPrefix = await pool.query(
                `SELECT id, master_id, user_id FROM packages
                 WHERE UPPER(COALESCE(child_no, '')) LIKE $1
                    OR UPPER(COALESCE(tracking_internal, '')) LIKE $1
                 ORDER BY
                   CASE WHEN user_id IS NOT NULL THEN 0 ELSE 1 END ASC,
                   box_number ASC NULLS LAST
                 LIMIT 1`,
                [prefixLike]
            );
            if (childByPrefix.rows.length > 0) {
                const masterId = childByPrefix.rows[0].master_id || childByPrefix.rows[0].id;
                const childUserId: number | null = childByPrefix.rows[0].user_id ?? null;
                const masterRes = await pool.query(`
                    SELECT p.*,
                           -- Usar usuario del child si el master no tiene usuario asignado
                           COALESCE(u.full_name, cu.full_name) as full_name,
                           COALESCE(u.email, cu.email) as email,
                           COALESCE(u.box_id, cu.box_id) as user_box_id,
                           lc.full_name as legacy_name, lc.box_id as legacy_box_id,
                           a.alias as addr_alias, a.recipient_name as addr_recipient, a.street as addr_street,
                           a.exterior_number as addr_ext, a.interior_number as addr_int,
                           a.neighborhood as addr_neighborhood, a.city as addr_city,
                           a.state as addr_state, a.zip_code as addr_zip,
                           a.phone as addr_phone, a.reference as addr_reference,
                           a.carrier_config as addr_carrier_config,
                   a.is_ocurre as addr_is_ocurre,
                           br.id as branch_id_val, br.code as branch_code, br.name as branch_name,
                           COALESCE(p.missing_on_arrival, FALSE) AS missing_on_arrival_eff,
                           COALESCE(p.is_lost, FALSE) AS is_lost_eff
                    FROM packages p
                    LEFT JOIN users u ON p.user_id = u.id
                    LEFT JOIN users cu ON cu.id = $2
                    LEFT JOIN legacy_clients lc ON p.user_id IS NULL AND UPPER(p.box_id) = UPPER(lc.box_id)
                    LEFT JOIN addresses a ON COALESCE(p.assigned_address_id, (SELECT assigned_address_id FROM packages WHERE id = $2 LIMIT 1)) = a.id
                    LEFT JOIN branches br ON p.current_branch_id = br.id
                    WHERE p.id = $1
                `, [masterId, childUserId]);
                if (masterRes.rows.length > 0) {
                    result.rows = masterRes.rows;
                    (result as any).rowCount = 1;
                    // Rescue también en el master del prefix fallback
                    if (!result.rows[0].user_id) {
                        const fnoCandidate = trackingUpper.replace(/-\d{1,4}$/, '');
                        const rescueRes2 = await pool.query(`
                            SELECT
                              COALESCE(cr.user_id, lc.claimed_by_user_id) as user_id,
                              COALESCE(u.full_name, cu.full_name, lc.full_name) as full_name,
                              COALESCE(u.email, cu.email) as email,
                              COALESCE(u.box_id, cu.box_id, lc.box_id) as user_box_id
                            FROM china_receipts cr
                            LEFT JOIN users u ON cr.user_id = u.id
                            LEFT JOIN legacy_clients lc ON UPPER(cr.shipping_mark) = UPPER(lc.box_id)
                            LEFT JOIN users cu ON lc.claimed_by_user_id = cu.id
                            WHERE (UPPER(cr.fno) = $1 OR UPPER(cr.fno) = $2)
                              AND (cr.user_id IS NOT NULL OR lc.id IS NOT NULL)
                            ORDER BY (cr.user_id IS NOT NULL) DESC
                            LIMIT 1
                        `, [fnoCandidate, trackingUpper]);
                        if (rescueRes2.rows.length > 0) {
                            const r2 = rescueRes2.rows[0];
                            result.rows[0].user_id = r2.user_id;
                            result.rows[0].full_name = r2.full_name;
                            result.rows[0].email = r2.email;
                            result.rows[0].user_box_id = r2.user_box_id;
                            console.log(`🔦 Scanner rescue china_receipts (prefix): tracking=${trackingUpper} → user_id=${r2.user_id} (${r2.full_name})`);
                        }
                    }
                }
            }
        }

        if (result.rows.length === 0) {
            const fallbackQueries = [
                {
                    kind: 'maritime_order',
                    sql: `
                        SELECT mo.id, mo.ordersn as tracking_number, mo.shipping_mark as description,
                               mo.weight, mo.volume as cbm, mo.status, mo.created_at, mo.delivery_address_id,
                               mo.national_carrier, mo.national_tracking, mo.national_label_url,
                               mo.box_dimensions,
                               mo.last_tracking_status, mo.last_tracking_detail, mo.last_tracking_date,
                               c.eta as container_eta, c.week_number as container_week,
                               c.container_number, c.bl_number,
                               COALESCE(mo.summary_boxes, mo.goods_num, 1) as total_boxes,
                               u.id as user_id, u.full_name, u.email, u.box_id as user_box_id,
                               a.alias as addr_alias, a.recipient_name as addr_recipient, a.street as addr_street,
                               a.exterior_number as addr_ext, a.interior_number as addr_int,
                               a.neighborhood as addr_neighborhood, a.city as addr_city,
                               a.state as addr_state, a.zip_code as addr_zip,
                               a.phone as addr_phone, a.reference as addr_reference,
                               a.carrier_config as addr_carrier_config
                        FROM maritime_orders mo
                        LEFT JOIN users u ON mo.user_id = u.id
                        LEFT JOIN addresses a ON mo.delivery_address_id = a.id
                        LEFT JOIN containers c ON c.id = mo.container_id
                        WHERE UPPER(COALESCE(mo.ordersn, '')) = $1
                           OR REGEXP_REPLACE(UPPER(COALESCE(mo.ordersn, '')), '[^A-Z0-9]', '', 'g') = $2
                           -- 🚢 Búsqueda por referencia marítima: número de contenedor o BL.
                           --   Un contenedor agrupa muchas órdenes; devolvemos la primera (LIMIT 1)
                           --   para que Cajito muestre el embarque (ETA, semana, estatus del contenedor).
                           OR UPPER(COALESCE(c.container_number, '')) = $1
                           OR UPPER(COALESCE(c.bl_number, '')) = $1
                           OR REGEXP_REPLACE(UPPER(COALESCE(c.container_number, '')), '[^A-Z0-9]', '', 'g') = $2
                           OR REGEXP_REPLACE(UPPER(COALESCE(c.bl_number, '')), '[^A-Z0-9]', '', 'g') = $2
                        ORDER BY
                          CASE WHEN UPPER(COALESCE(mo.ordersn, '')) = $1
                                 OR REGEXP_REPLACE(UPPER(COALESCE(mo.ordersn, '')), '[^A-Z0-9]', '', 'g') = $2
                               THEN 0 ELSE 1 END ASC,
                          mo.id ASC
                        LIMIT 1
                    `,
                },
                {
                    kind: 'maritime',
                    sql: `
                        SELECT ms.id, ms.log_number as tracking_number, 'Embarque Marítimo' as description,
                               ms.weight_kg as weight, ms.volume_cbm as cbm, ms.status, ms.created_at,
                               COALESCE(ms.box_count, 1) as total_boxes,
                               u.id as user_id, u.full_name, u.email, u.box_id as user_box_id
                        FROM maritime_shipments ms
                        LEFT JOIN users u ON ms.user_id = u.id
                        WHERE UPPER(COALESCE(ms.log_number, '')) = $1
                           OR REGEXP_REPLACE(UPPER(COALESCE(ms.log_number, '')), '[^A-Z0-9]', '', 'g') = $2
                        LIMIT 1
                    `,
                },
                {
                    kind: 'national',
                    sql: `
                        SELECT ns.id, ns.tracking_number, ns.destination_name as description,
                               ns.weight, ns.status, ns.created_at,
                               1 as total_boxes,
                               u.id as user_id, u.full_name, u.email, u.box_id as user_box_id
                        FROM national_shipments ns
                        LEFT JOIN users u ON ns.user_id = u.id
                        WHERE UPPER(COALESCE(ns.tracking_number, '')) = $1
                           OR REGEXP_REPLACE(UPPER(COALESCE(ns.tracking_number, '')), '[^A-Z0-9]', '', 'g') = $2
                        LIMIT 1
                    `,
                },
                {
                    kind: 'dhl',
                    sql: `
                        SELECT ds.id,
                               COALESCE(ds.secondary_tracking, ds.inbound_tracking) as tracking_number,
                               ds.inbound_tracking as child_tracking,
                               ds.secondary_tracking as master_tracking,
                               ds.description,
                               ds.weight_kg as weight,
                               ds.status, ds.created_at,
                               1 as total_boxes,
                               ds.import_cost_mxn, ds.import_cost_usd, ds.import_tax_mxn, ds.exchange_rate,
                               ds.national_cost_mxn,
                               -- Paquetería nacional real: si no está en dhl_shipments, tomarla de
                               -- la dirección (carrier_config), donde vive según el flujo de asignación.
                               COALESCE(ds.national_carrier, a.carrier_config->>'dhl') AS national_carrier,
                               ds.national_tracking, ds.national_label_url,
                               ds.delivery_address_id,
                               u.id as user_id, u.full_name, u.email, u.box_id as user_box_id, u.is_verified as user_is_verified,
                               a.alias as addr_alias, a.recipient_name as addr_recipient,
                               a.street as addr_street, a.exterior_number as addr_ext,
                               a.interior_number as addr_int, a.neighborhood as addr_neighborhood,
                               a.city as addr_city, a.state as addr_state,
                               a.zip_code as addr_zip, a.phone as addr_phone,
                               a.reference as addr_reference, a.carrier_config as addr_carrier_config,
                   a.is_ocurre as addr_is_ocurre,
                               ds.paid_at, ds.cost_payment_status,
                               -- Retenida por proceso especial: se rastrea, pero
                               -- sin costo hasta que le asignen el real (tarea 573).
                               CASE WHEN ds.costo_retenido THEN NULL ELSE ds.total_cost_mxn END AS total_cost_mxn,
                               CASE WHEN ds.costo_retenido THEN NULL ELSE ds.saldo_pendiente END AS saldo_pendiente,
                               ds.monto_pagado
                        FROM dhl_shipments ds
                        LEFT JOIN users u ON ds.user_id = u.id
                        LEFT JOIN addresses a ON ds.delivery_address_id = a.id
                        WHERE UPPER(COALESCE(ds.inbound_tracking, '')) = $1
                           OR UPPER(COALESCE(ds.secondary_tracking, '')) = $1
                           OR UPPER(COALESCE(ds.national_tracking, '')) = $1
                           OR REGEXP_REPLACE(UPPER(COALESCE(ds.inbound_tracking, '')), '[^A-Z0-9]', '', 'g') = $2
                           OR REGEXP_REPLACE(UPPER(COALESCE(ds.secondary_tracking, '')), '[^A-Z0-9]', '', 'g') = $2
                        LIMIT 1
                    `,
                },
            ] as const;

            let fallbackRow: any = null;
            let fallbackKind: 'maritime_order' | 'maritime' | 'national' | 'dhl' | null = null;
            let logBoxSuffix: number | null = null;

            for (const q of fallbackQueries) {
                const fallbackResult = await pool.query(q.sql, [trackingUpper, trackingCompact]);
                if (fallbackResult.rows.length > 0) {
                    fallbackRow = fallbackResult.rows[0];
                    fallbackKind = q.kind;
                    break;
                }
            }

            // Fallback adicional: guía hija de LOG marítimo con sufijo de caja
            // Formatos aceptados:
            //   LOG26CNMX00082-02   (con dash)
            //   LOG26CNMX0008202    (compacto, viene del barcode escaneado)
            //   LOG26CNMX000820002  (compacto con padding extra)
            if (!fallbackRow && /^LOG/i.test(trackingUpper)) {
                const candidates: Array<{ ordersn: string; box: number }> = [];
                // 1) Forma con dash: separar última parte numérica
                const dashMatch = trackingUpper.match(/^(LOG[A-Z0-9]+?)-(\d{1,3})$/);
                if (dashMatch && dashMatch[1] && dashMatch[2]) {
                    candidates.push({ ordersn: dashMatch[1], box: parseInt(dashMatch[2], 10) });
                }
                // 2) Compacto: probar quitando los últimos 1-4 dígitos como número de caja
                //    (4 dígitos es el formato actual, 1-3 para compatibilidad con etiquetas legacy)
                for (const len of [4, 3, 2, 1]) {
                    if (trackingCompact.length > len + 6) {
                        const ordersn = trackingCompact.slice(0, -len);
                        const box = parseInt(trackingCompact.slice(-len), 10);
                        if (!isNaN(box) && box > 0) {
                            candidates.push({ ordersn, box });
                        }
                    }
                }
                for (const cand of candidates) {
                    const r = await pool.query(`
                        SELECT mo.id, mo.ordersn as tracking_number, mo.shipping_mark as description,
                               mo.weight, mo.volume as cbm, mo.status, mo.created_at, mo.delivery_address_id,
                               mo.national_carrier, mo.national_tracking, mo.national_label_url,
                               mo.box_dimensions,
                               COALESCE(mo.summary_boxes, mo.goods_num, 1) as total_boxes,
                               u.id as user_id, u.full_name, u.email, u.box_id as user_box_id,
                               a.alias as addr_alias, a.recipient_name as addr_recipient, a.street as addr_street,
                               a.exterior_number as addr_ext, a.interior_number as addr_int,
                               a.neighborhood as addr_neighborhood, a.city as addr_city,
                               a.state as addr_state, a.zip_code as addr_zip,
                               a.phone as addr_phone, a.reference as addr_reference,
                               a.carrier_config as addr_carrier_config
                        FROM maritime_orders mo
                        LEFT JOIN users u ON mo.user_id = u.id
                        LEFT JOIN addresses a ON mo.delivery_address_id = a.id
                        WHERE REGEXP_REPLACE(UPPER(COALESCE(mo.ordersn, '')), '[^A-Z0-9]', '', 'g') = $1
                        LIMIT 1
                    `, [cand.ordersn]);
                    if (r.rows.length > 0) {
                        const totalBoxes = parseInt(String(r.rows[0].total_boxes || 1), 10) || 1;
                        if (cand.box >= 1 && cand.box <= totalBoxes) {
                            fallbackRow = r.rows[0];
                            fallbackKind = 'maritime_order';
                            logBoxSuffix = cand.box;
                            break;
                        }
                    }
                }
            }

            if (!fallbackRow || !fallbackKind) { res.status(404).json({ error: 'No encontrado' }); return; }

            // 🔒 Acotamiento por ASESOR también en el fallback (marítimo/nacional/DHL):
            //   solo puede rastrear guías de SUS clientes. Para marítimo, el cliente
            //   puede venir por user_id o por casillero (shipping_mark = description).
            const _fbRole = String(((req as any).user)?.role || '').toLowerCase();
            const _fbId = ((req as any).user)?.userId || ((req as any).user)?.id;
            if (['advisor', 'sub_advisor'].includes(_fbRole)) {
                let owned = false;
                if (fallbackRow.user_id) {
                    const o = await pool.query(
                        `SELECT 1 FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2) LIMIT 1`,
                        [fallbackRow.user_id, _fbId]
                    );
                    owned = o.rows.length > 0;
                } else if (fallbackRow.description) {
                    const mark = String(fallbackRow.description).trim();
                    const o = await pool.query(
                        `SELECT 1 FROM users WHERE UPPER(TRIM(box_id)) = UPPER($1) AND (advisor_id = $2 OR referred_by_id = $2)
                         UNION ALL
                         SELECT 1 FROM legacy_clients WHERE UPPER(TRIM(box_id)) = UPPER($1) AND recovery_advisor_id = $2
                         LIMIT 1`,
                        [mark, _fbId]
                    );
                    owned = o.rows.length > 0;
                }
                if (!owned) {
                    // La guía SÍ existe pero es de otro cliente/asesor: no ocultarla,
                    // solo confirmar que está registrada y a qué casillero pertenece.
                    const box = fallbackRow.user_box_id || fallbackRow.box_id || null;
                    res.json({ success: true, restricted: true, shipment: { master: { tracking: fallbackRow.tracking_number || tracking, restricted: true, clientBoxId: box } } });
                    return;
                }
            }

            const resolvedName = fallbackRow.full_name || 'SIN CLIENTE';
            const resolvedBoxId = fallbackRow.user_box_id || 'N/A';
            const destinationCode = cityCodeFor(fallbackRow.addr_city, fallbackRow.addr_state);
            const destCityFull = fallbackRow.addr_city || null;
            const destCountry = fallbackRow.addr_state ? 'México' : null;
            const numericWeight = fallbackRow.weight ? parseFloat(fallbackRow.weight) : null;
            const totalBoxes = Math.max(1, parseInt(String(fallbackRow.total_boxes || 1), 10) || 1);

            // Parsear box_dimensions (JSONB) si vienen en la respuesta
            let boxDimensions: any[] = [];
            if (fallbackRow.box_dimensions) {
                try {
                    boxDimensions = Array.isArray(fallbackRow.box_dimensions)
                        ? fallbackRow.box_dimensions
                        : JSON.parse(fallbackRow.box_dimensions);
                } catch { boxDimensions = []; }
            }

            // Si el escaneo apuntó a una caja específica (LOG con sufijo), buscar sus dims
            const activeBox = logBoxSuffix
                ? boxDimensions.find((b: any) => Number(b.box_number) === logBoxSuffix)
                : null;
            const activeBoxNumber = logBoxSuffix || 1;
            const activeWeight = activeBox?.weight != null ? parseFloat(activeBox.weight) : numericWeight;
            const activeDims = activeBox && activeBox.length && activeBox.width && activeBox.height
                ? `${activeBox.length}×${activeBox.width}×${activeBox.height} cm`
                : undefined;
            const activeTracking = logBoxSuffix
                ? `${fallbackRow.tracking_number}-${String(logBoxSuffix).padStart(4, '0')}`
                : fallbackRow.tracking_number;

            const label = {
                boxNumber: activeBoxNumber,
                totalBoxes,
                tracking: activeTracking,
                labelCode: activeTracking,
                isMaster: !logBoxSuffix,
                weight: activeWeight,
                dimensions: activeDims,
                clientName: resolvedName,
                clientBoxId: resolvedBoxId,
                description: fallbackRow.description || undefined,
                destinationCity: destCityFull,
                destinationCountry: destCountry,
                destinationCode,
                carrier: fallbackKind === 'national' ? 'Nacional' : fallbackKind === 'dhl' ? 'DHL Express' : 'Marítimo China',
                receivedAt: fallbackRow.created_at,
            };

            // === DHL: cajas hijas, monto total a cobrar e impuestos del envío ===
            let dhlChildren: any[] = [];
            let dhlTotalCost: number | null = null;
            let dhlTaxTotal: number | null = null;
            let dhlAjustes: Array<{ tipo: string; monto: number; concepto: string | null; fecha: any }> = [];
            let dhlAjustesNeto = 0;
            let dhlMontoPagado: number | null = null;
            let dhlSaldoPendiente: number | null = null;
            let dhlImportUsd: number | null = null;
            let dhlExchangeRate: number | null = null;
            let dhlNationalTotal: number | null = null;
            if (fallbackKind === 'dhl') {
                const masterTk = fallbackRow.master_tracking || fallbackRow.tracking_number || null;
                let boxes: any[] = [fallbackRow];
                if (masterTk) {
                    const sib = await pool.query(`
                        SELECT id, inbound_tracking, weight_kg, status, length_cm, width_cm, height_cm,
                               CASE WHEN costo_retenido THEN NULL ELSE total_cost_mxn END AS total_cost_mxn,
                               CASE WHEN costo_retenido THEN NULL ELSE import_cost_mxn END AS import_cost_mxn,
                               CASE WHEN costo_retenido THEN NULL ELSE import_tax_mxn END AS import_tax_mxn,
                               CASE WHEN costo_retenido THEN NULL ELSE import_cost_usd END AS import_cost_usd,
                               exchange_rate,
                               CASE WHEN costo_retenido THEN NULL ELSE saldo_pendiente END AS saldo_pendiente,
                               CASE WHEN costo_retenido THEN NULL ELSE national_cost_mxn END AS national_cost_mxn,
                               monto_pagado, paid_at
                        FROM dhl_shipments WHERE secondary_tracking = $1 ORDER BY id
                    `, [masterTk]);
                    if (sib.rows.length > 1) boxes = sib.rows;
                }
                dhlChildren = boxes.length > 1 ? boxes.map((b: any) => ({
                    id: b.id,
                    tracking: b.inbound_tracking || null,
                    status: b.status,
                    weight: b.weight_kg != null ? Number(b.weight_kg) : null,
                    length: b.length_cm != null ? Number(b.length_cm) : null,
                    width: b.width_cm != null ? Number(b.width_cm) : null,
                    height: b.height_cm != null ? Number(b.height_cm) : null,
                    totalCost: b.total_cost_mxn != null ? Number(b.total_cost_mxn) : null,
                    importTaxMxn: b.import_tax_mxn != null ? Number(b.import_tax_mxn) : null,
                })) : [];
                // Cobro real = importación (import_cost_mxn, que YA trae el
                // impuesto) + paquetería nacional. No se parte de
                // total_cost_mxn porque esa columna es ambigua: en 216 guías no
                // incluye la paquetería y en 86 sí, según si pasó por el cruce
                // de la nota de impuestos. Antes se sumaba la paquetería a
                // ciegas y en las 86 quedaba cobrada dos veces: Cajito decía
                // $5,850.85 donde eran $5,313.85 (TKT-2026-2365).
                const importeDeCaja = (b: any): number => {
                    const imp = Number(b.import_cost_mxn) || 0;
                    if (imp > 0) return imp;
                    const usdTc = (Number(b.import_cost_usd) || 0) * (Number(b.exchange_rate) || 0);
                    if (usdTc > 0) return usdTc + (Number(b.import_tax_mxn) || 0);
                    return Number(b.total_cost_mxn) || 0;
                };
                // Una caja YA PAGADA no se vuelve a cobrar. Se sumaban todas las
                // del envío, así que al ponerle instrucciones a una caja
                // complemento aparecía el monto de las hermanas que ya se
                // habían pagado y despachado: la guía 9473629550 pedía
                // $12,423.75 cuando lo pendiente eran $4,266.75 (TKT-2026-2519).
                //
                // Si TODAS están pagadas se suman igual: ahí el total ya no es
                // un cobro, es el valor del envío liquidado. Es la misma regla
                // que aplica el panel del asesor.
                const hayPendientes = boxes.some((b: any) => !b.paid_at);
                const cajasACobrar = hayPendientes ? boxes.filter((b: any) => !b.paid_at) : boxes;
                dhlTotalCost = cajasACobrar.reduce((s, b) => s + importeDeCaja(b), 0);
                // Paquetería nacional: en DHL por Paquete Express a destino fuera
                // de Nuevo León se cotiza POR CAJA (mínimo $400/caja), así que
                // cada caja trae su propio national_cost_mxn. Hay que sumar el de
                // TODAS las cajas a cobrar. Antes se tomaba solo el de la guía
                // master (fallbackRow) y el Escáner mostraba una sola caja de
                // última milla: faltaba el flete de las demás, por eso el master
                // salía más barato que la orden y el PDF (tarea 1240,
                // UW-3107C703: Escáner $5,388.60 vs $5,969.60 correctos).
                // Para una sola caja sigue siendo su propio national_cost_mxn.
                dhlNationalTotal = cajasACobrar.reduce(
                    (s: number, b: any) => s + (Number(b.national_cost_mxn) || 0), 0);
                if ((dhlNationalTotal || 0) > 0) dhlTotalCost = (dhlTotalCost || 0) + (dhlNationalTotal || 0);
                dhlTotalCost = Math.round((dhlTotalCost || 0) * 100) / 100;
                dhlTaxTotal = boxes.reduce((s, b) => s + (Number(b.import_tax_mxn) || 0), 0);
                dhlMontoPagado = boxes.reduce((s, b) => s + (Number(b.monto_pagado) || 0), 0);
                dhlSaldoPendiente = boxes.reduce((s, b) => s + (Number(b.saldo_pendiente) || 0), 0);
                dhlImportUsd = boxes.reduce((s, b) => s + (Number(b.import_cost_usd) || 0), 0);
                dhlExchangeRate = Number(boxes.find((b: any) => b.exchange_rate != null)?.exchange_rate) || null;
            }

            // Descuentos y cargos extra de la guía. Sin esto el desglose sumaba
            // $5,313.85 y el saldo decía $4,248.75 sin explicar la diferencia:
            // el descuento existía en guias_ajustes_financieros pero no se
            // mostraba en ningún lado (TKT-2026-2365).
            try {
                const trks = [fallbackRow.tracking_number, (fallbackRow as any).secondary_tracking, (fallbackRow as any).inbound_tracking]
                    .filter(Boolean).map((x: any) => String(x));
                if (fallbackKind === 'dhl' && trks.length > 0) {
                    const aj = await pool.query(
                        `SELECT tipo, monto, concepto, fecha_registro
                           FROM guias_ajustes_financieros
                          WHERE activo = true AND guia_tracking = ANY($1::text[])
                          ORDER BY id`, [trks]);
                    dhlAjustes = aj.rows.map((r: any) => ({
                        tipo: r.tipo,
                        monto: Number(r.monto) || 0,
                        concepto: r.concepto || null,
                        fecha: r.fecha_registro || null,
                    }));
                    dhlAjustesNeto = Math.round(dhlAjustes.reduce(
                        (s: number, r: any) => s + (r.tipo === 'descuento' ? -1 : 1) * r.monto, 0) * 100) / 100;
                }
            } catch (e: any) {
                console.warn('[track] ajustes DHL:', e?.message);
            }

            res.json({
                success: true,
                shipment: {
                    master: {
                        id: fallbackRow.id,
                        tracking: fallbackRow.tracking_number,
                        trackingProvider: null,
                        trackingCourier: null,
                        description: fallbackRow.description || null,
                        weight: numericWeight,
                        declaredValue: null,
                        isMaster: false,
                        totalBoxes,
                        status: fallbackRow.status,
                        statusLabel: getStatusLabel(fallbackRow.status) || fallbackRow.status || 'Pendiente',
                        receivedAt: fallbackRow.created_at,
                        deliveredAt: null,
                        destinationCity: destCityFull,
                        destinationCountry: destCountry,
                        destinationCode,
                        nationalCarrier: fallbackRow.national_carrier || null,
                        nationalTracking: shortPqtxTracking(fallbackRow.national_tracking),
                        nationalLabelUrl: fallbackRow.national_label_url || null,
                        // Costo de la paquetería nacional (Paquete Express, etc.) para el
                        // desglose. Es la SUMA por caja (dhlNationalTotal), no la de una sola
                        // caja, para que el "+ Última milla" del Escáner cuadre con la orden
                        // y el PDF (tarea 1240).
                        nationalCost: (fallbackKind === 'dhl' && (dhlNationalTotal || 0) > 0)
                            ? dhlNationalTotal
                            : ((fallbackKind === 'dhl' && fallbackRow.national_cost_mxn != null)
                                ? Number(fallbackRow.national_cost_mxn) : null),
                        // 🚢 ETA / semana / contenedor marítimo (containers.eta vía container_id)
                        eta: fallbackRow.container_eta || null,
                        containerWeek: fallbackRow.container_week ?? null,
                        containerNumber: fallbackRow.container_number || null,
                        blNumber: fallbackRow.bl_number || null,
                        lastTrackingStatus: fallbackRow.last_tracking_status || null,
                        lastTrackingDetail: fallbackRow.last_tracking_detail || null,
                        lastTrackingDate: fallbackRow.last_tracking_date || null,
                        boxDimensions,
                        scannedBox: logBoxSuffix ? {
                            boxNumber: logBoxSuffix,
                            tracking: activeTracking,
                            weight: activeWeight,
                            length: activeBox?.length ?? null,
                            width: activeBox?.width ?? null,
                            height: activeBox?.height ?? null,
                            captured: !!activeBox,
                        } : null,
                        paymentStatus: (fallbackKind === 'dhl' && fallbackRow.paid_at) ? 'paid' : null,
                        clientPaid: fallbackKind === 'dhl' ? !!fallbackRow.paid_at : false,
                        clientPaidAt: (fallbackKind === 'dhl' ? fallbackRow.paid_at : null) || null,
                        serviceType: fallbackKind === 'dhl' ? 'AA_DHL' : (fallbackKind === 'national' ? 'NACIONAL' : 'SEA_CHN_MX'),
                        // Si se rastreó una referencia (orden o cargo extra), va su
                        // detalle: casi todos los CEX son de guías DHL y caen aquí.
                        searchedOrder,
                        totalCost: fallbackKind === 'dhl' ? dhlTotalCost : null,
                        ajustes: fallbackKind === 'dhl' ? dhlAjustes : null,
                        ajustesNeto: fallbackKind === 'dhl' ? dhlAjustesNeto : null,
                        importTaxMxn: fallbackKind === 'dhl' ? dhlTaxTotal : null,
                        importCostUsd: fallbackKind === 'dhl' ? dhlImportUsd : null,
                        exchangeRate: fallbackKind === 'dhl' ? dhlExchangeRate : null,
                        montoPagado: fallbackKind === 'dhl' ? dhlMontoPagado : null,
                        saldoPendiente: fallbackKind === 'dhl' ? dhlSaldoPendiente : null,
                        poboxCostUsd: null,
                        assignedAddress: fallbackRow.delivery_address_id ? {
                            id: fallbackRow.delivery_address_id,
                            alias: fallbackRow.addr_alias,
                            recipientName: fallbackRow.addr_recipient,
                            street: fallbackRow.addr_street,
                            exterior: fallbackRow.addr_ext,
                            interior: fallbackRow.addr_int,
                            neighborhood: fallbackRow.addr_neighborhood,
                            city: fallbackRow.addr_city,
                            state: fallbackRow.addr_state,
                            zip: fallbackRow.addr_zip,
                            phone: fallbackRow.addr_phone,
                            reference: fallbackRow.addr_reference,
                            carrierConfig: fallbackRow.addr_carrier_config,
                            isOcurre: fallbackRow.addr_is_ocurre === true,
                        } : null,
                    },
                    children: dhlChildren,
                    labels: [label],
                    client: {
                        id: fallbackRow.user_id || 0,
                        name: resolvedName,
                        email: fallbackRow.email || '',
                        boxId: resolvedBoxId,
                        isVerified: !!fallbackRow.user_is_verified,
                    },
                },
            });
            return;
        }

        const pkg = result.rows[0];

        // 🔒 Acotamiento por ASESOR: solo puede rastrear guías de SUS clientes.
        const _reqRole = String(((req as any).user)?.role || '').toLowerCase();
        const _reqId = ((req as any).user)?.userId || ((req as any).user)?.id;
        if (['advisor', 'sub_advisor'].includes(_reqRole)) {
            let owned = false;
            if (pkg.user_id) {
                const o = await pool.query(
                    `SELECT 1 FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2) LIMIT 1`,
                    [pkg.user_id, _reqId]
                );
                owned = o.rows.length > 0;
            } else if (pkg.box_id) {
                // Cliente legacy (sin user_id): verificar por casillero.
                const o = await pool.query(
                    `SELECT 1 FROM users WHERE UPPER(box_id) = UPPER($1) AND (advisor_id = $2 OR referred_by_id = $2)
                     UNION ALL
                     SELECT 1 FROM legacy_clients WHERE UPPER(box_id) = UPPER($1) AND recovery_advisor_id = $2
                     LIMIT 1`,
                    [pkg.box_id, _reqId]
                );
                owned = o.rows.length > 0;
            }
            if (!owned) {
                // La guía SÍ existe pero es de otro cliente/asesor: no devolver 404;
                // confirmar que está registrada y mostrar el casillero del cliente.
                const box = pkg.user_box_id || pkg.box_id || null;
                res.json({ success: true, restricted: true, shipment: { master: { tracking: pkg.tracking_internal || tracking, restricted: true, clientBoxId: box } } });
                return;
            }
        }

        let children: any[] = [];

        // 🧾 Orden de pago registrada que contiene esta guía (o su master). Se muestra
        // en el rastreo para saber a qué orden pertenece. package_ids (pobox) son
        // numéricos; package_uids (advisor) vienen como 'PKG-<id>'.
        let paymentOrderRef: string | null = null;
        let paymentMethodRef: string | null = null;
        // Fuente única del total (tarea 1244): si la guía pertenece a una ORDEN
        // de UNA sola guía, su total y su estado de pago se toman del monto
        // GUARDADO en la orden, no del recálculo del paquete. Así el ficha del
        // escáner (pestaña "Rastrear") deja de mostrar un flete que la orden no
        // cobró y coincide con el chat de Cajito, el PDF y la orden.
        let ordenTotalGuardado: number | null = null;
        let ordenEsUnaGuia = false;
        let ordenPagadaGuardado = false;
        try {
            const ordRes = await pool.query(
                `SELECT payment_reference, payment_method, amount, status, ids FROM (
                    SELECT payment_reference, payment_method, created_at, package_ids AS ids, status, amount
                      FROM pobox_payments WHERE LOWER(COALESCE(status,'')) NOT IN ('cancelled','cancelado','expired')
                    UNION ALL
                    SELECT payment_reference, NULL::text AS payment_method, created_at, package_uids AS ids, status, amount
                      FROM advisor_payment_orders WHERE LOWER(COALESCE(status,'')) NOT IN ('cancelled','cancelado','expired')
                 ) o
                 WHERE o.payment_reference IS NOT NULL AND EXISTS (
                    SELECT 1 FROM jsonb_array_elements_text(COALESCE(o.ids,'[]'::jsonb)) e
                    WHERE e = $1::text OR e = 'PKG-'||$1::text
                       OR ($2::int IS NOT NULL AND (e = $2::text OR e = 'PKG-'||$2::text))
                 )
                 -- Preferir la orden PAGADA sobre pendientes; luego la más reciente.
                 ORDER BY (CASE WHEN LOWER(COALESCE(o.status,'')) IN ('completed','paid','pagado') THEN 0 ELSE 1 END),
                          o.created_at DESC
                 LIMIT 1`,
                [pkg.id, pkg.master_id || null]
            );
            const ord = ordRes.rows[0];
            paymentOrderRef = ord?.payment_reference || null;
            paymentMethodRef = ord?.payment_method || null;
            if (ord) {
                const ids = Array.isArray(ord.ids) ? ord.ids : [];
                ordenEsUnaGuia = ids.length === 1; // override seguro: orden inequívoca de una sola guía
                ordenPagadaGuardado = ['completed', 'paid', 'pagado'].includes(String(ord.status || '').toLowerCase());
                const amt = parseFloat(ord.amount);
                ordenTotalGuardado = Number.isFinite(amt) && amt > 0 ? amt : null;
            }
        } catch (e) {
            console.warn('[getShipmentByTracking] lookup orden de pago:', (e as Error).message);
        }

        // Documentos subidos por cliente en el flujo "por cobrar"
        // (factura, constancia, guía externa). Si escanean una hija,
        // tomamos los documentos del master.
        const docsPackageId = pkg.master_id || pkg.id;
        const docsResult = await pool.query(
            `SELECT document_type, file_url, original_filename, created_at
             FROM delivery_documents WHERE package_id = $1
             UNION ALL
             SELECT doc_type AS document_type, file_url, original_filename, created_at
             FROM package_documents WHERE package_id = $1
             ORDER BY created_at DESC`,
            [docsPackageId]
        );

        // Firmar las URLs de S3 (el bucket es privado → la URL pública directa
        // da AccessDenied). signS3UrlIfNeeded devuelve una URL presignada.
        const { signS3UrlIfNeeded: signDocUrl } = await import('./s3Service');
        const latestDocByType: Record<string, { file_url: string; original_filename: string | null; created_at: string | null }> = {};
        for (const row of docsResult.rows) {
            if (!latestDocByType[row.document_type]) {
                latestDocByType[row.document_type] = {
                    file_url: (await signDocUrl(row.file_url)) || row.file_url,
                    original_filename: row.original_filename || null,
                    created_at: row.created_at || null,
                };
            }
        }

        if (pkg.is_master) {
            const childResult = await pool.query('SELECT * FROM packages WHERE master_id = $1 ORDER BY box_number', [pkg.id]);
            children = childResult.rows;
        }

        // ✈️ Bultos hermanos de un embarque aéreo de China.
        //
        // Aquí no hay master: los bultos sólo se reconocen porque comparten el
        // código AIR, y cada uno dice ser "1 de 1". Al escanear cualquiera de
        // ellos la pantalla mostraba una caja suelta, sin decir que venía con
        // otras, y para reimprimir las demás había que buscarlas una por una.
        const grupoAereo = /^AIR/i.test(String(pkg.child_no || ''))
            ? (String(pkg.child_no).split('-')[0] ?? '')
            : '';
        let hermanosAereo: any[] = [];
        if (grupoAereo) {
            const hRes = await pool.query(
                `SELECT * FROM packages
                  WHERE service_type = 'AIR_CHN_MX' AND split_part(child_no, '-', 1) = $1
                  ORDER BY child_no, id`,
                [grupoAereo]
            );
            hermanosAereo = hRes.rows;
        }

        // 📦 Si la búsqueda fue por REFERENCIA DE PAGO que agrupa varias guías,
        // mostrar TODAS las guías de esa orden de pago (no solo la resuelta). La
        // guía resuelta (pkg) es la "principal" y el resto se listan como hijas.
        // NO tocamos pkg.total_boxes: ese campo significa "cajas de ESTA guía" y
        // se usa para prorratear costos (nationalLabelCostPerBox); estas son guías
        // independientes, cada una con su propio costo.
        if (refPackageIds.length > 1) {
            const refRows = await pool.query(
                `SELECT * FROM packages WHERE id = ANY($1::int[]) ORDER BY COALESCE(box_number, 0), id`,
                [refPackageIds]
            );
            if (refRows.rows.length > 1) {
                // Incluimos TODAS las guías de la orden (incluida la principal) para
                // que el listado muestre las 5 y no confunda mostrando solo 4.
                children = refRows.rows;
            }
        }

        // Si es una HIJA (master_id != null), heredar status y payment del master
        // para mantener consistencia con la vista del cliente (el master es la fuente de verdad).
        if (pkg.master_id) {
            try {
                const masterRes = await pool.query(
                    `SELECT m.tracking_internal, m.status, m.payment_status, m.client_paid, m.client_paid_at, m.monto_pagado,
                            m.saldo_pendiente, m.assigned_cost_mxn, m.received_at, m.delivered_at,
                            m.warehouse_location, m.current_branch_id,
                            m.pobox_service_cost, m.pobox_cost_usd, m.pobox_venta_usd, m.gex_total_cost,
                            m.national_shipping_cost, m.national_carrier, m.national_tracking, m.national_label_url,
                            m.assigned_address_id, m.national_delivery_zip,
                            m.instructions_assigned_at AS m_instr_at, m.instructions_assigned_by_id AS m_instr_by_id,
                            iu.full_name AS m_instr_by_name, iu.role AS m_instr_by_role,
                            a.alias as addr_alias, a.recipient_name as addr_recipient, a.street as addr_street,
                            a.exterior_number as addr_ext, a.interior_number as addr_int,
                            a.neighborhood as addr_neighborhood, a.city as addr_city,
                            a.state as addr_state, a.zip_code as addr_zip,
                            a.phone as addr_phone, a.reference as addr_reference,
                            a.carrier_config as addr_carrier_config
                     FROM packages m
                     LEFT JOIN addresses a ON m.assigned_address_id = a.id
                     LEFT JOIN users iu ON m.instructions_assigned_by_id = iu.id
                     WHERE m.id = $1`,
                    [pkg.master_id]
                );
                if (masterRes.rows.length > 0) {
                    const m = masterRes.rows[0];
                    // Guardamos el tracking real del master para exponerlo en scannedBox.
                    pkg._master_tracking_internal = m.tracking_internal;
                    // El master rige el cobro y el progreso "público" del envío.
                    pkg.payment_status = m.payment_status ?? pkg.payment_status;
                    pkg.client_paid = m.client_paid || pkg.client_paid;
                    pkg.client_paid_at = m.client_paid_at ?? pkg.client_paid_at;
                    pkg.monto_pagado = m.monto_pagado ?? pkg.monto_pagado;
                    pkg.saldo_pendiente = m.saldo_pendiente ?? pkg.saldo_pendiente;
                    pkg.assigned_cost_mxn = m.assigned_cost_mxn ?? pkg.assigned_cost_mxn;
                    // Costos internos (heredar del master si la hija no los tiene)
                    pkg.pobox_service_cost = pkg.pobox_service_cost ?? m.pobox_service_cost;
                    pkg.pobox_cost_usd = pkg.pobox_cost_usd ?? m.pobox_cost_usd;
                    pkg.pobox_venta_usd = pkg.pobox_venta_usd ?? m.pobox_venta_usd;
                    pkg.gex_total_cost = pkg.gex_total_cost ?? m.gex_total_cost;
                    pkg.national_shipping_cost = pkg.national_shipping_cost ?? m.national_shipping_cost;
                    pkg.national_carrier = pkg.national_carrier ?? m.national_carrier;
                    pkg.national_tracking = pkg.national_tracking ?? m.national_tracking;
                    pkg.national_label_url = pkg.national_label_url ?? m.national_label_url;
                    pkg.national_delivery_zip = pkg.national_delivery_zip ?? m.national_delivery_zip ?? null;
                    // 🏠 Instrucciones de entrega: si la hija no tiene assigned_address_id propio,
                    //   heredar del master (caso real: master con instrucciones, hijas con NULL).
                    if (!pkg.assigned_address_id && m.assigned_address_id) {
                        pkg.assigned_address_id = m.assigned_address_id;
                        pkg.addr_alias = m.addr_alias;
                        pkg.addr_recipient = m.addr_recipient;
                        pkg.addr_street = m.addr_street;
                        pkg.addr_ext = m.addr_ext;
                        pkg.addr_int = m.addr_int;
                        pkg.addr_neighborhood = m.addr_neighborhood;
                        pkg.addr_city = m.addr_city;
                        pkg.addr_state = m.addr_state;
                        pkg.addr_zip = m.addr_zip;
                        pkg.addr_phone = m.addr_phone;
                        pkg.addr_reference = m.addr_reference;
                        pkg.addr_carrier_config = m.addr_carrier_config;
                        // Heredar también quién/cuándo puso las instrucciones (el master).
                        pkg.instructions_assigned_at = m.m_instr_at;
                        pkg.instructions_assigned_by_id = m.m_instr_by_id;
                        pkg.instr_by_name = m.m_instr_by_name;
                        pkg.instr_by_role = m.m_instr_by_role;
                    }
                    // Status: cuando se busca una CAJA HIJA directamente, mostramos
                    // SU PROPIO estado (no el del master). Cada caja puede tener un
                    // estado individual (p.ej. una caja sigue en CEDIS MTY aunque el
                    // master ya esté "Entregado"). Antes se heredaba el estado "más
                    // avanzado" del master, lo que ocultaba el estado real de la caja.
                    pkg.warehouse_location = m.warehouse_location ?? pkg.warehouse_location;
                }
            } catch (err) {
                console.warn('[getShipmentByTracking] No se pudo heredar payment del master:', err);
            }
        }

        // NOTA: NO sobrescribir national_shipping_cost con el total de pqtx_shipments ni prorratear
        // por número de packages en la guía. El costo asignado por caja se guarda directamente en
        // packages.national_shipping_cost al momento de asignar paquetería (bulkAssignDelivery con
        // carrierCostPerBox × total_boxes del package). Ese valor es la fuente de verdad.

        // Sin embargo, para mostrar a admin/super_admin el costo real cobrado por la API de
        // Paquete Express (referencia/auditoría), buscamos el total de pqtx_shipments por
        // tracking_number sin modificar national_shipping_cost.
        let pqtxApiTotal: number | null = null;
        if (pkg.national_tracking) {
            try {
                const pqtxRes = await pool.query(
                    `SELECT total::numeric AS total FROM pqtx_shipments WHERE tracking_number = $1 LIMIT 1`,
                    [pkg.national_tracking]
                );
                if (pqtxRes.rows.length > 0 && pqtxRes.rows[0].total != null) {
                    pqtxApiTotal = parseFloat(pqtxRes.rows[0].total);
                }
            } catch (err) {
                console.warn('[getShipmentByTracking] No se pudo leer pqtx_shipments:', err);
            }
        }

        // Para masters multipieza: los costos por servicio/venta viven en las hijas.
        // Sumamos para mostrar el total del envío.
        if (pkg.is_master && children.length > 0) {
            const sum = (key: string) => children.reduce((acc, c) => acc + (parseFloat(c[key]) || 0), 0);
            // Peso total = suma de hijos (el master puede tener solo el peso de 1 caja como placeholder)
            const childWeightSum = sum('weight');
            if (childWeightSum > (parseFloat(pkg.weight) || 0)) pkg.weight = childWeightSum;
            const masterServ = parseFloat(pkg.pobox_service_cost) || 0;
            const masterCostUsd = parseFloat(pkg.pobox_cost_usd) || 0;
            const masterVenta = parseFloat(pkg.pobox_venta_usd) || 0;
            const masterGex = parseFloat(pkg.gex_total_cost) || 0;
            if (masterServ === 0) pkg.pobox_service_cost = sum('pobox_service_cost');
            if (masterCostUsd === 0) pkg.pobox_cost_usd = sum('pobox_cost_usd');
            if (masterVenta === 0) pkg.pobox_venta_usd = sum('pobox_venta_usd');
            if (masterGex === 0) pkg.gex_total_cost = sum('gex_total_cost');
            // TC: si el master no tiene, tomar el primer hijo con TC
            if (!pkg.registered_exchange_rate || Number(pkg.registered_exchange_rate) === 0) {
                const firstWithTc = children.find((c: any) => c.registered_exchange_rate && Number(c.registered_exchange_rate) > 0);
                if (firstWithTc) pkg.registered_exchange_rate = firstWithTc.registered_exchange_rate;
            }

            // Recalcular saldo_pendiente del master multipieza:
            // total = (PO Box venta USD × TC) + GEX + envío nacional
            // saldo = total - monto_pagado
            const tcMaster = parseFloat(pkg.registered_exchange_rate) || 0;
            const ventaTotalMxn = (parseFloat(pkg.pobox_venta_usd) || 0) * tcMaster;
            const gexMxn = parseFloat(pkg.gex_total_cost) || 0;
            const envioMxn = parseFloat(pkg.national_shipping_cost) || 0;
            const totalCalc = ventaTotalMxn + gexMxn + envioMxn;
            const pagadoMaster = parseFloat(pkg.monto_pagado) || 0;
            const saldoCalc = Math.max(0, totalCalc - pagadoMaster);

            // Si el saldo guardado parece desfasado (no incluye PO Box), usar el calculado.
            const savedSaldo = parseFloat(pkg.saldo_pendiente) || 0;
            if (totalCalc > 0 && Math.abs(savedSaldo - saldoCalc) > 1) {
                pkg.saldo_pendiente = saldoCalc;
                pkg.assigned_cost_mxn = totalCalc;
            }
        }

        const labels = [];
        // Si el master no tiene box_id, buscar en los hijos (caso consolidaciones multicliente)
        const childBoxId = children.find((c: any) => c.box_id)?.box_id || null;
        // Aéreo China: la guía visible/impresa debe ser la completa (child_no,
        // p.ej. AIR2615662DJOtz-001), no el código interno CN-...
        const dispTn = (internal: any, childNo: any) =>
            (childNo && /^AIR/i.test(String(childNo))) ? String(childNo) : internal;
        const resolvedName = pkg.full_name || pkg.legacy_name || 'SIN CLIENTE';
        const resolvedBoxId = pkg.user_box_id || pkg.legacy_box_id || pkg.box_id || childBoxId || 'PENDIENTE';

        const destinationCode = cityCodeFor(pkg.addr_city, pkg.addr_state);
        const destCityFull = pkg.addr_city || pkg.destination_city || null;
        const destCountry = pkg.destination_country || (pkg.addr_state ? 'México' : null);

        if (pkg.is_master) {
            labels.push({ boxNumber: 0, totalBoxes: pkg.total_boxes, tracking: dispTn(pkg.tracking_internal, pkg.child_no),
                labelCode: dispTn(pkg.tracking_internal, pkg.child_no), isMaster: true, weight: parseFloat(pkg.weight),
                clientName: resolvedName, clientBoxId: resolvedBoxId, description: pkg.description,
                destinationCity: destCityFull, destinationCountry: destCountry, destinationCode,
                carrier: pkg.carrier, receivedAt: pkg.received_at });
            
            for (const child of children) {
                labels.push({ boxNumber: child.box_number, totalBoxes: child.total_boxes,
                    tracking: dispTn(child.tracking_internal, child.child_no), labelCode: dispTn(child.tracking_internal, child.child_no),
                    masterTracking: dispTn(pkg.tracking_internal, pkg.child_no), isMaster: false,
                    weight: parseFloat(child.weight),
                    dimensions: formatDimensions(parseFloat(child.pkg_length), parseFloat(child.pkg_width), parseFloat(child.pkg_height)),
                    clientName: resolvedName, clientBoxId: resolvedBoxId, description: child.description,
                    destinationCity: destCityFull, destinationCountry: destCountry, destinationCode,
                    carrier: pkg.carrier, receivedAt: pkg.received_at });
            }
        } else if (hermanosAereo.length > 1) {
            // AÉREO CHINA: el embarque no tiene master, sus bultos sólo comparten
            // el código AIR. Sin esto la pantalla veía una caja suelta de 1 de 1 y
            // sólo ofrecía reimprimir esa: para las otras había que buscarlas una
            // por una. Se listan todas las del embarque, con su número de caja, y
            // así el módulo ofrece el mismo reimprimir por rango que ya tiene
            // marítimo.
            hermanosAereo.forEach((h: any, i: number) => {
                labels.push({
                    boxNumber: i + 1, totalBoxes: hermanosAereo.length,
                    tracking: dispTn(h.tracking_internal, h.child_no),
                    labelCode: dispTn(h.tracking_internal, h.child_no),
                    isMaster: false, weight: parseFloat(h.weight),
                    dimensions: formatDimensions(parseFloat(h.pkg_length), parseFloat(h.pkg_width), parseFloat(h.pkg_height)),
                    clientName: resolvedName, clientBoxId: resolvedBoxId, description: h.description,
                    destinationCity: destCityFull, destinationCountry: destCountry, destinationCode,
                    carrier: pkg.carrier, receivedAt: pkg.received_at,
                });
            });
        } else {
            labels.push({ boxNumber: 1, totalBoxes: 1, tracking: dispTn(pkg.tracking_internal, pkg.child_no),
                labelCode: dispTn(pkg.tracking_internal, pkg.child_no), isMaster: false, weight: parseFloat(pkg.weight),
                dimensions: formatDimensions(parseFloat(pkg.pkg_length), parseFloat(pkg.pkg_width), parseFloat(pkg.pkg_height)),
                clientName: resolvedName, clientBoxId: resolvedBoxId, description: pkg.description,
                destinationCity: destCityFull, destinationCountry: destCountry, destinationCode,
                carrier: pkg.carrier, receivedAt: pkg.received_at });
        }

        // Resolver foto del paquete. Prioridad:
        //  1. packages.image_url (foto subida directo al paquete: PO Box US,
        //     marítimo, etc.)
        //  2. Foto del primer hijo (caso master USA con varias cajas).
        //  3. china_receipts.evidence_urls[0] cuando el paquete viene del flujo
        //     China (AIR/SEA) y la foto la subió MoJie. Se busca por fno o por
        //     el prefijo del tracking_internal (FNO-001 → FNO).
        let resolvedImageUrl: string | null = pkg.image_url || null;
        if (!resolvedImageUrl && pkg.is_master && children.length > 0) {
            const childWithPhoto = children.find((c: any) => c.image_url);
            if (childWithPhoto) resolvedImageUrl = childWithPhoto.image_url;
        }
        // AIR completo (fno) del china_receipt vinculado — para mostrarlo en Cajito.
        let airFno: string | null = null;
        {
            try {
                const fnoCandidate = String(pkg.fno || pkg.tracking_internal || '').replace(/-\d{1,4}$/, '');
                // Vínculo real: china_receipt_id; fallback por fno.
                const crRes = await pool.query(
                    `SELECT fno, evidence_urls FROM china_receipts
                      WHERE ($1::int IS NOT NULL AND id = $1::int)
                         OR ($2 <> '' AND UPPER(fno) = UPPER($2))
                      ORDER BY (id = $1::int) DESC LIMIT 1`,
                    [pkg.china_receipt_id || null, fnoCandidate || '']
                );
                if (crRes.rows[0]) {
                    airFno = crRes.rows[0].fno || null;
                    const imgRes = { rows: [{ evidence_urls: crRes.rows[0].evidence_urls }] };
                    const evUrls: any[] = imgRes.rows[0]?.evidence_urls || [];
                    if (!resolvedImageUrl && evUrls.length > 0) {
                        // evidence_urls a veces guarda el elemento como JSON (["http://…png"]).
                        // Desenvolvemos y pasamos a https (Mojie) para evitar mixed-content.
                        let raw: any = evUrls[0];
                        try {
                            if (typeof raw === 'string' && raw.trim().startsWith('[')) {
                                const arr = JSON.parse(raw);
                                if (Array.isArray(arr) && arr.length) raw = arr[0];
                            }
                        } catch { /* dejar como está */ }
                        if (typeof raw === 'string') raw = raw.replace(/^http:\/\//i, 'https://').replace(/^\[?"?|"?\]?$/g, '');
                        resolvedImageUrl = raw || null;
                    }
                }
            } catch { /* silencioso — sin tabla o sin foto */ }
        }
        // El bucket S3 es privado → firmar la URL de la foto para evitar AccessDenied.
        const { signS3UrlIfNeeded: signImg } = await import('./s3Service');
        resolvedImageUrl = await signImg(resolvedImageUrl);

        // Para masters TDI Express (y en general multipieza aéreo) el tracking_provider
        // vive en las CAJAS hijas, no en el master. Agregamos los distintos.
        let aggregatedOriginGuides: string | null = null;
        // El NOMBRE del carrier proveedor (Amazon, FedEx…) también vive en las
        // cajas hijas en un multipieza; sin agregarlo el escáner mostraba el
        // "Carrier proveedor" del master en "—" aunque las hijas sí lo traían
        // (tarea 1212).
        let aggregatedOriginCarrier: string | null = null;
        if (pkg.is_master && (!pkg.tracking_provider || pkg.tracking_provider === '')) {
            const distinctOrigin = [
                ...new Set(
                    children
                        .map((c: any) => (c.tracking_provider || '').toString().trim())
                        .filter((v: string) => v.length > 0)
                ),
            ];
            if (distinctOrigin.length > 0) {
                aggregatedOriginGuides = distinctOrigin.join(', ');
            }
        }
        if (pkg.is_master && (!pkg.origin_carrier || pkg.origin_carrier === '')) {
            const distinctCarrier = [
                ...new Set(
                    children
                        .map((c: any) => (c.origin_carrier || '').toString().trim())
                        .filter((v: string) => v.length > 0)
                ),
            ];
            if (distinctCarrier.length > 0) {
                aggregatedOriginCarrier = distinctCarrier.join(', ');
            }
        }

        // Piezas REALES de la guía nacional PQTX. Para REPACK la guía es de 1 sola
        // pieza (una caja física) aunque el master tenga N guías consolidadas
        // (total_boxes). El frontend usa esto para no mostrar/imprimir N etiquetas.
        let nationalPieces: number | null = null;
        if (pkg.national_tracking) {
            try {
                const npr = await pool.query(
                    `SELECT pieces FROM pqtx_shipments WHERE tracking_number = $1 ORDER BY id DESC LIMIT 1`,
                    [pkg.national_tracking]
                );
                if (npr.rows[0]?.pieces != null) nationalPieces = Number(npr.rows[0].pieces);
            } catch { /* tabla pqtx_shipments opcional / no crítico */ }
        }

        // Aéreo/TDI: air_sale_price está en USD (kg × tarifa USD). Para el total en
        // MXN se convierte con el TC. Si la guía ya está costeada, assigned_cost_mxn
        // ya trae el MXN; si NO, se estima con el TC aéreo vigente.
        let airTc = parseFloat(pkg.registered_exchange_rate) || 0;
        const isAirSvc = ['AIR_CHN_MX', 'TDI_EXPRESS', 'TDI_AEREO'].includes(String(pkg.service_type || '').toUpperCase());
        if (!airTc && (parseFloat(pkg.air_sale_price) || 0) > 0) {
            try {
                const cfgSvc = isAirSvc ? 'tdi' : null;
                if (cfgSvc) {
                    const tcr = await pool.query(`SELECT tipo_cambio_final FROM exchange_rate_config WHERE servicio = $1 AND estado = true LIMIT 1`, [cfgSvc]);
                    airTc = parseFloat(tcr.rows[0]?.tipo_cambio_final) || 0;
                }
            } catch { /* TC opcional */ }
        }
        // Costo por kg (USD): el master no lo guarda; se toma de una caja hija (moda).
        let airPerKgUsd = parseFloat(pkg.air_price_per_kg) || 0;
        if (isAirSvc && !airPerKgUsd) {
            try {
                const pkr = await pool.query(
                    `SELECT MODE() WITHIN GROUP (ORDER BY air_price_per_kg) AS per_kg
                       FROM packages WHERE master_id = $1 AND air_price_per_kg IS NOT NULL`,
                    [pkg.id]
                );
                airPerKgUsd = parseFloat(pkr.rows[0]?.per_kg) || 0;
            } catch { /* opcional */ }
        }

        // 🏷️ Procedencia de la guía nacional (etiquetado): generada o subida,
        // cuándo y por quién. Si el actor es el cliente dueño (rol 'client') se
        // muestra "Cliente"; si es staff/asesor, su nombre.
        let nationalLabelInfo: any = null;
        if (pkg.national_label_source || pkg.national_label_at || pkg.national_label_actor_id) {
            let actorName: string | null = null;
            let actorKind: 'cliente' | 'asesor' = 'cliente';
            if (pkg.national_label_actor_id) {
                try {
                    const ar = await pool.query(`SELECT full_name, role FROM users WHERE id = $1`, [pkg.national_label_actor_id]);
                    const a = ar.rows[0];
                    const esCliente = !a || String(a.role || '').toLowerCase() === 'client' || Number(pkg.national_label_actor_id) === Number(pkg.user_id);
                    actorKind = esCliente ? 'cliente' : 'asesor';
                    actorName = esCliente ? 'Cliente' : (a?.full_name || 'Asesor');
                } catch { actorName = 'Cliente'; }
            } else {
                actorName = 'Cliente';
            }
            nationalLabelInfo = {
                source: pkg.national_label_source || null, // 'generated' | 'uploaded'
                at: pkg.national_label_at || null,
                actorKind,
                actorName,
            };
        }

        // 🎁 Kit de Bienvenida (SOLO guías USK): producto que el cliente eligió
        // en su kit (nombre + foto). Se liga por welcome_kit_requests.usa_tracking.
        let kitProduct: any = null;
        if (/^USK-/i.test(String(pkg.tracking_internal || ''))) {
            try {
                const kr = await pool.query(
                    `SELECT pr.name, pr.photos
                       FROM welcome_kit_requests k
                       JOIN welcome_kit_products pr ON pr.id = k.selected_product_id
                      WHERE k.usa_tracking = $1
                      ORDER BY k.id DESC LIMIT 1`,
                    [pkg.tracking_internal]);
                if (kr.rows[0]) {
                    const raw = kr.rows[0].photos;
                    const photos = Array.isArray(raw) ? raw : (typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return []; } })() : []);
                    const firstKey = photos[0] || null;
                    const { signS3UrlIfNeeded: signKit } = await import('./s3Service');
                    kitProduct = {
                        name: kr.rows[0].name || null,
                        photo: firstKey ? ((await signKit(firstKey)) || firstKey) : null,
                    };
                }
            } catch (e) { console.warn('[getShipmentByTracking] kitProduct:', (e as Error).message); }
        }

        // Cargos extra y descuentos de la guia.
        //
        // El "Total a cobrar" de esta consulta se armaba con venta + garantia +
        // paqueteria y nada mas, asi que un cargo extra no aparecia por ningun
        // lado: la guia decia $3,652.75 mientras su saldo -y su orden- ya iban en
        // $5,652.75. Cuando el flete de una guia multipieza se cobra como cargo
        // extra, que es como la operacion lo resuelve hoy, el asesor veia la
        // cotizacion sin un peso de entrega (tarea 1110).
        //
        // Se mira igual que la cuenta de la orden: los cargos de la guia Y los de
        // sus cajas, y fuera los que ya se cobran por su propia orden CEX.
        let ajustesGuia: Array<{ tipo: string; monto: number; moneda: string; concepto: string | null; fecha: any }> = [];
        let ajustesNetoGuia = 0;
        try {
            const { getUsdToMxnRate } = await import('./customerServiceController');
            const tcAj = await getUsdToMxnRate();
            const ajRes = await pool.query(
                `SELECT aj.tipo, aj.monto, COALESCE(aj.moneda, 'MXN') AS moneda, aj.concepto, aj.fecha_registro
                   FROM guias_ajustes_financieros aj
                  WHERE aj.activo = TRUE
                    AND COALESCE(aj.payment_reference, '') = ''
                    AND aj.guia_tracking IN (
                      SELECT p.tracking_internal FROM packages p
                       WHERE p.id = $1 OR p.master_id = $1)
                  ORDER BY aj.id`,
                [pkg.id]);
            ajustesGuia = ajRes.rows.map((r: any) => ({
                tipo: r.tipo,
                monto: Number(r.monto) || 0,
                moneda: String(r.moneda || 'MXN').toUpperCase(),
                concepto: r.concepto || null,
                fecha: r.fecha_registro || null,
            }));
            ajustesNetoGuia = Math.round(ajustesGuia.reduce((suma, r) => {
                const enMxn = r.moneda === 'USD' && Number(tcAj) > 0 ? r.monto * Number(tcAj) : r.monto;
                return suma + (r.tipo === 'descuento' ? -enMxn : enMxn);
            }, 0) * 100) / 100;
        } catch (ajErr: any) {
            console.warn('[getShipmentByTracking] cargos extra de la guia:', ajErr?.message);
        }

        // "Total a cobrar" del rastreo (hoisted para que total y saldo salgan de la
        // MISMA cifra y no se contradigan). Ver notas abajo en totalCost.
        const svcCalc = String(pkg.service_type || '').toUpperCase();
        const esAereoOTDICalc = ['AIR_CHN_MX', 'TDI_EXPRESS', 'TDI_AEREO'].includes(svcCalc);
        const totalCobrarCalc: number | null = (() => {
            // Fuente única (1244): una guía cuya ORDEN es de una sola guía usa el
            // total GUARDADO de la orden, no el recálculo.
            if (ordenEsUnaGuia && ordenTotalGuardado != null) return ordenTotalGuardado;
            const tc = parseFloat(pkg.registered_exchange_rate) || 0;
            const ventaMxn = (parseFloat(pkg.pobox_venta_usd) || 0) * tc;
            const gex = parseFloat(pkg.gex_total_cost) || 0;
            const envio = parseFloat(pkg.national_shipping_cost) || 0;
            const assigned = parseFloat(pkg.assigned_cost_mxn) || 0;
            // Pick-up en mostrador: el cliente NO paga el flete a México porque el
            // paquete nunca viaja; se cobra solo la maniobra que quedó guardada.
            const esPickup = String(pkg.status || '') === 'ready_pickup'
                || /pick\s*_?up/i.test(String(pkg.national_carrier || pkg.carrier || ''));
            if (esPickup) return assigned > 0 ? assigned : (envio > 0 ? envio : null);
            // Aéreo China / TDI: el precio AUTORITATIVO es air_sale_price (USD) × TC,
            // igual que totalCanonicoDeOrden (1272). NO se confía en assigned_cost_mxn:
            // en estas guías se queda stale (p. ej. el piso $400 de Paquete Express)
            // aunque air_sale_price ya tenga el precio real. Solo se cae a
            // assigned_cost_mxn si no hay air_sale_price. La última milla va incluida,
            // así que no se suma envío nacional.
            const airSaleMxnAuth = (parseFloat(pkg.air_sale_price) || 0) * airTc;
            let base: number;
            if (esAereoOTDICalc) {
                base = airSaleMxnAuth > 0 ? airSaleMxnAuth : assigned;
            } else {
                const airSaleMxn = assigned > 0 ? 0 : airSaleMxnAuth;
                const computed = ventaMxn + airSaleMxn + gex + envio;
                base = Math.max(computed, assigned);
            }
            // Cargos extra y descuentos activos también cuentan (tarea 1110).
            const total = base + ajustesNetoGuia;
            return total > 0 ? total : null;
        })();
        const clientPaidCalc = pkg.client_paid === true;

        res.json({
            success: true,
            shipment: {
                master: { id: pkg.id, tracking: (pkg.child_no && /^AIR/i.test(String(pkg.child_no))) ? pkg.child_no : pkg.tracking_internal, trackingProvider: pkg.tracking_provider || aggregatedOriginGuides,
                    nationalLabelInfo,
                    kitProduct,
                    serviceType: pkg.service_type || null,
                    airTracking: airFno,
                    originCarrier: pkg.origin_carrier || aggregatedOriginCarrier || null,
                    trackingCourier: pkg.tracking_provider || aggregatedOriginGuides, // TDI Express: agregado de cajas hijas
                    // 🧾 Orden de pago registrada que contiene esta guía (RO-/PP-).
                    paymentOrderRef,
                    // 🚫 Si el usuario rastreó una referencia de orden cancelada/expirada,
                    //    exponemos sus datos para avisarlo en el rastreo.
                    searchedOrder,
                    // Método de pago elegido por el cliente en la orden
                    // (cash, transferencia, paypal, card, credit, wallet…)
                    paymentMethod: paymentMethodRef,
                    description: pkg.description, weight: pkg.weight ? parseFloat(pkg.weight) : null,
                    // Aéreo China guarda las medidas en long_cm/width_cm/height_cm;
                    // PO Box/TDX en pkg_length/pkg_width/pkg_height. Fallback entre ambos.
                    length: pkg.pkg_length != null ? parseFloat(pkg.pkg_length) : (pkg.long_cm != null ? parseFloat(pkg.long_cm) : null),
                    width: pkg.pkg_width != null ? parseFloat(pkg.pkg_width) : (pkg.width_cm != null ? parseFloat(pkg.width_cm) : null),
                    height: pkg.pkg_height != null ? parseFloat(pkg.pkg_height) : (pkg.height_cm != null ? parseFloat(pkg.height_cm) : null),
                    declaredValue: pkg.declared_value ? parseFloat(pkg.declared_value) : null,
                    isMaster: pkg.is_master, totalBoxes: pkg.total_boxes || 1,
                    status: pkg.status, statusLabel: getStatusLabel(pkg.status, pkg.national_carrier),
                    receivedAt: pkg.received_at, deliveredAt: pkg.delivered_at,
                    // 📋 Evidencia de entrega (capturada por el repartidor al confirmar)
                    deliveryRecipientName: pkg.delivery_recipient_name || null,
                    deliverySignature: pkg.delivery_signature || null,
                    // delivery_photo puede ser base64 (legacy) o URL de S3 (migrado):
                    // signImg presigna las URLs de S3 y deja pasar el base64 intacto.
                    deliveryPhoto: (await signImg(pkg.delivery_photo)) || null,
                    deliveryNotes: pkg.delivery_notes || null,
                    driverName: pkg.driver_full_name || null,
                    vehicleNumber: pkg.vehicle_economic_number || null,
                    vehiclePlates: pkg.vehicle_license_plates || null,
                    destinationCity: destCityFull, destinationCountry: destCountry, destinationCode,
                    nationalCarrier: pkg.national_carrier || null,
                    nationalTracking: shortPqtxTracking(pkg.national_tracking),
                    nationalLabelUrl: pkg.national_label_url || null,
                    nationalPieces,
                    internationalTracking: pkg.international_tracking || null,
                    // 🎯 Si el usuario rastreó una guía hija (pkg.master_id existe),
                    //   exponemos scannedBox para que el frontend oculte costos agregados
                    //   y muestre "Consulta guía master".
                    scannedBox: pkg.master_id ? {
                        boxNumber: pkg.box_number || 1,
                        tracking: pkg.tracking_internal,
                        masterTracking: pkg._master_tracking_internal || null,
                        weight: pkg.weight != null ? parseFloat(pkg.weight) : null,
                        length: pkg.pkg_length != null ? parseFloat(pkg.pkg_length) : (pkg.long_cm != null ? parseFloat(pkg.long_cm) : null),
                        width: pkg.pkg_width != null ? parseFloat(pkg.pkg_width) : (pkg.width_cm != null ? parseFloat(pkg.width_cm) : null),
                        height: pkg.pkg_height != null ? parseFloat(pkg.pkg_height) : (pkg.height_cm != null ? parseFloat(pkg.height_cm) : null),
                        captured: !!(pkg.weight && (pkg.pkg_length || pkg.long_cm) && (pkg.pkg_width || pkg.width_cm) && (pkg.pkg_height || pkg.height_cm)),
                    } : null,
                    // Foto del paquete (PO Box scan o foto MoJie del flujo China)
                    imageUrl: resolvedImageUrl,
                    paymentStatus: pkg.payment_status || null,
                    clientPaid: (ordenEsUnaGuia && ordenTotalGuardado != null) ? ordenPagadaGuardado : (pkg.client_paid === true),
                    clientPaidAt: pkg.client_paid_at || null,
                    consolidationId: pkg.consolidation_id || null,
                    // ETA marítimo: se asigna a la semana/contenedor (containers.eta).
                    eta: pkg.container_eta || null,
                    containerWeek: pkg.container_week ?? null,
                    // Contenedor asignado (para mostrar "CONTENEDOR ASIGNADO" en el rastreo).
                    containerNumber: pkg.container_number || null,
                    blNumber: pkg.bl_number || null,
                    lastTrackingStatus: pkg.last_tracking_status || null,
                    lastTrackingDetail: pkg.last_tracking_detail || null,
                    lastTrackingDate: pkg.last_tracking_date || null,
                    missingOnArrival: pkg.missing_on_arrival_eff === true || pkg.missing_on_arrival === true,
                    isLost: pkg.is_lost_eff === true || pkg.is_lost === true,
                    // "Total a cobrar" = lo que debe pagar el cliente. ANTES se
                    // mapeaba por error a gex_total_cost (daba $0 si no había GEX
                    // aunque hubiera venta). Ahora: venta (PO Box USD × TC) + GEX +
                    // paquetería nacional; si hay un assigned_cost_mxn guardado mayor
                    // (servicios no-PO Box: marítimo/aéreo/DHL), se usa ese.
                    totalCost: totalCobrarCalc,
                    ajustes: ajustesGuia.length > 0 ? ajustesGuia : null,
                    ajustesNeto: ajustesGuia.length > 0 ? ajustesNetoGuia : null,
                    // Aqui el total YA los trae dentro, asi que el desglose los
                    // imprime ARRIBA del total y no debajo, donde se leerian como
                    // algo que todavia hay que sumarle.
                    ajustesEnTotal: ajustesGuia.length > 0 ? true : null,
                    poboxCostUsd: pkg.pobox_cost_usd ? parseFloat(pkg.pobox_cost_usd) : null,
                    // Costos visibles solo para super_admin/admin/director/customer_service en frontend
                    nationalLabelCost: pkg.national_shipping_cost != null ? parseFloat(pkg.national_shipping_cost) : null,
                    nationalLabelCostPerBox: (() => {
                        const total = parseFloat(pkg.national_shipping_cost);
                        const boxes = pkg.total_boxes || (children?.length || 1);
                        if (!isFinite(total) || total <= 0 || !boxes || boxes <= 1) return null;
                        return total / boxes;
                    })(),
                    // Información del envío PQTX cuando hay vínculo estructural (varios packages compartiendo guía)
                    pqtxShipment: null,
                    // Total real cobrado por la API de Paquete Express (visible solo para admin/super_admin en frontend)
                    pqtxApiTotal,
                    // 💰 Re-significados (post-migración pobox_provider_cost):
                    //   pobox_service_cost      = PRECIO VENTA MXN (lo que cobra al cliente)
                    //   pobox_provider_cost_mxn = COSTO INTERNO MXN (lo que paga el proveedor)
                    //   pobox_cost_usd          = espejo de pobox_provider_cost_usd (deprecado)
                    poboxServiceCost: pkg.pobox_service_cost != null ? parseFloat(pkg.pobox_service_cost) : null,
                    poboxProviderCostMxn: pkg.pobox_provider_cost_mxn != null ? parseFloat(pkg.pobox_provider_cost_mxn) : null,
                    poboxProviderCostUsd: pkg.pobox_provider_cost_usd != null ? parseFloat(pkg.pobox_provider_cost_usd) : null,
                    poboxVentaUsd: pkg.pobox_venta_usd != null ? parseFloat(pkg.pobox_venta_usd) : null,
                    poboxTarifaNivel: pkg.pobox_tarifa_nivel != null ? Number(pkg.pobox_tarifa_nivel) : null,
                    registeredExchangeRate: pkg.registered_exchange_rate != null ? parseFloat(pkg.registered_exchange_rate) : null,
                    // GEX (paquetería garantizada) — costos contratados
                    hasGex: pkg.has_gex === true,
                    gexTotalCost: pkg.gex_total_cost != null ? parseFloat(pkg.gex_total_cost) : null,
                    gexInsuranceCost: pkg.gex_insurance_cost != null ? parseFloat(pkg.gex_insurance_cost) : null,
                    gexFixedCost: pkg.gex_fixed_cost != null ? parseFloat(pkg.gex_fixed_cost) : null,
                    declaredValueMxn: pkg.declared_value_mxn != null ? parseFloat(pkg.declared_value_mxn) : null,
                    gexFolio: pkg.gex_folio || null,
                    totalBoxesCount: pkg.total_boxes || (children?.length || 1),
                    assignedCostMxn: pkg.assigned_cost_mxn != null ? parseFloat(pkg.assigned_cost_mxn) : null,
                    // Aéreo/TDI: desglose para Cajito (CW, costo por kg USD, TC aplicado).
                    airChargeableWeight: pkg.air_chargeable_weight != null ? parseFloat(pkg.air_chargeable_weight) : null,
                    airPricePerKgUsd: airPerKgUsd > 0 ? airPerKgUsd : null,
                    airSalePriceUsd: pkg.air_sale_price != null ? parseFloat(pkg.air_sale_price) : null,
                    airExchangeRate: airTc > 0 ? airTc : null,
                    // Fuente única (1244): en una orden de una sola guía, pagado y
                    // saldo salen del total GUARDADO, no del recálculo del paquete.
                    montoPagado: (ordenEsUnaGuia && ordenTotalGuardado != null)
                        ? (ordenPagadaGuardado ? ordenTotalGuardado : 0)
                        : (pkg.monto_pagado != null ? parseFloat(pkg.monto_pagado) : null),
                    // En aéreo/TDI sin orden guardada el saldo del paquete queda stale
                    // (el piso $400) y contradecía el total ya corregido (1272): si no
                    // está pagada, el saldo es el total a cobrar recalculado.
                    saldoPendiente: (ordenEsUnaGuia && ordenTotalGuardado != null)
                        ? (ordenPagadaGuardado ? 0 : ordenTotalGuardado)
                        : (esAereoOTDICalc && totalCobrarCalc != null)
                            ? (clientPaidCalc ? 0 : totalCobrarCalc)
                            : (pkg.saldo_pendiente != null ? parseFloat(pkg.saldo_pendiente) : null),
                    currentBranch: (() => {
                        // Determinar ubicación real según status (master o hijas) y warehouse_location.
                        // PRIORIDAD: el `status` manda sobre `warehouse_location`, ya que
                        // el campo wl puede quedar desincronizado cuando un master pasa de
                        // USA a MX y solo se actualizan las hijas (caso real US-3856078504).
                        const wl = String(pkg.warehouse_location || '').toLowerCase();
                        const masterSt = String(pkg.status || '').toLowerCase();

                        const isMxStatus = (st: string): boolean => {
                            // Excluir explicitamente los status de China (received_china, received_china_air, received_china_sea, etc.)
                            if (st.includes('china') || st === 'at_port' || st === 'customs_china' || st === 'in_transit_china') {
                                return false;
                            }
                            return st.startsWith('received_') ||
                                st === 'out_for_delivery' ||
                                st === 'ready_pickup' ||
                                st === 'returned_to_warehouse' ||
                                st === 'delivered';
                        };

                        const isChinaStatus = (st: string): boolean =>
                            st.includes('china') || st === 'received_origin' || st === 'at_port';

                        // Si master O cualquier hija ya tiene status de MX, el envío está en MX
                        const masterInMx = isMxStatus(masterSt);
                        const anyChildInMx = (children || []).some((c: any) => isMxStatus(String(c.status || '').toLowerCase()));
                        const masterInChina = isChinaStatus(masterSt);
                        const anyChildInChina = (children || []).some((c: any) => isChinaStatus(String(c.status || '').toLowerCase()));
                        const inChina = masterInChina || anyChildInChina || wl === 'china_air' || wl === 'china_sea';
                        const inMx = !inChina && (masterInMx || anyChildInMx || wl === 'mx_cedis' || wl === 'mx_national');

                        if (inChina) {
                            // Diferenciar aérea vs marítima
                            const isSea = masterSt.includes('sea') || wl === 'china_sea' ||
                                (children || []).some((c: any) => String(c.status || '').toLowerCase().includes('sea'));
                            if (isSea) {
                                return { id: 0, code: 'CHN-SEA', name: 'Bodega China (Marítima)' };
                            }
                            return { id: 0, code: 'CHN-GZ', name: 'CEDIS Guangzhou (Aérea)' };
                        }

                        if (inMx) {
                            if (pkg.branch_id_val) {
                                return {
                                    id: pkg.branch_id_val,
                                    code: pkg.branch_code || null,
                                    name: pkg.branch_name || null,
                                };
                            }
                            // Fallback: status MX pero sin branch_id → CEDIS por defecto
                            return { id: 0, code: 'CEDIS-MTY', name: 'CEDIS Monterrey' };
                        }

                        if (wl === 'usa_pobox' || (wl !== '' && wl.startsWith('usa'))) {
                            return {
                                id: 0,
                                code: 'POBOX-USA',
                                name: 'PO Box Hidalgo TX (USA)',
                            };
                        }
                        if (wl === 'china_air') {
                            return { id: 0, code: 'CHN-AIR', name: 'Bodega China (Aérea)' };
                        }
                        if (wl === 'china_sea') {
                            return { id: 0, code: 'CHN-SEA', name: 'Bodega China (Marítima)' };
                        }
                        // Sin pistas: usar branch_id si existe
                        if (pkg.branch_id_val) {
                            return {
                                id: pkg.branch_id_val,
                                code: pkg.branch_code || null,
                                name: pkg.branch_name || null,
                            };
                        }
                        return null;
                    })(),
                    nationalDeliveryZip: pkg.national_delivery_zip || null,
                    assignedAddress: pkg.assigned_address_id ? {
                        id: pkg.assigned_address_id,
                        alias: pkg.addr_alias,
                        recipientName: pkg.addr_recipient,
                        street: pkg.addr_street,
                        exterior: pkg.addr_ext,
                        interior: pkg.addr_int,
                        neighborhood: pkg.addr_neighborhood,
                        city: pkg.addr_city,
                        state: pkg.addr_state,
                        zip: pkg.addr_zip,
                        phone: pkg.addr_phone,
                        reference: pkg.addr_reference,
                        carrierConfig: pkg.addr_carrier_config,
                        isOcurre: pkg.addr_is_ocurre === true,
                        // Quién puso las instrucciones (cliente vs asesor/staff) y cuándo.
                        assignedAt: pkg.instructions_assigned_at || null,
                        assignedByName: pkg.instr_by_name || null,
                        assignedBySource: pkg.instructions_assigned_by_id
                            ? ((String(pkg.instr_by_role || '') === 'client' || Number(pkg.instructions_assigned_by_id) === Number(pkg.user_id)) ? 'cliente' : 'asesor')
                            : null,
                    } : null,
                    deliveryDocuments: {
                        factura: latestDocByType.factura_embarque
                            ? {
                                url: latestDocByType.factura_embarque.file_url,
                                filename: latestDocByType.factura_embarque.original_filename,
                                uploadedAt: latestDocByType.factura_embarque.created_at,
                            }
                            : null,
                        constancia: latestDocByType.constancia_fiscal
                            ? {
                                url: latestDocByType.constancia_fiscal.file_url,
                                filename: latestDocByType.constancia_fiscal.original_filename,
                                uploadedAt: latestDocByType.constancia_fiscal.created_at,
                            }
                            : null,
                        guiaExterna: latestDocByType.guia_externa
                            ? {
                                url: latestDocByType.guia_externa.file_url,
                                filename: latestDocByType.guia_externa.original_filename,
                                uploadedAt: latestDocByType.guia_externa.created_at,
                            }
                            : null,
                    },
                },
                children: children.map(c => ({ id: c.id, tracking: (c.child_no && /^AIR/i.test(String(c.child_no))) ? c.child_no : c.tracking_internal, boxNumber: c.box_number,
                    trackingCourier: c.tracking_provider, // Tracking del courier (Amazon, USPS, etc)
                    weight: parseFloat(c.weight), dimensions: { length: parseFloat(c.pkg_length),
                        width: parseFloat(c.pkg_width), height: parseFloat(c.pkg_height),
                        formatted: formatDimensions(parseFloat(c.pkg_length), parseFloat(c.pkg_width), parseFloat(c.pkg_height)) },
                    status: c.status, imageUrl: c.image_url || null,
                    nationalTracking: shortPqtxTracking(c.national_tracking),
                    nationalLabelUrl: c.national_label_url || null,
                    nationalCarrier: c.national_carrier || null,
                    // 💰 Tarifa PO Box por hija (para desglose en scanner multisucursal)
                    poboxTarifaNivel: c.pobox_tarifa_nivel != null ? Number(c.pobox_tarifa_nivel) : null,
                    poboxVentaUsd: c.pobox_venta_usd != null ? parseFloat(c.pobox_venta_usd) : null,
                    poboxServiceCost: c.pobox_service_cost != null ? parseFloat(c.pobox_service_cost) : null })),
                labels,
                // Embarque aéreo: cuántas cajas trae y cuál es su código, para que
                // al escanear cualquiera de ellas la pantalla pueda decir que no
                // viene sola. Sólo se manda cuando de verdad son varias.
                airGroup: hermanosAereo.length > 1
                    ? { code: grupoAereo, boxes: hermanosAereo.length }
                    : null,
                client: pkg.user_id
                    ? {
                        id: pkg.user_id, name: pkg.full_name || 'Sin nombre', email: pkg.email || '',
                        boxId: pkg.user_box_id || 'N/A',
                        shippingMark: pkg.box_id || childBoxId || null,
                        // Estado de verificación KYC del cliente
                        isVerified: pkg.user_is_verified === true
                            || ['verified', 'approved'].includes(String(pkg.user_verification_status || '').toLowerCase()),
                        verificationStatus: pkg.user_verification_status || null,
                        advisor: pkg.advisor_name ? { id: pkg.advisor_id, name: pkg.advisor_name } : null,
                      }
                    : {
                        id: 0, name: resolvedName, email: '', boxId: resolvedBoxId,
                        shippingMark: pkg.box_id || childBoxId || null,
                        isVerified: false,
                        verificationStatus: null,
                        advisor: null,
                      }
            }
        });
    } catch (error) {
        console.error('Error:', error);
        res.status(500).json({ error: 'Error al buscar' });
    }
};

// ============ ACTUALIZAR ESTADO ============
export const updateShipmentStatus = async (req: Request, res: Response): Promise<void> => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const { status, notes } = req.body;
        const validStatuses: PackageStatus[] = ['received', 'received_mty', 'in_transit', 'customs', 'ready_pickup', 'out_for_delivery', 'shipped', 'returned_to_warehouse', 'delivered', 'reempacado', 'processing'];
        
        if (!validStatuses.includes(status)) {
            res.status(400).json({ error: 'Estado inválido', validStatuses });
            return;
        }

        await client.query('BEGIN');

        const pkgResult = await client.query('SELECT * FROM packages WHERE id = $1', [id]);
        if (pkgResult.rows.length === 0) {
            await client.query('ROLLBACK');
            res.status(404).json({ error: 'No encontrado' });
            return;
        }

        const pkg = pkgResult.rows[0];

        let updateQuery = `UPDATE packages SET status = $1, updated_at = CURRENT_TIMESTAMP`;
        const updateParams: (string | number)[] = [status];
        
        if (status === 'delivered') updateQuery += `, delivered_at = CURRENT_TIMESTAMP`;
        if (notes) { updateParams.push(notes); updateQuery += `, notes = COALESCE(notes, '') || E'\\n' || $${updateParams.length}`; }
        
        updateParams.push(Number(id));
        updateQuery += ` WHERE id = $${updateParams.length}`;

        await client.query(updateQuery, updateParams);

        const changedBy = (req as any)?.user?.userId || null;
        const statusNote = notes
            ? `Cambio de estado manual a ${getStatusLabel(status)}. ${notes}`
            : `Cambio de estado manual a ${getStatusLabel(status)}`;

        try {
            await client.query(
                `INSERT INTO package_history (package_id, status, notes, created_by, created_at)
                 VALUES ($1, $2, $3, $4, NOW())`,
                [Number(id), status, statusNote, changedBy]
            );
        } catch (historyError) {
            console.warn('No se pudo registrar package_history en updateShipmentStatus:', historyError);
        }

        if (pkg.is_master) {
            await client.query(`UPDATE packages SET status = $1, updated_at = CURRENT_TIMESTAMP
                ${status === 'delivered' ? ', delivered_at = CURRENT_TIMESTAMP' : ''} WHERE master_id = $2`, [status, id]);

            try {
                await client.query(
                    `INSERT INTO package_history (package_id, status, notes, created_by, created_at)
                     SELECT p.id, $2, $3, $4, NOW()
                     FROM packages p
                     WHERE p.master_id = $1`,
                    [Number(id), status, `Cambio heredado desde guía master a ${getStatusLabel(status)}`, changedBy]
                );
            } catch (historyError) {
                console.warn('No se pudo registrar package_history para guías hijas en updateShipmentStatus:', historyError);
            }
        }

        // ── Propagación HIJA → MASTER ─────────────────────────────────────────
        // Cuando la guía actualizada es una hija (pkg.master_id), recalculamos
        // el estado efectivo del master como el estado MENOS avanzado entre sus
        // hijas. Evita que el master quede "stale" (p.ej. 'received_mty')
        // mientras todas sus hijas ya están 'shipped'.
        if (pkg.master_id) {
            try {
                const aggRes = await client.query(
                    `SELECT c.status::text AS status
                       FROM packages c
                      WHERE c.master_id = $1
                      ORDER BY
                        CASE c.status::text
                          WHEN 'pending' THEN 0
                          WHEN 'registered' THEN 0
                          WHEN 'received_china' THEN 1
                          WHEN 'received_origin' THEN 1
                          WHEN 'received' THEN 2
                          WHEN 'in_transit' THEN 3
                          WHEN 'customs' THEN 3
                          WHEN 'consolidated' THEN 3
                          WHEN 'received_mty' THEN 4
                          WHEN 'received_cdmx' THEN 4
                          WHEN 'received_gdl' THEN 4
                          WHEN 'received_qro' THEN 4
                          WHEN 'received_pue' THEN 4
                          WHEN 'received_tij' THEN 4
                          WHEN 'received_mid' THEN 4
                          WHEN 'received_cun' THEN 4
                          WHEN 'received_leo' THEN 4
                          WHEN 'received_hgo' THEN 4
                          WHEN 'received_cc' THEN 4
                          WHEN 'reempacado' THEN 4
                          WHEN 'shipped' THEN 5
                          WHEN 'ready_pickup' THEN 6
                          WHEN 'out_for_delivery' THEN 7
                          WHEN 'delivered' THEN 8
                          WHEN 'returned_to_warehouse' THEN 9
                          WHEN 'lost' THEN 9
                          ELSE 99
                        END ASC,
                        c.updated_at ASC
                      LIMIT 1`,
                    [pkg.master_id]
                );
                const aggStatus: string | undefined = aggRes.rows[0]?.status;
                if (aggStatus) {
                    const masterRes = await client.query(
                        `SELECT id, status::text AS status FROM packages WHERE id = $1`,
                        [pkg.master_id]
                    );
                    const masterCurrentStatus = masterRes.rows[0]?.status;
                    if (masterCurrentStatus && masterCurrentStatus !== aggStatus) {
                        await client.query(
                            `UPDATE packages
                                SET status = $1::package_status,
                                    updated_at = CURRENT_TIMESTAMP
                                    ${aggStatus === 'delivered' ? ', delivered_at = COALESCE(delivered_at, CURRENT_TIMESTAMP)' : ''}
                              WHERE id = $2`,
                            [aggStatus, pkg.master_id]
                        );
                        try {
                            await client.query(
                                `INSERT INTO package_history (package_id, status, notes, created_by, created_at)
                                 VALUES ($1, $2, $3, $4, NOW())`,
                                [
                                    pkg.master_id,
                                    aggStatus,
                                    `Estado agregado desde guías hijas: ${getStatusLabel(aggStatus)}`,
                                    changedBy,
                                ]
                            );
                        } catch (historyError) {
                            console.warn('No se pudo registrar package_history para propagación hija→master:', historyError);
                        }
                    }
                }
            } catch (aggError) {
                console.warn('No se pudo propagar estado hija→master:', aggError);
            }
        }

        await client.query('COMMIT');

        res.json({ success: true, message: `Estado: ${getStatusLabel(status)}`,
            package: { id: pkg.id, tracking: pkg.tracking_internal, status, statusLabel: getStatusLabel(status), isMaster: pkg.is_master }
        });

        // Notificar al cliente cuando el paquete es entregado
        if (status === 'delivered' && pkg.user_id) {
            const svcLabels: Record<string, string> = { POBOX_USA: 'PO Box USA', AIR_CHN_MX: 'Aéreo China', SEA_CHN_MX: 'Marítimo China', AA_DHL: 'DHL' };
            const svcLabel = svcLabels[pkg.service_type] || pkg.service_type || 'EntregaX';
            const svcKey = pkg.service_type === 'POBOX_USA' ? 'notif_pobox'
                : pkg.service_type === 'AIR_CHN_MX' ? 'notif_air'
                : pkg.service_type === 'SEA_CHN_MX' ? 'notif_maritime'
                : pkg.service_type === 'AA_DHL' ? 'notif_dhl'
                : 'notif_push';

            pool.query(
                `SELECT u.notif_push, u.notif_whatsapp, u.${svcKey} AS notif_service,
                        u.phone, u.phone_verified, u.whatsapp_verified, u.full_name
                 FROM users u WHERE u.id = $1`,
                [pkg.user_id]
            ).then(async (prefRow: any) => {
                const prefs = prefRow.rows[0] || {};
                const notifTitle = `🎉 ¡Paquete entregado! · ${svcLabel}`;
                const notifBody = `Tu paquete ${pkg.tracking_internal} ha sido entregado exitosamente.`;
                const notifData = { screen: 'Home', tracking: pkg.tracking_internal };

                const { createCustomNotification } = await import('./notificationController');
                await createCustomNotification(pkg.user_id, notifTitle, notifBody, 'success', 'package', notifData);

                if (prefs.notif_push !== false && prefs.notif_service !== false) {
                    const { sendPushToUsers } = await import('./pushService');
                    await sendPushToUsers([pkg.user_id], { title: notifTitle, body: notifBody, data: notifData, notificationType: 'package_delivered' });
                }

                if (prefs.notif_whatsapp !== false && (prefs.phone_verified === true || prefs.whatsapp_verified === true) && prefs.notif_service !== false && prefs.phone) {
                    const { sendTemplate } = await import('./whatsappService').catch(() => ({ sendTemplate: undefined })) as any;
                    if (typeof sendTemplate === 'function') {
                        const firstName = (prefs.full_name || '').split(' ')[0] || 'Cliente';
                        await sendTemplate({
                            to: prefs.phone,
                            template: process.env.WHATSAPP_PACKAGE_DELIVERED_TEMPLATE || 'paquete_entregado',
                            languageCode: 'es_MX',
                            parameters: [firstName, pkg.tracking_internal],
                        }).catch(() => {});
                    }
                }
            }).catch((e: any) => console.warn('[notif] delivered notify failed:', e?.message));
        }

    } catch (error: any) {
        try { await client.query('ROLLBACK'); } catch { /* noop */ }
        console.error('[updateShipmentStatus] Error:', {
            message: error?.message,
            code: error?.code,
            detail: error?.detail,
            constraint: error?.constraint,
            column: error?.column,
            table: error?.table,
            stack: error?.stack,
        });
        res.status(500).json({
            error: 'Error al actualizar',
            detail: error?.message || String(error),
            code: error?.code,
        });
    } finally {
        client.release();
    }
};

const formatStatusLabelForMovement = (status: string | null | undefined): string => {
    if (!status) return 'Sin estado';
    const labels: Record<string, string> = {
        // PO Box USA
        received: 'Recibido Hidalgo TX',
        received_mty: 'Recibido MTY',
        in_transit: 'En tránsito',
        ready_pickup: 'Listo para recoger',
        out_for_delivery: 'En ruta',
        returned_to_warehouse: 'Devuelto a bodega',
        delivered: 'Entregado',
        reempacado: 'Reempacado',
        // AIR China
        received_origin: '📦 En Bodega China',
        received_china: '📦 Recibido China',
        at_customs: '🛃 En Aduana',
        customs: '📋 Guía Impresa',
        customs_mx: '🛃 Aduana México',
        processing: '📋 Procesando',
        in_transit_mx: '🚛 En Ruta a CEDIS',
        in_transit_mty: '🚚 En Tránsito a MTY',
        received_cedis: '✅ Recibido CEDIS MTY',
        shipped: '📤 Enviado',
    };
    return labels[status] || status;
};

const getPackageMovementsBaseByTracking = async (tracking: string) => {
    const result = await pool.query(
        `SELECT p.id, p.user_id, p.box_id, p.status, p.created_at, p.updated_at, p.tracking_internal, p.tracking_provider,
                p.is_master, p.current_branch_id, p.warehouse_location, p.service_type,
                b.name AS current_branch_name, b.code AS current_branch_code
         FROM packages p
         LEFT JOIN branches b ON b.id = p.current_branch_id
         WHERE UPPER(p.tracking_internal) = UPPER($1)
            OR UPPER(COALESCE(p.tracking_provider, '')) = UPPER($1)
         LIMIT 1`,
        [tracking]
    );

    return result.rows[0] || null;
};

const getMaritimeOrderBaseByTracking = async (tracking: string) => {
    const result = await pool.query(
        `SELECT mo.id,
                mo.user_id,
                mo.ordersn,
                mo.shipping_mark,
                mo.status,
                mo.created_at,
                mo.updated_at,
                mo.last_tracking_status,
                mo.last_tracking_detail,
                mo.last_tracking_date
         FROM maritime_orders mo
         WHERE UPPER(mo.ordersn) = UPPER($1)
         LIMIT 1`,
        [tracking]
    );

    if (result.rows[0]) return result.rows[0];

    // Fallback: buscar quitando sufijo de caja (LOG...-NNNN o LOG...NNNN compacto)
    const upper = tracking.toUpperCase().trim();
    const candidates: string[] = [];
    const dashMatch = upper.match(/^(LOG[A-Z0-9]+?)-\d{1,4}$/);
    if (dashMatch && dashMatch[1]) candidates.push(dashMatch[1]);
    const compact = upper.replace(/[^A-Z0-9]/g, '');
    if (/^LOG/.test(compact)) {
        for (const len of [4, 3, 2, 1]) {
            if (compact.length > len + 6) {
                candidates.push(compact.slice(0, -len));
            }
        }
    }
    for (const cand of candidates) {
        const r = await pool.query(
            `SELECT mo.id, mo.user_id, mo.ordersn, mo.shipping_mark, mo.status, mo.created_at, mo.updated_at,
                    mo.last_tracking_status, mo.last_tracking_detail, mo.last_tracking_date
             FROM maritime_orders mo
             WHERE REGEXP_REPLACE(UPPER(COALESCE(mo.ordersn, '')), '[^A-Z0-9]', '', 'g') = $1
             LIMIT 1`,
            [cand]
        );
        if (r.rows[0]) return r.rows[0];
    }

    return null;
};

const getPackageMovementsBaseById = async (id: number) => {
    // Trae los MISMOS campos que la versión por tracking. Sin service_type/
    // warehouse_location el detector de China daba falso y agregaba por error el
    // hito "Recibido Hidalgo TX" (PO Box USA) a guías Aéreo/Marítimo China.
    const result = await pool.query(
        `SELECT p.id, p.user_id, p.box_id, p.status, p.created_at, p.updated_at, p.tracking_internal, p.tracking_provider,
                p.is_master, p.current_branch_id, p.warehouse_location, p.service_type,
                b.name AS current_branch_name, b.code AS current_branch_code
         FROM packages p
         LEFT JOIN branches b ON b.id = p.current_branch_id
         WHERE p.id = $1
         LIMIT 1`,
        [id]
    );

    return result.rows[0] || null;
};

const statusProgressOrder: Record<string, number> = {
    // PO Box USA
    received: 1,
    in_transit: 2,
    received_mty: 3,
    ready_pickup: 4,
    out_for_delivery: 4,
    delivered: 5,
    returned_to_warehouse: 5,
    // AIR China
    received_origin: 1,
    received_china: 1,
    at_customs: 2,
    customs: 2,
    customs_mx: 2,
    processing: 2,
    in_transit_mx: 3,
    in_transit_mty: 3,
    received_cedis: 3,
    shipped: 4,
};

const inferLegacyMilestones = (pkg: any, movementRows: any[]): any[] => {
    const currentRank = statusProgressOrder[String(pkg.status)] || 0;
    if (currentRank < 1) return [];

    const existingStatuses = new Set(
        movementRows
            .filter((m) => Number(m.package_id) === Number(pkg.id))
            .map((m) => String(m.status))
    );

    const baseDate = pkg.created_at ? new Date(pkg.created_at) : new Date();
    const d1 = new Date(baseDate.getTime());
    const d2 = new Date(baseDate.getTime() + 60 * 1000);
    const d3 = new Date(baseDate.getTime() + 2 * 60 * 1000);

    const currentBranchId = pkg.current_branch_id || null;
    const currentBranchName = pkg.current_branch_name || null;
    const currentBranchCode = pkg.current_branch_code || null;
    const currentWarehouse = pkg.warehouse_location || null;

    const svcType = String(pkg.service_type || '').toLowerCase();
    const whl = String(currentWarehouse || '').toLowerCase();
    const isChinaAir = ['air_chn_mx', 'china_air', 'tdi_aereo'].includes(svcType) || whl === 'china_air';
    const isChinaSea = ['sea_chn_mx', 'china_sea', 'maritime'].includes(svcType) || whl === 'china_sea';
    const isChina = isChinaAir || isChinaSea;

    const mkRow = (id: number, status: string, notes: string, date: string, branch: object) => ({
        id,
        package_id: pkg.id,
        tracking: pkg.tracking_internal || pkg.tracking_provider,
        status,
        notes,
        created_at: date,
        created_by: null,
        created_by_name: null,
        ...branch,
    });

    const inferred: any[] = [];

    if (isChina) {
        // Chain AIR/Sea China: received_origin → in_transit → received_cedis → shipped/ready_pickup → delivered
        const chinaChain: Array<{ rank: number; statuses: string[]; status: string; notes: string; branch: object }> = [
            { rank: 1, statuses: ['received_origin', 'received_china'], status: 'received_origin',
              notes: isChinaAir ? 'Recibido en bodega China (Aéreo)' : 'Recibido en bodega China (Marítimo)',
              branch: { branch_id: currentBranchId || null, branch_name: currentBranchName || (isChinaAir ? 'Bodega China (Guangzhou)' : 'Bodega China'), branch_code: currentBranchCode || 'CHN-GZ', warehouse_location: isChinaAir ? 'china_air' : 'china_sea' } },
            { rank: 2, statuses: ['in_transit', 'at_customs', 'customs', 'customs_mx', 'processing', 'in_transit_mx', 'in_transit_mty'], status: 'in_transit',
              notes: 'En tránsito desde China a Monterrey, N.L.',
              branch: { branch_id: null, branch_name: 'En tránsito desde China', branch_code: null, warehouse_location: 'in_transit' } },
            { rank: 3, statuses: ['received_cedis', 'received_mty'], status: 'received_cedis',
              notes: 'Recibido en CEDIS MTY',
              branch: { branch_id: null, branch_name: 'CEDIS Monterrey', branch_code: 'MTY', warehouse_location: 'cedis_mty' } },
            { rank: 4, statuses: ['shipped', 'ready_pickup', 'out_for_delivery'], status: 'shipped',
              notes: 'Enviado desde CEDIS',
              branch: { branch_id: null, branch_name: 'CEDIS Monterrey', branch_code: 'MTY', warehouse_location: 'cedis_mty' } },
        ];
        chinaChain.forEach((step, i) => {
            if (currentRank >= step.rank && !step.statuses.some(s => existingStatuses.has(s))) {
                const date = i === 0 ? d1 : i === 1 ? d2 : i === 2 ? d3 : new Date(d3.getTime() + 60 * 1000);
                inferred.push(mkRow(-1001 - i, step.status, step.notes, date.toISOString(), step.branch));
            }
        });
    } else {
        // Chain PO Box USA: received → in_transit → received_mty
        if (currentRank >= 1 && !existingStatuses.has('received')) {
            inferred.push(mkRow(-1001, 'received', 'Recibido en sucursal Hidalgo TX', d1.toISOString(),
                { branch_id: null, branch_name: 'PO Box Hidalgo TX (USA)', branch_code: 'POBOX-USA', warehouse_location: 'hidalgo_tx' }));
        }
        if (currentRank >= 2 && !existingStatuses.has('in_transit')) {
            inferred.push(mkRow(-1002, 'in_transit', 'En ruta a Monterrey, N.L.', d2.toISOString(),
                { branch_id: null, branch_name: 'En tránsito', branch_code: null, warehouse_location: 'in_transit' }));
        }
        if (currentRank >= 3 && !existingStatuses.has('received_mty')) {
            inferred.push(mkRow(-1003, 'received_mty', 'Recibido en CEDIS MTY',
                pkg.status === 'received_mty' && pkg.updated_at ? pkg.updated_at : d3.toISOString(),
                { branch_id: null, branch_name: 'CEDIS Monterrey', branch_code: 'MTY', warehouse_location: 'cedis_mty' }));
        }
    }

    return inferred;
};

const dedupeMovements = (rows: any[]): any[] => {
    if (rows.length <= 1) return rows;

    const sorted = [...rows].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    const deduped: any[] = [];

    for (const row of sorted) {
        const last = deduped[deduped.length - 1];
        if (!last) {
            deduped.push(row);
            continue;
        }

        const samePackage = Number(last.package_id) === Number(row.package_id);
        const sameStatus = String(last.status) === String(row.status);
        const diffMs = Math.abs(new Date(last.created_at).getTime() - new Date(row.created_at).getTime());
        const nearInTime = diffMs <= 5000;

        if (samePackage && sameStatus && nearInTime) {
            const preferCurrent = !!row.created_by || (!!row.notes && !String(row.notes).startsWith('Cambio automático de estado:'));
            if (preferCurrent) {
                deduped[deduped.length - 1] = row;
            }
            continue;
        }

        deduped.push(row);
    }

    return deduped;
};

const buildPackageMovementsResponse = async (pkg: any) => {
    // Para guías master, mostrar SOLO su historial (evita duplicados por cada caja hija).
    // Para guías individuales/hijas, mantener su historial propio.
    const packageIds = [Number(pkg.id)];

    let movementRows: any[] = [];
    try {
        const movementsRes = await pool.query(
            `SELECT ph.id,
                    ph.package_id,
                    COALESCE(p.tracking_internal, p.tracking_provider) AS tracking,
                    ph.status,
                    ph.notes,
                    ph.created_at,
                    ph.created_by,
                    u.full_name AS created_by_name,
                    ph.branch_id,
                    b.name AS branch_name,
                    b.code AS branch_code,
                    ph.warehouse_location
             FROM package_history ph
             JOIN packages p ON p.id = ph.package_id
             LEFT JOIN users u ON u.id = ph.created_by
             LEFT JOIN branches b ON b.id = ph.branch_id
             WHERE ph.package_id = ANY($1::int[])
             ORDER BY ph.created_at DESC, ph.id DESC`,
            [packageIds]
        );
        movementRows = movementsRes.rows;
    } catch (error) {
        movementRows = [];
    }

    const hasInitialRow = movementRows.some((m) => Number(m.package_id) === Number(pkg.id));
    if (!hasInitialRow && pkg.created_at) {
        // Para masters/paquetes ya recibidos en MTY usamos updated_at como
        // referencia (cu\u00e1ndo realmente lleg\u00f3) en vez de created_at (cu\u00e1ndo se
        // registr\u00f3 la gu\u00eda).
        const initialAt = pkg.status === 'received_mty' && pkg.updated_at
            ? pkg.updated_at
            : pkg.created_at;
        movementRows.push({
            id: -1,
            package_id: pkg.id,
            tracking: pkg.tracking_internal || pkg.tracking_provider,
            status: pkg.status,
            // Si la guía sigue sin dueño, el historial lo dice desde el primer
            // evento: así se ve desde cuándo lleva sin identificar. Cuando se
            // asigne, updatePackageClient agrega el evento con su fecha y hora.
            notes: (!pkg.user_id && !pkg.box_id)
                ? 'Gu\u00eda registrada en sistema \u00b7 sin cliente identificado'
                : 'Gu\u00eda registrada en sistema',
            created_at: initialAt,
            created_by: null,
            created_by_name: null,
            branch_id: pkg.current_branch_id || null,
            branch_name: pkg.current_branch_name || null,
            branch_code: pkg.current_branch_code || null,
            warehouse_location: pkg.warehouse_location || null,
        });
    }

    const inferredMilestones = inferLegacyMilestones(pkg, movementRows);
    if (inferredMilestones.length > 0) {
        movementRows.push(...inferredMilestones);
    }

    movementRows = dedupeMovements(movementRows);

    // Normalizar la ubicación según el status del evento.
    // Esto corrige filas heredadas donde branch_id quedó apuntando a otra
    // sucursal (ej. CEDIS MTY) por backfill incorrecto.
    const normalizeBranchByStatus = (row: any): any => {
        const wh = String(row.warehouse_location || pkg.warehouse_location || '').toLowerCase();
        const isHidalgo = wh.includes('hidalgo') || wh.includes('pobox') || wh === 'hidalgo_tx';
        const isMty = wh.includes('mty') || wh.includes('monterrey') || wh === 'cedis_mty';
        const pkgSvc = String(pkg.service_type || '').toLowerCase();
        const isChina = wh === 'china_air' || wh === 'china_sea' || wh.includes('china') || wh.includes('chn') ||
            ['air_chn_mx', 'china_air', 'sea_chn_mx', 'china_sea', 'tdi_aereo', 'maritime'].includes(pkgSvc);

        if (row.status === 'received') {
            // No sobrescribir paquetes China con etiqueta de Hidalgo TX
            if (!isMty && !isChina) {
                return {
                    ...row,
                    branch_id: row.branch_name && /hidalgo/i.test(row.branch_name) ? row.branch_id : null,
                    branch_name: 'PO Box Hidalgo TX (USA)',
                    branch_code: 'POBOX-USA',
                    warehouse_location: row.warehouse_location || 'hidalgo_tx',
                };
            }
        }
        if (row.status === 'in_transit') {
            return {
                ...row,
                branch_id: null,
                branch_name: isChina ? 'En tránsito desde China' : 'En tránsito',
                branch_code: null,
                warehouse_location: row.warehouse_location || 'in_transit',
            };
        }
        if (row.status === 'received_mty') {
            if (!isHidalgo) {
                return {
                    ...row,
                    branch_name: row.branch_name || 'CEDIS Monterrey',
                    branch_code: row.branch_code || 'MTY',
                    warehouse_location: row.warehouse_location || 'cedis_mty',
                };
            }
        }
        // China Air-specific statuses
        if (isChina) {
            if (row.status === 'received_origin' || row.status === 'received_china') {
                return { ...row, branch_name: row.branch_name || 'Bodega China (Guangzhou)', branch_code: row.branch_code || 'CHN-GZ', warehouse_location: 'china_air' };
            }
            if (row.status === 'at_customs' || row.status === 'customs_mx') {
                return { ...row, branch_name: row.branch_name || 'Aduana México', branch_code: 'ADN-MX', warehouse_location: 'customs_mx' };
            }
            if (row.status === 'customs' || row.status === 'processing') {
                return { ...row, branch_name: row.branch_name || 'Bodega China (Guangzhou)', branch_code: 'CHN-GZ', warehouse_location: 'china_air' };
            }
            if (row.status === 'in_transit_mx' || row.status === 'in_transit_mty') {
                return { ...row, branch_name: row.branch_name || 'En Ruta a Monterrey', branch_code: null, warehouse_location: 'in_transit' };
            }
            if (row.status === 'received_cedis') {
                return { ...row, branch_name: row.branch_name || 'CEDIS Monterrey', branch_code: 'MTY', warehouse_location: 'cedis_mty' };
            }
            if (row.status === 'shipped') {
                return { ...row, branch_name: row.branch_name || 'CEDIS Monterrey', branch_code: 'MTY', warehouse_location: 'cedis_mty' };
            }
        }
        return row;
    };

    const movements = movementRows
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .map(normalizeBranchByStatus)
        .map((row) => ({
            id: row.id,
            package_id: row.package_id,
            tracking: row.tracking,
            status: row.status,
            status_label: formatStatusLabelForMovement(row.status),
            notes: row.notes,
            created_at: row.created_at,
            created_by: row.created_by,
            created_by_name: row.created_by_name,
            branch_id: row.branch_id ?? null,
            branch_name: row.branch_name ?? null,
            branch_code: row.branch_code ?? null,
            warehouse_location: row.warehouse_location ?? null,
            source: row.created_by ? 'manual' : 'system'
        }));

    return {
        success: true,
        tracking: pkg.tracking_internal || pkg.tracking_provider,
        current: {
            status: pkg.status,
            status_label: formatStatusLabelForMovement(pkg.status),
            updated_at: pkg.updated_at
        },
        movements
    };
};

const formatMaritimeStatusLabel = (status: string | null | undefined): string => {
    if (!status) return 'Sin estado';
    const labels: Record<string, string> = {
        received_china: 'Recibido CEDIS GZ CHINA',
        in_transit: 'En Tránsito',
        in_transit_mx: 'En México',
        customs_mx: 'En Aduana',
        customs_cleared: 'Liberado',
        out_for_delivery: 'En Reparto',
        delivered: 'Entregado',
        pending_api: 'Pendiente API',
        cancelled: 'Cancelado',
        returned: 'Devuelto'
    };
    return labels[status] || status;
};

const buildMaritimeMovementsResponse = async (order: any) => {
    let movementRows: any[] = [];
    try {
        const movementsRes = await pool.query(
            `SELECT mtl.id,
                    mtl.ordersn,
                    mtl.status,
                    mtl.detail,
                    mtl.detail_en,
                    mtl.track_date,
                    mtl.ship_number,
                    mtl.image_url,
                    mtl.created_at
             FROM maritime_tracking_logs mtl
             WHERE UPPER(mtl.ordersn) = UPPER($1)
             ORDER BY COALESCE(mtl.track_date, mtl.created_at) DESC, mtl.id DESC`,
            [order.ordersn]
        );
        movementRows = movementsRes.rows;
    } catch (error) {
        movementRows = [];
    }

    const movements = movementRows.map((row) => ({
        id: row.id,
        package_id: null,
        tracking: row.ordersn,
        status: row.status,
        status_label: row.detail_en || row.detail || row.status,
        notes: row.detail || row.detail_en || null,
        created_at: row.track_date || row.created_at || order.updated_at || order.created_at,
        created_by: null,
        created_by_name: null,
        source: 'api_china'
    }));

    if (movements.length === 0) {
        movements.push({
            id: -1,
            package_id: null,
            tracking: order.ordersn,
            status: order.status,
            status_label: formatMaritimeStatusLabel(order.status),
            notes: order.last_tracking_detail || 'Orden marítima registrada en sistema',
            created_at: order.last_tracking_date || order.updated_at || order.created_at,
            created_by: null,
            created_by_name: null,
            source: 'system'
        });
    }

    return {
        success: true,
        tracking: order.ordersn,
        current: {
            status: order.status,
            status_label: formatMaritimeStatusLabel(order.status),
            updated_at: order.updated_at
        },
        movements
    };
};

const getChinaReceiptBaseByTracking = async (tracking: string) => {
    // La guía escaneada puede traer sufijo de caja (AIR2615662DJOtz-001); el fno
    // del receipt es sin sufijo → probar ambas formas.
    const upper = tracking.toUpperCase().trim();
    const fnoCandidate = upper.replace(/-\d{1,4}$/, '');
    const result = await pool.query(
        `SELECT cr.id, cr.user_id, cr.fno, cr.shipping_mark, cr.status, cr.created_at, cr.updated_at
         FROM china_receipts cr
         WHERE UPPER(cr.fno) = $1 OR UPPER(cr.fno) = $2
         LIMIT 1`,
        [upper, fnoCandidate]
    );
    return result.rows[0] || null;
};

const buildChinaAirMovementsResponse = async (receipt: any) => {
    let movementRows: any[] = [];
    try {
        const r = await pool.query(
            `SELECT h.id, h.tracking_internal, h.child_no, h.fno,
                    h.old_status, h.new_status, h.trajectory_name,
                    h.source, h.notes, h.created_at
             FROM china_status_history h
             WHERE h.china_receipt_id = $1
                OR UPPER(COALESCE(h.fno, '')) = UPPER($2)
             ORDER BY h.created_at DESC, h.id DESC`,
            [receipt.id, receipt.fno]
        );
        movementRows = r.rows;
    } catch {
        movementRows = [];
    }

    const movements = movementRows.map((row) => ({
        id: row.id,
        package_id: null,
        tracking: row.tracking_internal || row.fno,
        status: row.new_status,
        status_label: getChinaAirStatusLabel(row.new_status),
        notes: row.trajectory_name || row.notes || null,
        created_at: row.created_at,
        created_by: null,
        created_by_name: null,
        source: row.source || 'china'
    }));

    if (movements.length === 0) {
        movements.push({
            id: -1,
            package_id: null,
            tracking: receipt.fno,
            status: receipt.status,
            status_label: getChinaAirStatusLabel(receipt.status),
            notes: 'Embarque registrado en sistema',
            created_at: receipt.updated_at || receipt.created_at,
            created_by: null,
            created_by_name: null,
            source: 'system'
        });
    } else {
        // Si el estado actual difiere del último evento registrado,
        // inyectar entrada sintética al inicio para que el historial refleje el estado real.
        const latestLoggedStatus = movements[0]?.status;
        if (latestLoggedStatus && latestLoggedStatus !== receipt.status) {
            movements.unshift({
                id: -2,
                package_id: null,
                tracking: receipt.fno,
                status: receipt.status,
                status_label: getChinaAirStatusLabel(receipt.status),
                notes: 'Estado actualizado',
                created_at: receipt.updated_at || receipt.created_at,
                created_by: null,
                created_by_name: null,
                source: 'system'
            });
        }
    }

    return {
        success: true,
        tracking: receipt.fno,
        current: {
            status: receipt.status,
            status_label: getChinaAirStatusLabel(receipt.status),
            updated_at: receipt.updated_at
        },
        movements
    };
};

export const getPackageMovementsByTracking = async (req: Request, res: Response): Promise<any> => {
    // Verifica si un cliente puede ver los movimientos del paquete/orden.
    // Coincide por user_id directo o, si user_id es null, por box_id/shipping_mark.
    const checkClientPermission = async (
        user: any,
        owner: { user_id?: any; box_id?: string | null; shipping_mark?: string | null }
    ): Promise<boolean> => {
        const requesterRole = String(user?.role || '').toLowerCase();
        const isClientRole = ['client', 'customer', 'usuario', 'user'].includes(requesterRole);
        if (!isClientRole) return true; // Staff/admin siempre puede

        const requesterId = Number(user?.userId || 0);
        if (owner?.user_id && Number(owner.user_id) === requesterId) return true;

        // Fallback: comparar por box_id del cliente vs box_id/shipping_mark del paquete
        try {
            const ur = await pool.query('SELECT box_id FROM users WHERE id = $1', [requesterId]);
            const userBox = String(ur.rows?.[0]?.box_id || '').toUpperCase().trim();
            if (!userBox) return false;
            const pkgBox = String(owner?.box_id || '').toUpperCase().trim();
            if (pkgBox && pkgBox === userBox) return true;
            const sm = String(owner?.shipping_mark || '').toUpperCase().trim();
            if (sm && sm.includes(userBox)) return true;
        } catch {}
        return false;
    };

    try {
        const tracking = String(req.params.tracking || '').trim();
        if (!tracking) return res.status(400).json({ success: false, error: 'Tracking requerido' });

        const user = (req as any).user;

        const pkg = await getPackageMovementsBaseByTracking(tracking);
        if (!pkg) {
            const maritimeOrder = await getMaritimeOrderBaseByTracking(tracking);
            if (maritimeOrder) {
                if (!(await checkClientPermission(user, maritimeOrder))) {
                    return res.status(403).json({ success: false, error: 'No tienes permiso para ver estos movimientos' });
                }
                const maritimeResponse = await buildMaritimeMovementsResponse(maritimeOrder);
                return res.json(maritimeResponse);
            }

            // Fallback: china_receipts (Aéreo China — fno)
            const chinaReceipt = await getChinaReceiptBaseByTracking(tracking);
            if (!chinaReceipt) {
                // Fallback DHL: construir historial desde dhl_shipments.
                const tkUpper = tracking.toUpperCase();
                const tkCompact = tkUpper.replace(/[^A-Z0-9]/g, '');
                // Las columnas de evidencia se crean al confirmar la primera
                // entrega DHL; en un entorno recién montado pueden no existir.
                const tieneEvidencia = await pool.query(
                    `SELECT COUNT(*)::int AS n FROM information_schema.columns
                      WHERE table_name = 'dhl_shipments' AND column_name = 'delivery_signature'`
                ).then((r) => Number(r.rows[0]?.n) > 0).catch(() => false);
                const camposEvidencia = tieneEvidencia
                    ? ', delivery_signature, delivery_photo, delivery_recipient_name, delivery_notes, delivered_by'
                    : '';
                const dhl = await pool.query(`
                    SELECT id, status, created_at, inspected_at, dispatched_at, paid_at, delivered_at, user_id, box_id${camposEvidencia}
                    FROM dhl_shipments
                    WHERE UPPER(COALESCE(inbound_tracking,'')) = $1
                       OR UPPER(COALESCE(secondary_tracking,'')) = $1
                       OR UPPER(COALESCE(national_tracking,'')) = $1
                       OR REGEXP_REPLACE(UPPER(COALESCE(inbound_tracking,'')), '[^A-Z0-9]', '', 'g') = $2
                       OR REGEXP_REPLACE(UPPER(COALESCE(secondary_tracking,'')), '[^A-Z0-9]', '', 'g') = $2
                    ORDER BY id LIMIT 1
                `, [tkUpper, tkCompact]);
                if (dhl.rows.length === 0) return res.status(404).json({ success: false, error: 'Paquete no encontrado' });
                const d = dhl.rows[0];
                if (!(await checkClientPermission(user, d))) {
                    return res.status(403).json({ success: false, error: 'No tienes permiso para ver estos movimientos' });
                }
                const events: any[] = [];
                events.push({ id: 'recv', status: 'received_mty', statusLabel: 'Recibido en Monterrey', createdAt: d.inspected_at || d.created_at });
                if (d.paid_at) events.push({ id: 'paid', status: 'paid', statusLabel: 'Pagado', createdAt: d.paid_at });
                if (d.dispatched_at || d.status === 'dispatched') events.push({ id: 'disp', status: 'dispatched', statusLabel: 'Despachado', createdAt: d.dispatched_at || null });
                // Hito de entrega. Faltaba por completo: el panel pinta la firma
                // dentro de `status === 'delivered'`, así que aunque la guía
                // estuviera entregada no salía nada. Las URLs de S3 se firman
                // aquí (el middleware central solo firma avatares).
                if (d.delivered_at || d.status === 'delivered') {
                    const { signS3UrlIfNeeded } = await import('./s3Service');
                    const [firma, foto] = await Promise.all([
                        signS3UrlIfNeeded(d.delivery_signature || null, 6 * 3600).catch(() => null),
                        signS3UrlIfNeeded(d.delivery_photo || null, 6 * 3600).catch(() => null),
                    ]);
                    let repartidor: string | null = null;
                    if (d.delivered_by) {
                        repartidor = await pool.query(`SELECT full_name FROM users WHERE id = $1`, [d.delivered_by])
                            .then((r) => r.rows[0]?.full_name || null).catch(() => null);
                    }
                    events.push({
                        id: 'deliv',
                        status: 'delivered',
                        statusLabel: 'Entregado',
                        createdAt: d.delivered_at || null,
                        deliveredAt: d.delivered_at || null,
                        deliveryRecipientName: d.delivery_recipient_name || null,
                        deliverySignature: firma,
                        deliveryPhoto: foto,
                        deliveryNotes: d.delivery_notes || null,
                        driverName: repartidor,
                    });
                }
                events.sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
                return res.json({ success: true, movements: events });
            }

            if (!(await checkClientPermission(user, chinaReceipt))) {
                return res.status(403).json({ success: false, error: 'No tienes permiso para ver estos movimientos' });
            }

            const chinaResponse = await buildChinaAirMovementsResponse(chinaReceipt);
            return res.json(chinaResponse);
        }

        if (!(await checkClientPermission(user, pkg))) {
            return res.status(403).json({ success: false, error: 'No tienes permiso para ver estos movimientos' });
        }

        const response = await buildPackageMovementsResponse(pkg);
        return res.json(response);
    } catch (error: any) {
        console.error('Error getPackageMovementsByTracking:', error);
        return res.status(500).json({ success: false, error: 'Error al obtener movimientos' });
    }
};

export const getPackageMovementsById = async (req: Request, res: Response): Promise<any> => {
    try {
        const id = Number(req.params.id);
        if (!id) return res.status(400).json({ success: false, error: 'ID inválido' });

        const pkg = await getPackageMovementsBaseById(id);
        if (!pkg) return res.status(404).json({ success: false, error: 'Paquete no encontrado' });

        const user = (req as any).user;
        const requesterRole = String(user?.role || '').toLowerCase();
        const isClientRole = ['client', 'customer', 'usuario', 'user'].includes(requesterRole);
        if (isClientRole) {
            const requesterId = Number(user?.userId || 0);
            let allowed = pkg.user_id && Number(pkg.user_id) === requesterId;
            if (!allowed) {
                try {
                    const ur = await pool.query('SELECT box_id FROM users WHERE id = $1', [requesterId]);
                    const userBox = String(ur.rows?.[0]?.box_id || '').toUpperCase().trim();
                    const pkgBox = String(pkg.box_id || '').toUpperCase().trim();
                    if (userBox && pkgBox && userBox === pkgBox) allowed = true;
                } catch {}
            }
            if (!allowed) {
                return res.status(403).json({ success: false, error: 'No tienes permiso para ver estos movimientos' });
            }
        }

        const response = await buildPackageMovementsResponse(pkg);
        return res.json(response);
    } catch (error: any) {
        console.error('Error getPackageMovementsById:', error);
        return res.status(500).json({ success: false, error: 'Error al obtener movimientos' });
    }
};

// ============ PAQUETES POR CLIENTE ============
export const getPackagesByClient = async (req: Request, res: Response): Promise<void> => {
    try {
        const boxId = req.params.boxId as string;
        const result = await pool.query(`
            SELECT p.*, u.full_name, u.email, u.box_id FROM packages p
            JOIN users u ON p.user_id = u.id
            WHERE u.box_id = $1 AND (p.is_master = true OR p.master_id IS NULL)
            ORDER BY p.created_at DESC
        `, [(boxId).toUpperCase()]);

        const packages = result.rows.map(pkg => ({
            id: pkg.id, tracking: pkg.tracking_internal, description: pkg.description,
            weight: pkg.weight ? parseFloat(pkg.weight) : null, isMaster: pkg.is_master,
            totalBoxes: pkg.total_boxes || 1, status: pkg.status, statusLabel: getStatusLabel(pkg.status, pkg.national_carrier),
            receivedAt: pkg.received_at, deliveredAt: pkg.delivered_at
        }));

        res.json({ success: true, boxId: boxId.toUpperCase(), total: packages.length, packages });
    } catch (error) {
        console.error('Error:', error);
        res.status(500).json({ error: 'Error' });
    }
};

// Helper para status label marítimo
const getMaritimeStatusLabel = (status: string): string => {
    const labels: Record<string, string> = {
        'received_china': '📦 Recibido CEDIS GZ CHINA',
        'in_transit': '🚢 En Tránsito Marítimo',
        'at_port': '⚓ En Puerto',
        'customs_mx': '🛃 Aduana México',
        'in_transit_mx': '🚛 En Ruta a CEDIS',
        'received_cedis': '✅ En CEDIS',
        'ready_pickup': '📍 Listo para Recoger',
        'delivered': '✅ Entregado'
    };
    return labels[status] || status;
};

// Helper para status label TDI Aéreo China
const getChinaAirStatusLabel = (status: string): string => {
    const labels: Record<string, string> = {
        'received_china': '📦 Recibido China',
        'received_origin': '📦 En Bodega China',
        'in_transit': '✈️ En Tránsito',
        'at_customs': '🛃 En Aduana',
        'customs': '📋 Procesando - Guía impresa',
        'processing': '📋 Procesando - Guía impresa',
        'customs_mx': '🛃 Aduana México',
        'in_transit_mx': '🚛 En Ruta Cedis México',
        'received_cedis': '✅ En CEDIS',
        'received_cdmx': '🏢 En CEDIS CDMX',
        'received_cdx': '🏢 En CEDIS CDMX',
        'received_mty': '✅ En CEDIS MTY',
        'ready_pickup': '📍 Listo Recoger',
        'in_transit_mty': '🚚 EN TRÁNSITO A MTY, N.L.',
        'out_for_delivery': '🛣️ EN RUTA',
        'shipped': '📤 ENVIADO',
        'delivered': '✅ Entregado'
    };
    return labels[status] || status;
};

// ============ MIS PAQUETES (APP MÓVIL) ============
// Asegura la columna de etiqueta personalizada en las 3 tablas (idempotente).
let packageLabelColReady: Promise<void> | null = null;
const ensurePackageLabelCol = (): Promise<void> => {
    if (!packageLabelColReady) {
        packageLabelColReady = Promise.all([
            pool.query(`ALTER TABLE packages ADD COLUMN IF NOT EXISTS custom_label TEXT`),
            pool.query(`ALTER TABLE maritime_orders ADD COLUMN IF NOT EXISTS custom_label TEXT`),
            pool.query(`ALTER TABLE china_receipts ADD COLUMN IF NOT EXISTS custom_label TEXT`),
        ]).then(() => {}).catch((e) => { console.error('No pude asegurar custom_label:', e); packageLabelColReady = null; });
    }
    return packageLabelColReady;
};

// Crear/editar la ETIQUETA personalizada de un envío (alias que el cliente le pone
// para reconocerlo). NO modifica la descripción original; se muestra en su lugar.
// Soporta los 3 orígenes del Home: packages ('air'), maritime_orders ('maritime')
// y china_receipts ('china_air'). El `:id` es el id REAL de la tabla origen.
export const setPackageLabel = async (req: Request, res: Response): Promise<void> => {
    try {
        await ensurePackageLabelCol();
        const authUser = (req as any).user;
        const authUserId = Number(authUser?.userId || 0);
        const authRole = String(authUser?.role || '').toLowerCase();
        const isClient = ['client', 'customer', 'usuario', 'user', ''].includes(authRole);
        const realId = Number(req.params.id);
        if (!authUserId) { res.status(401).json({ error: 'No autenticado' }); return; }
        if (!realId) { res.status(400).json({ error: 'ID inválido' }); return; }

        const raw = (req.body?.label ?? '').toString().trim();
        const label = raw.length > 0 ? raw.slice(0, 120) : null; // vacío → quitar etiqueta
        const source = String(req.body?.source || 'air').toLowerCase();

        // Tabla + cómo aplicar según el origen del envío.
        const table = source === 'maritime' ? 'maritime_orders'
                    : source === 'china_air' ? 'china_receipts'
                    : 'packages';

        const owner = await pool.query(`SELECT user_id FROM ${table} WHERE id = $1`, [realId]);
        if (owner.rows.length === 0) { res.status(404).json({ error: 'Envío no encontrado' }); return; }
        if (isClient && Number(owner.rows[0].user_id) !== authUserId) {
            res.status(403).json({ error: 'No autorizado' }); return;
        }

        // En packages, si es master, propagar a las hijas para que todas muestren la etiqueta.
        const where = table === 'packages' ? 'id = $2 OR master_id = $2' : 'id = $2';
        const upd = await pool.query(
            `UPDATE ${table} SET custom_label = $1 WHERE ${where} RETURNING id`,
            [label, realId]
        );

        // ── SINCRONIZAR ENTRE TABLAS ─────────────────────────────────────────
        // El MISMO envío aéreo China vive tanto en `china_receipts` (que lee la
        // app) como en `packages` (que lee el portal web). El vínculo es
        // china_receipts.fno = prefijo del código AIR, que en packages vive en
        // `child_no` ('AIR2610023iwgCe-003'), NO en tracking_internal ('CN-...').
        // Sin esto, una etiqueta puesta en la app no aparecía en la web (y
        // viceversa). Best-effort: si falla, no rompe el guardado.
        try {
            const ownerUserId = Number(owner.rows[0].user_id) || null;
            if (table === 'china_receipts') {
                // Propagar hacia packages (por fno del recibo China).
                const cr = await pool.query(`SELECT fno FROM china_receipts WHERE id = $1`, [realId]);
                const fno = String(cr.rows[0]?.fno || '').trim();
                if (fno) {
                    await pool.query(
                        `UPDATE packages SET custom_label = $1
                          WHERE ($3::int IS NULL OR user_id = $3::int)
                            AND LOWER($2) IN (
                              LOWER(split_part(tracking_internal, '-', 1)),
                              LOWER(split_part(COALESCE(child_no, ''), '-', 1))
                            )`,
                        [label, fno, ownerUserId]
                    );
                }
            } else if (table === 'packages') {
                // Propagar hacia china_receipts (por prefijo AIR del paquete:
                // child_no si existe, si no tracking_internal).
                const pk = await pool.query(
                    `SELECT split_part(tracking_internal, '-', 1) AS prefix_trk,
                            split_part(COALESCE(child_no, ''), '-', 1) AS prefix_child
                       FROM packages WHERE id = $1`,
                    [realId]
                );
                const prefixes = [pk.rows[0]?.prefix_trk, pk.rows[0]?.prefix_child]
                    .map((s: any) => String(s || '').trim().toLowerCase())
                    .filter(Boolean);
                if (prefixes.length > 0) {
                    await pool.query(
                        `UPDATE china_receipts SET custom_label = $1
                          WHERE ($3::int IS NULL OR user_id = $3::int)
                            AND LOWER(fno) = ANY($2::text[])`,
                        [label, prefixes, ownerUserId]
                    );
                }
            }
        } catch (syncErr) {
            console.warn('[setPackageLabel] sync entre tablas falló (no bloqueante):', (syncErr as any)?.message);
        }

        res.json({ ok: true, id: realId, source, custom_label: label, affected: upd.rowCount });
    } catch (error) {
        console.error('Error setPackageLabel:', error);
        res.status(500).json({ error: 'Error al guardar la etiqueta' });
    }
};

export const getMyPackages = async (req: Request, res: Response): Promise<void> => {
    try {
        const authUser = (req as any).user;
        const authUserId = Number(authUser?.userId || 0);
        const authRole = String(authUser?.role || '').toLowerCase();
        const isClient = ['client', 'customer', 'usuario', 'user', ''].includes(authRole);

        if (!authUserId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        const paramUserId = req.params.userId ? Number(req.params.userId) : authUserId;
        // Cliente solo puede consultar sus propios paquetes; staff puede consultar a otros.
        if (isClient && paramUserId !== authUserId) {
            res.status(403).json({ error: 'No autorizado para ver paquetes de otro usuario' });
            return;
        }
        const userId = isClient ? authUserId : paramUserId;
        
        // Obtener box_id del usuario para búsqueda extendida
        const userResult = await pool.query(`SELECT box_id FROM users WHERE id = $1`, [userId]);
        const userBoxId = userResult.rows[0]?.box_id || null;
        
        // 1. Paquetes AÉREOS (USA PO Box) - Buscar por user_id O por box_id (sin duplicados)
        const airResult = await pool.query(`
            SELECT * FROM (
                SELECT DISTINCT ON (p.id) p.*, 
                       COALESCE(u.full_name, '') as full_name, 
                       COALESCE(p.box_id, u.box_id, $2) as client_box_id,
                       c.status as consolidation_status,
                       c.id as consolidation_id
                FROM packages p
                LEFT JOIN users u ON p.user_id = u.id
                LEFT JOIN consolidations c ON p.consolidation_id = c.id
                WHERE (p.user_id = $1 OR ($2 IS NOT NULL AND UPPER(TRIM(p.box_id)) = UPPER(TRIM($2))))
                  AND (p.is_master = true OR p.master_id IS NULL)
                  AND COALESCE(p.air_source, '') <> 'tdi_express'
                  AND LOWER(COALESCE(p.service_type, '')) <> 'tdi_express'
                  -- (1111) Antes se excluian las shipped+pagadas y desaparecian de la
                  -- app: salian de la lista activa pero el Historial solo acepta
                  -- 'delivered', asi que no caian en ningun lado. Ahora se devuelven y
                  -- la app las manda a Historial como "En camino" con su guia nacional.
                ORDER BY p.id
            ) sub
            ORDER BY created_at DESC
        `, [userId, userBoxId]);

        // Obtener órdenes de pago pendientes para los paquetes del usuario
        const pendingPaymentsResult = await pool.query(`
            SELECT pp.id, pp.package_ids, pp.payment_reference, pp.status, pp.amount, pp.expires_at
            FROM pobox_payments pp
            WHERE pp.user_id = $1 
              AND pp.status IN ('pending', 'pending_payment')
              AND pp.payment_method = 'cash'
              AND pp.expires_at > CURRENT_TIMESTAMP
        `, [userId]);

        // Crear mapa de paquetes con orden de pago
        const packagePaymentMap: Record<number, { reference: string; amount: number; expires_at: string }> = {};
        pendingPaymentsResult.rows.forEach(payment => {
            try {
                const pkgIds = typeof payment.package_ids === 'string' 
                    ? JSON.parse(payment.package_ids) 
                    : payment.package_ids;
                if (Array.isArray(pkgIds)) {
                    pkgIds.forEach((pkgId: number) => {
                        packagePaymentMap[pkgId] = {
                            reference: payment.payment_reference,
                            amount: parseFloat(payment.amount),
                            expires_at: payment.expires_at
                        };
                    });
                }
            } catch (e) {
                console.log('Error parsing package_ids:', e);
            }
        });

        // 💵 Mapa de precio de paqueterías nacionales (carrier_key → MXN). Se usa
        // para incluir el flete nacional (p.ej. Evisa Prepagado = $400) en el
        // total cuando la guía no trae national_shipping_cost guardado.
        // price_label como '$400' → 400; 'Por cobrar' / collect → 0 (lo paga el cliente al recibir).
        const carrierPriceMap: Record<string, number> = {};
        try {
            const carriersRes = await pool.query(
                `SELECT carrier_key, price_label, allows_collect FROM carrier_service_options WHERE is_active = TRUE`
            );
            // El TC de PO Box, para las etiquetas que vienen en dólares.
            let tcPobox = 0;
            try {
                const tcRes = await pool.query(
                    "SELECT tipo_cambio_final FROM exchange_rate_config WHERE servicio = 'pobox_usa' AND estado = TRUE LIMIT 1"
                );
                tcPobox = parseFloat(tcRes.rows[0]?.tipo_cambio_final) || 0;
            } catch { /* sin TC, precioPaqueteriaAMxn avisa y no convierte */ }

            for (const c of carriersRes.rows) {
                const key = String(c.carrier_key || '').toLowerCase();
                if (!key) continue;
                if (c.allows_collect) { carrierPriceMap[key] = 0; continue; }
                carrierPriceMap[key] = precioPaqueteriaAMxn(c.price_label, tcPobox);
            }
        } catch (e) { /* ignore — sin mapa, se usa national_shipping_cost tal cual */ }

        // Cargar paquetes hijos para los masters
        const masterIds = airResult.rows
            .filter(p => p.is_master)
            .map(p => p.id);
        
        let childrenByMaster: Record<number, any[]> = {};
        if (masterIds.length > 0) {
            const childrenResult = await pool.query(`
                SELECT * FROM packages
                 WHERE master_id = ANY($1)
                   AND COALESCE(total_boxes, 1) > 0  -- excluye masters viejos absorbidos por reempaque
                 ORDER BY box_number
            `, [masterIds]);
            
            // Agrupar hijos por master_id
            childrenResult.rows.forEach(child => {
                const masterId = child.master_id;
                if (masterId) {
                    if (!childrenByMaster[masterId]) {
                        childrenByMaster[masterId] = [];
                    }
                    childrenByMaster[masterId].push({
                        id: child.id,
                        tracking_internal: child.tracking_internal,
                        tracking_courier: child.tracking_provider,
                        weight: child.weight ? parseFloat(child.weight) : null,
                        dimensions: child.pkg_length && child.pkg_width && child.pkg_height
                            ? `${child.pkg_length}×${child.pkg_width}×${child.pkg_height} cm`
                            : null,
                        box_number: child.box_number,
                        description: child.description,
                        imageUrl: child.image_url || null,
                        pobox_venta_usd: child.pobox_venta_usd ? parseFloat(child.pobox_venta_usd) : null,
                        // 🆕 Campo canónico: lo que realmente se cobra al cliente (MXN ya guardado)
                        pobox_service_cost: child.pobox_service_cost ? parseFloat(child.pobox_service_cost) : null,
                        pobox_cost_usd: child.pobox_cost_usd ? parseFloat(child.pobox_cost_usd) : null,
                        pobox_tarifa_nivel: child.pobox_tarifa_nivel != null ? Number(child.pobox_tarifa_nivel) : null,
                        national_shipping_cost: child.national_shipping_cost ? parseFloat(child.national_shipping_cost) : 0,
                        gex_total_cost: child.gex_total_cost ? parseFloat(child.gex_total_cost) : 0,
                        assigned_cost_mxn: child.assigned_cost_mxn ? parseFloat(child.assigned_cost_mxn) : null,
                        registered_exchange_rate: child.registered_exchange_rate ? parseFloat(child.registered_exchange_rate) : null,
                    });
                }
            });
        }

        const airPackages = airResult.rows.map(pkg => {
            // DEBUG: Log de costos
            console.log(`📦 [getMyPackages] Package ${pkg.id}: assigned_cost_mxn=${pkg.assigned_cost_mxn}, saldo_pendiente=${pkg.saldo_pendiente}`);
            
            // Determinar el estado visible para el cliente
            let displayStatus = pkg.status;
            let displayLabel = getStatusLabel(pkg.status, pkg.national_carrier);
            
            // Si tiene consolidación y está shipped, mostrar "Vuelo Confirmado"
            if (pkg.consolidation_status === 'shipped') {
                displayStatus = 'shipped';
                displayLabel = '✈️ Vuelo Confirmado';
            } else if (pkg.consolidation_status === 'requested') {
                displayStatus = 'processing';
                displayLabel = '📋 Procesando Envío';
            }
            
            // Usar child_no como tracking si está disponible y tiene formato AIR
            const displayTracking = (pkg.child_no && pkg.child_no.startsWith('AIR')) 
                ? pkg.child_no 
                : pkg.tracking_internal;
            
            return {
                id: pkg.id,
                payment_source_id: pkg.id,
                tracking_internal: displayTracking,
                tracking_provider: pkg.tracking_provider,
                description: pkg.description || null,
                custom_label: pkg.custom_label || null,
                weight: pkg.weight ? parseFloat(pkg.weight) : null,
                dimensions: pkg.pkg_length && pkg.pkg_width && pkg.pkg_height 
                    ? `${pkg.pkg_length}×${pkg.pkg_width}×${pkg.pkg_height} cm` 
                    : null,
                declared_value: pkg.declared_value ? parseFloat(pkg.declared_value) : null,
                status: displayStatus,
                statusLabel: displayLabel,
                carrier: pkg.national_carrier || pkg.carrier,
                national_carrier: pkg.national_carrier || null,
                national_tracking: pkg.national_tracking || null,
                national_label_url: pkg.national_label_url || null,
                // Quién puso la etiqueta. El portal lo necesita para saber si el cliente
                // puede subir la suya: puede reemplazar la que él mismo subió, pero no
                // una que ya generamos nosotros (tarea 718).
                national_label_source: pkg.national_label_source || null,
                // national_shipping_cost se inyecta abajo (IIFE) con el fallback de catálogo (Evisa, etc.)
                destination_city: pkg.destination_city,
                destination_country: pkg.destination_country,
                image_url: pkg.image_url,
                is_master: pkg.is_master,
                total_boxes: pkg.total_boxes || 1,
                received_at: pkg.received_at,
                delivered_at: pkg.delivered_at,
                created_at: pkg.created_at,
                consolidation_id: pkg.consolidation_id,
                consolidation_status: pkg.consolidation_status,
                warehouse_location: pkg.warehouse_location,
                service_type: pkg.service_type || 'air',
                shipment_type: 'air',
                // 🛡️ GEX - Garantía Extendida
                has_gex: pkg.has_gex || false,
                gex_folio: pkg.gex_folio || null,
                // 💰 Costos — Fórmula CANÓNICA alineada con PackageDetailScreen.
                //   Para MASTER multipieza: siempre Σ hijas (cada hija guarda su propio
                //   pobox_service_cost por caja según su tarifa). El master suele estar en 0.
                //   Para no-master: pobox_service_cost > pobox_venta_usd × tc.
                assigned_cost_mxn: pkg.assigned_cost_mxn ? parseFloat(pkg.assigned_cost_mxn) : 0,
                ...(() => {
                    const gexTotal = parseFloat(pkg.gex_total_cost) || 0;
                    const pagado = parseFloat(pkg.monto_pagado) || 0;
                    const tc = parseFloat(pkg.registered_exchange_rate) || 0;

                    // 🚚 Pick Up: cobrar SOLO la tarifa de recolección ya asignada por el
                    //   backend (assigned_cost_mxn / saldo_pendiente). NO recalcular con
                    //   pobox_service_cost, que queda "stale" de la recepción e inflaba el
                    //   saldo (p. ej. $582.27 en vez de $52.95). Se anula pobox_service_cost
                    //   para que el front no lo sume.
                    const isPickup = pkg.status === 'ready_pickup'
                        || String(pkg.carrier || '').toLowerCase().includes('pick up');
                    if (isPickup) {
                        const fee = parseFloat(pkg.assigned_cost_mxn)
                            || parseFloat(pkg.national_shipping_cost)
                            || (pkg.saldo_pendiente ? parseFloat(pkg.saldo_pendiente) : 0);
                        const saldoPickup = pkg.saldo_pendiente != null
                            ? parseFloat(pkg.saldo_pendiente)
                            : Math.max(0, fee - pagado);
                        return {
                            saldo_pendiente: saldoPickup,
                            pobox_service_cost: null,
                            national_shipping_cost: parseFloat(pkg.national_shipping_cost) || fee,
                        };
                    }

                    const resolvePobox = (p: any, fallbackTc: number): number => {
                        const s = parseFloat(p.pobox_service_cost) || 0;
                        if (s > 0) return s;
                        const u = parseFloat(p.pobox_venta_usd) || 0;
                        const t = parseFloat(p.registered_exchange_rate) || fallbackTc;
                        if (u > 0 && t > 0) return u * t;
                        return parseFloat(p.assigned_cost_mxn) || 0;
                    };

                    // 🔁 REPACK: varias guías consolidadas en 1 caja. Se cobra el
                    // precio del MASTER consolidado (pobox_venta_usd × TC), NO la
                    // suma de las guías originales (que ya no viajan por separado).
                    const isRepack = String(pkg.tracking_internal || '').toUpperCase().startsWith('US-REPACK-');
                    const masterChildren = pkg.is_master ? (childrenByMaster[pkg.id] || []) : [];
                    let poboxMxn = 0;
                    if (isRepack) {
                        const u = parseFloat(pkg.pobox_venta_usd) || 0;
                        const t = parseFloat(pkg.registered_exchange_rate) || tc;
                        poboxMxn = (u > 0 && t > 0)
                            ? u * t
                            : (parseFloat(pkg.assigned_cost_mxn) || parseFloat(pkg.saldo_pendiente) || resolvePobox(pkg, tc));
                    } else if (masterChildren.length > 0) {
                        // Master multipieza (multi-caja) → Σ hijas (cada caja viaja/cobra aparte)
                        poboxMxn = masterChildren.reduce((s: number, c: any) => s + resolvePobox(c, tc), 0);
                        // Si todas las hijas están en 0, fallback al master
                        if (poboxMxn === 0) poboxMxn = resolvePobox(pkg, tc);
                    } else {
                        poboxMxn = resolvePobox(pkg, tc);
                    }

                    // 🚚 Flete nacional: usa el guardado; si es 0 y hay paquetería
                    // real (no local/collect), toma el precio del catálogo (Evisa
                    // Prepagado = $400). Antes no se incluía en el total del app.
                    let shipping = parseFloat(pkg.national_shipping_cost) || 0;
                    if (shipping === 0) {
                        const carrierKey = String(pkg.national_carrier || '').toLowerCase();
                        const carrierPrice = carrierPriceMap[carrierKey] || 0;
                        // La regla vive en fleteNacional.ts, una sola vez. Antes
                        // estaba copiada aquí y en la web, y las dos adivinaban
                        // leyendo la clave (TKT-2026-2955).
                        const isLocalOrFree = paqueteriaSinFlete(carrierKey);
                        if (!isLocalOrFree && carrierPrice > 0) shipping = carrierPrice;
                    }

                    const totalMxn = poboxMxn + gexTotal + shipping;
                    // Guía YA liquidada: el cobro PO Box deja client_paid=TRUE y
                    // saldo_pendiente=0 pero NO escribe monto_pagado (queda en 0).
                    // Este recálculo hacía total − monto_pagado = total completo y
                    // sobreescribía el saldo 0, así que una guía pagada por la app
                    // volvía a aparecer con saldo pendiente en el cliente (tarea 1208,
                    // TKT-2026-4162; mismo origen que 1190). Si ya está liquidada, 0.
                    const yaLiquidada = pkg.client_paid === true
                        || (pkg.saldo_pendiente != null
                            && parseFloat(pkg.saldo_pendiente) <= 0
                            && parseFloat(pkg.assigned_cost_mxn) > 0);
                    const saldo = yaLiquidada
                        ? 0
                        : (totalMxn > 0
                            ? Math.max(0, totalMxn - pagado)
                            : (pkg.saldo_pendiente ? parseFloat(pkg.saldo_pendiente) : 0));

                    return {
                        saldo_pendiente: saldo,
                        // Inyectar valores resueltos para que el front los lea sin recalcular
                        pobox_service_cost: poboxMxn > 0 ? poboxMxn : null,
                        national_shipping_cost: shipping,
                    };
                })(),
                monto_pagado: pkg.monto_pagado ? parseFloat(pkg.monto_pagado) : 0,
                client_paid: pkg.client_paid || false,
                pobox_venta_usd: pkg.pobox_venta_usd ? parseFloat(pkg.pobox_venta_usd) : null,
                pobox_cost_usd: pkg.pobox_cost_usd ? parseFloat(pkg.pobox_cost_usd) : null,
                // pobox_service_cost ya inyectado arriba con valor canónico resuelto
                pobox_tarifa_nivel: pkg.pobox_tarifa_nivel != null ? Number(pkg.pobox_tarifa_nivel) : null,
                registered_exchange_rate: pkg.registered_exchange_rate ? parseFloat(pkg.registered_exchange_rate) : null,
                gex_total_cost: pkg.gex_total_cost ? parseFloat(pkg.gex_total_cost) : 0,
                // 💳 Orden de pago pendiente
                pending_payment_reference: packagePaymentMap[pkg.id]?.reference || null,
                pending_payment_amount: packagePaymentMap[pkg.id]?.amount || null,
                pending_payment_expires: packagePaymentMap[pkg.id]?.expires_at || null,
                // 📦 Instrucciones de entrega
                assigned_address_id: pkg.assigned_address_id || null,
                needs_instructions: pkg.needs_instructions !== false, // default true si no está definido
                // 📝 Información de entrega
                received_by: pkg.received_by || null, // Nombre de quien recibió el paquete
                delivery_recipient_name: pkg.delivery_recipient_name || null, // Nombre registrado al confirmar entrega
                // 📦📦 Paquetes hijos (si es master)
                child_packages: pkg.is_master ? (childrenByMaster[pkg.id] || []) : []
            };
        });

        // 2. Paquetes MARÍTIMOS (China) - Buscar por user_id O por shipping_mark
        const maritimeResult = await pool.query(`
            SELECT DISTINCT ON (mo.id) mo.*, 
                   ct.container_number,
                   ct.bl_number as container_bl
            FROM maritime_orders mo
            LEFT JOIN containers ct ON mo.container_id = ct.id
            WHERE mo.user_id = $1 OR ($2::text IS NOT NULL AND mo.shipping_mark = $2::text)
            ORDER BY mo.id, mo.created_at DESC
        `, [userId, userBoxId]);

        const maritimePackages = maritimeResult.rows.map(pkg => ({
            id: pkg.id + 100000, // Offset para evitar colisión de IDs
            payment_source_id: pkg.id,
            tracking_internal: pkg.ordersn,
            tracking_provider: pkg.ship_number || pkg.bl_number || null,
            description: pkg.goods_name || 'Envío Marítimo',
            custom_label: pkg.custom_label || null,
            weight: pkg.weight ? parseFloat(pkg.weight) : null,
            volume: pkg.volume ? parseFloat(pkg.volume) : null,
            dimensions: null, // Marítimo no usa dimensiones, usa volumen
            declared_value: null,
            status: pkg.status,
            statusLabel: getMaritimeStatusLabel(pkg.status),
            carrier: 'Marítimo China',
            national_carrier: pkg.national_carrier || null,
            national_tracking: pkg.national_tracking || null,
            national_label_url: pkg.national_label_url || null,
            // Quién puso la etiqueta. El portal lo necesita para saber si el cliente
            // puede subir la suya: puede reemplazar la que él mismo subió, pero no
            // una que ya generamos nosotros (tarea 718).
            national_label_source: pkg.national_label_source || null,
            destination_city: 'CEDIS MTY',
            destination_country: 'MX',
            image_url: null,
            is_master: false,
            total_boxes: pkg.goods_num || 1,
            received_at: pkg.status === 'received_china' ? pkg.created_at : null,
            delivered_at: pkg.status === 'delivered' ? pkg.updated_at : null,
            created_at: pkg.created_at,
            consolidation_id: pkg.consolidation_id,
            consolidation_status: null,
            warehouse_location: pkg.current_location || 'China',
            service_type: 'maritime',
            shipment_type: 'maritime',
            // Info específica marítimo
            container_number: pkg.container_number || pkg.container_id,
            bl_number: pkg.bl_number || pkg.container_bl,
            shipping_mark: pkg.shipping_mark,
            has_gex: pkg.has_gex || false,
            gex_folio: pkg.gex_folio || null,
            // Instrucciones de entrega
            delivery_address_id: pkg.delivery_address_id || null,
            delivery_instructions: pkg.delivery_instructions || null,
            instructions_assigned_at: pkg.instructions_assigned_at || null,
            // Paquetería asignada y costos
            national_shipping_cost: pkg.national_shipping_cost ? parseFloat(pkg.national_shipping_cost) : 0,
            assigned_cost_mxn: pkg.assigned_cost_mxn ? parseFloat(pkg.assigned_cost_mxn) : 0,
            estimated_cost: pkg.estimated_cost ? parseFloat(pkg.estimated_cost) : 0,
            saldo_pendiente: pkg.saldo_pendiente ? parseFloat(pkg.saldo_pendiente) : 0,
            monto_pagado: pkg.monto_pagado ? parseFloat(pkg.monto_pagado) : 0,
            // Clasificación de mercancía (necesario para reglas GEX/precio)
            brand_type: pkg.brand_type || null,
            merchandise_type: pkg.merchandise_type || null,
            // 🚩 Bandera explícita: mercancía aún sin clasificar (logo/sensitive/generic/startup).
            // El frontend NO debe mostrar costos ni permitir pagos cuando esto es true.
            pending_classification: (
                String(pkg.brand_type || '').toLowerCase() === 'pending'
                || String(pkg.brand_type || '').toLowerCase() === 'pending_classification'
                || (
                    !pkg.brand_type
                    && (
                        String(pkg.merchandise_type || '').toLowerCase() === 'pending'
                        || String(pkg.merchandise_type || '').toLowerCase() === 'pending_classification'
                    )
                )
            )
        }));

        // 3. Paquetes TDI AÉREO China (china_receipts) - Buscar por user_id O por shipping_mark
        const chinaAirResult = await pool.query(`
            SELECT DISTINCT ON (cr.id) cr.*, u.full_name, COALESCE(u.box_id, cr.shipping_mark) as box_id,
                   da.street AS da_street, da.exterior_number AS da_ext, da.interior_number AS da_int,
                   da.neighborhood AS da_neigh, da.city AS da_city, da.state AS da_state,
                   da.zip_code AS da_zip, da.recipient_name AS da_recipient, da.phone AS da_phone
            FROM china_receipts cr
            LEFT JOIN users u ON cr.user_id = u.id
            LEFT JOIN addresses da ON da.id = cr.delivery_address_id
            WHERE cr.user_id = $1 OR ($2::text IS NOT NULL AND cr.shipping_mark = $2::text)
            ORDER BY cr.id, cr.created_at DESC
        `, [userId, userBoxId]);

        // ✈️🇨🇳 Tipo de cambio (compartido con marítimo) y agregación de tarifa
        // por FNO desde packages (donde sí viven air_tariff_type y air_price_per_kg).
        let chinaAirFx = 0;
        try {
            const fxRow = await pool.query(`SELECT tipo_cambio_final FROM exchange_rate_config WHERE servicio='maritimo' LIMIT 1`);
            chinaAirFx = fxRow.rows[0]?.tipo_cambio_final ? parseFloat(fxRow.rows[0].tipo_cambio_final) : 0;
        } catch (e) { /* ignore */ }
        const fnoList: string[] = chinaAirResult.rows.map((r: any) => String(r.fno || '')).filter(Boolean);
        const airAggMap: Record<string, { usd: number; perKg: number | null; tariff: string | null }> = {};
        if (fnoList.length > 0) {
            try {
                const aggRes = await pool.query(`
                    SELECT split_part(tracking_internal, '-', 1) AS prefix,
                           SUM(air_sale_price::numeric) AS sum_usd,
                           MODE() WITHIN GROUP (ORDER BY air_price_per_kg) AS per_kg,
                           MODE() WITHIN GROUP (ORDER BY air_tariff_type) AS tariff
                    FROM packages
                    WHERE air_sale_price IS NOT NULL
                      AND split_part(tracking_internal, '-', 1) ILIKE ANY($1::text[])
                    GROUP BY split_part(tracking_internal, '-', 1)
                `, [fnoList]);
                aggRes.rows.forEach((r: any) => {
                    airAggMap[String(r.prefix).toLowerCase()] = {
                        usd: r.sum_usd ? parseFloat(r.sum_usd) : 0,
                        perKg: r.per_kg ? parseFloat(r.per_kg) : null,
                        tariff: r.tariff || null,
                    };
                });
            } catch (e) { /* ignore */ }
        }

        // 🪂 Fallback de tarifa por usuario: si un FNO no tiene packages asociados
        // (recibos manuales sin desglose por caja), tomamos la tarifa más usada
        // por el mismo user_id en histórico para etiquetar el desglose.
        let userTariffFallback: { tariff: string | null; perKg: number | null } = { tariff: null, perKg: null };
        try {
            const tarRes = await pool.query(`
                SELECT air_tariff_type AS tariff, air_price_per_kg AS per_kg, COUNT(*) AS cnt
                FROM packages
                WHERE user_id = $1 AND air_tariff_type IS NOT NULL
                GROUP BY air_tariff_type, air_price_per_kg
                ORDER BY cnt DESC
                LIMIT 1
            `, [userId]);
            if (tarRes.rows[0]) {
                userTariffFallback = {
                    tariff: tarRes.rows[0].tariff || null,
                    perKg: tarRes.rows[0].per_kg ? parseFloat(tarRes.rows[0].per_kg) : null,
                };
            }
        } catch (e) { /* ignore */ }

        // 🎯 TARIFARIO OFICIAL: precios USD/kg desde air_client_tariffs (cliente) → air_tariffs (default ruta).
        // Estructura: tariffPriceMap[tariffType] = price_per_kg (ruta default = AIFA HKG-MEX, id=1).
        // Se prefieren tarifas personalizadas: por user_id directo, o por legacy_client_id vinculado al box_id.
        const tariffPriceMap: Record<string, number> = {};
        try {
            // 1. Resolver legacy_client_id si el box_id del usuario coincide con uno
            let legacyClientId: number | null = null;
            if (userBoxId) {
                const lcRes = await pool.query(
                    `SELECT id FROM legacy_clients WHERE UPPER(box_id) = UPPER($1) LIMIT 1`,
                    [userBoxId]
                );
                if (lcRes.rows[0]) legacyClientId = lcRes.rows[0].id;
            }
            // 2. Cargar tarifas personalizadas del cliente (cualquier ruta) priorizando user_id
            const ctRes = await pool.query(
                `SELECT tariff_type, price_per_kg
                 FROM air_client_tariffs
                 WHERE user_id = $1 OR ($2::int IS NOT NULL AND legacy_client_id = $2::int)
                 ORDER BY (user_id = $1) DESC, route_id ASC`,
                [userId, legacyClientId]
            );
            for (const row of ctRes.rows) {
                if (!tariffPriceMap[row.tariff_type]) {
                    tariffPriceMap[row.tariff_type] = parseFloat(row.price_per_kg);
                }
            }
            // 3. Rellenar con tarifa estándar de la ruta default (id=1) para tipos faltantes
            const baseRes = await pool.query(
                `SELECT tariff_type, price_per_kg FROM air_tariffs WHERE route_id = 1`
            );
            for (const row of baseRes.rows) {
                if (!tariffPriceMap[row.tariff_type] && row.price_per_kg != null) {
                    tariffPriceMap[row.tariff_type] = parseFloat(row.price_per_kg);
                }
            }
        } catch (e) {
            console.error('[chinaAir] Error cargando tarifario:', e);
        }

        const chinaAirPackages = chinaAirResult.rows.map(pkg => {
            const agg = airAggMap[String(pkg.fno || '').toLowerCase()] || { usd: 0, perKg: null, tariff: null };
            // china_receipts.assigned_cost_mxn históricamente almacena el valor en USD.
            // Preferimos la suma real desde packages (USD); si no, usamos el legacy.
            const assignedUsd = agg.usd > 0
                ? agg.usd
                : (pkg.assigned_cost_mxn ? parseFloat(pkg.assigned_cost_mxn) : 0);
            const fx = chinaAirFx || 0;
            const assignedMxn = fx > 0 ? assignedUsd * fx : assignedUsd;
            // Saldo / pagado vienen de china_receipts en MXN reales (post-pago).
            // Si saldo_pendiente legacy == assigned_cost_mxn legacy (USD) y monto_pagado=0,
            // recalcular saldo en MXN.
            const legacySaldo = pkg.saldo_pendiente ? parseFloat(pkg.saldo_pendiente) : 0;
            const legacyPaid = pkg.monto_pagado ? parseFloat(pkg.monto_pagado) : 0;
            const saldoMxn = legacyPaid > 0
                ? legacySaldo
                : (assignedMxn - legacyPaid);
            // 🎯 Tarifa: agg.tariff (mode de packages) → fallback usuario.
            const tariffType: string | null = agg.tariff || userTariffFallback.tariff;
            // 💰 USD/kg: SIEMPRE del tarifario oficial (air_client_tariffs > air_tariffs).
            // Nunca dividir USD/peso porque el total puede incluir cargos extras (GEX, etc.).
            const perKgFromTarifa = tariffType && tariffPriceMap[tariffType] ? tariffPriceMap[tariffType] : null;
            const finalPerKg = perKgFromTarifa
                || agg.perKg                                  // valor guardado en packages
                || userTariffFallback.perKg                   // último valor histórico del usuario
                || null;
            return ({
            id: pkg.id + 200000, // Offset para evitar colisión de IDs
            payment_source_id: pkg.id,
            tracking_internal: pkg.fno,
            tracking_provider: pkg.international_tracking || null,
            description: `Aéreo China - ${pkg.total_qty || 1} cajas`,
            custom_label: pkg.custom_label || null,
            weight: pkg.total_weight ? parseFloat(pkg.total_weight) : null,
            volume: pkg.total_cbm ? parseFloat(pkg.total_cbm) : null,
            dimensions: null,
            declared_value: null,
            status: pkg.status,
            statusLabel: getChinaAirStatusLabel(pkg.status),
            carrier: 'Aéreo China',
            national_carrier: pkg.national_carrier || null,
            national_tracking: pkg.national_tracking || null,
            national_label_url: pkg.national_label_url || null,
            // Quién puso la etiqueta. El portal lo necesita para saber si el cliente
            // puede subir la suya: puede reemplazar la que él mismo subió, pero no
            // una que ya generamos nosotros (tarea 718).
            national_label_source: pkg.national_label_source || null,
            destination_city: 'CEDIS MTY',
            destination_country: 'MX',
            image_url: pkg.evidence_urls && pkg.evidence_urls.length > 0 ? pkg.evidence_urls[0] : null,
            is_master: false,
            total_boxes: pkg.total_qty || 1,
            received_at: pkg.created_at,
            delivered_at: pkg.status === 'delivered' ? pkg.updated_at : null,
            created_at: pkg.created_at,
            consolidation_id: null,
            consolidation_status: null,
            warehouse_location: pkg.status === 'received_origin' ? 'China' : 'En Tránsito',
            service_type: 'china_air',
            shipment_type: 'china_air',
            shipping_mark: pkg.shipping_mark,
            // 🛡️ GEX - Garantía Extendida
            has_gex: pkg.has_gex || false,
            gex_folio: pkg.gex_folio || null,
            // Instrucciones de entrega (china_receipts)
            delivery_address_id: pkg.delivery_address_id || null,
            assigned_address_id: pkg.delivery_address_id || null,
            // Dirección asignada resuelta (aunque sea interna "EntregaX Sync",
            // que no aparece en la lista de direcciones del cliente) para que el
            // detalle pueda mostrarla en vez de "Dirección asignada (ID: …)".
            assigned_address: pkg.da_street ? {
              id: pkg.delivery_address_id,
              street: pkg.da_street,
              exterior_number: pkg.da_ext,
              interior_number: pkg.da_int,
              colony: pkg.da_neigh,
              city: pkg.da_city,
              state: pkg.da_state,
              zip_code: pkg.da_zip,
              contact_name: pkg.da_recipient,
              phone: pkg.da_phone,
            } : null,
            delivery_instructions: pkg.delivery_instructions || null,
            // Paquetería asignada y costos
            national_shipping_cost: pkg.national_shipping_cost ? parseFloat(pkg.national_shipping_cost) : 0,
            assigned_cost_mxn: assignedMxn,
            assigned_cost_usd: assignedUsd,
            registered_exchange_rate: fx > 0 ? fx : null,
            // Tarifa aérea (para detalle de cálculo "kg × USD/kg")
            // Fuente única de verdad: tarifario oficial (air_client_tariffs / air_tariffs).
            air_tariff_type: tariffType,
            air_price_per_kg: finalPerKg,
            air_sale_price: assignedUsd,
            saldo_pendiente: saldoMxn,
            monto_pagado: legacyPaid,
            // Estado de pago del cliente
            client_paid: pkg.payment_status === 'paid' || (pkg.saldo_pendiente !== null && parseFloat(pkg.saldo_pendiente) === 0 && parseFloat(pkg.assigned_cost_mxn || 0) > 0),
            payment_status: pkg.payment_status || null
        });
        });

        // 4. Paquetes DHL (dhl_shipments)
        const dhlResult = await pool.query(`
            SELECT ds.*, u.full_name, u.box_id,
              CASE WHEN ds.has_gex THEN
                COALESCE((SELECT w.total_cost_mxn FROM warranties w WHERE w.gex_folio = ds.gex_folio LIMIT 1), 0)
              ELSE 0 END as gex_cost
            FROM dhl_shipments ds
            LEFT JOIN users u ON ds.user_id = u.id
            -- Guía con proceso especial: no aparece hasta que operaciones le
            -- asigna su costo real; si no, el cliente vería uno de tarifa que
            -- no corresponde (tarea 573).
            WHERE ds.user_id = $1
              AND COALESCE(ds.costo_retenido, FALSE) = FALSE
            ORDER BY ds.created_at DESC
        `, [userId]);

        const dhlPackages = dhlResult.rows.map(pkg => {
            // Mapear estado DHL a estado visual
            const getDhlStatusLabel = (status: string): string => {
                const labels: Record<string, string> = {
                    'pending_inspection': '🔍 Pendiente Inspección',
                    'received_mty': '📦 Recibido MTY',
                    'inspected': '✅ Inspeccionado',
                    'pending_payment': '💳 Pendiente de Pago',
                    'paid': '✅ Pagado',
                    'dispatched': '🚚 Enviado',
                    'delivered': '✅ Entregado'
                };
                return labels[status] || status;
            };

            return {
                id: pkg.id + 300000, // Offset para evitar colisión de IDs
                payment_source_id: pkg.id,
                tracking_internal: pkg.secondary_tracking || pkg.inbound_tracking,
                dhl_child_tracking: pkg.secondary_tracking ? pkg.inbound_tracking : null,
                tracking_provider: pkg.national_tracking || null,
                description: pkg.description || 'Paquete DHL',
                weight: pkg.weight_kg ? parseFloat(pkg.weight_kg) : null,
                dimensions: pkg.length_cm && pkg.width_cm && pkg.height_cm 
                    ? `${pkg.length_cm}×${pkg.width_cm}×${pkg.height_cm} cm` 
                    : null,
                declared_value: pkg.import_cost_usd ? parseFloat(pkg.import_cost_usd) : null,
                status: pkg.status,
                statusLabel: getDhlStatusLabel(pkg.status),
                carrier: pkg.national_carrier || 'DHL Express',
                national_carrier: pkg.national_carrier || null,
                national_tracking: pkg.national_tracking || null,
                national_label_url: pkg.national_label_url || null,
                // Quién puso la etiqueta. El portal lo necesita para saber si el cliente
                // puede subir la suya: puede reemplazar la que él mismo subió, pero no
                // una que ya generamos nosotros (tarea 718).
                national_label_source: pkg.national_label_source || null,
                destination_city: 'MTY',
                destination_country: 'MX',
                image_url: pkg.photos && pkg.photos.length > 0 ? pkg.photos[0] : null,
                is_master: false,
                total_boxes: 1,
                received_at: pkg.inspected_at || pkg.created_at,
                delivered_at: pkg.status === 'delivered' ? pkg.updated_at : null,
                created_at: pkg.created_at,
                consolidation_id: null,
                consolidation_status: null,
                warehouse_location: 'mx_cedis',
                service_type: 'AA_DHL',
                shipment_type: 'dhl',
                // Info específica DHL
                import_cost_usd: pkg.import_cost_usd ? parseFloat(pkg.import_cost_usd) : null,
                import_cost_mxn: pkg.import_cost_mxn ? parseFloat(pkg.import_cost_mxn) : null,
                import_tax_mxn: pkg.import_tax_mxn ? parseFloat(pkg.import_tax_mxn) : null,
                exchange_rate: pkg.exchange_rate ? parseFloat(pkg.exchange_rate) : null,
                national_cost_mxn: pkg.national_cost_mxn ? parseFloat(pkg.national_cost_mxn) : null,
                total_cost_mxn: pkg.total_cost_mxn ? parseFloat(pkg.total_cost_mxn) : null,
                paid_at: pkg.paid_at,
                // Costos para módulo cliente — GEX incluido en assigned/saldo para consistencia
                national_shipping_cost: 0, // ya está dentro de total_cost_mxn
                // El cobro sale de dhlCosting, la fuente única: importación
                // (que YA trae el impuesto) + paquetería. Antes la ruta de
                // respaldo hacía imp + tax + nat y cobraba el impuesto dos
                // veces — $5,175.75 donde eran $4,785.75 (TKT-2026-2399).
                assigned_cost_mxn: (() => {
                    const gex = parseFloat(pkg.gex_cost) || 0;
                    return Math.round((cobroDhlMxn(pkg) + gex) * 100) / 100;
                })(),
                saldo_pendiente: (() => {
                    const gex = parseFloat(pkg.gex_cost) || 0;
                    const paid = parseFloat(pkg.monto_pagado) || 0;
                    return Math.max(0, Math.round((cobroDhlMxn(pkg) + gex - paid) * 100) / 100);
                })(),
                monto_pagado: pkg.monto_pagado ? parseFloat(pkg.monto_pagado) : 0,
                // GEX — ya en assigned_cost_mxn; gex_total_cost=0 evita doble conteo
                has_gex: pkg.has_gex || false,
                gex_folio: pkg.gex_folio || null,
                gex_total_cost: 0,
                // Instrucciones de entrega
                delivery_address_id: pkg.delivery_address_id || null,
                has_delivery_instructions: !!pkg.delivery_address_id,
                // Estado de pago
                clientPaid: !!pkg.paid_at,
                paymentStatus: pkg.paid_at ? 'paid' : null,
                clientPaidAt: pkg.paid_at || null,
            };
        });

        // 5. Contenedores FCL (containers) - Full Container Load
        const fclResult = await pool.query(`
            SELECT c.*, 
                   lc.box_id as legacy_box_id,
                   lc.full_name as client_name
            FROM containers c
            LEFT JOIN legacy_clients lc ON c.legacy_client_id = lc.id
            WHERE c.client_user_id = $1 OR c.legacy_client_id IN (
                SELECT lc2.id FROM legacy_clients lc2 
                JOIN users u ON UPPER(u.box_id) = UPPER(lc2.box_id)
                WHERE u.id = $1
            )
            ORDER BY c.created_at DESC
        `, [userId]);

        const fclPackages = fclResult.rows.map(container => {
            // Mapear estado del container a estado visual
            const getFclStatusLabel = (status: string): string => {
                const labels: Record<string, string> = {
                    'draft': '📝 Borrador',
                    'pending': '⏳ Pendiente',
                    'received_origin': '📦 Recibido Origen',
                    'in_transit': '🚢 En Tránsito',
                    'docs_received': '📄 Documentos Recibidos',
                    'procedure_requested': '📝 Trámite Solicitado',
                    'cbp_signature_received': '🖊️ Firma Electrónica CBP Recibida',
                    'arrived_port': '⚓ Llegó a Puerto',
                    'customs': '🛃 En Aduana',
                    'released': '✅ Liberado',
                    'in_yard': '🏭 En Patio',
                    'delivered': '✅ Entregado',
                    'closed': '🔒 Cerrado'
                };
                return labels[status] || status;
            };

            return {
                id: container.id + 400000, // Offset para evitar colisión de IDs
                tracking_internal: container.reference_code,
                tracking_provider: container.bl_number || null,
                description: `FCL ${container.container_number || 'Sin Contenedor'}`,
                weight: container.total_weight_kg ? parseFloat(container.total_weight_kg) : null,
                volume: container.total_cbm ? parseFloat(container.total_cbm) : null,
                dimensions: null,
                declared_value: null,
                status: container.status,
                statusLabel: getFclStatusLabel(container.status),
                carrier: container.shipping_line || 'Marítimo FCL',
                destination_city: 'MTY',
                destination_country: 'MX',
                image_url: null,
                is_master: true,
                total_boxes: container.total_packages || 1,
                received_at: container.created_at,
                delivered_at: container.status === 'delivered' ? container.updated_at : null,
                created_at: container.created_at,
                consolidation_id: null,
                consolidation_status: null,
                warehouse_location: container.current_location || 'En Tránsito',
                service_type: 'fcl',
                shipment_type: 'fcl',
                // Info específica FCL
                container_number: container.container_number,
                bl_number: container.bl_number,
                vessel_name: container.vessel_name,
                voyage_number: container.voyage_number,
                port_of_loading: container.port_of_loading,
                port_of_discharge: container.port_of_discharge,
                eta: container.eta,
                has_gex: false,
                gex_folio: null
            };
        });

        // Combinar todos los tipos
        // ✈️ TDI Express — envíos de la ruta TDI-EXPRES capturados para este cliente.
        // Se exponen como shipment_type 'tdi_express' para que aparezcan bajo el filtro Aéreo.
        //
        // Trae:
        //   - Masters (is_master=true) con sus hijas agregadas en captured_boxes.
        //   - Packages individuales (master_id IS NULL AND is_master=false) — TDX
        //     creadas de forma suelta desde admin, sin embarque multi-caja.
        //
        // Excluye las hijas que ya están agrupadas bajo un master (master_id IS NOT NULL),
        // para no duplicar visualmente la entrada.
        let tdiExpressPackages: any[] = [];
        try {
            const tdiRes = await pool.query(`
                SELECT m.*,
                    (SELECT COUNT(*) FROM packages c WHERE c.master_id = m.id) AS captured_boxes
                FROM packages m
                WHERE (m.air_source = 'tdi_express' OR LOWER(COALESCE(m.service_type, '')) = 'tdi_express')
                  AND (m.is_master = true OR m.master_id IS NULL)
                  AND (m.user_id = $1 OR ($2::text IS NOT NULL AND UPPER(m.box_id) = UPPER($2::text)))
                  -- (1111) Igual que POBOX: las shipped+pagadas se devuelven para que la
                  -- app las muestre en Historial como "En camino" con su guia nacional.
                ORDER BY m.created_at DESC
            `, [userId, userBoxId]);
            tdiExpressPackages = tdiRes.rows.map((pkg: any) => ({
                id: pkg.id,
                tracking_internal: pkg.tracking_internal,
                tracking_provider: null,
                description: `TDI Express - ${pkg.total_boxes || 1} cajas`,
                // Etiqueta personalizada (alias del cliente). Sin esto la app
                // nunca la leía y siempre mostraba "TDI Express - N cajas".
                custom_label: pkg.custom_label || null,
                weight: pkg.weight ? parseFloat(pkg.weight) : null,
                volume: null,
                dimensions: null,
                declared_value: null,
                status: pkg.status,
                statusLabel: null,
                carrier: 'TDI Express',
                national_carrier: pkg.national_carrier || null,
                national_tracking: pkg.national_tracking || null,
                national_label_url: pkg.national_label_url || null,
                // Quién puso la etiqueta. El portal lo necesita para saber si el cliente
                // puede subir la suya: puede reemplazar la que él mismo subió, pero no
                // una que ya generamos nosotros (tarea 718).
                national_label_source: pkg.national_label_source || null,
                destination_city: 'CEDIS MTY',
                destination_country: 'MX',
                image_url: null,
                is_master: true,
                total_boxes: pkg.total_boxes || 1,
                received_at: pkg.received_at || pkg.created_at,
                delivered_at: pkg.status === 'delivered' ? pkg.updated_at : null,
                created_at: pkg.created_at,
                consolidation_id: null,
                consolidation_status: null,
                warehouse_location: 'TDI Express',
                service_type: 'tdi_express',
                shipment_type: 'tdi_express',
                shipping_mark: pkg.box_id || null,
                has_gex: false,
                gex_folio: null,
                // 🏠 Instrucciones de entrega: assigned_address_id se llena al asignarlas
                assigned_address_id: pkg.assigned_address_id || null,
                delivery_address_id: pkg.assigned_address_id || null,
                delivery_instructions: pkg.notes || null,
                has_delivery_instructions: !!pkg.assigned_address_id,
                national_shipping_cost: pkg.national_shipping_cost ? parseFloat(pkg.national_shipping_cost) : 0,
                // 💰 Costos (para el flujo de pago)
                assigned_cost_mxn: pkg.assigned_cost_mxn ? parseFloat(pkg.assigned_cost_mxn) : null,
                saldo_pendiente: pkg.saldo_pendiente != null ? parseFloat(pkg.saldo_pendiente) : null,
                monto_pagado: pkg.monto_pagado ? parseFloat(pkg.monto_pagado) : null,
            }));
        } catch (e) {
            console.error('[getMyPackages] TDI Express error:', e);
        }

        const allPackages = [...airPackages, ...maritimePackages, ...chinaAirPackages, ...dhlPackages, ...fclPackages, ...tdiExpressPackages];

        // Ordenar por fecha de creación
        allPackages.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

        // Enriquecer con cargos extra (guias_ajustes_financieros) — se matchea por
        // tracking para evitar colisiones de id entre tablas. cargo_extra suma, descuento resta.
        // USD → MXN con TC de TDI (único servicio que registra USD por ahora).
        try {
            let tcUsdToMxn = 1;
            try {
                const tcR = await pool.query(`
                    SELECT COALESCE(tipo_cambio_manual, ultimo_tc_api, 17.77) + COALESCE(sobreprecio, 0) AS tc
                    FROM exchange_rate_config WHERE servicio = 'tdi' AND estado = TRUE LIMIT 1
                `);
                if (tcR.rows.length > 0) tcUsdToMxn = Number(tcR.rows[0].tc) || 1;
            } catch { /* fallback 1 */ }

            const trackingOf = (o: any): string[] => {
                const arr: string[] = [];
                if (o?.tracking_internal) arr.push(String(o.tracking_internal));
                if (o?.tracking) arr.push(String(o.tracking));
                return arr;
            };
            const allTrackings = new Set<string>();
            for (const p of allPackages) {
                for (const t of trackingOf(p)) allTrackings.add(t);
                const kids = (p as any).included_guides || (p as any).child_packages || [];
                if (Array.isArray(kids)) for (const c of kids) for (const t of trackingOf(c)) allTrackings.add(t);
            }
            if (allTrackings.size > 0) {
                const chRes = await pool.query(
                    `SELECT guia_tracking, tipo, monto, moneda, concepto FROM guias_ajustes_financieros
                     WHERE activo = true AND guia_tracking = ANY($1::text[])`,
                    [Array.from(allTrackings)]
                );
                const byTracking: Record<string, { total: number; descs: string[] }> = {};
                for (const r of chRes.rows) {
                    const key = String(r.guia_tracking);
                    if (!byTracking[key]) byTracking[key] = { total: 0, descs: [] };
                    const monedaUp = String(r.moneda || 'MXN').toUpperCase();
                    const m = Number(r.monto) || 0;
                    const mMxn = monedaUp === 'USD' ? m * tcUsdToMxn : m;
                    byTracking[key].total += (r.tipo === 'descuento' ? -1 : 1) * mMxn;
                    if (r.concepto) byTracking[key].descs.push(r.concepto);
                }
                for (const p of allPackages as any[]) {
                    let total = 0; const descs: string[] = [];
                    const keys = trackingOf(p);
                    const kids = p.included_guides || p.child_packages || [];
                    if (Array.isArray(kids)) for (const c of kids) keys.push(...trackingOf(c));
                    for (const k of keys) {
                        const e = byTracking[k];
                        if (e) { total += e.total; descs.push(...e.descs); }
                    }
                    p.extra_charges_total = total;
                    p.extra_charges_desc = [...new Set(descs)].join(', ');
                }
            }
        } catch (e) {
            console.error('[getMyPackages] extra charges enrichment error:', e);
        }

        res.json(allPackages);
    } catch (error) {
        console.error('Error al obtener mis paquetes:', error);
        res.status(500).json({ error: 'Error al obtener mis paquetes' });
    }
};

// ============ ESTADÍSTICAS ============
export const getPackageStats = async (_req: Request, res: Response): Promise<void> => {
    try {
        const stats = await pool.query(`
            SELECT 
                COUNT(*) FILTER (WHERE is_master = true OR master_id IS NULL) as total_shipments,
                COUNT(*) as total_packages,
                COUNT(*) FILTER (WHERE status = 'received' AND (is_master = true OR master_id IS NULL)) as received,
                COUNT(*) FILTER (WHERE status = 'in_transit' AND (is_master = true OR master_id IS NULL)) as in_transit,
                COUNT(*) FILTER (WHERE status = 'customs' AND (is_master = true OR master_id IS NULL)) as customs,
                COUNT(*) FILTER (WHERE status = 'ready_pickup' AND (is_master = true OR master_id IS NULL)) as ready_pickup,
                COUNT(*) FILTER (WHERE status = 'delivered' AND (is_master = true OR master_id IS NULL)) as delivered,
                COUNT(*) FILTER (WHERE DATE(received_at) = CURRENT_DATE AND (is_master = true OR master_id IS NULL)) as received_today
            FROM packages
        `);
        const data = stats.rows[0];

        res.json({ success: true, stats: {
            totalShipments: parseInt(data.total_shipments), totalPackages: parseInt(data.total_packages),
            byStatus: { received: parseInt(data.received), inTransit: parseInt(data.in_transit),
                customs: parseInt(data.customs), readyPickup: parseInt(data.ready_pickup), delivered: parseInt(data.delivered) },
            today: { received: parseInt(data.received_today) }
        }});
    } catch (error) {
        console.error('Error:', error);
        res.status(500).json({ error: 'Error' });
    }
};

// ============ ETIQUETAS ============
export const getShipmentLabels = async (req: Request, res: Response): Promise<void> => {
    try {
        const { id } = req.params;
        const result = await pool.query(`SELECT p.*, u.full_name, u.email, u.box_id AS user_box_id, u.phone
            FROM packages p LEFT JOIN users u ON p.user_id = u.id WHERE p.id = $1`, [id]);

        if (result.rows.length === 0) { res.status(404).json({ error: 'No encontrado' }); return; }

        const pkg = result.rows[0];

        // Resolver nombre y casillero: user > legacy_client (por box_id) > sin cliente
        let clientName = pkg.full_name || null;
        let clientBoxId = pkg.user_box_id || pkg.box_id || null;
        if (!clientName && pkg.box_id) {
            try {
                const legacyResult = await pool.query('SELECT full_name, box_id FROM legacy_clients WHERE UPPER(box_id) = UPPER($1)', [pkg.box_id]);
                if (legacyResult.rows.length > 0) {
                    clientName = legacyResult.rows[0].full_name;
                    clientBoxId = legacyResult.rows[0].box_id;
                }
            } catch (e) { /* ignore */ }
        }
        clientName = clientName || 'SIN CLIENTE';
        clientBoxId = clientBoxId || 'PENDIENTE';

        const labels = [];

        if (pkg.is_master) {
            labels.push({ boxNumber: 0, totalBoxes: pkg.total_boxes, tracking: pkg.tracking_internal,
                labelCode: pkg.tracking_internal, barcode: pkg.tracking_internal.replace(/-/g, ''),
                isMaster: true, client: { name: clientName, boxId: clientBoxId },
                clientName, clientBoxId,
                package: { description: pkg.description, weight: parseFloat(pkg.weight), totalBoxes: pkg.total_boxes },
                description: pkg.description, weight: parseFloat(pkg.weight),
                destinationCity: pkg.destination_city, destinationCountry: pkg.destination_country,
                carrier: pkg.carrier, receivedAt: pkg.received_at,
                printedAt: new Date().toISOString() });

            const children = await pool.query('SELECT * FROM packages WHERE master_id = $1 ORDER BY box_number', [id]);
            for (const child of children.rows) {
                labels.push({ boxNumber: child.box_number, totalBoxes: child.total_boxes,
                    tracking: child.tracking_internal, labelCode: child.tracking_internal,
                    barcode: child.tracking_internal.replace(/-/g, ''), masterTracking: pkg.tracking_internal,
                    isMaster: false, client: { name: clientName, boxId: clientBoxId },
                    clientName, clientBoxId,
                    package: { description: child.description, weight: parseFloat(child.weight),
                        dimensions: formatDimensions(parseFloat(child.pkg_length), parseFloat(child.pkg_width), parseFloat(child.pkg_height)) },
                    description: child.description, weight: parseFloat(child.weight),
                    dimensions: formatDimensions(parseFloat(child.pkg_length), parseFloat(child.pkg_width), parseFloat(child.pkg_height)),
                    destinationCity: pkg.destination_city, destinationCountry: pkg.destination_country,
                    carrier: pkg.carrier, receivedAt: pkg.received_at,
                    printedAt: new Date().toISOString() });
            }
        } else {
            labels.push({ boxNumber: 1, totalBoxes: 1, tracking: pkg.tracking_internal,
                labelCode: pkg.tracking_internal, barcode: pkg.tracking_internal.replace(/-/g, ''),
                isMaster: false, client: { name: clientName, boxId: clientBoxId },
                clientName, clientBoxId,
                package: { description: pkg.description, weight: parseFloat(pkg.weight),
                    dimensions: formatDimensions(parseFloat(pkg.pkg_length), parseFloat(pkg.pkg_width), parseFloat(pkg.pkg_height)) },
                description: pkg.description, weight: parseFloat(pkg.weight),
                dimensions: formatDimensions(parseFloat(pkg.pkg_length), parseFloat(pkg.pkg_width), parseFloat(pkg.pkg_height)),
                destinationCity: pkg.destination_city, destinationCountry: pkg.destination_country,
                carrier: pkg.carrier, receivedAt: pkg.received_at,
                printedAt: new Date().toISOString() });
        }

        res.json({ success: true, packageId: pkg.id, tracking: pkg.tracking_internal,
            isMaster: pkg.is_master, totalLabels: labels.length, labels });
    } catch (error) {
        console.error('Error:', error);
        res.status(500).json({ error: 'Error' });
    }
};

// ============ CREAR CONSOLIDACIÓN (Solicitud de Envío desde App) ============
export const createConsolidation = async (req: Request, res: Response): Promise<any> => {
    try {
        const { userId, packageIds } = req.body;

        // 1. Validar que haya paquetes
        if (!packageIds || packageIds.length === 0) {
            return res.status(400).json({ error: 'No seleccionaste paquetes' });
        }

        // 2. Verificar que los paquetes no tengan ya consolidation_id (ya fueron procesados)
        const packagesCheck = await pool.query(
            'SELECT id, consolidation_id, status, tracking_internal FROM packages WHERE id = ANY($1)',
            [packageIds]
        );

        // Filtrar paquetes que ya tienen consolidación
        const alreadyConsolidated = packagesCheck.rows.filter(p => p.consolidation_id !== null);
        if (alreadyConsolidated.length > 0) {
            // Si TODOS ya tienen consolidación, retornar el ID de la consolidación existente
            if (alreadyConsolidated.length === packageIds.length) {
                const existingConsolidationId = alreadyConsolidated[0].consolidation_id;
                return res.status(200).json({
                    message: 'Tu envío ya está en proceso',
                    orderId: existingConsolidationId,
                    alreadyProcessed: true
                });
            }
        }

        // Calcular peso total solo de paquetes sin consolidar
        const validPackageIds = packagesCheck.rows
            .filter(p => p.consolidation_id === null)
            .map(p => p.id);
        
        if (validPackageIds.length === 0) {
            return res.status(400).json({ error: 'Todos los paquetes seleccionados ya están en proceso' });
        }

        const weightResult = await pool.query(
            'SELECT SUM(weight) as total FROM packages WHERE id = ANY($1)',
            [validPackageIds]
        );
        const totalWeight = weightResult.rows[0].total || 0;

        // 3. Crear la Consolidación (La "Carpeta" del pedido)
        const consolidationResult = await pool.query(
            'INSERT INTO consolidations (user_id, total_weight, status) VALUES ($1, $2, $3) RETURNING id',
            [userId, totalWeight, 'requested']
        );
        const consolidationId = consolidationResult.rows[0].id;

        // 4. Actualizar los paquetes: Los marcamos como "En Proceso" y los vinculamos a la orden
        await pool.query(
            `UPDATE packages 
             SET status = 'in_transit', consolidation_id = $1 
             WHERE id = ANY($2)`,
            [consolidationId, validPackageIds]
        );

        // 5. ¡Éxito!
        res.status(201).json({
            message: 'Orden creada exitosamente',
            orderId: consolidationId
        });

    } catch (error) {
        console.error('Error al crear consolidación:', error);
        res.status(500).json({ error: 'Error al consolidar' });
    }
};

// ============ ADMIN: Ver todas las consolidaciones (Órdenes de salida) ============
export const getAdminConsolidations = async (req: Request, res: Response): Promise<any> => {
    try {
        // JOIN para traer: Datos de consolidación + Box ID + Paquetes del usuario (solo US-)
        const query = `
            SELECT 
                c.id, 
                c.status, 
                c.total_weight, 
                c.created_at,
                u.box_id,
                (SELECT COUNT(*) FROM packages p WHERE p.user_id = c.user_id AND p.tracking_internal LIKE 'US-%' AND p.service_type = 'POBOX_USA') as package_count,
                (SELECT STRING_AGG(p.tracking_internal, ', ') FROM packages p WHERE p.user_id = c.user_id AND p.tracking_internal LIKE 'US-%' AND p.service_type = 'POBOX_USA') as trackings
            FROM consolidations c
            JOIN users u ON c.user_id = u.id
            ORDER BY c.created_at DESC
        `;
        
        const response = await pool.query(query);
        res.json(response.rows);
    } catch (error) {
        console.error('Error al obtener consolidaciones:', error);
        res.status(500).json({ error: 'Error al obtener consolidaciones' });
    }
};

// ============ ADMIN: Despachar consolidación (Confirmar salida) ============
export const dispatchConsolidation = async (req: Request, res: Response): Promise<any> => {
    try {
        const { consolidationId, masterTracking } = req.body;

        if (!consolidationId) {
            return res.status(400).json({ error: 'El ID de consolidación es requerido' });
        }

        // 1. Verificar que la consolidación existe y está en estado 'requested'
        const checkQuery = await pool.query(
            'SELECT id, status FROM consolidations WHERE id = $1',
            [consolidationId]
        );

        if (checkQuery.rows.length === 0) {
            return res.status(404).json({ error: 'Consolidación no encontrada' });
        }

        if (checkQuery.rows[0].status === 'shipped') {
            return res.status(400).json({ error: 'Esta consolidación ya fue despachada' });
        }

        // 2. Actualizar estatus de la Consolidación a 'in_transit' y guardar fecha de despacho
        await pool.query(
            `UPDATE consolidations 
             SET status = 'in_transit', updated_at = NOW(), dispatched_at = NOW(), master_tracking = $2
             WHERE id = $1`,
            [consolidationId, masterTracking || null]
        );

        // 3. Actualizar los paquetes: cambiar estado y opcionalmente guardar guía master
        if (masterTracking) {
            await pool.query(
                `UPDATE packages 
                 SET status = 'in_transit', tracking_provider = $1, updated_at = NOW() 
                 WHERE consolidation_id = $2`,
                [masterTracking, consolidationId]
            );
        } else {
            await pool.query(
                `UPDATE packages 
                 SET status = 'in_transit', updated_at = NOW() 
                 WHERE consolidation_id = $1`,
                [consolidationId]
            );
        }

        res.json({ 
            message: 'Consolidación despachada exitosamente',
            consolidationId,
            masterTracking: masterTracking || null,
            dispatchedAt: new Date().toISOString()
        });

    } catch (error) {
        console.error('Error al despachar consolidación:', error);
        res.status(500).json({ error: 'Error al despachar consolidación' });
    }
};

// ============ ASIGNAR INSTRUCCIONES DE ENTREGA (GENÉRICO) ============
/**
 * Captura best-effort de un fallo al guardar instrucciones (tarea 1165). El
 * capturador original solo grababa las excepciones (500); pero el "Error al
 * guardar instrucciones de entrega" que ve el cliente puede ser un 404/403/400
 * (p.ej. el móvil manda packageType='usa' por defecto y el backend no encuentra
 * la guía externa del cliente). Ahora TODO fallo del endpoint se registra con la
 * guía, el tipo y el motivo para pinpointear la causa en la próxima ocurrencia.
 */
async function logFalloInstruccion(req: Request, status: number, motivo: string): Promise<void> {
    try {
        await pool.query(
            `CREATE TABLE IF NOT EXISTS instruccion_entrega_errores (
               id SERIAL PRIMARY KEY, package_type TEXT, package_id TEXT, user_id INTEGER,
               error_message TEXT, error_stack TEXT, body JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
        await pool.query(
            `INSERT INTO instruccion_entrega_errores (package_type, package_id, user_id, error_message, error_stack, body)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [(req.params as any)?.packageType || null, String((req.params as any)?.packageId || ''),
             (req as any)?.user?.userId || null, `HTTP ${status}: ${motivo}`.slice(0, 2000),
             null, JSON.stringify(req.body || {})]);
    } catch (e: any) {
        console.warn('[instrucciones] no pude registrar el fallo:', e?.message);
    }
}

/**
 * Endpoint genérico para asignar dirección e instrucciones de entrega
 * Funciona para: packages (PO Box USA), maritime_orders, china_receipts
 */
export const assignDeliveryInstructions = async (req: Request, res: Response) => {
    try {
        const { packageId, packageType: packageTypeRaw } = req.params; // packageType: 'usa' | 'maritime' | 'china_air' | 'dhl'
        // El id manda sobre el tipo. Las guias DHL viajan con el id +300000 y
        // las marítimas con +100000: si el id trae ese offset, la guia es de esa
        // tabla aunque el tipo diga otra cosa.
        //
        // La app arma el tipo con `shipment_type || 'usa'`, asi que una guia DHL
        // a la que no le llegue el shipment_type se manda como 'usa', se busca en
        // la tabla equivocada y falla aunque exista (TKT-2026-2767).
        const idNum = Number(packageId);
        let packageType = (packageTypeRaw !== 'dhl' && packageTypeRaw !== 'maritime' && idNum >= 300000)
            ? 'dhl'
            : packageTypeRaw;

        // El desplazamiento no alcanza cuando el id es CHICO. Los ids se repiten
        // entre tablas: el dhl_shipments 1107 de Sankie Guo (S105) convive con el
        // packages 1107, que es una guia aerea de OTRO cliente. Si la app manda
        // 'usa' para esa guia DHL, se busca en packages, se encuentra la del otro
        // y el guardado falla — o, peor, podria escribir instrucciones sobre el
        // envio de alguien mas. Es lo que reporto en el TKT-2026-2811 y es la
        // segunda vez que le pasa.
        //
        // Cuando el que pide es el DUEÑO, la propiedad desempata sin ambiguedad:
        // si ese id NO es suyo en packages pero SI lo es en dhl_shipments, la
        // guia es DHL. Solo se corrige cuando el resultado es inequivoco; si no,
        // se deja como venia y manda la logica de siempre.
        if (packageType !== 'dhl' && packageType !== 'maritime' && Number.isFinite(idNum) && idNum > 0) {
            try {
                const uid = (req as any).user?.userId;
                if (uid) {
                    const esMioEnPackages = (await pool.query(
                        `SELECT 1 FROM packages WHERE id = $1 AND user_id = $2 LIMIT 1`, [idNum, uid])).rows.length > 0;
                    if (!esMioEnPackages) {
                        const esMioEnDhl = (await pool.query(
                            `SELECT 1 FROM dhl_shipments WHERE id = $1 AND user_id = $2 LIMIT 1`, [idNum, uid])).rows.length > 0;
                        if (esMioEnDhl) packageType = 'dhl';
                    }
                }
            } catch (e: any) {
                console.warn('[Instrucciones Entrega] no pude desempatar por dueño:', e?.message);
            }
        }

        if (packageType !== packageTypeRaw) {
            console.warn(`[Instrucciones Entrega] Tipo corregido: llego '${packageTypeRaw}' para ${packageId}, se trata como '${packageType}'`);
        }
        const { deliveryAddressId, deliveryInstructions, carrier, carrierCost, carrierName, ocurreZip } = req.body;
        // 🚚 Por cobrar: el cliente le paga el flete a la paquetería al recibir,
        // así que nuestro cargo nacional es 0 y hay que dejar marcado con quién
        // va. La app solo mandaba 'paquete_express_pc' y no podía elegir entre
        // las de por cobrar del catálogo (TKT-2026-2385).
        const isCollectReq = req.body.isCollect === true || req.body.isCollect === 'true';

        // ✈️ Por cobrar NO aplica al aéreo China: ese tramo ya está pagado dentro
        // del flete aéreo y cobrarlo otra vez en la puerta es cobrarlo dos veces.
        //
        // La guardia existía solo en la pantalla de la app y comparaba contra
        // `shipment_type === 'china_air'`, valor que esa guía nunca trae: la
        // tabla `packages` se publica entera como 'air' (que aquí significa PO
        // Box USA). Por eso nunca se cumplía. Se revisa contra el service_type
        // REAL de la guía, que es el único dato que no depende de la pantalla.
        //
        // Solo se revisa cuando la guía vive en `packages`. Una DHL o una
        // marítima tienen su propio id y podrían chocar con el de un paquete
        // aéreo ajeno: revisarlas aquí bloquearía un por cobrar que sí es
        // válido (es la misma colisión de ids del comentario de arriba).
        if (isCollectReq && packageType !== 'dhl' && packageType !== 'maritime') {
            try {
                const svcR = await pool.query(
                    `SELECT service_type FROM packages WHERE id = $1`, [idNum]);
                if (svcR.rows.length > 0 && esAereoChina(svcR.rows[0].service_type)) {
                    console.warn(`[Instrucciones Entrega] por cobrar rechazado en aéreo: packages/${idNum}`);
                    return res.status(400).json({ success: false, error: MOTIVO_SIN_POR_COBRAR });
                }
            } catch (e: any) {
                console.warn('[Instrucciones Entrega] no pude revisar el servicio:', e?.message);
            }
        }

        const nationalDeliveryZipMobile: string | null = ocurreZip ? String(ocurreZip).trim() : null;
        const userId = (req as any).user.userId;
        const userRole = (req as any).user.role;

        console.log(`📦 [Instrucciones Entrega] Usuario ${userId} (${userRole}) actualizando ${packageType}/${packageId}`);
        console.log(`   Carrier: ${carrier}, Costo: ${carrierCost}, Nombre: ${carrierName}`);

        // 🔒 La etiqueta ya impresa manda.
        //
        // El domicilio ya viajo a la paqueteria: cambiarlo aqui solo cambia lo
        // que ve nuestra pantalla, la caja sigue al domicilio viejo y el
        // cliente cree que se corrigio. Ver `cambioDeInstrucciones.ts`.
        // Cambiar a la MISMA direccion no se bloquea: eso no es un cambio.
        if (noPuedeCambiarTrasEtiqueta(userRole)) {
            const tabla = packageType === 'dhl' ? 'dhl_shipments'
                        : packageType === 'maritime' ? 'maritime_orders'
                        : 'packages';
            const realId = packageType === 'dhl'
                ? (idNum >= 300000 ? idNum - 300000 : idNum)
                : packageType === 'maritime'
                    ? (idNum >= 100000 ? idNum - 100000 : idNum)
                    : idNum;
            const colDir = tabla === 'packages' ? 'assigned_address_id' : 'delivery_address_id';
            const etiquetada = await envioYaEtiquetado(tabla as any, realId);
            if (etiquetada) {
                const dirActual = await pool.query(
                    `SELECT ${colDir} AS dir FROM ${tabla} WHERE id = $1`, [realId]
                ).catch(() => ({ rows: [] as any[] }));
                // Solo se bloquea un CAMBIO de destino ya asignado. Si la guía aún
                // no tiene dirección (primera asignación) no hay nada que cambiar; el
                // candado bloqueaba la primera asignación cuando la guía ya traía una
                // national_label_url subida por el cliente (tarea 1210).
                const dirActualId = Number(dirActual.rows[0]?.dir) || 0;
                const esCambioReal = dirActualId > 0 && dirActualId !== Number(deliveryAddressId);
                if (esCambioReal) {
                    console.warn(`[Instrucciones Entrega] bloqueado: ${tabla}/${realId} ya etiquetada (${etiquetada.carrier || 's/carrier'})`);
                    return res.status(409).json({
                        success: false,
                        etiquetaImpresa: true,
                        guia: etiquetada.guia,
                        carrier: etiquetada.carrier,
                        error: LEYENDA_TICKET,
                    });
                }
            }
        }

        // Determinar si es Pick Up en sucursal.
        //
        // El identificador no es uno solo: el módulo de etiquetado manda
        // 'pickup_hidalgo' y el panel del cliente manda 'pickup'. Comparando
        // contra un solo valor, la opción del cliente caía en la rama normal:
        // no se aplicaba la regla de "solo $3 USD", se guardaba el 3 como si
        // fueran pesos y la orden salía con el flete PO Box completo
        // (US-9560882657: $9,101.11 en vez de ~$52, tarea 291).
        const _carrierPickup = String(carrier || '').toLowerCase().replace(/[\s-]+/g, '_');
        const isPickup = _carrierPickup === 'pickup'
            || _carrierPickup === 'pick_up'
            || _carrierPickup.startsWith('pickup_')
            || _carrierPickup.startsWith('pick_up_')
            || String(carrierName || '').toLowerCase().includes('pick up');

        // 🇺🇸 Guard: PO Box USA llega a CEDIS MTY; "EntregaX Local CDMX" NO aplica
        // (el mensajero local de CDMX no puede recoger de MTY). Rechazamos por si un
        // app viejo lo manda — destinos CDMX/otros deben ir por paquetería nacional.
        {
            const _ck = String(carrier || '').toLowerCase();
            const _cn = String(carrierName || '').toLowerCase();
            if (packageType === 'usa' && (_ck === 'entregax_local_cdmx' || _cn.includes('local cdmx'))) {
                return res.status(400).json({
                    success: false,
                    error: 'EntregaX Local CDMX no aplica para PO Box USA (la carga llega a CEDIS MTY). Para destinos en CDMX usa Paquete Express.',
                });
            }
        }

        // 🇲🇽 Guard: "EntregaX Local MTY" (clave carrier `local`) SOLO aplica
        // dentro de la zona metropolitana de Monterrey. Antes se dejaba pasar
        // para cualquier ZIP y el paquete quedaba mostrando "Local" en Cajito
        // aunque el destino fuera Guadalajara/CDMX/etc. Rechazamos temprano y
        // le pedimos al operador elegir un carrier foráneo real.
        if (!isPickup && deliveryAddressId) {
            const _ck = String(carrier || '').toLowerCase();
            const _cn = String(carrierName || '').toLowerCase();
            const looksLikeLocalMty =
                _ck === 'local' ||
                _ck === 'entregax_local' ||
                _ck === 'entregax_local_mty' ||
                _cn === 'entregax local' ||
                _cn === 'entregax local mty' ||
                _cn === 'local';
            if (looksLikeLocalMty) {
                try {
                    const zr = await pool.query(
                        'SELECT zip_code FROM addresses WHERE id = $1',
                        [deliveryAddressId]
                    );
                    const zip = zr.rows[0]?.zip_code || null;
                    if (!(await isMtyMetroZip(zip))) {
                        return res.status(400).json({
                            success: false,
                            error: `EntregaX Local MTY solo aplica para direcciones dentro de la zona metropolitana de Monterrey. Para el CP ${zip || '—'} elige una paquetería foránea (DHL, Paquete Express, Estafeta, etc.).`,
                        });
                    }
                } catch (guardErr) {
                    console.warn('[assign-instructions] no se pudo validar zip vs local MTY:', guardErr);
                }
            }
        }

        // ⚖️ Guard: una opcion con tope de peso NO se puede elegir para una caja
        // que lo pasa.
        //
        // La guia prepagada de Estafeta es de 1 kilo y viene con el Kit de
        // Bienvenida. La app la ofrecia en guias normales y se eligio para cajas
        // de 4, 8, 11, 13, 17.9, 23.3 y 23.4 kg: 8 guias, 102.6 kg con flete de
        // $99 (tarea 1003, TKT-2026-3544). El filtro ya se puso en la app, pero
        // vive en el bundle: un telefono que no haya tomado la actualizacion OTA
        // sigue mostrando la opcion, y los OTA se publican por runtime, asi que
        // hay telefonos que no la reciben. El tope tiene que vivir aqui tambien.
        //
        // El catalogo ya trae max_weight_kg; lo que faltaba era que alguien lo
        // respetara al guardar. Para una multipieza se mide la caja MAS PESADA,
        // igual que en la app: la guia se compra por caja.
        //
        // Solo aplica a `packages` (PO Box y aereo China). Las maritimas viajan
        // con id +100000 y las DHL con +300000, y no usan este catalogo.
        if (!isPickup && packageType !== 'maritime' && packageType !== 'dhl' && idNum < 100000) {
            const carrierKeyNorm = String(carrier || '').toLowerCase().replace(/[_\s-]+/g, '');
            if (carrierKeyNorm) {
                try {
                    const topeRes = await pool.query(
                        `SELECT name, max_weight_kg, COALESCE(solo_kit_bienvenida, false) AS solo_kit
                           FROM carrier_service_options
                          WHERE REPLACE(REPLACE(LOWER(carrier_key), '_', ''), ' ', '') = $1
                            AND is_active = true
                          LIMIT 1`,
                        [carrierKeyNorm]
                    );

                    // 🎁 Reservada al Kit de Bienvenida.
                    //
                    // La prepagada de 1 kg se compro para mandar el regalo del
                    // kit. El tope de peso solo la frenaba arriba de 1 kg, asi
                    // que una caja de cliente de 1 kg se la seguia llevando: 12
                    // de las 13 veces que se uso fue carga del cliente y solo 1
                    // un kit (TKT-2026-3716, tareas 1003 y 1065). Aqui se
                    // amarra a la guia: solo las USK- la pueden usar.
                    if (topeRes.rows[0]?.solo_kit === true) {
                        const guiaRes = await pool.query(
                            `SELECT tracking_internal FROM packages WHERE id = $1`, [idNum]
                        );
                        const guia = String(guiaRes.rows[0]?.tracking_internal || '');
                        if (!guia.startsWith('USK-')) {
                            console.warn(`\u26d4 [assign-instructions] ${carrier} es del Kit de Bienvenida y ${guia || idNum} no lo es: rechazado`);
                            return res.status(400).json({
                                success: false,
                                error: 'Esa guia prepagada esta reservada para el Kit de Bienvenida. Elige otra paqueteria.',
                            });
                        }
                    }

                    const tope = Number(topeRes.rows[0]?.max_weight_kg) || 0;
                    if (tope > 0) {
                        const pesoRes = await pool.query(
                            `SELECT GREATEST(
                                      COALESCE(p.weight, 0),
                                      COALESCE((SELECT MAX(c.weight) FROM packages c WHERE c.master_id = p.id), 0)
                                    ) AS peso
                               FROM packages p WHERE p.id = $1`,
                            [idNum]
                        );
                        const peso = Number(pesoRes.rows[0]?.peso) || 0;
                        if (peso > tope) {
                            const comoSeLlama = String(topeRes.rows[0]?.name || carrier);
                            console.warn(`⛔ [assign-instructions] ${comoSeLlama} tope ${tope} kg vs caja ${peso} kg (paquete ${idNum}): rechazado`);
                            return res.status(400).json({
                                success: false,
                                error: `Esa guia de ${comoSeLlama} es de ${tope} kg y esta caja pesa ${peso} kg. Elige otra paqueteria.`,
                            });
                        }
                    }
                } catch (topeErr: any) {
                    console.warn('[assign-instructions] no se pudo validar el tope de peso:', topeErr?.message);
                }
            }
        }

        // Verificar si es admin/operador para permitir actualizar paquetes de otros usuarios
        // La lista se queda como red de seguridad para los nombres de rol que
        // no viven en la jerarquia (ops_mx, ops_usa, ops_usa_pobox); el asesor
        // y el sub-asesor entran por nivel. Ver puedeInstruirPorOtro.
        const isAdmin = ['admin', 'super_admin', 'superadmin', 'ops_mx', 'ops_usa', 'ops_usa_pobox', 'branch_manager', 'director', 'warehouse_ops', 'counter_staff'].includes(String(userRole).toLowerCase())
            || puedeInstruirPorOtro(userRole);

        // Verificar que la dirección existe y pertenece al usuario (solo si no es pickup y no es admin)
        if (deliveryAddressId && !isPickup && !isAdmin) {
            const addressCheck = await pool.query(`
                SELECT id FROM addresses 
                WHERE id = $1 AND user_id = $2
            `, [deliveryAddressId, userId]);

            if (addressCheck.rows.length === 0) {
                return res.status(400).json({ 
                    success: false, 
                    error: 'Dirección no válida' 
                });
            }
        }

        let result;
        // Query para verificar dueño del paquete o permitir si es admin
        const ownerCondition = isAdmin ? '' : ` AND user_id = ${userId}`;

        // Según el tipo, actualizar la tabla correspondiente
        switch (packageType) {
            case 'usa':
            case 'pobox':
            case 'air':  // PO Box USA y REPACK envían shipment_type='air'
                // Obtener TC actual (necesario para pickup y para cambio desde pickup)
                const tcResult = await pool.query(
                    "SELECT tipo_cambio_final FROM exchange_rate_config WHERE servicio = 'pobox_usa' AND estado = TRUE LIMIT 1"
                );
                const tc = parseFloat(tcResult.rows[0]?.tipo_cambio_final) || 18.00;
                
                // Paquetes USA (tabla packages)
                if (isPickup) {
                    
                    // Obtener datos actuales del paquete para recalcular
                    const pkgData = await pool.query(`
                        SELECT total_boxes, pobox_venta_usd, gex_total_cost, national_shipping_cost,
                               COALESCE(monto_pagado, 0) AS monto_pagado
                        FROM packages WHERE id = $1
                    `, [packageId]);
                    
                    const pkg = pkgData.rows[0];
                    const totalBoxes = pkg?.total_boxes || 1;
                    
                    // Para Pick Up: SOLO cobrar $3 USD por caja (sin PO Box, sin GEX, sin envío nacional)
                    const pickupFeeUsd = 3 * totalBoxes;
                    const pickupFeeMxn = pickupFeeUsd * tc;
                    
                    // El costo total es SOLO el cargo de pickup
                    const newTotalMxn = pickupFeeMxn;
                    // Si venía de una entrega a domicilio YA pagada, el cambio a
                    // pick-up baja el total: se descuenta lo pagado en vez de
                    // volver a cobrarle la maniobra. Si pagó de más, el saldo
                    // queda en cero y la diferencia se revisa aparte.
                    const yaPagadoPickup = parseFloat(pkg?.monto_pagado) || 0;
                    const saldoPickup = Math.max(0, Math.round((newTotalMxn - yaPagadoPickup) * 100) / 100);
                    // Si ya había pagado MÁS de lo que ahora cuesta —pagó el flete
                    // completo y luego cambió a recoger en mostrador— la diferencia
                    // se le abona como saldo a favor del servicio, el mismo lugar
                    // donde cae el excedente de una orden. Antes simplemente
                    // desaparecía del cálculo.
                    const sobrantePickup = Math.round((yaPagadoPickup - newTotalMxn) * 100) / 100;
                    
                    console.log(`📦 [Pick Up] Recalculando costos para paquete ${packageId}:`);
                    console.log(`   Pick Up Fee: ${totalBoxes} cajas × $3 USD × TC $${tc} = $${pickupFeeMxn.toFixed(2)} MXN`);
                    console.log(`   TOTAL A COBRAR: $${newTotalMxn.toFixed(2)} MXN (solo pickup, sin PO Box)`);
                    
                    // Pick Up en sucursal - cambiar status, carrier, y recalcular costos
                    result = await pool.query(`
                        UPDATE packages 
                        SET status = 'ready_pickup',
                            carrier = 'Pick Up Hidalgo TX',
                            national_carrier = 'pickup_hidalgo',
                            national_shipping_cost = $1,
                            assigned_cost_mxn = $2,
                            saldo_pendiente = $5,
                            client_paid = ($5 <= 0.01),
                            notes = COALESCE($3, notes),
                            needs_instructions = false,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = $4${ownerCondition}
                        RETURNING id, tracking_internal
                    `, [pickupFeeMxn, newTotalMxn, deliveryInstructions, packageId, saldoPickup]);

                    if (sobrantePickup > 0.01) {
                        try {
                            const { abonarBilleteraServicio } = await import('./voucherController');
                            const dueno = (await pool.query(`SELECT user_id, tracking_internal FROM packages WHERE id = $1`, [packageId])).rows[0];
                            await abonarBilleteraServicio(pool, {
                                userId: Number(dueno?.user_id),
                                serviceType: 'POBOX_USA',
                                monto: sobrantePickup,
                                currency: 'MXN',
                                concepto: `Cambio a recoger en mostrador de ${dueno?.tracking_internal || `guía ${packageId}`}: `
                                        + `pagó $${yaPagadoPickup.toFixed(2)} y la maniobra cuesta $${newTotalMxn.toFixed(2)}`,
                                createdBy: Number(userId) || null,
                            });
                        } catch (e: any) {
                            console.error(`🚨 [Pick Up] No se pudo acreditar el sobrante de $${sobrantePickup.toFixed(2)} del paquete ${packageId}:`, e?.message);
                        }
                    }
                } else {
                    // Entrega a domicilio - verificar si viene de Pick Up para recalcular costos
                    const currentPkg = await pool.query(
                        `SELECT status, pobox_venta_usd, gex_total_cost, COALESCE(monto_pagado, 0) AS monto_pagado,
                                COALESCE(air_sale_price, 0) AS air_sale_price,
                                COALESCE(registered_exchange_rate, 0) AS registered_exchange_rate
                           FROM packages WHERE id = $1`,
                        [packageId]
                    );
                    const wasPickup = currentPkg.rows[0]?.status === 'ready_pickup';
                    
                    if (wasPickup) {
                        // Viene de Pick Up, recalcular costos con PO Box + carrier
                        const poboxVentaUsd = parseFloat(currentPkg.rows[0]?.pobox_venta_usd) || 0;
                        const gexCost = parseFloat(currentPkg.rows[0]?.gex_total_cost) || 0;
                        const poboxMxn = poboxVentaUsd * tc;
                        const shippingCostMxn = parseFloat(carrierCost) || 0;
                        // ⚠️ El total NO es solo PO Box.
                        //
                        // Esta cuenta estaba escrita como si toda guia fuera PO Box:
                        // tomaba `pobox_venta_usd` y le sumaba GEX y flete nacional.
                        // En una guia AEREA ese campo esta vacio, asi que el total
                        // quedaba en el flete nacional a secas —o en CERO si no
                        // llevaba— y al escribirse en `assigned_cost_mxn` y
                        // `saldo_pendiente` borraba el flete aereo de la guia. Un
                        // cliente puso sus instrucciones y tres cajas suyas de
                        // ~$8,000 de flete quedaron debiendo $99, que era lo que
                        // costaba su envio nacional (tarea 1072 / 1087).
                        //
                        // El flete del servicio se suma venga de donde venga: PO Box
                        // en dolares por nivel, o aereo en `air_sale_price`. Una guia
                        // trae uno u otro, nunca los dos, asi que sumarlos es seguro.
                        // El aereo se convierte con el tipo de cambio REGISTRADO en
                        // la guia; el `tc` de aqui es el de PO Box y no le toca.
                        const aereoUsd = parseFloat(currentPkg.rows[0]?.air_sale_price) || 0;
                        const tcAereo = parseFloat(currentPkg.rows[0]?.registered_exchange_rate) || tc;
                        const aereoMxn = aereoUsd * tcAereo;
                        const newTotalMxn = poboxMxn + aereoMxn + gexCost + shippingCostMxn;
                        // Lo que YA pagó por la maniobra de pick-up se le abona al
                        // nuevo total; antes el saldo se reescribía con el total
                        // completo y el cliente terminaba debiendo dos veces esos
                        // $51.45. Y client_paid se quedaba en true, así que la guía
                        // se veía pagada debiendo miles.
                        const yaPagado = parseFloat(currentPkg.rows[0]?.monto_pagado) || 0;
                        const nuevoSaldo = Math.max(0, Math.round((newTotalMxn - yaPagado) * 100) / 100);
                        
                        console.log(`📦 [Cambio de Pick Up] Recalculando costos para paquete ${packageId}:`);
                        console.log(`   PO Box: $${poboxVentaUsd} USD = $${poboxMxn.toFixed(2)} MXN`);
                        console.log(`   GEX: $${gexCost.toFixed(2)} MXN`);
                        console.log(`   Envío Nacional: $${shippingCostMxn.toFixed(2)} MXN`);
                        console.log(`   NUEVO TOTAL: $${newTotalMxn.toFixed(2)} MXN`);
                        
                        result = await pool.query(`
                            UPDATE packages 
                            SET assigned_address_id = $1, 
                                status = 'received',
                                carrier = $2,
                                national_shipping_cost = $3,
                                assigned_cost_mxn = $4,
                                saldo_pendiente = $7,
                                client_paid = ($7 <= 0.01),
                                notes = COALESCE($5, notes),
                                needs_instructions = false,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = $6${ownerCondition}
                            RETURNING id, tracking_internal
                        `, [deliveryAddressId, carrierName || carrier, shippingCostMxn, newTotalMxn, deliveryInstructions, packageId, nuevoSaldo]);
                    } else {
                        // Asignación normal de dirección - guardar también carrier y costo de envío
                        let shippingCostMxn = parseFloat(carrierCost) || 0;

                        // 🚚 Última milla AUTORITATIVA: si el carrier es Paquete Express (no
                        // "por cobrar") y el frontend no mandó costo, el backend precotiza
                        // aquí mismo (regla $400 / override) y asigna el cargo al momento de
                        // asignar instrucciones — sin depender de qué panel lo llame ni de
                        // cuándo se genere la guía. Se cobra por caja del paquete.
                        const carrierNorm = String(carrier || '').toLowerCase().replace(/[\s_]+/g, '');
                        const isPqtxPaid = carrierNorm === 'paqueteexpress' || carrierNorm === 'pqtx' || carrierNorm === 'paquetexpress';
                        // Por cobrar: nuestro flete es 0 pase lo que pase.
                        if (isCollectReq) shippingCostMxn = 0;
                        // 🛬 Última milla incluida (Aéreo China / TDI Express): la entrega
                        // nacional ya va dentro de la tarifa aérea para estos servicios, sea
                        // por Paquete Express o por eVISA Prepagado. No se cobra aparte
                        // (TKT-2026-4266: TDX por eVISA a foráneo cobraba $400/caja de más).
                        // DHL NO entra: su eVISA ($400) es cobro real y su service_type es
                        // AA_DHL, no estos. Mismo criterio que fleteDePqtxDeLaGuia y el panel
                        // del asesor.
                        let ultimaMillaIncluidaAir = false;
                        try {
                            const svcUM = await pool.query(`SELECT UPPER(service_type::text) AS svc FROM packages WHERE id = $1`, [packageId]);
                            const s = String(svcUM.rows[0]?.svc || '');
                            ultimaMillaIncluidaAir = (s === 'AIR_CHN_MX' || s === 'TDI_EXPRESS' || s === 'TDI_AEREO');
                        } catch {}
                        if (ultimaMillaIncluidaAir && (isPqtxPaid || carrierNorm === 'evisapre')) {
                            shippingCostMxn = 0;
                            console.log(`🛬 [Última milla incluida] Paquete ${packageId} servicio aéreo/TDI carrier=${carrierNorm} → sin cobro de flete nacional`);
                        }
                        if (isPqtxPaid && shippingCostMxn <= 0 && !ultimaMillaIncluidaAir) {
                            try {
                                const { quotePqtxClientPrice } = require('./paqueteExpressController');
                                const dimsRes = await pool.query(
                                    `SELECT COALESCE(total_boxes, 1) AS boxes,
                                            COALESCE(weight, 1) AS weight,
                                            COALESCE(pkg_length, 30) AS l,
                                            COALESCE(width_cm, pkg_width, 30) AS w,
                                            COALESCE(height_cm, pkg_height, 30) AS h,
                                            tracking_internal,
                                            (SELECT zip_code FROM addresses WHERE id = $2) AS zip
                                       FROM packages WHERE id = $1`,
                                    [packageId, deliveryAddressId]
                                );
                                const d = dimsRes.rows[0] || {};
                                // 🩹 REPACK: físicamente 1 caja (40x40x50), aunque total_boxes
                                // guarde el conteo de guías originales consolidadas. Antes se
                                // cobraba perBox × N cajas originales y salía inflado.
                                const isRepackMaster = String(d.tracking_internal || '').toUpperCase().startsWith('US-REPACK-');
                                const boxesRaw = Number(d.boxes) || 1;
                                const boxes = isRepackMaster ? 1 : boxesRaw;
                                // Peso: en REPACK usamos el peso agregado (ya es la caja
                                // consolidada); en normal seguimos dividiendo entre cajas.
                                const perBoxWeight = isRepackMaster
                                    ? Math.max(0.5, Number(d.weight) || 1)
                                    : Math.max(0.5, (Number(d.weight) || 1) / boxesRaw);
                                // 📦 PIEZA SOBREDIMENSIONADA (tarea 1262): lado >= 150 cm
                                // o peso >= 70 kg por pieza → la API cae al piso de $400
                                // aunque el envío real cueste decenas de miles. No se sella
                                // ese piso: se marca la guía "requiere cotización manual",
                                // se levanta la excepción de cobro y el flete queda PENDIENTE.
                                const sobreUM = clasificaSobredimension(Number(d.l), Number(d.w), Number(d.h), perBoxWeight);
                                if (sobreUM.sobre) {
                                    await marcarGuiaRequiereCotizacion(pool, Number(packageId), sobreUM.motivo);
                                    shippingCostMxn = 0;
                                    console.warn(`📦 [Última milla PQTX] Paquete ${packageId} sobredimensionado (${sobreUM.motivo}): flete pendiente de cotización manual`);
                                } else {
                                    const zip = nationalDeliveryZipMobile || d.zip;
                                    let perBox = 400; // fallback estándar ($400/caja)
                                    if (zip) {
                                        const q = await quotePqtxClientPrice({
                                            destZipCode: String(zip), packageCount: boxes,
                                            weight: perBoxWeight, length: Number(d.l) || 30,
                                            width: Number(d.w) || 30, height: Number(d.h) || 30,
                                            // El origen es el CEDIS donde está la caja, no Monterrey
                                            // por omisión: la tarifa de PQTX va por bandas de kilómetros.
                                            packageId, userId,
                                        });
                                        if (q && q.available && Number(q.pricePerBox) > 0) perBox = Number(q.pricePerBox);
                                    }
                                    shippingCostMxn = perBox * boxes;
                                    console.log(`🚚 [Última milla PQTX] Paquete ${packageId}${isRepackMaster ? ' (REPACK=1 caja física)' : ''}: ${boxes} caja(s) × $${perBox} = $${shippingCostMxn} MXN`);
                                }
                            } catch (qErr: any) {
                                console.warn(`[Última milla PQTX] No se pudo precotizar paquete ${packageId}, usando $400/caja:`, qErr?.message);
                                shippingCostMxn = shippingCostMxn > 0 ? shippingCostMxn : 400;
                            }
                        }

                        // 💳 pagado: tarifa FIJA por caja configurada en Administración
                        // (carrier_service_options.price_label, ej. "$400") × número de cajas.
                        // Se SUMA al costo PO Box (no lo reemplaza).
                        const isEvisaPre = carrierNorm === 'evisapre';
                        if (isEvisaPre && !ultimaMillaIncluidaAir) {
                            const cfgEv = await pool.query(
                                `SELECT price_label FROM carrier_service_options WHERE carrier_key = 'evisa_pre' LIMIT 1`
                            );
                            const perBoxEv = parseFloat(String(cfgEv.rows[0]?.price_label || '').replace(/[^0-9.]/g, '')) || 0;
                            const boxesEvRes = await pool.query(
                                `SELECT COALESCE(total_boxes, 1) AS boxes, tracking_internal FROM packages WHERE id = $1`, [packageId]
                            );
                            // 🩹 REPACK: físicamente 1 caja (total_boxes almacena el conteo
                            // de guías consolidadas, no cajas físicas → no multiplicar).
                            const isRepackEv = String(boxesEvRes.rows[0]?.tracking_internal || '').toUpperCase().startsWith('US-REPACK-');
                            const boxesEv = isRepackEv ? 1 : (Number(boxesEvRes.rows[0]?.boxes) || 1);
                            shippingCostMxn = perBoxEv * boxesEv;
                            console.log(`💳 [Evisa Prepagado] Paquete ${packageId}${isRepackEv ? ' (REPACK=1 caja)' : ''}: ${boxesEv} caja(s) × $${perBoxEv} = $${shippingCostMxn} MXN`);
                        }

                        // 💰 Cualquier OTRA paquetería con precio FIJO configurado
                        // (carrier_service_options.price_label, ej. Estafeta "$99" por caja):
                        // si el frontend no mandó costo, tomarlo del config × cajas. Excluye
                        // las "por cobrar" (allows_collect) — esas se pagan al recibir.
                        //
                        // ➕ Tarifa escalonada (tier): si price_per_package y/o free_from_qty
                        // están configurados, mandan sobre price_label. Ejemplo típico:
                        // "150 MXN por caja, gratis a partir de 3 cajas".
                        if (shippingCostMxn <= 0 && !isPqtxPaid && !isEvisaPre && carrierNorm) {
                            try {
                                const boxesFxRes = await pool.query(
                                    `SELECT COALESCE(total_boxes, 1) AS boxes, tracking_internal, service_type::text AS svc FROM packages WHERE id = $1`, [packageId]
                                );
                                // 🇲🇽 PO Box metro MTY (tarea 1236): el carrier local gratis
                                // ("local" / "EntregaX Local MTY") es la ENTREGA LOCAL de una
                                // guía PO Box, que SÍ cobra como entregax_pobox ($99/caja, gratis
                                // desde 3). La app manda "local" (gratis en otros servicios), así
                                // que aquí se reclasifica para leer la tarifa correcta al asignar
                                // instrucciones, igual que fleteLocalDeLaOrden. El Kit (USK-) va
                                // gratis y se excluye. Antes quedaba en $0 y ni este paso ni la
                                // orden lo cobraban (3 casos el 16-dic).
                                const svcFx = String(boxesFxRes.rows[0]?.svc || '').toUpperCase();
                                const trkFx = String(boxesFxRes.rows[0]?.tracking_internal || '').toUpperCase();
                                const esLocalGratisMty = carrierNorm === 'local' || carrierNorm === 'entregaxlocalmty';
                                const carrierKeyTarifa = (esLocalGratisMty && svcFx === 'POBOX_USA' && !trkFx.startsWith('USK-'))
                                    ? 'entregaxpobox' : carrierNorm;
                                const cfgFx = await pool.query(
                                    `SELECT price_label, price_per_package, free_from_qty
                                       FROM carrier_service_options
                                      WHERE REPLACE(REPLACE(LOWER(carrier_key), '_', ''), ' ', '') = $1
                                        AND COALESCE(allows_collect, false) = false
                                        AND is_active = true
                                      LIMIT 1`,
                                    [carrierKeyTarifa]
                                );
                                const row = cfgFx.rows[0] || {};
                                // 🩹 REPACK: físicamente 1 caja (ver comentario Evisa arriba).
                                const isRepackFx = String(boxesFxRes.rows[0]?.tracking_internal || '').toUpperCase().startsWith('US-REPACK-');
                                const boxesFx = isRepackFx ? 1 : (Number(boxesFxRes.rows[0]?.boxes) || 1);
                                const perBoxTier = Number(row.price_per_package);
                                const freeFromQty = Number(row.free_from_qty);
                                const hasTier = Number.isFinite(perBoxTier) && perBoxTier >= 0 && Number.isFinite(freeFromQty) && freeFromQty >= 1;
                                if (hasTier) {
                                    // Umbral: cajas >= free_from_qty → gratis; de lo contrario perBox × cajas.
                                    shippingCostMxn = boxesFx >= freeFromQty ? 0 : perBoxTier * boxesFx;
                                    console.log(`💰 [Tier ${carrier}] Paquete ${packageId}${isRepackFx ? ' (REPACK=1 caja)' : ''}: ${boxesFx} caja(s), umbral ${freeFromQty} → $${shippingCostMxn} MXN`);
                                } else {
                                    const perBoxFx = parseFloat(String(row.price_label || '').replace(/[^0-9.]/g, '')) || 0;
                                    if (perBoxFx > 0) {
                                        shippingCostMxn = perBoxFx * boxesFx;
                                        console.log(`💰 [Precio fijo ${carrier}] Paquete ${packageId}${isRepackFx ? ' (REPACK=1 caja)' : ''}: ${boxesFx} caja(s) × $${perBoxFx} = $${shippingCostMxn} MXN`);
                                    }
                                }
                            } catch (fxErr: any) {
                                console.warn(`[Precio fijo] No se pudo leer tarifa de ${carrier}:`, fxErr?.message);
                            }
                        }

                        // Recalcular total: PO Box + GEX + envío nacional
                        const currentPkgData = await pool.query(
                            `SELECT pobox_venta_usd, gex_total_cost, monto_pagado,
                                    COALESCE(air_sale_price, 0) AS air_sale_price,
                                    COALESCE(registered_exchange_rate, 0) AS registered_exchange_rate
                               FROM packages WHERE id = $1`,
                            [packageId]
                        );
                        const poboxVentaUsd = parseFloat(currentPkgData.rows[0]?.pobox_venta_usd) || 0;
                        const gexCost = parseFloat(currentPkgData.rows[0]?.gex_total_cost) || 0;
                        const montoPagado = parseFloat(currentPkgData.rows[0]?.monto_pagado) || 0;
                        const poboxMxn = poboxVentaUsd * tc;
                        // ⚠️ El total NO es solo PO Box.
                        //
                        // Esta cuenta estaba escrita como si toda guia fuera PO Box:
                        // tomaba `pobox_venta_usd` y le sumaba GEX y flete nacional.
                        // En una guia AEREA ese campo esta vacio, asi que el total
                        // quedaba en el flete nacional a secas —o en CERO si no
                        // llevaba— y al escribirse en `assigned_cost_mxn` y
                        // `saldo_pendiente` borraba el flete aereo de la guia. Un
                        // cliente puso sus instrucciones y tres cajas suyas de
                        // ~$8,000 de flete quedaron debiendo $99, que era lo que
                        // costaba su envio nacional (tarea 1072 / 1087).
                        //
                        // El flete del servicio se suma venga de donde venga: PO Box
                        // en dolares por nivel, o aereo en `air_sale_price`. Una guia
                        // trae uno u otro, nunca los dos, asi que sumarlos es seguro.
                        // El aereo se convierte con el tipo de cambio REGISTRADO en
                        // la guia; el `tc` de aqui es el de PO Box y no le toca.
                        const aereoUsd = parseFloat(currentPkgData.rows[0]?.air_sale_price) || 0;
                        const tcAereo = parseFloat(currentPkgData.rows[0]?.registered_exchange_rate) || tc;
                        const aereoMxn = aereoUsd * tcAereo;
                        const newTotalMxn = poboxMxn + aereoMxn + gexCost + shippingCostMxn;
                        const nuevoSaldo = Math.max(0, newTotalMxn - montoPagado);
                        
                        console.log(`📦 [Asignación Normal] Paquete ${packageId}:`);
                        console.log(`   Carrier: ${carrierName || carrier}, Costo envío: $${shippingCostMxn.toFixed(2)} MXN`);
                        console.log(`   PO Box: $${poboxVentaUsd} USD × TC $${tc} = $${poboxMxn.toFixed(2)} MXN`);
                        if (aereoUsd > 0) console.log(`   Aéreo: $${aereoUsd} USD × TC $${tcAereo} = $${aereoMxn.toFixed(2)} MXN`);
                        console.log(`   GEX: $${gexCost.toFixed(2)}, Envío: $${shippingCostMxn.toFixed(2)}`);
                        console.log(`   TOTAL: $${newTotalMxn.toFixed(2)} MXN, Pagado: $${montoPagado.toFixed(2)}, Saldo: $${nuevoSaldo.toFixed(2)}`);
                        
                        result = await pool.query(`
                            UPDATE packages
                            SET assigned_address_id = $1,
                                notes = COALESCE($2, notes),
                                needs_instructions = false,
                                instructions_assigned_at = COALESCE(instructions_assigned_at, NOW()),
                                instructions_assigned_by_id = COALESCE(instructions_assigned_by_id, $9),
                                national_carrier = $4,
                                national_shipping_cost = $5,
                                assigned_cost_mxn = $6,
                                saldo_pendiente = $7,
                                national_delivery_zip = $8,
                                is_collect = $10,
                                collect_carrier = $11,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = $3${ownerCondition}
                            RETURNING id, tracking_internal
                        `, [deliveryAddressId, deliveryInstructions, packageId, carrierName || carrier || 'EntregaX Local', shippingCostMxn, newTotalMxn, nuevoSaldo, nationalDeliveryZipMobile, userId, isCollectReq, isCollectReq ? String(carrier || '') : null]);

                        // El flete de la CAJA es el flete de la GUIA.
                        //
                        // El cobro y las pantallas leen el MASTER, y ese renglon no se
                        // tocaba cuando la paqueteria se asignaba sobre una caja: el
                        // importe quedaba guardado en las hijas y el master seguia en
                        // cero. Una guia de cinco cajas con $2,000 de Paquete Express se
                        // cotizaba sin un peso de entrega -"no me adiciona el costo del
                        // envio nacional"- y su orden habria salido corta por esos
                        // $2,000 (tarea 1110).
                        //
                        // Se escribe el MISMO importe, no la suma: la caja ya lo calculo
                        // con las cajas de la guia (total_boxes), y asi queda como en el
                        // resto de las multipieza, donde master e hijas dicen lo mismo.
                        // Solo cuando el master no trae flete propio: lo que alguien ya
                        // decidio sobre la guia no se pisa.
                        if (shippingCostMxn > 0) {
                            try {
                                const subio = await pool.query(
                                    `UPDATE packages m
                                        SET national_shipping_cost = $2,
                                            national_carrier = COALESCE(NULLIF(m.national_carrier, ''), $3),
                                            updated_at = NOW()
                                       FROM packages c
                                      WHERE c.id = $1 AND m.id = c.master_id
                                        AND COALESCE(m.national_shipping_cost, 0) = 0
                                        AND COALESCE(m.client_paid, false) = false
                                        AND COALESCE(m.payment_status, '') <> 'paid'
                                  RETURNING m.id, m.tracking_internal`,
                                    [packageId, shippingCostMxn, carrierName || carrier || null],
                                );
                                if (subio.rowCount) {
                                    console.log('[Ultima milla] $' + shippingCostMxn + ' de la caja ' + packageId
                                        + ' tambien quedaron en su guia ' + subio.rows[0].tracking_internal + '.');
                                }
                            } catch (mErr: any) {
                                console.warn('[Ultima milla] no pude subir el flete de la caja a su guia:', mErr?.message);
                            }
                        }
                    }
                }
                // 🧒 Propagar dirección + carrier a TODAS las hijas del master
                //    (multipieza PO Box: la dirección vive en el master pero los
                //    paneles consultan la hija escaneada).
                try {
                    await pool.query(
                        `UPDATE packages
                            SET assigned_address_id = COALESCE(assigned_address_id, $1),
                                national_carrier = COALESCE(national_carrier, $2),
                                needs_instructions = FALSE,
                                updated_at = CURRENT_TIMESTAMP
                          WHERE master_id = $3`,
                        [deliveryAddressId, carrierName || carrier || null, packageId]
                    );
                } catch (propErr) {
                    console.warn('[bulkAssignDelivery] No se pudo propagar dirección a hijas:', propErr);
                }
                // 🖊️ Autor de las instrucciones (para el rastreo "puestas por…"):
                //    estampar en el master + hijas si aún no se había guardado. Cubre
                //    de forma uniforme todas las ramas de asignación de arriba.
                try {
                    await pool.query(
                        `UPDATE packages
                            SET instructions_assigned_by_id = COALESCE(instructions_assigned_by_id, $2),
                                instructions_assigned_at    = COALESCE(instructions_assigned_at, NOW())
                          WHERE (id = $1 OR master_id = $1)
                            AND assigned_address_id IS NOT NULL
                            AND instructions_assigned_by_id IS NULL`,
                        [packageId, userId]
                    );
                } catch (e) { console.warn('[assignDeliveryInstructions] stamp autor instrucciones:', e); }

                // 🎁 Guía USK (Kit de Bienvenida) entregada por EntregaX Local MTY:
                // es entrega local sin costo, así que al asignar instrucciones se
                // marca como PAGADA automáticamente. SOLO aplica a guías USK-*.
                try {
                    const carrierNormUsk = String(carrierName || carrier || '').toLowerCase().replace(/[\s_]+/g, '');
                    const isLocalMty = carrierNormUsk.includes('entregaxlocal') || carrierNormUsk === 'local';
                    if (isLocalMty) {
                        const uskUpd = await pool.query(
                            `UPDATE packages
                                SET client_paid = TRUE,
                                    client_paid_at = COALESCE(client_paid_at, NOW()),
                                    saldo_pendiente = 0,
                                    payment_status = 'paid',
                                    monto_pagado = COALESCE(assigned_cost_mxn, 0),
                                    updated_at = NOW()
                              WHERE id = $1 AND tracking_internal LIKE 'USK-%'
                          RETURNING tracking_internal`,
                            [packageId]
                        );
                        // Pagada + con instrucciones → el kit pasa a 'por_enviar'.
                        if ((uskUpd.rowCount || 0) > 0 && uskUpd.rows[0]?.tracking_internal) {
                            await pool.query(
                                `UPDATE welcome_kit_requests SET status='por_enviar', updated_at=NOW()
                                  WHERE usa_tracking = $1 AND status IN ('seleccionado','instrucciones')`,
                                [uskUpd.rows[0].tracking_internal]
                            );
                        }
                    }
                } catch (uskErr) {
                    console.warn('[USK auto-paid] No se pudo marcar pagada la guía USK:', uskErr);
                }
                break;

            case 'maritime':
                // Órdenes marítimas
                result = await pool.query(`
                    UPDATE maritime_orders 
                    SET delivery_address_id = $1, 
                        delivery_instructions = $2,
                        national_carrier = $4,
                        national_shipping_cost = COALESCE($5, 0),
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $3${ownerCondition}
                    RETURNING id, ordersn as tracking_internal
                `, [deliveryAddressId, deliveryInstructions, packageId, carrierName || carrier || null, parseFloat(carrierCost) || 0]);
                break;

            case 'china_air': {
                // 🛬 Aéreo China: la app muestra IDs con offset +200000 (china_receipts.id + 200000)
                //    Si llega un ID >= 200000, lo tratamos como china_receipts.id
                //    Si llega un ID < 200000, asumimos que es packages.id (compatibilidad)
                const numericId = Number(packageId);
                const isOffsetId = numericId >= 200000;
                const realId = isOffsetId ? numericId - 200000 : numericId;
                const shippingCostMxn = parseFloat(carrierCost) || 0;

                // 🚚 Regla eVISA: TDI Aéreo hacia la zona metro de Monterrey se
                // despacha por EVISA prepagado (EntregaX lo paga; eVISA dispersa en
                // MTY). Si se eligió EntregaX Local MTY (o eVISA), guardamos el
                // carrier como 'evisa_pre' SIN costo (incluido en el flete).
                let effCarrierAir = carrierName || carrier || null;
                let effCostAir = shippingCostMxn;
                {
                    const chosen = String(carrierName || carrier || '').toLowerCase();
                    const localish = ['local', 'entregax_local_mty', 'entregax_local', 'evisa_pre', 'evisapre'].includes(chosen);
                    if (localish && deliveryAddressId) {
                        const zr = await pool.query('SELECT zip_code FROM addresses WHERE id = $1', [deliveryAddressId]);
                        if (await isMtyMetroZip(zr.rows[0]?.zip_code)) {
                            effCarrierAir = 'evisa_pre';
                            effCostAir = 0;
                        }
                    }
                }

                if (isOffsetId) {
                    // Actualizar china_receipts
                    result = await pool.query(`
                        UPDATE china_receipts
                        SET delivery_address_id = $1,
                            delivery_instructions = COALESCE($2, delivery_instructions),
                            national_carrier = $4,
                            national_shipping_cost = COALESCE($5, 0),
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = $3${ownerCondition}
                        RETURNING id, fno as tracking_internal
                    `, [deliveryAddressId, deliveryInstructions, realId, effCarrierAir, effCostAir]);

                    // Propagar a packages hijos vinculados a este china_receipt
                    if (result.rowCount && result.rowCount > 0) {
                        await pool.query(`
                            UPDATE packages
                            SET assigned_address_id = $1,
                                notes = COALESCE($2, notes),
                                national_carrier = $4,
                                national_shipping_cost = COALESCE($5, national_shipping_cost),
                                needs_instructions = false,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE china_receipt_id = $3
                        `, [deliveryAddressId, deliveryInstructions, realId, effCarrierAir, effCostAir]);
                    }
                } else {
                    // Compatibilidad: actualizar package directo
                    result = await pool.query(`
                        UPDATE packages
                        SET assigned_address_id = $1,
                            notes = COALESCE($2, notes),
                            national_carrier = $4,
                            national_shipping_cost = COALESCE($5, national_shipping_cost),
                            needs_instructions = false,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = $3${ownerCondition}
                        RETURNING id, tracking_internal
                    `, [deliveryAddressId, deliveryInstructions, realId, effCarrierAir, effCostAir]);

                    // La app manda el id de UNA caja (el master del embarque
                    // aéreo es sintético y toma el id de su primera caja), no el
                    // id con offset del recibo. Sin esto se acomodaba 1 caja de
                    // 78 y el embarque seguía "Sin Instrucciones" — el mismo
                    // agujero que la web (TKT-2026-2907, tarea 702). La rama de
                    // arriba ya reparte al embarque completo; ésta faltaba.
                    if (result.rowCount && result.rowCount > 0) {
                        const air = await pool.query(
                            `SELECT child_no, china_receipt_id, user_id
                               FROM packages
                              WHERE id = $1 AND child_no ILIKE 'AIR%'`, [realId]);
                        const cajaAerea = air.rows[0];
                        if (cajaAerea) {
                            const fnoAir = String(cajaAerea.child_no).split('-')[0] || '';
                            const hermanas = await pool.query(`
                                UPDATE packages
                                SET assigned_address_id = $1,
                                    notes = COALESCE($2, notes),
                                    national_carrier = $4,
                                    national_shipping_cost = COALESCE($5, national_shipping_cost),
                                    needs_instructions = false,
                                    updated_at = CURRENT_TIMESTAMP
                                WHERE id <> $3
                                  AND user_id = $6
                                  AND ($7::int IS NOT NULL AND china_receipt_id = $7::int
                                       OR $7::int IS NULL AND child_no ILIKE $8)
                                RETURNING id
                            `, [deliveryAddressId, deliveryInstructions, realId, effCarrierAir,
                                effCostAir, cajaAerea.user_id, cajaAerea.china_receipt_id ?? null,
                                fnoAir + '-%']);
                            console.log(`✈️ [Instrucciones] Embarque aéreo ${fnoAir}: ${hermanas.rowCount} caja(s) hermana(s)`);
                            if (cajaAerea.china_receipt_id) {
                                await pool.query(
                                    `UPDATE china_receipts
                                        SET delivery_address_id = $1,
                                            delivery_instructions = COALESCE($2, delivery_instructions),
                                            national_carrier = $3,
                                            updated_at = CURRENT_TIMESTAMP
                                      WHERE id = $4 AND user_id = $5`,
                                    [deliveryAddressId, deliveryInstructions, effCarrierAir,
                                     cajaAerea.china_receipt_id, cajaAerea.user_id]
                                ).catch((e: any) => console.warn('[Instrucciones] china_receipts:', e?.message));
                            }
                        }
                    }
                }
                break;
            }
            case 'dhl': {
                // DHL packages viven en dhl_shipments con offset +300000 en el ID
                const realDhlId = Number(packageId) >= 300000 ? Number(packageId) - 300000 : Number(packageId);
                const dhlShipCost = parseFloat(carrierCost) || 0;
                // Al elegir la paquetería nacional (ej. Paquete Express) se guarda su
                // costo en national_cost_mxn Y se recalcula el total para que SÍ lo sume:
                //   total = (servicio DHL USD × TC) + impuestos DHL + envío nacional.
                result = await pool.query(`
                    UPDATE dhl_shipments
                    SET delivery_address_id = $1,
                        national_carrier = $3,
                        national_cost_mxn = COALESCE(NULLIF($4::numeric, 0), national_cost_mxn),
                        total_cost_mxn = ROUND(
                          COALESCE(import_cost_usd, 0)::numeric * COALESCE(exchange_rate, 0)::numeric
                          + COALESCE(import_tax_mxn, 0)::numeric
                          + COALESCE(NULLIF($4::numeric, 0), national_cost_mxn, 0)::numeric, 2),
                        updated_at = NOW()
                    WHERE id = $2${ownerCondition.replace(`user_id = ${userId}`, `user_id = ${userId}`)}
                    RETURNING id, inbound_tracking as tracking_internal
                `, [deliveryAddressId, realDhlId, carrierName || carrier || null, dhlShipCost]);
                break;
            }

            case 'tdi_express': {
                // 🛫 TDI Express: el id recibido es el master. Asignar dirección al
                // master y propagar a TODAS sus cajas hijas.
                const tdiShipCost = parseFloat(carrierCost) || 0;
                result = await pool.query(`
                    UPDATE packages
                    SET assigned_address_id = $1,
                        notes = COALESCE($2, notes),
                        national_carrier = $4,
                        national_shipping_cost = COALESCE($5, national_shipping_cost),
                        needs_instructions = false,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $3${ownerCondition}
                    RETURNING id, tracking_internal
                `, [deliveryAddressId, deliveryInstructions, packageId, carrierName || carrier || null, tdiShipCost]);
                if (result.rowCount && result.rowCount > 0) {
                    await pool.query(`
                        UPDATE packages
                        SET assigned_address_id = $1,
                            notes = COALESCE($2, notes),
                            national_carrier = $4,
                            national_shipping_cost = COALESCE($5, national_shipping_cost),
                            needs_instructions = false,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE master_id = $3
                    `, [deliveryAddressId, deliveryInstructions, packageId, carrierName || carrier || null, tdiShipCost]);
                }
                break;
            }

            default:
                await logFalloInstruccion(req, 400, `Tipo de paquete no soportado: ${packageType}`);
                return res.status(400).json({
                    success: false,
                    error: `Tipo de paquete no soportado: ${packageType}`
                });
        }

        if (result.rowCount === 0) {
            // Verificar si el paquete existe para dar mejor mensaje de error
            let existsQuery;
            if (packageType === 'maritime') {
                existsQuery = await pool.query('SELECT id, user_id FROM maritime_orders WHERE id = $1', [packageId]);
            } else if (packageType === 'china_air' && Number(packageId) >= 200000) {
                const realId = Number(packageId) - 200000;
                existsQuery = await pool.query('SELECT id, user_id FROM china_receipts WHERE id = $1', [realId]);
            } else if (packageType === 'dhl') {
                // Las guias DHL viven en dhl_shipments y llegan con el id +300000.
                // Se buscaban en la tabla packages, donde nunca estan, asi que
                // cualquier fallo al asignar instrucciones respondia 'Paquete no
                // encontrado' aunque la guia existiera (TKT-2026-2767).
                const realDhlCheck = Number(packageId) >= 300000 ? Number(packageId) - 300000 : Number(packageId);
                existsQuery = await pool.query('SELECT id, user_id FROM dhl_shipments WHERE id = $1', [realDhlCheck]);
            } else {
                existsQuery = await pool.query('SELECT id, user_id FROM packages WHERE id = $1', [packageId]);
            }
            if (!existsQuery || existsQuery.rows.length === 0) {
                console.log(`❌ Paquete ${packageId} no existe en la base de datos`);
                await logFalloInstruccion(req, 404, `Paquete #${packageId} no encontrado (packageType=${packageType})`);
                return res.status(404).json({
                    success: false,
                    error: `Paquete #${packageId} no encontrado`
                });
            } else {
                console.log(`❌ Usuario ${userId} no tiene permiso para paquete ${packageId} (dueño: ${existsQuery.rows[0].user_id})`);
                await logFalloInstruccion(req, 403, `Sin permiso: dueño=${existsQuery.rows[0].user_id} userId=${userId}`);
                return res.status(403).json({
                    success: false,
                    error: 'No tienes permiso para modificar este paquete'
                });
            }
        }

        // Si es pickup y es un paquete master (tiene hijos), actualizar también los child packages
        if (isPickup && (packageType === 'usa' || packageType === 'pobox' || packageType === 'air')) {
            await pool.query(`
                UPDATE packages 
                SET status = 'ready_pickup',
                    carrier = 'Pick Up Hidalgo TX',
                    assigned_address_id = NULL,
                    national_carrier = NULL,
                    national_shipping_cost = 0,
                    notes = COALESCE($2, notes),
                    needs_instructions = false,
                    updated_at = CURRENT_TIMESTAMP
                WHERE master_id = $1
            `, [packageId, deliveryInstructions]);
            console.log(`✅ Child packages actualizados a "ready_pickup" con carrier "Pick Up Hidalgo TX"`);
        }

        // Entrega a domicilio: propagar dirección + carrier + instrucciones a TODAS las hijas
        if (!isPickup && (packageType === 'usa' || packageType === 'pobox' || packageType === 'air')) {
            // 1) Hijas que venían de ready_pickup → volver a 'received'
            const childPickupUpdate = await pool.query(`
                UPDATE packages 
                SET status = 'received',
                    updated_at = CURRENT_TIMESTAMP
                WHERE master_id = $1 AND status = 'ready_pickup'
                RETURNING id
            `, [packageId]);
            if (childPickupUpdate.rowCount && childPickupUpdate.rowCount > 0) {
                console.log(`✅ ${childPickupUpdate.rowCount} child packages cambiados de "ready_pickup" a "received"`);
            }

            // 2) Propagar dirección, carrier nacional, costo y notas a TODAS las hijas
            //    (para que cada hija herede automáticamente las instrucciones del master)
            const carrierLabelForChildren = carrierName || carrier || 'EntregaX Local';
            const childCount = await pool.query(`
                UPDATE packages 
                SET assigned_address_id = $1,
                    national_carrier = $2,
                    national_shipping_cost = COALESCE($3, national_shipping_cost),
                    notes = COALESCE($4, notes),
                    needs_instructions = false,
                    updated_at = CURRENT_TIMESTAMP
                WHERE master_id = $5
                RETURNING id
            `, [
                deliveryAddressId || null,
                carrierLabelForChildren,
                parseFloat(carrierCost) || 0,
                deliveryInstructions,
                packageId,
            ]);
            if (childCount.rowCount && childCount.rowCount > 0) {
                console.log(`✅ ${childCount.rowCount} child packages heredaron instrucciones del master (dirección, carrier="${carrierLabelForChildren}")`);
            }
        }

        console.log(`✅ Instrucciones asignadas a ${result.rows[0].tracking_internal}`);

        // LOGGING TEMPORAL (tarea 1181): cazar si quedó sin flete sellado.
        await logFleteCeroSiAplica(pool, result.rows[0].id, 'assignDeliveryInstructions');

        res.json({
            success: true,
            message: isPickup ? 'Paquete listo para recoger en sucursal' : 'Instrucciones de entrega guardadas',
            packageId: result.rows[0].id,
            tracking: result.rows[0].tracking_internal
        });

    } catch (error: any) {
        // Captura detallada para diagnosticar el error intermitente de la tarea
        // 1165: el "Error al guardar instrucciones de entrega" es un catch-all y
        // sin el detalle real (qué guía, qué tipo, qué excepción) no se puede
        // pinpointear. Se persiste best-effort para poder revisarlo después sin
        // depender de los logs del servidor.
        console.error('Error al asignar instrucciones:', {
            message: error?.message, stack: error?.stack,
            packageType: (req.params as any)?.packageType, packageId: (req.params as any)?.packageId,
            userId: (req as any)?.user?.userId,
        });
        try {
            await pool.query(
                `CREATE TABLE IF NOT EXISTS instruccion_entrega_errores (
                   id SERIAL PRIMARY KEY, package_type TEXT, package_id TEXT, user_id INTEGER,
                   error_message TEXT, error_stack TEXT, body JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await pool.query(
                `INSERT INTO instruccion_entrega_errores (package_type, package_id, user_id, error_message, error_stack, body)
                 VALUES ($1,$2,$3,$4,$5,$6)`,
                [(req.params as any)?.packageType || null, String((req.params as any)?.packageId || ''),
                 (req as any)?.user?.userId || null, String(error?.message || '').slice(0, 2000),
                 String(error?.stack || '').slice(0, 4000), JSON.stringify(req.body || {})]);
        } catch (logErr: any) {
            console.warn('[instrucciones] no pude guardar el error en bitácora:', logErr?.message);
        }
        res.status(500).json({
            success: false,
            error: 'Error al guardar instrucciones de entrega'
        });
    }
};

// ============ OBTENER DETALLE DE PAQUETE POR ID ============
export const getPackageById = async (req: Request, res: Response): Promise<any> => {
    try {
        const { id } = req.params;
        const user = (req as any).user;

        // Consulta del paquete con todos los detalles
        const result = await pool.query(`
            SELECT 
                p.id,
                p.tracking_internal,
                -- Guía larga de Aéreo China ("AIR2618019APiJB-003"). El código
                -- corto CN-... es interno; la guía que el cliente reconoce, la
                -- que trae la etiqueta y la que ve en el rastreo, es esta.
                p.child_no,
                p.tracking_provider,
                p.international_tracking,
                p.description,
                p.weight,
                p.dimensions,
                p.long_cm,
                p.width_cm,
                p.height_cm,
                p.pkg_length,
                p.pkg_width,
                p.pkg_height,
                p.single_cbm,
                p.declared_value,
                p.status,
                p.carrier,
                p.image_url,
                p.has_gex,
                p.gex_folio,
                p.gex_insurance_cost,
                p.gex_fixed_cost,
                p.gex_total_cost,
                p.declared_value_mxn,
                p.assigned_cost_mxn,
                p.saldo_pendiente,
                p.monto_pagado,
                -- Señales autoritativas de pago: el cobro PO Box deja saldo_pendiente=0
                -- y client_paid=TRUE / payment_status='paid' SIN tocar monto_pagado, asi
                -- que la app debe leer estas banderas para saber que ya esta pagado (tarea 1190).
                p.client_paid,
                p.payment_status,
                p.warehouse_location,
                p.service_type,
                p.created_at,
                p.updated_at,
                p.user_id,
                p.registered_exchange_rate,
                p.pobox_tarifa_nivel,
                p.pobox_venta_usd,
                p.pobox_service_cost,
                p.national_shipping_cost,
                p.national_carrier,
                p.national_tracking,
                p.air_source,
                p.notes,
                p.assigned_address_id,
                p.national_delivery_zip,
                p.is_master,
                p.total_boxes,
                p.origin_carrier,
                u.box_id,
                u.full_name as client_name,
                a.zip_code AS addr_zip,
                a.city AS addr_city,
                a.street AS addr_street,
                a.neighborhood AS addr_neighborhood,
                a.exterior_number AS addr_ext,
                a.interior_number AS addr_int,
                a.state AS addr_state,
                a.reference AS addr_reference,
                a.recipient_name AS addr_recipient,
                a.alias AS addr_alias,
                a.phone AS addr_phone,
                (SELECT ps.folio_porte FROM pqtx_shipments ps WHERE ps.tracking_number = p.national_tracking LIMIT 1) AS national_folio_porte,
                (SELECT CASE
                   WHEN ps.total IS NULL OR COALESCE(ps.pieces,1) <= 0 THEN NULL
                   WHEN (ps.total / GREATEST(ps.pieces,1)) < 300 THEN 400 * GREATEST(ps.pieces,1)
                   ELSE (CEIL(ps.total / GREATEST(ps.pieces,1)) + 100) * GREATEST(ps.pieces,1)
                 END FROM pqtx_shipments ps WHERE ps.tracking_number = p.national_tracking LIMIT 1) AS calc_national_shipping_cost
            FROM packages p
            LEFT JOIN users u ON p.user_id = u.id
            LEFT JOIN addresses a ON p.assigned_address_id = a.id
            WHERE p.id = $1
        `, [id]);

        if (result.rowCount === 0) {
            return res.status(404).json({ 
                success: false, 
                error: 'Paquete no encontrado' 
            });
        }

        const pkg = result.rows[0];

        // Verificar que el usuario puede ver este paquete
        // El JWT contiene { userId, email, role }. Para clientes exigimos ownership por user_id
        // o por box_id (consolidaciones legacy). Staff (cualquier rol no-cliente) puede ver todo.
        const requesterId = Number(user?.userId || 0);
        const requesterRole = String(user?.role || '').toLowerCase();
        const isClient = ['client', 'customer', 'usuario', 'user', ''].includes(requesterRole);
        if (isClient) {
            let allowed = pkg.user_id && Number(pkg.user_id) === requesterId;
            if (!allowed) {
                try {
                    const ur = await pool.query('SELECT box_id FROM users WHERE id = $1', [requesterId]);
                    const userBox = String(ur.rows?.[0]?.box_id || '').toUpperCase().trim();
                    const pkgBox = String(pkg.box_id || '').toUpperCase().trim();
                    if (userBox && pkgBox && userBox === pkgBox) allowed = true;
                } catch {}
            }
            if (!allowed) {
                return res.status(403).json({ 
                    success: false, 
                    error: 'No tienes permiso para ver este paquete' 
                });
            }
        }

        // Construir dimensiones desde columnas individuales si no hay JSON
        // Prioridad: pkg_length/pkg_width/pkg_height (PO Box) > long_cm/width_cm/height_cm > dimensions JSON
        let dimensions = pkg.dimensions;
        if (!dimensions) {
            // Primero intentar con pkg_length (usado en PO Box)
            if (pkg.pkg_length && pkg.pkg_width && pkg.pkg_height) {
                dimensions = {
                    length: parseFloat(pkg.pkg_length),
                    width: parseFloat(pkg.pkg_width),
                    height: parseFloat(pkg.pkg_height)
                };
            } 
            // Luego intentar con long_cm (usado en otros servicios)
            else if (pkg.long_cm && pkg.width_cm && pkg.height_cm) {
                dimensions = {
                    length: parseFloat(pkg.long_cm),
                    width: parseFloat(pkg.width_cm),
                    height: parseFloat(pkg.height_cm)
                };
            }
        }

        // Calcular CBM si hay dimensiones
        let cbm = pkg.single_cbm ? parseFloat(pkg.single_cbm) : 0;
        if (!cbm && dimensions) {
            const l = dimensions.length || 0;
            const w = dimensions.width || 0;
            const h = dimensions.height || 0;
            cbm = (l * w * h) / 1000000; // cm³ a m³
        }

        // 🔍 DEBUG: Log para verificar datos
        console.log(`📦 getPackageById #${pkg.id}: pkg_length=${pkg.pkg_length}, pkg_width=${pkg.pkg_width}, pkg_height=${pkg.pkg_height}`);
        console.log(`   dimensions=${JSON.stringify(dimensions)}, cbm=${cbm}, cost=${pkg.assigned_cost_mxn}`);

        // Formatear respuesta
        // Si es un master sin tracking_provider / origin_carrier / image_url
        // propios, heredamos los del primer hijo capturado. Las hijas
        // guardan la guía del courier (tracking_provider), proveedor
        // (origin_carrier) y foto (image_url) durante addBulkBoxToMaster /
        // batchAttachImage. Misma lógica que ya hace la web admin para
        // mostrar "Guías Proveedor" en el master.
        let effectiveTrackingProvider = pkg.tracking_provider || null;
        let effectiveOriginCarrier = pkg.origin_carrier || null;
        let effectiveImageUrl = pkg.image_url || null;
        if (pkg.is_master && (!effectiveTrackingProvider || !effectiveOriginCarrier || !effectiveImageUrl)) {
            try {
                const ch = await pool.query(
                    `SELECT tracking_provider, origin_carrier, image_url
                     FROM packages
                     WHERE master_id = $1
                       AND (tracking_provider IS NOT NULL OR origin_carrier IS NOT NULL OR image_url IS NOT NULL)
                     ORDER BY box_number ASC LIMIT 1`,
                    [pkg.id]
                );
                if (ch.rows.length > 0) {
                    if (!effectiveTrackingProvider) effectiveTrackingProvider = ch.rows[0].tracking_provider || null;
                    if (!effectiveOriginCarrier) effectiveOriginCarrier = ch.rows[0].origin_carrier || null;
                    if (!effectiveImageUrl) effectiveImageUrl = ch.rows[0].image_url || null;
                }
            } catch { /* sin hijas o tabla no accesible — silencioso */ }
        }
        // Firmar URL de S3 si es un objeto privado
        if (effectiveImageUrl) {
            const { signS3UrlIfNeeded } = await import('./s3Service');
            effectiveImageUrl = await signS3UrlIfNeeded(effectiveImageUrl);
        }

        const packageDetail = {
            id: pkg.id,
            tracking_internal: pkg.tracking_internal,
            tracking_provider: effectiveTrackingProvider,
            // 📦 Guía internacional / AWB DHL (TDI Express): se asigna en el
            // panel "Actualizar Guía AWB DHL" y se guarda en international_tracking.
            international_tracking: pkg.international_tracking || null,
            dhl_awb: (pkg.air_source === 'tdi_express' || String(pkg.service_type || '').toLowerCase() === 'tdi_express')
                ? (pkg.international_tracking || null) : null,
            origin_carrier: effectiveOriginCarrier,
            description: pkg.description,
            weight: pkg.weight ? parseFloat(pkg.weight) : null,
            dimensions: dimensions,
            cbm: cbm,
            declared_value: pkg.declared_value ? parseFloat(pkg.declared_value) : null,
            status: pkg.status,
            carrier: pkg.carrier,
            image_url: effectiveImageUrl,
            has_gex: pkg.has_gex || false,
            gex_folio: pkg.gex_folio,
            gex_insurance_cost: pkg.gex_insurance_cost != null ? parseFloat(pkg.gex_insurance_cost) : null,
            gex_fixed_cost: pkg.gex_fixed_cost != null ? parseFloat(pkg.gex_fixed_cost) : null,
            gex_total_cost: pkg.gex_total_cost != null ? parseFloat(pkg.gex_total_cost) : null,
            declared_value_mxn: pkg.declared_value_mxn != null ? parseFloat(pkg.declared_value_mxn) : null,
            assigned_cost_mxn: pkg.assigned_cost_mxn ? parseFloat(pkg.assigned_cost_mxn) : 0,
            saldo_pendiente: pkg.saldo_pendiente ? parseFloat(pkg.saldo_pendiente) : 0,
            monto_pagado: pkg.monto_pagado ? parseFloat(pkg.monto_pagado) : 0,
            client_paid: pkg.client_paid || false,
            payment_status: pkg.payment_status || null,
            warehouse_location: pkg.warehouse_location,
            service_type: pkg.service_type,
            created_at: pkg.created_at,
            updated_at: pkg.updated_at,
            // Multi-guía
            is_master: pkg.is_master || false,
            total_boxes: pkg.total_boxes || 1,
            // Nuevos campos PO Box
            registered_exchange_rate: pkg.registered_exchange_rate ? parseFloat(pkg.registered_exchange_rate) : null,
            pobox_tarifa_nivel: pkg.pobox_tarifa_nivel || null,
            pobox_venta_usd: pkg.pobox_venta_usd ? parseFloat(pkg.pobox_venta_usd) : null,
            pobox_service_cost: pkg.pobox_service_cost ? parseFloat(pkg.pobox_service_cost) : null,
            national_shipping_cost: pkg.calc_national_shipping_cost != null
                ? parseFloat(pkg.calc_national_shipping_cost)
                : (pkg.national_shipping_cost ? parseFloat(pkg.national_shipping_cost) : null),
            national_carrier: pkg.national_carrier || null,
            national_tracking: pkg.national_tracking || null,
            national_folio_porte: pkg.national_folio_porte || null,
            air_source: pkg.air_source || null,
            delivery_instructions: pkg.notes || null,
            assigned_address_id: pkg.assigned_address_id || null,
            national_delivery_zip: pkg.national_delivery_zip || null,
            assigned_address: pkg.assigned_address_id ? {
                zip: pkg.addr_zip || null,
                city: pkg.addr_city || null,
                street: pkg.addr_street || null,
                neighborhood: pkg.addr_neighborhood || null,
                exterior_number: pkg.addr_ext || null,
                interior_number: pkg.addr_int || null,
                state: pkg.addr_state || null,
                reference: pkg.addr_reference || null,
                recipient_name: pkg.addr_recipient || null,
                alias: pkg.addr_alias || null,
                phone: pkg.addr_phone || null,
            } : null,
            client: {
                id: pkg.user_id,
                box_id: pkg.box_id,
                name: pkg.client_name
            }
        };

        // Enriquecer con cargos extra (guias_ajustes_financieros) — match por
        // tracking (master + guías hijas vía master_id). cargo_extra suma, descuento resta.
        try {
            const trackings: string[] = [];
            if (packageDetail.tracking_internal) trackings.push(String(packageDetail.tracking_internal));
            if (packageDetail.is_master) {
                const kids = await pool.query(
                    `SELECT tracking_internal FROM packages WHERE master_id = $1`,
                    [packageDetail.id]
                );
                for (const k of kids.rows) if (k.tracking_internal) trackings.push(String(k.tracking_internal));
            }
            let extraTotal = 0; const extraDescs: string[] = [];
            if (trackings.length > 0) {
                const chRes = await pool.query(
                    `SELECT tipo, monto, concepto FROM guias_ajustes_financieros
                     WHERE activo = true AND guia_tracking = ANY($1::text[])`,
                    [trackings]
                );
                for (const r of chRes.rows) {
                    extraTotal += (r.tipo === 'descuento' ? -1 : 1) * (Number(r.monto) || 0);
                    if (r.concepto) extraDescs.push(r.concepto);
                }
            }
            (packageDetail as any).extra_charges_total = extraTotal;
            (packageDetail as any).extra_charges_desc = [...new Set(extraDescs)].join(', ');
        } catch (e) {
            console.error('[getPackageById] extra charges enrichment error:', e);
            (packageDetail as any).extra_charges_total = 0;
            (packageDetail as any).extra_charges_desc = '';
        }

        res.json({
            success: true,
            package: packageDetail
        });

    } catch (error: any) {
        console.error('❌ Error al obtener detalle del paquete:', error);
        console.error('❌ Stack:', error.stack);
        res.status(500).json({ 
            success: false, 
            error: 'Error al obtener detalle del paquete',
            details: error.message 
        });
    }
};

// ============================================
// SUBIR GUÍA(S) DE PAQUETERÍA NACIONAL
// Recibe 1+ archivos (PDF/JPG/PNG), los fusiona en UN solo PDF, lo sube a S3 y
// guarda national_label_url en el paquete + su master + todas las hijas, para
// que quede disponible en "Imprimir etiqueta de paquetería" (Operaciones).
// ============================================
// Fusiona los archivos subidos (PDF/JPG/PNG) en un solo PDF. Devuelve el
// Buffer del PDF, o null si no se pudo procesar ningún archivo.
const mergeUploadedFilesToPdf = async (
    files: Array<{ buffer: Buffer; mimetype: string; originalname: string }>
): Promise<Buffer | null> => {
    const { PDFDocument } = await import('pdf-lib');
    const merged = await PDFDocument.create();

    for (const f of files) {
        const mime = (f.mimetype || '').toLowerCase();
        try {
            if (mime === 'application/pdf') {
                const src = await PDFDocument.load(f.buffer, { ignoreEncryption: true });
                const pages = await merged.copyPages(src, src.getPageIndices());
                pages.forEach((p) => merged.addPage(p));
            } else if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/jpg') {
                const img = mime.includes('png') ? await merged.embedPng(f.buffer) : await merged.embedJpg(f.buffer);
                const page = merged.addPage([612, 792]); // tamaño Carta
                const { width, height } = page.getSize();
                const margin = 18;
                const scale = Math.min((width - margin * 2) / img.width, (height - margin * 2) / img.height, 1);
                const w = img.width * scale, h = img.height * scale;
                page.drawImage(img, { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h });
            } else {
                console.warn('[national-guide] tipo no soportado, se omite:', mime, f.originalname);
            }
        } catch (e) {
            console.warn('[national-guide] no se pudo procesar archivo:', f.originalname, (e as Error).message);
        }
    }

    if (merged.getPageCount() === 0) return null;
    const pdfBytes = await merged.save();
    return Buffer.from(pdfBytes);
};

/**
 * ¿Quien sube la guía nacional tiene derecho a tocar ESTE envío?
 *
 * Los tres endpoints de subida recibían un id y escribían, sin comparar una
 * sola vez contra el dueño. Estaba contenido porque el botón solo vivía en el
 * panel del asesor, que únicamente ve a sus clientes; pero al abrirle la subida
 * al cliente (tarea 718) cada cliente tiene un token válido, y cambiar el
 * número de la petición no requiere hackear nada: podía escribirle la etiqueta
 * a la guía de cualquier otro. Y como la llave en S3 es determinista por envío,
 * la REEMPLAZA sin dejar copia. Nadie se entera hasta que CEDIS imprime y la
 * caja sale con la dirección de un extraño.
 *
 * Reglas, las mismas que ya usa el panel del asesor:
 *  · staff (cualquier rol que no sea 'client') pasa;
 *  · el cliente dueño del envío pasa;
 *  · el asesor del dueño pasa.
 */
async function puedeTocarGuiaNacional(
    req: Request, tabla: 'packages' | 'maritime_orders' | 'dhl_shipments', id: number
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const userId = Number((req as any).user?.userId || (req as any).user?.id) || 0;
    const role = String((req as any).user?.role || '').toLowerCase();
    if (!userId) return { ok: false, status: 401, error: 'No autenticado' };
    // Staff: el panel de cada quien ya acota lo que ve; aquí no se estrecha más
    // para no romper operación (bodega, CEDIS, soporte).
    if (role && role !== 'client') return { ok: true };

    const r = await pool.query(`SELECT user_id FROM ${tabla} WHERE id = $1`, [id]);
    if (!r.rows.length) return { ok: false, status: 404, error: 'Envío no encontrado' };
    const dueno = Number(r.rows[0].user_id) || 0;
    if (dueno === userId) return { ok: true };

    const asesor = await pool.query(
        `SELECT 1 FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2) LIMIT 1`,
        [dueno, userId]);
    if (asesor.rowCount) return { ok: true };

    console.warn(`[national-guide] usuario ${userId} intentó subir etiqueta a ${tabla}#${id}, que es de ${dueno}`);
    return { ok: false, status: 403, error: 'Ese envío no es tuyo' };
}

export const uploadNationalGuide = async (req: Request, res: Response): Promise<any> => {
    try {
        const pkgId = parseInt(String(req.params.id), 10);
        if (!pkgId) return res.status(400).json({ error: 'ID de paquete inválido' });

        const permiso = await puedeTocarGuiaNacional(req, 'packages', pkgId);
        if (!permiso.ok) return res.status(permiso.status).json({ error: permiso.error });

        const files = (req as any).files as Array<{ buffer: Buffer; mimetype: string; originalname: string }> | undefined;
        if (!files || files.length === 0) return res.status(400).json({ error: 'Sube al menos un archivo (PDF, JPG o PNG)' });

        const buffer = await mergeUploadedFilesToPdf(files);
        if (!buffer) return res.status(400).json({ error: 'No se pudo procesar ningún archivo. Usa PDF, JPG o PNG.' });

        // Resolver el master para propagar a todas las hijas
        const pkgRes = await pool.query('SELECT id, master_id FROM packages WHERE id = $1', [pkgId]);
        if (!pkgRes.rows[0]) return res.status(404).json({ error: 'Paquete no encontrado' });
        const masterId = pkgRes.rows[0].master_id || pkgRes.rows[0].id;

        const { uploadToS3 } = await import('./s3Service');
        // Key determinista por master → re-subir sobreescribe (siempre la última).
        const key = `national-guides/${masterId}.pdf`;
        await uploadToS3(buffer, key, 'application/pdf');

        // Guardamos una ruta RELATIVA al backend que streamea el PDF (evita CORS
        // al hacer fetch desde el módulo de etiquetado, igual que paquete-express).
        const labelPath = `/api/packages/${masterId}/national-guide.pdf`;

        // Guardar en el master + todas las hijas (disponible desde cualquiera).
        // Registrar procedencia: SUBIDA (uploaded) + quién y cuándo.
        const actorId = (req as any).user?.userId || (req as any).user?.id || null;
        await pool.query(
            `UPDATE packages SET national_label_url = $1,
                    national_label_source = 'uploaded',
                    national_label_actor_id = $3,
                    national_label_at = CURRENT_TIMESTAMP,
                    updated_at = CURRENT_TIMESTAMP
             WHERE id = $2 OR master_id = $2`,
            [labelPath, masterId, actorId]
        );

        return res.json({ success: true, url: labelPath, pages: -1 });
    } catch (error: any) {
        console.error('[national-guide] error:', error.message);
        return res.status(500).json({ error: 'Error al subir la guía nacional', details: error.message });
    }
};

// Igual que uploadNationalGuide pero para órdenes marítimas (maritime_orders),
// que viven en su propia tabla con su propio id.
export const uploadMaritimeNationalGuide = async (req: Request, res: Response): Promise<any> => {
    try {
        const rawId = parseInt(String(req.params.id), 10);
        if (!rawId) return res.status(400).json({ error: 'ID de orden inválido' });
        // Las órdenes marítimas se muestran con el id desplazado (+100000) en el
        // portal; quitar el offset para encontrar la fila real (igual que DHL).
        const orderId = (rawId >= 100000 && rawId < 300000) ? rawId - 100000 : rawId;

        const permiso = await puedeTocarGuiaNacional(req, 'maritime_orders', orderId);
        if (!permiso.ok) return res.status(permiso.status).json({ error: permiso.error });

        const files = (req as any).files as Array<{ buffer: Buffer; mimetype: string; originalname: string }> | undefined;
        if (!files || files.length === 0) return res.status(400).json({ error: 'Sube al menos un archivo (PDF, JPG o PNG)' });

        const buffer = await mergeUploadedFilesToPdf(files);
        if (!buffer) return res.status(400).json({ error: 'No se pudo procesar ningún archivo. Usa PDF, JPG o PNG.' });

        const moRes = await pool.query('SELECT id FROM maritime_orders WHERE id = $1', [orderId]);
        if (!moRes.rows[0]) return res.status(404).json({ error: 'Orden marítima no encontrada' });

        const { uploadToS3 } = await import('./s3Service');
        const key = `national-guides/mar-${orderId}.pdf`;
        await uploadToS3(buffer, key, 'application/pdf');

        const labelPath = `/api/maritime/${orderId}/national-guide.pdf`;
        await pool.query(
            `UPDATE maritime_orders SET national_label_url = $1, updated_at = NOW() WHERE id = $2`,
            [labelPath, orderId]
        );

        return res.json({ success: true, url: labelPath });
    } catch (error: any) {
        console.error('[national-guide maritime] error:', error.message);
        return res.status(500).json({ error: 'Error al subir la guía nacional', details: error.message });
    }
};

// Streamea el PDF de la guía nacional subida (sin auth: se abre/imprime en
// nueva pestaña, igual que /api/admin/paquete-express/label/pdf/:tn).
export const streamNationalGuide = async (req: Request, res: Response): Promise<any> => {
    try {
        const masterId = parseInt(String(req.params.masterId), 10);
        if (!masterId) return res.status(400).json({ error: 'ID inválido' });
        const { getS3ObjectBuffer } = await import('./s3Service');
        const buffer = await getS3ObjectBuffer(`national-guides/${masterId}.pdf`);
        if (!buffer || buffer.length === 0) return res.status(404).json({ error: 'Guía no encontrada' });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename=guia-nacional-${masterId}.pdf`);
        return res.send(buffer);
    } catch (error: any) {
        console.error('[national-guide stream] error:', error.message);
        return res.status(404).json({ error: 'Guía no encontrada' });
    }
};

export const streamMaritimeNationalGuide = async (req: Request, res: Response): Promise<any> => {
    try {
        const rawId = parseInt(String(req.params.id), 10);
        if (!rawId) return res.status(400).json({ error: 'ID inválido' });
        const orderId = (rawId >= 100000 && rawId < 300000) ? rawId - 100000 : rawId;
        const { getS3ObjectBuffer } = await import('./s3Service');
        const buffer = await getS3ObjectBuffer(`national-guides/mar-${orderId}.pdf`);
        if (!buffer || buffer.length === 0) return res.status(404).json({ error: 'Guía no encontrada' });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename=guia-nacional-mar-${orderId}.pdf`);
        return res.send(buffer);
    } catch (error: any) {
        console.error('[national-guide maritime stream] error:', error.message);
        return res.status(404).json({ error: 'Guía no encontrada' });
    }
};

// DHL: los envíos viven en dhl_shipments y se agrupan por secondary_tracking
// (las guías JJD hijas comparten el mismo master). Al subir se propaga a todo
// el grupo para que quede disponible desde cualquier guía.
export const uploadDhlNationalGuide = async (req: Request, res: Response): Promise<any> => {
    try {
        const rawId = parseInt(String(req.params.id), 10);
        if (!rawId) return res.status(400).json({ error: 'ID inválido' });
        // El portal del cliente muestra las guías DHL con el id DESPLAZADO
        // (+300000) para que no choque con packages, y manda ese id al subir su
        // guía propia. Hay que quitar el offset antes de buscar la fila real:
        // sin esto, `WHERE id = 302247` nunca encontraba la guía DHL 2247 y la
        // subida fallaba con 404 para TODA guía DHL desde el portal
        // (TKT-2026-4060). Mismo patrón que bulkAssignDelivery (~8712).
        const dhlId = rawId >= 300000 ? rawId - 300000 : rawId;

        const permiso = await puedeTocarGuiaNacional(req, 'dhl_shipments', dhlId);
        if (!permiso.ok) return res.status(permiso.status).json({ error: permiso.error });

        const files = (req as any).files as Array<{ buffer: Buffer; mimetype: string; originalname: string }> | undefined;
        if (!files || files.length === 0) return res.status(400).json({ error: 'Sube al menos un archivo (PDF, JPG o PNG)' });

        const buffer = await mergeUploadedFilesToPdf(files);
        if (!buffer) return res.status(400).json({ error: 'No se pudo procesar ningún archivo. Usa PDF, JPG o PNG.' });

        const rowRes = await pool.query(
            'SELECT id, inbound_tracking, secondary_tracking FROM dhl_shipments WHERE id = $1',
            [dhlId]
        );
        if (!rowRes.rows[0]) return res.status(404).json({ error: 'Envío DHL no encontrado' });
        const row = rowRes.rows[0];
        const isJJD = String(row.inbound_tracking || '').startsWith('JJD');
        const groupKey = isJJD
            ? (row.secondary_tracking && String(row.secondary_tracking).trim() ? row.secondary_tracking : row.inbound_tracking)
            : row.inbound_tracking;

        const { uploadToS3 } = await import('./s3Service');
        const key = `national-guides/dhl-${dhlId}.pdf`;
        await uploadToS3(buffer, key, 'application/pdf');

        const labelPath = `/api/dhl/${dhlId}/national-guide.pdf`;
        // Propagar a todo el grupo (master + hijas que comparten secondary_tracking)
        if (isJJD) {
            await pool.query(
                `UPDATE dhl_shipments SET national_label_url = $1, updated_at = NOW()
                  WHERE COALESCE(NULLIF(secondary_tracking, ''), inbound_tracking) = $2`,
                [labelPath, groupKey]
            );
        } else {
            await pool.query(
                `UPDATE dhl_shipments SET national_label_url = $1, updated_at = NOW() WHERE inbound_tracking = $2`,
                [labelPath, groupKey]
            );
        }

        return res.json({ success: true, url: labelPath });
    } catch (error: any) {
        console.error('[national-guide dhl] error:', error.message);
        return res.status(500).json({ error: 'Error al subir la guía nacional', details: error.message });
    }
};

export const streamDhlNationalGuide = async (req: Request, res: Response): Promise<any> => {
    try {
        const rawId = parseInt(String(req.params.id), 10);
        if (!rawId) return res.status(400).json({ error: 'ID inválido' });
        // Mismo offset que al subir: el id puede llegar desplazado (+300000)
        // desde el portal y la llave en S3 se guarda con el id REAL.
        const dhlId = rawId >= 300000 ? rawId - 300000 : rawId;
        const { getS3ObjectBuffer } = await import('./s3Service');
        const buffer = await getS3ObjectBuffer(`national-guides/dhl-${dhlId}.pdf`);
        if (!buffer || buffer.length === 0) return res.status(404).json({ error: 'Guía no encontrada' });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename=guia-nacional-dhl-${dhlId}.pdf`);
        return res.send(buffer);
    } catch (error: any) {
        console.error('[national-guide dhl stream] error:', error.message);
        return res.status(404).json({ error: 'Guía no encontrada' });
    }
};

// Aliases
export const createPackage = createShipment;
export const getPackageByTracking = getShipmentByTracking;
export const updatePackageStatus = updateShipmentStatus;
export const getPackageLabels = getShipmentLabels;

// ============================================
// ENDPOINT: ACTUALIZAR CLIENTE DE UN PAQUETE
// ============================================
/**
 * Avisa a la bodega de USA que una guía que estaba sin cliente ya tiene dueño
 * y se puede embarcar (tarea 365).
 *
 * El problema que resuelve: la guía llega sin suite, se queda esperando, y
 * cuando alguien por fin le asigna el cliente nadie en USA se entera. La guía
 * se queda ahí días hasta que el cliente o su asesor levantan un ticket
 * preguntando por ella. Caso del reporte: US-9967607149 (S3442), asignada el
 * 22-ago y todavía sin embarcar.
 *
 * Solo se dispara cuando la guía SIGUE en la bodega de USA. Avisar de una que
 * ya se embarcó o se entregó sería ruido, y el ruido es lo que hace que se
 * dejen de leer las notificaciones importantes.
 */
const EN_BODEGA_USA = ['received', 'ready_pickup', 'returned_to_warehouse'];

async function avisarCedisUsaGuiaIdentificada(
  packageId: number | string,
  cliente: { nombre: string; boxId: string },
  actorId: number | null
): Promise<void> {
  try {
    const pkg = (await pool.query(
      `SELECT tracking_internal, international_tracking, status, weight_lb, carrier
         FROM packages WHERE id = $1`,
      [packageId]
    )).rows[0];
    if (!pkg) return;
    if (!EN_BODEGA_USA.includes(String(pkg.status))) return;

    // Personal de la bodega de Hidalgo TX. Se incluye counter_staff a propósito:
    // en esa sucursal es quien mueve la carga, y el filtro por rol de las
    // notificaciones de departamento lo dejaba fuera.
    const destinatarios = (await pool.query(
      `SELECT u.id
         FROM users u
         JOIN branches b ON b.id = u.branch_id
        WHERE b.code IN ('HGO', 'TX')
          AND u.role IN ('operaciones', 'Operaciones', 'branch_manager', 'counter_staff', 'warehouse_ops')
          AND COALESCE(u.is_active, TRUE) = TRUE`
    )).rows.map((r: any) => Number(r.id));
    if (destinatarios.length === 0) {
      console.warn('[packages] guía identificada pero no hay personal activo en la bodega de USA a quien avisar');
      return;
    }

    const guia = pkg.tracking_internal || pkg.international_tracking || `#${packageId}`;
    const title = '📦 Guía ya tiene cliente · lista para embarcar';
    const body = `${guia} → ${cliente.boxId} ${cliente.nombre}`;
    const data = {
      screen: 'PackageDetail',
      tracking: guia,
      package_id: String(packageId),
      box_id: cliente.boxId,
    };

    const { createCustomNotification } = await import('./notificationController');
    for (const uid of destinatarios) {
      // Se salta a quien hizo la asignación: ya lo sabe.
      if (actorId && uid === actorId) continue;
      await createCustomNotification(uid, title, body, 'package', 'inventory', data);
    }

    const { sendPushToUsers } = await import('./pushService');
    await sendPushToUsers(
      destinatarios.filter(uid => !actorId || uid !== actorId),
      { title, body, data, notificationType: 'package_client_assigned' }
    );
    console.log(`[packages] ${guia} identificada como ${cliente.boxId}: avisado a ${destinatarios.length} en bodega USA`);
  } catch (e: any) {
    // Nunca debe tumbar la asignación: el aviso es un extra, no el trabajo.
    console.error('[packages] avisarCedisUsaGuiaIdentificada:', e?.message);
  }
}

export const updatePackageClient = async (req: Request, res: Response): Promise<any> => {
    try {
        const { id } = req.params;
        const { boxId } = req.body;
        const actorId = (req as any).user?.userId || null;

        // Deja el movimiento en el historial de la guía. Antes la asignación era
        // un UPDATE pelón: el tracking mostraba "Guía registrada en sistema" y
        // nada más, sin rastro de cuándo dejó de estar sin identificar ni quién
        // la asignó (tarea 340). El timeline lee package_history, así que con
        // registrar aquí el evento ya aparece solo.
        const registrarEnHistorial = async (nota: string): Promise<void> => {
            try {
                const est = await pool.query(`SELECT status FROM packages WHERE id = $1`, [id]);
                await pool.query(
                    `INSERT INTO package_history (package_id, status, notes, created_by, created_at)
                     VALUES ($1, $2, $3, $4, NOW())`,
                    [id, est.rows[0]?.status || null, nota, actorId]
                );
            } catch (e: any) {
                console.warn('[packages] no se pudo registrar la asignación en el historial:', e?.message);
            }
        };

        // Con qué cliente estaba antes, para saber si venía sin identificar.
        const previo = await pool.query(
            `SELECT user_id, box_id FROM packages WHERE id = $1`, [id]
        );
        const veniaSinCliente = !previo.rows[0]?.user_id && !previo.rows[0]?.box_id;

        if (!boxId || !boxId.trim()) {
            // Desasignar cliente
            await pool.query(
                `UPDATE packages SET user_id = NULL, box_id = NULL, updated_at = NOW() WHERE id = $1`,
                [id]
            );
            await registrarEnHistorial(
                `Guía desasignada${previo.rows[0]?.box_id ? ` de ${previo.rows[0].box_id}` : ''}: queda sin cliente identificado`
            );
            return res.json({ success: true, client: null, message: 'Cliente desasignado' });
        }

        const upperBoxId = boxId.trim().toUpperCase();

        // Buscar en users
        const userResult = await pool.query(
            `SELECT id, full_name, email, box_id FROM users WHERE UPPER(box_id) = $1`,
            [upperBoxId]
        );

        if (userResult.rows.length > 0) {
            const user = userResult.rows[0];
            await pool.query(
                `UPDATE packages SET user_id = $1, box_id = $2, updated_at = NOW() WHERE id = $3`,
                [user.id, user.box_id, id]
            );
            await registrarEnHistorial(
                `${veniaSinCliente ? 'Guía identificada y asignada' : 'Cliente reasignado'}: ${user.full_name} (${user.box_id})`
            );
            if (veniaSinCliente) {
                avisarCedisUsaGuiaIdentificada(String(id), { nombre: user.full_name, boxId: user.box_id }, actorId)
                    .catch(() => {});
            }
            return res.json({
                success: true,
                client: { id: user.id, name: user.full_name, email: user.email, boxId: user.box_id },
                message: `Cliente asignado: ${user.full_name} (${user.box_id})`
            });
        }

        // Buscar en legacy_clients
        const legacyResult = await pool.query(
            `SELECT id, full_name, box_id FROM legacy_clients WHERE UPPER(box_id) = $1`,
            [upperBoxId]
        );

        if (legacyResult.rows.length > 0) {
            const legacy = legacyResult.rows[0];
            await pool.query(
                `UPDATE packages SET user_id = NULL, box_id = $1, updated_at = NOW() WHERE id = $2`,
                [legacy.box_id, id]
            );
            await registrarEnHistorial(
                `${veniaSinCliente ? 'Guía identificada y asignada' : 'Cliente reasignado'}: ${legacy.full_name} (${legacy.box_id}) · cliente legacy`
            );
            if (veniaSinCliente) {
                avisarCedisUsaGuiaIdentificada(String(id), { nombre: legacy.full_name, boxId: legacy.box_id }, actorId)
                    .catch(() => {});
            }
            return res.json({
                success: true,
                client: { id: null, name: legacy.full_name, email: '', boxId: legacy.box_id },
                message: `Cliente legacy asignado: ${legacy.full_name} (${legacy.box_id})`
            });
        }

        return res.status(404).json({ error: `No existe cliente con casillero ${boxId}` });
    } catch (error: any) {
        console.error('Error actualizando cliente del paquete:', error);
        res.status(500).json({ error: 'Error al actualizar cliente' });
    }
};

/**
 * Convierte el `price_label` del catálogo de paqueterías a MXN.
 *
 * El texto lo captura una persona y no tiene formato fijo: "$400", "$99",
 * "GRATIS", "Por cobrar", "$3 USD por caja". Antes se hacía
 * `parseFloat(label.replace(/[^0-9.]/g, ''))`, que tiene dos problemas:
 *
 *  1. Ignora la moneda. "Pick Up Hidalgo TX" cuesta "$3 USD por caja" y se
 *     cobraban 3 PESOS: $48.69 de menos por caja al TC de la guía
 *     (TKT/tarea 291).
 *  2. Pega todos los dígitos del texto. Un "$400 MXN 2 días" se convertiría en
 *     4002. Hoy ninguna etiqueta tiene esa forma, pero basta con que alguien la
 *     escriba así para cobrar de más sin que nada avise.
 *
 * Ahora toma el PRIMER número del texto y, si menciona dólares, lo convierte
 * con el tipo de cambio que se le pide.
 */
export function precioPaqueteriaAMxn(priceLabel: string | null | undefined, tipoCambio: number): number {
    const texto = String(priceLabel || '');
    // Se quitan las comas de millares ANTES de buscar el número: sin esto
    // "$1,200 pesos" daría 1 en vez de 1200.
    const limpio = texto.replace(/(\d),(?=\d{3}\b)/g, '$1');
    const m = limpio.match(/(\d+(?:\.\d+)?)/);   // solo el primer número
    if (!m || !m[1]) return 0;
    const monto = parseFloat(m[1]);
    if (!Number.isFinite(monto)) return 0;
    const enUsd = /\b(usd|dls|d[oó]lar)/i.test(texto);
    if (!enUsd) return monto;
    if (!(tipoCambio > 0)) {
        console.warn(`[precioPaqueteria] "${texto}" está en USD pero no hay tipo de cambio; se deja en ${monto} sin convertir.`);
        return monto;
    }
    return Math.round(monto * tipoCambio * 100) / 100;
}

// ============================================
// ENDPOINT: SOLICITAR REEMPAQUE
// ============================================
interface RepackRequest {
    packageIds: number[];
    repackBox: {
        length: number;
        width: number;
        height: number;
        volume: number;
        maxWeight: number;
        serviceCostUSD: number;
    };
    totalWeight: number;
    totalVolume: number;
}

export const requestRepack = async (req: Request, res: Response): Promise<void> => {
    // NOTA: Usar pool directamente en lugar de transacciones que no persisten
    try {
        const { packageIds, repackBox, totalWeight, totalVolume } = req.body as RepackRequest;
        const userId = (req as any).user?.userId || (req as any).userId;
        
        console.log(`📦 [REPACK] Solicitud recibida - userId: ${userId}, paquetes: ${packageIds?.join(', ')}`);
        console.log(`📦 [REPACK] Pool stats: total=${pool.totalCount}, idle=${pool.idleCount}, waiting=${pool.waitingCount}`);
        
        // Test de conexión
        const testConn = await pool.query('SELECT 1 as test');
        console.log(`📦 [REPACK] Test conexión OK: ${testConn.rows[0]?.test}`);
        
        if (!packageIds || packageIds.length < 2) {
            res.status(400).json({ error: 'Se requieren al menos 2 paquetes para reempacar' });
            return;
        }
        
        // Validar peso total
        if (totalWeight > repackBox.maxWeight) {
            res.status(400).json({ error: `El peso total (${totalWeight.toFixed(1)} kg) excede el límite de ${repackBox.maxWeight} kg` });
            return;
        }
        
        // Validar volumen total (80% eficiencia)
        const maxUsableVolume = repackBox.volume * 0.80;
        if (totalVolume > maxUsableVolume) {
            res.status(400).json({ error: `El volumen total excede la capacidad útil de la caja de reempaque` });
            return;
        }
        
        // SIN BEGIN - usar auto-commit
        
        // Obtener información de los paquetes a reempacar
        const packagesResult = await pool.query(`
            SELECT p.*, u.box_id, u.full_name
            FROM packages p
            JOIN users u ON p.user_id = u.id
            WHERE p.id = ANY($1)
        `, [packageIds]);
        
        if (packagesResult.rows.length !== packageIds.length) {
            res.status(400).json({ error: 'Uno o más paquetes no existen' });
            return;
        }
        
        // Verificar que todos los paquetes pertenezcan al mismo usuario
        const uniqueUsers = new Set(packagesResult.rows.map(p => p.user_id));
        if (uniqueUsers.size > 1) {
            res.status(400).json({ error: 'Todos los paquetes deben pertenecer al mismo cliente' });
            return;
        }

        // IDOR guard: si el caller es cliente, el dueño de los paquetes debe ser él mismo.
        const packagesOwner = Number(packagesResult.rows[0]?.user_id || 0);
        const callerRole = String((req as any).user?.role || '').toLowerCase();
        const isCallerClient = ['client', 'customer', 'usuario', 'user', ''].includes(callerRole);
        if (isCallerClient && packagesOwner !== Number(userId)) {
            res.status(403).json({ error: 'No autorizado para reempacar paquetes de otro usuario' });
            return;
        }
        
        const packages = packagesResult.rows;
        const firstPkg = packages[0];

        // ─────────────────────────────────────────────────────────────
        // GUARDS PARA AUTO-EXPAND DE MASTERS
        // El front envía IDs "hoja" (hijas ya expandidas), nunca IDs de masters
        // con hijas. Aquí validamos que sea así y protegemos a los masters viejos
        // que van a quedar "vacíos" tras el reempaque.
        // ─────────────────────────────────────────────────────────────

        // Guard 0: un reempaque EN CURSO no es mercancía disponible para meter en
        // otra caja. US-REPACK-5361 estaba abierto y se seleccionó como si fuera
        // una guía normal: quedó colgado dentro de US-REPACK-2841 y, cuando days
        // después se completó y salió despachado, el segundo reempaque se quedó
        // esperando 24 días una caja que ya no estaba en la bodega (S1202).
        const repacksEnCurso = packages.filter((p: any) =>
            String(p.tracking_internal || '').toUpperCase().startsWith('US-REPACK-')
            && String(p.status) === 'received'
        );
        if (repacksEnCurso.length > 0) {
            const list = repacksEnCurso.map((p: any) => p.tracking_internal).join(', ');
            res.status(400).json({
                error: `Estos reempaques todavía están en proceso y no se pueden meter en otro: ${list}. `
                     + `Espera a que se completen, o consolida directamente las guías que contienen.`
            });
            return;
        }

        // Guard 1: rechazar si alguno de los IDs recibidos es un master con hijas.
        // Si el front no expandió, esto evita la jerarquía anidada REPACK → master → hijas.
        const stillMaster = packages.filter((p: any) =>
            p.is_master === true && Number(p.total_boxes || 0) > 1
        );
        if (stillMaster.length > 0) {
            const list = stillMaster.map((p: any) => p.tracking_internal).join(', ');
            res.status(400).json({
                error: `Estos paquetes son multi-guía y deben expandirse a sus cajas antes de reempacar: ${list}`
            });
            return;
        }

        // Guard 2/3: validar los masters viejos de los que provienen las hijas.
        // El reempaque REASIGNA costos: el saldo del master viejo se descarta y
        // el cliente pasa a deber la tarifa del nuevo REPACK (40x40x50 + $10 USD).
        // Por eso NO bloqueamos por saldo_pendiente > 0 (eso es lo normal).
        // Solo bloqueamos cuando algo ya no es reversible:
        //   • el cliente ya pagó (monto_pagado > 0 o client_paid = TRUE)
        //   • ya se generó la guía de última milla (national_label_url).
        const oldMasterIds = Array.from(new Set(
            packages.map((p: any) => p.master_id).filter((v: any) => v != null)
        )) as number[];

        if (oldMasterIds.length > 0) {
            const mastersResult = await pool.query(
                `SELECT id, tracking_internal, saldo_pendiente, national_label_url,
                        assigned_cost_mxn, monto_pagado, client_paid
                   FROM packages
                  WHERE id = ANY($1)`,
                [oldMasterIds]
            );

            for (const m of mastersResult.rows) {
                const montoPagado = Number(m.monto_pagado || 0);
                const clientPaid = m.client_paid === true;
                if (montoPagado > 0 || clientPaid) {
                    res.status(400).json({
                        error: `El paquete ${m.tracking_internal} ya tiene un pago del cliente por $${montoPagado.toFixed(2)} MXN. Antes de reempacar, cancela o reembolsa ese pago para no perder el crédito del cliente.`
                    });
                    return;
                }
                const labelUrl = String(m.national_label_url || '').trim();
                // 'manual-printed' es un placeholder que se pone al marcar como
                // impresa sin PDF real. Lo tratamos como "sin guía real".
                if (labelUrl && labelUrl !== 'manual-printed') {
                    res.status(400).json({
                        error: `El paquete ${m.tracking_internal} ya tiene guía de última milla generada. Cancélala antes de reempacar sus cajas.`
                    });
                    return;
                }
            }
        }

        // Generar tracking para el paquete consolidado: US-REPACK- + 4 dígitos numéricos
        let consolidatedTracking = '';
        for (let attempt = 0; attempt < 25; attempt++) {
            const candidate = `US-REPACK-${Math.floor(1000 + Math.random() * 9000)}`;
            const exists = await pool.query(
                'SELECT 1 FROM packages WHERE tracking_internal = $1 LIMIT 1',
                [candidate]
            );
            if (exists.rowCount === 0) { consolidatedTracking = candidate; break; }
        }
        if (!consolidatedTracking) {
            res.status(500).json({ error: 'No se pudo generar la guía de reempaque, intenta de nuevo' });
            return;
        }
        
        // Calcular peso volumétrico de la caja de reempaque
        const volumetricWeight = repackBox.volume / 5000; // 16 kg para 40x40x50
        const billedWeight = Math.max(totalWeight, volumetricWeight);
        
        // =====================================================
        // CALCULAR COSTO: Tarifa PO Box (40x40x50) + $10 USD consolidación
        // =====================================================
        
        // 1. Calcular costo del servicio PO Box para la caja de reempaque
        const repackBoxItem = [{
            length: repackBox.length,
            width: repackBox.width,
            height: repackBox.height,
            weight: billedWeight
        }];
        
        let poboxCost;
        try {
            poboxCost = await calculatePOBoxCost(pool, repackBoxItem as BoxItem[], undefined, packagesOwner || null);
        } catch (calcError) {
            console.error('Error calculando costo PO Box:', calcError);
            poboxCost = { totalMxn: 0, cbm: 0, poboxServiceCost: 0, registeredExchangeRate: 0 };
        }
        
        // 2. Cargo de consolidación ($10 USD)
        const consolidationCostUsd = repackBox.serviceCostUSD || 10.00;
        
        // 3. Obtener tipo de cambio para consolidación
        let exchangeRate = poboxCost.registeredExchangeRate || 17.50;
        if (!exchangeRate || exchangeRate === 0) {
            try {
                const tcResult = await pool.query(
                    "SELECT tipo_cambio_final FROM exchange_rate_config WHERE servicio = 'pobox_usa' AND estado = TRUE LIMIT 1"
                );
                exchangeRate = parseFloat(tcResult.rows[0]?.tipo_cambio_final) || 17.50;
            } catch (e) {
                console.log('Usando TC default para reempaque');
            }
        }
        
        const consolidationCostMxn = consolidationCostUsd * exchangeRate;
        
        // 4. TOTAL = Precio venta PO Box + Consolidación
        const precioVentaUsd = (poboxCost as any).precioVentaUsd || 0;
        const precioVentaMxn = (poboxCost as any).precioVentaMxn || (precioVentaUsd * exchangeRate);
        const totalUsd = precioVentaUsd + consolidationCostUsd;
        const totalMxn = precioVentaMxn + consolidationCostMxn;
        
        console.log(`📦 REEMPAQUE - Cálculo de costos:`);
        console.log(`   Caja: ${repackBox.length}x${repackBox.width}x${repackBox.height} cm`);
        console.log(`   Tarifa PO Box: $${precioVentaUsd.toFixed(2)} USD = $${precioVentaMxn.toFixed(2)} MXN`);
        console.log(`   Consolidación: $${consolidationCostUsd.toFixed(2)} USD = $${consolidationCostMxn.toFixed(2)} MXN`);
        console.log(`   TOTAL: $${totalUsd.toFixed(2)} USD = $${totalMxn.toFixed(2)} MXN (TC: ${exchangeRate})`);
        
        // Crear el paquete padre (caja consolidada) con el costo total
        console.log('📝 Preparando INSERT para paquete padre...');
        console.log('   Parámetros:', {
            tracking: consolidatedTracking,
            user_id: firstPkg.user_id,
            weight: billedWeight,
            dimensions: `${repackBox.length}x${repackBox.width}x${repackBox.height}`,
            totalMxn: totalMxn.toFixed(2),
            totalUsd: totalUsd.toFixed(2),
            exchangeRate: exchangeRate.toFixed(4)
        });
        
        let parentResult;
        try {
            // Obtener nivel de tarifa del cálculo de costo PO Box
            const nivelTarifa = (poboxCost as any).nivelTarifa || 1;

            // tracking_provider es VARCHAR(100). Con varias guías, "REPACK-a+b+c..."
            // rebasa 100 chars y el INSERT falla (por eso "Error al procesar el
            // reempaque"). La lista completa ya queda en notes; aquí capamos a 100.
            const repackProviderFull = `REPACK-${packages.map(p => p.tracking_internal).join('+')}`;
            const repackProviderVal = repackProviderFull.length > 100
                ? `REPACK-${packages.length} guías`
                : repackProviderFull;

            // Costo de PROVEEDOR por el TAMAÑO FINAL de la repack (misma tarifa que
            // un paquete individual). Las hijas NO se cobran por separado: solo se
            // paga esta caja. Se persiste en pobox_provider_cost_* (lo que usa la
            // página de pago a proveedor); si no, quedaba null y caía a la suma de hijas.
            const providerCostUsd = Number((poboxCost as any).poboxCostUsd || 0);
            const providerCostMxn = Number((poboxCost as any).poboxServiceCost || (providerCostUsd * exchangeRate) || 0);

            parentResult = await pool.query(`
                INSERT INTO packages (
                    tracking_internal, tracking_provider, user_id,
                    description, status, weight, pkg_length, pkg_width, pkg_height,
                    is_master, total_boxes, service_type, warehouse_location,
                    assigned_cost_mxn, saldo_pendiente, pobox_venta_usd, pobox_service_cost,
                    registered_exchange_rate, pobox_tarifa_nivel, notes,
                    pobox_provider_cost_usd, pobox_provider_cost_mxn, created_at
                ) VALUES (
                    $1, $2, $3,
                    $4, 'received', $5, $6, $7, $8,
                    TRUE, $9, $10, $11,
                    $12, $12, $13, $14,
                    $15, $16, $17,
                    $18, $19, CURRENT_TIMESTAMP
                ) RETURNING id
            `, [
                consolidatedTracking,
                repackProviderVal,
                firstPkg.user_id,
                `Consolidación de ${packages.length} paquetes`,
                billedWeight,
                repackBox.length,
                repackBox.width,
                repackBox.height,
                packages.length,
                'POBOX_USA',
                'usa_pobox',
                totalMxn.toFixed(2),  // assigned_cost_mxn = TOTAL
                totalUsd.toFixed(2),  // pobox_venta_usd
                (poboxCost.poboxServiceCost || 0).toFixed(2),  // costo interno
                exchangeRate.toFixed(4),
                nivelTarifa,  // nivel de tarifa calculado
                `Consolidación: ${packages.map(p => p.tracking_internal).join(', ')}\nTarifa caja: $${precioVentaUsd.toFixed(2)} USD (Nivel ${nivelTarifa}) + Consolidación: $${consolidationCostUsd.toFixed(2)} USD = $${totalUsd.toFixed(2)} USD`,
                providerCostUsd.toFixed(2),  // pobox_provider_cost_usd (por tamaño repack)
                providerCostMxn.toFixed(2),  // pobox_provider_cost_mxn (por tamaño repack)
            ]);
            console.log('✅ INSERT ejecutado, resultado:', parentResult.rows);
        } catch (insertError: any) {
            console.error('❌ ERROR EN INSERT:', insertError.message);
            console.error('   Detalle completo:', insertError);
            throw insertError;
        }
        
        if (!parentResult.rows || parentResult.rows.length === 0) {
            throw new Error('INSERT no retornó ID del paquete padre');
        }
        
        const parentId = parentResult.rows[0].id;
        console.log('📦 Paquete padre creado con ID:', parentId);
        
        // VERIFICACIÓN INMEDIATA del INSERT
        const insertCheck = await pool.query('SELECT id, tracking_internal FROM packages WHERE id = $1', [parentId]);
        console.log('🔍 Verificación INSERT inmediata:', insertCheck.rows);
        if (insertCheck.rows.length === 0) {
            console.error('❌❌❌ CRÍTICO: INSERT retornó ID pero el registro NO existe en la DB!');
        }
        
        // Actualizar los paquetes originales: vincular al padre y poner costo en 0
        console.log('🔄 Actualizando paquetes hijos...');
        for (let i = 0; i < packages.length; i++) {
            const pkg = packages[i];
            
            try {
                const updateResult = await pool.query(`
                    UPDATE packages 
                    SET 
                        master_id = $1,
                        box_number = $2,
                        assigned_cost_mxn = 0,
                        saldo_pendiente = 0,
                        notes = COALESCE(notes, '') || E'\\n' || '📦 Consolidado en ' || $3 || ' (costo transferido al master)'
                    WHERE id = $4
                    RETURNING id, master_id, assigned_cost_mxn
                `, [parentId, i + 1, consolidatedTracking, pkg.id]);
                console.log(`   ✅ UPDATE paquete ${pkg.id} (${pkg.tracking_internal}):`, updateResult.rows[0]);
                
                // Verificación inmediata del UPDATE
                const updateCheck = await pool.query('SELECT id, master_id FROM packages WHERE id = $1', [pkg.id]);
                console.log(`   🔍 Verificación UPDATE: master_id=${updateCheck.rows[0]?.master_id}`);
            } catch (updateError: any) {
                console.error(`   ❌ ERROR UPDATE paquete ${pkg.id}:`, updateError.message);
                throw updateError;
            }
        }

        // ─────────────────────────────────────────────────────────────
        // ABSORCIÓN DE MASTERS VIEJOS
        // Si un master viejo se quedó sin hijas (todas fueron movidas al REPACK),
        // lo marcamos como absorbido: is_master=false, total_boxes=0, saldos en 0,
        // needs_instructions=false y master_id=<nuevo REPACK> para que quede
        // colgado del REPACK y NO aparezca como paquete independiente en el panel
        // del cliente. Los filtros en getMyPackages/child_packages/en_bodega
        // excluyen filas con total_boxes=0 para que tampoco se cuente.
        // NOTA: el enum package_status no acepta 'cancelled', así que no tocamos
        // el status; los otros signals bastan para ocultarlo en toda la UI.
        // ─────────────────────────────────────────────────────────────
        if (oldMasterIds.length > 0) {
            try {
                for (const oldMasterId of oldMasterIds) {
                    const remaining = await pool.query(
                        `SELECT COUNT(*)::int AS n FROM packages WHERE master_id = $1`,
                        [oldMasterId]
                    );
                    const remainingCount = Number(remaining.rows[0]?.n || 0);
                    if (remainingCount === 0) {
                        // Si la caja que quedó vacía es OTRO REEMPAQUE, no se anida:
                        // se borra. Su contenido acaba de pasar a la caja nueva, así
                        // que como bulto físico ya no existe. Anidarla dejaba una caja
                        // fantasma colgada del reempaque nuevo, que CEDIS veía en el
                        // panel y en la lista de salida como un segundo pendiente del
                        // mismo cliente y no sabía cuál despachar (tarea 576:
                        // US-REPACK-7269 dentro de US-REPACK-1528, cliente S1202).
                        // El candado de "no meter un reempaque en otro" solo mira lo
                        // que el operador SELECCIONA; por aquí entraba solo.
                        const viejo = await pool.query(
                            `SELECT tracking_internal, client_paid, payment_status FROM packages WHERE id = $1`,
                            [oldMasterId]
                        );
                        const trackingViejo = String(viejo.rows[0]?.tracking_internal || '');
                        const esReempaque = trackingViejo.toUpperCase().startsWith('US-REPACK-');
                        // Si esa caja ya se cobró o está en una orden, NO se borra:
                        // perderíamos el rastro de un cargo. Ahí se deja como estaba.
                        const enOrden = esReempaque
                            ? await pool.query(
                                `SELECT 1 FROM pobox_payments
                                  WHERE status NOT IN ('cancelled','expired') AND package_ids @> to_jsonb($1::int) LIMIT 1`,
                                [oldMasterId])
                            : { rows: [] as any[] };
                        const yaCobrada = viejo.rows[0]?.client_paid === true
                            || String(viejo.rows[0]?.payment_status) === 'paid'
                            || enOrden.rows.length > 0;
                        if (esReempaque && !yaCobrada) {
                            await pool.query(`DELETE FROM packages WHERE id = $1`, [oldMasterId]);
                            console.log(`   🗑️ Caja de reempaque vacía ${trackingViejo} eliminada: su contenido pasó a ${consolidatedTracking}`);
                            continue;
                        }
                        await pool.query(
                            `UPDATE packages
                                SET is_master = FALSE,
                                    total_boxes = 0,
                                    master_id = $2,
                                    assigned_cost_mxn = 0,
                                    saldo_pendiente = 0,
                                    needs_instructions = FALSE,
                                    notes = COALESCE(notes, '') || E'\\n' || '🔀 Absorbido en ' || $3 || ' (todas sus hijas fueron reempacadas)',
                                    updated_at = CURRENT_TIMESTAMP
                              WHERE id = $1`,
                            [oldMasterId, parentId, consolidatedTracking]
                        );
                        console.log(`   🔀 Master viejo ${oldMasterId} absorbido en ${consolidatedTracking} (master_id=${parentId})`);
                    } else {
                        console.log(`   ℹ️ Master viejo ${oldMasterId} conserva ${remainingCount} hija(s); NO se marca como absorbido`);
                    }
                }
            } catch (absorbErr: any) {
                console.warn('[REPACK] No se pudieron marcar masters viejos como absorbidos:', absorbErr?.message);
            }
        }

        // Registrar en historial de cargos (si existe la tabla)
        try {
            await pool.query(`
                INSERT INTO package_charges (
                    package_id, user_id, charge_type, description,
                    amount_usd, exchange_rate, amount_mxn, created_at
                ) VALUES (
                    $1, $2, 'consolidation', 'Servicio de Consolidación/Reempaque + Tarifa caja 40x40x50',
                    $3, $4, $5, CURRENT_TIMESTAMP
                )
            `, [parentId, firstPkg.user_id, totalUsd, exchangeRate, totalMxn]);
        } catch (e) {
            // Tabla puede no existir, continuar
            console.log('Tabla package_charges no existe, omitiendo registro');
        }
        
        // SIN COMMIT - auto-commit ya hizo el trabajo
        console.log(`✅ Operaciones completadas (auto-commit)`);
        
        // Verificar que se guardaron los datos
        const verification = await pool.query('SELECT id, tracking_internal, master_id FROM packages WHERE id = $1 OR master_id = $1', [parentId]);
        console.log(`📋 Verificación post-operación:`, verification.rows);
        
        if (verification.rows.length === 0) {
            console.error('❌ CRITICAL: Los datos NO se guardaron después del COMMIT!');
        }
        
        console.log(`✅ Reempaque completado: ${consolidatedTracking} - ${packages.length} paquetes -> Cliente: ${firstPkg.box_id}`);
        console.log(`   Total a pagar: $${totalMxn.toFixed(2)} MXN ($${totalUsd.toFixed(2)} USD)`);

        // 🔔 Notificar a los usuarios de la sucursal Hidalgo (bodega USA que
        // ejecuta físicamente el reempaque) que hay una nueva solicitud.
        try {
            const hidalgoUsers = await pool.query(
                `SELECT u.id FROM users u
                   JOIN branches b ON b.id = u.branch_id
                  WHERE UPPER(b.code) = 'HGO' AND COALESCE(u.is_active, TRUE) = TRUE`
            );
            if (hidalgoUsers.rows.length > 0) {
                const { createCustomNotification } = await import('./notificationController');
                const notifTitle = '📦 Nueva solicitud de reempaque';
                const notifBody = `${firstPkg.box_id || firstPkg.full_name || 'Cliente'}: ${packages.length} guías por reempacar (${consolidatedTracking}). Guías: ${packages.map(p => p.tracking_internal).join(', ').slice(0, 120)}`;
                const notifData = { screen: 'relabeling', repack_tracking: consolidatedTracking, master_id: parentId, service: 'REPACK' };
                await Promise.all(
                    hidalgoUsers.rows.map((r: any) =>
                        createCustomNotification(r.id, notifTitle, notifBody, 'info', 'package', notifData, '/dashboard')
                            .catch((e: any) => console.warn('[REPACK] notif Hidalgo user', r.id, 'falló:', e?.message))
                    )
                );
                // 🔔 Push (además del in-app).
                try {
                    const { sendPushToUsers } = await import('./pushService');
                    await sendPushToUsers(hidalgoUsers.rows.map((r: any) => Number(r.id)), {
                        title: notifTitle, body: notifBody, data: notifData, notificationType: 'repack_request',
                    });
                } catch (pushErr: any) { console.warn('[REPACK] push falló:', pushErr?.message); }
                console.log(`🔔 [REPACK] Notificación enviada a ${hidalgoUsers.rows.length} usuario(s) de Hidalgo`);
            }
        } catch (notifErr: any) {
            console.warn('[REPACK] No se pudo notificar a Hidalgo:', notifErr?.message);
        }

        res.json({
            success: true,
            message: 'Reempaque solicitado exitosamente',
            repack: {
                consolidatedTracking,
                parentId,
                originalPackages: packages.map(p => p.tracking_internal),
                totalWeight: billedWeight,
                dimensions: `${repackBox.length}x${repackBox.width}x${repackBox.height} cm`,
                costs: {
                    poboxTarifaUsd: precioVentaUsd,
                    poboxTarifaMxn: precioVentaMxn,
                    consolidationUsd: consolidationCostUsd,
                    consolidationMxn: consolidationCostMxn,
                    totalUsd,
                    totalMxn,
                    exchangeRate
                }
            }
        });
        
        // Sin cliente que liberar en auto-commit
        return;
        
    } catch (error: any) {
        // Sin ROLLBACK necesario en auto-commit
        console.error('❌ Error en reempaque:', error);
        res.status(500).json({ 
            error: 'Error al procesar el reempaque',
            details: error.message 
        });
    }
};

/**
 * POST /api/packages/repack/:id/undo — DESHACER un reempaque.
 *
 * No existía. Se podía crear un reempaque pero no revertirlo, y eso dejó un
 * caso abierto ocho días: el cliente S3447 pidió quitar el reempaque
 * US-REPACK-5417 para esperar más mercancía, CEDIS contestó el 9-sep
 * "reempaque deshecho", y en la base las dos guías seguían colgadas del master
 * con status 'reempacado'. Nadie mintió: no había forma de hacerlo. El cliente
 * volvió a escribir "aún no me permite seleccionar individualmente los
 * paquetes" y se terminó saliendo por un descuento manual (TKT-2026-2499,
 * tarea 539).
 *
 * Deshacer es exactamente lo inverso de crear:
 *   · las hijas se sueltan (master_id = NULL) y vuelven a bodega;
 *   · se les devuelve el costo, que al reempacar se pasó al master y se les
 *     puso en cero — se recupera de pobox_service_cost, que no se tocó;
 *   · los masters viejos que quedaron "absorbidos" vuelven a ser masters;
 *   · la fila del reempaque se borra: la creó el reempaque y no la referencia
 *     nadie más.
 *
 * Solo se puede deshacer lo que TODAVÍA está en bodega. Si la caja ya viajó, ya
 * se pagó o ya está en una orden de pago, deshacer sería mentir sobre algo
 * físico: se rechaza diciendo por qué.
 */
/**
 * El deshacer de verdad, sin req/res. Vive aparte para que la ruta HTTP y la
 * herramienta de Cajito corran EXACTAMENTE el mismo código: si Cajito tuviera
 * su propia copia, tarde o temprano una de las dos se quedaría sin un candado.
 *
 * Devuelve { ok } o { ok:false, status, error } para que cada quien lo traduzca
 * a lo suyo — un 409 en HTTP, una frase en el chat.
 */
export const deshacerReempaqueCore = async (
    repackId: number,
    actorId: number | null,
    origen: 'pantalla' | 'cajito' = 'pantalla',
    motivo?: string | null
): Promise<any> => {
    const client = await pool.connect();
    try {
        if (!Number.isFinite(repackId)) return { ok: false, status: 400, error: 'Id de reempaque inválido' };
        const userId = actorId;

        await client.query('BEGIN');
        const m = await client.query(
            `SELECT id, tracking_internal, user_id, status, is_master, consolidation_id,
                    dispatched_at, client_paid, payment_status, pobox_payment_id
               FROM packages WHERE id = $1 FOR UPDATE`, [repackId]);
        const master = m.rows[0];
        if (!master) { await client.query('ROLLBACK'); return { ok: false, status: 404, error: 'No encontré ese reempaque' }; }
        if (!String(master.tracking_internal || '').toUpperCase().startsWith('US-REPACK-')) {
            await client.query('ROLLBACK');
            return { ok: false, status: 400, error: 'Ese paquete no es un reempaque' };
        }

        // ── Lo que ya no se puede deshacer ───────────────────────────────────
        const bloqueos: string[] = [];
        if (master.consolidation_id) bloqueos.push('ya va en un embarque');
        if (master.dispatched_at) bloqueos.push('ya salió de bodega');
        if (['shipped', 'in_transit', 'delivered', 'out_for_delivery'].includes(String(master.status))) {
            bloqueos.push(`ya está ${String(master.status)}`);
        }
        if (master.client_paid === true || String(master.payment_status) === 'paid') bloqueos.push('el cliente ya lo pagó');
        const enOrden = await client.query(
            `SELECT payment_reference FROM pobox_payments
              WHERE status NOT IN ('cancelled','expired') AND package_ids @> to_jsonb($1::int) LIMIT 1`,
            [repackId]);
        if (enOrden.rows.length > 0) bloqueos.push(`está en la orden ${enOrden.rows[0].payment_reference}`);
        if (bloqueos.length > 0) {
            await client.query('ROLLBACK');
            return {
                ok: false, status: 409, motivos: bloqueos,
                error: `No se puede deshacer ${master.tracking_internal}: ${bloqueos.join(' y ')}. ` +
                       `Deshacerlo dejaría el sistema diciendo algo distinto a lo que pasó físicamente.`,
            };
        }

        // ── Las hijas vuelven a ser paquetes sueltos ─────────────────────────
        // El costo se recupera de pobox_service_cost: al reempacar se pasó al
        // master y se les dejó en cero, pero ese campo nunca se tocó.
        const hijas = await client.query(
            `UPDATE packages
                SET master_id = NULL,
                    status = 'received',
                    box_number = 1,
                    total_boxes = 1,
                    needs_instructions = TRUE,
                    assigned_cost_mxn = COALESCE(NULLIF(assigned_cost_mxn, 0), pobox_service_cost, 0),
                    saldo_pendiente  = COALESCE(NULLIF(saldo_pendiente, 0), pobox_service_cost, 0),
                    notes = TRIM(BOTH E'\n' FROM REGEXP_REPLACE(
                              COALESCE(notes, ''), E'\n?📦 Consolidado en [^\n]*', '', 'g')),
                    updated_at = CURRENT_TIMESTAMP
              WHERE master_id = $1 AND COALESCE(total_boxes, 1) > 0
              RETURNING id, tracking_internal, assigned_cost_mxn`,
            [repackId]);

        // ── Los masters viejos que se habían "absorbido" vuelven ─────────────
        const absorbidos = await client.query(
            `SELECT id FROM packages WHERE master_id = $1 AND COALESCE(total_boxes, 1) = 0`, [repackId]);
        for (const a of absorbidos.rows) {
            const n = await client.query(`SELECT COUNT(*)::int AS n FROM packages WHERE master_id = $1`, [a.id]);
            await client.query(
                `UPDATE packages
                    SET master_id = NULL, is_master = TRUE,
                        total_boxes = GREATEST($2::int, 1),
                        needs_instructions = TRUE,
                        notes = TRIM(BOTH E'\n' FROM REGEXP_REPLACE(
                                  COALESCE(notes, ''), E'\n?🔀 Absorbido en [^\n]*', '', 'g')),
                        updated_at = CURRENT_TIMESTAMP
                  WHERE id = $1`, [a.id, n.rows[0]?.n || 1]);
        }

        // Quién lo deshizo y por qué, en la guía. Sin esto, dentro de un mes
        // nadie puede saber si la caja se desarmó por petición del cliente o
        // por error — y menos si lo pidió una persona o se lo pidieron a Cajito.
        try {
            const quien = actorId
                ? (await client.query(`SELECT full_name FROM users WHERE id = $1`, [actorId])).rows[0]?.full_name
                : null;
            const nota = `↩️ Se deshizo ${master.tracking_internal}` +
                (quien ? ` a petición de ${quien}` : '') +
                (origen === 'cajito' ? ' (por Cajito)' : '') +
                (motivo ? `: ${String(motivo).trim().slice(0, 200)}` : '');
            await client.query(
                `UPDATE packages SET notes = TRIM(BOTH E'\n' FROM COALESCE(notes,'') || E'\n' || $2)
                  WHERE id = ANY($1::int[])`,
                [hijas.rows.map((h: any) => h.id), nota]);
        } catch (e: any) { console.warn('[REPACK] no pude anotar el motivo:', e?.message); }

        // ── Se borra la caja de reempaque ────────────────────────────────────
        // La creó el reempaque y ya no la referencia nadie: dejarla viva la
        // convierte en un bulto fantasma en la lista del cliente.
        await client.query(`DELETE FROM packages WHERE id = $1`, [repackId]);
        await client.query('COMMIT');

        console.warn(`[REPACK] ${master.tracking_internal} deshecho por el usuario ${userId} ` +
            `(${origen}): ${hijas.rowCount} guía(s) liberadas, ${absorbidos.rows.length} master(s) restaurado(s).`);
        return {
            ok: true,
            reempaque: master.tracking_internal,
            guias_liberadas: hijas.rows.map((h: any) => h.tracking_internal),
            masters_restaurados: absorbidos.rows.length,
            mensaje: `${master.tracking_internal} deshecho. ${hijas.rowCount} guía(s) volvieron a bodega y ya se pueden seleccionar para un nuevo reempaque.`,
        };
    } catch (e: any) {
        await client.query('ROLLBACK');
        console.error('[REPACK] deshacerReempaque:', e?.message || e);
        return { ok: false, status: 500, error: 'No se pudo deshacer el reempaque', message: e?.message };
    } finally {
        client.release();
    }
};

/** POST /api/packages/repack/:id/undo — el mismo core, envuelto para HTTP. */
export const undoRepack = async (req: Request, res: Response): Promise<void> => {
    const r = await deshacerReempaqueCore(
        parseInt(String(req.params.id), 10),
        (req as any).user?.userId ?? null,
        'pantalla'
    );
    if (r.ok) { res.json(r); return; }
    res.status(r.status || 500).json(r);
};

// El CLIENTE deshace SU PROPIO reempaque desde la app (autoservicio para "me
// equivoque"). Mismas guardas de deshacerReempaqueCore (no se puede si ya salio
// de bodega, esta pagado, en una orden o embarque); aqui ademas se exige que el
// reempaque sea del propio cliente que llama, para que nadie toque el de otro.
export const undoMyRepack = async (req: Request, res: Response): Promise<void> => {
    const userId = (req as any).user?.userId ?? (req as any).user?.id ?? null;
    const repackId = parseInt(String(req.params.id), 10);
    if (!userId) { res.status(401).json({ error: 'No autorizado' }); return; }
    if (!Number.isFinite(repackId)) { res.status(400).json({ error: 'Id de reempaque invalido' }); return; }
    const own = await pool.query(
        `SELECT user_id, tracking_internal FROM packages WHERE id = $1`, [repackId]);
    const row = own.rows[0];
    if (!row || !String(row.tracking_internal || '').toUpperCase().startsWith('US-REPACK-')) {
        res.status(404).json({ error: 'No encontre ese reempaque' }); return;
    }
    if (Number(row.user_id) !== Number(userId)) {
        res.status(403).json({ error: 'Ese reempaque no es tuyo' }); return;
    }
    const motivo = typeof req.body?.motivo === 'string' ? req.body.motivo : null;
    const r = await deshacerReempaqueCore(repackId, userId, 'pantalla', motivo);
    if (r.ok) { res.json(r); return; }
    res.status(r.status || 500).json(r);
};


// ============================================
// ENDPOINT: OBTENER PAQUETES LISTOS PARA SALIDA (PO BOX USA)
// ============================================
// ============================================
// TAREA 1189: toggle "enviar cajas PO Box sin instrucciones"
// bloquear = false (default) -> la caja viaja y espera el destino en MTY
// bloquear = true            -> exige instrucciones antes de salir (reempaque/pickup)
// El flag vive en users.bloquear_envio_sin_instrucciones y lo pueden mover
// el propio cliente o su asesor (último que escribe gana; se guarda quién/cuándo).
// ============================================
export const getClientEnvioSinInstrucciones = async (req: Request, res: Response): Promise<void> => {
    try {
        const userId = (req as any).user?.userId || (req as any).user?.id;
        if (!userId) { res.status(401).json({ error: 'No autorizado' }); return; }
        const r = await pool.query(
            `SELECT COALESCE(bloquear_envio_sin_instrucciones, FALSE) AS bloquear FROM users WHERE id = $1`,
            [userId]
        );
        res.json({ bloquear: r.rows[0]?.bloquear === true });
    } catch (error: any) {
        console.error('❌ getClientEnvioSinInstrucciones:', error?.message);
        res.status(500).json({ error: error.message });
    }
};

export const setClientEnvioSinInstrucciones = async (req: Request, res: Response): Promise<void> => {
    try {
        const userId = (req as any).user?.userId || (req as any).user?.id;
        if (!userId) { res.status(401).json({ error: 'No autorizado' }); return; }
        const bloquear = req.body?.bloquear === true || req.body?.bloquear === 'true';
        await pool.query(
            `UPDATE users SET bloquear_envio_sin_instrucciones = $1,
                              bloqueo_envio_set_by = $2, bloqueo_envio_set_at = NOW()
              WHERE id = $3`,
            [bloquear, userId, userId]
        );
        res.json({ success: true, bloquear });
    } catch (error: any) {
        console.error('❌ setClientEnvioSinInstrucciones:', error?.message);
        res.status(500).json({ error: error.message });
    }
};

export const setClientEnvioSinInstruccionesByAdvisor = async (req: Request, res: Response): Promise<void> => {
    try {
        const advisorId = (req as any).user?.userId || (req as any).user?.id;
        const role = String((req as any).user?.role || '');
        const clientId = parseInt(String(req.params.clientId), 10);
        if (!advisorId) { res.status(401).json({ error: 'No autorizado' }); return; }
        if (!clientId) { res.status(400).json({ error: 'clientId inválido' }); return; }
        const bloquear = req.body?.bloquear === true || req.body?.bloquear === 'true';

        // Solo el asesor dueño del cliente (o dirección/admin/super_admin) puede cambiarlo.
        const isPrivileged = ['admin', 'super_admin', 'director'].includes(role);
        if (!isPrivileged) {
            const own = await pool.query(
                `SELECT 1 FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2)`,
                [clientId, advisorId]
            );
            if (own.rows.length === 0) { res.status(403).json({ error: 'Ese cliente no es de tu cartera' }); return; }
        }

        await pool.query(
            `UPDATE users SET bloquear_envio_sin_instrucciones = $1,
                              bloqueo_envio_set_by = $2, bloqueo_envio_set_at = NOW()
              WHERE id = $3`,
            [bloquear, advisorId, clientId]
        );
        res.json({ success: true, clientId, bloquear });
    } catch (error: any) {
        console.error('❌ setClientEnvioSinInstruccionesByAdvisor:', error?.message);
        res.status(500).json({ error: error.message });
    }
};

export const getOutboundReadyPackages = async (req: Request, res: Response): Promise<void> => {
    try {
        // 🚚 Esta cola es de PO Box: las cajas estan fisicamente en Hidalgo TX
        // y aterrizan en CEDIS MTY. La pregunta llegaba con `_req` —sin mirar
        // quien entraba— asi que los 8 mostradores del pais veian las mismas
        // cajas, y el de CDMX tenia enfrente el boton para armarles la salida.
        // Las cajas no traen sucursal mientras estan en la bodega de origen,
        // por eso el filtro va por la sucursal de quien pregunta.
        const carril = await carrilDe(pool, req);
        if (!carril.usa) {
            res.json({
                packages: [],
                require_instructions_to_load_pobox: false,
                fuera_de_carril: true,
                motivo: FUERA_DE_CARRIL,
            });
            return;
        }
        // Kill-switch global (system_configurations.require_instructions_to_load_pobox):
        // si está PRENDIDO, TODOS los clientes requieren instrucciones para que la caja
        // aparezca en Control de Salidas (comportamiento viejo, anterior a la tarea 1189).
        // Si está apagado, manda la preferencia por cliente (abajo).
        let killSwitch = false;
        try {
            const cfg = await pool.query(
                `SELECT config_value FROM system_configurations
                 WHERE config_key = 'require_instructions_to_load_pobox' AND is_active = TRUE LIMIT 1`
            );
            killSwitch = cfg.rows[0]?.config_value?.enabled === true;
        } catch { /* tabla puede no existir aún */ }

        // Paquetes US en bodega listos para salir:
        // LÓGICA:
        // 1. REPACK (tracking contiene 'REPACK'): Mostrar la master (es un contenedor de cajas)
        // 2. Hijas de REPACK: NO mostrar (ya están dentro del contenedor)
        // 3. Guías master normales con hijas: NO mostrar (mostrar sus hijas en su lugar)
        // 4. Guías hijas de master normal (-01, -02, etc): Mostrar (son las que se escanean)
        // 5. Guías individuales sin hijas: Mostrar como están
        // 6. Instrucciones (tarea 1189): por DEFAULT las cajas PO Box pueden salir SIN
        //    instrucciones —la caja viaja y espera el destino en CEDIS MTY—. Se exige
        //    instrucciones para que aparezca en Control de Salidas SOLO si:
        //      - el kill-switch global está prendido ($1 = TRUE), o
        //      - la caja no tiene dueño conocido (u.id IS NULL: no sabemos su preferencia), o
        //      - el cliente/asesor marcó el bloqueo (users.bloquear_envio_sin_instrucciones).
        //    En esos casos la caja se oculta hasta tener instrucciones/dirección asignada.
        const instructionsFilter = `AND (
                ( $1::boolean = FALSE
                  AND u.id IS NOT NULL
                  AND COALESCE(u.bloquear_envio_sin_instrucciones, FALSE) = FALSE )
                OR COALESCE(p.needs_instructions, TRUE) = FALSE
                OR p.instructions_assigned_at IS NOT NULL
                OR p.delivery_address_id IS NOT NULL
                OR p.assigned_address_id IS NOT NULL
              )`;

        const result = await pool.query(`
            SELECT 
                p.id,
                p.tracking_internal,
                p.tracking_provider,
                p.description,
                p.weight,
                p.status,
                p.total_boxes,
                p.is_master,
                p.master_id,
                p.pkg_length,
                p.pkg_width,
                p.pkg_height,
                p.needs_instructions,
                p.instructions_assigned_at,
                p.delivery_address_id,
                p.assigned_address_id,
                -- Desde cuándo puede salir. La regla es tener instrucciones; el
                -- pago NO interviene y por eso no se manda: verlo en esta
                -- pantalla solo invita a no enviar algo que sí se debe enviar.
                p.received_at,
                COALESCE(u.box_id, lc.box_id, p.box_id) as box_id,
                COALESCE(u.full_name, lc.full_name) as client_name
            FROM packages p
            LEFT JOIN users u ON p.user_id = u.id
            LEFT JOIN legacy_clients lc ON lc.box_id = p.box_id
            LEFT JOIN packages master ON p.master_id = master.id
            WHERE p.tracking_internal LIKE 'US-%'
              AND p.status IN ('received', 'reempacado')
              ${instructionsFilter}
              AND (
                -- REPACK: siempre mostrar (son contenedores), salvo los que se
                -- quedaron VACÍOS: esa caja ya no tiene nada que despachar y
                -- confundía a CEDIS con dos pendientes iguales (tarea 576).
                (p.tracking_internal LIKE 'US-REPACK-%' AND COALESCE(p.total_boxes, 1) > 0)
                OR
                -- Paquetes hijos de master normal (NO REPACK): mostrar
                (p.master_id IS NOT NULL AND master.tracking_internal NOT LIKE 'US-REPACK-%')
                OR
                -- Paquetes individuales sin hijas: mostrar
                (p.is_master = FALSE AND p.master_id IS NULL)
                OR
                -- Masters sin hijas (total_boxes = 1 o NULL): mostrar
                (p.is_master = TRUE AND COALESCE(p.total_boxes, 1) <= 1 AND p.tracking_internal NOT LIKE 'US-REPACK-%')
              )
            -- Primero lo que lleva MÁS TIEMPO pudiendo salir. La regla para
            -- enviar es tener instrucciones —el pago no interviene—, así que lo
            -- que manda es desde cuándo las tiene. Ordenar por fecha de llegada,
            -- como antes, escondía abajo justo lo que más urgía.
            ORDER BY COALESCE(p.instructions_assigned_at, p.received_at, p.created_at) ASC
        `, [killSwitch]);

        res.json({ packages: result.rows, require_instructions_to_load_pobox: killSwitch });
    } catch (error: any) {
        console.error('❌ Error obteniendo paquetes para salida:', error);
        res.status(500).json({ error: 'Error al obtener paquetes', details: error.message });
    }
};

// ============================================
// ENDPOINT: CREAR SALIDA (CONSOLIDACIÓN DE PAQUETES US)
// ============================================
export const createOutboundConsolidation = async (req: Request, res: Response): Promise<void> => {
    try {
        const { packageIds, totalWeight, supplierId } = req.body;
        const operatorId = (req as any).user?.userId || (req as any).userId;
        
        if (!packageIds || !Array.isArray(packageIds) || packageIds.length === 0) {
            res.status(400).json({ error: 'Se requiere al menos un paquete' });
            return;
        }
        
        if (!supplierId) {
            res.status(400).json({ error: 'Se requiere seleccionar un proveedor de salida' });
            return;
        }
        
        console.log(`📦 [OUTBOUND] Creando salida con ${packageIds.length} paquetes - Proveedor: ${supplierId} - Operador: ${operatorId}`);
        
        // Generar número de consolidación
        const timestamp = Date.now().toString(36).toUpperCase();
        const random = Math.random().toString(36).substring(2, 6).toUpperCase();
        const consolidationNumber = `OUT-${timestamp}-${random}`;
        
        // Crear la consolidación con referencia al proveedor.
        // La consolidación nace YA despachada (las cajas salieron físicamente
        // en este escaneo), por eso dispatched_at = NOW(). Sin este valor el
        // historial queda con la guía como "en tránsito" desde la creación y
        // la recepción en MTY aparece "1 minuto" después de inventarla, lo
        // cual confunde a operaciones.
        const consolidationResult = await pool.query(`
            INSERT INTO consolidations (
                status,
                total_weight,
                dispatched_at,
                created_at,
                updated_at
            ) VALUES (
                'in_transit',
                $1,
                NOW(),
                NOW(),
                NOW()
            )
            RETURNING id
        `, [totalWeight || 0]);
        
        const consolidationId = consolidationResult.rows[0].id;
        
        // Actualizar paquetes con el consolidation_id, supplier_id y estado in_transit
        await pool.query(`
            UPDATE packages 
            SET 
                consolidation_id = $1,
                supplier_id = $2,
                status = 'in_transit',
                dispatched_at = NOW(),
                updated_at = NOW()
            WHERE id = ANY($3)
        `, [consolidationId, supplierId, packageIds]);

        // Propagar a los MASTERS de los paquetes escaneados:
        // Si una hija fue puesta en in_transit, su master debe quedar también in_transit
        // (porque la lista de Operaciones muestra masters; si no, se ven como "Recibido CEDIS HIDALGO TX").
        // Solo subimos el master cuando TODAS sus hijas están en in_transit (o ya despachadas).
        try {
            const masterRes = await pool.query(
                `SELECT DISTINCT m.id
                   FROM packages c
                   JOIN packages m ON m.id = c.master_id
                  WHERE c.id = ANY($1::int[])
                    AND c.master_id IS NOT NULL
                    AND m.is_master = TRUE`,
                [packageIds]
            );
            const masterIds: number[] = masterRes.rows.map((r: any) => r.id);
            if (masterIds.length > 0) {
                await pool.query(
                    `UPDATE packages m
                        SET status = 'in_transit',
                            consolidation_id = COALESCE(m.consolidation_id, $2::int),
                            supplier_id = COALESCE(m.supplier_id, $3::int),
                            dispatched_at = COALESCE(m.dispatched_at, NOW()),
                            updated_at = NOW()
                      WHERE m.id = ANY($1::int[])
                        AND NOT EXISTS (
                            SELECT 1 FROM packages c2
                             WHERE c2.master_id = m.id
                               AND c2.status::text NOT IN ('in_transit', 'received_mty')
                        )`,
                    [masterIds, consolidationId, supplierId]
                );
                console.log(`✅ [OUTBOUND] Propagado a ${masterIds.length} master(s) → in_transit`);
            }
        } catch (e: any) {
            console.warn('[OUTBOUND] propagación a master falló (no bloqueante):', e?.message);
        }
        
        // Obtener los trackings actualizados
        const packagesResult = await pool.query(`
            SELECT tracking_internal, weight, description
            FROM packages
            WHERE id = ANY($1)
        `, [packageIds]);
        
        // Obtener nombre del proveedor
        const supplierResult = await pool.query('SELECT name FROM suppliers WHERE id = $1', [supplierId]);
        const supplierName = supplierResult.rows[0]?.name || 'Proveedor';
        
        console.log(`✅ [OUTBOUND] Consolidación #${consolidationId} creada - ${packageIds.length} paquetes asignados a ${supplierName} (en_transito)`);
        
        res.json({
            success: true,
            consolidationId,
            consolidationNumber,
            supplierId,
            supplierName,
            packageCount: packageIds.length,
            totalWeight,
            packages: packagesResult.rows
        });
        
    } catch (error: any) {
        console.error('❌ Error creando salida:', error);
        res.status(500).json({ 
            error: 'Error al crear la consolidación',
            details: error.message
        });
    }
};

// ============================================
// ENDPOINT: OBTENER INSTRUCCIONES DE REEMPAQUE PENDIENTES
// ============================================
export const getRepackInstructions = async (_req: Request, res: Response): Promise<void> => {
    try {
        // Obtener paquetes master de reempaque pendientes (solo received, no received_china)
        const result = await pool.query(`
            SELECT 
                p.id,
                p.tracking_internal,
                p.tracking_provider,
                p.description,
                p.weight,
                p.status,
                p.pkg_length,
                p.pkg_width,
                p.pkg_height,
                p.created_at,
                p.is_master,
                u.box_id,
                u.full_name as client_name
            FROM packages p
            JOIN users u ON p.user_id = u.id
            WHERE p.tracking_internal LIKE 'US-REPACK-%'
              AND p.status = 'received'
              -- Sin las cajas vacías: una caja de reempaque sin contenido no es
              -- mercancía pendiente y aparecía como un segundo pendiente del
              -- mismo cliente, duplicando el peso del panel (tarea 576).
              AND COALESCE(p.total_boxes, 1) > 0
            ORDER BY p.created_at DESC
        `);
        
        // Para cada paquete master, obtener los paquetes hijos
        const instructionsWithChildren = await Promise.all(result.rows.map(async (row) => {
            // Buscar paquetes hijos vinculados a este master
            const childrenResult = await pool.query(`
                SELECT id, tracking_internal, weight, description, status
                FROM packages
                WHERE master_id = $1
                ORDER BY tracking_internal
            `, [row.id]);
            
            return {
                ...row,
                repack_tracking: row.tracking_internal,
                child_packages: childrenResult.rows,
                child_trackings: childrenResult.rows.map((c: { tracking_internal: string }) => c.tracking_internal).join(', ')
            };
        }));
        
        res.json({ instructions: instructionsWithChildren });
    } catch (error: any) {
        console.error('❌ Error obteniendo instrucciones de reempaque:', error);
        res.status(500).json({ error: 'Error al obtener instrucciones', details: error.message });
    }
};

// ============================================================
// BULK ASSIGN DELIVERY WITH DOCUMENT UPLOADS
// ============================================================

const deliveryUploadsDir = path.join(__dirname, '..', 'uploads', 'delivery');
try {
  if (!fs.existsSync(deliveryUploadsDir)) {
    fs.mkdirSync(deliveryUploadsDir, { recursive: true });
  }
} catch (e) {
  console.warn('⚠️ No se pudo crear directorio de uploads delivery:', e);
}

// Usar memoryStorage para subir a S3 (persistente entre redeploys)
const deliveryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowedTypes = /jpeg|jpg|png|gif|webp|pdf/;
    const extOk = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mimeOk = /image\/|application\/pdf/.test(file.mimetype);
    cb(null, extOk || mimeOk);
  }
}).fields([
  { name: 'factura', maxCount: 15 },
  { name: 'constancia', maxCount: 1 },
  { name: 'guiaExterna', maxCount: 15 },
]);

export const uploadDeliveryDocs = (req: Request, res: Response, next: Function) => {
  deliveryUpload(req, res, async (err: any) => {
    if (err) {
      console.warn('⚠️ Error multer delivery (continuando sin archivos):', err.message || err);
      return next();
    }
    // Subir cada archivo a S3 y guardar la URL en file.location.
    // TODO el procesamiento va en un try/catch: si algo aquí lanza (merge de un
    // PDF ilegible, o S3 y el disco caídos a la vez —el fallback hace un
    // writeFileSync sin red—) la promesa de este callback async se rechaza SIN
    // llamar next(). El request se queda colgado, sin respuesta, y el cliente
    // ve "Error al guardar instrucciones de entrega" tras el timeout sin que
    // nada se haya guardado (TKT-2026-4060). Ante un fallo se sigue sin los
    // archivos; la petición NUNCA se deja sin cerrar.
    try {
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    if (files) {
      // Factura y guía externa: si vienen varios archivos (fotos/PDFs), unirlos
      // en un solo PDF antes de subir (igual que las guías nacionales).
      for (const field of ['factura', 'guiaExterna']) {
        const arr = files[field];
        if (arr && arr.length > 1) {
          const mergedBuf = await mergeUploadedFilesToPdf(
            arr.map((f: any) => ({ buffer: f.buffer, mimetype: f.mimetype, originalname: f.originalname }))
          );
          if (mergedBuf) {
            files[field] = [{ buffer: mergedBuf, mimetype: 'application/pdf', originalname: `${field}.pdf` } as any];
          }
        }
      }
      const { uploadToS3 } = await import('./s3Service');
      const baseUrl = process.env.BASE_URL || 'https://api.entregax.app';
      for (const [_field, fileArr] of Object.entries(files)) {
        for (const file of fileArr as any[]) {
          try {
            const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
            const filename = `delivery-${uniqueSuffix}${path.extname(file.originalname)}`;
            const s3Key = `uploads/delivery/${filename}`;
            const s3Url = await uploadToS3(file.buffer, s3Key, file.mimetype);
            file.location = s3Url;   // URL S3 permanente
            file.filename = filename; // conservar por compatibilidad
          } catch (s3Err: any) {
            // Fallback: guardar en disco si S3 falla
            console.warn('⚠️ S3 upload falló, usando disco como fallback:', s3Err?.message);
            const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
            const filename = `delivery-${uniqueSuffix}${path.extname(file.originalname)}`;
            const filePath = path.join(deliveryUploadsDir, filename);
            fs.writeFileSync(filePath, file.buffer);
            file.location = `${baseUrl}/uploads/delivery/${filename}`;
            file.filename = filename;
          }
        }
      }
    }
    } catch (procErr: any) {
      console.warn('⚠️ Error procesando documentos de entrega (continuando sin ellos):', procErr?.message || procErr);
    }
    next();
  });
};

export const bulkAssignDelivery = async (req: Request, res: Response): Promise<any> => {
  try {
    const userId = (req as any).user.userId;
    const userRole = String((req as any).user.role || '').toLowerCase();
    // Mismo arreglo que en assignDeliveryInstructions: el asesor opera a nombre
    // de su cliente y no estaba en la lista, asi que su UPDATE no tocaba nada
    // (tarea 1113). Ver puedeInstruirPorOtro.
    const isAdmin = ['admin', 'superadmin', 'super_admin', 'ops_mx', 'ops_usa', 'ops_usa_pobox'].includes(userRole)
        || puedeInstruirPorOtro(userRole);
    const {
      packageIds,
      addressId,
      carrierService,
      notes,
      // Aquí venía `applyToFullShipment`. La pantalla lo mandaba, este endpoint
      // lo recibía y NUNCA lo leía: el modal decía "aplicar a todo el embarque"
      // y cotizaba "× N cajas", pero el servidor solo tocaba los ids que le
      // llegaban. Lo que de verdad define el alcance es `packageIds`, y desde
      // la tarea 702 la pantalla manda el embarque aéreo completo. Se quita
      // para que nadie vuelva a creer que el backend obedece esa bandera.
      totalBoxes,
      isCollect,
      wantsFacturaPaqueteria,
      saveConstancia: saveConstanciaFlag,
      ocurreZip,
    } = req.body;

    // Parse packageIds (might be string from FormData)
    const pkgIds: number[] = typeof packageIds === 'string' ? JSON.parse(packageIds) : packageIds;
    const addrId = parseInt(addressId, 10);
    const nationalDeliveryZip: string | null = ocurreZip ? String(ocurreZip).trim() : null;
    const isCollectBool = isCollect === 'true' || isCollect === true;

    // ✈️ Misma regla que en assignDeliveryInstructions: el aéreo China no sale
    // por cobrar porque esa entrega ya va incluida en el flete aéreo. Este es el
    // camino del portal web, que nunca tuvo la guardia (porCobrarAereo.ts).
    //
    // Se busca en `packages` primero, que es la misma precedencia con la que
    // este endpoint resuelve al dueño más abajo (packages → maritime_orders →
    // dhl_shipments): si un id se resuelve como paquete para asignar, también
    // se resuelve como paquete para revisar su servicio.
    if (isCollectBool && Array.isArray(pkgIds) && pkgIds.length > 0) {
      try {
        const svcR = await pool.query(
          `SELECT DISTINCT service_type FROM packages WHERE id = ANY($1::int[])`, [pkgIds]);
        if (svcR.rows.some((r: any) => esAereoChina(r.service_type))) {
          console.warn(`[Bulk Assign Delivery] por cobrar rechazado en aéreo: ${pkgIds.join(',')}`);
          return res.status(400).json({ success: false, error: MOTIVO_SIN_POR_COBRAR });
        }
      } catch (e: any) {
        console.warn('[Bulk Assign Delivery] no pude revisar el servicio:', e?.message);
      }
    }

    // El pick up llega con distintos nombres según el panel: 'pickup',
    // 'pickup_hidalgo', 'Pick Up Hidalgo TX'. Se reconocen todos.
    const _ckBulk = String(carrierService || '').toLowerCase().replace(/[\s-]+/g, '_');
    const esPickupBulk = _ckBulk === 'pickup' || _ckBulk === 'pick_up'
      || _ckBulk.startsWith('pickup_') || _ckBulk.startsWith('pick_up_');
    const tcPoboxVigente = async (): Promise<number> => {
      const r = await pool.query(
        "SELECT tipo_cambio_final FROM exchange_rate_config WHERE servicio = 'pobox_usa' AND estado = TRUE LIMIT 1");
      return parseFloat(r.rows[0]?.tipo_cambio_final) || 18.00;
    };
    const wantsFacturaBool = wantsFacturaPaqueteria === 'true' || wantsFacturaPaqueteria === true;
    const saveConstanciaBool = saveConstanciaFlag === 'true' || saveConstanciaFlag === true;
    const carrierCostMxn = parseFloat(req.body.carrierCost) || 0;
    // 🎯 Precio por caja: el frontend lo envía explícitamente. Si no llega (callers
    // legacy), lo derivamos del total dividiendo entre el total de cajas reportado.
    const totalBoxesReq = parseInt(req.body.totalBoxes, 10) || 0;
    const carrierCostPerBox = (() => {
      const v = parseFloat(req.body.carrierCostPerBox);
      if (isFinite(v) && v >= 0) return v;
      if (totalBoxesReq > 0) return carrierCostMxn / totalBoxesReq;
      return 0;
    })();
    // Paquete Express de PAGA: su tarifa sale de la API, no del catalogo, asi
    // que si la pantalla no manda el flete nadie lo pone y la guia se guarda en
    // cero. Se cotiza mas abajo, guia por guia (tarea 1113).
    const _pqtxNorm = String(carrierService || '').toLowerCase().replace(/[\s_]+/g, '');
    const esPqtxDePaga = !isCollectBool
      && (_pqtxNorm === 'paqueteexpress' || _pqtxNorm === 'paquetexpress' || _pqtxNorm === 'pqtx');

    console.log(`📦 [Bulk Assign Delivery] User ${userId}: ${pkgIds.length} packages, carrier=${carrierService}, isCollect=${isCollectBool}`);

    // Get uploaded files
    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    const baseUrl = `${req.protocol}://${req.get('host')}`;

    // Build document URLs — usar S3 URL (file.location) si disponible, sino construir desde filename
    const fileUrl = (f: any) => (f as any).location || `${baseUrl}/uploads/delivery/${f.filename}`;
    const facturaUrl = files?.factura?.[0] ? fileUrl(files.factura[0]) : null;
    const constanciaUrl = files?.constancia?.[0] ? fileUrl(files.constancia[0]) : null;
    // Puede haber hasta 15 guías externas
    const guiasExternas: { url: string; name: string }[] = (files?.guiaExterna || []).map(f => ({
      url: fileUrl(f),
      name: f.originalname || 'guia',
    }));
    const guiaExternaUrl = guiasExternas[0]?.url || null;

    // 🚚 Última milla de DHL: se precotiza AQUÍ, antes de abrir la transacción.
    //
    // Cuando la pantalla no alcanza a cotizar Paquete Express no manda ningún
    // campo de costo, y la rama de DHL guardaba la guía con flete $0.00 sin
    // avisar. Las 4 guías de S105 debían llevar $574 por caja y una se despachó
    // así (tarea 640 / TKT-2026-2811). Los otros dos caminos que asignan
    // instrucciones —assignDeliveryInstructions y el panel del asesor— ya
    // cotizaban en el servidor; este era el único sin la red.
    //
    // Un cero explícito NO se toca: es una decisión (por cobrar, o aéreo China,
    // donde la última milla va incluida en el flete aéreo y el frontend manda
    // '0' a propósito). Solo se cotiza cuando el campo no viene.
    //
    // Va antes del BEGIN porque cotizar tarda: Paquete Express se prueba a
    // domicilio, luego Ocurre en el CP exacto y luego en hasta diez CPs
    // cercanos. Una transacción abierta esperando una API externa bloquea filas
    // varios segundos sin necesidad.
    const fleteDhlPorGuia = new Map<number, number>();
    if (addrId && Array.isArray(pkgIds) && pkgIds.length > 0 && !isCollectBool) {
      const carrierNormBulk = String(carrierService || '').toLowerCase().replace(/[\s_]+/g, '');
      const esPqtxDePaga = carrierNormBulk === 'paqueteexpress'
        || carrierNormBulk === 'paquetexpress' || carrierNormBulk === 'pqtx';
      const llegoPrecio = req.body.carrierCost !== undefined
        || req.body.carrierCostPerBox !== undefined;
      if (esPqtxDePaga && !llegoPrecio) {
        try {
          const pend = await pool.query(
            `SELECT d.id,
                    COALESCE(d.weight_kg, 1)  AS peso,
                    COALESCE(d.length_cm, 30) AS l,
                    COALESCE(d.width_cm, 30)  AS w,
                    COALESCE(d.height_cm, 30) AS h,
                    (SELECT zip_code FROM addresses WHERE id = $2) AS zip
               FROM dhl_shipments d
              WHERE d.id = ANY($1::int[])`,
            [pkgIds, addrId]
          );
          const { quotePqtxClientPrice } = require('./paqueteExpressController');
          // Guías idénticas al mismo CP cotizan una sola vez: las 3 de S105
          // miden y pesan lo mismo, no hay razón para preguntar tres veces.
          const yaCotizado = new Map<string, number>();
          for (const d of pend.rows) {
            const peso = Math.max(0.5, Number(d.peso) || 1);
            const l = Number(d.l) || 30, w = Number(d.w) || 30, h = Number(d.h) || 30;
            const llave = `${d.zip}|${peso}|${l}x${w}x${h}`;
            let perBox = yaCotizado.get(llave);
            if (perBox === undefined) {
              perBox = 400; // respaldo, el mismo que usan los otros dos caminos
              if (d.zip) {
                try {
                  const q = await quotePqtxClientPrice({
                    destZipCode: String(d.zip), packageCount: 1,
                    weight: peso, length: l, width: w, height: h,
                    // Un envío DHL no guarda sucursal: el origen es el de quien
                    // asigna. No se puede buscar el id en `packages`, se pisan.
                    userId: (req as any).user?.userId || (req as any).user?.id || null,
                  });
                  if (q && q.available && Number(q.pricePerBox) > 0) perBox = Number(q.pricePerBox);
                } catch (qErr: any) {
                  console.warn(`[Última milla PQTX/DHL] no se pudo cotizar la guía ${d.id}, queda $${perBox}/caja:`, qErr?.message);
                }
              }
              yaCotizado.set(llave, perBox);
            }
            fleteDhlPorGuia.set(Number(d.id), +perBox.toFixed(2));
            console.log(`🚚 [Última milla PQTX/DHL] guía ${d.id} → $${perBox}/caja (la pantalla no mandó precio)`);
          }
        } catch (e: any) {
          // Nunca romper la asignación por no poder precotizar.
          console.warn('[Última milla PQTX/DHL] precotización omitida:', e?.message);
        }
      }
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Verify address belongs to user
      if (addrId) {
        const addrCheck = await client.query(
          isAdmin
            ? 'SELECT id FROM addresses WHERE id = $1'
            : 'SELECT id FROM addresses WHERE id = $1 AND user_id = $2',
          isAdmin ? [addrId] : [addrId, userId]
        );
        if (addrCheck.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(400).json({ success: false, error: 'Dirección no válida' });
        }
      }

      // Update all selected packages
      let updatedCount = 0;
      // ✈️ Embarques de Aéreo China ya propagados en esta llamada. La pantalla
      // puede mandar UNA caja (el chip "Asignar Instrucciones" del master
      // virtual) o las 78 (la palomita), y en el segundo caso no tiene caso
      // repartir el embarque completo una vez por caja.
      const embarquesAereosPropagados = new Set<string>();
      // Para no contar dos veces: si la pantalla ya mandó las 78 cajas, el
      // propio ciclo las cuenta y la propagación no debe volver a sumarlas.
      const idsRecibidos = new Set<number>(pkgIds.map(Number));
      for (const pkgId of pkgIds) {
        // Resolver owner real del paquete: admins pueden operar en nombre de cualquier cliente.
        let resolvedOwner: number | null = null;
        if (isAdmin) {
          const pkgOwner = await client.query(`SELECT user_id FROM packages WHERE id = $1 LIMIT 1`, [pkgId]);
          resolvedOwner = pkgOwner.rows[0]?.user_id ?? null;
          if (resolvedOwner == null) {
            const moOwner = await client.query(`SELECT user_id FROM maritime_orders WHERE id = $1 LIMIT 1`, [pkgId]);
            resolvedOwner = moOwner.rows[0]?.user_id ?? null;
          }
          if (resolvedOwner == null) {
            const dhlOwner = await client.query(`SELECT user_id FROM dhl_shipments WHERE id = $1 LIMIT 1`, [pkgId]);
            resolvedOwner = dhlOwner.rows[0]?.user_id ?? null;
          }
        }
        const ownerId: number = resolvedOwner ?? userId;

        // Pre-fetch para calcular costo proporcional por cajas y recalcular saldo
        const preRes = await client.query(
          `SELECT id, total_boxes, pobox_venta_usd, gex_total_cost,
                  registered_exchange_rate, monto_pagado
           FROM packages WHERE id = $1 AND user_id = $2`,
          [pkgId, ownerId]
        );
        const pre = preRes.rows[0];
        const pkgBoxes = pre ? Math.max(1, parseInt(pre.total_boxes, 10) || 1) : 1;
        let pkgShippingCost = +(carrierCostPerBox * pkgBoxes).toFixed(2);
        // Una paqueteria de paga no puede quedarse sin flete: es lo que hace el
        // otro camino de asignacion desde siempre (tarea 1113).
        if (esPqtxDePaga && !(pkgShippingCost > 0)) {
          pkgShippingCost = await fleteDePqtxDeLaGuia(client, Number(pkgId), addrId, pkgBoxes, ownerId);
          console.log(`🚚 [Bulk Assign] guia ${pkgId}: la pantalla no mando flete, cotizado en $${pkgShippingCost}`);
        }
        // 🇲🇽 PO Box metro MTY (tarea 1236): el carrier local gratis ("local" /
        // "EntregaX Local MTY") es la ENTREGA LOCAL de una guía PO Box y cobra como
        // entregax_pobox ($99/caja, gratis desde 3). La pantalla manda "local"
        // (gratis en otros servicios); aquí se reclasifica para cobrar, igual que el
        // otro camino de asignación y fleteLocalDeLaOrden. El Kit (USK-) va gratis.
        // Sin esto, la asignación en lote dejaba el flete local en $0 (tarea 1236).
        const carrierNormLocal = String(carrierService || '').toLowerCase().replace(/[\s_]+/g, '');
        const esLocalGratisMtyBulk = carrierNormLocal === 'local' || carrierNormLocal === 'entregaxlocalmty';
        if (esLocalGratisMtyBulk && !isCollectBool && !(pkgShippingCost > 0)) {
          try {
            const meta = await client.query(`SELECT service_type::text AS svc, tracking_internal FROM packages WHERE id = $1`, [pkgId]);
            const svc = String(meta.rows[0]?.svc || '').toUpperCase();
            const trk = String(meta.rows[0]?.tracking_internal || '').toUpperCase();
            if (svc === 'POBOX_USA' && !trk.startsWith('USK-')) {
              const cfg = await client.query(`SELECT price_per_package, free_from_qty FROM carrier_service_options WHERE carrier_key = 'entregax_pobox' AND is_active = true LIMIT 1`);
              const per = Number(cfg.rows[0]?.price_per_package) || 99;
              const free = Number(cfg.rows[0]?.free_from_qty) || 3;
              pkgShippingCost = pkgBoxes >= free ? 0 : +(per * pkgBoxes).toFixed(2);
              console.log(`💰 [Bulk Assign] guia ${pkgId}: entrega local PO Box MTY ${pkgBoxes} caja(s) → $${pkgShippingCost}`);
            }
          } catch (e: any) { console.warn('[Bulk Assign] no pude reclasificar flete local MTY:', e?.message); }
        }
        const ventaUsd = pre ? (parseFloat(pre.pobox_venta_usd) || 0) : 0;
        const tc = pre ? (parseFloat(pre.registered_exchange_rate) || 0) : 0;
        const gex = pre ? (parseFloat(pre.gex_total_cost) || 0) : 0;
        const pagado = pre ? (parseFloat(pre.monto_pagado) || 0) : 0;
        const ventaMxn = ventaUsd * tc;
        let newTotal = +(ventaMxn + gex + pkgShippingCost).toFixed(2);

        // 🏪 PICK UP: la caja se recoge en el mostrador de Hidalgo y NUNCA viaja,
        // así que el flete PO Box no existe: solo se cobra la maniobra de $3 USD
        // por caja. La regla ya vivía en el panel del cliente y en el del asesor,
        // pero NO aquí, y esta es la ruta que usa la asignación en lote: por eso
        // la US-9560882657 volvía a $9,101.13 —los $9,098.13 de flete más los $3—
        // cada vez que se le reasignaban instrucciones (tarea 291).
        if (esPickupBulk) {
          const tcPickup = tc > 0 ? tc : await tcPoboxVigente();
          pkgShippingCost = +(3 * pkgBoxes * tcPickup).toFixed(2);
          newTotal = pkgShippingCost;
        }
        const newSaldo = Math.max(0, +(newTotal - pagado).toFixed(2));

        const result = await client.query(`
          UPDATE packages
          SET assigned_address_id = $1,
              carrier = $2,
              national_carrier = $2,
              national_shipping_cost = $9,
              assigned_cost_mxn = CASE WHEN $10::numeric > 0 THEN $10 ELSE assigned_cost_mxn END,
              saldo_pendiente = CASE WHEN $10::numeric > 0 THEN $11 ELSE saldo_pendiente END,
              notes = COALESCE($3, notes),
              needs_instructions = false,
              is_collect = $4,
              collect_carrier = $5,
              wants_factura_paqueteria = $6,
              national_delivery_zip = $12,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $7 AND user_id = $8
          RETURNING id
        `, [addrId,
            // Nombre canónico del pick up: el mostrador identifica la guía por
            // 'Pick Up Hidalgo TX' y con 'pickup' a secas no la reconocía.
            esPickupBulk ? 'Pick Up Hidalgo TX' : carrierService,
            notes || null, isCollectBool, isCollectBool ? carrierService : null, wantsFacturaBool, pkgId, ownerId, pkgShippingCost, newTotal, newSaldo, nationalDeliveryZip]);

        // Pick up: la guía se queda esperando en mostrador, no sale a ruta.
        if (esPickupBulk && result.rowCount) {
          await client.query(
            `UPDATE packages SET status = 'ready_pickup', national_carrier = 'pickup_hidalgo', updated_at = NOW()
              WHERE id = $1 OR master_id = $1`, [pkgId]).catch(() => {});
        }

        if (result.rowCount && result.rowCount > 0) {
          // Si es master multipieza, propagar TODO el estado de instrucciones a las hijas
          // (carrier, dirección, notas, flags y shipping cost dividido por caja)
          await client.query(`
            UPDATE packages
            SET assigned_address_id = $4,
                carrier = $2,
                national_carrier = $2,
                national_shipping_cost = $3,
                notes = COALESCE($5, notes),
                needs_instructions = false,
                is_collect = $6,
                collect_carrier = $7,
                wants_factura_paqueteria = $8,
                national_delivery_zip = $9,
                updated_at = CURRENT_TIMESTAMP
            WHERE master_id = $1
          `, [
            pkgId,
            carrierService,
            +(carrierCostPerBox).toFixed(2),
            addrId,
            notes || null,
            isCollectBool,
            isCollectBool ? carrierService : null,
            wantsFacturaBool,
            nationalDeliveryZip,
          ]);

          // ✈️ Aéreo China: las cajas de un mismo embarque NO cuelgan de un
          // master. Son filas sueltas hermanadas por el FNO que llevan en
          // `child_no` ("AIR2624505RYxXy-001" … "-078") y, casi siempre, por
          // `china_receipt_id`. La propagación de arriba va por `master_id`, y
          // de las 12,545 cajas aéreas que hay en packages NINGUNA lo tiene:
          // para este servicio nunca hizo nada.
          //
          // Por eso S191 asignó instrucciones cinco veces seguidas y las cinco
          // "se guardaron": cada intento pintaba UNA caja de 78, el embarque
          // seguía viéndose "Sin Instrucciones" y el aviso decía la verdad
          // literal —"1 paquete(s)"— que ella leía como "mi envío"
          // (TKT-2026-2907, tarea 702).
          //
          // Se reparte al embarque completo, que es lo que ya hace el otro
          // camino de asignación (assignDeliveryInstructions propaga con
          // `WHERE china_receipt_id = …`), acotado al mismo dueño.
          const air = await client.query(
            `SELECT child_no, china_receipt_id, user_id
               FROM packages
              WHERE id = $1 AND child_no ILIKE 'AIR%'`, [pkgId]);
          const cajaAerea = air.rows[0];
          if (cajaAerea) {
            const fno = String(cajaAerea.child_no).split('-')[0] || '';
            const llave = cajaAerea.china_receipt_id
              ? `r${cajaAerea.china_receipt_id}`
              : `f${fno.toLowerCase()}`;
            if (!embarquesAereosPropagados.has(llave)) {
              embarquesAereosPropagados.add(llave);
              const hermanas = await client.query(`
                UPDATE packages
                SET assigned_address_id = $4,
                    carrier = $2,
                    national_carrier = $2,
                    national_shipping_cost = $3,
                    notes = COALESCE($5, notes),
                    needs_instructions = false,
                    is_collect = $6,
                    collect_carrier = $7,
                    wants_factura_paqueteria = $8,
                    national_delivery_zip = $9,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id <> $1
                  AND user_id = $10
                  AND ($11::int IS NOT NULL AND china_receipt_id = $11::int
                       OR $11::int IS NULL AND child_no ILIKE $12)
                RETURNING id
              `, [
                pkgId,
                carrierService,
                +(carrierCostPerBox).toFixed(2),
                addrId,
                notes || null,
                isCollectBool,
                isCollectBool ? carrierService : null,
                wantsFacturaBool,
                nationalDeliveryZip,
                cajaAerea.user_id,
                cajaAerea.china_receipt_id ?? null,
                fno + '-%',
              ]);
              // Las hermanas cuentan: si no, el aviso seguiría diciendo
              // "1 paquete(s)" después de haber acomodado las 78. Solo las que
              // no venían ya en la lista, para no contarlas dos veces.
              const nuevas = hermanas.rows.filter(r => !idsRecibidos.has(Number(r.id))).length;
              updatedCount += nuevas;
              console.log(`✈️ [Bulk Assign] Embarque aéreo ${fno}: ${hermanas.rowCount} hermana(s) actualizadas (${nuevas} nuevas) además de la ${pkgId}`);

              // El recibo también guarda la dirección: es de donde lee la otra
              // vista del envío aéreo, y si se queda atrás las dos se
              // contradicen.
              if (cajaAerea.china_receipt_id) {
                await client.query(
                  `UPDATE china_receipts
                      SET delivery_address_id = $1,
                          delivery_instructions = COALESCE($2, delivery_instructions),
                          national_carrier = $3,
                          updated_at = CURRENT_TIMESTAMP
                    WHERE id = $4 AND user_id = $5`,
                  [addrId, notes || null, carrierService, cajaAerea.china_receipt_id, cajaAerea.user_id]
                ).catch((e: any) => console.warn('[Bulk Assign] no se pudo actualizar china_receipts:', e?.message));
              }
            }
          }
        }

        // If not found in packages, try maritime_orders
        if (!result.rowCount || result.rowCount === 0) {
          // El cliente ve las guías con el id DESPLAZADO: marítimo +100000 y DHL
          // +300000 (packageController ~4859), para que no choquen con los ids
          // de `packages`. Aquí había que QUITAR el offset antes de buscar la
          // fila real: sin esto, `WHERE id = 302245` nunca encontraba la guía
          // DHL 2245 y NINGUNA guía DHL o marítima podía recibir instrucciones
          // desde el portal (TKT-2026-4001). `packages` se busca con el id crudo
          // a propósito (un id desplazado no existe ahí).
          const pkgIdNum = Number(pkgId);
          const maritimeRealId = (pkgIdNum >= 100000 && pkgIdNum < 300000) ? pkgIdNum - 100000 : pkgIdNum;
          const dhlRealId = pkgIdNum >= 300000 ? pkgIdNum - 300000 : pkgIdNum;
          const maritimeResult = await client.query(`
            UPDATE maritime_orders
            SET delivery_address_id = $1,
                national_carrier = $2,
                delivery_instructions = $3,
                national_shipping_cost = $6,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $4 AND user_id = $5
            RETURNING id, COALESCE(summary_boxes, goods_num, 1) as boxes
          `, [addrId, carrierService, notes || null, maritimeRealId, ownerId, +(carrierCostPerBox * 1).toFixed(2)]);

          if (maritimeResult.rowCount && maritimeResult.rowCount > 0) {
            // Recalcular con cajas reales
            const mBoxes = Math.max(1, parseInt(maritimeResult.rows[0].boxes, 10) || 1);
            const mShip = +(carrierCostPerBox * mBoxes).toFixed(2);
            await client.query(
              `UPDATE maritime_orders SET national_shipping_cost = $1 WHERE id = $2`,
              [mShip, maritimeRealId]
            );
            updatedCount++;
            console.log(`🚢 Maritime order ${pkgId} (${mBoxes} cajas) → shipping=$${mShip}`);
          } else {
            // Try dhl_shipments (1 paquete = costo por caja × 1)
            let dhlCost = +(carrierCostPerBox * 1).toFixed(2);
            // Si la pantalla no mandó precio, se usa el que se cotizó arriba.
            const fletePrecotizado = fleteDhlPorGuia.get(Number(pkgId));
            if (fletePrecotizado !== undefined) dhlCost = fletePrecotizado;
            // total_cost_mxn se recalcula junto con el costo nacional. Era el
            // único de los cinco caminos que escriben national_cost_mxn que no
            // lo hacía, y por eso la columna acabó significando dos cosas: en
            // 216 guías quedó valiendo lo mismo que import_cost_mxn (sin el
            // flete) y en 72 sí lo incluía. La cotización sumaba el nacional
            // sobre un total que ya lo traía y cobraba doble (TKT-2026-2342).
            const dhlResult = await client.query(`
              UPDATE dhl_shipments
              SET delivery_address_id = $1,
                  national_carrier = $2,
                  national_cost_mxn = $3,
                  total_cost_mxn = ROUND(
                    COALESCE(import_cost_usd, 0)::numeric * COALESCE(exchange_rate, 0)::numeric
                    + COALESCE(import_tax_mxn, 0)::numeric
                    + $3::numeric, 2),
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = $4 AND user_id = $5
              RETURNING id
            `, [addrId, carrierService, dhlCost, dhlRealId, ownerId]);
            if (dhlResult.rowCount && dhlResult.rowCount > 0) {
              updatedCount++;
              console.log(`📦 DHL shipment ${pkgId} → shipping=$${dhlCost}`);
            } else {
              // Try FCL containers
              const containerResult = await client.query(`
                UPDATE containers
                SET delivery_address_id = $1,
                    national_carrier = $2,
                    delivery_notes = COALESCE($3, delivery_notes),
                    national_shipping_cost = $4,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = $5 AND (client_user_id = $6 OR legacy_client_id IN (
                  SELECT id FROM legacy_clients WHERE box_id = (SELECT box_id FROM users WHERE id = $6)
                ))
                RETURNING id
              `, [addrId, carrierService, notes || null, +(carrierCostPerBox).toFixed(2), pkgId, ownerId]);
              if (containerResult.rowCount && containerResult.rowCount > 0) {
                updatedCount++;
                console.log(`🏗️ Container ${pkgId} → delivery_address_id=${addrId}, carrier=${carrierService}`);
              }
            }
          }
        } else {
          updatedCount++;
        }

        if ((result.rowCount && result.rowCount > 0)) {
          if (facturaUrl) {
            await client.query(`
              INSERT INTO delivery_documents (package_id, user_id, document_type, file_url, original_filename)
              VALUES ($1, $2, 'factura_embarque', $3, $4)
            `, [pkgId, userId, facturaUrl, files?.factura?.[0]?.originalname || 'factura']);
          }
          if (constanciaUrl) {
            await client.query(`
              INSERT INTO delivery_documents (package_id, user_id, document_type, file_url, original_filename)
              VALUES ($1, $2, 'constancia_fiscal', $3, $4)
            `, [pkgId, userId, constanciaUrl, files?.constancia?.[0]?.originalname || 'constancia']);
          }
          for (const g of guiasExternas) {
            await client.query(`
              INSERT INTO delivery_documents (package_id, user_id, document_type, file_url, original_filename)
              VALUES ($1, $2, 'guia_externa', $3, $4)
            `, [pkgId, userId, g.url, g.name]);
          }
        }
      }

      // If user wants to save constancia for future use
      if (saveConstanciaBool && constanciaUrl) {
        // Fecha de emisión + vigencia (3 meses) con el MISMO extractor del flujo
        // dedicado. Antes esta fila nacía con valid_until = NULL, y una vigencia
        // nula se evalúa como NO vigente: el cliente quedaba bloqueado en XPAY
        // web aunque su constancia estuviera guardada y fuera reciente.
        let issuedAt: Date | null = null;
        let validUntil: Date | null = null;
        try {
          const f: any = files?.constancia?.[0];
          let buf: Buffer | null = f?.buffer || null;
          if (!buf && f?.path) {
            const fsMod = await import('fs');
            if (fsMod.existsSync(f.path)) buf = fsMod.readFileSync(f.path);
          }
          if (buf) {
            const { tryExtractIssueDateFromPdf } = await import('./fiscalConstanciaController');
            issuedAt = await tryExtractIssueDateFromPdf({
              buffer: buf, mimetype: f?.mimetype || 'application/pdf',
              originalname: f?.originalname || 'constancia', size: buf.length,
            } as any);
          }
          if (issuedAt) {
            validUntil = new Date(issuedAt.getTime());
            validUntil.setUTCMonth(validUntil.getUTCMonth() + 3);
          } else {
            console.warn(`[CSF] sin fecha de emisión para user=${userId} (archivo en S3 o PDF ilegible); queda sin vigencia`);
          }
        } catch (e: any) {
          console.warn('[CSF] extracción de fecha falló:', e?.message);
        }
        await client.query(`
          INSERT INTO user_saved_documents (user_id, document_type, file_url, original_filename, issued_at, valid_until)
          VALUES ($1, 'constancia_fiscal', $2, $3, $4, $5)
          ON CONFLICT (user_id, document_type) DO UPDATE SET
            file_url = EXCLUDED.file_url,
            original_filename = EXCLUDED.original_filename,
            -- Nunca borrar una vigencia ya conocida con una subida sin fecha.
            issued_at = COALESCE(EXCLUDED.issued_at, user_saved_documents.issued_at),
            valid_until = COALESCE(EXCLUDED.valid_until, user_saved_documents.valid_until),
            updated_at = CURRENT_TIMESTAMP
        `, [userId, constanciaUrl, files?.constancia?.[0]?.originalname || 'constancia', issuedAt, validUntil]);
        console.log(`💾 Constancia guardada para usuario ${userId}${validUntil ? ` (vigente hasta ${validUntil.toISOString().slice(0,10)})` : ' SIN vigencia'}`);
      }

      await client.query('COMMIT');

      console.log(`✅ [Bulk Assign] Updated ${updatedCount}/${pkgIds.length} packages`);
      if (facturaUrl) console.log(`  📄 Factura: ${facturaUrl}`);
      if (constanciaUrl) console.log(`  📄 Constancia: ${constanciaUrl}`);
      if (guiaExternaUrl) console.log(`  📄 Guía externa: ${guiaExternaUrl}`);

      // 📎 Guía propia del cliente en envíos DHL/marítimos.
      //
      // El bloque de documentos de arriba inserta la guía externa en
      // `delivery_documents`, cuya FK apunta a `packages(id)`. Una guía DHL
      // (+300000) o marítima (+100000) vive en OTRA tabla y su id no existe en
      // packages, así que aquel bloque la salta por completo: el cliente
      // adjuntaba su etiqueta en el modal de instrucciones, la subida "se
      // guardaba" y la guía se perdía en silencio. CEDIS nunca la recibía y las
      // cajas no salían (TKT-2026-4060, S105: 3 cajas DHL de un mismo embarque).
      //
      // Aquí se pega al envío igual que el botón "Subir mi guía"
      // (uploadDhlNationalGuide): se sube el MISMO PDF que ya trae el cliente a
      // la llave determinista national-guides/dhl-<id>.pdf y se propaga
      // national_label_url a todo el grupo que comparte secondary_tracking.
      // Va DESPUÉS del COMMIT y con su propio try/catch: si falla, las
      // instrucciones ya quedaron guardadas y no se tumba la respuesta.
      if ((files?.guiaExterna || []).length > 0) {
        try {
          const guiaBuf = await mergeUploadedFilesToPdf(
            (files!.guiaExterna as any[]).map((f: any) => ({ buffer: f.buffer, mimetype: f.mimetype, originalname: f.originalname }))
          );
          if (guiaBuf) {
            const { uploadToS3 } = await import('./s3Service');
            const gruposHechos = new Set<string>();
            for (const pid of pkgIds) {
              const idNum = Number(pid);
              if (idNum >= 300000) {
                const dhlId = idNum - 300000;
                const rowRes = await pool.query(
                  `SELECT inbound_tracking, secondary_tracking, user_id FROM dhl_shipments WHERE id = $1`, [dhlId]);
                const row = rowRes.rows[0];
                if (!row) continue;
                if (!isAdmin && Number(row.user_id) !== Number(userId)) continue;
                const isJJD = String(row.inbound_tracking || '').startsWith('JJD');
                const groupKey = isJJD
                  ? (row.secondary_tracking && String(row.secondary_tracking).trim() ? row.secondary_tracking : row.inbound_tracking)
                  : row.inbound_tracking;
                if (gruposHechos.has('dhl:' + groupKey)) continue;
                gruposHechos.add('dhl:' + groupKey);
                await uploadToS3(guiaBuf, `national-guides/dhl-${dhlId}.pdf`, 'application/pdf');
                const labelPath = `/api/dhl/${dhlId}/national-guide.pdf`;
                if (isJJD) {
                  await pool.query(
                    `UPDATE dhl_shipments SET national_label_url = $1, updated_at = NOW()
                      WHERE COALESCE(NULLIF(secondary_tracking, ''), inbound_tracking) = $2`,
                    [labelPath, groupKey]);
                } else {
                  await pool.query(
                    `UPDATE dhl_shipments SET national_label_url = $1, updated_at = NOW() WHERE inbound_tracking = $2`,
                    [labelPath, groupKey]);
                }
                console.log(`📎 [Bulk Assign] Guía propia pegada a grupo DHL ${groupKey} (dhl-${dhlId}.pdf)`);
              } else if (idNum >= 100000 && idNum < 300000) {
                const marId = idNum - 100000;
                const rowRes = await pool.query(`SELECT user_id FROM maritime_orders WHERE id = $1`, [marId]);
                const row = rowRes.rows[0];
                if (!row) continue;
                if (!isAdmin && Number(row.user_id) !== Number(userId)) continue;
                if (gruposHechos.has('mar:' + marId)) continue;
                gruposHechos.add('mar:' + marId);
                await uploadToS3(guiaBuf, `national-guides/mar-${marId}.pdf`, 'application/pdf');
                await pool.query(
                  `UPDATE maritime_orders SET national_label_url = $1, updated_at = NOW() WHERE id = $2`,
                  [`/api/maritime/${marId}/national-guide.pdf`, marId]);
                console.log(`📎 [Bulk Assign] Guía propia pegada a marítimo ${marId}`);
              }
            }
          }
        } catch (gErr: any) {
          console.warn('[Bulk Assign] no se pudo pegar la guía propia al envío DHL/marítimo:', gErr?.message || gErr);
        }
      }

      // LOGGING TEMPORAL (tarea 1181): cazar guías que quedaron sin flete sellado.
      for (const pid of pkgIds) { await logFleteCeroSiAplica(pool, pid, 'bulkAssignDelivery'); }

      return res.json({
        success: true,
        message: `Instrucciones asignadas a ${updatedCount} paquete(s)`,
        updatedCount,
        documents: {
          factura: facturaUrl,
          constancia: constanciaUrl,
          guiaExterna: guiaExternaUrl,
          constanciaSaved: saveConstanciaBool && !!constanciaUrl,
        }
      });

    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

  } catch (error: any) {
    console.error('❌ Error bulk assign delivery:', error);
    return res.status(500).json({ success: false, error: 'Error al asignar instrucciones', details: error.message });
  }
};

// Get user's saved constancia
export const getSavedConstancia = async (req: Request, res: Response): Promise<any> => {
  try {
    const userId = (req as any).user.userId;
    const result = await pool.query(
      `SELECT file_url, original_filename, updated_at FROM user_saved_documents WHERE user_id = $1 AND document_type = 'constancia_fiscal'`,
      [userId]
    );
    if (result.rows.length > 0) {
      return res.json({ success: true, saved: true, ...result.rows[0] });
    }
    return res.json({ success: true, saved: false });
  } catch (error: any) {
    console.error('❌ Error getting saved constancia:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

// ============================================
// ENDPOINT: ELIMINAR PAQUETE (SUPER ADMIN ONLY)
// ============================================
// Borra un paquete y todas sus relaciones en cascada manual.
// Si el paquete es MASTER (multi-piece), elimina TAMBIÉN todas las cajas hijas
// (caso contrario quedaban huérfanas en la lista del cliente).
export const deletePackage = async (req: Request, res: Response): Promise<any> => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const packageId = parseInt(String(id), 10);
    if (!packageId || Number.isNaN(packageId)) {
      return res.status(400).json({ error: 'ID inválido' });
    }

    await client.query('BEGIN');

    const exists = await client.query(
      `SELECT p.id, p.tracking_internal, p.is_master, p.user_id,
              u.full_name, u.phone, u.phone_verified, u.whatsapp_verified,
              u.notif_whatsapp, u.notif_pobox
       FROM packages p
       LEFT JOIN users u ON u.id = p.user_id
       WHERE p.id = $1`,
      [packageId]
    );
    if (exists.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paquete no encontrado' });
    }

    const isMaster = !!exists.rows[0].is_master;
    const pkgRow = exists.rows[0];

    // 1) Si es master, recolectar IDs de las cajas hijas para borrarlas en cascada
    const idsToDelete: number[] = [packageId];
    if (isMaster) {
      const children = await client.query<{ id: number }>(
        'SELECT id FROM packages WHERE master_id = $1',
        [packageId]
      );
      for (const c of children.rows) idsToDelete.push(c.id);
    }

    // 2) Borrar relaciones en otras tablas para TODOS los IDs (master + hijas)
    const relatedTables = [
      'caja_chica_aplicacion_pagos',
      'delivery_documents',
      'china_status_history',
      'package_history',
    ];
    for (const t of relatedTables) {
      try {
        await client.query(`DELETE FROM ${t} WHERE package_id = ANY($1::int[])`, [idsToDelete]);
      } catch {
        // Si la tabla no existe en algún ambiente, continuar
      }
    }

    // 3) Borrar primero las hijas (si las hay) y luego el master/paquete
    if (isMaster && idsToDelete.length > 1) {
      await client.query('DELETE FROM packages WHERE master_id = $1', [packageId]);
    }
    await client.query('DELETE FROM packages WHERE id = $1', [packageId]);

    await client.query('COMMIT');

    // WhatsApp: notificar cancelación al cliente si tenía número verificado
    const wantWhatsapp = pkgRow.notif_whatsapp !== false
      && (pkgRow.phone_verified === true || pkgRow.whatsapp_verified === true)
      && pkgRow.notif_pobox !== false
      && pkgRow.phone
      && pkgRow.user_id;
    if (wantWhatsapp) {
      const { sendEnvioCancelado } = await import('./whatsappService').catch(() => ({ sendEnvioCancelado: undefined })) as any;
      if (typeof sendEnvioCancelado === 'function') {
        const firstName = (pkgRow.full_name || '').split(' ')[0] || 'Cliente';
        sendEnvioCancelado(pkgRow.phone, firstName, pkgRow.tracking_internal || String(packageId)).catch(() => {});
      }
    }

    return res.json({
      success: true,
      message: `Paquete ${pkgRow.tracking_internal || packageId} eliminado correctamente${isMaster ? ` (incluyendo ${idsToDelete.length - 1} cajas hijas)` : ''}`,
      deleted_count: idsToDelete.length,
    });
  } catch (error: any) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Error deletePackage:', error);
    return res.status(500).json({ error: error.message || 'Error al eliminar paquete' });
  } finally {
    client.release();
  }
};

// ============================================
// ENDPOINT: ASIGNAR FOTO A VARIOS PAQUETES (BATCH)
// ============================================
// Útil para recepción en serie: una sola foto del embarque para N paquetes.
export const batchAttachImage = async (req: Request, res: Response): Promise<any> => {
  try {
    const { packageIds, imageUrl } = req.body as { packageIds?: number[]; imageUrl?: string };
    if (!Array.isArray(packageIds) || packageIds.length === 0) {
      return res.status(400).json({ error: 'packageIds requerido (array)' });
    }
    if (!imageUrl || typeof imageUrl !== 'string') {
      return res.status(400).json({ error: 'imageUrl requerido' });
    }
    const ids = packageIds.map(n => parseInt(String(n), 10)).filter(n => !Number.isNaN(n));
    if (ids.length === 0) return res.status(400).json({ error: 'packageIds inválidos' });

    const r = await pool.query(
      `UPDATE packages SET image_url = $1, updated_at = NOW() WHERE id = ANY($2::int[]) RETURNING id`,
      [imageUrl, ids]
    );
    return res.json({ success: true, updated: r.rowCount, ids: r.rows.map(x => x.id) });
  } catch (error: any) {
    console.error('❌ Error batchAttachImage:', error);
    return res.status(500).json({ error: error.message || 'Error al adjuntar foto' });
  }
};


// ============================================
// RECEPCIÓN INCREMENTAL EN SERIE (PO Box / Bodega Hidalgo TX)
// Permite crear un master con N cajas esperadas y luego añadir cada hija
// individualmente, imprimiendo SU etiqueta por separado.
// ============================================

/**
 * POST /api/packages/bulk-master/start
 * Crea un master "vacío" (sin cajas todavía) con un total esperado de bultos.
 * Status inicial: received, warehouse_location: usa_pobox (Hidalgo TX).
 *
 * Body: { boxId?: string, expectedTotalBoxes: number, notes?: string }
 * Response: { masterId, masterTracking, totalBoxes }
 */
export const startBulkMaster = async (req: Request, res: Response): Promise<any> => {
  const client = await pool.connect();
  try {
    const { boxId, expectedTotalBoxes, notes } = req.body as {
      boxId?: string; expectedTotalBoxes?: number; notes?: string;
    };
    const total = parseInt(String(expectedTotalBoxes || 0), 10);
    if (!total || total < 1) {
      return res.status(400).json({ error: 'expectedTotalBoxes requerido (>=1)' });
    }

    // Buscar usuario opcional
    let user: { id: number | null; full_name: string; box_id: string; is_broker?: boolean } | null = null;
    if (boxId && boxId.trim()) {
      const normalized = boxId.trim().toUpperCase();
      const u = await client.query(
        'SELECT id, full_name, box_id, COALESCE(is_broker, false) AS is_broker FROM users WHERE UPPER(TRIM(box_id)) = $1',
        [normalized]
      );
      if (u.rows.length > 0) {
        user = { id: u.rows[0].id, full_name: u.rows[0].full_name, box_id: u.rows[0].box_id, is_broker: u.rows[0].is_broker === true };
      } else {
        const lg = await client.query(
          'SELECT id, full_name, box_id FROM legacy_clients WHERE UPPER(TRIM(box_id)) = $1',
          [normalized]
        );
        if (lg.rows.length > 0) {
          user = { id: null, full_name: lg.rows[0].full_name, box_id: lg.rows[0].box_id };
        }
      }
    }

    const masterTracking = generateTracking();
    // ⚡ Caso especial — total=1: NO creamos master + 1 hija, solo creamos
    // un paquete INDIVIDUAL directamente (is_master=false). Si lo
    // creáramos como master, el paquete quedaría "atado" a la estructura
    // multi-caja y no podría entrar al flujo de repack ni reasignarse a
    // otro master más adelante. La hoja de captura del frontend recibe
    // la misma forma {masterId, masterTracking, totalBoxes:1} y al tocar
    // "Siguiente" en la captura llamará a addBulkBoxToMaster, que
    // detecta is_master=false y actualiza esta misma fila en lugar de
    // crear una hija.
    const isSingleBox = total === 1;
    // 🧑‍💼 BROKER: el cliente broker recibe TODAS sus cajas como paquetes
    // individuales (sin esquema master-hijas). Creamos el anchor como paquete
    // individual (is_master=false, total_boxes=1) y lo marcamos con
    // broker_receipt_id = su propio id. addBulkBoxToMaster detecta el broker y,
    // tras capturar la 1ª caja en el anchor, crea cada caja siguiente como un
    // paquete independiente (master_id=NULL) con el mismo broker_receipt_id.
    const isBroker = user?.is_broker === true;
    const description = (isSingleBox || isBroker)
      ? 'Hidalgo TX - Recepción individual'
      : 'Hidalgo TX - Recepción en serie';
    const notesText = notes || (isSingleBox
      ? 'Recepción individual - 1 caja'
      : (isBroker ? 'Recepción broker - cajas individuales' : 'Recepción en serie - Master'));

    // Broker o 1 caja → paquete individual (is_master=false, box_number=1, total_boxes=1)
    const anchorIsMaster = !isSingleBox && !isBroker;
    const anchorTotalBoxes = anchorIsMaster ? total : 1;
    const anchorBoxNumber = anchorIsMaster ? 0 : 1;

    if (isBroker) {
      await asegurarColumna('packages', 'broker_receipt_id', 'INTEGER');
    }

    await client.query('BEGIN');
    const r = await client.query(
      `INSERT INTO packages
        (user_id, box_id, tracking_internal, description, weight, declared_value, notes,
         status, is_master, box_number, total_boxes, carrier,
         destination_country, destination_city, destination_address,
         service_type, warehouse_location, has_gex,
         assigned_cost_mxn, single_cbm, saldo_pendiente,
         pobox_service_cost, gex_insurance_cost, gex_fixed_cost, gex_total_cost, declared_value_mxn,
         registered_exchange_rate, pobox_cost_usd, national_shipping_cost, needs_instructions)
       VALUES ($1, $2, $3, $4, 0, NULL, $5,
               'received', $6, $7, $8, 'BODEGA',
               'México', 'En Bodega', 'Pendiente de asignar',
               'POBOX_USA', 'usa_pobox', false,
               0, 0, 0,
               0, 0, 0, 0, 0,
               0, 0, 0, true)
       RETURNING id, tracking_internal, total_boxes, is_master`,
      [
        user?.id || null,
        user?.box_id || null,
        masterTracking,
        description,
        notesText,
        anchorIsMaster,
        anchorBoxNumber,
        anchorTotalBoxes,
      ]
    );
    // Marcar el anchor broker con su propio id (autorreferencia) para agrupar la
    // sesión de recepción sin usar master_id (así NO se anidan como hijas).
    if (isBroker) {
      await client.query(`UPDATE packages SET broker_receipt_id = $1 WHERE id = $1`, [r.rows[0].id]);
    }
    await client.query('COMMIT');

    const savedTracking = r.rows[0].tracking_internal;

    // Las notificaciones al cliente/asesores se envían al FINALIZAR el wizard
    // (POST /api/packages/bulk-master/:masterId/notify-reception), no al crear el master.

    return res.status(201).json({
      success: true,
      masterId: r.rows[0].id,
      masterTracking: savedTracking,
      // Para broker informamos el total real de cajas esperadas (el frontend
      // lleva el conteo local), aunque cada caja sea un paquete individual.
      totalBoxes: isBroker ? total : r.rows[0].total_boxes,
      isSingleBox: isSingleBox && !isBroker,
      isBroker,
      isIndividual: r.rows[0].is_master === false,
      client: user ? { id: user.id, fullName: user.full_name, boxId: user.box_id, isBroker } : null,
    });
  } catch (error: any) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Error startBulkMaster:', error);
    return res.status(500).json({ error: error.message || 'Error al iniciar master' });
  } finally {
    client.release();
  }
};

/**
 * PATCH /api/packages/bulk-master/:masterId
 * Permite ajustar el total esperado de cajas (total_boxes) de un master
 * en serie ya iniciado, por si al recibir físicamente la cantidad cambió.
 * No se acepta un valor menor a las cajas ya capturadas (children) ni < 1.
 *
 * Body: { expectedTotalBoxes: number }
 * Response: { success, totalBoxes, currentChildren }
 */
export const updateBulkMaster = async (req: Request, res: Response): Promise<any> => {
  const client = await pool.connect();
  try {
    const masterId = parseInt(String(req.params.masterId), 10);
    if (!Number.isFinite(masterId)) return res.status(400).json({ error: 'masterId inválido' });
    const total = parseInt(String((req.body || {}).expectedTotalBoxes || 0), 10);
    if (!total || total < 1) {
      return res.status(400).json({ error: 'expectedTotalBoxes requerido (>=1)' });
    }

    const m = await client.query(
      `SELECT id, is_master, total_boxes
         FROM packages WHERE id = $1`,
      [masterId]
    );
    if (m.rows.length === 0) return res.status(404).json({ error: 'Master no encontrado' });
    const master = m.rows[0];

    // Si es placeholder individual (is_master=false, total_boxes=1), solo
    // se permite "subir" a multi-caja si aún no fue capturada esa única
    // caja (weight=0). Para mantenerlo simple, en esa transición pedimos
    // al frontend que cree un nuevo master desde cero — aquí solo
    // permitimos editar masters reales.
    if (master.is_master !== true) {
      return res.status(400).json({ error: 'No se puede ajustar la cantidad: la recepción se inició como individual. Cancela y vuelve a iniciar con el total correcto.' });
    }

    // Cajas ya capturadas (hijas existentes)
    const c = await client.query(
      `SELECT COUNT(*)::int AS n FROM packages WHERE master_id = $1`,
      [masterId]
    );
    const currentChildren = c.rows[0].n as number;
    if (total < currentChildren) {
      return res.status(400).json({
        error: `Ya capturaste ${currentChildren} caja(s). El total esperado no puede ser menor.`,
        currentChildren,
      });
    }
    if (total === Number(master.total_boxes)) {
      return res.json({ success: true, totalBoxes: total, currentChildren });
    }

    await client.query(
      `UPDATE packages SET total_boxes = $2, updated_at = NOW() WHERE id = $1`,
      [masterId, total]
    );
    // Propagar a las hijas existentes para que la etiqueta "N de M" sea consistente
    await client.query(
      `UPDATE packages SET total_boxes = $2, updated_at = NOW() WHERE master_id = $1`,
      [masterId, total]
    );

    return res.json({ success: true, totalBoxes: total, currentChildren });
  } catch (error: any) {
    console.error('❌ Error updateBulkMaster:', error?.message || error);
    return res.status(500).json({ error: 'Error al actualizar total de cajas', details: error?.message });
  } finally {
    client.release();
  }
};

/**
 * POST /api/packages/bulk-master/:masterId/box
 * Añade una caja hija al master existente y devuelve la etiqueta de SOLO esa hija.
 *
 * Body: { weight, length, width, height, trackingCourier? }
 * Response: { childId, childTracking, label }
 */
export const addBulkBoxToMaster = async (req: Request, res: Response): Promise<any> => {
  const client = await pool.connect();
  try {
    const masterId = parseInt(String(req.params.masterId), 10);
    if (!Number.isFinite(masterId)) return res.status(400).json({ error: 'masterId inválido' });

    const { weight, length, width, height, trackingCourier, originCarrier } = req.body as {
      weight?: number; length?: number; width?: number; height?: number; trackingCourier?: string; originCarrier?: string;
    };
    const w = parseFloat(String(weight || 0));
    const l = parseFloat(String(length || 0));
    const wd = parseFloat(String(width || 0));
    const h = parseFloat(String(height || 0));
    if (!w || w <= 0) return res.status(400).json({ error: 'weight requerido' });
    if (!l || !wd || !h) return res.status(400).json({ error: 'dimensiones requeridas' });

    // Asegurar columna origin_carrier (idempotente). Esta columna guarda
    // el nombre del courier que entregó el paquete a nuestra bodega
    // Hidalgo TX (Amazon, DHL, UPS, FedEx, Walmart...). Diferente de
    // tracking_provider, que es el número de guía del courier.
    await asegurarColumna('packages', 'origin_carrier', 'TEXT');

    const cleanOriginCarrier = (originCarrier || '').trim() || null;

    // Cargar el "master" — puede ser un master real (is_master=true) o
    // un paquete INDIVIDUAL placeholder (is_master=false con total_boxes=1)
    // creado por startBulkMaster cuando el chofer captura solo 1 caja.
    // Aceptamos ambos para que el frontend mantenga la misma llamada.
    const m = await client.query(
      `SELECT id, tracking_internal, total_boxes, user_id, box_id, service_type, warehouse_location, status,
              destination_country, destination_city, destination_address, carrier, is_master, weight,
              broker_receipt_id
       FROM packages WHERE id = $1`,
      [masterId]
    );
    if (m.rows.length === 0) return res.status(404).json({ error: 'Master no encontrado' });
    const master = m.rows[0];

    // 🧑‍💼 BROKER: el anchor lleva broker_receipt_id = su propio id. La 1ª caja
    // (anchor con weight=0) se captura llenando el anchor por la vía individual
    // de abajo. A partir de la 2ª caja (anchor ya capturado, weight>0) creamos
    // un paquete INDEPENDIENTE (master_id=NULL, is_master=false, total_boxes=1)
    // con el mismo broker_receipt_id — sin guías hijas.
    const isBrokerReceipt = master.broker_receipt_id != null;
    if (isBrokerReceipt && Number(master.weight) > 0) {
      const brokerReceiptId = master.broker_receipt_id;
      let svcMxn = 0, costUsd: number | null = null, ventaUsd: number | null = null, nivel: number | null = null, tc: number | null = null;
      if ((master.service_type || 'POBOX_USA') === 'POBOX_USA') {
        try {
          const cr = await calculatePOBoxCost(client, [{ weight: w, length: l, width: wd, height: h }], undefined, master.user_id || null);
          svcMxn = cr.poboxServiceCost || 0; costUsd = cr.poboxCostUsd ?? null;
          ventaUsd = cr.precioVentaUsd ?? null; nivel = cr.nivelTarifa ?? null; tc = cr.registeredExchangeRate || null;
        } catch (calcErr) {
          console.warn('[addBulkBoxToMaster broker] No se pudo calcular costo PO Box:', calcErr);
        }
      }
      const ventaMxn = (ventaUsd || 0) * (tc || 0);
      const brokerTracking = generateTracking();
      await client.query('BEGIN');
      const ins = await client.query(
        `INSERT INTO packages
          (user_id, box_id, tracking_internal, tracking_provider, origin_carrier, description, weight,
           pkg_length, pkg_width, pkg_height, status,
           is_master, master_id, box_number, total_boxes, carrier, broker_receipt_id,
           destination_country, destination_city, destination_address,
           service_type, warehouse_location, has_gex,
           pobox_service_cost, pobox_cost_usd, pobox_venta_usd, pobox_tarifa_nivel, registered_exchange_rate,
           pobox_provider_cost_mxn, pobox_provider_cost_usd,
           assigned_cost_mxn, single_cbm, saldo_pendiente, needs_instructions)
         VALUES ($1, $2, $3, $4, $5, $6, $7,
                 $8, $9, $10, 'received',
                 false, NULL, 1, 1, 'BODEGA', $11,
                 'México', 'En Bodega', 'Pendiente de asignar',
                 'POBOX_USA', 'usa_pobox', false,
                 $17, $13, $14, $15, $16,
                 $12, $13,
                 0, 0, 0, true)
         RETURNING id, tracking_internal, weight, pkg_length, pkg_width, pkg_height`,
        [
          master.user_id || null, master.box_id || null, brokerTracking, trackingCourier || null, cleanOriginCarrier,
          'Hidalgo TX - Recepción individual', w, l, wd, h, brokerReceiptId,
          // $12 = svcMxn (COSTO interno → pobox_provider_cost_mxn)
          // $17 = ventaMxn (VENTA → pobox_service_cost). El bug era usar $12 para ambos.
          svcMxn, costUsd, ventaUsd, nivel, tc, ventaMxn,
        ]
      );
      await client.query('COMMIT');

      let clientNameBk = 'SIN CLIENTE';
      if (master.user_id) {
        const u = await pool.query('SELECT full_name FROM users WHERE id = $1', [master.user_id]);
        if (u.rows.length > 0) clientNameBk = u.rows[0].full_name;
      } else if (master.box_id) {
        const lg = await pool.query('SELECT full_name FROM legacy_clients WHERE box_id = $1', [master.box_id]);
        if (lg.rows.length > 0) clientNameBk = lg.rows[0].full_name;
      }
      const labelBk = {
        boxNumber: 1, totalBoxes: 1,
        tracking: ins.rows[0].tracking_internal, labelCode: ins.rows[0].tracking_internal,
        masterTracking: null, isMaster: false,
        weight: parseFloat(ins.rows[0].weight),
        dimensions: formatDimensions(parseFloat(ins.rows[0].pkg_length), parseFloat(ins.rows[0].pkg_width), parseFloat(ins.rows[0].pkg_height)),
        clientName: clientNameBk, clientBoxId: master.box_id || 'PENDIENTE',
        description: 'Hidalgo TX', receivedAt: new Date().toISOString(),
        trackingCourier: trackingCourier || null, originCarrier: cleanOriginCarrier || null,
      };
      return res.status(201).json({
        success: true,
        isIndividual: true,
        isBroker: true,
        childId: ins.rows[0].id,
        childTracking: ins.rows[0].tracking_internal,
        boxNumber: 1, expectedTotal: 1, completed: true,
        weight: ins.rows[0].weight,
        label: labelBk,
      });
    }

    // ⚡ Recepción individual (1 caja): en lugar de crear una hija,
    // actualizamos el paquete placeholder con peso/dimensiones/courier
    // y devolvemos la misma fila como "child". Esto garantiza que el
    // paquete quede como individual normal (is_master=false) y entre
    // sin restricciones a flujos de repack/reasignación.
    if (master.is_master === false && Number(master.total_boxes) === 1) {
      // Si ya tiene peso > 0, ya fue capturado — no permitir doble captura.
      if (Number(master.weight) > 0) {
        return res.status(400).json({ error: 'Esta caja ya fue capturada' });
      }

      let serviceMxnInd = 0;
      let costUsdInd: number | null = null;
      let ventaUsdInd: number | null = null;
      let nivelInd: number | null = null;
      let tcInd: number | null = null;
      if ((master.service_type || 'POBOX_USA') === 'POBOX_USA') {
        try {
          const cr = await calculatePOBoxCost(client, [{ weight: w, length: l, width: wd, height: h }], undefined, master.user_id || null);
          serviceMxnInd = cr.poboxServiceCost || 0;
          costUsdInd = cr.poboxCostUsd ?? null;
          ventaUsdInd = cr.precioVentaUsd ?? null;
          nivelInd = cr.nivelTarifa ?? null;
          tcInd = cr.registeredExchangeRate || null;
        } catch (calcErr) {
          console.warn('[addBulkBoxToMaster individual] No se pudo calcular costo PO Box:', calcErr);
        }
      }
      const ventaMxnInd = (ventaUsdInd || 0) * (tcInd || 0);

      await client.query('BEGIN');
      const upd = await client.query(
        `UPDATE packages SET
           tracking_provider = COALESCE($2, tracking_provider),
           origin_carrier = COALESCE($14, origin_carrier),
           weight = $3,
           pkg_length = $4,
           pkg_width = $5,
           pkg_height = $6,
           pobox_service_cost = $7,
           pobox_cost_usd = $8,
           pobox_venta_usd = $9,
           pobox_tarifa_nivel = $10,
           registered_exchange_rate = $11,
           pobox_provider_cost_mxn = $12,
           pobox_provider_cost_usd = $13,
           updated_at = NOW()
         WHERE id = $1
         RETURNING id, tracking_internal, weight, pkg_length, pkg_width, pkg_height`,
        [
          masterId,
          trackingCourier || null,
          w,
          l, wd, h,
          ventaMxnInd,
          costUsdInd,
          ventaUsdInd,
          nivelInd,
          tcInd,
          serviceMxnInd,
          costUsdInd,
          cleanOriginCarrier,
        ]
      );
      await client.query('COMMIT');

      // Construir un label compatible con el flujo multi-caja para que el
      // frontend imprima la etiqueta también en la ruta individual.
      let clientNameInd = 'SIN CLIENTE';
      const clientBoxIdInd = master.box_id || 'PENDIENTE';
      if (master.user_id) {
        const u = await pool.query('SELECT full_name FROM users WHERE id = $1', [master.user_id]);
        if (u.rows.length > 0) clientNameInd = u.rows[0].full_name;
      } else if (master.box_id) {
        const lg = await pool.query('SELECT full_name FROM legacy_clients WHERE box_id = $1', [master.box_id]);
        if (lg.rows.length > 0) clientNameInd = lg.rows[0].full_name;
      }
      const labelInd = {
        boxNumber: 1,
        totalBoxes: 1,
        tracking: upd.rows[0].tracking_internal,
        labelCode: upd.rows[0].tracking_internal,
        masterTracking: null,
        isMaster: false,
        weight: parseFloat(upd.rows[0].weight),
        dimensions: formatDimensions(parseFloat(upd.rows[0].pkg_length), parseFloat(upd.rows[0].pkg_width), parseFloat(upd.rows[0].pkg_height)),
        clientName: clientNameInd,
        clientBoxId: clientBoxIdInd,
        description: 'Hidalgo TX',
        receivedAt: new Date().toISOString(),
        trackingCourier: trackingCourier || null,
        originCarrier: cleanOriginCarrier || null,
      };

      return res.status(201).json({
        success: true,
        isIndividual: true,
        childId: upd.rows[0].id,
        childTracking: upd.rows[0].tracking_internal,
        boxNumber: 1,
        expectedTotal: 1,
        completed: true,
        weight: upd.rows[0].weight,
        label: labelInd,
      });
    }

    // 🩹 Compatibilidad con masters legacy de 1 sola caja: antes de mi
    // fix, la recepción de 1 caja creaba master + 1 hija. Si nos llega
    // un master con total_boxes=1 (is_master=true) y exactamente 1 hija
    // existente, lo tratamos como ya completado para evitar duplicar.
    if (master.is_master === true && Number(master.total_boxes) === 1) {
      const existing = await client.query(
        `SELECT id, tracking_internal, weight, pkg_length, pkg_width, pkg_height
         FROM packages WHERE master_id = $1 LIMIT 1`,
        [masterId]
      );
      if (existing.rows.length > 0) {
        // La caja ya existe — devolvemos 200 con esa info en lugar de
        // 400 "Ya se registraron". El frontend ve éxito y avanza al
        // siguiente paso (foto/cierre) sin doble registro.
        return res.status(200).json({
          success: true,
          isIndividual: true,
          alreadyExisted: true,
          childId: existing.rows[0].id,
          childTracking: existing.rows[0].tracking_internal,
          boxNumber: 1,
          expectedTotal: 1,
          completed: true,
          weight: existing.rows[0].weight,
        });
      }
      // Master legacy sin hijas todavía → seguimos al flujo normal de
      // creación de hija (será la única caja).
    }

    // A partir de aquí, flujo MULTI-CAJA (master real con is_master=true).
    if (master.is_master !== true) {
      return res.status(400).json({ error: 'El paquete no es un master multi-caja válido' });
    }

    // Contar hijas actuales (para validar tope) y obtener el máximo
    // box_number existente (para asignar el siguiente sin colisión).
    // ⚠️ No usamos currentChildren+1: si el operador borró una caja
    // intermedia, currentChildren+1 caería en un box_number ya usado y
    // generaría un tracking_internal duplicado → UNIQUE violation → 500.
    const c = await client.query(
      `SELECT COUNT(*)::int AS n,
              COALESCE(MAX(box_number), 0)::int AS mx
         FROM packages WHERE master_id = $1`,
      [masterId]
    );
    const currentChildren = c.rows[0].n as number;
    const maxBoxNumber = c.rows[0].mx as number;
    const expectedTotal = master.total_boxes as number;
    if (currentChildren >= expectedTotal) {
      return res.status(400).json({
        error: `Ya se registraron las ${expectedTotal} cajas esperadas`,
      });
    }

    // ── Doble envío del formulario ───────────────────────────────────────────
    // Un toque repetido en "Siguiente" —o una conexión que reintenta— mandaba la
    // MISMA caja dos veces y se creaban dos hijas. A Jair Espinoza (S1708) le
    // pasó el 5-sep: la -0008 y la -0009 nacieron con 43 MILISEGUNDOS de
    // diferencia, con el mismo peso, las mismas medidas y la misma guía de
    // origen. La 0009 viajó; la 0008 se quedó en bodega sin moverse y aun así se
    // le cobró al cliente $1,299.42 (TKT-2026-2605, tarea 531).
    //
    // El criterio es el MISMO FORMULARIO otra vez: guía de origen, peso y las
    // tres medidas idénticas, dentro de 2 segundos. Las dos condiciones hacen
    // falta y la ventana corta es la que de verdad separa:
    //
    //   · solo la guía, 30 s   → 236 capturas buenas frenadas (una guía trae
    //                            varias cajas y se capturan seguidas)
    //   · + medidas, 10 s      → 55, y entre ellas un embarque real de 30 cajas
    //                            idénticas capturadas cada 8 segundos
    //   · + medidas, 2 s       → solo lo que ninguna persona alcanza a teclear
    //
    // Hay que pesar y medir cada caja: la captura legítima más rápida del
    // histórico tardó 7.5 s. La de Jair tardó 44 MILÉSIMAS.
    //
    // Se responde 200 con la caja que ya existe, igual que hace arriba el caso
    // individual: el front ve éxito y avanza, sin registrar dos veces.
    const guiaOrigen = (trackingCourier || '').trim();
    if (guiaOrigen) {
      const repetida = await client.query(
        `SELECT id, tracking_internal, box_number, weight
           FROM packages
          WHERE master_id = $1
            AND TRIM(COALESCE(tracking_provider, '')) = $2
            AND weight = $3::numeric
            AND pkg_length = $4::numeric
            AND pkg_width  = $5::numeric
            AND pkg_height = $6::numeric
            AND created_at > NOW() - INTERVAL '2 seconds'
          ORDER BY id DESC LIMIT 1`,
        [masterId, guiaOrigen, w, l, wd, h]
      );
      if (repetida.rows.length > 0) {
        const ya = repetida.rows[0];
        console.warn(
          `[RECEPCIÓN] doble envío frenado: la guía ${guiaOrigen} ya se capturó hace segundos ` +
          `en el master ${master.tracking_internal} como ${ya.tracking_internal}. No se crea otra caja.`
        );
        return res.status(200).json({
          success: true,
          alreadyExisted: true,
          duplicadoEvitado: true,
          childId: ya.id,
          childTracking: ya.tracking_internal,
          boxNumber: ya.box_number,
          expectedTotal,
          completed: currentChildren >= expectedTotal,
          weight: ya.weight,
        });
      }
    }

    const boxNumber = Math.max(currentChildren, maxBoxNumber) + 1;
    const childTracking = `${master.tracking_internal}-${String(boxNumber).padStart(4, '0')}`;

    // 💰 Calcular costo PO Box para ESTA caja individual usando la misma fórmula
    // que createShipment (calculatePOBoxCost), para que toda hija tenga sus campos
    // canónicos: pobox_service_cost (MXN), pobox_cost_usd, pobox_venta_usd,
    // pobox_tarifa_nivel y registered_exchange_rate.
    let childServiceMxn = 0;
    let childCostUsd: number | null = null;
    let childVentaUsd: number | null = null;
    let childNivel: number | null = null;
    let childTc: number | null = null;
    if ((master.service_type || 'POBOX_USA') === 'POBOX_USA') {
      try {
        const cr = await calculatePOBoxCost(client, [{ weight: w, length: l, width: wd, height: h }], undefined, master.user_id || null);
        childServiceMxn = cr.poboxServiceCost || 0;
        childCostUsd = cr.poboxCostUsd ?? null;
        childVentaUsd = cr.precioVentaUsd ?? null;
        childNivel = cr.nivelTarifa ?? null;
        childTc = cr.registeredExchangeRate || null;
      } catch (calcErr) {
        console.warn('[addBulkBoxToMaster] No se pudo calcular costo PO Box, hija quedará sin valores:', calcErr);
      }
    }

    await client.query('BEGIN');
    // pobox_service_cost = VENTA MXN (= venta_usd × tc); pobox_provider_cost_* = COSTO INTERNO
    const childVentaMxn = (childVentaUsd || 0) * (childTc || 0);
    const r = await client.query(
      `INSERT INTO packages
        (user_id, box_id, tracking_internal, tracking_provider, description, weight,
         pkg_length, pkg_width, pkg_height, status,
         is_master, master_id, box_number, total_boxes, carrier,
         destination_country, destination_city, destination_address,
         service_type, warehouse_location,
         pobox_service_cost, pobox_cost_usd, pobox_venta_usd, pobox_tarifa_nivel, registered_exchange_rate,
         pobox_provider_cost_mxn, pobox_provider_cost_usd, origin_carrier)
       VALUES ($1, $2, $3, $4, $5, $6,
               $7, $8, $9, $10,
               false, $11, $12, $13, $14,
               $15, $16, $17,
               $18, $19,
               $20, $21, $22, $23, $24,
               $25, $26, $27)
       RETURNING id, tracking_internal, weight, pkg_length, pkg_width, pkg_height`,
      [
        master.user_id,
        master.box_id,
        childTracking,
        trackingCourier || null,
        'Hidalgo TX - Recepción en serie',
        w,
        l, wd, h,
        master.status,
        masterId,
        boxNumber,
        expectedTotal,
        master.carrier || 'BODEGA',
        master.destination_country || 'México',
        master.destination_city || 'En Bodega',
        master.destination_address || 'Pendiente de asignar',
        master.service_type || 'POBOX_USA',
        master.warehouse_location || 'usa_pobox',
        childVentaMxn,         // pobox_service_cost (VENTA MXN)
        childCostUsd,          // pobox_cost_usd (legacy = costo interno USD)
        childVentaUsd,
        childNivel,
        childTc,
        childServiceMxn,       // pobox_provider_cost_mxn (COSTO INTERNO MXN)
        childCostUsd,          // pobox_provider_cost_usd (COSTO INTERNO USD)
        cleanOriginCarrier,    // origin_carrier (Amazon, DHL, UPS, FedEx, Walmart...)
      ]
    );

    // Si el cliente ya puso instrucciones al master mientras bodega seguía
    // capturando cajas, la caja nueva las hereda. La propagación solo alcanza a
    // las hijas que ya existían: US-0004828505 recibió instrucciones a las
    // 22:19 y las cajas 14 y 15 se capturaron a las 22:19 y 22:21; quedaron sin
    // dirección y no pudieron salir con las otras 13 (tarea 593).
    await client.query(
      `UPDATE packages c
          SET assigned_address_id = m.assigned_address_id,
              national_carrier = m.national_carrier,
              is_collect = m.is_collect,
              collect_carrier = m.collect_carrier,
              needs_instructions = FALSE,
              instructions_assigned_by_id = m.instructions_assigned_by_id,
              instructions_assigned_at = m.instructions_assigned_at
         FROM packages m
        WHERE c.id = $1 AND m.id = $2 AND m.assigned_address_id IS NOT NULL`,
      [r.rows[0].id, masterId]
    );

    // Sincronizar el master sumando hijas (peso + venta + costo proveedor)
    await client.query(
      `UPDATE packages SET
         weight                  = COALESCE((SELECT SUM(weight)                  FROM packages WHERE master_id = $1), 0),
         pobox_service_cost      = COALESCE((SELECT SUM(pobox_service_cost)      FROM packages WHERE master_id = $1), 0),
         pobox_provider_cost_mxn = COALESCE((SELECT SUM(pobox_provider_cost_mxn) FROM packages WHERE master_id = $1), 0),
         pobox_provider_cost_usd = COALESCE((SELECT SUM(pobox_provider_cost_usd) FROM packages WHERE master_id = $1), 0),
         pobox_cost_usd          = COALESCE((SELECT SUM(pobox_provider_cost_usd) FROM packages WHERE master_id = $1), 0),
         pobox_venta_usd         = COALESCE((SELECT SUM(pobox_venta_usd)         FROM packages WHERE master_id = $1), 0),
         updated_at = NOW()
       WHERE id = $1`,
      [masterId]
    );

    await client.query('COMMIT');

    // Cargar nombre del cliente
    let clientName = 'SIN CLIENTE';
    let clientBoxId = master.box_id || 'PENDIENTE';
    if (master.user_id) {
      const u = await pool.query('SELECT full_name FROM users WHERE id = $1', [master.user_id]);
      if (u.rows.length > 0) clientName = u.rows[0].full_name;
    } else if (master.box_id) {
      const lg = await pool.query('SELECT full_name FROM legacy_clients WHERE box_id = $1', [master.box_id]);
      if (lg.rows.length > 0) clientName = lg.rows[0].full_name;
    }

    const child = r.rows[0];
    const label = {
      boxNumber,
      totalBoxes: expectedTotal,
      tracking: child.tracking_internal,
      labelCode: child.tracking_internal,
      masterTracking: master.tracking_internal,
      isMaster: false,
      weight: parseFloat(child.weight),
      dimensions: formatDimensions(parseFloat(child.pkg_length), parseFloat(child.pkg_width), parseFloat(child.pkg_height)),
      clientName,
      clientBoxId,
      description: 'Hidalgo TX',
      receivedAt: new Date().toISOString(),
      trackingCourier: trackingCourier || null,
      originCarrier: cleanOriginCarrier || null,
    };

    return res.status(201).json({
      success: true,
      childId: child.id,
      childTracking: child.tracking_internal,
      boxNumber,
      totalBoxes: expectedTotal,
      remaining: expectedTotal - boxNumber,
      label,
      masterId,
    });
  } catch (error: any) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Error addBulkBoxToMaster:', error);
    return res.status(500).json({ error: error.message || 'Error al agregar caja' });
  } finally {
    client.release();
  }
};

/**
 * DELETE /api/packages/bulk-master/:masterId/child/:childId
 * Elimina una caja hija de un master en serie (recepción multi-caja).
 * Útil cuando el operador se equivoca al capturar una guía y necesita
 * borrarla para volver a registrarla. Libera el cupo en el contador del
 * master (currentChildren < total_boxes) para permitir agregar de nuevo.
 *
 * Caso especial: si masterId === childId y es placeholder individual
 * (is_master=false, total_boxes=1) con weight>0, se "revierte" la captura
 * dejando weight=0 y dimensiones=NULL para que pueda recapturarse.
 */
export const removeBulkBoxFromMaster = async (req: Request, res: Response): Promise<any> => {
  const client = await pool.connect();
  try {
    const masterId = parseInt(String(req.params.masterId), 10);
    const childId = parseInt(String(req.params.childId), 10);
    if (!Number.isFinite(masterId) || !Number.isFinite(childId)) {
      return res.status(400).json({ error: 'masterId/childId inválidos' });
    }

    // Cargar paquete a eliminar
    const c = await client.query(
      `SELECT id, master_id, is_master, total_boxes, tracking_internal, weight, broker_receipt_id
         FROM packages WHERE id = $1`,
      [childId]
    );
    if (c.rows.length === 0) return res.status(404).json({ error: 'Caja no encontrada' });
    const child = c.rows[0];

    // 🧑‍💼 BROKER: paquete individual de una sesión broker (broker_receipt_id =
    // anchor) que NO es el propio anchor → se borra directamente (no es hija).
    if (child.broker_receipt_id != null && child.id !== child.broker_receipt_id && child.broker_receipt_id === masterId) {
      await client.query('BEGIN');
      const relatedTablesBk = ['caja_chica_aplicacion_pagos', 'delivery_documents', 'china_status_history', 'package_history'];
      for (const t of relatedTablesBk) {
        try { await client.query(`DELETE FROM ${t} WHERE package_id = $1`, [childId]); } catch { /* tabla ausente */ }
      }
      await client.query('DELETE FROM packages WHERE id = $1', [childId]);
      await client.query('COMMIT');
      const cnt = await client.query(
        `SELECT COUNT(*)::int AS n FROM packages WHERE broker_receipt_id = $1`,
        [masterId]
      );
      return res.json({
        success: true,
        removedId: childId,
        removedTracking: child.tracking_internal,
        currentChildren: cnt.rows[0].n as number,
        isBroker: true,
      });
    }

    // Caso individual placeholder: revertir captura sin borrar la fila
    if (masterId === childId && child.is_master === false && Number(child.total_boxes) === 1) {
      await client.query('BEGIN');
      await client.query(
        `UPDATE packages SET
           weight = 0,
           pkg_length = NULL,
           pkg_width = NULL,
           pkg_height = NULL,
           tracking_provider = NULL,
           origin_carrier = NULL,
           pobox_service_cost = 0,
           pobox_cost_usd = NULL,
           pobox_venta_usd = NULL,
           pobox_tarifa_nivel = NULL,
           pobox_provider_cost_mxn = NULL,
           pobox_provider_cost_usd = NULL,
           updated_at = NOW()
         WHERE id = $1`,
        [childId]
      );
      await client.query('COMMIT');
      return res.json({
        success: true,
        reverted: true,
        currentChildren: 0,
        expectedTotal: 1,
        message: 'Captura individual revertida',
      });
    }

    // Caso multi-caja: el child debe pertenecer al master
    if (child.master_id !== masterId) {
      return res.status(400).json({ error: 'La caja no pertenece a este master' });
    }
    if (child.is_master === true) {
      return res.status(400).json({ error: 'No se puede borrar un master desde este endpoint' });
    }

    await client.query('BEGIN');

    // Borrar relaciones primero
    const relatedTables = [
      'caja_chica_aplicacion_pagos',
      'delivery_documents',
      'china_status_history',
      'package_history',
    ];
    for (const t of relatedTables) {
      try {
        await client.query(`DELETE FROM ${t} WHERE package_id = $1`, [childId]);
      } catch {
        // tabla puede no existir en algún ambiente
      }
    }
    await client.query('DELETE FROM packages WHERE id = $1', [childId]);

    // Contar hijos restantes
    const r = await client.query(
      `SELECT COUNT(*)::int AS n FROM packages WHERE master_id = $1`,
      [masterId]
    );
    const currentChildren = r.rows[0].n as number;

    // Si era la última caja del master, eliminar también el master vacío
    let masterDeleted = false;
    if (currentChildren === 0) {
      try {
        for (const t of relatedTables) {
          try {
            await client.query(`DELETE FROM ${t} WHERE package_id = $1`, [masterId]);
          } catch {}
        }
        await client.query('DELETE FROM packages WHERE id = $1 AND is_master = true', [masterId]);
        masterDeleted = true;
      } catch (mErr) {
        console.warn('[removeBulkBoxFromMaster] No se pudo borrar master vacío:', mErr);
      }
    }

    await client.query('COMMIT');

    // total esperado (puede que el master ya no exista)
    let expectedTotal: number | null = null;
    if (!masterDeleted) {
      const tb = await client.query(`SELECT total_boxes FROM packages WHERE id = $1`, [masterId]);
      expectedTotal = tb.rows[0]?.total_boxes ?? null;
    }

    return res.json({
      success: true,
      removedId: childId,
      removedTracking: child.tracking_internal,
      currentChildren,
      expectedTotal,
      masterDeleted,
    });
  } catch (error: any) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Error removeBulkBoxFromMaster:', error?.message || error);
    return res.status(500).json({ error: error.message || 'Error al eliminar caja' });
  } finally {
    client.release();
  }
};

/**
 * POST /api/packages/bulk-master/:masterId/notify-reception
 * Dispara las notificaciones al cliente/asesores cuando el wizard de recepción
 * se completa exitosamente. Se llama desde el frontend al finalizar el embarque.
 */
export const notifyBulkMasterReception = async (req: Request, res: Response): Promise<any> => {
  try {
    const masterId = parseInt(String(req.params.masterId), 10);
    if (!Number.isFinite(masterId)) return res.status(400).json({ error: 'masterId inválido' });

    const m = await pool.query(
      `SELECT p.id, p.tracking_internal, p.tracking_provider, p.user_id, p.box_id,
              p.is_master, p.total_boxes,
              u.full_name, u.notif_push, u.notif_whatsapp, u.notif_pobox AS notif_service,
              u.phone, u.phone_verified, u.whatsapp_verified
       FROM packages p
       LEFT JOIN users u ON u.id = p.user_id
       WHERE p.id = $1`,
      [masterId]
    );
    if (m.rows.length === 0) return res.status(404).json({ error: 'Master no encontrado' });
    const pkg = m.rows[0];
    const savedTracking = pkg.tracking_internal;

    // 🔢 Reconciliar el total de cajas con lo REALMENTE capturado al finalizar.
    // El wizard arranca con un "total esperado" (startBulkMaster) que puede ser
    // mayor a las cajas que de verdad llegaron, y updateBulkMaster deja subir ese
    // esperado. Si se finaliza con menos cajas, el master quedaba con el conteo
    // fantasma: etiquetas "N de 32" para 2 cajas y, peor, el flete nacional de
    // última milla se sellaba después como 32×tarifa (TKT-2026-4130: 2 cajas con
    // $12,800). Al cerrar la recepción, las hijas capturadas SON el total final,
    // así que bajamos total_boxes a ese conteo (nunca lo subimos) antes de que
    // cualquier cotización lo use. El flete aún no está sellado aquí (se pone al
    // asignar instrucciones), así que basta con dejar el conteo correcto.
    if (pkg.is_master === true) {
      try {
        const cc = await pool.query(`SELECT COUNT(*)::int AS n FROM packages WHERE master_id = $1`, [masterId]);
        const realChildren = Number(cc.rows[0]?.n || 0);
        if (realChildren > 0 && realChildren < Number(pkg.total_boxes || 0)) {
          await pool.query(`UPDATE packages SET total_boxes = $2, updated_at = NOW() WHERE id = $1`, [masterId, realChildren]);
          await pool.query(`UPDATE packages SET total_boxes = $2, updated_at = NOW() WHERE master_id = $1`, [masterId, realChildren]);
          console.log(`🔢 [Bulk] ${savedTracking}: total_boxes ${pkg.total_boxes} → ${realChildren} (cajas realmente capturadas al finalizar)`);
        }
      } catch (reconErr: any) {
        console.warn('[Bulk] no se pudo reconciliar total_boxes al finalizar:', reconErr?.message || reconErr);
      }
    }

    if (pkg.user_id) {
      const notifTitle = '📦 Paquete recibido · PO Box USA';
      const notifBody = `Tu paquete ${savedTracking} llegó a la bodega.`;
      const notifData = { screen: 'Home', tracking: savedTracking };

      const { createCustomNotification } = await import('./notificationController');
      await createCustomNotification(pkg.user_id, notifTitle, notifBody, 'info', 'package', notifData);

      if (pkg.notif_push !== false && pkg.notif_service !== false) {
        const { sendPushToUsers } = await import('./pushService');
        await sendPushToUsers([pkg.user_id], { title: notifTitle, body: notifBody, data: notifData, notificationType: 'package_received' }).catch(() => {});
      }

      const wantWhatsapp = pkg.notif_whatsapp !== false && pkg.notif_service !== false && pkg.phone;
      if (wantWhatsapp) {
        const { sendPoboxReceptionNotification } = await import('./whatsappService').catch(() => ({ sendPoboxReceptionNotification: undefined })) as any;
        if (typeof sendPoboxReceptionNotification === 'function') {
          const firstName = (pkg.full_name || '').split(' ')[0] || 'Cliente';
          const childRows = await pool.query(
            `SELECT COUNT(*) as total, MIN(tracking_provider) as guia_origen
             FROM packages WHERE master_id = $1 OR broker_receipt_id = $1`,
            [masterId]
          );
          const totalCajas = parseInt(childRows.rows[0]?.total || '0', 10) || 1;
          // Para 1 caja: usa guía de hijo si existe, si no la del propio paquete
          const guiaOrigen = totalCajas === 1
            ? (childRows.rows[0]?.guia_origen || pkg.tracking_provider || null)
            : null;
          await sendPoboxReceptionNotification(pkg.phone, firstName, savedTracking, totalCajas, guiaOrigen).catch(() => {});
        }
      }
    } else {
      // Sin cliente: notificar a asesores
      const goRows = await pool.query(
        `SELECT MIN(tracking_provider) as guia_origen FROM packages WHERE master_id = $1 OR broker_receipt_id = $1`,
        [masterId]
      );
      const guiaOrigen = goRows.rows[0]?.guia_origen || pkg.tracking_provider || null;
      const origenStr = guiaOrigen ? ` · Guía origen: ${guiaOrigen}` : '';

      const notifTitle = '📦 Guía sin identificar · PO Box USA';
      const notifBody = `${savedTracking}${origenStr} — Sin cliente asignado`;
      const notifData = { screen: 'AdvisorPackages', filter: 'unidentified', tracking: savedTracking, guia_origen: guiaOrigen };

      const nr = await pool.query(`SELECT id FROM users WHERE role IN ('asesor','sub_advisor','advisor')`);
      const { createCustomNotification } = await import('./notificationController');
      await Promise.all(nr.rows.map((row: any) =>
        createCustomNotification(row.id, notifTitle, notifBody, 'info', 'search', notifData)
      )).catch(() => {});

      import('./pushService').then(({ sendPushToRole }) => {
        sendPushToRole(['asesor', 'sub_advisor', 'advisor'], { title: notifTitle, body: notifBody, data: notifData, notificationType: 'package_unassigned' }).catch(() => {});
      }).catch(() => {});
    }

    return res.json({ success: true });
  } catch (error: any) {
    console.error('❌ Error notifyBulkMasterReception:', error);
    return res.status(500).json({ error: error.message || 'Error al notificar' });
  }
};

/**
 * DELETE /api/packages/bulk-master/:masterId/cancel
 * Cancela y elimina un master (y sus hijas) cuando el wizard se cierra
 * antes de completarse. No envía ninguna notificación al cliente.
 */
export const cancelBulkMaster = async (req: Request, res: Response): Promise<any> => {
  const client = await pool.connect();
  try {
    const masterId = parseInt(String(req.params.masterId), 10);
    if (!Number.isFinite(masterId)) return res.status(400).json({ error: 'masterId inválido' });

    await client.query('BEGIN');
    // Borrar hijas primero (FK), luego el master
    await client.query(`DELETE FROM packages WHERE master_package_id = $1`, [masterId]);
    // Broker: borrar también los paquetes individuales de la sesión (excepto el
    // anchor, que se borra abajo por id). broker_receipt_id agrupa la sesión.
    await client.query(`DELETE FROM packages WHERE broker_receipt_id = $1 AND id <> $1`, [masterId]);
    const r = await client.query(`DELETE FROM packages WHERE id = $1 RETURNING tracking_internal`, [masterId]);
    await client.query('COMMIT');

    if (r.rowCount === 0) return res.status(404).json({ error: 'Master no encontrado' });
    return res.json({ success: true, deletedTracking: r.rows[0].tracking_internal });
  } catch (error: any) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Error cancelBulkMaster:', error);
    return res.status(500).json({ error: error.message || 'Error al cancelar master' });
  } finally {
    client.release();
  }
};

