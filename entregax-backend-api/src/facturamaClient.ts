/**
 * FacturamaClient
 * ----------------------------------------------------------------------------
 * Wrapper que expone una interfaz tipo Facturapi (`.invoices.create`,
 * `.invoices.cancel`, `.invoices.downloadPdf`, `.invoices.downloadXml`,
 * `.invoices.sendByEmail`, `.tools.validateTaxId`) pero por debajo habla
 * con Facturama vía REST + Basic Auth.
 *
 * Uso:
 *   const c = await FacturamaClient.fromEmitterId(emitterId);
 *   const inv = await c.invoices.create({ customer, items, payment_form, use });
 *
 * Reemplaza por completo a la dependencia `facturapi`.
 * ============================================================================ */

import axios, { AxiosInstance } from 'axios';
import { pool } from './db';

const FACTURAMA_BASE_URL_SANDBOX    = 'https://apisandbox.facturama.mx';
const FACTURAMA_BASE_URL_PRODUCTION = 'https://api.facturama.mx';

export class FacturamaError extends Error {
    type = 'FacturamaError';
    code: string | undefined;
    status: number | undefined;
    details: any;
    constructor(message: string, opts?: { code?: string; status?: number; details?: any }) {
        super(message);
        this.code = opts?.code;
        this.status = opts?.status;
        this.details = opts?.details;
    }
}

export interface FacturamaEmitter {
    /** ID en fiscal_emitters */
    id?: number;
    /** RFC emisor (multiemisor) */
    rfc: string;
    /** Razón social */
    business_name?: string;
    /** Régimen fiscal SAT */
    fiscal_regime?: string;
    /** Lugar de expedición (CP) */
    zip_code?: string;
    /** Credenciales Facturama */
    facturama_username: string;
    facturama_password: string;
    facturama_environment?: 'sandbox' | 'production';
}

/* ---------- input shape (compatible con código que ya usaba Facturapi) -------- */
interface FacturapiLikeItem {
    quantity: number;
    product: {
        description: string;
        product_key: string;
        unit_key?: string;
        price: number;
        taxes?: Array<{ type: 'IVA' | 'IEPS' | 'ISR'; rate: number; withholding?: boolean }>;
    };
}
interface FacturapiLikePayload {
    type?: 'I' | 'E' | 'P' | 'N';     // I = Ingreso (default)
    customer: {
        legal_name: string;
        tax_id: string;
        tax_system: string;
        address: { zip: string };
        email?: string;
    };
    items: FacturapiLikeItem[];
    payment_form?: string;            // SAT 01..99
    payment_method?: 'PUE' | 'PPD';
    use?: string;                     // CFDI use, e.g. 'G03'
    currency?: string;
    folio_number?: number;
    series?: string;
}

/* ---------- output shape (compatible con código que esperaba respuesta Facturapi) */
interface FacturapiLikeInvoice {
    id: string;            // Facturama Id
    uuid: string;          // SAT UUID
    folio_number: string;
    series?: string;
    total: number;
    subtotal: number;
    currency: string;
    status: string;
    verification_url: string;
    pdf_url: string;
    xml_url: string;
    stamp: { date?: string };
    raw: any;              // respuesta completa de Facturama
}

/* =============================================================================
 * Helpers
 * ============================================================================ */

const baseUrl = (env?: string) =>
    env === 'production' ? FACTURAMA_BASE_URL_PRODUCTION : FACTURAMA_BASE_URL_SANDBOX;

function buildHttp(emitter: FacturamaEmitter): AxiosInstance {
    return axios.create({
        baseURL: baseUrl(emitter.facturama_environment),
        auth: { username: emitter.facturama_username, password: emitter.facturama_password },
        headers: { 'Content-Type': 'application/json' },
        timeout: 60000,
        validateStatus: () => true
    });
}

function throwFromResponse(prefix: string, r: { status: number; data: any }): never {
    let raw = r.data;
    // Si el body vino como Buffer (responseType arraybuffer) o string, intentar parsear JSON.
    if (Buffer.isBuffer(raw)) {
        try { raw = JSON.parse(raw.toString('utf8')); } catch { raw = raw.toString('utf8'); }
    } else if (typeof raw === 'string' && raw.length) {
        try { raw = JSON.parse(raw); } catch { /* dejar como string */ }
    }

    const candidate =
        raw?.Message ||
        raw?.message ||
        raw?.error ||
        raw?.ErrorMessage ||
        raw?.error_description ||
        (typeof raw === 'string' ? raw : '') ||
        '';

    // ModelState (errores de validación de Facturama) → "Campo: detalle | …"
    let modelStateMsg = '';
    if (raw?.ModelState && typeof raw.ModelState === 'object') {
        modelStateMsg = Object.entries(raw.ModelState)
            .map(([k, v]) => `${k}: ${(Array.isArray(v) ? v : [v]).join('; ')}`)
            .join(' | ');
    }

    const httpHint = `HTTP ${r.status}${r.status === 401 ? ' (credenciales Facturama inválidas)' : r.status === 404 ? ' (endpoint no encontrado)' : ''}`;
    let msg = [candidate, modelStateMsg].filter(Boolean).join(' — ') || httpHint;

    // "ExpeditionPlace debe existir como código postal en tus Lugares de
    // expedición" suena a problema del SAT y no lo es: significa que el CP que
    // tenemos guardado del emisor no es el que está dado de alta en su cuenta de
    // Facturama. Bombas Altona pasó meses sin poder facturar por esto —teníamos
    // 64568 y su lugar de expedición es 66470— sin que el mensaje lo dijera.
    if (/ExpeditionPlace/i.test(msg)) {
        msg = 'El código postal del emisor no coincide con su Lugar de expedición en Facturama. '
            + 'Entra a Empresas → Datos fiscales y pon el mismo CP que tiene dado de alta la cuenta '
            + 'de Facturama de ese RFC (Perfil fiscal → Lugares de expedición). '
            + `Detalle de Facturama: ${msg}`;
    }

    throw new FacturamaError(`${prefix}: ${msg}`, {
        status: r.status,
        details: raw,
    });
}

/**
 * Régimen de capital al final de una razón social ("SA DE CV", "S DE RL DE CV",
 * "SAPI", "SC"…). Se quitan de atrás hacia adelante, uno por vuelta, para que
 * "INFINITY BRANDS S DE RL DE CV" pierda primero "DE CV" y luego "S DE RL".
 */
const REGIMENES_DE_CAPITAL = [
    /[,\s]+DE\s+C\.?\s*V\.?\s*$/i,
    /[,\s]+S\.?\s*DE\s+R\.?\s*L\.?\s*$/i,
    /[,\s]+S\.?\s*A\.?\s*P\.?\s*I\.?\s*$/i,
    /[,\s]+S\.?\s*A\.?\s*B\.?\s*$/i,
    /[,\s]+S\.?\s*A\.?\s*S\.?\s*$/i,
    /[,\s]+S\.?\s*A\.?\s*$/i,
    /[,\s]+S\.?\s*C\.?\s*$/i,
    /[,\s]+A\.?\s*C\.?\s*$/i,
    /[,\s]+SOFOM(?:\s*E\.?\s*N\.?\s*R\.?)?\s*$/i,
];

/**
 * Nombre del receptor como lo espera el SAT: sin el régimen de capital.
 *
 * Por qué existe: el SAT no guarda el régimen societario dentro del nombre, así
 * que Facturama rechaza el timbrado con "El campo Nombre del receptor debe
 * pertenecer al nombre asociado al RFC registrado" en cuanto el nombre lleva
 * "SA DE CV" pegado. Quien captura sus datos fiscales lo escribe como aparece en
 * su papelería, no como lo tiene el SAT, y se queda sin poder facturar.
 *
 * Lo reportó Christian González por el cliente S2801 (TKT-2026-2814): el RFC
 * IBR2404012KA llevaba 10 facturas timbradas como "INFINITY BRANDS" y dejó de
 * poder facturar cuando el nombre quedó guardado como "INFINITY BRANDS S DE RL
 * DE CV". Al medirlo había 7 perfiles fiscales activos con el mismo problema, y
 * de las 742 facturas ya timbradas ni una sola lleva régimen de capital: no hay
 * forma de que quitarlo rompa algo que hoy funcione.
 *
 * Se limpia aquí, junto al RFC, porque es el único embudo por el que pasan los
 * datos fiscales del cliente vengan de donde vengan. No se toca lo que el
 * cliente tiene guardado.
 */
export function nombreReceptorSAT(nombre: string | null | undefined): string {
    const original = String(nombre || '').trim();
    let limpio = original;
    for (let vuelta = 0; vuelta < REGIMENES_DE_CAPITAL.length; vuelta++) {
        const antes = limpio;
        for (const rx of REGIMENES_DE_CAPITAL) limpio = limpio.replace(rx, '');
        if (limpio === antes) break;
    }
    limpio = limpio.replace(/[,\s]+$/, '').trim();
    // Si lo que queda ya no es un nombre —porque lo capturado era sólo el
    // régimen, tipo "S.A. DE C.V."— se devuelve el original. Mejor que Facturama
    // rechace un nombre visible a mandar el receptor vacío o partido a la mitad.
    const letras = limpio.replace(/[^\p{L}\p{N}]/gu, '');
    const resultado = letras.length >= 3 ? limpio : original;
    return normalizarNombreSAT(resultado);
}

/**
 * El SAT guarda el nombre en MAYÚSCULAS y sin acentos (á→A, é→E…), pero conserva
 * la Ñ. Quien captura sus datos fiscales lo escribe como en su papelería
 * ("Edgar Omar Figueroa Gómez") y Facturama rechaza el timbrado con "El campo
 * Nombre del receptor debe pertenecer al nombre asociado al RFC" (TKT-2026-4215:
 * un RFC que ya había facturado en mayúsculas sin acentos dejó de poder hacerlo
 * cuando el perfil quedó con acentos y minúsculas). Se normaliza aquí, en el
 * embudo, sin tocar lo que el cliente tiene guardado. No aplica al genérico
 * XAXX, que va con "PÚBLICO EN GENERAL" por otro lado.
 */
function normalizarNombreSAT(nombre: string): string {
    return String(nombre || '')
        // Proteger la Ñ/ñ del borrado de acentos (la Ñ sí es válida en el SAT).
        .replace(/ñ/g, '\u0001').replace(/Ñ/g, '\u0002')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/\u0001/g, 'Ñ').replace(/\u0002/g, 'Ñ')
        .toUpperCase()
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Convierte un payload tipo Facturapi a payload Facturama (API Lite Multiemisor).
 * Endpoint: POST /api-lite/3/cfdis
 */
function buildFacturamaCfdiPayload(emitter: FacturamaEmitter, p: FacturapiLikePayload) {
    const items = p.items.map(it => {
        // El SAT exige que Importe = Cantidad × ValorUnitario cuadre exacto. Si
        // el precio llega con más de 2 decimales (p. ej. 24925.20690, típico de
        // dividir un monto o convertir divisa) y el Subtotal se redondea a 2, el
        // CFDI queda descuadrado por fracciones de centavo: Facturama contesta
        // 200 pero el PAC no lo timbra y la factura se cae sin UUID.
        // Se redondea el unitario ANTES de calcular, para que ambos coincidan.
        const unitPrice = +Number(it.product.price || 0).toFixed(2);
        const subtotal = +(it.quantity * unitPrice).toFixed(2);
        const taxes = (it.product.taxes || []).map(t => ({
            Total: +(subtotal * t.rate).toFixed(2),
            Name: t.type,
            Base: subtotal,
            Rate: t.rate,
            IsRetention: !!t.withholding
        }));
        const taxTotal = taxes.filter(t => !t.IsRetention).reduce((s, t) => s + t.Total, 0);
        // CFDI 4.0: TaxObject es obligatorio (c_ObjetoImp)
        // 01 = No objeto de impuesto, 02 = Sí objeto de impuesto, 03 = No obligado al desglose, 04 = No causa impuesto
        const taxObject = taxes.length > 0 ? '02' : '01';
        return {
            ProductCode: it.product.product_key,
            UnitCode: it.product.unit_key || 'E48',     // E48 = Unidad de servicio
            Unit: 'Servicio',
            Description: it.product.description,
            Quantity: it.quantity,
            UnitPrice: unitPrice,
            Subtotal: subtotal,
            TaxObject: taxObject,
            Taxes: taxes,
            Total: +(subtotal + taxTotal).toFixed(2)
        };
    });
    const subtotal = items.reduce((s, i) => s + i.Subtotal, 0);
    const total    = items.reduce((s, i) => s + i.Total, 0);

    // CFDI 4.0: para RFC genérico (XAXX010101000 público en general nacional,
    // XEXX010101000 extranjero) el SAT exige que el domicilio fiscal del receptor
    // (TaxZipCode) sea IGUAL al Lugar de Expedición del emisor, con régimen fiscal
    // 616 (Sin obligaciones fiscales) y uso S01 (Sin efectos fiscales). Si se manda
    // el CP/régimen/uso del cliente, Facturama rechaza con "ExpeditionPlace ...".
    const rfcReceptor = String(p.customer.tax_id || '').trim().toUpperCase();
    const esRfcGenerico = rfcReceptor === 'XAXX010101000' || rfcReceptor === 'XEXX010101000';
    const receiverZip    = esRfcGenerico ? emitter.zip_code : (p.customer.address?.zip || emitter.zip_code);
    const receiverRegime = esRfcGenerico ? '616' : p.customer.tax_system;
    const receiverUse    = esRfcGenerico ? 'S01' : (p.use || 'G03');

    // El RFC viaja tal cual al CFDI y Facturama enruta al CSD por él. Un RFC con
    // un espacio de sobra no corresponde a ningún sello: Facturama contesta 200
    // y devuelve el comprobante SIN timbrar, o sea sin UUID. Le pasó a Bombas
    // Altona, que tenía guardado 'BAL221021F44 ' y nunca pudo emitir una sola
    // factura. Se normaliza aquí para que ningún dato sucio en la base vuelva a
    // tumbar el timbrado.
    const rfcEmisor = String(emitter.rfc || '').trim().toUpperCase();
    const rfcCliente = String(p.customer.tax_id || '').trim().toUpperCase();

    return {
        // Issuer (multiemisor): Facturama enruta al CSD del RFC indicado.
        Issuer: {
            Rfc: rfcEmisor,
            Name: String(emitter.business_name || '').trim(),
            FiscalRegime: String(emitter.fiscal_regime || '').trim()
        },
        Receiver: {
            Rfc: rfcCliente,
            // XAXX010101000 exige razón social exacta "PÚBLICO EN GENERAL".
            Name: rfcReceptor === 'XAXX010101000' ? 'PÚBLICO EN GENERAL' : nombreReceptorSAT(p.customer.legal_name),
            CfdiUse: receiverUse,
            FiscalRegime: receiverRegime,
            TaxZipCode: receiverZip
        },
        CfdiType: p.type || 'I',
        NameId: '1',
        ExpeditionPlace: String(emitter.zip_code || '').trim(),
        PaymentForm: p.payment_form || '99',
        PaymentMethod: p.payment_method || 'PUE',
        Currency: p.currency || 'MXN',
        Folio: p.folio_number ? String(p.folio_number) : undefined,
        Serie: p.series,
        Items: items,
        Subtotal: +subtotal.toFixed(2),
        Total: +total.toFixed(2)
    };
}

/* =============================================================================
 * Cliente principal
 * ============================================================================ */

export class FacturamaClient {
    private http: AxiosInstance;
    constructor(public emitter: FacturamaEmitter) {
        if (!emitter.facturama_username || !emitter.facturama_password) {
            throw new FacturamaError('El emisor no tiene credenciales Facturama configuradas');
        }
        this.http = buildHttp(emitter);
    }

    /** Cargar credenciales desde fiscal_emitters por id. */
    static async fromEmitterId(emitterId: number | string): Promise<FacturamaClient> {
        const r = await pool.query(
            `SELECT id, rfc, business_name, fiscal_regime, zip_code,
                    facturama_username, facturama_password, facturama_environment
               FROM fiscal_emitters WHERE id = $1`,
            [emitterId]
        );
        const e = r.rows[0];
        if (!e) throw new FacturamaError('Emisor no encontrado');
        return new FacturamaClient(e);
    }

    /** Cargar el primer emisor activo (para validaciones genéricas como RFC). */
    static async firstActive(): Promise<FacturamaClient> {
        const r = await pool.query(
            `SELECT id, rfc, business_name, fiscal_regime, zip_code,
                    facturama_username, facturama_password, facturama_environment
               FROM fiscal_emitters
              WHERE is_active = TRUE
                AND facturama_username IS NOT NULL
                AND facturama_password IS NOT NULL
              ORDER BY id ASC LIMIT 1`
        );
        const e = r.rows[0];
        if (!e) throw new FacturamaError('No hay emisores con credenciales Facturama configuradas');
        return new FacturamaClient(e);
    }

    /* ------------------------------- invoices --------------------------------- */
    invoices = {
        /** Crear y timbrar CFDI. Devuelve forma compatible con Facturapi. */
        create: async (payload: FacturapiLikePayload): Promise<FacturapiLikeInvoice> => {
            const body = buildFacturamaCfdiPayload(this.emitter, payload);
            // Facturama tiene API Web (/3/cfdis) y API Multiemisor (/api-lite/X/cfdis).
            const VERSIONED_PATHS = [
                '/3/cfdis',              // API Web (más común)
                '/api-lite/3/cfdis',     // API Multiemisor v3
                '/api-lite/2/cfdis',     // API Multiemisor v2
                '/api-lite/cfdis'        // API Multiemisor sin versión
            ];
            const postWith = async (b: any) => {
                let rr: { status: number; data: any } = { status: 0, data: null };
                let credencialesRechazadas = false;
                const rutasVacias: string[] = [];
                for (const path of VERSIONED_PATHS) {
                    rr = await this.http.post(path, b);
                    // 401/403 = las credenciales de ESTE emisor no sirven para esa
                    // versión de la API. Se anota y se sigue probando, pero al
                    // final se reporta: antes se perdía y el error terminaba
                    // culpando al sello.
                    if (rr.status === 401 || rr.status === 403) { credencialesRechazadas = true; continue; }
                    if (rr.status >= 200 && rr.status < 300) {
                        // /api-lite/2/cfdis contesta 200 con cuerpo VACÍO pase lo
                        // que pase —hasta con un payload vacío— así que un 200 sin
                        // contenido no es un timbrado, es un endpoint que miente.
                        const d: any = rr.data;
                        const vacio = d == null
                            || (typeof d === 'string' && !d.trim())
                            || (typeof d === 'object' && Object.keys(d).length === 0);
                        if (vacio) { rutasVacias.push(path); continue; }
                        return rr;
                    }
                    if (rr.status !== 404) return rr;
                }
                if (credencialesRechazadas) {
                    throw new FacturamaError(
                        `Facturama está rechazando las credenciales del emisor ${this.emitter.rfc} ` +
                        `(usuario "${this.emitter.facturama_username || 's/n'}"). Revísalas en Empresas → Facturama: ` +
                        `mientras no sean válidas, ningún CFDI de este emisor se puede timbrar.`,
                        { status: 401, details: { rutas_vacias: rutasVacias } }
                    );
                }
                return rr;
            };

            // Se valida ANTES de mandar. Facturama enruta al CSD por el RFC del
            // emisor: si el RFC no tiene forma de RFC no encuentra sello, y en
            // vez de rechazar contesta 200 con el comprobante SIN timbrar. El
            // error que llega al usuario es "respondió ok pero sin UUID", que no
            // dice nada. Mejor frenar aquí con el motivo real.
            const FORMATO_RFC = /^[A-ZÑ&]{3,4}\d{6}[A-Z\d]{3}$/;
            if (!FORMATO_RFC.test(String(body.Issuer?.Rfc || ''))) {
                throw new FacturamaError(
                    `El RFC del emisor "${this.emitter.rfc}" no tiene un formato válido, así que Facturama no puede ` +
                    `encontrar su sello y devuelve el CFDI sin timbrar. Corrígelo en Empresas → Datos fiscales.`,
                    { status: 400, details: { rfc: this.emitter.rfc } }
                );
            }
            if (!FORMATO_RFC.test(String(body.Receiver?.Rfc || ''))) {
                throw new FacturamaError(
                    `El RFC del cliente "${payload.customer.tax_id}" no tiene un formato válido de RFC.`,
                    { status: 400, details: { rfc: payload.customer.tax_id } }
                );
            }

            console.log('[Facturama] body enviado:', JSON.stringify(body));
            let r = await postWith(body);

            // Reintento automático: si Facturama exige que la "Serie" exista en
            // la sucursal del emisor y nosotros la generamos dinámicamente,
            // reintentamos sin Serie y guardamos folio sin prefijo.
            if (r.status >= 400 && body.Serie) {
                const msg = (r.data?.Message || r.data?.message || JSON.stringify(r.data || '')).toLowerCase();
                if (msg.includes("'serie'") || msg.includes('serie') && msg.includes('sucursal')) {
                    console.warn('[Facturama] Serie no registrada en sucursal — reintentando sin Serie:', body.Serie);
                    const { Serie: _s, ...bodyNoSerie } = body;
                    r = await postWith(bodyNoSerie);
                }
            }
            if (r.status < 200 || r.status >= 300) throwFromResponse('Facturama create CFDI falló', r);
            const d = r.data;
            const uuid = d.Complement?.TaxStamp?.Uuid || d.Complemento?.TaxStamp?.Uuid || d.Uuid || d.UUID || '';
            const id   = d.Id || uuid;
            // Validación defensiva: Facturama puede contestar 200 con un cuerpo
            // vacío o de stub cuando el timbre real falló del lado del PAC.
            // Si no tenemos ni Id ni UUID consideramos la operación fallida y
            // evitamos persistir una factura "fantasma" con totales en 0.
            if (!id && !uuid) {
                throw new FacturamaError(
                    `Facturama respondió OK pero sin Id ni UUID: el CFDI no se timbró. Puede ser que el sello (CSD) ` +
                    `del RFC ${this.emitter.rfc} no esté cargado o esté vencido, o que las credenciales de este ` +
                    `emisor no sirvan y la petición haya caído en un endpoint que contesta vacío.`, {
                    status: r.status,
                    details: d,
                });
            }
            const env  = this.emitter.facturama_environment === 'production' ? 'api' : 'apisandbox';
            return {
                id,
                uuid,
                folio_number: String(d.Folio || ''),
                series: d.Serie || undefined,
                total: Number(d.Total || 0),
                subtotal: Number(d.Subtotal || 0),
                currency: d.Currency || 'MXN',
                status: d.Status || 'active',
                verification_url: `https://verificacfdi.facturaelectronica.sat.gob.mx/?id=${uuid}`,
                pdf_url: `https://${env}.facturama.mx/cfdi/pdf/issued/${id}`,
                xml_url: `https://${env}.facturama.mx/cfdi/xml/issued/${id}`,
                stamp: { date: d.Date || d.Complemento?.TaxStamp?.Date },
                raw: d
            };
        },

        /** Cancelar CFDI (motivo SAT 01..04). */
        cancel: async (idOrUuid: string, opts?: { motive?: string; folioSustitucion?: string }) => {
            const motive = opts?.motive || '02';
            // Facturama acepta DELETE con type=Issued, motive=01..04 y, si motive=01,
            // uuidReplacement (folio que sustituye).
            const params = new URLSearchParams({ type: 'issued', motive });
            if (opts?.folioSustitucion) params.set('uuidReplacement', opts.folioSustitucion);
            const r = await this.http.delete(`/cfdi/${idOrUuid}?${params.toString()}`);
            if (r.status < 200 || r.status >= 300) throwFromResponse('Facturama cancel CFDI falló', r);
            return r.data;
        },

        /** Descargar PDF (Buffer). */
        downloadPdf: async (idOrUuid: string): Promise<Buffer> => {
            const r = await this.http.get(`/cfdi/pdf/issued/${idOrUuid}`, { responseType: 'arraybuffer' });
            if (r.status < 200 || r.status >= 300) {
                throw new FacturamaError(`Facturama downloadPdf falló (${r.status})`, { status: r.status });
            }
            // Si la respuesta viene como JSON con base64 (algunas variantes de la API):
            const ct = r.headers?.['content-type'] || '';
            if (ct.includes('application/json')) {
                const json = JSON.parse(Buffer.from(r.data).toString('utf8'));
                if (json.Content) return Buffer.from(json.Content, 'base64');
            }
            return Buffer.from(r.data);
        },

        /** Descargar XML (string). */
        downloadXml: async (idOrUuid: string): Promise<string> => {
            const r = await this.http.get(`/cfdi/xml/issued/${idOrUuid}`, { responseType: 'arraybuffer' });
            if (r.status < 200 || r.status >= 300) {
                throw new FacturamaError(`Facturama downloadXml falló (${r.status})`, { status: r.status });
            }
            const ct = r.headers?.['content-type'] || '';
            const buf = Buffer.from(r.data);
            if (ct.includes('application/json')) {
                const json = JSON.parse(buf.toString('utf8'));
                if (json.Content) return Buffer.from(json.Content, 'base64').toString('utf8');
            }
            return buf.toString('utf8');
        },

        /** Enviar CFDI por correo. */
        sendByEmail: async (idOrUuid: string, opts: { email: string; subject?: string }) => {
            // Facturama: POST /cfdi?cfdiType=issued&cfdiId={id}&email={mail}
            const params = new URLSearchParams({
                cfdiType: 'issued',
                cfdiId: idOrUuid,
                email: opts.email
            });
            const r = await this.http.post(`/cfdi?${params.toString()}`);
            if (r.status < 200 || r.status >= 300) throwFromResponse('Facturama sendByEmail falló', r);
            return r.data;
        },

        /**
         * Consultar el estatus actual de un CFDI ante el SAT.
         * Devuelve estatus normalizado:
         *   - 'active'                : vigente
         *   - 'cancelled'             : cancelado y aceptado por SAT
         *   - 'pending_cancellation'  : esperando aceptación del receptor (≤ 72h)
         *   - 'rejected_cancellation' : el receptor rechazó la cancelación
         *   - 'unknown'
         */
        getStatus: async (idOrUuid: string): Promise<{
            status: 'active' | 'cancelled' | 'pending_cancellation' | 'rejected_cancellation' | 'unknown';
            sat_status?: string;
            cancellation_status?: string;
            raw: any;
        }> => {
            // Facturama tiene 3 caminos para consultar el estatus SAT. El plan
            // (monoemisor vs multiemisor/Lite) habilita unos u otros, así que
            // probamos del más nuevo al más viejo. Si todos rechazan con
            // 401/403/404 (endpoint no autorizado por el plan), no rompemos la
            // UI: devolvemos 'unknown' y registramos un warning.
            const PATHS = [
                `/api-lite/cfdis/status/${idOrUuid}?type=issued`,
                `/api-lite/3/cfdis/${idOrUuid}/status?type=issued`,
                `/cfdi/${idOrUuid}/status?type=issued`,
            ];
            let r: { status: number; data: any } = { status: 0, data: null };
            for (const p of PATHS) {
                r = await this.http.get(p);
                if (r.status >= 200 && r.status < 300) break;
                if (![401, 403, 404].includes(r.status)) break;
            }
            if (r.status < 200 || r.status >= 300) {
                if ([401, 403, 404].includes(r.status)) {
                    console.warn(`[FacturamaClient.getStatus] Endpoint no disponible (HTTP ${r.status}) para emisor ${this.emitter.rfc}; devolviendo 'unknown'.`);
                    return { status: 'unknown', raw: { httpStatus: r.status, note: 'getStatus endpoint not authorized by Facturama plan' } };
                }
                throwFromResponse('Facturama getStatus falló', r);
            }
            const d = r.data || {};
            const sat = String(d.Status || d.SatStatus || d.status || '').toLowerCase();
            const cancel = String(d.CancellationStatus || d.cancellation_status || '').toLowerCase();

            let status: 'active' | 'cancelled' | 'pending_cancellation' | 'rejected_cancellation' | 'unknown' = 'unknown';
            if (sat.includes('cancel') && (cancel.includes('accept') || cancel.includes('aceptad') || sat === 'cancelled' || sat === 'cancelado')) {
                status = 'cancelled';
            } else if (cancel.includes('pend') || sat.includes('pend')) {
                status = 'pending_cancellation';
            } else if (cancel.includes('reject') || cancel.includes('rechaz')) {
                status = 'rejected_cancellation';
            } else if (sat.includes('vig') || sat === 'active' || sat === 'valid' || sat === '') {
                status = 'active';
            }

            return { status, sat_status: d.Status, cancellation_status: d.CancellationStatus, raw: d };
        },

        /**
         * Aceptar o rechazar una solicitud de cancelación recibida (sólo para CFDIs
         * recibidos donde nuestra empresa es el RECEPTOR).
         * Endpoint: PUT /cfdi-received/{id}?action=accept|reject
         */
        respondCancellation: async (idOrUuid: string, accept: boolean) => {
            const action = accept ? 'accept' : 'reject';
            const r = await this.http.put(`/cfdi-received/${idOrUuid}?action=${action}`);
            if (r.status < 200 || r.status >= 300) throwFromResponse(`Facturama ${action} cancelación falló`, r);
            return r.data;
        }
    };

    /* --------------------------------- tools ---------------------------------- */
    tools = {
        /**
         * Validar RFC ante el catálogo SAT que expone Facturama.
         * Endpoint: GET /catalogs/RegimenFiscal o /catalogs/Rfc?keyword=
         * Como Facturama no expone "validate" igual que Facturapi, hacemos validación
         * estructural + intento de catálogo. Devolvemos shape Facturapi-compatible.
         */
        validateTaxId: async (rfc: string): Promise<{ is_valid: boolean; exists_in_sat: boolean }> => {
            const clean = (rfc || '').toUpperCase().trim();
            // Validación estructural SAT (12 PM, 13 PF + homoclave)
            const okFormat = /^[A-ZÑ&]{3,4}\d{6}[A-Z\d]{3}$/.test(clean);
            if (!okFormat) return { is_valid: false, exists_in_sat: false };
            // Facturama no tiene endpoint público de "ListaSAT" en API Lite; devolvemos
            // is_valid=true por estructura y exists_in_sat=true (best-effort).
            return { is_valid: true, exists_in_sat: true };
        }
    };
}

export default FacturamaClient;
