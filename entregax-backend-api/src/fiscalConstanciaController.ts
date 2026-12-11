/**
 * Constancia de Situación Fiscal (CSF) — gestión per-cliente.
 *
 * Flujo:
 *  1) Cliente sube su CSF en la pestaña de Facturas (PDF/JPG/PNG).
 *  2) Si es PDF intentamos extraer la "Fecha de emisión" de la constancia.
 *  3) Validamos que no sea > 3 meses de antigüedad. Si lo es, rechazamos.
 *  4) Guardamos en user_saved_documents con issued_at + valid_until (= +3 meses).
 *  5) Cuando se va a facturar, primero consultamos vigencia.
 */

import { Request, Response } from 'express';
import { pool } from './db';

// Multer guarda el archivo en memoria (Buffer)
type UploadedFile = {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
};

const MONTHS_VALID = 3;
const MAX_AGE_MS = MONTHS_VALID * 30 * 24 * 60 * 60 * 1000; // ~3 meses

// Garantiza que user_saved_documents tenga las columnas issued_at / valid_until.
let _csfColsEnsured = false;
const ensureCsfColumns = async () => {
  if (_csfColsEnsured) return;
  try {
    await pool.query(`
      ALTER TABLE user_saved_documents
        ADD COLUMN IF NOT EXISTS issued_at DATE,
        ADD COLUMN IF NOT EXISTS valid_until DATE
    `);
    _csfColsEnsured = true;
  } catch (e) {
    console.warn('[CSF] No se pudieron asegurar columnas:', (e as any)?.message);
  }
};

// Meses en español (incluye variantes con acento y sin acento, mayúscula y minúscula).
const SPANISH_MONTHS: Record<string, number> = {
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6,
  julio: 7, agosto: 8, septiembre: 9, setiembre: 9,
  octubre: 10, noviembre: 11, diciembre: 12,
};

const stripAccents = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/**
 * Intenta extraer la fecha de emisión del texto de la CSF.
 * Reconoce formatos comunes del SAT:
 *   "Lugar y fecha de emisión: CIUDAD DE MEXICO, A 06 DE JUNIO DE 2026"
 *   "Fecha de emisión: 06/06/2026"
 *   "06-JUN-2026"
 *   "2026-06-06"
 * Devuelve Date o null.
 */
export const extractIssueDateFromText = (rawText: string): Date | null => {
  if (!rawText) return null;
  const text = stripAccents(rawText).toLowerCase().replace(/\s+/g, ' ');

  // Patrón 1: "06 de junio de 2026" / "6 de jun 2026"
  const m1 = text.match(/(\d{1,2})\s+de?\s+([a-z]{3,12})\s+de?\s+(\d{4})/i);
  if (m1) {
    const day = parseInt(m1[1] as string, 10);
    const monKey = String(m1[2]).toLowerCase();
    const month = SPANISH_MONTHS[monKey] || SPANISH_MONTHS[monKey.slice(0, 4)] || SPANISH_MONTHS[monKey.slice(0, 3) + monKey.slice(3)] || 0;
    const year = parseInt(m1[3] as string, 10);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 2000) {
      return new Date(Date.UTC(year, month - 1, day));
    }
  }

  // Patrón 2: "06/06/2026" o "06-06-2026"
  const m2 = text.match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  if (m2) {
    const day = parseInt(m2[1] as string, 10);
    const month = parseInt(m2[2] as string, 10);
    const year = parseInt(m2[3] as string, 10);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 2000) {
      return new Date(Date.UTC(year, month - 1, day));
    }
  }

  // Patrón 3: "2026-06-06"
  const m3 = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m3) {
    const year = parseInt(m3[1] as string, 10);
    const month = parseInt(m3[2] as string, 10);
    const day = parseInt(m3[3] as string, 10);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 2000) {
      return new Date(Date.UTC(year, month - 1, day));
    }
  }

  return null;
};

/**
 * Intenta parsear un PDF con pdf-parse y extraer la fecha de emisión.
 * Devuelve null si no logra extraer o si no es PDF.
 */
export const tryExtractIssueDateFromPdf = async (file: UploadedFile): Promise<Date | null> => {
  if (!file?.buffer || file.buffer.length === 0) return null;
  const mime = String(file.mimetype || '').toLowerCase();
  if (!mime.includes('pdf')) return null;
  try {
    // pdf-parse no expone tipos oficiales: usamos require dinamico para evitar
    // tener que agregar @types/pdf-parse al build.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pdfParse = require('pdf-parse') as (b: Buffer) => Promise<{ text: string }>;
    const parsed = await pdfParse(file.buffer);
    return extractIssueDateFromText(parsed.text || '');
  } catch (e) {
    console.warn('[CSF] pdf-parse falló:', (e as any)?.message);
    return null;
  }
};

const addMonths = (d: Date, months: number) => {
  const dd = new Date(d.getTime());
  dd.setUTCMonth(dd.getUTCMonth() + months);
  return dd;
};

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/**
 * POST /api/fiscal/constancia
 * multipart fields:
 *   - constancia (File): el archivo PDF/JPG/PNG
 *   - issued_at (string, opcional): YYYY-MM-DD. Requerido si NO se pudo
 *     extraer la fecha del PDF.
 */
export const uploadConstancia = async (req: Request, res: Response): Promise<any> => {
  const userId = (req as any).user?.userId;
  if (!userId) return res.status(401).json({ error: 'No autenticado' });
  return _upsertConstancia(userId, req, res);
};

/**
 * ¿El asesor puede gestionar los datos fiscales de este cliente?
 * Sí cuando: (a) es su cliente asignado (advisor_id / referred_by_id), o
 * (b) tiene una ORDEN DE PAGO para ese cliente (la creó para facturarla),
 * aunque el cliente no esté formalmente asignado a él. Esto evita el falso
 * "Cliente fuera de tu alcance" al facturar una orden propia de un cliente
 * que otro asesor refirió o que aún no tiene asesor asignado.
 */
const advisorScopeOwnsClient = async (advisorId: number, clientId: number): Promise<boolean> => {
  const r = await pool.query(
    `SELECT 1 FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2)
     UNION ALL
     SELECT 1 FROM advisor_payment_orders WHERE client_id = $1 AND advisor_id = $2
     LIMIT 1`,
    [clientId, advisorId]
  );
  return r.rows.length > 0;
};

/**
 * POST /api/advisor/clients/:clientId/constancia
 * Mismo flujo que uploadConstancia pero el asesor sube en nombre de un
 * cliente. El asesor debe poder gestionar al cliente (asignado o con orden).
 */
export const uploadConstanciaForClient = async (req: Request, res: Response): Promise<any> => {
  const advisorIdNum = (req as any).user?.userId;
  if (!advisorIdNum) return res.status(401).json({ error: 'No autenticado' });
  const role = String((req as any).user?.role || '').toLowerCase();
  const clientId = Number(req.params.clientId);
  if (!clientId) return res.status(400).json({ error: 'clientId inválido' });
  // Staff con rol elevado puede subir por cualquier cliente; asesores por sus
  // clientes asignados o aquellos para los que tienen una orden de pago.
  const elevatedRoles = ['super_admin', 'admin', 'director', 'branch_manager', 'customer_service', 'accountant', 'counter_staff'];
  if (!elevatedRoles.includes(role)) {
    if (!(await advisorScopeOwnsClient(advisorIdNum, clientId))) {
      return res.status(403).json({ error: 'Cliente fuera de tu alcance' });
    }
  }
  return _upsertConstancia(clientId, req, res);
};

/**
 * GET /api/advisor/clients/:clientId/constancia
 */
export const getClientConstanciaStatus = async (req: Request, res: Response): Promise<any> => {
  const advisorIdNum = (req as any).user?.userId;
  if (!advisorIdNum) return res.status(401).json({ error: 'No autenticado' });
  const role = String((req as any).user?.role || '').toLowerCase();
  const clientId = Number(req.params.clientId);
  if (!clientId) return res.status(400).json({ error: 'clientId inválido' });
  const elevatedRoles = ['super_admin', 'admin', 'director', 'branch_manager', 'customer_service', 'accountant', 'counter_staff'];
  if (!elevatedRoles.includes(role)) {
    if (!(await advisorScopeOwnsClient(advisorIdNum, clientId))) {
      return res.status(403).json({ error: 'Cliente fuera de tu alcance' });
    }
  }
  return _readConstanciaStatus(clientId, res);
};

/**
 * Implementación interna del upload — usada por uploadConstancia (self)
 * y uploadConstanciaForClient (asesor en nombre del cliente).
 */
const _upsertConstancia = async (userId: number, req: Request, res: Response): Promise<any> => {
  try {
    await ensureCsfColumns();

    const file: UploadedFile | undefined = (req as any).file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      return res.status(400).json({ error: 'No se recibió archivo' });
    }
    const mime = String(file.mimetype || '').toLowerCase();
    const isAccepted = mime.includes('pdf') || mime.startsWith('image/');
    if (!isAccepted) {
      return res.status(400).json({ error: 'Formato no soportado. Sube PDF, JPG o PNG.' });
    }

    // 1) Intentar extraer la fecha del PDF
    let issuedAt: Date | null = await tryExtractIssueDateFromPdf(file);
    let detectionMethod: 'pdf_parse' | 'manual' = issuedAt ? 'pdf_parse' : 'manual';

    // 2) Fallback manual si no se logró
    if (!issuedAt) {
      const manualIso = String((req as any).body?.issued_at || '').slice(0, 10);
      if (manualIso && /^\d{4}-\d{2}-\d{2}$/.test(manualIso)) {
        const parsed = new Date(`${manualIso}T00:00:00.000Z`);
        if (!isNaN(parsed.getTime())) issuedAt = parsed;
      }
    }

    if (!issuedAt) {
      // No se pudo determinar la fecha → pedir input manual
      return res.status(422).json({
        error: 'no_issue_date',
        message: 'No pudimos leer automáticamente la fecha de emisión del PDF. Por favor indícala manualmente.',
        needs_manual_date: true,
      });
    }

    // 3) Validar vigencia: no más de 3 meses
    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    if (issuedAt.getTime() > today.getTime()) {
      return res.status(400).json({
        error: 'future_date',
        message: 'La fecha de emisión no puede ser futura.',
      });
    }
    const ageMs = today.getTime() - issuedAt.getTime();
    if (ageMs > MAX_AGE_MS) {
      return res.status(400).json({
        error: 'expired',
        message: `Tu constancia tiene más de ${MONTHS_VALID} meses de antigüedad. Descarga una más reciente desde el portal SAT.`,
        issued_at: isoDate(issuedAt),
        detection_method: detectionMethod,
      });
    }

    // 4) Calcular valid_until = issued_at + 3 meses
    const validUntil = addMonths(issuedAt, MONTHS_VALID);

    // 5) Subir el archivo (a S3 si configurado; si no, data URL)
    const ext = (file.originalname.split('.').pop() || 'pdf').toLowerCase();
    const key = `fiscal/constancias/${userId}/${Date.now()}.${ext}`;
    const { uploadToS3, isS3Configured } = await import('./s3Service');
    let fileUrl: string;
    if (isS3Configured()) {
      fileUrl = await uploadToS3(file.buffer, key, file.mimetype || 'application/pdf');
    } else {
      fileUrl = `data:${file.mimetype || 'application/pdf'};base64,${file.buffer.toString('base64')}`;
    }

    // 6) Upsert en user_saved_documents
    await pool.query(
      `INSERT INTO user_saved_documents
         (user_id, document_type, file_url, original_filename, issued_at, valid_until, updated_at)
       VALUES ($1, 'constancia_fiscal', $2, $3, $4, $5, NOW())
       ON CONFLICT (user_id, document_type) DO UPDATE SET
         file_url = EXCLUDED.file_url,
         original_filename = EXCLUDED.original_filename,
         issued_at = EXCLUDED.issued_at,
         valid_until = EXCLUDED.valid_until,
         updated_at = NOW()`,
      [userId, fileUrl, file.originalname || 'constancia', isoDate(issuedAt), isoDate(validUntil)]
    );

    // 7) Y ADEMAS, a su razon social: el documento se rutea solo.
    //
    // Esta es la carga de siempre, la que no pregunta a que razon social va.
    // Antes dejaba la constancia en un solo renglon por cliente y la ultima
    // pisaba a la anterior (tarea 879). Ahora se le lee el RFC impreso y, si
    // corresponde a una de las razones sociales del cliente, se guarda tambien
    // ahi. No hace falta preguntar nada ni cambiar la pantalla: el dato de a
    // quien pertenece viene dentro del archivo.
    //
    // Si el RFC no se puede leer, o no es de ninguna de sus razones sociales,
    // no se toca nada: queda el comportamiento viejo y la orden saldra sin
    // constancia antes que con la equivocada.
    try {
      const { rfcs } = await leerPdf(file);
      if (rfcs.length) {
        await ensureConstanciaRazonSocial();
        const enc = await pool.query(
          `UPDATE client_fiscal_profiles
              SET constancia_url = $1, constancia_filename = $2, constancia_subida_at = NOW(),
                  constancia_issued_at = $3, constancia_valid_until = $4
            WHERE user_id = $5 AND UPPER(REGEXP_REPLACE(COALESCE(rfc,''), '[^A-Za-z0-9]', '', 'g')) = ANY($6::text[])
            RETURNING id, razon_social, rfc`,
          [fileUrl, file.originalname || 'constancia', isoDate(issuedAt), isoDate(validUntil), userId, rfcs]
        );
        if (enc.rows.length) {
          console.log(`[CSF] la constancia del cliente ${userId} se ruteo sola a `
            + enc.rows.map((r: any) => `${r.razon_social} (${r.rfc})`).join(', ')
            + ` — RFC leido dentro del PDF`);
        } else {
          console.warn(`[CSF] el PDF del cliente ${userId} dice RFC ${rfcs.join('/')} y ninguna de sus `
            + 'razones sociales coincide: no se asigno a ninguna.');
        }
      }
    } catch (e: any) {
      console.warn('[CSF] no se pudo rutear por RFC:', e?.message);
    }

    return res.json({
      ok: true,
      file_url: fileUrl,
      original_filename: file.originalname,
      issued_at: isoDate(issuedAt),
      valid_until: isoDate(validUntil),
      is_valid: true,
      detection_method: detectionMethod,
    });
  } catch (err: any) {
    console.error('[CSF] _upsertConstancia error:', err);
    return res.status(500).json({ error: 'Error al subir la constancia', details: err?.message });
  }
};

/**
 * GET /api/fiscal/constancia
 * Devuelve estado actual de la constancia del cliente con flag is_valid.
 */
export const getConstanciaStatus = async (req: Request, res: Response): Promise<any> => {
  const userId = (req as any).user?.userId;
  if (!userId) return res.status(401).json({ error: 'No autenticado' });
  return _readConstanciaStatus(userId, res);
};

const _readConstanciaStatus = async (userId: number, res: Response): Promise<any> => {
  try {
    await ensureCsfColumns();
    const r = await pool.query(
      `SELECT file_url, original_filename, issued_at, valid_until, updated_at
         FROM user_saved_documents
        WHERE user_id = $1 AND document_type = 'constancia_fiscal'
        LIMIT 1`,
      [userId]
    );
    if (r.rows.length === 0) {
      return res.json({ exists: false });
    }
    const row = r.rows[0];
    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const validUntilDate = row.valid_until ? new Date(`${isoDate(new Date(row.valid_until))}T00:00:00.000Z`) : null;
    const isValid = !!(validUntilDate && validUntilDate.getTime() >= today.getTime());
    const daysToExpire = validUntilDate
      ? Math.ceil((validUntilDate.getTime() - today.getTime()) / (24 * 60 * 60 * 1000))
      : null;
    // El bucket es privado: la URL cruda de S3 devuelve AccessDenied (XML), que
    // el navegador enseña como "códigos raros" al abrir la constancia (tarea
    // 1238). Se firma, igual que los demás endpoints de constancia.
    const { signS3UrlIfNeeded } = await import('./s3Service');
    const fileUrlFirmada = (await signS3UrlIfNeeded(row.file_url, 7 * 24 * 60 * 60)) || row.file_url;
    return res.json({
      exists: true,
      file_url: fileUrlFirmada,
      original_filename: row.original_filename,
      issued_at: row.issued_at ? isoDate(new Date(row.issued_at)) : null,
      valid_until: row.valid_until ? isoDate(new Date(row.valid_until)) : null,
      is_valid: isValid,
      days_to_expire: daysToExpire,
      updated_at: row.updated_at,
    });
  } catch (err: any) {
    console.error('[CSF] _readConstanciaStatus error:', err);
    return res.status(500).json({ error: 'Error al consultar constancia', details: err?.message });
  }
};

/* ───────────────────────────────────────────────────────────────────────────
 *  La constancia POR RAZON SOCIAL
 *
 *  Todo lo de arriba guarda UNA constancia por cliente, en
 *  user_saved_documents, con una fila por (user_id, document_type). Eso fue el
 *  defecto de la tarea 879: un cliente que factura a siete razones sociales
 *  solo podia tener una constancia guardada y cada carga pisaba la anterior.
 *  La orden XP992718 (THE HAIR DIAGRAM) salio con la constancia de EUROPARTES
 *  y la factura se emitio mal.
 *
 *  Lo de aqui abajo la guarda por RAZON SOCIAL, en client_fiscal_profiles, que
 *  si esta separada por RFC. Y valida el CONTENIDO: lee el RFC impreso dentro
 *  del PDF y exige que sea el de la razon social a la que se esta subiendo.
 *
 *  Esa validacion la pidio el proveedor y la distincion es suya: separar el
 *  almacen por RFC asegura DE DONDE sale el archivo, no QUE DICE. Si alguien
 *  sube el PDF de una empresa dentro del perfil de otra, la separacion no lo
 *  ve. Leer el documento si.
 *  ─────────────────────────────────────────────────────────────────────────── */

/** Columnas de la constancia en client_fiscal_profiles. Idempotente. */
let _colsRazonSocial = false;
export const ensureConstanciaRazonSocial = async (): Promise<void> => {
  if (_colsRazonSocial) return;
  try {
    await pool.query(`
      ALTER TABLE client_fiscal_profiles
        ADD COLUMN IF NOT EXISTS constancia_url TEXT,
        ADD COLUMN IF NOT EXISTS constancia_filename TEXT,
        ADD COLUMN IF NOT EXISTS constancia_subida_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS constancia_issued_at DATE,
        ADD COLUMN IF NOT EXISTS constancia_valid_until DATE
    `);
    _colsRazonSocial = true;
  } catch (e) {
    console.warn('[CSF/RS] no se pudieron asegurar columnas:', (e as any)?.message);
  }
};

/**
 * Los RFC que trae impresos un texto de constancia.
 *
 * Un RFC es 3 letras (moral) o 4 (fisica), 6 digitos de fecha y 3 de
 * homoclave. El PDF del SAT trae el del contribuyente, y a veces mas de una
 * coincidencia porque el patron tambien pega en cadenas del QR o del sello.
 * Por eso se devuelven todos y el que decide es quien compara: basta con que
 * el RFC del perfil este ENTRE ellos.
 */
export const rfcsDeTexto = (texto: string): string[] => {
  if (!texto) return [];
  const t = stripAccents(texto).toUpperCase();
  const encontrados = t.match(/\b[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}\b/g) || [];
  return [...new Set(encontrados)];
};

/** Lee el texto de un PDF una sola vez y devuelve fecha de emision + RFCs. */
const leerPdf = async (file: UploadedFile): Promise<{ texto: string; emision: Date | null; rfcs: string[] }> => {
  const mime = String(file.mimetype || '').toLowerCase();
  if (!mime.includes('pdf')) return { texto: '', emision: null, rfcs: [] };
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pdfParse = require('pdf-parse') as (b: Buffer) => Promise<{ text: string }>;
    const texto = (await pdfParse(file.buffer)).text || '';
    return { texto, emision: extractIssueDateFromText(texto), rfcs: rfcsDeTexto(texto) };
  } catch (e) {
    console.warn('[CSF/RS] pdf-parse fallo:', (e as any)?.message);
    return { texto: '', emision: null, rfcs: [] };
  }
};

const normRfc = (v: any) => String(v || '').toUpperCase().replace(/[^A-Z0-9Ñ&]/g, '');

/** El estado de la constancia de una razon social, con su vigencia. */
const estadoDeConstancia = (row: any) => {
  const hoyMs = (() => { const n = new Date(); return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()); })();
  const vence = row.constancia_valid_until ? new Date(`${isoDate(new Date(row.constancia_valid_until))}T00:00:00.000Z`) : null;
  return {
    tiene: !!row.constancia_url,
    constancia_url: row.constancia_url || null,
    constancia_filename: row.constancia_filename || null,
    constancia_subida_at: row.constancia_subida_at || null,
    issued_at: row.constancia_issued_at ? isoDate(new Date(row.constancia_issued_at)) : null,
    valid_until: row.constancia_valid_until ? isoDate(new Date(row.constancia_valid_until)) : null,
    vigente: !!(vence && vence.getTime() >= hoyMs),
    dias_para_vencer: vence ? Math.ceil((vence.getTime() - hoyMs) / 86400000) : null,
  };
};

/** Las razones sociales de un cliente, cada una con su constancia. */
export const listarRazonesSocialesConConstancia = async (userId: number) => {
  await ensureConstanciaRazonSocial();
  const r = await pool.query(
    `SELECT id, razon_social, rfc, codigo_postal, regimen_fiscal, uso_cfdi, is_default,
            constancia_url, constancia_filename, constancia_subida_at,
            constancia_issued_at, constancia_valid_until
       FROM client_fiscal_profiles
      WHERE user_id = $1 AND COALESCE(activo, TRUE) = TRUE
      ORDER BY is_default DESC, id DESC`,
    [userId]
  );
  const { signS3UrlIfNeeded } = await import('./s3Service');
  return Promise.all(r.rows.map(async (row: any) => {
    const est = estadoDeConstancia(row);
    if (est.constancia_url) {
      est.constancia_url = (await signS3UrlIfNeeded(est.constancia_url, 7 * 24 * 60 * 60)) || est.constancia_url;
    }
    return {
      id: row.id, razon_social: row.razon_social, rfc: row.rfc,
      codigo_postal: row.codigo_postal, regimen_fiscal: row.regimen_fiscal,
      uso_cfdi: row.uso_cfdi, is_default: row.is_default,
      constancia: est,
    };
  }));
};

/**
 * El guardado. Rechaza si el RFC del documento no es el de la razon social.
 *
 * Cuando el PDF no se puede leer —una foto, un escaneo sin texto— no se
 * inventa: se guarda y se avisa que no se pudo comprobar. Bloquear ahi dejaria
 * fuera cargas legitimas, y el punto es que el archivo correcto llegue a su
 * razon social, no que no llegue ninguno.
 */
const _guardarConstanciaDePerfil = async (
  userId: number, profileId: number, req: Request, res: Response,
): Promise<any> => {
  try {
    await ensureConstanciaRazonSocial();

    const perfil = await pool.query(
      `SELECT id, razon_social, rfc FROM client_fiscal_profiles WHERE id = $1 AND user_id = $2`,
      [profileId, userId]
    );
    if (perfil.rows.length === 0) {
      return res.status(404).json({ error: 'Esa razón social no es de este cliente' });
    }
    const rfcPerfil = normRfc(perfil.rows[0].rfc);
    const razonPerfil = String(perfil.rows[0].razon_social || '').trim();

    const file: UploadedFile | undefined = (req as any).file;
    if (!file?.buffer?.length) return res.status(400).json({ error: 'No se recibió archivo' });
    const mime = String(file.mimetype || '').toLowerCase();
    if (!mime.includes('pdf') && !mime.startsWith('image/')) {
      return res.status(400).json({ error: 'Formato no soportado. Sube PDF, JPG o PNG.' });
    }

    const { emision, rfcs } = await leerPdf(file);

    // ── La validacion del contenido ──────────────────────────────────────────
    // Si el documento dice de quien es y no es de esta razon social, no se
    // guarda. Este es el caso que ninguna separacion por RFC puede ver: el
    // archivo viene del lugar correcto y dice otra cosa.
    if (rfcs.length > 0 && !rfcs.includes(rfcPerfil)) {
      return res.status(400).json({
        error: 'rfc_no_coincide',
        message: `Esta constancia no es de ${razonPerfil}. El documento está a nombre del RFC `
          + `${rfcs[0]} y esta razón social es ${rfcPerfil}. Sube la constancia que corresponde, `
          + 'o cárgala en la razón social correcta.',
        rfc_del_documento: rfcs[0],
        rfc_de_la_razon_social: rfcPerfil,
      });
    }
    const comprobado = rfcs.includes(rfcPerfil);

    // ── Vigencia ─────────────────────────────────────────────────────────────
    let emitida = emision;
    if (!emitida) {
      const manual = String((req as any).body?.issued_at || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(manual)) {
        const p = new Date(`${manual}T00:00:00.000Z`);
        if (!isNaN(p.getTime())) emitida = p;
      }
    }
    if (!emitida) {
      return res.status(422).json({
        error: 'no_issue_date',
        message: 'No pudimos leer la fecha de emisión del documento. Indícala manualmente.',
        needs_manual_date: true,
      });
    }
    const n = new Date();
    const hoy = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
    if (emitida.getTime() > hoy.getTime()) {
      return res.status(400).json({ error: 'future_date', message: 'La fecha de emisión no puede ser futura.' });
    }
    if (hoy.getTime() - emitida.getTime() > MAX_AGE_MS) {
      return res.status(400).json({
        error: 'expired',
        message: `Esa constancia tiene más de ${MONTHS_VALID} meses. Descarga una más reciente del portal del SAT.`,
        issued_at: isoDate(emitida),
      });
    }
    const vigenteHasta = addMonths(emitida, MONTHS_VALID);

    // ── Guardar ──────────────────────────────────────────────────────────────
    // La clave lleva el id del perfil: asi dos razones sociales del mismo
    // cliente nunca comparten ruta y un archivo no puede pisar al otro, que es
    // exactamente lo que paso en la tabla vieja.
    const ext = (file.originalname?.split('.').pop() || 'pdf').toLowerCase();
    const key = `fiscal/constancias/${userId}/rs${profileId}-${Date.now()}.${ext}`;
    const { uploadToS3, isS3Configured } = await import('./s3Service');
    const url = isS3Configured()
      ? await uploadToS3(file.buffer, key, file.mimetype || 'application/pdf')
      : `data:${file.mimetype || 'application/pdf'};base64,${file.buffer.toString('base64')}`;

    await pool.query(
      `UPDATE client_fiscal_profiles
          SET constancia_url = $1, constancia_filename = $2, constancia_subida_at = NOW(),
              constancia_issued_at = $3, constancia_valid_until = $4
        WHERE id = $5 AND user_id = $6`,
      [url, file.originalname || 'constancia', isoDate(emitida), isoDate(vigenteHasta), profileId, userId]
    );

    console.log(`[CSF/RS] constancia de ${razonPerfil} (${rfcPerfil}) guardada para el cliente ${userId}`
      + ` — RFC del documento ${comprobado ? 'comprobado' : 'no legible'}`);

    return res.json({
      ok: true,
      profile_id: profileId,
      razon_social: razonPerfil,
      rfc: rfcPerfil,
      rfc_comprobado: comprobado,
      aviso: comprobado ? null
        : 'No pudimos leer el RFC dentro del documento, así que no lo comprobamos. Revisa que sea el correcto.',
      issued_at: isoDate(emitida),
      valid_until: isoDate(vigenteHasta),
    });
  } catch (err: any) {
    console.error('[CSF/RS] _guardarConstanciaDePerfil:', err);
    return res.status(500).json({ error: 'Error al subir la constancia', details: err?.message });
  }
};

/* ── CLIENTE: sus propias razones sociales ─────────────────────────────────── */

/** GET /api/fiscal/razones-sociales */
export const listarMisRazonesSociales = async (req: Request, res: Response): Promise<any> => {
  const userId = (req as any).user?.userId;
  if (!userId) return res.status(401).json({ error: 'No autenticado' });
  try {
    return res.json({ profiles: await listarRazonesSocialesConConstancia(userId) });
  } catch (e: any) {
    console.error('[CSF/RS] listarMisRazonesSociales:', e);
    return res.status(500).json({ error: 'Error al listar razones sociales' });
  }
};

/** POST /api/fiscal/razones-sociales/:profileId/constancia */
export const subirMiConstanciaDeRazonSocial = async (req: Request, res: Response): Promise<any> => {
  const userId = (req as any).user?.userId;
  if (!userId) return res.status(401).json({ error: 'No autenticado' });
  const profileId = Number(req.params.profileId);
  if (!profileId) return res.status(400).json({ error: 'profileId inválido' });
  return _guardarConstanciaDePerfil(userId, profileId, req, res);
};

/* ── ASESOR Y STAFF: en nombre de un cliente ───────────────────────────────── */

const ROLES_ELEVADOS = ['super_admin', 'admin', 'director', 'branch_manager', 'customer_service', 'accountant', 'counter_staff'];

/** ¿Puede este usuario tocar los datos fiscales de ese cliente? */
const puedeGestionar = async (req: Request, clientId: number): Promise<boolean> => {
  const uid = (req as any).user?.userId;
  if (!uid) return false;
  if (uid === clientId) return true;
  const role = String((req as any).user?.role || '').toLowerCase();
  if (ROLES_ELEVADOS.includes(role)) return true;
  return advisorScopeOwnsClient(uid, clientId);
};

/** GET /api/advisor/clients/:clientId/razones-sociales */
export const listarRazonesSocialesDeCliente = async (req: Request, res: Response): Promise<any> => {
  const clientId = Number(req.params.clientId);
  if (!clientId) return res.status(400).json({ error: 'clientId inválido' });
  if (!(await puedeGestionar(req, clientId))) return res.status(403).json({ error: 'Cliente fuera de tu alcance' });
  try {
    return res.json({ profiles: await listarRazonesSocialesConConstancia(clientId) });
  } catch (e: any) {
    console.error('[CSF/RS] listarRazonesSocialesDeCliente:', e);
    return res.status(500).json({ error: 'Error al listar razones sociales' });
  }
};

/** POST /api/advisor/clients/:clientId/razones-sociales/:profileId/constancia */
export const subirConstanciaDeRazonSocialDeCliente = async (req: Request, res: Response): Promise<any> => {
  const clientId = Number(req.params.clientId);
  const profileId = Number(req.params.profileId);
  if (!clientId || !profileId) return res.status(400).json({ error: 'Parámetros inválidos' });
  if (!(await puedeGestionar(req, clientId))) return res.status(403).json({ error: 'Cliente fuera de tu alcance' });
  return _guardarConstanciaDePerfil(clientId, profileId, req, res);
};
