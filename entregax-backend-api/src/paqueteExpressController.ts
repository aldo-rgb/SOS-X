// ============================================
// PAQUETE EXPRESS API CONTROLLER
// Integración con API de Paquete Express (PQTX)
// Servicios: Cotización, Envío, Impresión, Cancelación, Trazabilidad
// ============================================

import { Request, Response } from 'express';
import axios from 'axios';
import { pool, asegurarColumna } from './db';

// ============================================
// CONFIGURACIÓN
// ============================================
const PQTX_BASE_URL = process.env.PQTX_BASE_URL || 'https://qaglp.paquetexpress.com.mx';

/**
 * Si estamos en producción y nadie puso PQTX_BASE_URL, NO se generan guías.
 *
 * El valor por omisión de arriba apunta a QA. Sin esta guarda, borrar esa
 * variable de Railway no rompía nada visible: el backend arrancaba igual y
 * empezaba a emitir guías de prueba, con números de rastreo que no existen en
 * Paquete Express. Las guías quedan etiquetadas `qa` y ocultas del listado, así
 * que nadie se enteraría hasta que un cliente reclamara que su rastreo no sirve
 * —y para entonces las cajas ya salieron con una etiqueta invalida pegada.
 *
 * Se bloquea solo la generación de guías, que es lo que crea algo falso, y no se
 * tira el proceso entero: que falte la configuración de una paqueteria no es
 * razón para dejar sin cobranza, rastreo ni tickets a todo el sistema. El error
 * dice exactamente qué poner.
 */
const PQTX_QA_POR_OMISION = !process.env.PQTX_BASE_URL
  && String(process.env.NODE_ENV || '').toLowerCase() === 'production';

if (PQTX_QA_POR_OMISION) {
  console.error('[PQTX] ⛔ Falta PQTX_BASE_URL y el valor por omisión es el de QA. '
    + 'No se van a generar guías: saldrían con números de rastreo que no existen. '
    + 'Ponla en Railway con el valor de producción (https://cc.paquetexpress.com.mx) y redespliega.');
}

/**
 * El motivo del rechazo de Paquete Express, legible.
 *
 * `messages` a veces llega como objeto y a veces como lista, así que
 * interpolarlo tal cual dejaba en el log "Error al obtener token PQTX para MTY:
 * [object Object]" — que no dice si la contraseña está mal, si el usuario no
 * existe o si la cuenta está bloqueada, que es justo lo que hay que saber.
 */
function motivoPqtx(v: any): string {
  if (!v) return '';
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v)) return v.map(motivoPqtx).filter(Boolean).join(' · ');
  const directo = v.desTrans || v.message || v.messages || v.description || v.error;
  if (directo && directo !== v) return motivoPqtx(directo);
  if (v.header) return motivoPqtx(v.header);
  try { return JSON.stringify(v).slice(0, 300); } catch { return String(v); }
}

/** Se llama antes de pedirle una guía a Paquete Express. */
function exigirAmbienteConfigurado(): void {
  if (PQTX_QA_POR_OMISION) {
    throw new Error('Paquete Express no está configurado: falta la variable PQTX_BASE_URL. '
      + 'Avisa a sistemas; mientras no se ponga, las guías saldrían con rastreos que no existen.');
  }
}

/**
 * Nombre y contacto para la guía de Paquetexpress: su API rechaza la guía
 * entera si pasan de 50 caracteres ("contacto string is too long, maximum
 * allowed: 50"). Pasó con US-0999901977 (S186), cuyo receptor quedó guardado
 * repetido: "Luis Polanco Norma Rosales Luis Polanco Norma Rosales" (53).
 * Hay otras direcciones legítimas de más de 50 —razones sociales, "y/o"—
 * que fallarían igual.
 *
 * 1) Espacios de sobra fuera. 2) Si el texto es la misma frase dos veces, se
 * queda una. 3) Si aún pasa de 50, se corta en la última palabra completa. La
 * dirección guardada no se toca.
 */
const nombreParaPqtx = (raw: any, fallback = 'CLIENTE'): string => {
  let v = String(raw || '').replace(/\s+/g, ' ').trim();
  const palabras = v.split(' ');
  if (palabras.length >= 2 && palabras.length % 2 === 0) {
    const mitad = palabras.length / 2;
    const a = palabras.slice(0, mitad).join(' '), b = palabras.slice(mitad).join(' ');
    if (a.toLowerCase() === b.toLowerCase()) v = a;
  }
  if (v.length > 50) {
    const corte = v.slice(0, 50);
    const esp = corte.lastIndexOf(' ');
    v = (esp >= 25 ? corte.slice(0, esp) : corte).trim();
  }
  return v || fallback;
};

// Ambiente PQTX actual, derivado de la URL base. Las guías se etiquetan con este
// valor para poder ocultar las de prueba (QA) del listado y sus totales al pasar
// a producción. 'qa' = testing, 'production' = real.
const PQTX_ENV: 'qa' | 'production' = PQTX_BASE_URL.toLowerCase().includes('qa') ? 'qa' : 'production';

// El servicio de impresión de etiquetas (GenCartaPorte) vive en otro host/puerto
// que el resto de la API. En QA es la misma base; en producción PQTX lo expone en
// cc.paquetexpress.com.mx:8082. Configurable con PQTX_LABEL_BASE_URL.
const PQTX_LABEL_BASE_URL = process.env.PQTX_LABEL_BASE_URL || PQTX_BASE_URL;

// PQTX limita el campo `drnr` (número del destinatario) a 15 caracteres y rechaza
// la guía si se excede. A veces exterior_number viene contaminado con texto de la
// calle/colonia (ej. "NA RESIDENCIAL ALTABRISA") y el número real está en el
// interior. Estos helpers extraen el número útil y garantizan <= 15 caracteres.
const extractStreetNumber = (s: string | null | undefined): string => {
  const m = String(s || '').match(/\d+[A-Za-z]?/);
  return m ? m[0] : '';
};
const MAX_DRNR = 15;

/**
 * El numero exterior que va impreso en la guia.
 *
 * Si CABE, va completo. Antes se extraia el primer numero con
 * /\d+[A-Za-z]?/ —digitos y, a lo mucho, UNA letra pegada— y todo lo demas
 * se perdia. Como la letra tiene que ir sin espacio, "185 A" salia "185":
 * exactamente lo que reporto Roman (tarea 854).
 *
 * Y no era solo una letra. Sobre los datos reales, 50 direcciones perdian
 * informacion y 105 guias ya salieron asi:
 *
 *   "Mz. 1, Lt. 10"  → "1"     el domicilio es el lote 10
 *   "Lote D2"        → "2"
 *   "951-Pb"         → "951"   sin la planta baja
 *   "Torre A piso 1" → "1"
 *
 * El repartidor no encuentra "Mz 1" cuando la casa es "Mz 1, Lt 10". El campo
 * admite 15 caracteres: mientras quepa, se manda lo que la persona escribio.
 * Solo cuando no cabe se recurre a extraer el numero, que es mejor que cortar
 * la cadena a la mitad.
 */
const buildDrnr = (extRaw: string | null | undefined, intrRaw: string | null | undefined): string => {
  // "SN", "S/N", "NA", "N/A", "-" son formas de escribir "no tiene". Si se
  // toman al pie de la letra, la guia acaba rotulada "419 INT NA", que no le
  // sirve a nadie.
  const sinDato = (x: string) => ['', 'SN', 'S/N', 'NA', 'N/A', 'NINGUNO', 'NINGUNA', '-', '.']
    .includes(x.toUpperCase().replace(/\s+/g, ''));
  const limpio = (v: any) => { const t = String(v || '').trim(); return sinDato(t) ? '' : t; };
  const ext = limpio(extRaw);
  const intr = limpio(intrRaw);
  const cabe = (x: string) => x.length > 0 && x.length <= MAX_DRNR;

  const juntos = ext && intr ? `${ext} INT ${intr}` : '';
  if (cabe(juntos)) return juntos.toUpperCase();
  if (!intr && cabe(ext)) return ext.toUpperCase();
  if (!ext && cabe(intr)) return intr.toUpperCase();

  // No cabe completo: se cae al numero, que es lo minimo util.
  const en = extractStreetNumber(ext);
  const inn = extractStreetNumber(intr);
  let v: string;
  if (en && inn) v = `${en} INT ${inn}`;
  else if (en) v = en;
  else if (inn) v = inn;                 // exterior sin dígitos → usar el número interior
  else v = ext || intr || 'S/N';         // sin dígitos en ninguno → texto tal cual (se recorta abajo)
  v = v.toUpperCase().trim().slice(0, MAX_DRNR).trim();
  return v || 'S/N';
};
const capDrnr = (raw: string | null | undefined): string => {
  const s = String(raw || '').trim();
  if (!s) return 'S/N';
  if (s.length <= 15) return s.toUpperCase();
  const n = extractStreetNumber(s);
  return ((n || s).toUpperCase().slice(0, 15).trim()) || 'S/N';
};

// Credenciales para cotización (auth diferente)
const PQTX_QUOTE_USER = process.env.PQTX_QUOTE_USER || 'WSQURBANWOD';
const PQTX_QUOTE_PASSWORD = process.env.PQTX_QUOTE_PASSWORD || '1234';
const PQTX_QUOTE_TOKEN = process.env.PQTX_QUOTE_TOKEN || '4DB7391907B749C5E063350AA8C0215D';

// Credenciales para operaciones (login, envíos, cancelaciones, ZPL)
const PQTX_USER = process.env.PQTX_USER || 'WSQURBANWOD';
const PQTX_PASSWORD = process.env.PQTX_PASSWORD || 'UWEyNzczNjI1MCQ=';
const PQTX_BILL_CLIENT_ID = process.env.PQTX_BILL_CLIENT_ID || '27736250';

// Cache del JWT token, UNO POR SUCURSAL: son cuentas distintas.
const tokensPorSucursal = new Map<string, string>();

// ============================================
// HELPER: Obtener JWT Token (con cache)
// ============================================
/**
 * Token de Paquete Express, uno por SUCURSAL.
 *
 * Antes habia una sola cuenta y un solo token cacheado. Con dos cuentas
 * —Monterrey y CDMX— cachear uno solo significaria que la primera sucursal que
 * entrara le prestaria su sesion a la otra, y las guias volverian a salir con
 * la cuenta equivocada. El cache ahora es por sucursal.
 *
 * Se prueban las dos formas de la contrasena (tal cual y codificada) porque
 * quien da de alta una cuenta pega lo que le dieron, sin saber que la de
 * Monterrey esta en base64. Ver `formasDePassword`.
 */
export async function getJwtToken(sucursal: string = 'MTY'): Promise<string> {
  return (await tokenDeSucursal(sucursal)).token;
}

/**
 * El token Y la sucursal cuya cuenta lo emitió, que no siempre es la que se pidió.
 *
 * Paquete Express valida que el `user` que va en el cuerpo de la petición sea el
 * mismo que emitió el JWT: si no, rechaza con "The Claim 'iss' value doesn't
 * match the required one". Así murió la primera guía de CDMX —token de
 * URBAN-MEX, usuario WSQURBANWOD en el cuerpo—, y por eso quien pide el token
 * necesita saber de quién es, no solo el texto.
 */
export async function tokenDeSucursal(sucursal: string = 'MTY'): Promise<{ token: string; sucursal: string }> {
  exigirAmbienteConfigurado();
  const suc = String(sucursal || 'MTY').toUpperCase();
  const enCache = tokensPorSucursal.get(suc);
  if (enCache) return { token: enCache, sucursal: suc };

  const { credencialesDe, formasDePassword } = await import('./pqtxSucursal');
  const cred = credencialesDe(suc);
  const url = `${PQTX_BASE_URL}/RadRestFul/api/rad/loginv1/login`;

  let ultimoError = '';
  const formas = formasDePassword(cred.password);
  for (let i = 0; i < formas.length; i++) {
    const body = { header: { security: { user: cred.user, password: formas[i] } } };
    try {
      const response = await axios.post(url, body, {
        headers: { 'Content-Type': 'application/json' },
        timeout: 15000,
      });
      // La API PQTX responde con header:null y token en body.response.data.token
      const respBody = response.data?.body?.response;
      const token = respBody?.data?.token || respBody;

      let obtenido: string | null = null;
      if (respBody?.success === true && respBody?.data?.token) obtenido = respBody.data.token;
      else if (response.data?.header?.staTrans === 'ok' && typeof token === 'string') obtenido = token;

      if (obtenido) {
        if (i > 0) console.warn(`[PQTX] ${suc}: la contrasena funciono en el segundo formato. Guardada asi esta bien, no hay que cambiarla.`);
        tokensPorSucursal.set(suc, obtenido);
        return { token: obtenido, sucursal: suc };
      }
      ultimoError = motivoPqtx(respBody?.messages) || motivoPqtx(response.data?.header?.desTrans) || 'sin detalle';
    } catch (e: any) {
      ultimoError = motivoPqtx(e?.response?.data) || e?.message || 'error de red';
    }
  }

  // Si la cuenta de la sucursal no entra, se despacha con la de Monterrey antes
  // que dejar a la bodega sin poder generar guías: una credencial mal capturada
  // no debe parar la operación.
  //
  // Se devuelve 'MTY' como sucursal, no la pedida, y quien arma la guía usa esa
  // para TODO —usuario, cliente a facturar y domicilio del remitente—. Mezclar
  // no es una opción: Paquete Express compara el usuario del cuerpo contra el
  // emisor del token y rechaza la guía entera.
  if (suc !== 'MTY') {
    console.error(`[PQTX] ${suc}: no se pudo entrar con el usuario ${cred.user} (${ultimoError}). Se despacha con la cuenta y el domicilio de MTY; revisa PQTX_${suc}_USER y PQTX_${suc}_PASSWORD en Railway.`);
    return tokenDeSucursal('MTY');
  }

  throw new Error(`Error al obtener token PQTX para ${suc} (usuario ${cred.user}): ${ultimoError}`);
}

// ============================================
// 1. LOGIN - Obtener token JWT
// POST /api/admin/paquete-express/login
// ============================================
export async function pqtxLogin(req: Request, res: Response) {
  try {
    const url = `${PQTX_BASE_URL}/RadRestFul/api/rad/loginv1/login`;
    const body = {
      header: {
        security: {
          user: PQTX_USER,
          password: PQTX_PASSWORD
        }
      }
    };

    const response = await axios.post(url, body, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 15000,
    });

    // La API PQTX responde con header:null y token en body.response.data.token
    const respBody = response.data?.body?.response;

    if (respBody?.success === true && respBody?.data?.token) {
      tokensPorSucursal.set('MTY', respBody.data.token);
      res.json({
        success: true,
        token: respBody.data.token,
        message: 'Token obtenido correctamente'
      });
    } else if (response.data?.header?.staTrans === 'ok') {
      const t = response.data.body?.response || null;
      if (t) tokensPorSucursal.set('MTY', t);
      res.json({
        success: true,
        token: t,
        message: 'Token obtenido correctamente'
      });
    } else {
      res.status(400).json({
        success: false,
        error: respBody?.messages || response.data?.header?.desTrans || 'Error al obtener token'
      });
    }
  } catch (error: any) {
    console.error('Error en PQTX login:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
}

// ============================================
// 2. COTIZACIÓN
// POST /api/admin/paquete-express/quote
// Body: { origin, destination, packages, declaredValue }
// ============================================
export async function pqtxQuote(req: Request, res: Response) {
  try {
    const {
      originZipCode,
      originColony = 'CENTRO',
      destZipCode,
      destColony = 'CENTRO',
      packages = [],
      declaredValue = 1000,
      deliveryType = '1',
      services = ['ALL'],
    } = req.body;

    if (!originZipCode || !destZipCode || packages.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere CP origen, CP destino y al menos un paquete'
      });
    }

    const shipments = packages.map((pkg: any, idx: number) => ({
      sequence: idx + 1,
      quantity: pkg.quantity || 1,
      shpCode: pkg.shpCode || '2', // 2 = paquete/caja
      weight: pkg.weight || 1,
      longShip: pkg.length || 30,
      widthShip: pkg.width || 30,
      highShip: pkg.height || 30,
    }));

    const url = `${PQTX_BASE_URL}/WsQuotePaquetexpress/api/apiQuoter/v2/getQuotation`;
    const body = {
      header: {
        security: {
          user: PQTX_QUOTE_USER,
          password: PQTX_QUOTE_PASSWORD,
          type: 1,
          token: PQTX_QUOTE_TOKEN,
        },
        device: {
          appName: 'EntregaX',
          type: 'Web',
          ip: '',
          idDevice: '',
        },
        target: {
          module: 'QUOTER',
          version: '1.0',
          service: 'quoter',
          uri: 'quotes',
          event: 'R',
        },
        output: 'JSON',
        language: null,
      },
      body: {
        request: {
          data: {
            clientAddrOrig: {
              zipCode: originZipCode,
              colonyName: originColony,
            },
            clientAddrDest: {
              zipCode: destZipCode,
              colonyName: destColony,
            },
            services: {
              dlvyType: deliveryType,
              ackType: 'N',
              totlDeclVlue: declaredValue,
              invType: 'A',
              radType: '1',
            },
            otherServices: {
              otherServices: [],
            },
            shipmentDetail: {
              shipments,
            },
            quoteServices: services,
          },
          objectDTO: null,
        },
        response: null,
      },
    };

    const response = await axios.post(url, body, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 20000,
    });

    // La API PQTX v2 responde con header:null y datos en body.response
    const respBody = response.data?.body?.response;
    const quotations = respBody?.data?.quotations;

    if (respBody?.success === true && Array.isArray(quotations)) {
      res.json({
        success: true,
        quotes: quotations,
        origin: respBody.data?.clientAddrOrig,
        destination: respBody.data?.clientAddrDest,
        raw: response.data,
      });
    } else if (response.data?.header?.staTrans === 'ok') {
      // Fallback para formato alternativo
      res.json({
        success: true,
        quotes: response.data.body?.response || [],
        raw: response.data,
      });
    } else {
      res.status(400).json({
        success: false,
        error: normalizePqtxMessages(respBody?.messages) || response.data?.header?.desTrans || 'Error en cotización',
        raw: response.data,
      });
    }
  } catch (error: any) {
    console.error('Error en PQTX cotización:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
}

// ============================================
// HELPER: Normalizar mensajes de error PQTX a string
// ============================================
function normalizePqtxMessages(m: any): string | null {
  if (!m) return null;
  if (typeof m === 'string') return m;
  if (Array.isArray(m)) return m.map((x: any) => (typeof x === 'string' ? x : x?.description || x?.message || JSON.stringify(x))).join(' | ');
  return String(m);
}

// ============================================
// POST /api/admin/paquete-express/ocurre-quote
// Cotiza el envío como Ocurre (entrega en sucursal) cuando no hay cobertura a domicilio
// Si el CP exacto falla, prueba CPs cercanos (±10, ±20, ±30, ±50) para encontrar la sucursal más próxima.
// ============================================
export async function pqtxOcurreQuote(req: Request, res: Response) {
  try {
    const {
      originZipCode,
      originColony = 'CENTRO',
      destZipCode,
      destColony = 'CENTRO',
      packages = [],
      declaredValue = 1000,
    } = req.body;

    if (!originZipCode || !destZipCode || packages.length === 0) {
      return res.status(400).json({ success: false, error: 'Se requiere CP origen, CP destino y al menos un paquete' });
    }

    const shipments = packages.map((pkg: any, idx: number) => ({
      sequence: idx + 1,
      quantity: pkg.quantity || 1,
      shpCode: pkg.shpCode || '2',
      weight: pkg.weight || 1,
      longShip: pkg.length || 30,
      widthShip: pkg.width || 30,
      highShip: pkg.height || 30,
    }));

    const url = `${PQTX_BASE_URL}/WsQuotePaquetexpress/api/apiQuoter/v2/getQuotation`;

    const tryOcurreWithZip = async (zip: string, colony: string) => {
      const body = {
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
              clientAddrOrig: { zipCode: originZipCode, colonyName: originColony },
              clientAddrDest: { zipCode: zip, colonyName: colony },
              services: { dlvyType: '2', ackType: 'N', totlDeclVlue: declaredValue, invType: 'A', radType: '1' },
              otherServices: { otherServices: [] },
              shipmentDetail: { shipments },
              quoteServices: ['ALL'],
            },
            objectDTO: null,
          },
          response: null,
        },
      };
      const resp = await axios.post(url, body, { headers: { 'Content-Type': 'application/json' }, timeout: 15000 });
      const rb = resp.data?.body?.response;
      const quotations = rb?.data?.quotations;
      if (rb?.success === true && Array.isArray(quotations) && quotations.length > 0) {
        return { found: true, quotes: quotations, origin: rb.data?.clientAddrOrig, destination: rb.data?.clientAddrDest };
      }
      return { found: false };
    };

    // 1. Intentar con CP exacto primero
    const exact = await tryOcurreWithZip(destZipCode, destColony);
    if (exact.found) {
      return res.json({ success: true, available: true, quotes: exact.quotes, origin: exact.origin, destination: exact.destination, usedZip: destZipCode });
    }

    // 2. Probar CPs cercanos (±10, ±20, ±30, ±50, ±100) con colonia vacía
    const baseNum = parseInt(destZipCode, 10);
    if (!isNaN(baseNum)) {
      const offsets = [10, -10, 20, -20, 30, -30, 50, -50, 100, -100];
      for (const offset of offsets) {
        const candidateZip = String(baseNum + offset).padStart(5, '0');
        try {
          const result = await tryOcurreWithZip(candidateZip, 'CENTRO');
          if (result.found) {
            return res.json({
              success: true,
              available: true,
              quotes: result.quotes,
              origin: result.origin,
              destination: result.destination,
              usedZip: candidateZip,
              nearestBranch: true,
              originalZip: destZipCode,
            });
          }
        } catch { /* ignorar errores individuales */ }
      }
    }

    // 3. Sin cobertura en ningún CP cercano
    res.json({
      success: true,
      available: false,
      error: 'Sin cobertura Ocurre para este código postal ni en sucursales cercanas',
    });
  } catch (error: any) {
    console.error('Error en PQTX ocurre-quote:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
}

// Busca la sucursal Ocurre más cercana con cobertura para un CP destino (CP exacto
// y luego cercanos ±10..±100). Devuelve el CP a usar o null. Reutilizado por el
// fallback automático cuando no hay entrega a domicilio en la generación de guía.
export async function findNearestOcurreBranch(
  originZip: string,
  destZipCode: string,
  packages: Array<{ weight: number; length?: number; width?: number; height?: number }>
): Promise<{ usedZip: string; nearestBranch: boolean; cityName: string | null } | null> {
  const url = `${PQTX_BASE_URL}/WsQuotePaquetexpress/api/apiQuoter/v2/getQuotation`;
  const shipments = (packages.length ? packages : [{ weight: 1 }]).map((pkg, idx) => ({
    sequence: idx + 1, quantity: 1, shpCode: '2',
    weight: pkg.weight || 1, longShip: pkg.length || 30, widthShip: pkg.width || 30, highShip: pkg.height || 30,
  }));
  const tryZip = async (zip: string, colony: string) => {
    const body = {
      header: {
        security: { user: PQTX_QUOTE_USER, password: PQTX_QUOTE_PASSWORD, type: 1, token: PQTX_QUOTE_TOKEN },
        device: { appName: 'EntregaX', type: 'Web', ip: '', idDevice: '' },
        target: { module: 'QUOTER', version: '1.0', service: 'quoter', uri: 'quotes', event: 'R' },
        output: 'JSON', language: null,
      },
      body: { request: { data: {
        clientAddrOrig: { zipCode: originZip, colonyName: 'CENTRO' },
        clientAddrDest: { zipCode: zip, colonyName: colony },
        services: { dlvyType: '2', ackType: 'N', totlDeclVlue: 1000, invType: 'A', radType: '1' },
        otherServices: { otherServices: [] },
        shipmentDetail: { shipments },
        quoteServices: ['ALL'],
      }, objectDTO: null }, response: null },
    };
    const resp = await axios.post(url, body, { headers: { 'Content-Type': 'application/json' }, timeout: 15000 });
    const rb = resp.data?.body?.response;
    const q = rb?.data?.quotations;
    return (rb?.success === true && Array.isArray(q) && q.length > 0) ? { found: true, dest: rb.data?.clientAddrDest } : { found: false, dest: null };
  };
  try {
    const exact = await tryZip(destZipCode, 'CENTRO');
    if (exact.found) return { usedZip: destZipCode, nearestBranch: false, cityName: exact.dest?.cityName || null };
    const base = parseInt(destZipCode, 10);
    if (!isNaN(base)) {
      for (const off of [10, -10, 20, -20, 30, -30, 50, -50, 100, -100]) {
        const cand = String(base + off).padStart(5, '0');
        try { const r = await tryZip(cand, 'CENTRO'); if (r.found) return { usedZip: cand, nearestBranch: true, cityName: r.dest?.cityName || null }; } catch { /* siguiente */ }
      }
    }
  } catch (e: any) { console.warn('[PQTX] findNearestOcurreBranch:', e?.message); }
  return null;
}

// ============================================
// 3. GENERAR ENVÍO (crear guía)
// POST /api/admin/paquete-express/shipment
// ============================================
export async function pqtxCreateShipment(req: Request, res: Response) {
  try {
    const token = await getJwtToken();
    const {
      // Origen
      originCountry = 'MEXICO',
      originState,
      originMunicipality,
      originCity,
      originColony,
      originZipCode,
      originStreet,
      originNumber,
      originPhone,
      originName,
      originEmail,
      originContact,
      // Destino
      destCountry = 'MEXICO',
      destState = ' ',
      destMunicipality = ' ',
      destCity = ' ',
      destColony,
      destZipCode,
      destStreet,
      destNumber,
      destPhone,
      destName,
      destEmail,
      destContact,
      // Paquete(s)
      packages = [],
      // Servicio
      serviceType = 'STD-T',
      paymentMode = 'PAID',
      paymentType = 'C',
      comment = '',
      reference = '',
      // SAT
      productIdSAT = '01010101',
    } = req.body;

    if (!originZipCode || !destZipCode || packages.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere dirección de origen, destino y al menos un paquete'
      });
    }

    const radSrvcItemDTOList = packages.map((pkg: any) => ({
      srvcId: pkg.type === 'envelope' ? 'ENVELOPES' : 'PACKETS',
      productIdSAT: pkg.productIdSAT || productIdSAT,
      weight: String(pkg.weight || 1),
      volL: String(pkg.length || 30),
      volW: String(pkg.width || 30),
      volH: String(pkg.height || 30),
      cont: pkg.content || 'PAQUETE',
      qunt: String(pkg.quantity || 1),
    }));

    const url = `${PQTX_BASE_URL}/RadRestFul/api/rad/v1/guia`;
    const body = {
      header: {
        security: {
          user: PQTX_USER,
          type: 0,
          token,
        },
        device: {
          appName: null,
          type: null,
          ip: 'entregax',
          idDevice: null,
        },
        target: null,
        output: null,
        language: null,
      },
      body: {
        request: {
          data: [
            {
              billRad: 'REQUEST',
              billClntId: PQTX_BILL_CLIENT_ID,
              pymtMode: paymentMode,
              pymtType: paymentType,
              comt: comment,
              radGuiaAddrDTOList: [
                {
                  addrLin1: originCountry,
                  addrLin3: originState || ' ',
                  addrLin4: originMunicipality || ' ',
                  addrLin5: originCity || ' ',
                  addrLin6: originColony || ' ',
                  zipCode: originZipCode,
                  strtName: originStreet || ' ',
                  drnr: originNumber || 'S/N',
                  phno1: originPhone || '0000000000',
                  phno2: originPhone || '0000000000',
                  clntName: nombreParaPqtx(originName, 'ENTREGAX'),
                  email: originEmail || 'operaciones@entregax.com',
                  contacto: nombreParaPqtx(originContact || originName, 'ENTREGAX'),
                  addrType: 'ORIGIN',
                },
                {
                  addrLin1: destCountry,
                  addrLin3: destState,
                  addrLin4: destMunicipality,
                  addrLin5: destCity,
                  addrLin6: destColony || ' ',
                  zipCode: destZipCode,
                  strtName: destStreet || ' ',
                  drnr: capDrnr(destNumber),
                  phno1: destPhone || '0000000000',
                  phno2: destPhone || '0000000000',
                  clntName: nombreParaPqtx(destName),
                  email: destEmail || '',
                  contacto: nombreParaPqtx(destContact || destName),
                  addrType: 'DESTINATION',
                },
              ],
              radSrvcItemDTOList,
              listSrvcItemDTO: [
                { srvcId: 'EAD', value1: '' },
                { srvcId: 'RAD', value1: '' },
              ],
              typeSrvcId: serviceType,
              listRefs: reference ? [{ grGuiaRefr: reference }] : [],
            },
          ],
          objectDTO: null,
        },
        response: null,
      },
    };

    const response = await axios.post(url, body, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 30000,
    });

    // La API PQTX responde con header:null y datos en body.response.data
    const respBody = response.data?.body?.response;
    const guiaData = respBody?.data || respBody;

    if (respBody?.success === true && respBody?.data) {
      // data puede ser string (número de guía) u objeto con propiedades
      const guiaNo = typeof respBody.data === 'string'
        ? respBody.data
        : (respBody.data.rhGuiaNo || respBody.data.guiaNo || '');
      const folioPorte = typeof respBody.objectDTO === 'string'
        ? respBody.objectDTO
        : '';
      const addData = respBody.additionalData || null;

      // Guardar en DB
      try {
        const totalWeight = packages.reduce((s: number, p: any) => s + (Number(p.weight) || 0) * (Number(p.quantity) || 1), 0);
        const totalPieces = packages.reduce((s: number, p: any) => s + (Number(p.quantity) || 1), 0);
        const userId = (req as any).user?.userId || (req as any).user?.id || null;
        // Guardamos también el REQUEST que mandamos a Paquete Express (token
        // redactado) para la evidencia de certificación.
        const reqLog = JSON.parse(JSON.stringify(body));
        try { if (reqLog.header?.security?.token) reqLog.header.security.token = '***'; } catch { /* noop */ }
        await pool.query(
          `ALTER TABLE pqtx_shipments ADD COLUMN IF NOT EXISTS raw_request JSONB`
        ).catch(() => {});
        await pool.query(
          `ALTER TABLE pqtx_shipments ADD COLUMN IF NOT EXISTS environment TEXT`
        ).catch(() => {});
        await pool.query(
          `INSERT INTO pqtx_shipments (tracking_number, folio_porte, service_type, origin_name, origin_zip_code, origin_city, dest_name, dest_zip_code, dest_city, weight, pieces, subtotal, total, status, created_by, raw_request, raw_response, environment)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'generated',$14,$15,$16,$17)`,
          [guiaNo, folioPorte, serviceType, originName || 'ENTREGAX', originZipCode, originCity || originMunicipality || '', destName || 'CLIENTE', destZipCode, destCity || destMunicipality || '', totalWeight, totalPieces, addData?.subTotlAmnt || null, addData?.totalAmnt || null, userId, JSON.stringify(reqLog), JSON.stringify(response.data), PQTX_ENV]
        );
      } catch (dbErr: any) {
        console.error('Error guardando guía PQTX en DB:', dbErr.message);
      }

      // Respaldo de captura de costo nacional para embarques DHL: si esta guía
      // Paquete Express corresponde a un dhl_shipment que aún NO tiene su costo
      // nacional (national_cost_mxn) capturado en la asignación, lo fijamos aquí
      // con la MISMA regla de precio al cliente (pqtxPricePerBox del costo
      // proveedor) y recalculamos el total. No sobreescribe si ya venía asignado.
      try {
        const providerTotal = Number(addData?.totalAmnt) || 0;
        const boxes = Math.max(1, packages.reduce((s: number, p: any) => s + (Number(p.quantity) || 1), 0));
        if (providerTotal > 0 && reference) {
          const clientPerBox = pqtxPricePerBox(providerTotal / boxes);
          const clientNationalCost = Math.round(clientPerBox * boxes * 100) / 100;
          if (clientNationalCost > 0) {
            await pool.query(
              `UPDATE dhl_shipments
                  SET national_cost_mxn = $2,
                      national_tracking = COALESCE(NULLIF($3,''), national_tracking),
                      total_cost_mxn = ROUND(
                        COALESCE(import_cost_usd,0)::numeric * COALESCE(exchange_rate,0)::numeric
                        + COALESCE(import_tax_mxn,0)::numeric + $2::numeric, 2),
                      updated_at = NOW()
                WHERE (inbound_tracking = $1 OR secondary_tracking = $1)
                  AND COALESCE(national_cost_mxn, 0) = 0`,
              [String(reference), clientNationalCost, String(guiaNo || '')]
            );
          }
        }
      } catch (e: any) {
        console.warn('[pqtx] no pude persistir costo nacional en dhl_shipments:', e?.message);
      }

      res.json({
        success: true,
        trackingNumber: guiaNo,
        folioPorte,
        message: respBody.messages || 'Guía generada correctamente',
        shipment: respBody.data,
        additionalData: addData,
        raw: response.data,
      });
    } else if (response.data?.header?.staTrans === 'ok') {
      const guiaNo = guiaData?.rhGuiaNo || '';
      res.json({
        success: true,
        trackingNumber: guiaNo,
        message: response.data.body?.message || '',
        shipment: guiaData,
        raw: response.data,
      });
    } else {
      res.status(400).json({
        success: false,
        error: respBody?.messages || response.data?.header?.desTrans || 'Error al generar envío',
        raw: response.data,
      });
    }
  } catch (error: any) {
    console.error('Error en PQTX crear envío:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
}

// ============================================
// 4. PROGRAMAR RECOLECCIÓN
// POST /api/admin/paquete-express/pickup
// ============================================
export async function pqtxSchedulePickup(req: Request, res: Response) {
  try {
    const token = await getJwtToken();
    const {
      trackingNumber,
      numberOfPackages = '1',
      pickupDate,
      pickupTimeFrom,
    } = req.body;

    if (!trackingNumber) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere número de guía'
      });
    }

    // Convert dates to milliseconds timestamp
    const planCollDate = pickupDate ? new Date(pickupDate).getTime() : Date.now();
    const hourFrom = pickupTimeFrom ? new Date(pickupTimeFrom).getTime() : 0;

    const url = `${PQTX_BASE_URL}/RadRestFul/api/rad/v1/order`;
    const body = {
      header: {
        security: {
          user: PQTX_USER,
          type: 0,
          token,
        },
        device: null,
        target: null,
        output: null,
        language: null,
      },
      body: {
        request: {
          data: [
            {
              numbPack: String(numberOfPackages),
              planCollDate,
              hourFrom,
              hourTo: 0,
              guiaNo: trackingNumber,
              radGuiaAddrDTOList: [],
            },
          ],
        },
      },
    };

    const response = await axios.post(url, body, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 20000,
    });

    // La API PQTX responde con header:null y datos en body.response.data
    const respBody = response.data?.body?.response;

    if (respBody?.success === true) {
      res.json({
        success: true,
        message: 'Recolección programada correctamente',
        data: respBody.data || respBody,
        raw: response.data,
      });
    } else if (response.data?.header?.staTrans === 'ok') {
      res.json({
        success: true,
        message: 'Recolección programada correctamente',
        data: response.data.body?.response || response.data.body,
        raw: response.data,
      });
    } else {
      res.status(400).json({
        success: false,
        error: respBody?.messages || response.data?.header?.desTrans || 'Error al programar recolección',
        raw: response.data,
      });
    }
  } catch (error: any) {
    console.error('Error en PQTX programar recolección:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
}

// ============================================
// 5. CANCELAR GUÍA
// POST /api/admin/paquete-express/cancel
// ============================================
export async function pqtxCancel(req: Request, res: Response) {
  try {
    const token = await getJwtToken();
    const { trackingNumbers } = req.body;

    if (!trackingNumbers || !Array.isArray(trackingNumbers) || trackingNumbers.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere al menos un número de guía para cancelar'
      });
    }

    // El usuario puede pegar el número de guía real de Paquete Express
    // (numérico, p.ej. 19168443576) o el folio/carta porte interno
    // (MTY01WE0A18510). cancelguia SOLO acepta el número de guía real, así que
    // resolvemos cada entrada contra pqtx_shipments (por tracking o por folio).
    const resolved: string[] = [];
    const noEncontrados: string[] = [];
    for (const raw of trackingNumbers) {
      const n = String(raw).trim();
      if (!n) continue;
      // Numérico largo → ya es el número de guía de Paquete Express.
      if (/^\d{6,}$/.test(n)) { resolved.push(n); continue; }
      // Si no, buscar el tracking real por folio (folio_porte = 'folioLetterPorte:MTY...').
      const row = await pool.query(
        `SELECT tracking_number FROM pqtx_shipments
          WHERE tracking_number = $1
             OR folio_porte = $1
             OR folio_porte ILIKE '%' || $1 || '%'
          ORDER BY created_at DESC LIMIT 1`,
        [n]
      );
      const tn = row.rows[0]?.tracking_number;
      if (tn) resolved.push(String(tn));
      else noEncontrados.push(n);
    }

    if (resolved.length === 0) {
      return res.status(400).json({
        success: false,
        error: `No se encontró ninguna guía para: ${noEncontrados.join(', ')}. Usa el número de guía de Paquete Express (numérico) o el folio (MTY...).`,
      });
    }

    const url = `${PQTX_BASE_URL}/RadRestFul/api/rad/v1/cancelguia`;
    const body = {
      header: {
        security: {
          user: PQTX_USER,
          token,
        },
      },
      body: {
        request: {
          data: resolved,
        },
      },
    };

    const response = await axios.post(url, body, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 20000,
    });

    // La API PQTX responde con header:null y datos en body.response.data
    const respBody = response.data?.body?.response;

    const avisoNoEnc = noEncontrados.length
      ? ` (no se encontraron en el sistema: ${noEncontrados.join(', ')})`
      : '';
    const cancelOk = respBody?.success === true || response.data?.header?.staTrans === 'ok';
    if (cancelOk) {
      // Marcar las guías como canceladas en NUESTRA base — si no, siguen
      // apareciendo como activas en el listado. Guardamos también el request +
      // response de la cancelación para la evidencia de certificación.
      try {
        const cancelReqLog = JSON.parse(JSON.stringify(body));
        try { if (cancelReqLog.header?.security?.token) cancelReqLog.header.security.token = '***'; } catch { /* noop */ }
        await pool.query(
          `ALTER TABLE pqtx_shipments
             ADD COLUMN IF NOT EXISTS cancel_request JSONB,
             ADD COLUMN IF NOT EXISTS cancel_response JSONB`
        ).catch(() => {});
        await pool.query(
          `UPDATE pqtx_shipments
              SET status = 'cancelled', cancelled_at = NOW(),
                  cancel_request = $2::jsonb, cancel_response = $3::jsonb
            WHERE tracking_number = ANY($1::text[])`,
          [resolved, JSON.stringify(cancelReqLog), JSON.stringify(response.data)]
        );
      } catch (uErr: any) {
        console.error('No se pudo marcar pqtx_shipments como cancelled:', uErr.message);
      }
      res.json({
        success: true,
        message: `${resolved.length} guía(s) cancelada(s) correctamente: ${resolved.join(', ')}${avisoNoEnc}`,
        data: respBody?.success === true ? (respBody.data || respBody) : response.data.body,
        raw: response.data,
      });
    } else {
      // La API PQTX puede devolver `messages` como string, objeto o array de
      // objetos. Lo normalizamos SIEMPRE a string para que el frontend pueda
      // renderizarlo sin crashear ("Objects are not valid as a React child").
      const rawMsg = respBody?.messages ?? response.data?.header?.desTrans;
      const toText = (m: any): string =>
        typeof m === 'string' ? m
          : (m && typeof m === 'object'
              ? (m.descripcion || m.description || m.message || m.mensaje || JSON.stringify(m))
              : String(m ?? ''));
      const errMsg = Array.isArray(rawMsg)
        ? rawMsg.map(toText).filter(Boolean).join('; ')
        : toText(rawMsg);
      res.status(400).json({
        success: false,
        error: errMsg || 'Error al cancelar guía(s)',
        raw: response.data,
      });
    }
  } catch (error: any) {
    console.error('Error en PQTX cancelación:', error?.message || error);
    res.status(500).json({ success: false, error: String(error?.message || 'Error al cancelar guía(s)') });
  }
}

// ============================================
// 6. TRAZABILIDAD (Tracking)
// GET /api/admin/paquete-express/track/:trackingNumber
// ============================================
export async function pqtxTrack(req: Request, res: Response) {
  try {
    const token = await getJwtToken();
    const { trackingNumber } = req.params;

    if (!trackingNumber) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere número de guía'
      });
    }

    const url = `${PQTX_BASE_URL}/ptxws/rest/api/v3/guia/historico/${trackingNumber}/${token}`;

    const response = await axios.get(url, {
      timeout: 15000,
    });

    // Extraer el array de eventos de la estructura PQTX v2: header/body/response/data
    const pqtxData = response.data;
    const events = pqtxData?.body?.response?.data;

    if (Array.isArray(events)) {
      res.json({
        success: true,
        tracking: events,
      });
    } else {
      // Fallback: devolver raw data si la estructura es diferente
      res.json({
        success: true,
        tracking: pqtxData,
      });
    }
  } catch (error: any) {
    console.error('Error en PQTX trazabilidad:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
}

// Resuelve un identificador (número de guía O folio/CP) al NÚMERO DE GUÍA real de
// Paquete Express, consultando pqtx_shipments. Si no lo encuentra, regresa el
// mismo valor (deja que PQTX intente). El folio se guarda como
// 'folioLetterPorte:MTY01WE...'; aceptamos con o sin ese prefijo.
async function resolvePqtxTracking(idOrFolio: string): Promise<string> {
  try {
    const r = await pool.query(
      `SELECT tracking_number FROM pqtx_shipments
        WHERE tracking_number = $1
           OR folio_porte = $1
           OR folio_porte = 'folioLetterPorte:' || $1
           OR replace(COALESCE(folio_porte, ''), 'folioLetterPorte:', '') = $1
        ORDER BY (tracking_number = $1) DESC
        LIMIT 1`,
      [idOrFolio]
    );
    return r.rows[0]?.tracking_number || idOrFolio;
  } catch { return idOrFolio; }
}

// ============================================
// 7. IMPRESIÓN PDF
// GET /api/admin/paquete-express/label/pdf/:trackingNumber
// ============================================
export async function pqtxLabelPdf(req: Request, res: Response) {
  try {
    const { trackingNumber } = req.params;
    const { format = '4x6' } = req.query;

    if (!trackingNumber) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere número de guía'
      });
    }

    // PQTX solo conoce el NÚMERO DE GUÍA (ej. 191246965574). Si nos pasan el
    // folio/CP (ej. MTY01WE5940906, que se muestra en la tabla), lo resolvemos
    // al tracking real vía la BD para que la impresión funcione en ambos casos.
    const realTracking = await resolvePqtxTracking(String(trackingNumber));

    let url = `${PQTX_LABEL_BASE_URL}/wsReportPaquetexpress/GenCartaPorte?trackingNoGen=${realTracking}`;
    if (format === '4x6') {
      url += '&measure=4x6';
    }

    console.log(`📄 [PQTX Label PDF] Solicitando: ${url}`);

    const response = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: 20000,
      // No tirar en status 4xx/5xx para poder leer el body de error de PQTX
      validateStatus: () => true,
    });

    const buffer = Buffer.from(response.data);
    const contentType = String(response.headers['content-type'] || '').toLowerCase();
    const header = buffer.subarray(0, 5).toString('latin1');

    console.log(`📄 [PQTX Label PDF] status=${response.status} size=${buffer.length} content-type="${contentType}" header="${header}"`);

    // 🛡️ Validar que realmente sea un PDF (magic bytes %PDF-)
    if (response.status !== 200 || !header.startsWith('%PDF-')) {
      // PQTX devolvió HTML, JSON o texto de error
      let errorMessage = `PQTX no devolvió un PDF válido (HTTP ${response.status})`;
      const bodyPreview = buffer.toString('utf8', 0, Math.min(buffer.length, 500));
      console.error(`❌ [PQTX Label PDF] Respuesta inválida. Body preview:\n${bodyPreview}`);

      // Intentar extraer mensaje útil
      if (contentType.includes('application/json')) {
        try {
          const json = JSON.parse(bodyPreview);
          errorMessage = json.error || json.message || json.desTrans || errorMessage;
        } catch { /* ignore */ }
      } else if (contentType.includes('text/html')) {
        const titleMatch = bodyPreview.match(/<title>([^<]+)<\/title>/i);
        if (titleMatch && titleMatch[1]) errorMessage = `PQTX: ${titleMatch[1].trim()}`;
      } else if (bodyPreview.trim().length > 0 && bodyPreview.length < 300) {
        errorMessage = `PQTX: ${bodyPreview.trim()}`;
      }

      return res.status(422).json({
        success: false,
        error: errorMessage,
        tracking: trackingNumber,
        pqtxStatus: response.status,
      });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename=PQTX_${trackingNumber}.pdf`);
    res.send(buffer);
  } catch (error: any) {
    console.error('Error en PQTX etiqueta PDF:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
}

// ============================================
// 8. IMPRESIÓN ZPL
// GET /api/admin/paquete-express/label/zpl/:trackingNumber
// ============================================
export async function pqtxLabelZpl(req: Request, res: Response) {
  try {
    const token = await getJwtToken();
    const { trackingNumber } = req.params;

    if (!trackingNumber) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere número de guía'
      });
    }

    // Acepta número de guía o folio/CP → resuelve al tracking real de PQTX.
    const realTracking = await resolvePqtxTracking(String(trackingNumber));

    const url = `${PQTX_BASE_URL}/RadRestFul/api/rad/v1/infotrack`;
    const body = {
      header: {
        security: {
          token,
          user: PQTX_USER,
        },
      },
      body: {
        request: {
          data: {
            header: {},
            solicitudEnvio: {
              datosAdicionales: {
                datoAdicional: [
                  {
                    claveDataAd: 'getZPL',
                    valorDataAd: '1',
                  },
                ],
              },
              rastreo: realTracking,
            },
          },
        },
      },
    };

    const response = await axios.post(url, body, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 20000,
    });

    // La API PQTX responde con header:null y datos en body.response.data
    const respBody = response.data?.body?.response;

    if (respBody?.success === true) {
      res.json({
        success: true,
        zpl: respBody.data || respBody,
        raw: response.data,
      });
    } else if (response.data?.header?.staTrans === 'ok') {
      res.json({
        success: true,
        zpl: response.data.body?.response || response.data.body,
        raw: response.data,
      });
    } else {
      res.status(400).json({
        success: false,
        error: respBody?.messages || response.data?.header?.desTrans || 'Error al obtener ZPL',
        raw: response.data,
      });
    }
  } catch (error: any) {
    console.error('Error en PQTX etiqueta ZPL:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
}

// ============================================
// 9. LISTAR GUÍAS GENERADAS
// GET /api/admin/paquete-express/shipments
// ============================================
export async function pqtxListShipments(req: Request, res: Response) {
  try {
    const { search, status, limit = '50', offset = '0', date_from, date_to, includeTest } = req.query;
    let where = 'WHERE 1=1';
    const params: any[] = [];
    let idx = 1;

    // Por defecto ocultamos las guías de prueba (ambiente QA) y sus montos.
    // Al pasar a producción, el listado y sus totales (costo/cobrado/utilidad)
    // arrancan en 0 hasta que se generen guías reales. ?includeTest=true las muestra.
    if (String(includeTest) !== 'true') {
      where += ` AND COALESCE(s.environment, 'production') <> 'qa'`;
    }

    if (search) {
      where += ` AND (s.tracking_number ILIKE $${idx} OR s.dest_name ILIKE $${idx} OR s.origin_name ILIKE $${idx} OR s.folio_porte ILIKE $${idx})`;
      params.push(`%${search}%`);
      idx++;
    }
    if (status && status !== 'all') {
      where += ` AND s.status = $${idx}`;
      params.push(status);
      idx++;
    }
    if (date_from) {
      where += ` AND s.created_at >= $${idx}`;
      params.push(date_from);
      idx++;
    }
    if (date_to) {
      where += ` AND s.created_at <= $${idx}`;
      params.push(`${date_to} 23:59:59`);
      idx++;
    }

    const countRes = await pool.query(`SELECT COUNT(*) as total FROM pqtx_shipments s ${where}`, params);
    const total = parseInt(countRes.rows[0].total);

    // 💰 Totales del rango filtrado (independientes del paginado)
    const sumsRes = await pool.query(
      `SELECT
         COALESCE(SUM(s.total), 0)::float    AS sum_cost_total,
         COALESCE(SUM(s.subtotal), 0)::float AS sum_cost_subtotal,
         COUNT(*)::int                        AS count_all
       FROM pqtx_shipments s ${where}`,
      params
    );

    params.push(Number(limit), Number(offset));
    const result = await pool.query(
      `SELECT
         s.*,
         u.full_name AS created_by_name,
         (SELECT p.tracking_internal FROM packages p WHERE p.pqtx_shipment_id = s.id ORDER BY p.id ASC LIMIT 1) AS tracking_internal,
         -- 💰 Precio de venta al cliente (misma regla que pqtxClientQuote):
         --   Si costo_total / pieces < 300  => 400 * pieces
         --   Si costo_total / pieces >= 300 => (ceil(costo/pieces) + 100) * pieces
         CASE
           WHEN COALESCE(s.pieces, 1) <= 0 OR s.total IS NULL THEN NULL
           WHEN (s.total / GREATEST(s.pieces, 1)) < 300
             THEN 400 * GREATEST(s.pieces, 1)
           ELSE (CEIL(s.total / GREATEST(s.pieces, 1)) + 100) * GREATEST(s.pieces, 1)
         END::numeric AS client_price
       FROM pqtx_shipments s
       LEFT JOIN users u ON u.id = s.created_by
       ${where}
       ORDER BY s.created_at DESC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      params
    );

    // Calcular suma de client_price para el rango filtrado (mismo WHERE sin limit/offset)
    const rangeParams = params.slice(0, idx - 1);
    const clientSumRes = await pool.query(
      `SELECT COALESCE(SUM(
         CASE
           WHEN COALESCE(s.pieces, 1) <= 0 OR s.total IS NULL THEN 0
           WHEN (s.total / GREATEST(s.pieces, 1)) < 300
             THEN 400 * GREATEST(s.pieces, 1)
           ELSE (CEIL(s.total / GREATEST(s.pieces, 1)) + 100) * GREATEST(s.pieces, 1)
         END
       ), 0)::float AS sum_client_price
       FROM pqtx_shipments s ${where}`,
      rangeParams
    );

    res.json({
      success: true,
      shipments: result.rows,
      total,
      limit: Number(limit),
      offset: Number(offset),
      totals: {
        costTotal: sumsRes.rows[0].sum_cost_total,
        costSubtotal: sumsRes.rows[0].sum_cost_subtotal,
        clientPrice: clientSumRes.rows[0].sum_client_price,
        profit: clientSumRes.rows[0].sum_client_price - sumsRes.rows[0].sum_cost_total,
        count: sumsRes.rows[0].count_all,
      },
    });
  } catch (error: any) {
    console.error('Error listando guías PQTX:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
}

// ============================================
// 10. CONFIG - Obtener configuración actual
// GET /api/admin/paquete-express/config
// ============================================
export async function pqtxGetConfig(req: Request, res: Response) {
  try {
    res.json({
      success: true,
      config: {
        baseUrl: PQTX_BASE_URL,
        user: PQTX_USER,
        billClientId: PQTX_BILL_CLIENT_ID,
        quoteUser: PQTX_QUOTE_USER,
        hasToken: tokensPorSucursal.size > 0,
        sucursalesConSesion: Array.from(tokensPorSucursal.keys()),
        environment: PQTX_BASE_URL.includes('qa') ? 'QA (Testing)' : 'Producción',
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
}

// ============================================
// 11. COTIZACIÓN PARA CLIENTE (con regla de utilidad)
// POST /api/shipping/pqtx-quote
// Body: { destZipCode, packageCount, weight, length, width, height }
//
// REGLAS DE PRECIO:
//   - Si cotización PQTX < $300 → cobrar $400 MXN total
//   - Si cotización PQTX >= $300 → cotización + $100 MXN por caja
// ============================================
// El origen ya no es una constante del módulo: sale de la sucursal que despacha
// (ver pqtxSucursal.ts). Había un solo CP fijo, el de Monterrey, para todo.

// Regla de precio de última milla al cliente (unificada domicilio / Ocurre / panel):
//   costo PQTX por caja < $300  → $400
//   costo PQTX por caja ≥ $300  → ceil(costo) + $100  (override)
export const pqtxPricePerBox = (costPerBox: number): number =>
  costPerBox < 300 ? 400 : Math.ceil(costPerBox) + 100;

export interface PqtxQuoteInput {
  destZipCode: string;
  /** Colonia real del destino. Si no viene, se consulta el catálogo del CP. */
  colonyName?: string | null;
  packageCount?: number;
  weight?: number;
  length?: number;
  width?: number;
  height?: number;
  /**
   * Sucursal que despacha (MTY, CDMX…). De aquí sale el CP de ORIGEN, y el
   * origen decide el precio: Paquete Express cobra por bandas de kilómetros, así
   * que cotizar una caja de CDMX declarando Monterrey la mete en la banda
   * equivocada. Si no viene, se resuelve del paquete o de quien opera.
   */
  sucursal?: string | null;
  /** Caja que se va a enviar; su `current_branch_id` es el origen verdadero. */
  packageId?: number | null;
  /** Quien está operando, como respaldo cuando la caja no tiene sucursal. */
  userId?: number | null;
}

// Núcleo reutilizable de cotización de última milla. Devuelve un objeto (no HTTP)
// para poder llamarlo tanto desde el endpoint como al asignar instrucciones.
export async function quotePqtxClientPrice(input: PqtxQuoteInput): Promise<any> {
  const {
    destZipCode,
    packageCount = 1,
    weight = 1,
    length = 30,
    width = 30,
    height = 30,
  } = input;

  if (!destZipCode) {
    return { success: false, available: false, packageCount, error: 'Se requiere CP destino' };
  }

  // Origen: la sucursal que despacha. En ese orden —la que nos dijeron, la de la
  // caja, la de quien opera— y al final MTY, que es como funcionaba antes.
  const { sucursalDePaquete, remitenteDeSucursal, credencialesDe } = await import('./pqtxSucursal');
  const sucursal = String(input.sucursal || '').trim().toUpperCase()
    || await sucursalDePaquete(input.packageId, input.userId);
  const origen = await remitenteDeSucursal(sucursal);
  const cred = credencialesDe(sucursal);
  // La colonia del origen va como 'CENTRO' a propósito: es lo que se ha estado
  // mandando y Paquete Express no la valida contra el CP. El dato que sí mueve la
  // tarifa es el código postal.
  const origenCotiza = { zipCode: origen.zip, colonyName: 'CENTRO' };

  // Todo lo que se pregunta y todo lo que se contesta queda registrado. No
  // existia bitacora: cuando un cliente reporto "fuera de cobertura" no habia
  // nada que revisar, y al dia siguiente ese CP cotizaba bien (tarea 1087).
  const { yaEntregamosEn, registrarCotizacion } = await import('./pqtxCobertura');
  const arranque = Date.now();

  // Arma la respuesta de domicilio a partir de las tarifas que contesto la
  // cotizadora. Esta aparte porque se usa DOS veces: al primer intento y al
  // reintento que se hace antes de dar un CP por fuera de cobertura (tarea 1087).
  const armarDomicilio = (quotations: any[]): any => {
    // La mas economica (terrestre, normalmente)
    const cheapest = quotations.reduce((min: any, q: any) => {
      const qTotal = parseFloat(q.amount?.totalAmnt || q.totalAmnt || q.totalAmount || q.total || '0');
      const mTotal = parseFloat(min.amount?.totalAmnt || min.totalAmnt || min.totalAmount || min.total || '0');
      return qTotal < mTotal ? q : min;
    }, quotations[0]);
    const pqtxTotal = parseFloat(cheapest.amount?.totalAmnt || cheapest.totalAmnt || cheapest.totalAmount || cheapest.total || '0');
    // REGLA DE UTILIDAD (precio POR CAJA) — pqtxTotal corresponde a linesToQuote
    // lineas. $400 hasta ~$300 de costo por caja; por encima, ceil(costo)+$100.
    const lineas = Math.min(Math.max(1, packageCount), 6);
    const pqtxPerBox = lineas > 1 ? pqtxTotal / lineas : pqtxTotal;
    const pricePerBox = pqtxPricePerBox(pqtxPerBox);
    const clientPrice = pricePerBox * packageCount;
    const rule = pqtxPerBox < 300 ? 'min_400_per_box' : 'override_cost_plus_100';
    console.log(`[PQTX-CLIENT] ZIP=${destZipCode}, boxes=${packageCount}, pqtxQuote=$${pqtxTotal}, pricePerBox=$${pricePerBox}, clientTotal=$${clientPrice}, rule=${rule}`);
    return {
      success: true,
      available: true,
      type: 'domicilio',
      carrier: 'paquete_express',
      name: 'Paquete Express',
      pqtxQuote: pqtxTotal,
      clientPrice,
      pricePerBox,
      packageCount,
      currency: 'MXN',
      rule,
      estimatedDays: cheapest.dlvyEstDate || '2-4 días hábiles',
      serviceName: cheapest.zoneName || cheapest.serviceDescription || 'Terrestre',
    };
  };

  const comunesDelLog = {
    destZip: destZipCode,
    colony: input.colonyName || null,
    originZip: origen.zip,
    sucursal,
    packageCount,
    weight,
    dims: `${length}x${width}x${height}`,
    userId: input.userId ?? null,
    packageId: input.packageId ?? null,
  };

  try {
    // PQTX rechaza cotizaciones con más de 6 líneas de captura
    // ("NO SE PUEDEN ENVIAR MAS DE 6 LINEAS DE CAPTURA"). Como aquí la cotización
    // solo sirve para verificar cobertura (el precio al cliente es fijo por caja),
    // sondeamos con un máximo de 6 líneas y facturamos por el conteo real.
    const linesToQuote = Math.min(Math.max(1, packageCount), 6);

    console.log(`[PQTX-CLIENT] Params recibidos: origen=${sucursal} CP ${origen.zip}, ZIP=${destZipCode}, boxes=${packageCount}, lineas=${linesToQuote}, weight=${weight}, dims=${length}x${width}x${height}`);

    // Construir paquetes para la cotización
    const shipments = [];
    for (let i = 0; i < linesToQuote; i++) {
      shipments.push({
        sequence: i + 1,
        quantity: 1,
        shpCode: '2', // caja/paquete
        weight: weight,
        longShip: length,
        widthShip: width,
        highShip: height,
      });
    }

    const url = `${PQTX_BASE_URL}/WsQuotePaquetexpress/api/apiQuoter/v2/getQuotation`;
    const body = {
      header: {
        security: {
          user: cred.quoteUser,
          password: cred.quotePassword,
          type: 1,
          token: cred.quoteToken,
        },
        device: { appName: 'EntregaX', type: 'Web', ip: '', idDevice: '' },
        target: { module: 'QUOTER', version: '1.0', service: 'quoter', uri: 'quotes', event: 'R' },
        output: 'JSON',
        language: null,
      },
      body: {
        request: {
          data: {
            clientAddrOrig: { ...origenCotiza },
            clientAddrDest: { zipCode: destZipCode, colonyName: (input.colonyName || '').trim().toUpperCase() || 'CENTRO' },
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

    const response = await axios.post(url, body, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 20000,
    });

    let respBody = response.data?.body?.response;
    let quotations = respBody?.data?.quotations;

    // Antes de dar el CP por "sin domicilio", reintentar con las colonias REALES
    // del CP. La consulta iba siempre con colonia "CENTRO" y Paquetexpress puede
    // no reconocerla (en el 49000 la colonia es "Ciudad Guzmán Centro"); ese
    // falso "sin cobertura" mandaba la guía a Ocurre (tarea 589, S342).
    if (!respBody?.success || !Array.isArray(quotations) || quotations.length === 0) {
      try {
        const port = process.env.PORT || 3001;
        const cp = await axios.get(`http://localhost:${port}/api/zipcode/${destZipCode}`, { timeout: 6000 });
        const yaProbada = String(body.body.request.data.clientAddrDest.colonyName || '').toUpperCase();
        const colonias: string[] = Array.from(new Set(((cp.data?.colonies || cp.data?.neighborhoods || []) as any[])
          .map((c: any) => String(c).trim().toUpperCase()).filter((c: string) => c && c !== yaProbada))).slice(0, 3);
        for (const col of colonias) {
          body.body.request.data.clientAddrDest.colonyName = col;
          const r2 = await axios.post(url, body, { headers: { 'Content-Type': 'application/json' }, timeout: 20000 });
          const rb2 = r2.data?.body?.response;
          if (rb2?.success && Array.isArray(rb2?.data?.quotations) && rb2.data.quotations.length > 0) {
            console.log(`[PQTX-CLIENT] ZIP=${destZipCode}: sí hay domicilio con colonia "${col}"`);
            respBody = rb2; quotations = rb2.data.quotations;
            break;
          }
        }
      } catch (e: any) { console.warn('[PQTX-CLIENT] reintento con colonias reales:', e?.message); }
    }

    if (!respBody?.success || !Array.isArray(quotations) || quotations.length === 0) {
      // ── Un "no" de la cotizadora no es un veredicto sobre el CP ───────────
      //
      // Antes de bajar al cliente a Ocurre —que lo obliga a ir a recoger— se
      // pregunta OTRA VEZ a domicilio. La respuesta vacia puede ser de ese
      // momento: en la tarea 1087 el CP salio sin cobertura una tarde y al dia
      // siguiente cotizaba bien desde los dos CEDIS, con y sin colonia, con las
      // medidas reales y sin medidas. Va ANTES del barrido de Ocurre a
      // proposito: si Ocurre contesta, ya no se vuelve a preguntar a domicilio y
      // un parpadeo acabaria mandando a recoger a quien tiene entrega en casa.
      try {
        body.body.request.data.clientAddrDest.colonyName =
          (input.colonyName || '').trim().toUpperCase() || 'CENTRO';
        const reintento = await axios.post(url, body, {
          headers: { 'Content-Type': 'application/json' }, timeout: 20000,
        });
        const rb3 = reintento.data?.body?.response;
        const q3 = rb3?.data?.quotations;
        if (rb3?.success && Array.isArray(q3) && q3.length > 0) {
          console.log(`[PQTX-CLIENT] ZIP=${destZipCode}: al reintentar SI cotizo a domicilio`);
          const r = armarDomicilio(q3);
          registrarCotizacion({ ...comunesDelLog, veredicto: 'domicilio',
            motivo: 'cotizo al reintentar; la primera respuesta vino vacia',
            costoPqtx: r.pqtxQuote, precioCliente: r.clientPrice, ms: Date.now() - arranque });
          return r;
        }
      } catch (e: any) {
        console.warn('[PQTX-CLIENT] el reintento a domicilio fallo:', e?.message);
      }


      console.log(`[PQTX-CLIENT] Sin cobertura domicilio para ZIP=${destZipCode}, intentando Ocurre...`);

      // Intentar Ocurre en CP exacto y luego en CPs cercanos
      const ocurreShipments: Array<{ sequence: number; quantity: number; shpCode: string; weight: number; longShip: number; widthShip: number; highShip: number }> = [];
      for (let i = 0; i < linesToQuote; i++) {
        ocurreShipments.push({ sequence: i + 1, quantity: 1, shpCode: '2', weight, longShip: length, widthShip: width, highShip: height });
      }
      const ocurreUrl = `${PQTX_BASE_URL}/WsQuotePaquetexpress/api/apiQuoter/v2/getQuotation`;

      const tryOcurre = async (zip: string) => {
        const ocurreBody = {
          header: {
            security: { user: cred.quoteUser, password: cred.quotePassword, type: 1, token: cred.quoteToken },
            device: { appName: 'EntregaX', type: 'Web', ip: '', idDevice: '' },
            target: { module: 'QUOTER', version: '1.0', service: 'quoter', uri: 'quotes', event: 'R' },
            output: 'JSON', language: null,
          },
          body: { request: { data: {
            clientAddrOrig: { ...origenCotiza },
            clientAddrDest: { zipCode: zip, colonyName: 'CENTRO' },
            services: { dlvyType: '2', ackType: 'N', totlDeclVlue: 1000, invType: 'A', radType: '1' },
            otherServices: { otherServices: [] },
            shipmentDetail: { shipments: ocurreShipments },
            quoteServices: ['ALL'],
          }, objectDTO: null }, response: null },
        };
        const r = await axios.post(ocurreUrl, ocurreBody, { headers: { 'Content-Type': 'application/json' }, timeout: 15000 });
        const rb2 = r.data?.body?.response;
        const q2 = rb2?.data?.quotations;
        if (rb2?.success === true && Array.isArray(q2) && q2.length > 0) {
          return { found: true, quotes: q2, destination: rb2.data?.clientAddrDest };
        }
        return { found: false };
      };

      // Exacto primero
      try {
        const exact = await tryOcurre(destZipCode);
        if (exact.found) {
          const cheapestO = exact.quotes!.reduce((mn: any, q: any) => {
            return parseFloat(q.amount?.totalAmnt || q.totalAmnt || '0') < parseFloat(mn.amount?.totalAmnt || mn.totalAmnt || '0') ? q : mn;
          }, exact.quotes![0]);
          const oTotal = parseFloat(cheapestO.amount?.totalAmnt || cheapestO.totalAmnt || '0');
          const costPerBox = linesToQuote > 0 ? oTotal / linesToQuote : oTotal;
          const pricePerBox = pqtxPricePerBox(costPerBox);
          registrarCotizacion({ ...comunesDelLog, veredicto: 'ocurre',
            motivo: 'sin tarifa a domicilio; Ocurre en el CP exacto',
            costoPqtx: oTotal, precioCliente: pricePerBox * packageCount, ms: Date.now() - arranque });
          return { success: true, available: true, type: 'ocurre', nearestBranch: false, usedZip: destZipCode,
            branch: exact.destination, pricePerBox, clientPrice: pricePerBox * packageCount, pqtxQuote: oTotal,
            estimatedDays: cheapestO.dlvyEstDate || '2-4 días hábiles', packageCount };
        }
      } catch { /* continuar */ }

      // Cercanos
      const baseNum2 = parseInt(destZipCode, 10);
      if (!isNaN(baseNum2)) {
        for (const offset of [10, -10, 20, -20, 30, -30, 50, -50, 100, -100]) {
          const candidateZip = String(baseNum2 + offset).padStart(5, '0');
          try {
            const r2 = await tryOcurre(candidateZip);
            if (r2.found) {
              const cheapestO = r2.quotes!.reduce((mn: any, q: any) => {
                return parseFloat(q.amount?.totalAmnt || q.totalAmnt || '0') < parseFloat(mn.amount?.totalAmnt || mn.totalAmnt || '0') ? q : mn;
              }, r2.quotes![0]);
              const oTotal = parseFloat(cheapestO.amount?.totalAmnt || cheapestO.totalAmnt || '0');
              const costPerBox2 = linesToQuote > 0 ? oTotal / linesToQuote : oTotal;
              const pricePerBox = pqtxPricePerBox(costPerBox2);
              registrarCotizacion({ ...comunesDelLog, veredicto: 'ocurre',
                motivo: `sin tarifa a domicilio; Ocurre en la sucursal del CP ${candidateZip}`,
                costoPqtx: oTotal, precioCliente: pricePerBox * packageCount, ms: Date.now() - arranque });
              return { success: true, available: true, type: 'ocurre', nearestBranch: true,
                usedZip: candidateZip, originalZip: destZipCode, branch: r2.destination,
                pricePerBox, clientPrice: pricePerBox * packageCount, pqtxQuote: oTotal,
                estimatedDays: cheapestO.dlvyEstDate || '2-4 días hábiles', packageCount };
            }
          } catch { /* ignorar */ }
        }
      }

      // ¿Ya le entregamos a ese CP? Si hay una guia nuestra
      // emitida ahi, la cotizadora se contradice con los hechos y gana el hecho.
      // La paqueteria queda disponible al precio de respaldo —que en aereo va
      // incluido en el flete—, en lugar de apagarse.
      const antecedente = await yaEntregamosEn(destZipCode);
      if (antecedente.hayAntecedente) {
        const pricePerBox = pqtxPricePerBox(0);
        console.warn(`[PQTX-CLIENT] ZIP=${destZipCode}: la cotizadora dice sin cobertura, pero `
          + `${antecedente.motivo}. Se deja disponible a domicilio con precio de respaldo.`);
        registrarCotizacion({ ...comunesDelLog, veredicto: 'sin_cobertura_con_antecedente',
          motivo: antecedente.motivo, precioCliente: pricePerBox * packageCount,
          ms: Date.now() - arranque });
        return {
          success: true, available: true, type: 'domicilio', carrier: 'paquete_express',
          name: 'Paquete Express', pqtxQuote: null, sinTarifa: true,
          motivoSinTarifa: antecedente.motivo,
          pricePerBox, clientPrice: pricePerBox * packageCount, packageCount,
          currency: 'MXN', rule: 'antecedente_de_entrega', estimatedDays: '2-4 días hábiles',
        };
      }

      // Sin cobertura en ningún CP cercano
      console.log(`[PQTX-CLIENT] Sin cobertura domicilio ni Ocurre para ZIP=${destZipCode}`);
      registrarCotizacion({ ...comunesDelLog, veredicto: 'sin_cobertura',
        motivo: 'sin tarifa a domicilio ni Ocurre, tras reintentar, y sin guia previa a ese CP',
        ms: Date.now() - arranque });
      return { success: true, available: false, noCoverage: true, carrier: 'paquete_express', destZipCode, packageCount };
    }

    const r = armarDomicilio(quotations);
    registrarCotizacion({ ...comunesDelLog, veredicto: 'domicilio',
      motivo: 'cotizo al primer intento', costoPqtx: r.pqtxQuote,
      precioCliente: r.clientPrice, ms: Date.now() - arranque });
    return r;

  } catch (error: any) {
    console.error('[PQTX-CLIENT] Error en cotización:', error.message);
    registrarCotizacion({ ...comunesDelLog, veredicto: 'error',
      motivo: String(error?.message || '').slice(0, 300), ms: Date.now() - arranque });
    // Sin dato de cobertura → no inventamos precio: marcamos no disponible para que
    // el llamador decida (el endpoint responde igual; la asignación usa fallback).
    return { success: false, available: false, packageCount, error: error.message };
  }
}

// Endpoint HTTP: envuelve el núcleo reutilizable.
export async function pqtxClientQuote(req: Request, res: Response) {
  // El origen sale de la caja si el frontend la manda, y si no de quien consulta.
  // Un cliente no tiene sucursal, así que ahí el dato bueno es el de la caja.
  const b = req.body || {};
  const packageId = Number(b.packageId ?? (Array.isArray(b.packageIds) ? b.packageIds[0] : null)) || null;
  const result = await quotePqtxClientPrice({
    ...b,
    packageId,
    userId: (req as any).user?.userId || (req as any).user?.id || null,
  });
  if (!result || result.success === false) {
    // Falta CP → 400. Error transitorio de PQTX → fallback $400/caja (comportamiento previo).
    if (result?.error === 'Se requiere CP destino') {
      return res.status(400).json(result);
    }
    const fallbackCount = Number(req.body?.packageCount) || 1;
    return res.json({
      success: true, available: true, type: 'domicilio', carrier: 'paquete_express', name: 'Paquete Express',
      pqtxQuote: null, clientPrice: 400 * fallbackCount, pricePerBox: 400, packageCount: fallbackCount,
      currency: 'MXN', rule: 'error_fallback', estimatedDays: '2-4 días hábiles',
    });
  }
  return res.json(result);
}

// ============================================
// GENERAR GUÍA PQTX PARA UN PAQUETE EXISTENTE
// POST /api/admin/paquete-express/generate-for-package
// Body: { packageId: number }
// Si el paquete es master con hijas, se genera UNA guía PQTX por cada hija.
// ============================================

export interface PqtxAddrCtx {
  recipient_name: string | null;
  street: string | null;
  exterior_number: string | null;
  interior_number: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
  phone: string | null;
  // OCURRE (entrega en sucursal): cuando true la etiqueta va rotulada
  // "OCURRE - PAQUETE EXPRESS" y usa el municipio/ciudad de la sucursal,
  // no la dirección de domicilio del cliente. El nombre del receptor
  // sigue siendo el cliente para que la sucursal sepa a quién entregar.
  is_ocurre?: boolean;
  ocurre_branch_city?: string | null;
}

export async function generateOnePqtxGuide(params: {
  pkgId: number;
  trackingInternal: string;
  // Lista de bultos (cajas). Si hay 1 caja → guía single. Si hay N → guía multipieza.
  pieces: Array<{
    weight: number;
    pkgLength: number;
    pkgWidth: number;
    pkgHeight: number;
    description: string | null;
  }>;
  addr: PqtxAddrCtx;
  userName: string | null;
  userEmail: string | null;
  /** Telefono del cliente. Respaldo cuando la direccion no trae ninguno. */
  userPhone?: string | null;
  token: string;
  createdBy: number | null;
  // IDs de hijas para persistir el mismo national_tracking en todas
  childIds?: number[];
  // Tabla donde persistir el national_tracking/label (packages por defecto; para
  // envíos DHL se usa dhl_shipments, que no tiene pqtx_shipment_id).
  shipmentTable?: 'packages' | 'dhl_shipments';
  /**
   * Sucursal cuya cuenta emitió `token`, tal como la devolvió `tokenDeSucursal`.
   * De ella salen el usuario, el cliente a facturar y el domicilio del remitente,
   * porque Paquete Express exige que el usuario del cuerpo sea el emisor del
   * token. Si no viene, se resuelve de quien opera.
   */
  tokenSucursal?: string;
}): Promise<{ ok: true; tracking: string; folioPorte: string; labelUrl: string; pieces: number } | { ok: false; error: string; noCoverage?: boolean; raw?: any }> {
  // Antes que nada: si el ambiente quedó apuntando a QA por descuido, no se
  // emite nada. Una guía de prueba pegada a una caja real es peor que no tenerla.
  if (PQTX_QA_POR_OMISION) {
    return { ok: false, error: 'Paquete Express no está configurado: falta la variable PQTX_BASE_URL. '
      + 'Avisa a sistemas; mientras no se ponga, la guía saldría con un rastreo que no existe.' };
  }

  const persistTable = params.shipmentTable === 'dhl_shipments' ? 'dhl_shipments' : 'packages';

  // El remitente sale de la SUCURSAL de quien despacha, no de un origen fijo.
  // Estaba clavado en la bodega de Monterrey para todo el sistema: las guias
  // despachadas desde CDMX salian con domicilio de MTY impreso y, peor, se
  // cotizaban desde MTY. El tarifario de Paquete Express cobra por bandas de
  // kilometros, asi que el origen equivocado mete la guia en la banda
  // equivocada (reporte de Roman, CEDIS CDMX).
  const { sucursalDelOperador, remitenteDeSucursal, credencialesDe, describirOrigen } = await import('./pqtxSucursal');
  // La sucursal que manda es la de la CUENTA que emitió el token, no la de quien
  // opera. Son casi siempre la misma; difieren cuando la cuenta de la sucursal no
  // pudo entrar y se cayó a la de Monterrey. Paquete Express compara el usuario
  // del cuerpo contra el emisor del token —"The Claim 'iss' value doesn't match
  // the required one"—, así que usuario, cliente a facturar y domicilio del
  // remitente tienen que salir todos de aquí.
  const sucursalPqtx = params.tokenSucursal
    ? String(params.tokenSucursal).toUpperCase()
    : await sucursalDelOperador(params.createdBy);
  const credPqtx = credencialesDe(sucursalPqtx);
  const rem = await remitenteDeSucursal(sucursalPqtx);
  const PQTX_ORIGIN_ZIP = rem.zip;
  const PQTX_ORIGIN_CITY = rem.city;
  const PQTX_ORIGIN_STATE = rem.state;
  const PQTX_ORIGIN_MUN = rem.mun;
  const PQTX_ORIGIN_COL = rem.col;
  const PQTX_ORIGIN_STREET = rem.street;
  const PQTX_ORIGIN_NUM = rem.num;
  const PQTX_ORIGIN_PHONE = rem.phone;
  const PQTX_ORIGIN_NAME = rem.name;
  const PQTX_ORIGIN_EMAIL = rem.email;
  // Queda en el log: es lo primero que se pregunta cuando una guia sale mal.
  console.log(`[PQTX-GEN] remitente ${describirOrigen(sucursalPqtx)}`);

  const piecesArr = params.pieces && params.pieces.length > 0
    ? params.pieces
    : [{ weight: 1, pkgLength: 30, pkgWidth: 30, pkgHeight: 30, description: null }];

  const totalPieces = piecesArr.length;
  const totalWeight = piecesArr.reduce((acc, p) => acc + (Number(p.weight) || 0), 0) || 1;

  // ─── Normalización de City/Colonia/Estado para Paquete Express ───────────
  // Paquete Express requiere el JSON con campos diferenciados:
  //   addrLin3 = ESTADO     · addrLin4 = MUNICIPIO
  //   addrLin5 = CIUDAD     · addrLin6 = COLONIA
  // En la BD legacy existen direcciones mal capturadas donde:
  //   - colonia y ciudad están intercambiadas (ej. city="CENTRO",
  //     neighborhood="GUADALAJARA"), o
  //   - el neighborhood concatena ciudad + colonia (ej. "GUADALAJARA CENTRO").
  // Para que la guía salga con la información correcta consultamos nuestro
  // endpoint público /api/zipcode/:cp (SEPOMEX/Zippopotam) y comparamos con
  // los catálogos reales del CP destino. Si city no aparece como municipio
  // y sí como colonia, hacemos swap. Si neighborhood contiene al city,
  // separamos.
  const cleanAddr: { state: string; city: string; neighborhood: string } = await (async () => {
    let cityVal = (params.addr.city || '').toString().trim();
    let neighVal = (params.addr.neighborhood || '').toString().trim();
    let stateVal = (params.addr.state || '').toString().trim();
    const zip = (params.addr.zip_code || '').toString().trim();

    // Normalizar "Distrito Federal" → "Ciudad de México"
    if (/^(distrito federal|d\.?\s*f\.?|dif)$/i.test(stateVal)) stateVal = 'Ciudad de México';

    // Heurística: palabras que casi siempre son nombre de COLONIA, no de
    // municipio. Si el campo `city` contiene una de éstas y el `neighborhood`
    // contiene un nombre propio diferente, asumimos que están intercambiados.
    const COLONY_KEYWORDS = ['centro', 'norte', 'sur', 'este', 'oeste', 'poniente', 'oriente', 'centro historico', 'centro histórico'];
    const isColonyKeyword = (s: string) =>
      COLONY_KEYWORDS.includes(s.toLowerCase().trim());

    // CASO B (offline): neighborhood ya CONTIENE al city
    //   ej. city="CENTRO" + neighborhood="GUADALAJARA CENTRO"
    if (cityVal && neighVal && cityVal !== neighVal && neighVal.toLowerCase().includes(cityVal.toLowerCase())) {
      const muni = neighVal.replace(new RegExp(cityVal, 'i'), '').replace(/\s{2,}/g, ' ').trim();
      if (muni) { neighVal = cityVal; cityVal = muni; }
    }

    if (zip && /^\d{5}$/.test(zip)) {
      try {
        // Llamada interna al endpoint /api/zipcode/:cp del mismo servicio
        const port = process.env.PORT || 3001;
        const cpRes = await axios.get(`http://localhost:${port}/api/zipcode/${zip}`, { timeout: 6000 });
        const apiCity: string = (cpRes.data?.city || '').toString().trim();
        const apiState: string = (cpRes.data?.state || '').toString().trim();
        const apiColonies: string[] = (cpRes.data?.colonies || cpRes.data?.neighborhoods || []).map((c: any) => String(c).trim());
        if (apiState && !stateVal) stateVal = apiState;

        const cityInColonies = apiColonies.some((c) => c.localeCompare(cityVal, 'es', { sensitivity: 'base' }) === 0);
        const neighInColonies = apiColonies.some((c) => c.localeCompare(neighVal, 'es', { sensitivity: 'base' }) === 0);
        const neighMatchesApi = apiCity && neighVal && apiCity.localeCompare(neighVal, 'es', { sensitivity: 'base' }) === 0;

        // CASO A: están INTERCAMBIADOS (ej. city="Centro", neighborhood="Guadalajara")
        //         city aparece como colonia + neighborhood coincide con la ciudad real
        if ((cityInColonies && neighMatchesApi) || (cityInColonies && !neighInColonies && neighVal && apiCity)) {
          [cityVal, neighVal] = [neighVal, cityVal];
        }
        // CASO C: city está vacío pero tenemos el municipio del API → usarlo
        if (!cityVal && apiCity) cityVal = apiCity;
        // CASO D: neighborhood está vacío y city es realmente una colonia del CP → swap
        if (!neighVal && cityInColonies && apiCity) {
          neighVal = cityVal;
          cityVal = apiCity;
        }
      } catch (e: any) {
        console.warn(`[PQTX-NORM] /api/zipcode/${zip} no disponible: ${e?.message || e}`);
      }
    }

    // CASO E (último recurso): si city sigue siendo una palabra genérica de
    // colonia (ej. "Centro") y neighborhood es algo distinto (ej. nombre
    // propio del municipio), los intercambiamos. Esto rescata datos legacy
    // capturados al revés cuando el endpoint de CP no pudo desambiguar.
    if (cityVal && neighVal && isColonyKeyword(cityVal) && !isColonyKeyword(neighVal)) {
      [cityVal, neighVal] = [neighVal, cityVal];
    }

    return { state: stateVal, city: cityVal, neighborhood: neighVal };
  })();

  // Una entrada POR CAJA, con el peso y las medidas de esa caja.
  //
  // Antes iba UNA sola entrada con el PROMEDIO y qunt = N. El peso total salia
  // bien —promedio x N = total— pero la tarifa no, porque Paquete Express cobra
  // por PESO VOLUMETRICO y lo calcula pieza por pieza, quedandose con el mayor
  // entre el real y el volumetrico de CADA una. Promediar borra ese maximo.
  //
  // La guia 211254655250 (CN-wUCI, 6 cajas, tarea 848) salio declarada en
  // 173.40 kg. Sus cajas reales, cobradas una por una, dan 195.63: la de
  // 72x54x52 pesa 30.20 pero vuelve 40.44 volumetricos, y la de 72x53x52 pesa
  // 27.70 y vuelve 39.69. Son 22 kg que Paquete Express encuentra al pesar en
  // su centro, y por eso rechazan la guia o la recobran.
  //
  // El promedio tambien aplanaba las medidas: seis cajas distintas viajaban
  // como seis cajas iguales de 62x44x46.
  const radSrvcItemDTOList = piecesArr.map((pz) => ({
    srvcId: 'PACKETS',
    productIdSAT: '01010101',
    weight: String((Number(pz.weight) || 1).toFixed(2)),
    volL: String(Math.round(Number(pz.pkgLength) || 30)),
    volW: String(Math.round(Number(pz.pkgWidth) || 30)),
    volH: String(Math.round(Number(pz.pkgHeight) || 30)),
    cont: pz.description || 'PAQUETE',
    qunt: '1',
  }));

  const commentSuffix = totalPieces > 1 ? ` (${totalPieces} cajas)` : '';

  // ─── OCURRE (entrega en sucursal PQTX) ────────────────────────────────
  // Cuando la dirección tiene el toggle OCURRE encendido, la guía NO se
  // entrega al domicilio del cliente: se deposita en la sucursal PQTX más
  // cercana y el cliente la recoge. Por eso el destino impreso en la guía
  // debe rotular claramente "OCURRE" en la calle y usar la ciudad de la
  // sucursal — no la dirección de domicilio.
  const isOcurre = params.addr.is_ocurre === true;
  const ocurreBranchCity = (params.addr.ocurre_branch_city || '').trim().toUpperCase();
  const destStreetName = isOcurre
    ? 'OCURRE - SUCURSAL PAQUETE EXPRESS'
    : (params.addr.street || ' ').toUpperCase();
  const destDrnr = isOcurre ? 'S/N' : buildDrnr(params.addr.exterior_number, params.addr.interior_number);
  const destColonia = isOcurre
    ? 'CENTRO'
    : (cleanAddr.neighborhood || ' ').toUpperCase();
  const destCityLabel = isOcurre && ocurreBranchCity
    ? ocurreBranchCity
    : (cleanAddr.city || ' ').toUpperCase();
  // El nombre y contacto siguen siendo el cliente para que el mostrador de
  // la sucursal sepa a quién entregar cuando pregunte por su casillero.
  const destClntName = nombreParaPqtx(params.addr.recipient_name || params.userName).toUpperCase();
  // El telefono de la DIRECCION y, si no tiene, el del CLIENTE. 88 de 643
  // direcciones estan sin telefono y 34 guias ya salieron rotuladas
  // "TEL: 0000000000" —la de la tarea 848 entre ellas— aunque el cliente si
  // tuviera numero en su ficha. Sin telefono el repartidor no puede avisar que
  // llego, y ese dato estaba a un JOIN de distancia.
  const telCrudo = String(params.addr.phone || '').trim() || String(params.userPhone || '').trim();
  const destPhone = telCrudo.replace(/[^0-9]/g, '').slice(-10).padStart(10, '0') || '0000000000';
  const destComt = isOcurre
    ? `OCURRE - ${destClntName} recoge en sucursal · ${params.trackingInternal}${commentSuffix}`
    : `Paquete ${params.trackingInternal}${commentSuffix}`;


  const url = `${PQTX_BASE_URL}/RadRestFul/api/rad/v1/guia`;
  const body = {
    header: {
      // El usuario tiene que ser el que emitió el token o la guía se rechaza entera.
      security: { user: credPqtx.user, type: 0, token: params.token },
      device: { appName: null, type: null, ip: 'entregax', idDevice: null },
      target: null, output: null, language: null,
    },
    body: {
      request: {
        data: [{
          billRad: 'REQUEST',
          billClntId: credPqtx.billClientId,
          pymtMode: 'PAID',
          pymtType: 'C',
          comt: destComt,
          radGuiaAddrDTOList: [
            {
              addrLin1: 'MEXICO',
              addrLin3: PQTX_ORIGIN_STATE,
              addrLin4: PQTX_ORIGIN_MUN,
              addrLin5: PQTX_ORIGIN_CITY,
              addrLin6: PQTX_ORIGIN_COL,
              zipCode: PQTX_ORIGIN_ZIP,
              strtName: PQTX_ORIGIN_STREET,
              drnr: PQTX_ORIGIN_NUM,
              phno1: PQTX_ORIGIN_PHONE,
              phno2: PQTX_ORIGIN_PHONE,
              clntName: PQTX_ORIGIN_NAME,
              email: PQTX_ORIGIN_EMAIL,
              contacto: PQTX_ORIGIN_NAME,
              addrType: 'ORIGIN',
            },
            {
              addrLin1: 'MEXICO',
              // Destino: normalizado contra SEPOMEX/Zippopotam. Cuando la
              // dirección es OCURRE, strtName/colonia/city se sobreescriben
              // con la etiqueta "OCURRE" y la ciudad de la sucursal PQTX
              // (destStreetName/destColonia/destCityLabel).
              addrLin3: (cleanAddr.state || ' ').toUpperCase(),
              addrLin4: destCityLabel,
              addrLin5: destCityLabel,
              addrLin6: destColonia,
              zipCode: params.addr.zip_code || '',
              strtName: destStreetName,
              drnr: destDrnr,
              phno1: destPhone,
              phno2: destPhone,
              clntName: destClntName,
              email: params.userEmail || '',
              contacto: destClntName,
              addrType: 'DESTINATION',
            },
          ],
          radSrvcItemDTOList,
          listSrvcItemDTO: [
            { srvcId: 'EAD', value1: '' },
            { srvcId: 'RAD', value1: '' },
          ],
          typeSrvcId: 'STD-T',
          listRefs: params.trackingInternal ? [{ grGuiaRefr: params.trackingInternal }] : [],
        }],
        objectDTO: null,
      },
      response: null,
    },
  };

  const _destBodyAddr = body.body?.request?.data?.[0]?.radGuiaAddrDTOList?.find((a: any) => a.addrType === 'DESTINATION');
  console.log(`🚚 [PQTX-GEN] Generando guía para ${params.trackingInternal} (${totalPieces} bulto${totalPieces === 1 ? '' : 's'}, ${totalWeight.toFixed(2)} kg) → ${params.addr.zip_code}`);
  console.log(`[PQTX-SEND] pkgId=${params.pkgId} zipCode_en_body="${_destBodyAddr?.zipCode}" params.addr.zip_code="${params.addr.zip_code}"`);
  const response = await axios.post(url, body, {
    headers: { 'Content-Type': 'application/json' },
    timeout: 30000,
  });

  const respBody = response.data?.body?.response;
  if (respBody?.success !== true || !respBody?.data) {
    const errMsg = (() => {
      const m = respBody?.messages;
      if (!m) return response.data?.header?.desTrans || 'Error al generar guía';
      if (typeof m === 'string') return m;
      if (Array.isArray(m)) return m.map((x: any) => (typeof x === 'string' ? x : x?.description || x?.message || JSON.stringify(x))).join(' | ');
      return String(m);
    })();
    // Detectar falta de cobertura a domicilio para poder ofrecer Ocurre (sucursal).
    const noCoverage = /cobertura/i.test(errMsg) && /(codigo|código)\s*postal|cp\b|destino/i.test(errMsg);
    return { ok: false, error: errMsg, noCoverage, raw: response.data };
  }

  const guiaNo = typeof respBody.data === 'string'
    ? respBody.data
    : (respBody.data.rhGuiaNo || respBody.data.guiaNo || '');
  const folioPorte = typeof respBody.objectDTO === 'string' ? respBody.objectDTO : '';
  const addData = respBody.additionalData || null;
  const labelUrl = `/api/admin/paquete-express/label/pdf/${guiaNo}`;

  // Persistir master (en packages o dhl_shipments según el tipo de envío).
  // Procedencia GENERADA + quién/cuándo (solo packages tiene esas columnas).
  const isPkg = persistTable === 'packages';
  const provSet = isPkg
    ? `national_label_source = 'generated', national_label_actor_id = $4, national_label_at = NOW(),`
    : '';
  try {
    await pool.query(
      `UPDATE ${persistTable}
          SET national_tracking = $1,
              national_label_url = $2,
              national_carrier = COALESCE(national_carrier, 'Paquete Express'),
              ${provSet}
              updated_at = NOW()
        WHERE id = $3`,
      isPkg ? [guiaNo, labelUrl, params.pkgId, params.createdBy || null] : [guiaNo, labelUrl, params.pkgId]
    );
  } catch (e: any) {
    console.error(`No se pudo actualizar ${persistTable}.national_tracking (master):`, e.message);
  }

  // Guía generada como OCURRE: queda escrito en el envío. Antes la instrucción
  // seguía mostrando el domicilio y nadie sabía por qué la etiqueta decía
  // "recoge en sucursal" (tarea 589, S342, guía 191251970163).
  if (params.addr.is_ocurre === true) {
    const notaOcurre = `📦 Guía Paquetexpress ${guiaNo} generada como OCURRE: el destinatario recoge en sucursal `
      + `(C.P. ${params.addr.zip_code || '?'}${params.addr.ocurre_branch_city ? ', ' + params.addr.ocurre_branch_city : ''}). `
      + `No hubo entrega a domicilio para la dirección registrada.`;
    try {
      await pool.query(
        `UPDATE ${persistTable}
            SET delivery_notes = CASE WHEN COALESCE(delivery_notes,'') ILIKE '%' || $2 || '%' THEN delivery_notes
                                      ELSE TRIM(BOTH E'\\n' FROM COALESCE(delivery_notes,'') || E'\\n' || $1) END
          WHERE id = ANY($3::int[])`,
        [notaOcurre, guiaNo, [params.pkgId, ...(params.childIds || [])]]
      );
    } catch (e: any) { console.warn('[PQTX] nota de Ocurre:', e?.message); }
  }

  // Persistir el MISMO national_tracking en todas las hijas (multipieza)
  if (params.childIds && params.childIds.length > 0) {
    try {
      await pool.query(
        `UPDATE ${persistTable}
            SET national_tracking = $1,
                national_label_url = $2,
                national_carrier = COALESCE(national_carrier, 'Paquete Express'),
                ${provSet}
                updated_at = NOW()
          WHERE id = ANY($3::int[])`,
        isPkg ? [guiaNo, labelUrl, params.childIds, params.createdBy || null] : [guiaNo, labelUrl, params.childIds]
      );
    } catch (e: any) {
      console.error('No se pudo actualizar children.national_tracking:', e.message);
    }
  }

  try {
    // Guardamos el JSON completo del request (token redactado) para que la
    // evidencia de certificación / auditoría reproduzca exactamente lo que
    // se envió a Paquete Express, incluyendo la normalización defensiva de
    // city/colonia que ya se aplicó arriba.
    const bodyForLog = JSON.parse(JSON.stringify(body));
    if (bodyForLog?.header?.security) bodyForLog.header.security.token = '***';

    await pool.query(
      `INSERT INTO pqtx_shipments (tracking_number, folio_porte, service_type, origin_name, origin_zip_code, origin_city, dest_name, dest_zip_code, dest_city, weight, pieces, subtotal, total, status, created_by, raw_request, raw_response, environment)
       VALUES ($1,$2,'STD-T',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'generated',$13,$14,$15,$16)`,
      [
        guiaNo, folioPorte,
        PQTX_ORIGIN_NAME, PQTX_ORIGIN_ZIP, PQTX_ORIGIN_CITY,
        (params.addr.recipient_name || params.userName || 'CLIENTE'),
        params.addr.zip_code || '', params.addr.city || '',
        totalWeight,
        totalPieces,
        addData?.subTotlAmnt || null,
        addData?.totalAmnt || null,
        params.createdBy,
        JSON.stringify(bodyForLog),
        JSON.stringify(response.data),
        PQTX_ENV,
      ]
    );
  } catch (e: any) {
    console.error('No se pudo guardar pqtx_shipments:', e.message);
  }

  // Vincular packages (master + hijas) al pqtx_shipment recién creado.
  // dhl_shipments no tiene columna pqtx_shipment_id → solo aplica a packages.
  if (persistTable === 'packages') {
    try {
      const psRes = await pool.query(
        `SELECT id FROM pqtx_shipments WHERE tracking_number = $1 ORDER BY id DESC LIMIT 1`,
        [guiaNo]
      );
      const psId = psRes.rows[0]?.id;
      if (psId) {
        const allIds = [params.pkgId, ...(params.childIds || [])];
        await pool.query(
          `UPDATE packages SET pqtx_shipment_id = $1, updated_at = NOW() WHERE id = ANY($2::int[])`,
          [psId, allIds]
        );
      }
    } catch (e: any) {
      console.error('No se pudo vincular packages.pqtx_shipment_id:', e.message);
    }
  }

  return { ok: true, tracking: guiaNo, folioPorte, labelUrl, pieces: totalPieces };
}

export async function pqtxGenerateForPackage(req: Request, res: Response) {
  try {
    const { packageId, shipmentType, ocurreZip } = req.body || {};
    if (!packageId) {
      res.status(400).json({ success: false, error: 'packageId requerido' });
      return;
    }
    // Los envíos DHL viven en dhl_shipments (no en packages). El frontend manda
    // shipmentType='dhl' para que carguemos de la tabla correcta y persistamos ahí.
    const isDhl = String(shipmentType || '').toLowerCase() === 'dhl';
    const persistTable: 'packages' | 'dhl_shipments' = isDhl ? 'dhl_shipments' : 'packages';
    // El CP de la sucursal Ocurre solo existia en packages. Sin esta columna, en
    // un envio DHL el "generar en Ocurre con este CP" se perdia en silencio: el
    // UPDATE tronaba y quedaba atrapado en un catch.
    if (isDhl) await asegurarColumna('dhl_shipments', 'national_delivery_zip', 'TEXT');

    let pkg: any;
    if (isDhl) {
      // Master DHL + dirección de entrega + cliente. Se normalizan los nombres de
      // columna (weight_kg→weight, length_cm→pkg_length, …) para reutilizar el flujo.
      const dRes = await pool.query(
        `SELECT ds.*, ds.weight_kg AS weight, ds.length_cm AS pkg_length,
                ds.width_cm AS pkg_width, ds.height_cm AS pkg_height,
                ds.inbound_tracking AS tracking_internal,
                -- Antes iba NULL fijo: el CP de la sucursal Ocurre no se podia
                -- guardar ni leer en envios DHL, asi que "generar en Ocurre con
                -- este CP" no servia para DHL. Es justo el caso del TKT-2026-2777.
                ds.national_delivery_zip, NULL::text AS destination_zip,
                u.full_name AS user_name, u.email AS user_email,
                a.recipient_name, a.street, a.exterior_number, a.interior_number,
                a.neighborhood, a.city, a.state, a.zip_code, a.phone, a.reference,
                a.is_ocurre AS addr_is_ocurre, a.id AS addr_id,
                a.ocurre_branch_zip, a.ocurre_branch_code,
                u.phone AS user_phone
           FROM dhl_shipments ds
           LEFT JOIN users u ON ds.user_id = u.id
           LEFT JOIN addresses a ON a.id = ds.delivery_address_id
          WHERE ds.id = $1`,
        [packageId]
      );
      if (dRes.rows.length === 0) {
        res.status(404).json({ success: false, error: 'Envío DHL no encontrado' });
        return;
      }
      pkg = dRes.rows[0];
    } else {
      // Cargar paquete + dirección + cliente
      // COALESCE: usa assigned_address_id primero; si no tiene CP válido, cae a delivery_address_id
      const pkgRes = await pool.query(
        `SELECT p.*, u.full_name AS user_name, u.email AS user_email,
                a.recipient_name, a.street, a.exterior_number, a.interior_number,
                a.neighborhood, a.city, a.state, a.zip_code, a.phone, a.reference,
                a.is_ocurre AS addr_is_ocurre, a.id AS addr_id,
                a.ocurre_branch_zip, a.ocurre_branch_code,
                u.phone AS user_phone,
                p.national_delivery_zip
           FROM packages p
           LEFT JOIN users u ON p.user_id = u.id
           LEFT JOIN addresses a ON a.id = COALESCE(
             CASE WHEN p.assigned_address_id IS NOT NULL
                   AND (SELECT zip_code FROM addresses WHERE id = p.assigned_address_id) IS NOT NULL
                   AND (SELECT zip_code FROM addresses WHERE id = p.assigned_address_id) <> ''
                  THEN p.assigned_address_id END,
             p.delivery_address_id,
             p.assigned_address_id
           )
          WHERE p.id = $1`,
        [packageId]
      );
      if (pkgRes.rows.length === 0) {
        res.status(404).json({ success: false, error: 'Paquete no encontrado' });
        return;
      }
      pkg = pkgRes.rows[0];
    }

    // Paquetería "por cobrar" / COD (pqtx_cod): NO se genera guía con la API de
    // Paquete Express — el destinatario paga al recibir. Solo se imprime una
    // etiqueta local (desde el frontend). Rechazamos por si llega por otra vía.
    const carrierNorm = String(pkg.national_carrier || pkg.carrier || '').toLowerCase().replace(/[_-]+/g, ' ');
    const isCollect = /\bcod\b/.test(carrierNorm) || /\bpc\b/.test(carrierNorm) || carrierNorm.includes('por cobrar') || carrierNorm.includes('collect');
    if (isCollect) {
      res.status(400).json({ success: false, error: 'Esta paquetería es Por Cobrar (COD); no se genera guía con la API. Imprime la etiqueta local.' });
      return;
    }

    if (!pkg.zip_code) {
      console.warn(`[PQTX-GEN] Sin CP: packageId=${packageId}, assigned_address_id=${pkg.assigned_address_id}, delivery_address_id=${pkg.delivery_address_id}, zip_code=${pkg.zip_code}`);
      res.status(400).json({ success: false, error: 'El paquete no tiene dirección de entrega asignada con código postal' });
      return;
    }

    // ¿Es un embarque aéreo de China? Ahí los hermanos se reconocen por el
    // código AIR que comparten, no por master. `child_no` trae AIR…-001, -002…
    // y lo de antes del guión es el embarque.
    const grupoAereo = String(pkg.service_type || '') === 'AIR_CHN_MX'
      ? (String(pkg.child_no || '').split('-')[0] ?? '')
      : '';
    const esAereoMultibulto = !isDhl && /^AIR/i.test(grupoAereo);

    // Buscar hijas (bultos del master)
    let children: any[];
    if (isDhl) {
      // Todas las guías del master (mismo secondary_tracking) = las cajas físicas,
      // cada una con su peso/medidas reales. Incluye la propia guía master.
      // Solo las cajas que TODAVÍA no salieron. Una caja que ya se fue con su
      // propia guía no puede volver a contarse: la 8467249221 mandó una caja el
      // 27-ago con la guía 191250605414 (1 pieza, $638.24) y al llegar el
      // complemento al día siguiente la nueva guía salió de 2 piezas y 84 kg
      // ($1,276.44), cobrando de nuevo la que ya había viajado y pisando su
      // guía anterior.
      const cRes = await pool.query(
        `SELECT id, inbound_tracking AS tracking_internal, weight_kg AS weight,
                length_cm AS pkg_length, width_cm AS pkg_width, height_cm AS pkg_height,
                description, id AS box_number, national_tracking, national_label_url,
                (dispatched_at IS NOT NULL OR status IN ('shipped','delivered','out_for_delivery')) AS ya_salio
           FROM dhl_shipments
          WHERE COALESCE(secondary_tracking, '') <> ''
            AND secondary_tracking = (SELECT secondary_tracking FROM dhl_shipments WHERE id = $1)
            AND (id = $1 OR NOT (
                  COALESCE(national_tracking, '') <> ''
                  AND (dispatched_at IS NOT NULL OR status IN ('shipped','delivered','out_for_delivery'))
                ))
          ORDER BY id`,
        [packageId]
      );
      // Si es una guía suelta (sin hermanas) tratamos el master como única caja.
      children = cRes.rows.length > 1 ? cRes.rows : [];
    } else if (esAereoMultibulto) {
      // AÉREO CHINA: los bultos de un embarque no cuelgan de un master —esa
      // relación no se usa en este servicio, ni en un solo paquete— sino que se
      // reconocen porque comparten el código AIR. Sin esto, cada bulto se creía
      // hijo único y salía con su propia guía: un embarque de 20 cajas emitía 20
      // guías de 1 bulto, cada una pagando su tarifa mínima, con 20 rastreos
      // distintos y 20 avisos al cliente por una sola entrega.
      //
      // Mismo criterio que en DHL: una caja que ya salió con su guía no vuelve a
      // contarse ni se le pisa la etiqueta. Y se piden sólo las que están en el
      // mismo punto que ésta: un bulto que sigue en China no puede ir en una
      // guía nacional que sale hoy de CEDIS.
      const cRes = await pool.query(
        `SELECT id, tracking_internal, weight, pkg_length, pkg_width, pkg_height,
                description, box_number, national_tracking, national_label_url,
                (status::text IN ('shipped','sent','delivered','out_for_delivery')) AS ya_salio
           FROM packages
          WHERE service_type = 'AIR_CHN_MX'
            AND split_part(child_no, '-', 1) = $1
            AND status::text = $2
            AND NOT (COALESCE(national_tracking, '') <> ''
                     AND status::text IN ('shipped','sent','delivered','out_for_delivery'))
          ORDER BY child_no, id`,
        [grupoAereo, String(pkg.status)]
      );
      children = cRes.rows;
    } else {
      // Mismo criterio que en DHL: una caja que ya salió con su propia guía no
      // vuelve a contarse ni se le pisa la etiqueta.
      const childrenRes = await pool.query(
        `SELECT id, tracking_internal, weight, pkg_length, pkg_width, pkg_height,
                description, box_number, national_tracking, national_label_url,
                (status::text IN ('shipped','sent','delivered','out_for_delivery')) AS ya_salio
           FROM packages
          WHERE master_id = $1
            AND NOT (COALESCE(national_tracking, '') <> ''
                     AND status::text IN ('shipped','sent','delivered','out_for_delivery'))
          ORDER BY box_number, id`,
        [packageId]
      );
      children = childrenRes.rows;
    }

    // REPACK (US-REPACK-*): las N guías se consolidaron en UNA sola caja física →
    // la guía PQTX es de 1 sola pieza (no una por hija).
    const isRepack = String(pkg.tracking_internal || '').toUpperCase().startsWith('US-REPACK-');

    // Una guía CANCELADA no vale como guía: si se deja, el botón "Generar" te
    // devuelve la etiqueta muerta en vez de crear una nueva y la caja se queda
    // sin poder salir. Se ignora y el flujo sigue de largo a generar otra.
    if (pkg.national_tracking) {
      try {
        const cancelada = await pool.query(
          `SELECT 1 FROM pqtx_shipments
            WHERE tracking_number = $1 AND (status = 'cancelled' OR cancelled_at IS NOT NULL) LIMIT 1`,
          [pkg.national_tracking]
        );
        if (cancelada.rows.length > 0) {
          console.log(`[PQTX-GEN] ${pkg.national_tracking} está cancelada; se genera una nueva para ${pkg.id}`);
          await pool.query(
            `UPDATE ${persistTable} SET national_tracking = NULL, national_label_url = NULL, updated_at = NOW()
              WHERE id = $1`, [pkg.id]);
          pkg.national_tracking = null;
          pkg.national_label_url = null;
        }
      } catch (e: any) { console.warn('[PQTX-GEN] no se pudo verificar cancelación:', e?.message); }
    }

    // Si ya tiene guía nacional, devolverla (una sola guía multipieza para master + hijas)
    if (pkg.national_tracking) {
      const labelUrl = pkg.national_label_url || `/api/admin/paquete-express/label/pdf/${pkg.national_tracking}`;
      const trackings: Array<{ packageId: number; tracking: string; labelUrl: string; boxNumber: number | null }> = [
        { packageId: pkg.id, tracking: pkg.national_tracking, labelUrl, boxNumber: null },
      ];
      // Asegurar que hijas estén alineadas al mismo tracking (sincronización)
      if (children.length > 0) {
        // Nunca pisar la guía de una caja que YA salió: esa etiqueta está
        // impresa y pegada, y sobrescribirla borra el rastro del envío real.
        const stale = children
          .filter((c: any) => c.national_tracking !== pkg.national_tracking)
          .filter((c: any) => !(String(c.national_tracking || '').trim() && c.id !== pkg.id && c.ya_salio === true))
          .map((c: any) => c.id);
        if (stale.length > 0) {
          try {
            await pool.query(
              `UPDATE ${persistTable} SET national_tracking = $1, national_label_url = $2,
                 national_carrier = COALESCE(national_carrier, 'Paquete Express'), updated_at = NOW()
               WHERE id = ANY($3::int[])`,
              [pkg.national_tracking, labelUrl, stale]
            );
          } catch (e: any) { console.error('No se pudo sincronizar hijas:', e.message); }
        }
      }
      res.json({
        success: true,
        alreadyExists: true,
        trackingNumber: pkg.national_tracking,
        labelUrl,
        pieces: isRepack ? 1 : Math.max(1, children.length || 1),
        trackings,
      });
      return;
    }

    // El token es el de la SUCURSAL de quien despacha: son dos cuentas y
    // pedir el generico haria que la guia saliera con la cuenta equivocada,
    // que es justo lo que se esta corrigiendo.
    const userId = (req as any).user?.userId || (req as any).user?.id || null;
    const { sucursalDePaquete: sucCaja, remitenteDeSucursal: remSuc } = await import('./pqtxSucursal');
    // La caja de PO Box sabe en qué CEDIS está; el envío DHL no guarda sucursal,
    // ahí manda la de quien despacha. El id no se puede consultar en `packages`
    // cuando es DHL: los ids de las dos tablas se pisan.
    const sucursalDespacha = await sucCaja(isDhl ? null : Number(packageId), userId);
    // `sucursalCuenta` puede no ser `sucursalDespacha`: si la cuenta de la
    // sucursal no entró, el token es el de MTY y la guía completa —usuario,
    // facturación y remitente— tiene que ir con MTY, sin mezclar.
    const { token, sucursal: sucursalCuenta } = await tokenDeSucursal(sucursalDespacha);
    if (sucursalCuenta !== sucursalDespacha) {
      console.warn(`[PQTX-GEN] La guía sale con la cuenta de ${sucursalCuenta}, no la de ${sucursalDespacha}.`);
    }
    // Mismo origen para buscar la sucursal Ocurre más cercana: si se busca desde
    // Monterrey una caja que sale de CDMX, la "más cercana" no es la más cercana.
    const originZipSucursal = (await remSuc(sucursalDespacha)).zip;

    // Si el cliente eligió Ocurre, usar el CP de la sucursal para la guía PQTX
    console.log(`[PQTX-GEN-DEBUG] pkg.national_delivery_zip="${pkg.national_delivery_zip}" pkg.zip_code="${pkg.zip_code}" pkg.destination_zip="${pkg.destination_zip}"`);
    // Si el operador eligió Ocurre desde el panel (ocurreZip), ese CP manda y se
    // persiste como national_delivery_zip para reintentos/consulta.
    const ocurreZipClean = (typeof ocurreZip === 'string' && /^\d{5}$/.test(ocurreZip.trim())) ? ocurreZip.trim() : null;
    if (ocurreZipClean && ocurreZipClean !== pkg.national_delivery_zip) {
      try {
        await pool.query(`UPDATE ${persistTable} SET national_delivery_zip = $1, updated_at = NOW() WHERE id = $2`, [ocurreZipClean, pkg.id]);
        pkg.national_delivery_zip = ocurreZipClean;
      } catch (e: any) { console.error('No se pudo persistir national_delivery_zip (ocurre):', e.message); }
    }
    let effectiveZip = ocurreZipClean || pkg.national_delivery_zip || pkg.zip_code;
    // Ciudad de la sucursal PQTX (llenada si detectamos que es OCURRE por
    // is_ocurre y encontramos la sucursal más cercana). Se usa en la
    // etiqueta para que el municipio impreso sea el de la sucursal, no el
    // domicilio del cliente.
    let ocurreBranchCity: string | null = null;

    // El interruptor de Ocurre se enciende solo cuando la dirección trae escrita
    // la palabra "ocurre". La gente la escribe en las referencias y nadie prende
    // el toggle, así que la guía salía a domicilio y la paquetería la mandaba a
    // la sucursal que cubriera el CP —no a la que el cliente pidió. Fue el
    // reclamo de José Pablo Laurean (S2638, TKT-2026-2777): su texto decía LMM01
    // y terminó en LMM03. Se persiste para que la dirección quede bien de aquí
    // en adelante y el cliente lo vea encendido en su perfil.
    const { encenderOcurreSiElTextoLoPide } = await import('./ocurreDeteccion');
    const esOcurrePorTexto = await encenderOcurreSiElTextoLoPide(
      pool, pkg.addr_id, pkg.addr_is_ocurre, pkg.reference, pkg.street
    );
    if (esOcurrePorTexto) pkg.addr_is_ocurre = true;

    // ── La sucursal que PIDIÓ el cliente manda sobre la más cercana ──────────
    //
    // Paquete Express no tiene campo para nombrar una sucursal: decide cuál es
    // a partir del CP de destino. Asi que pedir "sucursal 03" se traduce en una
    // sola cosa: mandar el CP DE ESA SUCURSAL, no el del cliente.
    //
    // Antes esto no existia y el sistema siempre resolvia la sucursal MAS
    // CERCANA al domicilio. Zulema (S3245) pidio la 03 —escrito en el campo de
    // referencia, donde ningun codigo lo leia— y sus dos cajas salieron a la
    // MTY02 (tarea 835). De 56 guias ocurre generadas, ninguna habia usado una
    // sucursal distinta de la que sale del CP del cliente: la peticion del
    // cliente se ignoraba siempre, en silencio.
    const sucursalPedida = String(pkg.ocurre_branch_zip || '').trim();
    if (!ocurreZipClean && pkg.addr_is_ocurre === true && /^\d{5}$/.test(sucursalPedida)) {
      effectiveZip = sucursalPedida;
      ocurreBranchCity = null;
      if (pkg.national_delivery_zip !== sucursalPedida) {
        try {
          await pool.query(`UPDATE ${persistTable} SET national_delivery_zip = $1, updated_at = NOW() WHERE id = $2`, [sucursalPedida, pkg.id]);
          pkg.national_delivery_zip = sucursalPedida;
        } catch { /* no crítico */ }
      }
      console.log(`[PQTX-GEN] Ocurre a la sucursal PEDIDA ${pkg.ocurre_branch_code || ''} (CP ${sucursalPedida}), no a la más cercana al cliente (CP ${pkg.zip_code}).`);
    }

    // Dirección marcada como OCURRE (toggle is_ocurre) sin CP de sucursal aún:
    // resolver la sucursal PQTX más cercana al cliente y usar su CP (mismo
    // mecanismo que el ocurre manual). Así la guía sale a sucursal, no a domicilio.
    if (!ocurreZipClean && !/^\d{5}$/.test(sucursalPedida) && !pkg.national_delivery_zip && pkg.addr_is_ocurre === true && pkg.zip_code) {
      try {
        const quotePieces = [{ weight: Number(pkg.weight) || 1, length: Number(pkg.pkg_length) || 30, width: Number(pkg.pkg_width) || 30, height: Number(pkg.pkg_height) || 30 }];
        const branch = await findNearestOcurreBranch(originZipSucursal, String(pkg.zip_code), quotePieces);
        if (branch?.usedZip) {
          effectiveZip = branch.usedZip;
          ocurreBranchCity = branch.cityName || null;
          try { await pool.query(`UPDATE ${persistTable} SET national_delivery_zip = $1, updated_at = NOW() WHERE id = $2`, [effectiveZip, pkg.id]); pkg.national_delivery_zip = effectiveZip; } catch { /* no crítico */ }
          console.log(`[PQTX-GEN] Ocurre por is_ocurre: sucursal CP ${effectiveZip} (${ocurreBranchCity || 's/ciudad'}), cliente ${pkg.zip_code}`);
        }
      } catch (e: any) { console.error('[PQTX-GEN] is_ocurre nearest branch:', e.message); }
    }
    console.log(`[PQTX-GEN-DEBUG] effectiveZip="${effectiveZip}"`);
    if (effectiveZip !== pkg.zip_code) {
      console.log(`[PQTX-GEN] Ocurre: usando CP sucursal ${effectiveZip} en lugar de CP cliente ${pkg.zip_code}`);
    }

    // ── El CP de la guía no puede salirse del CP del cliente a la callada ──
    //
    // Hay dos maneras EXPLÍCITAS de pedir Ocurre: el operador teclea el CP de
    // la sucursal en el panel (`ocurreZip`) o la dirección trae el toggle
    // `is_ocurre`. Y hay una tercera, implícita: `national_delivery_zip`, que
    // es lo que guarda la asignación de instrucciones cuando el asesor acepta
    // el aviso de "no hay cobertura a domicilio en el CP del cliente". Esa
    // tercera no levantaba ninguna bandera, y de ahí salían dos problemas.
    const cpDelCliente = String(pkg.zip_code || '').trim();
    const cpPedidoAparte = !ocurreZipClean && pkg.addr_is_ocurre !== true;

    // 1) Un CP de sucursal pegado de otro envío. La búsqueda de sucursal más
    // cercana solo prueba ±10 a ±100 alrededor del CP del cliente, así que un
    // CP a más de 100 de distancia no lo produjo esa búsqueda: se quedó pegado
    // de otra caja. Hay 7 así, y dos de ellas mandaban a Tabasco cajas de León
    // y de Colima. Un CP de otro estado no se usa jamás: manda el del cliente.
    if (cpPedidoAparte && /^\d{5}$/.test(cpDelCliente) && /^\d{5}$/.test(String(effectiveZip || '').trim())
        && Math.abs(parseInt(String(effectiveZip), 10) - parseInt(cpDelCliente, 10)) > 100) {
      console.warn(`[PQTX-GEN] El CP de entrega ${effectiveZip} está demasiado lejos del cliente (${cpDelCliente}): `
        + `ninguna sucursal cercana lo produjo. Se usa el del cliente.`);
      effectiveZip = cpDelCliente;
    }

    // 1.5) Códigos postales donde SÍ entregan, aunque la cotizadora diga que no.
    //
    // La cotizadora de Paquete Express contesta "sin cobertura a domicilio"
    // para algunos CP donde en los hechos sí entregan: la guía hecha a mano en
    // su portal llega a la puerta. Lo comprobó Juan Segura generando una, y el
    // asesor del caso llevaba meses emitiéndolas por fuera del sistema justo
    // por eso (tarea 858).
    //
    // Cotizar y entregar son dos preguntas distintas, y dejábamos que la
    // primera decidiera la segunda: sin tarifa, el envío se desviaba a
    // sucursal. Aquí se corta esa cadena para los CP que ya se verificaron a
    // mano. Es una lista, no una regla general: cada CP entra cuando alguien
    // comprobó una entrega, y sale igual de fácil si deja de cumplirse.
    //
    // No toca el Ocurre pedido a propósito —el del panel o el toggle de la
    // dirección—: ésos siguen mandando.
    if (cpPedidoAparte && /^\d{5}$/.test(cpDelCliente) && String(effectiveZip || '').trim() !== cpDelCliente) {
      try {
        const cfg = await pool.query(
          `SELECT config_value FROM system_configurations
            WHERE config_key = 'pqtx_cp_entrega_a_domicilio' AND COALESCE(is_active, TRUE) LIMIT 1`);
        const zips: string[] = Array.isArray(cfg.rows[0]?.config_value?.zips)
          ? cfg.rows[0].config_value.zips.map((z: any) => String(z).trim())
          : [];
        if (zips.includes(cpDelCliente)) {
          console.warn(`[PQTX-GEN] El CP ${cpDelCliente} está en la lista de "sí entregan a domicilio": `
            + `se ignora la sucursal ${effectiveZip} y la guía va al domicilio del cliente.`);
          effectiveZip = cpDelCliente;
        }
      } catch (e: any) {
        console.warn('[PQTX-GEN] no se pudo leer la lista de CP con entrega:', e?.message);
      }
    }

    // 2) Flag OCURRE: la etiqueta debe rotular "OCURRE" y usar la ciudad de la
    // sucursal cuando se pidió Ocurre manual, cuando la dirección trae el
    // toggle, o —y esto es lo que faltaba— cuando el CP que va a viajar en la
    // guía NO es el del cliente.
    //
    // Un CP sustituido es siempre el de una sucursal: es la única manera que
    // hay de pedirle Ocurre a Paquete Express, que no tiene campo para nombrar
    // sucursal. Pero el flag solo miraba las dos puertas explícitas, así que
    // por la tercera la guía salía con la calle y la colonia de la CASA del
    // cliente y el CP de la sucursal. Ni domicilio ni Ocurre: una dirección
    // real con el código postal de otro sector y sin el rótulo que le diría a
    // la paquetería que se queda en mostrador. La paquetería rutea por CP.
    //
    // Es el caso de la tarea 858: 23 días de ticket creyendo que el sistema
    // "leía mal" el CP del cliente. No lo leía mal; lo reemplazaba y dejaba el
    // resto de la dirección intacto. Hay 32 cajas así, de 19 clientes.
    const cpSustituido = !!cpDelCliente && String(effectiveZip || '').trim() !== cpDelCliente;
    const isOcurreGuide = !!ocurreZipClean || pkg.addr_is_ocurre === true || cpSustituido;
    if (cpSustituido && cpPedidoAparte) {
      console.warn(`[PQTX-GEN] La guía viaja con el CP ${effectiveZip} y el cliente es ${cpDelCliente}: se rotula OCURRE. `
        + `Si tenía que ir a domicilio, hay que quitarle el CP de entrega o usar otra paquetería.`);
    }

    const addr: PqtxAddrCtx = {
      recipient_name: pkg.recipient_name,
      street: pkg.street,
      exterior_number: pkg.exterior_number,
      interior_number: pkg.interior_number,
      neighborhood: pkg.neighborhood,
      city: pkg.city,
      state: pkg.state,
      zip_code: effectiveZip,
      phone: pkg.phone,
      is_ocurre: isOcurreGuide,
      ocurre_branch_city: ocurreBranchCity,
    };

    // Construir lista de bultos: hijas si existen, si no master como única caja.
    // 🛡️ Detección de bug de captura: si la suma de pesos de las hijas excede
    // notoriamente al peso del master (>5% o >2kg), significa que el operador
    // capturó el peso TOTAL en cada caja (caso real US-5031479818: master=123kg,
    // 8 hijas con 123kg c/u → suma=984kg). En ese caso, distribuimos el peso
    // del master uniformemente entre las cajas para no inflar la cotización.
    const masterWeight = Number(pkg.weight) || 0;
    const childWeightsSum = children.reduce((s: number, c: any) => s + (Number(c.weight) || 0), 0);
    // En DHL cada guía es una caja con su peso real (el "master" es una de ellas,
    // no el total), así que NO se aplica el reparto uniforme de peso.
    //
    // En AÉREO pasa exactamente lo mismo y por eso también queda fuera: no hay
    // master, `pkg` es una caja más, y su peso NUNCA es el del embarque. La
    // comparación de abajo daría verdadero siempre —la suma de las cajas supera
    // a una sola de ellas— y repartiría el peso de un bulto entre todos. Con
    // los dos bultos de AIR2624209kNPbW, de 23.20 y 19.70 kg, la guía habría
    // salido por 23.2 kg en vez de 42.9: la mitad del peso real, que Paquete
    // Express cobra igual al pesar la carga. Es el mismo error que ya costó
    // caro al revés, cuando el peso se multiplicaba.
    const useMasterEvenSplit = (
      !isDhl &&
      !esAereoMultibulto &&
      children.length > 1 &&
      masterWeight > 0 &&
      childWeightsSum > masterWeight * 1.05 &&
      (childWeightsSum - masterWeight) > 2
    );
    if (useMasterEvenSplit) {
      console.warn(`⚠️  [PQTX-GEN] Peso de hijas (${childWeightsSum.toFixed(2)} kg) excede al master (${masterWeight.toFixed(2)} kg) en ${pkg.tracking_internal}. Distribuyendo peso del master entre ${children.length} cajas.`);
    }
    const evenWeight = useMasterEvenSplit ? masterWeight / children.length : 0;

    // REPACK: guía de 1 sola pieza (peso/dims del master). Las hijas igual
    // comparten el national_tracking abajo (isRepack declarado arriba).
    const piecesData = (!isRepack && children.length > 0)
      ? children.map((c: any) => ({
          weight: useMasterEvenSplit ? evenWeight : (Number(c.weight) || Number(pkg.weight) || 1),
          pkgLength: Number(c.pkg_length) || Number(pkg.pkg_length) || 30,
          pkgWidth: Number(c.pkg_width) || Number(pkg.pkg_width) || 30,
          pkgHeight: Number(c.pkg_height) || Number(pkg.pkg_height) || 30,
          description: c.description || pkg.description,
        }))
      : [{
          weight: Number(pkg.weight) || 1,
          pkgLength: Number(pkg.pkg_length) || 30,
          pkgWidth: Number(pkg.pkg_width) || 30,
          pkgHeight: Number(pkg.pkg_height) || 30,
          description: pkg.description,
        }];

    const childIds = children.map((c: any) => c.id);

    const result = await generateOnePqtxGuide({
      pkgId: pkg.id,
      trackingInternal: pkg.tracking_internal,
      pieces: piecesData,
      addr,
      userName: pkg.user_name,
      userEmail: pkg.user_email,
      userPhone: pkg.user_phone,
      token,
      createdBy: userId,
      childIds,
      shipmentTable: persistTable,
      tokenSucursal: sucursalCuenta,
    });

    if (!result.ok) {
      console.warn(`[PQTX-GEN] Error API: pkg=${packageId} zip_used="${addr.zip_code}" natZip="${pkg.national_delivery_zip}" addrZip="${pkg.zip_code}", error="${result.error}"`);
      // Sin cobertura a domicilio → ofrecer Ocurre (sucursal más cercana), salvo
      // que ya estuviéramos intentando con un CP de sucursal.
      let ocurreOffer: { usedZip: string; nearestBranch: boolean; cityName: string | null } | null = null;
      if ((result as any).noCoverage && !ocurreZipClean) {
        try {
          ocurreOffer = await findNearestOcurreBranch(
            originZipSucursal,
            String(pkg.zip_code || '').trim(),
            piecesData.map((p) => ({ weight: p.weight, length: p.pkgLength, width: p.pkgWidth, height: p.pkgHeight }))
          );
        } catch (e: any) { console.warn('[PQTX-GEN] búsqueda Ocurre falló:', e?.message); }
      }
      res.status(400).json({ success: false, error: result.error, noCoverage: !!(result as any).noCoverage, ocurreOffer, raw: result.raw });
      return;
    }

    // 🚚 Cobrar el flete nacional si la guía Paquete Express se generó por API
    // ("prepagado") y el PO Box venía SIN flete. Este camino ponía la etiqueta y
    // el carrier pero nunca national_shipping_cost, así que la guía salía con la
    // última milla en $0 y el cliente no la pagaba: 12 guías se despacharon así
    // en un mes (tarea 1175, TKT-2026-4058). No aplica a DHL, marítimo ni "por
    // cobrar" (COD). Mismo cálculo que bulkAssignDelivery al asignar Paquete
    // Express: tarifa PQTX por caja (piso $400) y total = venta + GEX + flete.
    if (persistTable === 'packages' && !isCollect) {
      try {
        const costRow = (await pool.query(
          `SELECT total_boxes, pobox_venta_usd, pobox_service_cost, gex_total_cost,
                  national_shipping_cost, registered_exchange_rate, monto_pagado,
                  assigned_address_id, user_id
             FROM packages WHERE id = $1`,
          [pkg.id]
        )).rows[0];
        if (costRow && !(Number(costRow.national_shipping_cost) > 0)) {
          const { fleteDePqtxDeLaGuia } = require('./packageController');
          const cajas = Math.max(1, parseInt(costRow.total_boxes, 10) || 1);
          // fleteDePqtxDeLaGuia ya devuelve el TOTAL por las `cajas` (porCaja × cajas).
          const flete = Number(await fleteDePqtxDeLaGuia(
            pool, Number(pkg.id), costRow.assigned_address_id || null, cajas, costRow.user_id || null));
          if (flete > 0) {
            const tc = Number(costRow.registered_exchange_rate) || 0;
            const ventaMxn = (Number(costRow.pobox_venta_usd) || 0) * tc;
            // Si no hay TC registrado, el precio del servicio PO Box ya guardado
            // sirve de base en vez de dejar el total en solo el flete.
            const base = ventaMxn > 0 ? ventaMxn : (Number(costRow.pobox_service_cost) || 0);
            const gex = Number(costRow.gex_total_cost) || 0;
            const pagado = Number(costRow.monto_pagado) || 0;
            const nuevoTotal = +(base + gex + flete).toFixed(2);
            const nuevoSaldo = Math.max(0, +(nuevoTotal - pagado).toFixed(2));
            await pool.query(
              `UPDATE packages
                  SET national_shipping_cost = $2,
                      assigned_cost_mxn = CASE WHEN $3::numeric > 0 THEN $3 ELSE assigned_cost_mxn END,
                      saldo_pendiente = $4,
                      updated_at = NOW()
                WHERE id = $1 AND COALESCE(national_shipping_cost, 0) = 0`,
              [pkg.id, flete, nuevoTotal, nuevoSaldo]
            );
            console.log(`🚚 [PQTX-GEN] flete nacional faltante cobrado a ${pkg.id}: $${flete} → total $${nuevoTotal}, saldo $${nuevoSaldo}`);
          }
        }
      } catch (e: any) {
        // Nunca romper la generación de la guía por no poder cobrar el flete:
        // la etiqueta ya existe; el flete se puede corregir después.
        console.warn('[PQTX-GEN] no se pudo cobrar el flete nacional faltante:', e?.message);
      }
    }

    res.json({
      success: true,
      multi: piecesData.length > 1,
      pieces: result.pieces,
      trackingNumber: result.tracking,
      folioPorte: result.folioPorte,
      labelUrl: result.labelUrl,
      trackings: [{ packageId: pkg.id, tracking: result.tracking, labelUrl: result.labelUrl, folioPorte: result.folioPorte, boxNumber: null }],
      message: piecesData.length > 1
        ? `Guía multipieza (${result.pieces} cajas) generada correctamente`
        : 'Guía generada correctamente',
    });
  } catch (error: any) {
    console.error('Error en pqtxGenerateForPackage:', error?.response?.data || error.message);
    res.status(500).json({ success: false, error: error.message });
  }
}
