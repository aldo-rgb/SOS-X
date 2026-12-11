/**
 * fiscalController.ts
 * 
 * Controlador para manejo de datos fiscales y facturación CFDI 4.0
 * Integración con Facturama (multiemisor)
 */

import { Request, Response } from 'express';
import { pool } from './db';
import { sqlUrlFactura } from './facturaArchivo';
import { FacturamaClient, FacturamaError } from './facturamaClient';

// Interfaz extendida de Request con usuario autenticado
interface AuthRequest extends Request {
  user?: {
    userId: number;
    email: string;
    role: string;
    id?: number;
    name?: string;
  };
}

// ============================================
// OBTENER DATOS FISCALES DEL USUARIO
// ============================================
export const getFiscalData = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user?.userId || req.user?.id;

    const result = await pool.query(`
      SELECT 
        fiscal_razon_social,
        fiscal_rfc,
        fiscal_codigo_postal,
        fiscal_regimen_fiscal,
        fiscal_uso_cfdi
      FROM users
      WHERE id = $1
    `, [userId]);

    if (result.rows.length === 0) {
      res.status(404).json({ error: 'Usuario no encontrado' });
      return;
    }

    const fiscalData = result.rows[0];
    
    // Verificar si tiene datos fiscales completos
    const hasCompleteData = fiscalData.fiscal_razon_social && 
                           fiscalData.fiscal_rfc && 
                           fiscalData.fiscal_codigo_postal &&
                           fiscalData.fiscal_regimen_fiscal;

    res.json({
      success: true,
      hasCompleteData,
      fiscal: {
        razon_social: fiscalData.fiscal_razon_social || '',
        rfc: fiscalData.fiscal_rfc || '',
        codigo_postal: fiscalData.fiscal_codigo_postal || '',
        regimen_fiscal: fiscalData.fiscal_regimen_fiscal || '',
        uso_cfdi: fiscalData.fiscal_uso_cfdi || 'G03'
      }
    });
  } catch (error: any) {
    console.error('Error obteniendo datos fiscales:', error);
    res.status(500).json({ error: 'Error al obtener datos fiscales', details: error.message });
  }
};

// ============================================
// GUARDAR/ACTUALIZAR DATOS FISCALES
// ============================================
export const updateFiscalData = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user?.userId || req.user?.id;
    const { razon_social, rfc, codigo_postal, regimen_fiscal, uso_cfdi } = req.body;

    // Validaciones básicas
    if (!razon_social || !rfc || !codigo_postal || !regimen_fiscal) {
      res.status(400).json({ 
        error: 'Datos incompletos',
        message: 'Se requiere: razón social, RFC, código postal y régimen fiscal'
      });
      return;
    }

    // Validar formato RFC (persona física: 13 caracteres, persona moral: 12)
    const rfcUpperCase = rfc.toUpperCase().trim();
    if (rfcUpperCase.length !== 12 && rfcUpperCase.length !== 13) {
      res.status(400).json({ 
        error: 'RFC inválido',
        message: 'El RFC debe tener 12 caracteres (persona moral) o 13 caracteres (persona física)'
      });
      return;
    }

    // Validar código postal (5 dígitos)
    const cpTrimmed = codigo_postal.trim();
    if (!/^\d{5}$/.test(cpTrimmed)) {
      res.status(400).json({ 
        error: 'Código postal inválido',
        message: 'El código postal debe tener 5 dígitos'
      });
      return;
    }

    // Actualizar datos fiscales del usuario
    await pool.query(`
      UPDATE users SET
        fiscal_razon_social = $1,
        fiscal_rfc = $2,
        fiscal_codigo_postal = $3,
        fiscal_regimen_fiscal = $4,
        fiscal_uso_cfdi = $5
      WHERE id = $6
    `, [
      razon_social.trim(),
      rfcUpperCase,
      cpTrimmed,
      regimen_fiscal,
      uso_cfdi || 'G03',
      userId
    ]);

    res.json({
      success: true,
      message: 'Datos fiscales actualizados correctamente'
    });
  } catch (error: any) {
    console.error('Error actualizando datos fiscales:', error);
    res.status(500).json({ error: 'Error al actualizar datos fiscales', details: error.message });
  }
};

// ============================================
// OBTENER CATÁLOGO DE REGÍMENES FISCALES
// ============================================
export const getRegimenesFiscales = async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await pool.query(`
      SELECT clave, descripcion, persona_fisica, persona_moral
      FROM sat_regimen_fiscal
      ORDER BY clave
    `);

    res.json({
      success: true,
      regimenes: result.rows
    });
  } catch (error: any) {
    console.error('Error obteniendo regímenes fiscales:', error);
    res.status(500).json({ error: 'Error al obtener catálogo', details: error.message });
  }
};

// ============================================
// OBTENER CATÁLOGO DE USOS CFDI
// ============================================
export const getUsosCFDI = async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await pool.query(`
      SELECT clave, descripcion, persona_fisica, persona_moral
      FROM sat_uso_cfdi
      ORDER BY clave
    `);

    res.json({
      success: true,
      usos: result.rows
    });
  } catch (error: any) {
    console.error('Error obteniendo usos CFDI:', error);
    res.status(500).json({ error: 'Error al obtener catálogo', details: error.message });
  }
};

// ============================================
// OBTENER HISTORIAL DE FACTURAS DEL USUARIO
// ============================================
export const getFacturasUsuario = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user?.userId || req.user?.id;

    const result = await pool.query(`
      SELECT 
        id,
        facturama_id,
        facturapi_id,
        uuid_sat,
        receptor_rfc,
        receptor_razon_social,
        subtotal,
        total,
        currency,
        folio,
        serie,
        -- El enlace se arma al vuelo desde el UUID. La columna guarda el del API
        -- de Facturama (api.facturama.mx/cfdi/pdf/issued/...), que a quien no
        -- lleve nuestras credenciales le contesta que se denego la
        -- autorizacion: el cliente tocaba "descargar" y salia a una pagina con
        -- error (TKT-2026-3258). Mismo criterio que ya usa contabilidad.
        ${sqlUrlFactura('facturas_emitidas', 'pdf')} AS pdf_url,
        ${sqlUrlFactura('facturas_emitidas', 'xml')} AS xml_url,
        status,
        created_at
      FROM facturas_emitidas
      WHERE user_id = $1
      ORDER BY created_at DESC
      LIMIT 50
    `, [userId]);

    res.json({
      success: true,
      facturas: result.rows
    });
  } catch (error: any) {
    console.error('Error obteniendo facturas:', error);
    res.status(500).json({ error: 'Error al obtener facturas', details: error.message });
  }
};

// ============================================
// CREAR FACTURA CON FACTURAMA
// (Llamado desde webhook de Openpay cuando el pago es exitoso)
// ============================================

// Mapeo de ServiceType a service_type en service_company_config
const SERVICE_TYPE_MAP_FISCAL: Record<string, string> = {
  po_box: 'POBOX_USA',
  aereo: 'AIR_CHN_MX',
  tdi: 'TDI_EXPRESS',
  maritimo: 'SEA_CHN_MX',
  terrestre: 'NATIONAL',
  dhl: 'AA_DHL'
};

// Mapeo de ServiceType (corto) a la clave del toggle "Facturas EntregaX"
const FACTURA_TOGGLE_KEY: Record<string, 'pobox' | 'maritimo' | 'aereo' | 'tdi_express' | 'dhl'> = {
  po_box: 'pobox', pobox: 'pobox',
  maritimo: 'maritimo',
  aereo: 'aereo',
  tdi: 'tdi_express',
  tdi_express: 'tdi_express',
  dhl: 'dhl',
};

/**
 * ¿Está habilitada la facturación AUTOMÁTICA (timbrado inmediato) para el
 * servicio? Lee el toggle "Facturas EntregaX" (system_configurations).
 * - Si está OFF (master o por servicio): las solicitudes se difieren a
 *   "Pendientes por Timbrar" en vez de timbrarse al instante.
 * - Default TRUE (auto) si no se ha configurado. Aplica a TODOS los usuarios
 *   (incluidos testers como S1).
 * - Falla en abierto (TRUE) si la consulta falla, para no romper la facturación.
 */
export const isAutoFacturaEnabled = async (serviceShort?: string, emitterId?: number | null): Promise<boolean> => {
  try {
    const r = await pool.query(
      `SELECT config_value FROM system_configurations WHERE config_key = 'facturas_enabled' AND is_active = TRUE LIMIT 1`
    );
    const cfg = r.rows[0]?.config_value;
    if (!cfg) return true;                 // sin configurar → auto
    if (cfg.enabled === false) return false; // master apagado
    // Por EMPRESA (emisor): si esta empresa está apagada, no se auto-timbra.
    if (emitterId != null && cfg.by_emitter && cfg.by_emitter[String(emitterId)] === false) return false;
    // Por SERVICIO.
    const key = FACTURA_TOGGLE_KEY[String(serviceShort || '').toLowerCase()];
    if (key && cfg.by_service?.[key] === false) return false;
    return true;
  } catch {
    return true;
  }
};

// Toggle EXCLUSIVO de facturación automática para pagos por PayPal. Global
// (no por empresa). Default TRUE (fail-open). Independiente del toggle general:
// permite apagar SOLO el auto-timbrado de PayPal.
export const isPaypalAutoFacturaEnabled = async (): Promise<boolean> => {
  try {
    const r = await pool.query(
      `SELECT config_value FROM system_configurations WHERE config_key = 'auto_invoice_paypal_enabled' AND is_active = TRUE LIMIT 1`
    );
    const cfg = r.rows[0]?.config_value;
    return cfg?.enabled !== false; // sin configurar o true → auto
  } catch {
    return true;
  }
};

export const createInvoice = async (
  paymentData: {
    paymentId: string;
    paymentType: 'openpay' | 'pobox' | 'paypal';
    userId: number;
    amount: number;
    currency: string;
    paymentMethod: string; // 'card', 'spei', 'paypal'
    description: string;
    packageIds?: number[];
    serviceType?: string; // 'po_box', 'aereo', 'maritimo', etc.
    // Qué pago se factura (tarea 581): orden, fecha real del depósito y movimiento del banco.
    paymentReference?: string | null;
    fechaPago?: string | null;
    bankEntryId?: number | null;
  }
): Promise<{ success: boolean; uuid?: string | undefined; pdfUrl?: string | undefined; xmlUrl?: string | undefined; emitterId?: number | undefined; error?: string | undefined; deferred?: boolean | undefined }> => {
  try {
    // 0. Toggle "Facturas EntregaX": si la facturación automática está apagada
    //    para este servicio, NO se timbra; la solicitud queda como pendiente por
    //    timbrar (el pago conserva requiere_factura=true).
    if (!(await isAutoFacturaEnabled(paymentData.serviceType))) {
      return { success: false, deferred: true, error: 'Facturación automática desactivada — pendiente por timbrar' };
    }
    // 0.b Toggle EXCLUSIVO de PayPal: si el pago es PayPal y ese toggle está
    //     apagado, NO se timbra aunque el general esté encendido.
    if ((paymentData.paymentMethod === 'paypal' || paymentData.paymentType === 'paypal') && !(await isPaypalAutoFacturaEnabled())) {
      return { success: false, deferred: true, error: 'Facturación automática de PayPal desactivada — pendiente por timbrar' };
    }

    // 0.c 🛡️ Idempotencia antes de timbrar (tarea 1229): si esta orden/pago YA
    //     tiene un CFDI VIGENTE, no se timbra otra vez y se devuelve el existente.
    //     Evita el doble timbrado cuando el barredor o la validación de los cortes
    //     de bancos vuelven a correr sobre el mismo pago (caso UW-350832BA: una
    //     misma orden quedó timbrada dos veces). Un CFDI CANCELADO no cuenta: ahí
    //     sí se puede re-timbrar. La verificación es por payment_reference cuando
    //     existe (la orden), y si no, por (payment_id, payment_type).
    try {
      const dupSql = paymentData.paymentReference
        ? `payment_reference = $1`
        : `payment_id = $1 AND payment_type = $2`;
      const dupArgs: any[] = paymentData.paymentReference
        ? [paymentData.paymentReference]
        : [String(paymentData.paymentId), paymentData.paymentType];
      const dup = await pool.query(
        `SELECT uuid_sat, fiscal_emitter_id FROM facturas_emitidas
          WHERE ${dupSql}
            AND uuid_sat IS NOT NULL
            AND LOWER(COALESCE(status,'valid')) NOT IN ('canceled','cancelled','cancelada')
          ORDER BY created_at DESC LIMIT 1`,
        dupArgs);
      if (dup.rows[0]) {
        console.log(`🛡️ [idempotencia] ${paymentData.paymentReference || paymentData.paymentId} ya tiene CFDI vigente (${dup.rows[0].uuid_sat}); no se timbra otra vez.`);
        const { urlPublicaFactura } = await import('./facturaArchivo');
        return {
          success: true,
          uuid: dup.rows[0].uuid_sat,
          pdfUrl: urlPublicaFactura(dup.rows[0].uuid_sat, 'pdf') || undefined,
          xmlUrl: urlPublicaFactura(dup.rows[0].uuid_sat, 'xml') || undefined,
          emitterId: dup.rows[0].fiscal_emitter_id || undefined,
        };
      }
    } catch (e: any) {
      console.warn('[idempotencia] no pude verificar CFDI existente:', e?.message);
    }

    // 1. Obtener datos fiscales del usuario
    const userResult = await pool.query(`
      SELECT 
        fiscal_razon_social,
        fiscal_rfc,
        fiscal_codigo_postal,
        fiscal_regimen_fiscal,
        fiscal_uso_cfdi,
        email
      FROM users
      WHERE id = $1
    `, [paymentData.userId]);

    if (userResult.rows.length === 0) {
      return { success: false, error: 'Usuario no encontrado' };
    }

    const fiscalData = userResult.rows[0];

    // Verificar datos fiscales completos
    if (!fiscalData.fiscal_razon_social || !fiscalData.fiscal_rfc || !fiscalData.fiscal_codigo_postal || !fiscalData.fiscal_regimen_fiscal) {
      return { success: false, error: 'Datos fiscales incompletos' };
    }

    // 2. Resolver emisor (con credenciales Facturama). Buscar por servicio o por defecto.
    const serviceType = SERVICE_TYPE_MAP_FISCAL[paymentData.serviceType || 'po_box'] || 'POBOX_USA';
    
    let emitter: any = null;

    const configByService = await pool.query(`
      SELECT fe.id, fe.alias, fe.rfc, fe.business_name, fe.fiscal_regime, fe.zip_code,
             fe.facturama_username, fe.facturama_password, fe.facturama_environment
      FROM service_company_config scc
      JOIN fiscal_emitters fe ON scc.emitter_id = fe.id
      WHERE scc.service_type = $1 AND scc.is_active = TRUE AND fe.is_active = TRUE
        AND fe.facturama_username IS NOT NULL AND fe.facturama_password IS NOT NULL
    `, [serviceType]);

    if (configByService.rows.length > 0) {
      emitter = configByService.rows[0];
      console.log(`🔑 Facturama emisor por servicio (${serviceType}) -> ${emitter.alias}`);
    } else {
      const defaultEmitter = await pool.query(`
        SELECT id, alias, rfc, business_name, fiscal_regime, zip_code,
               facturama_username, facturama_password, facturama_environment
        FROM fiscal_emitters 
        WHERE is_active = TRUE
          AND facturama_username IS NOT NULL AND facturama_password IS NOT NULL
        ORDER BY id LIMIT 1
      `);
      if (defaultEmitter.rows.length > 0) {
        emitter = defaultEmitter.rows[0];
        console.log(`🔑 Facturama emisor por defecto -> ${emitter.alias}`);
      }
    }

    if (!emitter) {
      return { success: false, error: 'No hay emisor con credenciales Facturama configurado para este servicio' };
    }

    // 2.5 Toggle POR EMPRESA: si la facturación automática está apagada para ESTA
    //     empresa emisora, se difiere (queda Pendiente por Timbrar), sin error.
    if (!(await isAutoFacturaEnabled(paymentData.serviceType, emitter.id))) {
      return { success: false, deferred: true, error: 'Facturación automática desactivada para esta empresa — pendiente por timbrar' };
    }

    // 3. Mapear método de pago a clave SAT
    let paymentForm: string;
    switch (String(paymentData.paymentMethod || '').toLowerCase()) {
      case 'card':
        paymentForm = '04'; // Tarjeta de crédito
        break;
      case 'spei':
      case 'transferencia':
        paymentForm = '03'; // Transferencia electrónica
        break;
      case 'cash':
      case 'efectivo':
        paymentForm = '01'; // Efectivo
        break;
      case 'paypal':
        paymentForm = '31'; // Intermediario pagos
        break;
      default:
        paymentForm = '99'; // Por definir (credit/wallet/otros)
    }

    // 4. Timbrar con Facturama
    let factura: any;
    try {
      const facturama = new FacturamaClient({
        id: emitter.id,
        rfc: emitter.rfc,
        business_name: emitter.business_name,
        fiscal_regime: emitter.fiscal_regime,
        zip_code: emitter.zip_code,
        facturama_username: emitter.facturama_username,
        facturama_password: emitter.facturama_password,
        facturama_environment: emitter.facturama_environment
      });

      // Folio auto-incremental por emisor (sin serie). Arranca en 1.
      let autoFolio = 1;
      try {
        const maxRes = await pool.query(
          `SELECT COALESCE(MAX(folio::int), 0) AS max_folio
             FROM facturas_emitidas
            WHERE fiscal_emitter_id = $1
              AND serie IS NULL
              AND folio ~ '^[0-9]+$'`,
          [emitter.id]
        );
        autoFolio = Number(maxRes.rows[0]?.max_folio || 0) + 1;
      } catch (e) {
        console.warn('[fiscalController] no se pudo calcular folio automático, usando 1:', e);
      }

      factura = await facturama.invoices.create({
        folio_number: autoFolio,
        customer: {
          legal_name: fiscalData.fiscal_razon_social,
          tax_id: fiscalData.fiscal_rfc,
          tax_system: fiscalData.fiscal_regimen_fiscal,
          address: { zip: fiscalData.fiscal_codigo_postal },
          email: fiscalData.email
        },
        items: [{
          quantity: 1,
          product: {
            description: paymentData.description || `Servicio de Logística - ${paymentData.packageIds?.length || 1} paquete(s)`,
            product_key: '78101800',
            // El monto recibido es el TOTAL pagado (IVA incluido). Se factura el
            // neto (monto / 1.16) para que neto + 16% IVA = monto pagado exacto.
            price: Math.round((paymentData.amount / 1.16) * 100) / 100,
            taxes: [{ type: 'IVA', rate: 0.16 }]
          }
        }],
        use: fiscalData.fiscal_uso_cfdi || 'G03',
        payment_form: paymentForm,
        payment_method: 'PUE',
        currency: paymentData.currency || 'MXN'
      });
    } catch (err: any) {
      console.error('❌ Error Facturama:', err.message, err.details);
      return { success: false, error: err.message || 'Error al crear factura' };
    }

    // 5. Guardar factura en base de datos
    await pool.query(`
      INSERT INTO facturas_emitidas (
        facturama_id, uuid_sat, user_id, payment_id, payment_type,
        receptor_rfc, receptor_razon_social, receptor_codigo_postal,
        receptor_regimen_fiscal, receptor_uso_cfdi,
        subtotal, total, currency, payment_form,
        folio, serie, pdf_url, xml_url, status, fiscal_emitter_id,
        payment_reference, fecha_pago, bank_entry_id
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16, $17, $18, 'valid', $19,
        $20, $21, $22
      )
    `, [
      factura.id,
      factura.uuid,
      paymentData.userId,
      paymentData.paymentId,
      paymentData.paymentType,
      fiscalData.fiscal_rfc,
      fiscalData.fiscal_razon_social,
      fiscalData.fiscal_codigo_postal,
      fiscalData.fiscal_regimen_fiscal,
      fiscalData.fiscal_uso_cfdi,
      factura.subtotal,
      factura.total,
      // 🛡️ Clamp a 10 chars (columnas varchar(10)): evita "value too long".
      // currency debe ser código ISO (MXN/USD); payment_form código SAT de 2 dígitos.
      String(factura.currency || paymentData.currency || 'MXN').trim().slice(0, 10),
      String(paymentForm).trim().slice(0, 10),
      factura.folio_number,
      factura.series || null,
      factura.pdf_url,
      factura.xml_url,
      emitter.id,
      paymentData.paymentReference || null,
      paymentData.fechaPago || null,
      paymentData.bankEntryId || null,
    ]);

    console.log(`✅ Factura creada: ${factura.uuid} por ${emitter.alias} (emitterId=${emitter.id})`);

    // Hacia afuera va NUESTRO enlace, no el del API de Facturama: ese responde
    // 401 y el navegador abre la ventana de usuario y contraseña
    // (TKT-2026-2639). El de Facturama se queda guardado en la fila para uso
    // interno. Si por lo que sea no hay UUID todavía, se manda null en vez de
    // un enlace que no abre.
    const { urlPublicaFactura } = await import('./facturaArchivo');
    return {
      success: true,
      uuid: factura.uuid,
      pdfUrl: urlPublicaFactura(factura.uuid, 'pdf') || undefined,
      xmlUrl: urlPublicaFactura(factura.uuid, 'xml') || undefined,
      emitterId: emitter.id,
    };

  } catch (error: any) {
    console.error('❌ Error creando factura:', error);
    return { success: false, error: error.message };
  }
};

// ============================================
// AUTO-FACTURACIÓN de un pago PO Box (cualquier método: manual/transferencia/
// cash/credit/wallet). Timbra si requiere_factura y aún no está facturada,
// respetando el toggle. deferred (toggle off) → deja pendiente SIN error.
// ============================================
export const autoInvoicePoboxPayment = async (paymentId: number): Promise<void> => {
  try {
    const r = await pool.query(
      `SELECT id, user_id, amount, currency, payment_method, requiere_factura,
              facturada, factura_error, package_ids
         FROM pobox_payments WHERE id = $1`,
      [paymentId]
    );
    const pp = r.rows[0];
    if (!pp) return;
    if (!pp.requiere_factura || pp.facturada) return;

    // 🧾 Cliente que factura por DEPÓSITO global, no por orden (tarea 1229): la
    // auto-factura por orden NO se dispara; su CFDI se emite por su depósito
    // (factura manual del pago global). Evita el doble timbrado depósito↔orden en
    // clientes de crédito, que antes cancelaban a mano.
    try {
      const fd = await pool.query(
        `SELECT COALESCE(factura_por_deposito, FALSE) AS fd FROM users WHERE id = $1`,
        [pp.user_id]
      );
      if (fd.rows[0]?.fd === true) {
        console.log(`🧾 [auto-factura] pago ${pp.id}: cliente ${pp.user_id} factura por depósito → no se timbra por orden`);
        return;
      }
    } catch (e: any) {
      console.warn(`[auto-factura] no pude verificar factura_por_deposito del cliente ${pp.user_id}:`, e?.message);
    }

    // Reglas de la tarea 581: conciliada con el banco, del mes en curso y una
    // factura por cada pago. Ver facturacionReglas.ts.
    const { evaluarFacturable, actualizarEstadoFacturada } = await import('./facturacionReglas');
    const ev = await evaluarFacturable(Number(pp.id));
    if (!ev.ok) {
      // Mes cerrado: se deja escrito y el barredor ya no lo reintenta. Lo que
      // espera conciliación no es error: se vuelve a revisar en la siguiente vuelta.
      if (ev.mesCerrado) {
        await pool.query(`UPDATE pobox_payments SET factura_error = $1 WHERE id = $2`, [ev.motivo, pp.id]);
        console.warn(`⏸️ [auto-factura] pago ${pp.id}: ${ev.motivo}`);
      }
      return;
    }

    let pkgIds: number[] = [];
    try { pkgIds = Array.isArray(pp.package_ids) ? pp.package_ids : JSON.parse(pp.package_ids || '[]'); } catch { pkgIds = []; }
    const metodo = String(pp.payment_method || 'cash').toLowerCase();

    let ultimoUuid: string | null = null;
    for (const pago of ev.porFacturar) {
      const result = await createInvoice({
        paymentId: ev.orden.referencia,
        paymentType: 'pobox',
        userId: pp.user_id,
        amount: pago.monto,
        currency: pp.currency || 'MXN',
        paymentMethod: metodo === 'transferencia' || (metodo === 'credit' && pago.bankEntryId) ? 'spei' : metodo,
        description: `Servicio PO Box USA - ${pkgIds.length || 1} paquete(s)`,
        packageIds: pkgIds,
        serviceType: 'po_box',
        paymentReference: ev.orden.referencia,
        fechaPago: pago.fecha,
        bankEntryId: pago.bankEntryId,
      });
      if (result.success) {
        ultimoUuid = result.uuid || ultimoUuid;
        console.log(`✅ [auto-factura] ${ev.orden.referencia} · pago del ${pago.fecha} por $${pago.monto} timbrado: ${result.uuid}`);
      } else if (result.deferred) {
        return; // Toggle apagado → pendiente por timbrar, sin error.
      } else {
        await pool.query(`UPDATE pobox_payments SET factura_error = $1 WHERE id = $2`, [result.error, pp.id]);
        console.warn(`⚠️ [auto-factura] pago ${pp.id} falló: ${result.error}`);
        return;
      }
    }
    await actualizarEstadoFacturada(ev.orden.id, ev.orden.referencia, ev.orden.monto, ultimoUuid);
  } catch (e: any) {
    console.warn(`⚠️ [auto-factura] excepción pago ${paymentId}: ${e?.message}`);
  }
};

// ============================================
// BARREDOR: timbra automáticamente los pagos PO Box completados con factura
// pendiente (cualquier método). Cubre confirmaciones manuales / conciliación
// bancaria sin tener que cablear cada punto. Salta los que ya tienen
// factura_error (evita reintentar bugs en bucle) y respeta el toggle.
// ============================================
export const sweepPendingAutoInvoices = async (): Promise<void> => {
  try {
    if (!(await isAutoFacturaEnabled('po_box'))) return; // toggle POBOX apagado → no hacer nada
    const pend = await pool.query(
      `SELECT id FROM pobox_payments
        WHERE requiere_factura = TRUE
          AND COALESCE(facturada, FALSE) = FALSE
          AND COALESCE(factura_archivada, FALSE) = FALSE
          AND (factura_error IS NULL OR factura_error = '')
          AND status IN ('completed','paid')
          -- Clientes que facturan por DEPÓSITO global no se timbran por orden
          -- (tarea 1229): se excluyen para que no queden como "pendiente".
          AND NOT EXISTS (
            SELECT 1 FROM users u
             WHERE u.id = pobox_payments.user_id
               AND COALESCE(u.factura_por_deposito, FALSE) = TRUE)
          -- Solo recientes: evita timbrar backlog viejo con fecha fiscal actual.
          AND COALESCE(paid_at, created_at) >= NOW() - INTERVAL '30 days'
        ORDER BY paid_at ASC NULLS LAST
        LIMIT 25`
    );
    if (pend.rows.length === 0) return;
    console.log(`🧾 [auto-factura] barredor: ${pend.rows.length} pago(s) por timbrar`);
    for (const row of pend.rows) {
      await autoInvoicePoboxPayment(Number(row.id));
    }
  } catch (e: any) {
    console.warn('[auto-factura] barredor falló:', e?.message);
  }
};

// ============================================
// ENDPOINT: Verificar y procesar factura pendiente
// (Para reintentos en caso de fallas)
// ============================================
export const retryPendingInvoice = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { paymentId, paymentType } = req.body;
    const userId = req.user?.userId || req.user?.id;

    if (!paymentId || !paymentType) {
      res.status(400).json({ error: 'Se requiere paymentId y paymentType' });
      return;
    }

    // Verificar si ya existe factura para este pago
    const existingInvoice = await pool.query(
      'SELECT uuid_sat FROM facturas_emitidas WHERE payment_id = $1',
      [paymentId]
    );

    if (existingInvoice.rows.length > 0) {
      res.json({
        success: true,
        message: 'La factura ya fue emitida anteriormente',
        uuid: existingInvoice.rows[0].uuid_sat
      });
      return;
    }

    // Obtener datos del pago según el tipo
    let paymentData: any = null;
    
    if (paymentType === 'openpay') {
      const result = await pool.query(`
        SELECT transaction_id, user_id, monto_recibido, concepto
        FROM openpay_webhook_logs
        WHERE transaction_id = $1 AND user_id = $2 AND requiere_factura = TRUE
      `, [paymentId, userId]);
      
      if (result.rows.length > 0) {
        paymentData = {
          paymentId,
          paymentType: 'openpay',
          userId,
          amount: parseFloat(result.rows[0].monto_recibido),
          currency: 'MXN',
          paymentMethod: 'card',
          description: result.rows[0].concepto
        };
      }
    }

    if (!paymentData) {
      res.status(404).json({ error: 'No se encontró el pago o no requiere factura' });
      return;
    }

    // Intentar crear la factura
    const invoiceResult = await createInvoice(paymentData);

    if (invoiceResult.success) {
      res.json({
        success: true,
        message: 'Factura creada exitosamente',
        uuid: invoiceResult.uuid
      });
    } else {
      res.status(500).json({
        success: false,
        error: invoiceResult.error
      });
    }

  } catch (error: any) {
    console.error('Error en retry invoice:', error);
    res.status(500).json({ error: 'Error al procesar factura', details: error.message });
  }
};
