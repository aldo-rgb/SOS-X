import { Request, Response } from 'express';
import { Pool } from 'pg';
import { FacturamaClient, FacturamaError } from './facturamaClient';
import { fetchFacturapiCfdiXml } from './facturapiController';
import { urlPublicaFactura, sqlUrlFactura } from './facturaArchivo';

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
});

interface AuthRequest extends Request {
    user?: { userId: number; id?: number; role?: string; email?: string };
}

/**
 * Verifica si el usuario es admin/super_admin (acceso total)
 * o accountant con permiso sobre el emitter.
 */
async function checkEmitterAccess(userId: number, role: string | undefined, emitterId: number): Promise<{ ok: boolean; perms?: any }>{
    if (role === 'admin' || role === 'super_admin' || role === 'director') {
        return { ok: true, perms: { can_view: true, can_emit_invoice: true, can_cancel_invoice: true } };
    }
    if (role === 'accountant') {
        const r = await pool.query(
            `SELECT can_view, can_emit_invoice, can_cancel_invoice
             FROM accountant_emitter_permissions
             WHERE user_id=$1 AND fiscal_emitter_id=$2`,
            [userId, emitterId]
        );
        if (r.rows[0]?.can_view) return { ok: true, perms: r.rows[0] };
    }
    return { ok: false };
}

/**
 * GET /api/accounting/my-emitters
 * Lista de empresas (fiscal_emitters) a las que el usuario tiene acceso.
 * Admin ve todos; accountant sólo los permitidos.
 */
export const getMyEmitters = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        if (!userId) return res.status(401).json({ error: 'No autenticado' });

        let emitters;
        if (role === 'admin' || role === 'super_admin' || role === 'director') {
            const r = await pool.query(
                `SELECT fe.id, fe.alias, fe.rfc, fe.business_name, fe.fiscal_regime, fe.zip_code, fe.is_active, fe.logo_url, fe.created_at,
                        COALESCE(
                          (SELECT array_agg(DISTINCT scc.service_type ORDER BY scc.service_type)
                             FROM service_company_config scc
                             WHERE scc.emitter_id = fe.id AND scc.is_active = TRUE),
                          ARRAY[]::text[]
                        ) AS service_types
                 FROM fiscal_emitters fe
                 WHERE fe.is_active=TRUE
                 ORDER BY fe.alias ASC`
            );
            emitters = r.rows.map(e => ({ ...e, perms: { can_view: true, can_emit_invoice: true, can_cancel_invoice: true } }));
        } else if (role === 'accountant') {
            const r = await pool.query(
                `SELECT fe.id, fe.alias, fe.rfc, fe.business_name, fe.fiscal_regime, fe.zip_code, fe.is_active, fe.logo_url, fe.created_at,
                        p.can_view, p.can_emit_invoice, p.can_cancel_invoice,
                        COALESCE(
                          (SELECT array_agg(DISTINCT scc.service_type ORDER BY scc.service_type)
                             FROM service_company_config scc
                             WHERE scc.emitter_id = fe.id AND scc.is_active = TRUE),
                          ARRAY[]::text[]
                        ) AS service_types
                 FROM fiscal_emitters fe
                 INNER JOIN accountant_emitter_permissions p ON p.fiscal_emitter_id = fe.id
                 WHERE p.user_id = $1 AND fe.is_active = TRUE
                 ORDER BY fe.alias ASC`,
                [userId]
            );
            emitters = r.rows.map(e => ({
                id: e.id, alias: e.alias, rfc: e.rfc, business_name: e.business_name,
                fiscal_regime: e.fiscal_regime, zip_code: e.zip_code, is_active: e.is_active,
                logo_url: e.logo_url, created_at: e.created_at, service_types: e.service_types || [],
                perms: { can_view: e.can_view, can_emit_invoice: e.can_emit_invoice, can_cancel_invoice: e.can_cancel_invoice }
            }));
        } else {
            return res.status(403).json({ error: 'Rol sin acceso al portal contable' });
        }

        return res.json({ success: true, emitters });
    } catch (e: any) {
        console.error('getMyEmitters:', e);
        res.status(500).json({ error: 'Error listando empresas', message: e.message });
    }
};

/**
 * GET /api/accounting/pending-stamp-summary
 * Para el widget del contador: por cada empresa a la que tiene acceso, cuántos
 * pagos están pendientes por timbrar (CFDI). El pendiente de PO Box se atribuye
 * a la empresa que tenga configurado el servicio POBOX_USA.
 */
export const getPendingStampSummary = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        if (!userId) return res.status(401).json({ error: 'No autenticado' });

        // Empresas a las que el usuario tiene acceso.
        let emitters: Array<{ id: number; alias: string; rfc: string; business_name: string }>;
        if (role === 'admin' || role === 'super_admin' || role === 'director') {
            const r = await pool.query(
                `SELECT id, alias, rfc, business_name FROM fiscal_emitters WHERE is_active = TRUE ORDER BY alias ASC`
            );
            emitters = r.rows;
        } else if (role === 'accountant') {
            const r = await pool.query(
                `SELECT fe.id, fe.alias, fe.rfc, fe.business_name
                   FROM fiscal_emitters fe
                   INNER JOIN accountant_emitter_permissions p ON p.fiscal_emitter_id = fe.id
                  WHERE p.user_id = $1 AND fe.is_active = TRUE AND COALESCE(p.can_view, FALSE) = TRUE
                  ORDER BY fe.alias ASC`,
                [userId]
            );
            emitters = r.rows;
        } else {
            return res.status(403).json({ error: 'Rol sin acceso al portal contable' });
        }

        // Conteo global de pagos PO Box pendientes por timbrar (mismo criterio que el portal).
        const pendRes = await pool.query(`
            SELECT COUNT(*)::int AS pendientes
            FROM pobox_payments pp
            WHERE pp.requiere_factura = TRUE
              AND COALESCE(pp.facturada, FALSE) = FALSE
              AND COALESCE(pp.factura_archivada, FALSE) = FALSE
              AND pp.status IN ('completed','paid')
        `).catch(() => ({ rows: [{ pendientes: 0 }] }));
        const globalPoboxPending = pendRes.rows[0]?.pendientes || 0;

        // ¿Qué empresa tiene el servicio POBOX_USA? (service_company_config o service_fiscal_config)
        const result: Array<{ id: number; alias: string; rfc: string; business_name: string; pending: number }> = [];
        for (const e of emitters) {
            let owns = false;
            const a = await pool.query(
                `SELECT 1 FROM service_company_config
                  WHERE service_type = 'POBOX_USA' AND emitter_id = $1 AND COALESCE(is_active, TRUE) = TRUE LIMIT 1`,
                [e.id]
            ).catch(() => ({ rows: [] as any[] }));
            owns = a.rows.length > 0;
            if (!owns) {
                const b = await pool.query(
                    `SELECT 1 FROM service_fiscal_config
                      WHERE service_type = 'POBOX_USA' AND fiscal_emitter_id = $1 LIMIT 1`,
                    [e.id]
                ).catch(() => ({ rows: [] as any[] }));
                owns = b.rows.length > 0;
            }
            result.push({ id: e.id, alias: e.alias, rfc: e.rfc, business_name: e.business_name, pending: owns ? globalPoboxPending : 0 });
        }

        const totalPending = result.reduce((s, r) => s + r.pending, 0);
        return res.json({ success: true, emitters: result, total_pending: totalPending });
    } catch (e: any) {
        console.error('getPendingStampSummary:', e);
        res.status(500).json({ error: 'Error obteniendo pendientes por timbrar', message: e.message });
    }
};

/**
 * GET /api/accounting/:emitterId/summary
 * Resumen de la empresa: facturas emitidas, canceladas, pendientes por timbrar.
 */
export const getEmitterSummary = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        if (!emitterId) return res.status(400).json({ error: 'emitterId inválido' });

        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso a esta empresa' });

        // Empresa
        const eRes = await pool.query(`SELECT id, alias, rfc, business_name, fiscal_regime, zip_code FROM fiscal_emitters WHERE id=$1`, [emitterId]);
        if (eRes.rows.length === 0) return res.status(404).json({ error: 'Empresa no encontrada' });
        const emitter = eRes.rows[0];

        // Facturas emitidas vía Facturama
        const invCnt = await pool.query(`SELECT COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE status='valid' OR status IS NULL)::int AS activas,
             COUNT(*) FILTER (WHERE status='canceled' OR canceled_at IS NOT NULL)::int AS canceladas,
             COALESCE(SUM(total) FILTER (WHERE status='valid' OR status IS NULL), 0)::numeric AS monto_activo
             FROM facturas_emitidas
             WHERE payment_id IN (
                SELECT id FROM pobox_payments WHERE 1=1
             )
             OR facturama_id IS NOT NULL
             OR facturapi_id IS NOT NULL`
        ).catch(() => ({ rows: [{ total: 0, activas: 0, canceladas: 0, monto_activo: 0 }] }));

        // Pendientes por timbrar.
        //
        // Este conteo es GLOBAL sobre pobox_payments, así que solo tiene sentido
        // para la empresa que factura PO Box. Sin esta guarda, la tarjeta le
        // mostraba los 5 pendientes de Rodada a Urban Wod, a Bombas Altona y a
        // todas las demás, mientras la lista de abajo —que sí valida la
        // propiedad del servicio— decía "no hay pagos pendientes por timbrar".
        // El contador y la lista se contradecían en la misma pantalla.
        //
        // La regla ya existía tres funciones más arriba, en
        // getPendingStampSummary; aquí simplemente no se había aplicado.
        let facturaPobox = false;
        {
            const a = await pool.query(
                `SELECT 1 FROM service_company_config
                  WHERE service_type = 'POBOX_USA' AND emitter_id = $1
                    AND COALESCE(is_active, TRUE) = TRUE LIMIT 1`,
                [emitterId]
            ).catch(() => ({ rows: [] as any[] }));
            facturaPobox = a.rows.length > 0;
            if (!facturaPobox) {
                const b = await pool.query(
                    `SELECT 1 FROM service_fiscal_config
                      WHERE service_type = 'POBOX_USA' AND fiscal_emitter_id = $1 LIMIT 1`,
                    [emitterId]
                ).catch(() => ({ rows: [] as any[] }));
                facturaPobox = b.rows.length > 0;
            }
        }

        const pendCnt = !facturaPobox ? { rows: [{ pendientes: 0 }] } : await pool.query(`
            SELECT COUNT(*)::int AS pendientes
            FROM pobox_payments pp
            WHERE pp.requiere_factura = TRUE
              AND COALESCE(pp.facturada, FALSE) = FALSE
              AND COALESCE(pp.factura_archivada, FALSE) = FALSE
              AND pp.status IN ('completed','paid')
        `).catch(() => pool.query(`
            SELECT COUNT(*)::int AS pendientes
            FROM pobox_payments pp
            WHERE pp.requiere_factura = TRUE
              AND COALESCE(pp.facturada, FALSE) = FALSE
              AND pp.status IN ('completed','paid')
        `).catch(() => ({ rows: [{ pendientes: 0 }] })));

        return res.json({
            success: true,
            emitter,
            stats: {
                invoices_active: invCnt.rows[0]?.activas || 0,
                invoices_canceled: invCnt.rows[0]?.canceladas || 0,
                invoices_total: invCnt.rows[0]?.total || 0,
                invoice_amount_active: parseFloat(invCnt.rows[0]?.monto_activo || 0),
                pending_to_stamp: pendCnt.rows[0]?.pendientes || 0,
            },
            permissions: access.perms,
        });
    } catch (e: any) {
        console.error('getEmitterSummary:', e);
        res.status(500).json({ error: 'Error obteniendo resumen', message: e.message });
    }
};

/**
 * GET /api/accounting/:emitterId/invoices
 * Lista las facturas emitidas por esa empresa (facturas_emitidas).
 * Filtros opcionales por query: ?status=valid|canceled&from=YYYY-MM-DD&to=YYYY-MM-DD&search=folio o RFC
 */
export const listEmitterInvoices = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        if (!emitterId) return res.status(400).json({ error: 'emitterId inválido' });

        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso a esta empresa' });

        const { status, from, to, search } = req.query;
        const eRes = await pool.query(`SELECT rfc, business_name FROM fiscal_emitters WHERE id=$1`, [emitterId]);
        if (eRes.rows.length === 0) return res.status(404).json({ error: 'Empresa no encontrada' });

        // Filtro principal por fiscal_emitter_id (asignado por createInvoice). Las filas legacy sin emitter_id no se listan.
        const conds: string[] = [`f.fiscal_emitter_id = $1`];
        const params: any[] = [emitterId];
        if (status === 'valid') { conds.push(`(f.status='valid' OR f.status IS NULL) AND f.canceled_at IS NULL`); }
        if (status === 'canceled') { conds.push(`(f.status='canceled' OR f.canceled_at IS NOT NULL)`); }
        if (from) { params.push(from); conds.push(`f.created_at >= $${params.length}`); }
        if (to) { params.push(to); conds.push(`f.created_at <= $${params.length}`); }
        if (search) {
            params.push(`%${search}%`);
            const i = params.length;
            // MONTO FACTURADO (tarea 1173): el usuario escribe el importe con o
            // sin $ y comas ("$2,792.40"), pero la columna lo guarda pelón
            // (2792.40). Se normaliza la búsqueda a solo dígitos y punto para
            // que pegue contra total/subtotal. Solo se agrega si trae dígitos.
            const soloNum = String(search).replace(/[^0-9.]/g, '');
            let montoCond = '';
            if (/[0-9]/.test(soloNum)) {
                params.push(`%${soloNum}%`);
                const j = params.length;
                montoCond = ` OR f.total::text ILIKE $${j} OR f.subtotal::text ILIKE $${j}`;
            }
            // La REFERENCIA DE PAGO va en la búsqueda: es por donde Contabilidad
            // amarra una factura con su cobro. Se mostraba en la columna "Orden"
            // pero no se consultaba, así que buscar "RO-5585C7D9" contestaba
            // "no hay facturas" aunque la factura estuviera ahí (tarea 699,
            // Leonardo Reyna).
            //
            // Se busca la MISMA referencia que se pinta en la columna, o sea el
            // COALESCE de abajo: la de la factura, la de la orden de pago, o el
            // payment_id pelón. Sólo 17 de 815 facturas traen payment_reference
            // propio; las otras 196 la resuelven por la orden, y por eso va el
            // EXISTS en vez de un simple ILIKE.
            //
            // Ojo al tocar esto: este WHERE se reusa en la consulta de respaldo
            // de abajo, que no trae el LATERAL `po`. Por eso el EXISTS lleva su
            // propia subconsulta y aquí no se puede citar `po` ni `u`.
            conds.push(`(f.folio ILIKE $${i} OR f.receptor_rfc ILIKE $${i} OR f.receptor_razon_social ILIKE $${i} OR f.uuid_sat ILIKE $${i}
                         OR f.payment_reference ILIKE $${i} OR f.payment_id ILIKE $${i}
                         OR EXISTS (SELECT 1 FROM pobox_payments pp_b
                                     WHERE (pp_b.payment_reference = COALESCE(f.payment_reference, f.payment_id)
                                            OR pp_b.id::text = f.payment_id)
                                       AND pp_b.payment_reference ILIKE $${i}))${montoCond}`);
        }
        const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

        const r = await pool.query(`
            SELECT f.id, f.facturama_id, f.facturapi_id, f.uuid_sat, f.folio, f.serie, f.receptor_rfc, f.receptor_razon_social,
                   f.subtotal, f.total, f.currency, f.payment_form, f.status, f.canceled_at, f.cancellation_reason,
                   ${sqlUrlFactura('f','pdf')} AS pdf_url, ${sqlUrlFactura('f','xml')} AS xml_url, f.created_at,
                   f.user_id AS cliente_id,
                   u.box_id AS cliente_box_id,
                   u.full_name AS cliente_nombre, u.email AS cliente_email,
                   COALESCE(NULLIF(TRIM(u.fiscal_email), ''), NULLIF(TRIM(u.email), '')) AS billing_email,
                   -- Qué se facturó (tarea 581): la orden, la fecha REAL del pago
                   -- (depósito en banco o pago registrado, no cuando se subió el
                   -- comprobante) y el comprobante para verlo.
                   COALESCE(f.payment_reference, po.payment_reference, NULLIF(f.payment_id, '')) AS orden_referencia,
                   po.id AS orden_id,
                   TO_CHAR(COALESCE(f.fecha_pago, dep.fecha, (po.paid_at AT TIME ZONE 'America/Monterrey')::date), 'YYYY-MM-DD') AS fecha_pago,
                   comp.file_key AS comprobante_key, comp.file_url AS comprobante_url
            FROM facturas_emitidas f
            LEFT JOIN users u ON u.id = f.user_id
            LEFT JOIN LATERAL (
                SELECT pp.id, pp.payment_reference, pp.paid_at
                  FROM pobox_payments pp
                 WHERE pp.payment_reference = COALESCE(f.payment_reference, f.payment_id)
                    OR pp.id::text = f.payment_id
                 LIMIT 1
            ) po ON TRUE
            LEFT JOIN LATERAL (
                SELECT MIN(b.fecha) AS fecha
                  FROM bank_entry_applications a
                  JOIN bank_statement_entries b ON b.id = a.bank_entry_id
                 WHERE a.reversed_at IS NULL
                   AND (a.bank_entry_id = f.bank_entry_id
                        OR (f.bank_entry_id IS NULL AND (a.payment_order_id = po.id OR a.payment_reference = po.payment_reference)))
            ) dep ON TRUE
            LEFT JOIN LATERAL (
                SELECT v.file_key, v.file_url
                  FROM payment_vouchers v
                 WHERE po.id IS NOT NULL AND v.payment_order_id = po.id
                   AND v.status IN ('approved', 'pending_confirm')
                   AND COALESCE(v.file_key, v.file_url) IS NOT NULL
                 ORDER BY v.created_at DESC
                 LIMIT 1
            ) comp ON TRUE
            ${where}
            ORDER BY f.created_at DESC
            LIMIT 500
        `, params).catch((err: any) => { console.warn('[listEmitterInvoices] consulta completa falló, uso la básica:', err?.message); return pool.query(`
            SELECT f.id, f.facturama_id, f.facturapi_id, f.uuid_sat, f.folio, f.serie, f.receptor_rfc, f.receptor_razon_social,
                   f.subtotal, f.total, f.currency, f.payment_form, f.status, f.canceled_at, f.cancellation_reason,
                   ${sqlUrlFactura('f','pdf')} AS pdf_url, ${sqlUrlFactura('f','xml')} AS xml_url, f.created_at,
                   f.user_id AS cliente_id,
                   u.box_id AS cliente_box_id,
                   u.full_name AS cliente_nombre, u.email AS cliente_email,
                   u.email AS billing_email
            FROM facturas_emitidas f
            LEFT JOIN users u ON u.id = f.user_id
            ${where}
            ORDER BY f.created_at DESC
            LIMIT 500
        `, params); });

        // Liga firmada al comprobante (el bucket es privado).
        const { signS3UrlIfNeeded, getSignedUrlForKey } = await import('./s3Service');
        const invoices = await Promise.all(r.rows.map(async (row: any) => {
            let comprobante: string | null = null;
            try {
                if (row.comprobante_key) comprobante = await getSignedUrlForKey(row.comprobante_key, 3600);
                else if (row.comprobante_url) comprobante = await signS3UrlIfNeeded(row.comprobante_url);
            } catch { comprobante = row.comprobante_url || null; }
            const { comprobante_key, comprobante_url, ...resto } = row;
            return { ...resto, comprobante_link: comprobante };
        }));
        return res.json({ success: true, invoices });
    } catch (e: any) {
        console.error('listEmitterInvoices:', e);
        res.status(500).json({ error: 'Error listando facturas', message: e.message });
    }
};

/**
 * GET /api/accounting/:emitterId/invoices/:invoiceId/file?type=pdf|xml
 * Proxy para descargar PDF/XML de Facturama sin exponer la URL directa
 * (que pediría auth Basic en el navegador).
 */
export const downloadEmittedInvoiceFile = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const invoiceId = parseInt(String(req.params.invoiceId), 10);
        const type = String(req.query.type || 'pdf').toLowerCase();
        if (!emitterId || !invoiceId) return res.status(400).json({ error: 'Parámetros inválidos' });
        if (type !== 'pdf' && type !== 'xml') return res.status(400).json({ error: 'type debe ser pdf o xml' });

        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso a esta empresa' });

        const r = await pool.query(
            `SELECT id, facturama_id, uuid_sat
               FROM facturas_emitidas
              WHERE id = $1 AND fiscal_emitter_id = $2`,
            [invoiceId, emitterId]
        );
        const invoice = r.rows[0];
        if (!invoice) return res.status(404).json({ error: 'Factura no encontrada' });
        if (!invoice.facturama_id) {
            return res.status(400).json({ error: 'Esta factura no fue emitida por Facturama' });
        }

        const client = await FacturamaClient.fromEmitterId(emitterId);
        const fileName = `${invoice.uuid_sat || invoice.facturama_id}.${type}`;
        if (type === 'pdf') {
            const buf = await client.invoices.downloadPdf(invoice.facturama_id);
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
            res.send(buf);
        } else {
            const xml = await client.invoices.downloadXml(invoice.facturama_id);
            res.setHeader('Content-Type', 'application/xml; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
            res.send(xml);
        }
    } catch (e: any) {
        const msg = e instanceof FacturamaError
            ? (e.details?.Message || e.details?.message || e.message)
            : e.message;
        console.error('downloadEmittedInvoiceFile:', msg);
        res.status(500).json({ error: 'Error descargando archivo', message: msg });
    }
};

/**
 * GET /api/accounting/:emitterId/pending-stamp
 * Lista pagos completados con requiere_factura=true pero sin facturar.
 */
export const listPendingStamp = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        if (!emitterId) return res.status(400).json({ error: 'emitterId inválido' });

        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso a esta empresa' });

        // Sólo mostrar pagos de PO Box si esta empresa emisora tiene asignado el
        // servicio POBOX_USA. Aceptamos cualquiera de las dos tablas de mapeo
        // (service_company_config -- legacy/multi-cuenta -- o service_fiscal_config).
        const ownsService = await pool.query(
            `SELECT 1
               FROM service_company_config
              WHERE service_type = 'POBOX_USA'
                AND emitter_id = $1
                AND COALESCE(is_active, TRUE) = TRUE
              LIMIT 1`,
            [emitterId]
        ).catch(() => ({ rows: [] as any[] }));

        let owns = ownsService.rows.length > 0;
        if (!owns) {
            const alt = await pool.query(
                `SELECT 1 FROM service_fiscal_config
                  WHERE service_type = 'POBOX_USA' AND fiscal_emitter_id = $1
                  LIMIT 1`,
                [emitterId]
            ).catch(() => ({ rows: [] as any[] }));
            owns = alt.rows.length > 0;
        }

        if (!owns) {
            return res.json({ success: true, pending: [] });
        }

        const r = await pool.query(`
            SELECT pp.id, pp.payment_reference, pp.amount, pp.currency, pp.payment_method,
                   pp.paid_at, pp.created_at, pp.facturada, pp.factura_error,
                   (SELECT COUNT(*) FROM payment_vouchers pv WHERE pv.payment_order_id = pp.id)::int AS voucher_count,
                   'POBOX_USA'::text AS service_type,
                   u.id AS user_id,
                   u.full_name,
                   u.email,
                   u.box_id,
                   COALESCE(NULLIF(TRIM(u.fiscal_rfc), ''), '')           AS rfc,
                   COALESCE(NULLIF(TRIM(u.fiscal_razon_social), ''),
                            u.full_name, '')                              AS razon_social,
                   COALESCE(NULLIF(TRIM(u.fiscal_regimen_fiscal), ''), '') AS regimen_fiscal,
                   COALESCE(NULLIF(TRIM(u.fiscal_codigo_postal), ''), '') AS cp,
                   COALESCE(NULLIF(TRIM(u.fiscal_uso_cfdi), ''), 'G03')   AS uso_cfdi
            FROM pobox_payments pp
            LEFT JOIN users u ON u.id = pp.user_id
            WHERE pp.requiere_factura = TRUE
              AND COALESCE(pp.facturada, FALSE) = FALSE
              AND COALESCE(pp.factura_archivada, FALSE) = FALSE
              AND pp.status IN ('completed','paid')
            ORDER BY pp.paid_at DESC
            LIMIT 200
        `).catch(err => {
            console.warn('pending-stamp query (fallback):', err.message);
            return pool.query(`
                SELECT pp.id, pp.payment_reference, pp.amount, pp.currency, pp.payment_method,
                       pp.paid_at, pp.created_at, pp.facturada, pp.factura_error,
                       (SELECT COUNT(*) FROM payment_vouchers pv WHERE pv.payment_order_id = pp.id)::int AS voucher_count,
                       'POBOX_USA'::text AS service_type,
                       u.id AS user_id, u.full_name, u.email, u.box_id,
                       '' AS rfc, u.full_name AS razon_social,
                       '' AS regimen_fiscal, '' AS cp, 'G03' AS uso_cfdi
                FROM pobox_payments pp
                LEFT JOIN users u ON u.id = pp.user_id
                WHERE pp.requiere_factura = TRUE
                  AND COALESCE(pp.facturada, FALSE) = FALSE
                  AND pp.status IN ('completed','paid')
                ORDER BY pp.paid_at DESC
                LIMIT 200
            `);
        });

        return res.json({ success: true, pending: r.rows });
    } catch (e: any) {
        console.error('listPendingStamp:', e);
        res.status(500).json({ error: 'Error listando pendientes', message: e.message });
    }
};

/**
 * POST /api/accounting/:emitterId/pending-stamp/:paymentId/request-constancia
 *
 * Le pide al cliente su constancia de situación fiscal actualizada.
 *
 * Cuando el PAC rechaza por nombre, régimen o CP que no coinciden con el SAT,
 * el dato que tenemos quedó viejo —el cliente se cambió de domicilio o de
 * régimen— y no hay forma de timbrar hasta que lo actualice. Antes el rechazo
 * moría en un chip rojo: contabilidad veía "Error" y nadie le avisaba al
 * cliente.
 *
 * Deja el aviso en la app y devuelve un texto de WhatsApp listo para mandar,
 * porque el aviso in-app puede tardar días en leerse y esto suele correr prisa.
 */
export const requestConstanciaForStamp = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const paymentId = parseInt(String(req.params.paymentId), 10);
        if (!emitterId || !paymentId) return res.status(400).json({ error: 'Parámetros inválidos' });

        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso a esta empresa' });

        const pay = (await pool.query(
            `SELECT pp.id, pp.payment_reference, pp.amount, pp.factura_error, pp.user_id,
                    u.full_name, u.phone, u.box_id,
                    a.id AS advisor_id, a.full_name AS advisor_name, a.phone AS advisor_phone
               FROM pobox_payments pp
               LEFT JOIN users u ON u.id = pp.user_id
               LEFT JOIN users a ON a.id = u.advisor_id AND COALESCE(a.is_active, true) = true
              WHERE pp.id = $1`, [paymentId])).rows[0];
        if (!pay) return res.status(404).json({ error: 'Pago no encontrado' });
        if (!pay.user_id) return res.status(400).json({ error: 'El pago no tiene cliente asociado' });

        // La solicitud va al ASESOR, no al cliente: él tiene la relación y sabe
        // cómo pedirle el documento. Solo cuando el cliente no tiene asesor
        // asignado se le escribe directo, para que la factura no se quede
        // detenida por no tener a quién dirigirse.
        const conAsesor = !!pay.advisor_id;
        const destinatarioId = conAsesor ? Number(pay.advisor_id) : Number(pay.user_id);
        const tel = String((conAsesor ? pay.advisor_phone : pay.phone) || '').replace(/\D/g, '');
        const cliente = String(pay.full_name || 'el cliente');
        const casillero = pay.box_id ? ` (${pay.box_id})` : '';

        const titulo = conAsesor
            ? '🧾 Pide la constancia fiscal de tu cliente'
            : '🧾 Necesitamos tu constancia fiscal actualizada';
        const cuerpo = conAsesor
            ? `El SAT rechazó la factura del pago ${pay.payment_reference} de ${cliente}${casillero}: `
              + `los datos fiscales que tenemos ya no coinciden. Pídele su constancia de situación fiscal `
              + `actualizada para poder timbrarla.`
            : `Para poder emitir tu factura del pago ${pay.payment_reference} necesitamos tu `
              + `constancia de situación fiscal actualizada: el SAT rechazó los datos que tenemos registrados. `
              + `Puedes subirla desde la app, en tu perfil fiscal.`;

        const { createCustomNotification } = await import('./notificationController');
        await createCustomNotification(
            destinatarioId, titulo, cuerpo, 'warning', 'file-document-edit',
            { payment_id: paymentId, client_id: pay.user_id }, '/perfil-fiscal'
        ).catch(() => {});

        // Se deja rastro en el propio pago para que no se pida dos veces sin
        // saberlo, sin pisar el error original que explica por qué falló.
        await pool.query(
            `UPDATE pobox_payments
                SET factura_error = COALESCE(factura_error,'') || ' · Constancia solicitada al cliente ' || TO_CHAR(NOW(),'DD-MM HH24:MI')
              WHERE id = $1 AND COALESCE(factura_error,'') NOT LIKE '%Constancia solicitada%'`,
            [paymentId]).catch(() => {});

        const saludo = String((conAsesor ? pay.advisor_name : pay.full_name) || '').split(' ')[0] || 'Hola';
        const texto = `Hola ${saludo}, ${cuerpo}`;
        return res.json({
            success: true,
            destinatario: conAsesor ? 'asesor' : 'cliente',
            destinatario_nombre: conAsesor ? pay.advisor_name : pay.full_name,
            message: conAsesor
                ? `Se le avisó a ${pay.advisor_name}, asesor de ${cliente}`
                : `${cliente} no tiene asesor: se le avisó directo`,
            whatsapp_url: tel ? `https://wa.me/${tel}?text=${encodeURIComponent(texto)}` : null,
            cliente: pay.full_name, box_id: pay.box_id,
        });
    } catch (e: any) {
        console.error('requestConstanciaForStamp:', e);
        res.status(500).json({ error: 'No se pudo solicitar la constancia', message: e.message });
    }
};

/**
 * POST /api/accounting/:emitterId/pending-stamp/:paymentId/archive
 * Archiva (oculta) un pago con error que no se va a facturar. Solo super_admin.
 */
export const archivePendingStamp = async (req: AuthRequest, res: Response): Promise<any> => {
    const role = req.user?.role;
    if (role !== 'super_admin') return res.status(403).json({ error: 'Solo super_admin puede archivar pendientes' });
    const paymentId = parseInt(String(req.params.paymentId), 10);
    if (!paymentId) return res.status(400).json({ error: 'paymentId inválido' });
    try {
        await pool.query(
            `UPDATE pobox_payments SET factura_archivada = TRUE WHERE id = $1`,
            [paymentId]
        );
        return res.json({ success: true });
    } catch (e: any) {
        return res.status(500).json({ error: 'Error archivando pago', message: e.message });
    }
};

/**
 * POST /api/accounting/:emitterId/invoices/:invoiceId/resend-email
 * Reenvía el CFDI por email. Body: { email: string, save_billing_email?: boolean }
 * Si save_billing_email=true guarda email en users.fiscal_email del receptor vinculado.
 */
export const resendInvoiceEmail = async (req: AuthRequest, res: Response): Promise<any> => {
    const userId = req.user?.userId || (req.user as any)?.id;
    const role = req.user?.role;
    const emitterId = parseInt(String(req.params.emitterId), 10);
    const invoiceId = parseInt(String(req.params.invoiceId), 10);
    if (!emitterId || !invoiceId) return res.status(400).json({ error: 'Parámetros inválidos' });

    const access = await checkEmitterAccess(userId!, role, emitterId);
    if (!access.ok) return res.status(403).json({ error: 'Sin acceso a esta empresa' });

    const { email, save_billing_email } = req.body || {};
    if (!email || typeof email !== 'string' || !email.includes('@')) {
        return res.status(400).json({ error: 'Email inválido' });
    }

    try {
        const inv = await pool.query(
            `SELECT facturama_id, user_id FROM facturas_emitidas WHERE id=$1 AND fiscal_emitter_id=$2`,
            [invoiceId, emitterId]
        );
        if (!inv.rows[0]) return res.status(404).json({ error: 'Factura no encontrada' });
        const { facturama_id, user_id } = inv.rows[0];
        if (!facturama_id) return res.status(400).json({ error: 'Factura sin ID de Facturama — no se puede reenviar' });

        const client = await FacturamaClient.fromEmitterId(emitterId);
        await client.invoices.sendByEmail(facturama_id, { email: email.trim() });

        if (save_billing_email && user_id) {
            await pool.query(
                `UPDATE users SET fiscal_email=$1 WHERE id=$2`,
                [email.trim(), user_id]
            ).catch(e => console.warn('[resendInvoiceEmail] no se pudo guardar fiscal_email:', e?.message));
        }

        return res.json({ success: true, sent_to: email.trim() });
    } catch (e: any) {
        const msg = e?.details?.Message || e?.message || 'Error al reenviar';
        return res.status(500).json({ error: msg });
    }
};

// Mapa de métodos de pago EntregaX → código SAT forma_pago.
//
// Faltaban los nombres que la base usa de verdad. El mapa tenía 'transfer'
// (inglés) pero pobox_payments guarda 'transferencia': 110 pagos contra 6, así
// que el mapeo bueno casi nunca aplicaba y caían al 99 "Por definir". Con
// método PUE el SAT rechaza el 99 —"Para PUE la Forma de pago no puede ser
// 99"— y el CFDI no se timbraba. Eran 3 de los 5 pendientes por timbrar, y
// otros 54 pagos por transferencia con factura pedida iban camino a lo mismo.
//
// 'credit' se timbra como PUE con forma 03: el cliente liquida por
// transferencia, que es como se cobra el crédito en la práctica.
const FORMA_PAGO_MAP: Record<string, string> = {
    card: '04',           // Tarjeta de crédito
    debit_card: '28',     // Tarjeta de débito
    cash: '01',           // Efectivo
    efectivo: '01',
    transfer: '03',       // Transferencia electrónica
    transferencia: '03',
    deposito: '03',
    spei: '03',
    wallet: '03',         // Saldo a favor: entró por transferencia
    credit: '03',         // Crédito liquidado por transferencia
    credito: '03',
    openpay: '04',
    paypal: '31',         // Intermediario de pagos
};

/**
 * Forma de pago SAT para un método de EntregaX.
 *
 * Nunca devuelve 99: ese código solo es válido con PPD, y aquí todo se timbra
 * PUE. Ante un método desconocido se manda 03 (transferencia), que es como
 * entra la mayoría del dinero, en vez de un CFDI que el PAC va a rechazar.
 */
const formaPagoSAT = (metodo?: string | null): string =>
    FORMA_PAGO_MAP[String(metodo || '').trim().toLowerCase()] || '03';

/**
 * POST /api/fiscal/invoice/manual
 * Emite un CFDI por Facturama para un pago completado con requiere_factura=true.
 */
export const emitManualCFDI = async (req: AuthRequest, res: Response): Promise<any> => {
    const userId = req.user?.userId || (req.user as any)?.id;
    const role = req.user?.role;
    const { payment_id, fiscal_emitter_id } = req.body;

    if (!payment_id || !fiscal_emitter_id) {
        return res.status(400).json({ error: 'Faltan payment_id o fiscal_emitter_id' });
    }

    const access = await checkEmitterAccess(userId!, role, Number(fiscal_emitter_id));
    if (!access.ok) return res.status(403).json({ error: 'Sin acceso a esta empresa' });

    // Validar que esta empresa emisora sea la asignada al servicio POBOX_USA.
    // Evita que se facture desde otra empresa un pago que pertenece a otro servicio.
    try {
        const owns1 = await pool.query(
            `SELECT 1 FROM service_company_config
              WHERE service_type = 'POBOX_USA'
                AND emitter_id = $1
                AND COALESCE(is_active, TRUE) = TRUE
              LIMIT 1`,
            [Number(fiscal_emitter_id)]
        ).catch(() => ({ rows: [] as any[] }));
        let ok = owns1.rows.length > 0;
        if (!ok) {
            const owns2 = await pool.query(
                `SELECT 1 FROM service_fiscal_config
                  WHERE service_type = 'POBOX_USA' AND fiscal_emitter_id = $1
                  LIMIT 1`,
                [Number(fiscal_emitter_id)]
            ).catch(() => ({ rows: [] as any[] }));
            ok = owns2.rows.length > 0;
        }
        if (!ok) {
            return res.status(403).json({
                error: 'Empresa no autorizada para este servicio',
                message: 'Esta empresa emisora no tiene asignado el servicio PO Box. Cambia a la empresa asignada para emitir este CFDI.',
            });
        }
    } catch (e: any) {
        console.warn('[emitManualCFDI] no se pudo validar mapeo empresa-servicio:', e?.message);
    }

    try {
        // 1. Obtener datos del pago y del usuario
        const payRes = await pool.query(`
            SELECT pp.id, pp.payment_reference, pp.amount, pp.currency, pp.payment_method,
                   pp.paid_at, pp.facturada, pp.user_id,
                   u.full_name, u.email,
                   u.fiscal_rfc AS rfc,
                   u.fiscal_razon_social AS razon_social,
                   u.fiscal_regimen_fiscal AS regimen_fiscal,
                   u.fiscal_codigo_postal AS cfdi_zip
            FROM pobox_payments pp
            LEFT JOIN users u ON u.id = pp.user_id
            WHERE pp.id = $1 AND pp.status IN ('completed','paid')
        `, [payment_id]);

        if (payRes.rows.length === 0) {
            return res.status(404).json({ error: 'Pago no encontrado o no completado' });
        }
        const pay = payRes.rows[0];

        if (pay.facturada) {
            return res.status(409).json({ error: 'Este pago ya fue facturado' });
        }

        // Reglas de la tarea 581: transferencia conciliada con el banco, pago del
        // mes en curso y una factura por cada pago (se timbra el siguiente
        // depósito pendiente, por su monto).
        const { evaluarFacturable, actualizarEstadoFacturada } = await import('./facturacionReglas');
        const ev = await evaluarFacturable(Number(pay.id));
        if (!ev.ok) return res.status(409).json({ error: ev.motivo });
        const pagoAFacturar = ev.porFacturar[0]!;
        const montoOrden = Number(pay.amount) || 0;
        pay.amount = pagoAFacturar.monto;

        // 2. Datos del receptor (usar XAXX si no tiene RFC fiscal)
        const receptorRfc = pay.rfc?.toUpperCase()?.trim() || 'XAXX010101000';
        const receptorNombre = pay.razon_social?.trim() || pay.full_name?.trim() || 'Público en General';
        const regimenFiscal = pay.regimen_fiscal?.trim() || '616'; // 616 = Sin obligaciones fiscales (PF)
        const cpReceptor = pay.cfdi_zip?.trim() || '06600';
        const formaPago = formaPagoSAT(pay.payment_method);

        // 3. Crear cliente Facturama con credenciales del emisor
        const client = await FacturamaClient.fromEmitterId(fiscal_emitter_id);

        // 3.1 Folio auto-incremental por emisor (serie NULL).
        let autoFolio = 1;
        try {
            const maxRes = await pool.query(
                `SELECT COALESCE(MAX(folio::int), 0) AS max_folio
                   FROM facturas_emitidas
                  WHERE fiscal_emitter_id = $1
                    AND serie IS NULL
                    AND folio ~ '^[0-9]+$'`,
                [fiscal_emitter_id]
            );
            autoFolio = Number(maxRes.rows[0]?.max_folio || 0) + 1;
        } catch (e) {
            console.warn('[emitManualCFDI] no se pudo calcular folio automático, usando 1:', e);
        }

        // 4. Emitir CFDI
        const invoice = await client.invoices.create({
            folio_number: autoFolio,
            customer: {
                legal_name: receptorNombre,
                tax_id: receptorRfc,
                tax_system: regimenFiscal,
                address: { zip: cpReceptor },
                email: pay.email || undefined,
            },
            items: [{
                quantity: 1,
                product: {
                    description: `Servicio de logística - Ref: ${pay.payment_reference || pay.id}`,
                    product_key: '78101803', // Servicios de logística y transporte
                    unit_key: 'E48',
                    // El monto guardado es el TOTAL pagado (IVA incluido). Se factura
                    // el neto (monto / 1.16) para que neto + 16% IVA = monto pagado
                    // exacto (consistente con createInvoice en fiscalController).
                    price: Math.round((parseFloat(pay.amount) / 1.16) * 100) / 100,
                    taxes: [{ type: 'IVA', rate: 0.16 }],
                },
            }],
            payment_form: formaPago,
            payment_method: 'PUE',
            use: receptorRfc === 'XAXX010101000' ? 'S01' : 'G03',
            currency: pay.currency || 'MXN',
        });

        // 5. Guardar en facturas_emitidas (normalizar UUID/ID vacíos a NULL para evitar
        //    colisiones con UNIQUE; idempotente si ya existe el CFDI).
        const facturamaId = invoice.id ? String(invoice.id) : null;
        const uuidSat = invoice.uuid && String(invoice.uuid).trim() ? String(invoice.uuid).trim() : null;
        try {
            await pool.query(`
                INSERT INTO facturas_emitidas
                    (user_id, fiscal_emitter_id, facturama_id, uuid_sat, folio, serie,
                     receptor_rfc, receptor_razon_social, subtotal, total, currency,
                     payment_form, status, pdf_url, xml_url, payment_id, created_at,
                     payment_reference, fecha_pago, bank_entry_id)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'valid',$13,$14,$15,NOW(),$16,$17,$18)
            `, [
                pay.user_id, fiscal_emitter_id,
                facturamaId, uuidSat, invoice.folio_number, invoice.series || null,
                receptorRfc, receptorNombre,
                invoice.subtotal, invoice.total, invoice.currency,
                formaPago, invoice.pdf_url, invoice.xml_url, payment_id,
                ev.orden.referencia, pagoAFacturar.fecha, pagoAFacturar.bankEntryId,
            ]);
        } catch (dbErr: any) {
            if (dbErr?.code !== '23505') throw dbErr;
            console.warn('[emitManualCFDI] CFDI ya estaba persistido (idempotencia):', uuidSat || facturamaId);
        }

        // 6. Marcar el pago como facturado. Guardamos también el UUID en el pago
        //    para que el asesor/cliente puedan descargar el PDF/XML y para que la
        //    cancelación de la factura pueda reabrir el pago.
        // Facturada solo cuando la suma de facturas cubre la orden: si se pagó en
        // varios depósitos, quedan pendientes los que falten.
        await actualizarEstadoFacturada(Number(pay.id), ev.orden.referencia, montoOrden, uuidSat);

        return res.json({ success: true, invoice_id: facturamaId, uuid: uuidSat, pdf_url: urlPublicaFactura(uuidSat, 'pdf') });

    } catch (e: any) {
        const errMsg = e instanceof FacturamaError
            ? (e.details?.Message || e.details?.message || e.message)
            : e.message;

        // Guardar el error en el pago para mostrarlo en la UI
        await pool.query(
            `UPDATE pobox_payments SET factura_error=$1 WHERE id=$2`,
            [errMsg, payment_id]
        ).catch(() => {});

        console.error('[emitManualCFDI]', errMsg);
        return res.status(500).json({ error: 'Error al emitir CFDI', message: errMsg });
    }
};

/**
 * GET /api/accounting/:emitterId/fiscal-clients?search=...
 * Busca clientes con datos fiscales (rfc + razón social) en la tabla `users`
 * para autocompletar el receptor en el modal de "Nueva Factura".
 */
export const searchFiscalClients = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        if (!emitterId) return res.status(400).json({ error: 'emitterId inválido' });

        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso a esta empresa' });

        // El buscador lee el DIRECTORIO FISCAL, no la ficha del cliente: ahí
        // están todas las razones sociales, incluidas las adicionales de un
        // cliente y las que no son de nadie (tarea 582). Antes salía una sola
        // por cliente y lo demás había que escribirlo a mano cada vez.
        const { ensureDirectorioFiscal, subirFichasDeClientes } = await import('./directorioFiscal');
        await ensureDirectorioFiscal();
        await subirFichasDeClientes();

        const search = String(req.query.search || '').trim();
        const params: any[] = [];
        let where = `WHERE COALESCE(p.activo, TRUE) = TRUE AND LENGTH(TRIM(p.rfc)) >= 12`;
        if (search) {
            params.push(`%${search}%`);
            where += ` AND (
              p.rfc ILIKE $${params.length}
              OR p.razon_social ILIKE $${params.length}
              OR COALESCE(p.alias, '') ILIKE $${params.length}
              OR COALESCE(u.full_name, '') ILIKE $${params.length}
              OR COALESCE(u.email, '') ILIKE $${params.length}
              OR COALESCE(u.box_id, '') ILIKE $${params.length}
            )`;
        }

        const r = await pool.query(`
            SELECT p.user_id AS id,
                   'DIR-' || p.id::text AS key,
                   COALESCE(u.full_name, p.razon_social) AS full_name,
                   COALESCE(NULLIF(TRIM(p.email), ''), u.email) AS email,
                   u.box_id,
                   UPPER(TRIM(p.rfc)) AS rfc,
                   p.razon_social,
                   p.regimen_fiscal,
                   p.codigo_postal AS cp,
                   p.uso_cfdi,
                   COALESCE(NULLIF(TRIM(p.email), ''), NULLIF(TRIM(u.email), '')) AS billing_email
              FROM client_fiscal_profiles p
              LEFT JOIN users u ON u.id = p.user_id
             ${where}
             ORDER BY (p.user_id IS NULL), COALESCE(u.full_name, p.razon_social) ASC
             LIMIT 25
        `, params);
        return res.json({ success: true, clients: r.rows });
    } catch (e: any) {
        console.error('searchFiscalClients:', e);
        res.status(500).json({ error: 'Error buscando clientes fiscales', message: e.message });
    }
};

/**
 * Calcula el total de impuestos (traslados y retenciones) de un concepto.
 * Cada item devuelve { subtotal, taxes[], totalTaxes, totalRetentions, total }.
 */
function buildItemTaxBreakdown(it: {
    quantity: number; unit_price: number; discount?: number;
    iva_rate?: number; ieps_rate?: number;
    iva_retention_rate?: number; isr_retention_rate?: number;
}) {
    const qty = Number(it.quantity) || 0;
    // Mismo redondeo que aplica facturamaClient al armar el CFDI: si aquí se
    // calcula con el precio crudo (p. ej. 24925.20690) y allá con el redondeado,
    // lo timbrado y lo registrado quedan descuadrados por fracciones de centavo.
    const price = +(Number(it.unit_price) || 0).toFixed(2);
    const discount = Number(it.discount) || 0;
    const subtotalRaw = qty * price;
    const subtotal = +(subtotalRaw - discount).toFixed(2);

    const taxes: Array<{ type: 'IVA' | 'IEPS' | 'ISR'; rate: number; withholding?: boolean }> = [];
    if (it.iva_rate != null && Number(it.iva_rate) > 0) {
        taxes.push({ type: 'IVA', rate: Number(it.iva_rate) });
    }
    if (it.ieps_rate != null && Number(it.ieps_rate) > 0) {
        taxes.push({ type: 'IEPS', rate: Number(it.ieps_rate) });
    }
    if (it.iva_retention_rate != null && Number(it.iva_retention_rate) > 0) {
        taxes.push({ type: 'IVA', rate: Number(it.iva_retention_rate), withholding: true });
    }
    if (it.isr_retention_rate != null && Number(it.isr_retention_rate) > 0) {
        taxes.push({ type: 'ISR', rate: Number(it.isr_retention_rate), withholding: true });
    }
    return { subtotal, taxes };
}

/**
 * POST /api/accounting/:emitterId/invoices/manual
 * Crea y timbra un CFDI desde cero (sin requerir un pago previo en pobox_payments).
 * Body:
 *   {
 *     receptor: { rfc, razon_social, regimen_fiscal, cp, uso_cfdi, email?, user_id? },
 *     items: [{ description, quantity, unit_price, sat_clave_prod_serv, sat_clave_unidad,
 *               no_identificacion?, discount?, iva_rate?, ieps_rate?,
 *               iva_retention_rate?, isr_retention_rate? }],
 *     payment_form, payment_method, currency?, tipo_cambio?, serie?, folio?
 *   }
 */
export const createManualInvoice = async (req: AuthRequest, res: Response): Promise<any> => {
    const userId = req.user?.userId || (req.user as any)?.id;
    const role = req.user?.role;
    const emitterId = parseInt(String(req.params.emitterId), 10);
    if (!emitterId) return res.status(400).json({ error: 'emitterId inválido' });

    const access = await checkEmitterAccess(userId!, role, emitterId);
    if (!access.ok || !access.perms?.can_emit_invoice) {
        return res.status(403).json({ error: 'Sin permiso para emitir facturas en esta empresa' });
    }

    const body = req.body || {};
    const receptor = body.receptor || {};
    const items: any[] = Array.isArray(body.items) ? body.items : [];

    // Validaciones mínimas
    const receptorRfc = String(receptor.rfc || '').toUpperCase().trim();
    if (!/^[A-ZÑ&]{3,4}\d{6}[A-Z\d]{3}$/.test(receptorRfc)) {
        return res.status(400).json({ error: 'RFC del receptor inválido' });
    }
    const receptorNombre = String(receptor.razon_social || '').trim();
    if (!receptorNombre) return res.status(400).json({ error: 'Razón social del receptor es requerida' });
    const regimenFiscal = String(receptor.regimen_fiscal || '').trim();
    if (!regimenFiscal) return res.status(400).json({ error: 'Régimen fiscal del receptor es requerido' });
    const cpReceptor = String(receptor.cp || '').trim();
    if (!/^\d{5}$/.test(cpReceptor)) return res.status(400).json({ error: 'Código postal del receptor inválido' });
    const usoCfdi = String(receptor.uso_cfdi || (receptorRfc === 'XAXX010101000' ? 'S01' : 'G03')).trim();

    if (items.length === 0) return res.status(400).json({ error: 'Agrega al menos un concepto' });
    for (const [i, it] of items.entries()) {
        if (!it.description) return res.status(400).json({ error: `Concepto #${i + 1}: descripción requerida` });
        if (!it.sat_clave_prod_serv) return res.status(400).json({ error: `Concepto #${i + 1}: clave SAT prod/serv requerida` });
        if (!(Number(it.quantity) > 0)) return res.status(400).json({ error: `Concepto #${i + 1}: cantidad debe ser mayor a 0` });
        if (!(Number(it.unit_price) >= 0)) return res.status(400).json({ error: `Concepto #${i + 1}: precio inválido` });
    }

    const paymentMethod = (body.payment_method === 'PPD' ? 'PPD' : 'PUE') as 'PUE' | 'PPD';
    // El 99 "Por definir" solo es válido con PPD. En PUE el PAC lo rechaza, así
    // que si no viene forma de pago se manda 03 (transferencia) en lugar de
    // emitir un CFDI que va a fallar.
    const paymentFormRaw = String(body.payment_form || '').trim();
    const paymentForm = paymentFormRaw && !(paymentMethod === 'PUE' && paymentFormRaw === '99')
      ? paymentFormRaw
      : (paymentMethod === 'PPD' ? '99' : '03');
    const currency = String(body.currency || 'MXN').toUpperCase();
    const serie = body.serie ? String(body.serie) : undefined;
    let folio: number | undefined = body.folio ? Number(body.folio) : undefined;
    const linkPoboxPaymentId = body.link_pobox_payment_id ? Number(body.link_pobox_payment_id) : null;
    let pagoVinculado: { referencia: string; monto: number; pago: { bankEntryId: number | null; fecha: string } } | null = null;

    // Si vamos a vincular a un pago PO Box, validar que esta empresa sea la
    // asignada al servicio POBOX_USA y que el pago no esté facturado.
    if (linkPoboxPaymentId) {
        try {
            const owns1 = await pool.query(
                `SELECT 1 FROM service_company_config
                  WHERE service_type = 'POBOX_USA'
                    AND emitter_id = $1
                    AND COALESCE(is_active, TRUE) = TRUE
                  LIMIT 1`,
                [emitterId]
            ).catch(() => ({ rows: [] as any[] }));
            let ok = owns1.rows.length > 0;
            if (!ok) {
                const owns2 = await pool.query(
                    `SELECT 1 FROM service_fiscal_config
                      WHERE service_type = 'POBOX_USA' AND fiscal_emitter_id = $1
                      LIMIT 1`,
                    [emitterId]
                ).catch(() => ({ rows: [] as any[] }));
                ok = owns2.rows.length > 0;
            }
            if (!ok) {
                return res.status(403).json({
                    error: 'Empresa no autorizada para este servicio',
                    message: 'Esta empresa emisora no tiene asignado el servicio PO Box.',
                });
            }
        } catch {}
        const payChk = await pool.query(
            `SELECT id, facturada FROM pobox_payments WHERE id = $1`,
            [linkPoboxPaymentId]
        );
        if (payChk.rows.length === 0) {
            return res.status(404).json({ error: 'El pago vinculado no existe' });
        }
        if (payChk.rows[0].facturada) {
            return res.status(409).json({ error: 'El pago vinculado ya fue facturado' });
        }
        // Mismas reglas que la automática (tarea 581).
        const { evaluarFacturable } = await import('./facturacionReglas');
        const evLink = await evaluarFacturable(linkPoboxPaymentId);
        if (!evLink.ok) return res.status(409).json({ error: evLink.motivo });
        pagoVinculado = { referencia: evLink.orden.referencia, monto: evLink.orden.monto, pago: evLink.porFacturar[0]! };
    }

    // Auto-asignar folio si no se especificó: siguiente consecutivo por (emisor, serie).
    // Arranca en 1 para empresas que aún no han emitido nada.
    if (!folio || !Number.isFinite(folio) || folio <= 0) {
        try {
            const maxRes = await pool.query(
                `SELECT COALESCE(MAX(folio::int), 0) AS max_folio
                   FROM facturas_emitidas
                  WHERE fiscal_emitter_id = $1
                    AND (($2::text IS NULL AND serie IS NULL) OR serie = $2)
                    AND folio ~ '^[0-9]+$'`,
                [emitterId, serie ?? null]
            );
            folio = Number(maxRes.rows[0]?.max_folio || 0) + 1;
        } catch (err) {
            console.warn('[createManualInvoice] no se pudo calcular folio automático, usando 1:', err);
            folio = 1;
        }
    }

    let cfdiPayloadForLog: any = null;
    let timbradoFacturamaId: string | null = null;
    let timbradoUuidSat: string | null = null;
    try {
        const client = await FacturamaClient.fromEmitterId(emitterId);

        // Validar que el emisor tenga datos fiscales completos antes de mandar
        // a Facturama (mejor mensaje que "Bad Request" genérico).
        if (!client.emitter.fiscal_regime) {
            return res.status(400).json({ error: 'La empresa emisora no tiene régimen fiscal configurado. Edítala en la sección Empresas.' });
        }
        if (!client.emitter.zip_code) {
            return res.status(400).json({ error: 'La empresa emisora no tiene CP de expedición configurado. Edítala en la sección Empresas.' });
        }

        const facturapiItems = items.map((it: any) => {
            const { taxes } = buildItemTaxBreakdown(it);
            return {
                quantity: Number(it.quantity),
                product: {
                    description: String(it.description),
                    product_key: String(it.sat_clave_prod_serv),
                    unit_key: it.sat_clave_unidad ? String(it.sat_clave_unidad) : 'E48',
                    price: Number(it.unit_price),
                    taxes,
                },
            };
        });

        const cfdiPayload: any = {
            customer: {
                legal_name: receptorNombre,
                tax_id: receptorRfc,
                tax_system: regimenFiscal,
                address: { zip: cpReceptor },
            },
            items: facturapiItems,
            payment_form: paymentForm,
            payment_method: paymentMethod,
            use: usoCfdi,
            currency,
        };
        if (receptor.email) cfdiPayload.customer.email = receptor.email;
        if (typeof folio === 'number' && Number.isFinite(folio)) cfdiPayload.folio_number = folio;
        if (serie) cfdiPayload.series = serie;
        cfdiPayloadForLog = cfdiPayload;
        console.log('[createManualInvoice] payload a Facturama:', JSON.stringify({
            emitterId,
            customer: cfdiPayload.customer,
            use: cfdiPayload.use,
            payment_form: cfdiPayload.payment_form,
            payment_method: cfdiPayload.payment_method,
            currency: cfdiPayload.currency,
            folio_number: cfdiPayload.folio_number,
            series: cfdiPayload.series,
            items_count: facturapiItems.length,
            totals: facturapiItems.map((i: any) => ({ q: i.quantity, p: i.product.price, t: i.product.taxes })),
        }));
        const invoice = await client.invoices.create(cfdiPayload);

        // Normalizamos: si Facturama no nos devolvió uuid (timbre pendiente o test),
        // pasamos NULL en lugar de "" para evitar colisión con UNIQUE en cadena vacía.
        const facturamaId = invoice.id ? String(invoice.id) : null;
        const uuidSat = invoice.uuid && String(invoice.uuid).trim() ? String(invoice.uuid).trim() : null;
        timbradoFacturamaId = facturamaId;
        timbradoUuidSat = uuidSat;

        // Persistir en facturas_emitidas (idempotente) + descuento de stock
        // en una sola transacción.
        const linkedUserId = receptor.user_id ? Number(receptor.user_id) : null;
        const dbClient = await pool.connect();
        let insertedInvoiceId: number | null = null;
        try {
            await dbClient.query('BEGIN');
            try {
                const ins = await dbClient.query(`
                    INSERT INTO facturas_emitidas
                        (user_id, fiscal_emitter_id, facturama_id, uuid_sat, folio, serie,
                         receptor_rfc, receptor_razon_social, subtotal, total, currency,
                         payment_form, status, pdf_url, xml_url, payment_id, created_at,
                         payment_reference, fecha_pago, bank_entry_id)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'valid',$13,$14,$15,NOW(),$16,$17,$18)
                    RETURNING id
                `, [
                    linkedUserId, emitterId,
                    facturamaId, uuidSat, invoice.folio_number, invoice.series || null,
                    receptorRfc, receptorNombre,
                    invoice.subtotal, invoice.total,
                    String(currency || 'MXN').toUpperCase().slice(0, 3),
                    String(paymentForm || '99').slice(0, 2),
                    invoice.pdf_url, invoice.xml_url, linkPoboxPaymentId,
                    pagoVinculado?.referencia || null, pagoVinculado?.pago.fecha || null, pagoVinculado?.pago.bankEntryId || null,
                ]);
                insertedInvoiceId = ins.rows[0].id;
            } catch (dbErr: any) {
                // 23505 = unique_violation: ya estaba en BD (retry / idempotencia).
                if (dbErr?.code === '23505') {
                    await dbClient.query('ROLLBACK');
                    console.warn('[createManualInvoice] CFDI ya estaba en BD (idempotencia):', uuidSat || facturamaId);
                    const existing = await pool.query(
                        `SELECT id, facturama_id, uuid_sat, folio, total, pdf_url, xml_url
                           FROM facturas_emitidas
                          WHERE (facturama_id IS NOT NULL AND facturama_id = $1)
                             OR (uuid_sat IS NOT NULL AND uuid_sat = $2)
                          LIMIT 1`,
                        [facturamaId, uuidSat]
                    );
                    const row = existing.rows[0];
                    if (row) {
                        return res.json({
                            success: true,
                            already_exists: true,
                            invoice_id: row.facturama_id,
                            uuid: row.uuid_sat,
                            folio: row.folio,
                            total: row.total,
                            pdf_url: urlPublicaFactura(row.uuid_sat, 'pdf'),
                            xml_url: urlPublicaFactura(row.uuid_sat, 'xml'),
                        });
                    }
                }
                throw dbErr;
            }

            // Descuento de stock para conceptos vinculados a accounting_products
            // (sólo para productos NO servicio). Si un producto se queda en
            // negativo dejamos pasar — la responsabilidad de control duro la
            // tendrá un futuro modo "strict stock".
            for (const it of items) {
                const productId = Number(it.product_id);
                const qty = Number(it.quantity);
                if (!productId || !(qty > 0)) continue;
                const pr = await dbClient.query(
                    `SELECT id, stock_qty, unit_price, is_service
                       FROM accounting_products
                      WHERE id=$1 AND fiscal_emitter_id=$2
                      FOR UPDATE`,
                    [productId, emitterId]
                );
                const prod = pr.rows[0];
                if (!prod || prod.is_service) continue;
                const cur = parseFloat(prod.stock_qty || 0);
                const newQty = +(cur - qty).toFixed(3);
                await dbClient.query(
                    `UPDATE accounting_products
                        SET stock_qty=$1, updated_at=CURRENT_TIMESTAMP
                      WHERE id=$2`,
                    [newQty, productId]
                );
                await dbClient.query(
                    `INSERT INTO accounting_product_movements
                        (product_id, movement_type, quantity, unit_cost, reason, reference_type, reference_id, created_by)
                     VALUES ($1,'out',$2,$3,$4,'emitted_invoice',$5,$6)`,
                    [productId, qty, Number(it.unit_price) || prod.unit_price || 0,
                     `Salida por factura ${invoice.series || ''}${invoice.folio_number || insertedInvoiceId}`,
                     insertedInvoiceId, userId]
                );
            }

            await dbClient.query('COMMIT');
        } catch (txErr) {
            try { await dbClient.query('ROLLBACK'); } catch {}
            throw txErr;
        } finally {
            dbClient.release();
        }

        // Si la factura fue creada desde "Pendientes por Timbrar", marcar el
        // pago PO Box como facturado para que desaparezca de la lista.
        if (linkPoboxPaymentId) {
            try {
                const { actualizarEstadoFacturada } = await import('./facturacionReglas');
                await actualizarEstadoFacturada(linkPoboxPaymentId, pagoVinculado?.referencia || String(linkPoboxPaymentId), pagoVinculado?.monto || 0, uuidSat);
            } catch (e: any) {
                console.warn('[createManualInvoice] no se pudo marcar pobox_payment como facturada:', e?.message);
            }
        }

        // Enviar CFDI por email al receptor.
        // Prioridad: fiscal_email del usuario > email del receptor del formulario.
        const billingEmail = (linkedUserId
            ? await pool.query(`SELECT COALESCE(NULLIF(TRIM(fiscal_email),''), NULLIF(TRIM(email),'')) AS billing_email FROM users WHERE id=$1`, [linkedUserId])
                .then(r => r.rows[0]?.billing_email || null).catch(() => null)
            : null) || receptor.email || null;
        if (billingEmail && facturamaId) {
            try {
                await client.invoices.sendByEmail(facturamaId, { email: billingEmail });
                console.log(`✅ CFDI enviado por email a ${billingEmail} (${facturamaId})`);
            } catch (e: any) {
                console.warn('[createManualInvoice] no se pudo enviar email del CFDI:', e?.message);
            }
        }

        // Guardar datos fiscales del receptor en users para pre-llenar futuros CFDI
        if (linkedUserId && receptorRfc && receptorNombre) {
            try {
                await pool.query(
                    `UPDATE users SET
                        fiscal_rfc = $1,
                        fiscal_razon_social = $2,
                        fiscal_regimen_fiscal = $3,
                        fiscal_codigo_postal = $4,
                        fiscal_uso_cfdi = $5
                     WHERE id = $6`,
                    [receptorRfc, receptorNombre, regimenFiscal, cpReceptor, usoCfdi, linkedUserId]
                );
                console.log(`✅ Datos fiscales guardados para user_id=${linkedUserId} (${receptorRfc})`);
            } catch (e: any) {
                console.warn('[createManualInvoice] no se pudieron guardar datos fiscales del receptor:', e?.message);
            }
        }

        return res.json({
            success: true,
            invoice_id: facturamaId,
            uuid: uuidSat,
            folio: invoice.folio_number,
            total: invoice.total,
            pdf_url: urlPublicaFactura(uuidSat, 'pdf'),
            xml_url: urlPublicaFactura(uuidSat, 'xml'),
            db_id: insertedInvoiceId,
        });
    } catch (e: any) {
        // Facturama suele devolver { Message, ModelState: { 'campo': ['detalle'] } }
        const facturamaDetails = e instanceof FacturamaError ? e.details : null;
        const flatModelState = facturamaDetails?.ModelState
            ? Object.entries(facturamaDetails.ModelState as Record<string, string[]>)
                .map(([k, v]) => `${k}: ${(v as string[]).join('; ')}`)
                .join(' | ')
            : '';
        const errMsg = e instanceof FacturamaError
            ? [
                facturamaDetails?.Message || facturamaDetails?.message || e.message,
                flatModelState,
              ].filter(Boolean).join(' — ')
            : e.message;
        console.error('[createManualInvoice]', errMsg, facturamaDetails || '');
        // Dump completo cuando Facturama responde un error genérico para
        // poder diagnosticar (a veces sólo viene "Error no clasificado").
        if (e instanceof FacturamaError) {
            try {
                console.error('[createManualInvoice] facturamaDetails RAW:', JSON.stringify(facturamaDetails));
                console.error('[createManualInvoice] cfdi enviado:', JSON.stringify(cfdiPayloadForLog));
            } catch { /* noop */ }
        }
        // Si el error NO es de Facturama, el CFDI ya pudo haberse timbrado.
        // Loguear ID y UUID para recuperación manual.
        if (!(e instanceof FacturamaError) && (timbradoFacturamaId || timbradoUuidSat)) {
            console.error('[createManualInvoice] FACTURA FANTASMA — timbrada en Facturama pero no persistida en BD. facturamaId:', timbradoFacturamaId, 'uuid:', timbradoUuidSat);
        }
        return res.status(500).json({
            error: 'Error al emitir CFDI',
            message: errMsg,
            details: process.env.NODE_ENV !== 'production' ? facturamaDetails : undefined,
        });
    }
};

/**
 * POST /api/accounting/:emitterId/invoices/:invoiceId/cancel
 * Cancela un CFDI emitido (facturas_emitidas):
 *  - Si tiene facturama_id/uuid_sat → cancela ante el SAT vía Facturama.
 *  - Marca la fila como canceled + canceled_at + cancellation_reason.
 *  - Reversa stock de productos que se descontaron al emitir (movement reference_type='emitted_invoice').
 * Body: { motive?: '01'|'02'|'03'|'04', folio_sustitucion? }
 */
export const cancelEmittedInvoice = async (req: AuthRequest, res: Response): Promise<any> => {
    const userId = req.user?.userId || (req.user as any)?.id;
    const role = req.user?.role;
    const emitterId = parseInt(String(req.params.emitterId), 10);
    const invoiceId = parseInt(String(req.params.invoiceId), 10);
    if (!emitterId || !invoiceId) return res.status(400).json({ error: 'Parámetros inválidos' });

    const access = await checkEmitterAccess(userId!, role, emitterId);
    if (!access.ok || !access.perms?.can_cancel_invoice) {
        return res.status(403).json({ error: 'Sin permiso para cancelar facturas en esta empresa' });
    }

    const motive = String(req.body?.motive || '02').trim();
    const folioSustitucion = req.body?.folio_sustitucion ? String(req.body.folio_sustitucion) : undefined;

    const inv = await pool.query(
        `SELECT id, facturama_id, uuid_sat, status, canceled_at, payment_id
           FROM facturas_emitidas
          WHERE id=$1 AND fiscal_emitter_id=$2`,
        [invoiceId, emitterId]
    );
    if (inv.rows.length === 0) return res.status(404).json({ error: 'Factura no encontrada' });
    const row = inv.rows[0];
    if (row.status === 'canceled' || row.canceled_at) {
        return res.status(400).json({ error: 'La factura ya está cancelada' });
    }

    // 1) Cancelar en SAT vía Facturama si tenemos timbre
    if (row.facturama_id || row.uuid_sat) {
        try {
            const client = await FacturamaClient.fromEmitterId(emitterId);
            const cancelOpts: { motive?: string; folioSustitucion?: string } = { motive };
            if (folioSustitucion) cancelOpts.folioSustitucion = folioSustitucion;
            await client.invoices.cancel(row.facturama_id || row.uuid_sat, cancelOpts);
        } catch (e: any) {
            const details = e instanceof FacturamaError ? (e.details || e.message) : e.message;
            console.error('[cancelEmittedInvoice] Facturama error:', details);
            return res.status(502).json({ error: 'Facturama rechazó la cancelación', details });
        }
    }

    // 2) Marcar como canceled + reversar stock en transacción
    const dbClient = await pool.connect();
    try {
        await dbClient.query('BEGIN');
        await dbClient.query(
            `UPDATE facturas_emitidas
                SET status='canceled',
                    canceled_at=COALESCE(canceled_at, NOW()),
                    cancellation_reason=$1
              WHERE id=$2`,
            [motive, invoiceId]
        );

        // Reverso de stock: traer todos los movimientos 'out' de esta factura
        // que aún no han sido reversados (evita doble reverso si se llama dos veces).
        const moves = await dbClient.query(
            `SELECT m.id, m.product_id, m.quantity
               FROM accounting_product_movements m
              WHERE m.reference_type='emitted_invoice'
                AND m.reference_id=$1
                AND m.movement_type='out'
                AND NOT EXISTS (
                    SELECT 1 FROM accounting_product_movements r
                     WHERE r.reference_type='emitted_invoice_cancel'
                       AND r.reference_id=$1
                       AND r.product_id=m.product_id
                       AND r.quantity=m.quantity
                )`,
            [invoiceId]
        );
        for (const mv of moves.rows) {
            const pr = await dbClient.query(
                `SELECT stock_qty, unit_price FROM accounting_products WHERE id=$1 FOR UPDATE`,
                [mv.product_id]
            );
            if (pr.rows.length === 0) continue;
            const cur = parseFloat(pr.rows[0].stock_qty || 0);
            const qty = parseFloat(mv.quantity);
            await dbClient.query(
                `UPDATE accounting_products SET stock_qty=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2`,
                [+(cur + qty).toFixed(3), mv.product_id]
            );
            await dbClient.query(
                `INSERT INTO accounting_product_movements
                    (product_id, movement_type, quantity, unit_cost, reason, reference_type, reference_id, created_by)
                 VALUES ($1,'in',$2,$3,$4,'emitted_invoice_cancel',$5,$6)`,
                [mv.product_id, qty, pr.rows[0].unit_price || 0,
                 `Reverso por cancelación de factura #${invoiceId}`, invoiceId, userId]
            );
        }
        await dbClient.query('COMMIT');
    } catch (txErr: any) {
        try { await dbClient.query('ROLLBACK'); } catch {}
        console.error('[cancelEmittedInvoice] DB error:', txErr);
        return res.status(500).json({ error: 'Error al actualizar BD tras cancelación', message: txErr.message });
    } finally {
        dbClient.release();
    }

    // Reabrir el pago vinculado para que regrese a "Pendientes por Timbrar" y
    // pueda re-emitirse (mantiene requiere_factura=TRUE). Se localiza por
    // payment_id (CFDIs nuevos) o por factura_uuid en el pago (compatibilidad).
    // payment_id en facturas_emitidas es VARCHAR → normalizar a int.
    try {
        const pid = row.payment_id != null && /^[0-9]+$/.test(String(row.payment_id))
            ? Number(row.payment_id)
            : null;
        const r = await pool.query(
            `UPDATE pobox_payments
                SET facturada = FALSE, factura_uuid = NULL, factura_error = NULL, factura_created_at = NULL
              WHERE (($1::int IS NOT NULL AND id = $1::int) OR ($2::text IS NOT NULL AND factura_uuid = $2))
                AND COALESCE(facturada, FALSE) = TRUE
              RETURNING id`,
            [pid, row.uuid_sat || null]
        );
        if (r.rowCount) console.log(`[cancelEmittedInvoice] pago ${r.rows[0].id} reabierto a Pendientes por Timbrar`);
    } catch (e: any) {
        console.warn('[cancelEmittedInvoice] no se pudo reabrir el pago vinculado:', e?.message);
    }

    return res.json({ success: true, message: 'Factura cancelada' });
};

/**
 * DELETE /api/accounting/:emitterId/invoices/:invoiceId
 * Elimina una fila "fantasma" de facturas_emitidas (CFDI no timbrado:
 * sin facturama_id ni uuid_sat). Bajo ninguna circunstancia borra una
 * factura timbrada — para eso debe usarse el endpoint de cancelación.
 */
export const deleteEmittedInvoice = async (req: AuthRequest, res: Response): Promise<any> => {
    const userId = req.user?.userId || (req.user as any)?.id;
    const role = req.user?.role;
    const emitterId = parseInt(String(req.params.emitterId), 10);
    const invoiceId = parseInt(String(req.params.invoiceId), 10);
    if (!emitterId || !invoiceId) return res.status(400).json({ error: 'Parámetros inválidos' });

    // Borrado físico restringido a super_admin (acción irreversible).
    if (role !== 'super_admin') {
        return res.status(403).json({ error: 'Sólo super_admin puede eliminar facturas fantasma' });
    }

    const access = await checkEmitterAccess(userId!, role, emitterId);
    if (!access.ok || !access.perms?.can_cancel_invoice) {
        return res.status(403).json({ error: 'Sin permiso' });
    }

    const inv = await pool.query(
        `SELECT id, facturama_id, uuid_sat
           FROM facturas_emitidas
          WHERE id=$1 AND fiscal_emitter_id=$2`,
        [invoiceId, emitterId]
    );
    if (inv.rows.length === 0) return res.status(404).json({ error: 'Factura no encontrada' });
    const row = inv.rows[0];
    if (row.facturama_id || row.uuid_sat) {
        return res.status(400).json({ error: 'No se puede eliminar una factura timbrada. Usa cancelación.' });
    }

    const dbClient = await pool.connect();
    try {
        await dbClient.query('BEGIN');
        // Reverso de stock por si la fila fantasma alcanzó a generar movimientos
        const moves = await dbClient.query(
            `SELECT product_id, quantity FROM accounting_product_movements
              WHERE reference_type='emitted_invoice' AND reference_id=$1 AND movement_type='out'`,
            [invoiceId]
        );
        for (const mv of moves.rows) {
            await dbClient.query(
                `UPDATE accounting_products
                    SET stock_qty = COALESCE(stock_qty,0) + $1, updated_at=CURRENT_TIMESTAMP
                  WHERE id=$2`,
                [parseFloat(mv.quantity), mv.product_id]
            );
        }
        await dbClient.query(
            `DELETE FROM accounting_product_movements
              WHERE reference_type='emitted_invoice' AND reference_id=$1`,
            [invoiceId]
        );
        await dbClient.query(`DELETE FROM facturas_emitidas WHERE id=$1`, [invoiceId]);
        await dbClient.query('COMMIT');
    } catch (txErr: any) {
        try { await dbClient.query('ROLLBACK'); } catch {}
        console.error('[deleteEmittedInvoice]', txErr);
        return res.status(500).json({ error: 'Error al eliminar', message: txErr.message });
    } finally {
        dbClient.release();
    }

    return res.json({ success: true, message: 'Factura fantasma eliminada' });
};

/**
 * GET /api/accounting/accountants
 * (Admin) Lista accountants y sus permisos para gestión.
 */
export const listAccountants = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const role = req.user?.role;
        if (!['admin', 'super_admin', 'director'].includes(role || '')) {
            return res.status(403).json({ error: 'Sin permiso' });
        }
        // Ensure table exists (idempotent — safe to run every call)
        await pool.query(`
            CREATE TABLE IF NOT EXISTS accountant_emitter_permissions (
                id SERIAL PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                fiscal_emitter_id INTEGER NOT NULL REFERENCES fiscal_emitters(id) ON DELETE CASCADE,
                can_view BOOLEAN NOT NULL DEFAULT TRUE,
                can_emit_invoice BOOLEAN NOT NULL DEFAULT TRUE,
                can_cancel_invoice BOOLEAN NOT NULL DEFAULT FALSE,
                granted_by INTEGER REFERENCES users(id),
                granted_at TIMESTAMP DEFAULT NOW(),
                UNIQUE (user_id, fiscal_emitter_id)
            )
        `);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_aep_user ON accountant_emitter_permissions(user_id)`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_aep_emitter ON accountant_emitter_permissions(fiscal_emitter_id)`);
        const r = await pool.query(`
            SELECT u.id, u.full_name AS name, u.email, u.role,
                   COALESCE(json_agg(json_build_object(
                     'fiscal_emitter_id', p.fiscal_emitter_id,
                     'alias', fe.alias,
                     'rfc', fe.rfc,
                     'can_view', p.can_view,
                     'can_emit_invoice', p.can_emit_invoice,
                     'can_cancel_invoice', p.can_cancel_invoice
                   )) FILTER (WHERE p.id IS NOT NULL), '[]'::json) AS permissions
            FROM users u
            LEFT JOIN accountant_emitter_permissions p ON p.user_id = u.id
            LEFT JOIN fiscal_emitters fe ON fe.id = p.fiscal_emitter_id
            WHERE u.role = 'accountant'
            GROUP BY u.id
            ORDER BY u.full_name ASC
        `);
        return res.json({ success: true, accountants: r.rows });
    } catch (e: any) {
        console.error('listAccountants:', e);
        res.status(500).json({ error: 'Error listando contadores', message: e.message });
    }
};

/**
 * POST /api/accounting/accountants/:userId/permissions
 * Body: { fiscal_emitter_id, can_view?, can_emit_invoice?, can_cancel_invoice? }
 */
export const grantAccountantPermission = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const role = req.user?.role;
        const grantedBy = req.user?.userId || (req.user as any)?.id;
        if (!['admin', 'super_admin', 'director'].includes(role || '')) {
            return res.status(403).json({ error: 'Sin permiso' });
        }
        const userId = parseInt(String(req.params.userId), 10);
        const { fiscal_emitter_id, can_view = true, can_emit_invoice = true, can_cancel_invoice = false } = req.body || {};
        if (!userId || !fiscal_emitter_id) return res.status(400).json({ error: 'userId y fiscal_emitter_id requeridos' });

        // Asegurar rol accountant
        await pool.query(`UPDATE users SET role='accountant' WHERE id=$1 AND role NOT IN ('admin','super_admin','director')`, [userId]);

        const r = await pool.query(
            `INSERT INTO accountant_emitter_permissions (user_id, fiscal_emitter_id, can_view, can_emit_invoice, can_cancel_invoice, granted_by)
             VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (user_id, fiscal_emitter_id) DO UPDATE
             SET can_view=EXCLUDED.can_view,
                 can_emit_invoice=EXCLUDED.can_emit_invoice,
                 can_cancel_invoice=EXCLUDED.can_cancel_invoice,
                 granted_by=EXCLUDED.granted_by,
                 granted_at=CURRENT_TIMESTAMP
             RETURNING *`,
            [userId, fiscal_emitter_id, can_view, can_emit_invoice, can_cancel_invoice, grantedBy]
        );
        return res.json({ success: true, permission: r.rows[0] });
    } catch (e: any) {
        console.error('grantAccountantPermission:', e);
        res.status(500).json({ error: 'Error otorgando permiso', message: e.message });
    }
};

/**
 * DELETE /api/accounting/accountants/:userId/permissions/:emitterId
 */
export const revokeAccountantPermission = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const role = req.user?.role;
        if (!['admin', 'super_admin', 'director'].includes(role || '')) {
            return res.status(403).json({ error: 'Sin permiso' });
        }
        const userId = parseInt(String(req.params.userId), 10);
        const emitterId = parseInt(String(req.params.emitterId), 10);
        await pool.query(
            `DELETE FROM accountant_emitter_permissions WHERE user_id=$1 AND fiscal_emitter_id=$2`,
            [userId, emitterId]
        );
        return res.json({ success: true });
    } catch (e: any) {
        console.error('revokeAccountantPermission:', e);
        res.status(500).json({ error: 'Error revocando permiso', message: e.message });
    }
};

// =======================================================================
// INVENTARIOS: CATEGORÍAS
// =======================================================================

export const listCategories = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        if (!emitterId) return res.status(400).json({ error: 'emitterId inválido' });
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });

        const r = await pool.query(`
            SELECT c.*, COALESCE((SELECT COUNT(*) FROM accounting_products p WHERE p.category_id=c.id AND p.is_active=TRUE), 0)::int AS product_count
            FROM accounting_product_categories c
            WHERE c.fiscal_emitter_id=$1 AND c.is_active=TRUE
            ORDER BY c.name ASC
        `, [emitterId]);
        return res.json({ success: true, categories: r.rows });
    } catch (e: any) {
        console.error('listCategories:', e);
        res.status(500).json({ error: 'Error listando categorías', message: e.message });
    }
};

export const createCategory = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const { name, description, sat_clave_prod_serv, sat_clave_unidad, default_tax_rate, color } = req.body || {};
        if (!emitterId || !name) return res.status(400).json({ error: 'emitterId y name requeridos' });
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });

        const r = await pool.query(`
            INSERT INTO accounting_product_categories
                (fiscal_emitter_id, name, description, sat_clave_prod_serv, sat_clave_unidad, default_tax_rate, color, created_by)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
            ON CONFLICT (fiscal_emitter_id, name) DO UPDATE
            SET description=EXCLUDED.description,
                sat_clave_prod_serv=EXCLUDED.sat_clave_prod_serv,
                sat_clave_unidad=COALESCE(EXCLUDED.sat_clave_unidad, accounting_product_categories.sat_clave_unidad),
                default_tax_rate=COALESCE(EXCLUDED.default_tax_rate, accounting_product_categories.default_tax_rate),
                color=EXCLUDED.color,
                is_active=TRUE
            RETURNING *
        `, [emitterId, name, description || null, sat_clave_prod_serv || null, sat_clave_unidad || 'H87', default_tax_rate ?? 0.16, color || null, userId]);
        return res.json({ success: true, category: r.rows[0] });
    } catch (e: any) {
        console.error('createCategory:', e);
        res.status(500).json({ error: 'Error creando categoría', message: e.message });
    }
};

export const updateCategory = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const catId = parseInt(String(req.params.categoryId), 10);
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });
        const fields = ['name', 'description', 'sat_clave_prod_serv', 'sat_clave_unidad', 'default_tax_rate', 'color', 'is_active'];
        const sets: string[] = []; const vals: any[] = [];
        for (const f of fields) {
            if (req.body[f] !== undefined) { vals.push(req.body[f]); sets.push(`${f}=$${vals.length}`); }
        }
        if (!sets.length) return res.status(400).json({ error: 'Nada que actualizar' });
        vals.push(catId); vals.push(emitterId);
        const r = await pool.query(`UPDATE accounting_product_categories SET ${sets.join(',')} WHERE id=$${vals.length - 1} AND fiscal_emitter_id=$${vals.length} RETURNING *`, vals);
        return res.json({ success: true, category: r.rows[0] });
    } catch (e: any) {
        console.error('updateCategory:', e);
        res.status(500).json({ error: 'Error actualizando', message: e.message });
    }
};

export const deleteCategory = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const catId = parseInt(String(req.params.categoryId), 10);
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });
        await pool.query(`UPDATE accounting_product_categories SET is_active=FALSE WHERE id=$1 AND fiscal_emitter_id=$2`, [catId, emitterId]);
        return res.json({ success: true });
    } catch (e: any) {
        console.error('deleteCategory:', e);
        res.status(500).json({ error: 'Error eliminando', message: e.message });
    }
};

// =======================================================================
// INVENTARIOS: PRODUCTOS
// =======================================================================

export const listProducts = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        if (!emitterId) return res.status(400).json({ error: 'emitterId inválido' });
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });

        const { search, category_id, low_stock } = req.query;
        const conds: string[] = [`p.fiscal_emitter_id=$1`, `p.is_active=TRUE`];
        const params: any[] = [emitterId];
        if (search) { params.push(`%${search}%`); conds.push(`(p.description ILIKE $${params.length} OR p.sku ILIKE $${params.length} OR p.sat_clave_prod_serv ILIKE $${params.length})`); }
        if (category_id) { params.push(parseInt(String(category_id), 10)); conds.push(`p.category_id=$${params.length}`); }
        if (low_stock === 'true') conds.push(`p.stock_qty <= p.min_stock`);

        const r = await pool.query(`
            SELECT p.*, c.name AS category_name, c.color AS category_color
            FROM accounting_products p
            LEFT JOIN accounting_product_categories c ON c.id=p.category_id
            WHERE ${conds.join(' AND ')}
            ORDER BY p.description ASC
            LIMIT 500
        `, params);
        return res.json({ success: true, products: r.rows });
    } catch (e: any) {
        console.error('listProducts:', e);
        res.status(500).json({ error: 'Error listando productos', message: e.message });
    }
};

export const createProduct = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const b = req.body || {};
        if (!emitterId || !b.description || !b.sat_clave_prod_serv) {
            return res.status(400).json({ error: 'description y sat_clave_prod_serv son requeridos' });
        }
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });

        const r = await pool.query(`
            INSERT INTO accounting_products
              (fiscal_emitter_id, category_id, sku, description, sat_clave_prod_serv, sat_clave_unidad,
               unit_measure, unit_price, currency, tax_rate, tax_included, stock_qty, min_stock,
               barcode, is_service, notes, created_by)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
            RETURNING *
        `, [
            emitterId, b.category_id || null, b.sku || null, b.description, b.sat_clave_prod_serv,
            b.sat_clave_unidad || 'H87', b.unit_measure || 'Pieza', b.unit_price || 0,
            b.currency || 'MXN', b.tax_rate ?? 0.16, b.tax_included || false,
            b.stock_qty || 0, b.min_stock || 0, b.barcode || null,
            b.is_service || false, b.notes || null, userId
        ]);
        if (b.stock_qty && b.stock_qty > 0) {
            await pool.query(`INSERT INTO accounting_product_movements (product_id, movement_type, quantity, unit_cost, reason, reference_type, created_by) VALUES ($1,'in',$2,$3,'Carga inicial','manual',$4)`,
                [r.rows[0].id, b.stock_qty, b.unit_price || 0, userId]);
        }
        return res.json({ success: true, product: r.rows[0] });
    } catch (e: any) {
        console.error('createProduct:', e);
        res.status(500).json({ error: 'Error creando producto', message: e.message });
    }
};

export const updateProduct = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const prodId = parseInt(String(req.params.productId), 10);
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });
        const editable = ['category_id', 'sku', 'description', 'sat_clave_prod_serv', 'sat_clave_unidad', 'unit_measure', 'unit_price', 'currency', 'tax_rate', 'tax_included', 'stock_qty', 'min_stock', 'barcode', 'is_service', 'is_active', 'notes'];
        const sets: string[] = []; const vals: any[] = [];
        for (const f of editable) if (req.body[f] !== undefined) { vals.push(req.body[f]); sets.push(`${f}=$${vals.length}`); }
        if (!sets.length) return res.status(400).json({ error: 'Nada que actualizar' });
        sets.push('updated_at=CURRENT_TIMESTAMP');
        vals.push(prodId); vals.push(emitterId);
        const r = await pool.query(`UPDATE accounting_products SET ${sets.join(',')} WHERE id=$${vals.length - 1} AND fiscal_emitter_id=$${vals.length} RETURNING *`, vals);
        return res.json({ success: true, product: r.rows[0] });
    } catch (e: any) {
        console.error('updateProduct:', e);
        res.status(500).json({ error: 'Error actualizando producto', message: e.message });
    }
};

export const deleteProduct = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const prodId = parseInt(String(req.params.productId), 10);
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });
        await pool.query(`UPDATE accounting_products SET is_active=FALSE, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND fiscal_emitter_id=$2`, [prodId, emitterId]);
        return res.json({ success: true });
    } catch (e: any) {
        console.error('deleteProduct:', e);
        res.status(500).json({ error: 'Error eliminando producto', message: e.message });
    }
};

export const adjustProductStock = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const prodId = parseInt(String(req.params.productId), 10);
        const { quantity, movement_type = 'adjust', reason } = req.body || {};
        const qty = Number(quantity);
        if (!qty || !['in', 'out', 'adjust'].includes(movement_type)) {
            return res.status(400).json({ error: 'quantity y movement_type válidos requeridos' });
        }
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const pr = await client.query(`SELECT stock_qty, unit_price FROM accounting_products WHERE id=$1 AND fiscal_emitter_id=$2 FOR UPDATE`, [prodId, emitterId]);
            if (!pr.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Producto no encontrado' }); }
            const cur = parseFloat(pr.rows[0].stock_qty || 0);
            let newQty = cur;
            if (movement_type === 'in') newQty = cur + qty;
            else if (movement_type === 'out') newQty = cur - qty;
            else newQty = qty;
            await client.query(`UPDATE accounting_products SET stock_qty=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2`, [newQty, prodId]);
            await client.query(`INSERT INTO accounting_product_movements (product_id, movement_type, quantity, unit_cost, reason, reference_type, created_by) VALUES ($1,$2,$3,$4,$5,'manual',$6)`,
                [prodId, movement_type, qty, pr.rows[0].unit_price || 0, reason || null, userId]);
            await client.query('COMMIT');
            return res.json({ success: true, new_stock: newQty });
        } catch (err) {
            await client.query('ROLLBACK'); throw err;
        } finally {
            client.release();
        }
    } catch (e: any) {
        console.error('adjustProductStock:', e);
        res.status(500).json({ error: 'Error ajustando stock', message: e.message });
    }
};

// =======================================================================
// FACTURAS RECIBIDAS (CFDI de proveedores)
// =======================================================================

export const listReceivedInvoices = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        if (!emitterId) return res.status(400).json({ error: 'emitterId inválido' });
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });

        const { search, from, to, status } = req.query;
        const conds: string[] = [`r.fiscal_emitter_id=$1`];
        const params: any[] = [emitterId];
        if (search) { params.push(`%${search}%`); conds.push(`(r.uuid_sat ILIKE $${params.length} OR r.emisor_rfc ILIKE $${params.length} OR r.emisor_nombre ILIKE $${params.length} OR r.folio ILIKE $${params.length})`); }
        if (from) { params.push(from); conds.push(`r.fecha_emision >= $${params.length}`); }
        if (to) { params.push(to); conds.push(`r.fecha_emision <= $${params.length}`); }
        if (status) { params.push(status); conds.push(`r.status=$${params.length}`); }

        const r = await pool.query(`
            SELECT r.id, r.uuid_sat, r.folio, r.serie, r.emisor_rfc, r.emisor_nombre,
                   r.subtotal, r.iva, r.total, r.moneda, r.fecha_emision,
                   r.tipo_comprobante, r.status, r.inventory_imported, r.payment_status,
                   r.xml_filename, r.created_at,
                   (SELECT COUNT(*) FROM accounting_received_invoice_items i WHERE i.received_invoice_id=r.id)::int AS item_count
            FROM accounting_received_invoices r
            WHERE ${conds.join(' AND ')}
            ORDER BY r.fecha_emision DESC NULLS LAST, r.created_at DESC
            LIMIT 500
        `, params);
        return res.json({ success: true, invoices: r.rows });
    } catch (e: any) {
        console.error('listReceivedInvoices:', e);
        res.status(500).json({ error: 'Error listando facturas recibidas', message: e.message });
    }
};

export const getReceivedInvoiceDetail = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const invoiceId = parseInt(String(req.params.invoiceId), 10);
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });

        const inv = await pool.query(`SELECT * FROM accounting_received_invoices WHERE id=$1 AND fiscal_emitter_id=$2`, [invoiceId, emitterId]);
        if (!inv.rows[0]) return res.status(404).json({ error: 'No encontrada' });
        const invoiceRow = inv.rows[0];
        let items = await pool.query(`
            SELECT i.*, p.description AS matched_description, p.sku AS matched_sku
            FROM accounting_received_invoice_items i
            LEFT JOIN accounting_products p ON p.id=i.matched_product_id
            WHERE i.received_invoice_id=$1 ORDER BY i.id ASC
        `, [invoiceId]);

        // Si no hay items y no tenemos xml_content guardado, intentar descargarlo desde Facturapi
        // (los CFDIs sincronizados por cron sólo guardan xml_url remoto, no el contenido).
        if (items.rows.length === 0 && !invoiceRow.xml_content && invoiceRow.facturapi_id) {
            const fetched = await fetchFacturapiCfdiXml(emitterId, String(invoiceRow.facturapi_id));
            if (fetched) {
                invoiceRow.xml_content = fetched;
                try {
                    await pool.query(
                        `UPDATE accounting_received_invoices SET xml_content=$1 WHERE id=$2`,
                        [fetched, invoiceId]
                    );
                } catch (persistErr) {
                    console.warn('getReceivedInvoiceDetail: no se pudo persistir xml_content:', (persistErr as any)?.message);
                }
            }
        }

        // Recuperación: si no hay items pero tenemos el XML, re-parseamos con el parser robusto.
        if (items.rows.length === 0 && invoiceRow.xml_content) {
            try {
                const { header: parsedHeader, items: parsedItems } = parseCfdiXml(invoiceRow.xml_content);
                if (parsedItems.length > 0) {
                    const client = await pool.connect();
                    try {
                        await client.query('BEGIN');
                        await insertReceivedInvoiceItems(client, emitterId, invoiceId, parsedItems);
                        // Backfill de campos de cabecera que pudieron quedar en 0/null durante el sync remoto.
                        await client.query(
                            `UPDATE accounting_received_invoices SET
                                subtotal = CASE WHEN COALESCE(subtotal,0) = 0 THEN $1 ELSE subtotal END,
                                iva      = CASE WHEN COALESCE(iva,0)      = 0 THEN $2 ELSE iva END,
                                total    = CASE WHEN COALESCE(total,0)    = 0 THEN $3 ELSE total END,
                                uuid_sat = COALESCE(uuid_sat, $4),
                                folio    = COALESCE(folio,    $5),
                                serie    = COALESCE(serie,    $6),
                                emisor_rfc    = COALESCE(emisor_rfc,    $7),
                                emisor_nombre = COALESCE(emisor_nombre, $8),
                                receptor_rfc  = COALESCE(receptor_rfc,  $9),
                                receptor_nombre = COALESCE(receptor_nombre, $10),
                                uso_cfdi      = COALESCE(uso_cfdi,      $11),
                                metodo_pago   = COALESCE(metodo_pago,   $12),
                                forma_pago    = COALESCE(forma_pago,    $13)
                              WHERE id=$14`,
                            [
                                parsedHeader.subtotal || 0,
                                parsedHeader.iva || 0,
                                parsedHeader.total || 0,
                                parsedHeader.uuid_sat,
                                parsedHeader.folio,
                                parsedHeader.serie,
                                parsedHeader.emisor_rfc,
                                parsedHeader.emisor_nombre,
                                parsedHeader.receptor_rfc,
                                parsedHeader.receptor_nombre,
                                parsedHeader.uso_cfdi,
                                parsedHeader.metodo_pago,
                                parsedHeader.forma_pago,
                                invoiceId,
                            ]
                        );
                        await client.query('COMMIT');
                    } catch (e) {
                        await client.query('ROLLBACK');
                        throw e;
                    } finally {
                        client.release();
                    }
                    items = await pool.query(`
                        SELECT i.*, p.description AS matched_description, p.sku AS matched_sku
                        FROM accounting_received_invoice_items i
                        LEFT JOIN accounting_products p ON p.id=i.matched_product_id
                        WHERE i.received_invoice_id=$1 ORDER BY i.id ASC
                    `, [invoiceId]);
                    // Refrescar la cabecera tras el backfill para que el front muestre los valores correctos.
                    const refreshed = await pool.query(`SELECT * FROM accounting_received_invoices WHERE id=$1`, [invoiceId]);
                    if (refreshed.rows[0]) Object.assign(invoiceRow, refreshed.rows[0]);
                }
            } catch (recErr) {
                console.warn('getReceivedInvoiceDetail: recuperación de items falló:', (recErr as any)?.message);
            }
        }
        return res.json({ success: true, invoice: invoiceRow, items: items.rows });
    } catch (e: any) {
        console.error('getReceivedInvoiceDetail:', e);
        res.status(500).json({ error: 'Error obteniendo detalle', message: e.message });
    }
};

// Parser robusto de CFDI 4.0 / 3.3 XML.
// Usa fast-xml-parser (maneja cualquier prefijo de namespace) y cae a regex como respaldo.
function parseCfdiXml(xml: string): { header: any; items: any[] } {
    // --- Estrategia 1: fast-xml-parser (preferida) ---
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { XMLParser } = require('fast-xml-parser');
        const parser = new XMLParser({
            ignoreAttributes: false,
            attributeNamePrefix: '@_',
            removeNSPrefix: true, // <cfdi:Comprobante> -> Comprobante
            parseAttributeValue: false,
            trimValues: true,
            allowBooleanAttributes: true,
        });
        const doc = parser.parse(xml);
        const comp = doc?.Comprobante || doc?.['cfdi:Comprobante'];
        if (comp) {
            const a = (obj: any, name: string) => (obj && obj[`@_${name}`] != null ? String(obj[`@_${name}`]) : null);
            const emisor = comp.Emisor || comp['cfdi:Emisor'] || {};
            const receptor = comp.Receptor || comp['cfdi:Receptor'] || {};
            const complemento = comp.Complemento || comp['cfdi:Complemento'] || {};
            const timbreRaw = complemento.TimbreFiscalDigital
                || complemento['tfd:TimbreFiscalDigital']
                || (Array.isArray(complemento) ? complemento.find((x: any) => x?.TimbreFiscalDigital || x?.['tfd:TimbreFiscalDigital']) : null)
                || {};
            const timbre = timbreRaw.TimbreFiscalDigital || timbreRaw['tfd:TimbreFiscalDigital'] || timbreRaw;

            const header: any = {
                uuid_sat: a(timbre, 'UUID'),
                fecha_timbrado: a(timbre, 'FechaTimbrado'),
                folio: a(comp, 'Folio'),
                serie: a(comp, 'Serie'),
                fecha_emision: a(comp, 'Fecha'),
                tipo_comprobante: a(comp, 'TipoDeComprobante') || 'I',
                metodo_pago: a(comp, 'MetodoPago'),
                forma_pago: a(comp, 'FormaPago'),
                moneda: a(comp, 'Moneda') || 'MXN',
                tipo_cambio: parseFloat(a(comp, 'TipoCambio') || '1'),
                subtotal: parseFloat(a(comp, 'SubTotal') || '0'),
                descuento: parseFloat(a(comp, 'Descuento') || '0'),
                total: parseFloat(a(comp, 'Total') || '0'),
                emisor_rfc: a(emisor, 'Rfc'),
                emisor_nombre: a(emisor, 'Nombre'),
                receptor_rfc: a(receptor, 'Rfc'),
                receptor_nombre: a(receptor, 'Nombre'),
                uso_cfdi: a(receptor, 'UsoCFDI'),
            };

            const conceptosWrap = comp.Conceptos || comp['cfdi:Conceptos'] || {};
            let conceptosArr: any[] = [];
            const rawConc = conceptosWrap.Concepto ?? conceptosWrap['cfdi:Concepto'];
            if (Array.isArray(rawConc)) conceptosArr = rawConc;
            else if (rawConc && typeof rawConc === 'object') conceptosArr = [rawConc];

            const items = conceptosArr.map((c: any) => {
                const cantidad = parseFloat(a(c, 'Cantidad') || '1');
                const valor = parseFloat(a(c, 'ValorUnitario') || '0');
                return {
                    sat_clave_prod_serv: a(c, 'ClaveProdServ'),
                    sat_clave_unidad: a(c, 'ClaveUnidad'),
                    no_identificacion: a(c, 'NoIdentificacion'),
                    description: a(c, 'Descripcion') || '',
                    quantity: cantidad,
                    unit_price: valor,
                    amount: parseFloat(a(c, 'Importe') || String(cantidad * valor)),
                    discount: parseFloat(a(c, 'Descuento') || '0'),
                };
            });

            // IVA total
            const imp = comp.Impuestos || comp['cfdi:Impuestos'] || {};
            const iva = parseFloat(a(imp, 'TotalImpuestosTrasladados') || '0');
            header.iva = iva;

            if (header.uuid_sat) {
                return { header, items };
            }
        }
    } catch (err) {
        console.warn('parseCfdiXml: fast-xml-parser falló, usando regex de respaldo:', (err as any)?.message);
    }

    // --- Estrategia 2 (respaldo): parser regex ---
    const extractOpenTag = (name: string, source: string = xml): string => {
        const patterns = [
            new RegExp(`<[A-Za-z0-9_-]*:?${name}\\b[^>]*?/?>`, 'i'),
        ];
        for (const re of patterns) {
            const m = source.match(re);
            if (m) return m[0];
        }
        return '';
    };
    const attr = (tag: string, name: string): string | null => {
        if (!tag) return null;
        // Acepta comillas dobles o simples
        const reD = new RegExp(`\\b${name}\\s*=\\s*\"([^\"]*)\"`, 'i');
        const reS = new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i');
        const m = tag.match(reD) || tag.match(reS);
        return m && m[1] !== undefined ? m[1] : null;
    };

    const comprobante = extractOpenTag('Comprobante');
    const emisor = extractOpenTag('Emisor');
    const receptor = extractOpenTag('Receptor');
    const timbre = extractOpenTag('TimbreFiscalDigital');

    const header: any = {
        uuid_sat: attr(timbre, 'UUID'),
        fecha_timbrado: attr(timbre, 'FechaTimbrado'),
        folio: attr(comprobante, 'Folio'),
        serie: attr(comprobante, 'Serie'),
        fecha_emision: attr(comprobante, 'Fecha'),
        tipo_comprobante: attr(comprobante, 'TipoDeComprobante') || 'I',
        metodo_pago: attr(comprobante, 'MetodoPago'),
        forma_pago: attr(comprobante, 'FormaPago'),
        moneda: attr(comprobante, 'Moneda') || 'MXN',
        tipo_cambio: parseFloat(attr(comprobante, 'TipoCambio') || '1'),
        subtotal: parseFloat(attr(comprobante, 'SubTotal') || '0'),
        descuento: parseFloat(attr(comprobante, 'Descuento') || '0'),
        total: parseFloat(attr(comprobante, 'Total') || '0'),
        emisor_rfc: attr(emisor, 'Rfc'),
        emisor_nombre: attr(emisor, 'Nombre'),
        receptor_rfc: attr(receptor, 'Rfc'),
        receptor_nombre: attr(receptor, 'Nombre'),
        uso_cfdi: attr(receptor, 'UsoCFDI'),
    };

    const items: any[] = [];
    // Acepta cualquier prefijo de namespace (cfdi:, ns0:, sin prefijo)
    const conceptosRe = /<[A-Za-z0-9_-]*:?Concepto\b[^>]*?\/?>/gi;
    const matches = xml.match(conceptosRe) || [];
    for (const c of matches) {
        const cantidad = parseFloat(attr(c, 'Cantidad') || '1');
        const valor = parseFloat(attr(c, 'ValorUnitario') || '0');
        items.push({
            sat_clave_prod_serv: attr(c, 'ClaveProdServ'),
            sat_clave_unidad: attr(c, 'ClaveUnidad'),
            no_identificacion: attr(c, 'NoIdentificacion'),
            description: attr(c, 'Descripcion') || '',
            quantity: cantidad,
            unit_price: valor,
            amount: parseFloat(attr(c, 'Importe') || String(cantidad * valor)),
            discount: parseFloat(attr(c, 'Descuento') || '0'),
        });
    }
    const iva = parseFloat(xml.match(/TotalImpuestosTrasladados\s*=\s*\"([^\"]*)\"/i)?.[1] || '0');
    header.iva = iva;
    return { header, items };
}

// Inserta los items parseados de un CFDI en accounting_received_invoice_items.
// Reutilizable para recuperar items que se subieron antes del parser robusto.
async function insertReceivedInvoiceItems(
    client: any,
    emitterId: number,
    invoiceId: number,
    items: any[]
): Promise<void> {
    for (const it of items) {
        let matchedProductId: number | null = null;
        if (it.sat_clave_prod_serv) {
            const mr = await client.query(
                `SELECT id FROM accounting_products
                  WHERE fiscal_emitter_id=$1 AND sat_clave_prod_serv=$2 AND is_active=TRUE
                  ORDER BY (CASE WHEN description ILIKE $3 THEN 0 ELSE 1 END) LIMIT 1`,
                [emitterId, it.sat_clave_prod_serv, `%${String(it.description || '').substring(0, 30)}%`]
            );
            if (mr.rows[0]) matchedProductId = mr.rows[0].id;
        }
        await client.query(
            `INSERT INTO accounting_received_invoice_items
                (received_invoice_id, sat_clave_prod_serv, sat_clave_unidad, no_identificacion,
                 description, quantity, unit_price, amount, discount, matched_product_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [
                invoiceId, it.sat_clave_prod_serv, it.sat_clave_unidad, it.no_identificacion,
                it.description, it.quantity, it.unit_price, it.amount, it.discount, matchedProductId,
            ]
        );
    }
}

export const uploadReceivedInvoice = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        if (!emitterId) return res.status(400).json({ error: 'emitterId inválido' });
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });

        const { xml_content, xml_filename, import_inventory = true } = req.body || {};
        if (!xml_content || typeof xml_content !== 'string') return res.status(400).json({ error: 'xml_content es requerido' });

        const { header, items } = parseCfdiXml(xml_content);
        if (!header.uuid_sat) return res.status(400).json({ error: 'XML no es un CFDI timbrado válido (sin UUID)' });

        const crypto = require('crypto');
        const xml_hash = crypto.createHash('sha256').update(xml_content).digest('hex');

        // Verificar duplicado
        const dup = await pool.query(`SELECT id FROM accounting_received_invoices WHERE fiscal_emitter_id=$1 AND uuid_sat=$2`, [emitterId, header.uuid_sat]);
        if (dup.rows[0]) return res.status(409).json({ error: 'Factura ya cargada', invoice_id: dup.rows[0].id });

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const ins = await client.query(`
                INSERT INTO accounting_received_invoices
                  (fiscal_emitter_id, uuid_sat, folio, serie, emisor_rfc, emisor_nombre,
                   receptor_rfc, receptor_nombre, tipo_comprobante, uso_cfdi, metodo_pago, forma_pago,
                   moneda, tipo_cambio, subtotal, descuento, iva, total, fecha_emision, fecha_timbrado,
                   xml_filename, xml_hash, xml_content, uploaded_by)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
                RETURNING *
            `, [
                emitterId, header.uuid_sat, header.folio, header.serie, header.emisor_rfc, header.emisor_nombre,
                header.receptor_rfc, header.receptor_nombre, header.tipo_comprobante || 'I', header.uso_cfdi,
                header.metodo_pago, header.forma_pago, header.moneda || 'MXN', header.tipo_cambio || 1,
                header.subtotal || 0, header.descuento || 0, header.iva || 0, header.total || 0,
                header.fecha_emision, header.fecha_timbrado,
                xml_filename || null, xml_hash, xml_content, userId
            ]);
            const invoiceId = ins.rows[0].id;

            // Items
            for (const it of items) {
                // Buscar match existente por sat_clave_prod_serv + description fuzzy
                let matchedProductId: number | null = null;
                if (it.sat_clave_prod_serv) {
                    const mr = await client.query(
                        `SELECT id FROM accounting_products WHERE fiscal_emitter_id=$1 AND sat_clave_prod_serv=$2 AND is_active=TRUE ORDER BY (CASE WHEN description ILIKE $3 THEN 0 ELSE 1 END) LIMIT 1`,
                        [emitterId, it.sat_clave_prod_serv, `%${it.description.substring(0, 30)}%`]
                    );
                    if (mr.rows[0]) matchedProductId = mr.rows[0].id;
                }

                const itemIns = await client.query(`
                    INSERT INTO accounting_received_invoice_items
                      (received_invoice_id, sat_clave_prod_serv, sat_clave_unidad, no_identificacion,
                       description, quantity, unit_price, amount, discount, matched_product_id)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                    RETURNING id
                `, [
                    invoiceId, it.sat_clave_prod_serv, it.sat_clave_unidad, it.no_identificacion,
                    it.description, it.quantity, it.unit_price, it.amount, it.discount, matchedProductId
                ]);
                const itemId = itemIns.rows[0].id;

                // Si import_inventory: crear producto si no existe y sumar stock
                if (import_inventory && header.tipo_comprobante === 'I') {
                    let productId = matchedProductId;
                    if (!productId && it.sat_clave_prod_serv && it.description) {
                        const np = await client.query(`
                            INSERT INTO accounting_products
                              (fiscal_emitter_id, sku, description, sat_clave_prod_serv, sat_clave_unidad,
                               unit_price, currency, tax_rate, stock_qty, created_by, notes)
                            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                            RETURNING id
                        `, [
                            emitterId, it.no_identificacion || null, it.description.substring(0, 255),
                            it.sat_clave_prod_serv, it.sat_clave_unidad || 'H87',
                            it.unit_price, header.moneda || 'MXN', 0.16, 0, userId,
                            `Auto-creado desde CFDI ${header.uuid_sat}`
                        ]);
                        productId = np.rows[0].id;
                        await client.query(`UPDATE accounting_received_invoice_items SET matched_product_id=$1 WHERE id=$2`, [productId, itemId]);
                    }
                    if (productId) {
                        await client.query(`UPDATE accounting_products SET stock_qty = stock_qty + $1, is_active=TRUE, updated_at=CURRENT_TIMESTAMP WHERE id=$2`, [it.quantity, productId]);
                        await client.query(`
                            INSERT INTO accounting_product_movements
                              (product_id, movement_type, quantity, unit_cost, reason, reference_type, reference_id, created_by)
                            VALUES ($1,'invoice_in',$2,$3,$4,'received_invoice',$5,$6)
                        `, [productId, it.quantity, it.unit_price, `CFDI ${header.uuid_sat}`, invoiceId, userId]);
                        await client.query(`UPDATE accounting_received_invoice_items SET imported_to_inventory=TRUE WHERE id=$1`, [itemId]);
                    }
                }
            }

            if (import_inventory && header.tipo_comprobante === 'I' && items.length > 0) {
                await client.query(`UPDATE accounting_received_invoices SET inventory_imported=TRUE, inventory_imported_at=CURRENT_TIMESTAMP WHERE id=$1`, [invoiceId]);
            }

            await client.query('COMMIT');
            return res.json({ success: true, invoice: ins.rows[0], items_count: items.length, inventory_imported: import_inventory && header.tipo_comprobante === 'I' && items.length > 0 });
        } catch (err) {
            await client.query('ROLLBACK'); throw err;
        } finally {
            client.release();
        }
    } catch (e: any) {
        console.error('uploadReceivedInvoice:', e);
        res.status(500).json({ error: 'Error procesando factura', message: e.message });
    }
};

/**
 * POST /api/accounting/:emitterId/received-invoices/:invoiceId/import
 * Importa al inventario los conceptos de una factura recibida ya cargada
 * pero todavía no importada. Sólo aplica a CFDI tipo Ingreso ('I').
 */
export const importReceivedInvoiceToInventory = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const invoiceId = parseInt(String(req.params.invoiceId), 10);
        if (!emitterId || !invoiceId) return res.status(400).json({ error: 'Parámetros inválidos' });

        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso a esta empresa' });

        const invRes = await pool.query(
            `SELECT id, uuid_sat, tipo_comprobante, moneda, inventory_imported, xml_content,
                    facturapi_id, facturama_id, xml_url
               FROM accounting_received_invoices
              WHERE id=$1 AND fiscal_emitter_id=$2`,
            [invoiceId, emitterId]
        );
        const invoice = invRes.rows[0];
        if (!invoice) return res.status(404).json({ error: 'Factura no encontrada' });
        if (invoice.tipo_comprobante !== 'I') {
            return res.status(400).json({ error: 'Sólo se puede importar inventario de CFDI tipo Ingreso (I)' });
        }
        if (invoice.inventory_imported) {
            return res.status(409).json({ error: 'Esta factura ya fue importada al inventario' });
        }

        // Si no tenemos xml_content guardado (CFDIs sincronizados desde Facturapi/Facturama
        // sólo traen pdf_url/xml_url remotos), intentar descargar el XML ahora para poder
        // parsear los conceptos.
        if (!invoice.xml_content && invoice.facturapi_id) {
            const fetched = await fetchFacturapiCfdiXml(emitterId, String(invoice.facturapi_id));
            if (fetched) {
                invoice.xml_content = fetched;
                try {
                    await pool.query(
                        `UPDATE accounting_received_invoices SET xml_content=$1 WHERE id=$2`,
                        [fetched, invoiceId]
                    );
                } catch (persistErr) {
                    console.warn('importReceivedInvoiceToInventory: no se pudo persistir xml_content:', (persistErr as any)?.message);
                }
            }
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            let itemsRes = await client.query(
                `SELECT id, sat_clave_prod_serv, sat_clave_unidad, no_identificacion,
                        description, quantity, unit_price, matched_product_id, imported_to_inventory
                   FROM accounting_received_invoice_items
                  WHERE received_invoice_id=$1
                  ORDER BY id ASC`,
                [invoiceId]
            );

            // Recuperación: si la tabla de items está vacía pero tenemos el XML,
            // re-parseamos e insertamos los items antes de importar.
            if (itemsRes.rows.length === 0 && invoice.xml_content) {
                try {
                    const { items: parsedItems } = parseCfdiXml(invoice.xml_content);
                    if (parsedItems.length > 0) {
                        await insertReceivedInvoiceItems(client, emitterId, invoiceId, parsedItems);
                        itemsRes = await client.query(
                            `SELECT id, sat_clave_prod_serv, sat_clave_unidad, no_identificacion,
                                    description, quantity, unit_price, matched_product_id, imported_to_inventory
                               FROM accounting_received_invoice_items
                              WHERE received_invoice_id=$1
                              ORDER BY id ASC`,
                            [invoiceId]
                        );
                    }
                } catch (recErr) {
                    console.warn('importReceivedInvoiceToInventory: recuperación falló:', (recErr as any)?.message);
                }
            }

            if (itemsRes.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(422).json({
                    error: 'La factura no tiene conceptos importables. Revisa el XML del CFDI; podría no contener nodos <cfdi:Concepto> válidos.',
                });
            }

            let importedCount = 0;
            let skippedCount = 0;

            for (const it of itemsRes.rows) {
                if (it.imported_to_inventory) { skippedCount++; continue; }

                let productId: number | null = it.matched_product_id;

                // Si no hay match previo, intentar localizarlo otra vez (por si ya existe el producto)
                if (!productId && it.sat_clave_prod_serv) {
                    const mr = await client.query(
                        `SELECT id FROM accounting_products
                          WHERE fiscal_emitter_id=$1 AND sat_clave_prod_serv=$2 AND is_active=TRUE
                          ORDER BY (CASE WHEN description ILIKE $3 THEN 0 ELSE 1 END)
                          LIMIT 1`,
                        [emitterId, it.sat_clave_prod_serv, `%${String(it.description || '').substring(0, 30)}%`]
                    );
                    if (mr.rows[0]) productId = mr.rows[0].id;
                }

                // Match adicional por SKU (no_identificacion), evita choque con UNIQUE (fiscal_emitter_id, sku)
                if (!productId && it.no_identificacion) {
                    const sr = await client.query(
                        `SELECT id FROM accounting_products
                          WHERE fiscal_emitter_id=$1 AND sku=$2
                          LIMIT 1`,
                        [emitterId, it.no_identificacion]
                    );
                    if (sr.rows[0]) productId = sr.rows[0].id;
                }

                // Si sigue sin existir, crearlo a partir del concepto del XML
                if (!productId && it.sat_clave_prod_serv && it.description) {
                    const np = await client.query(
                        `INSERT INTO accounting_products
                            (fiscal_emitter_id, sku, description, sat_clave_prod_serv, sat_clave_unidad,
                             unit_price, currency, tax_rate, stock_qty, created_by, notes)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                         ON CONFLICT (fiscal_emitter_id, sku) DO UPDATE
                            SET updated_at = CURRENT_TIMESTAMP
                         RETURNING id`,
                        [
                            emitterId,
                            it.no_identificacion || null,
                            String(it.description).substring(0, 255),
                            it.sat_clave_prod_serv,
                            it.sat_clave_unidad || 'H87',
                            it.unit_price,
                            invoice.moneda || 'MXN',
                            0.16,
                            0,
                            userId,
                            `Auto-creado al importar CFDI ${invoice.uuid_sat}`,
                        ]
                    );
                    productId = np.rows[0].id;
                }

                if (!productId) { skippedCount++; continue; }

                await client.query(
                    `UPDATE accounting_products
                        SET stock_qty = stock_qty + $1,
                            is_active = TRUE,
                            updated_at=CURRENT_TIMESTAMP
                      WHERE id=$2`,
                    [it.quantity, productId]
                );
                await client.query(
                    `INSERT INTO accounting_product_movements
                        (product_id, movement_type, quantity, unit_cost, reason, reference_type, reference_id, created_by)
                     VALUES ($1,'invoice_in',$2,$3,$4,'received_invoice',$5,$6)`,
                    [productId, it.quantity, it.unit_price, `CFDI ${invoice.uuid_sat}`, invoiceId, userId]
                );
                await client.query(
                    `UPDATE accounting_received_invoice_items
                        SET matched_product_id=$1, imported_to_inventory=TRUE
                      WHERE id=$2`,
                    [productId, it.id]
                );
                importedCount++;
            }

            await client.query(
                `UPDATE accounting_received_invoices
                    SET inventory_imported = (CASE WHEN $2::int > 0 THEN TRUE ELSE inventory_imported END),
                        inventory_imported_at = (CASE WHEN $2::int > 0 THEN CURRENT_TIMESTAMP ELSE inventory_imported_at END)
                  WHERE id=$1`,
                [invoiceId, importedCount]
            );

            await client.query('COMMIT');
            return res.json({
                success: true,
                imported_items: importedCount,
                skipped_items: skippedCount,
                total_items: itemsRes.rows.length,
            });
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    } catch (e: any) {
        console.error('importReceivedInvoiceToInventory:', e);
        res.status(500).json({ error: 'Error importando al inventario', message: e.message });
    }
};

export const deleteReceivedInvoice = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const invoiceId = parseInt(String(req.params.invoiceId), 10);
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok || !access.perms?.can_cancel_invoice) return res.status(403).json({ error: 'Sin permiso para eliminar' });

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            // Revertir inventario si se había importado
            const items = await client.query(`SELECT matched_product_id, quantity FROM accounting_received_invoice_items WHERE received_invoice_id=$1 AND imported_to_inventory=TRUE`, [invoiceId]);
            for (const it of items.rows) {
                if (it.matched_product_id) {
                    await client.query(`UPDATE accounting_products SET stock_qty = GREATEST(stock_qty - $1, 0) WHERE id=$2`, [it.quantity, it.matched_product_id]);
                    await client.query(`INSERT INTO accounting_product_movements (product_id, movement_type, quantity, reason, reference_type, reference_id, created_by) VALUES ($1,'out',$2,'Reverso por eliminación de factura recibida','received_invoice_delete',$3,$4)`, [it.matched_product_id, it.quantity, invoiceId, userId]);
                }
            }
            await client.query(`DELETE FROM accounting_received_invoices WHERE id=$1 AND fiscal_emitter_id=$2`, [invoiceId, emitterId]);
            await client.query('COMMIT');
            return res.json({ success: true });
        } catch (err) { await client.query('ROLLBACK'); throw err; } finally { client.release(); }
    } catch (e: any) {
        console.error('deleteReceivedInvoice:', e);
        res.status(500).json({ error: 'Error eliminando', message: e.message });
    }
};

// ============================================================
// MOVIMIENTOS BANCARIOS (Belvo) por empresa
// ============================================================

/**
 * GET /api/accounting/:emitterId/bank-movements
 * Lista movimientos bancarios (belvo_transactions) de la empresa.
 * Filtros: ?from=YYYY-MM-DD&to=YYYY-MM-DD&type=INFLOW|OUTFLOW&match_status=matched|pending|unmatched&search=&limit=
 */
export const listBankMovements = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        // Las columnas del bloqueo se crean aqui mismo la primera vez.
        const { ensureLedgerSchema } = await import('./bankEntryLedger');
        await ensureLedgerSchema();
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        if (!emitterId) return res.status(400).json({ error: 'emitterId inválido' });
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });

        const { from, to, type, search } = req.query;
        const limit = Math.min(parseInt(String(req.query.limit || '300'), 10) || 300, 1000);

        // Fuente única: bank_statement_entries (mismo origen que Dashboard Cobranza Estado de Cuenta)
        // Esto garantiza que ambas pantallas sean "hermanas" y muestren exactamente los mismos movimientos.
        const conds: string[] = [`bse.empresa_id = $1`];
        const params: any[] = [emitterId];

        if (from) { params.push(from); conds.push(`bse.fecha >= $${params.length}`); }
        if (to)   { params.push(to);   conds.push(`bse.fecha <= $${params.length}`); }
        if (type) {
            params.push(type);
            conds.push(`(CASE WHEN bse.abono IS NOT NULL AND bse.abono > 0 THEN 'INFLOW' ELSE 'OUTFLOW' END) = $${params.length}`);
        }
        if (search) {
            params.push(`%${search}%`);
            const i = params.length;
            conds.push(`(bse.concepto ILIKE $${i} OR bse.referencia ILIKE $${i})`);
        }

        params.push(limit);
        const sql = `
            SELECT
                COALESCE(bse.source, 'manual') AS source,
                bse.id::text AS id,
                bse.fecha     AS value_date,
                bse.fecha     AS accounting_date,
                COALESCE(bse.abono, bse.cargo) AS amount,
                bse.saldo     AS balance,
                'MXN'         AS currency,
                bse.concepto  AS description,
                bse.referencia AS reference,
                CASE WHEN bse.abono IS NOT NULL AND bse.abono > 0 THEN 'INFLOW' ELSE 'OUTFLOW' END AS type,
                NULL::text    AS category,
                NULL::text    AS subcategory,
                NULL::text    AS merchant_name,
                'confirmed'   AS status,
                COALESCE(m.match_status, 'pending') AS match_status,
                m.matched_payment_id AS matched_payment_id,
                m.matched_at  AS matched_at,
                bse.banco     AS institution_name,
                -- Apartado a mano: quien lo aparto, cuando y por que (tarea 838).
                bse.bloqueado_at AS bloqueado_at,
                bse.bloqueado_por_nombre AS bloqueado_por_nombre,
                bse.bloqueo_motivo AS bloqueo_motivo,
                NULL::text    AS matched_client,
                NULL::text    AS matched_reference,
                NULL::numeric AS matched_amount
            FROM bank_statement_entries bse
            LEFT JOIN LATERAL (
                -- Estado real de conciliación: vive en syncfy_transactions (el auto-match
                -- del cron marca match_status='matched'). Se enlaza por empresa + fecha +
                -- monto (+ referencia si ambos la tienen).
                SELECT st.match_status, st.matched_payment_id, st.matched_at
                  FROM syncfy_transactions st
                 WHERE st.emitter_id = bse.empresa_id
                   AND st.value_date::date = bse.fecha::date
                   AND st.amount = COALESCE(bse.abono, bse.cargo)
                   AND (COALESCE(st.reference,'') = COALESCE(bse.referencia,'') OR st.reference IS NULL OR bse.referencia IS NULL OR bse.referencia = '')
                 ORDER BY (st.match_status = 'matched') DESC, st.id DESC
                 LIMIT 1
            ) m ON TRUE
            WHERE ${conds.join(' AND ')}
            ORDER BY bse.fecha DESC, bse.seq DESC, bse.id DESC
            LIMIT $${params.length}
        `;
        const r = await pool.query(sql, params);

        // Estadísticas del mismo filtro
        const statsParams = params.slice(0, -1);
        const statsConds = conds.slice();
        let stats;
        try {
            stats = await pool.query(`
                SELECT
                  COUNT(*) FILTER (WHERE bse.abono IS NOT NULL AND bse.abono > 0) AS in_count,
                  COUNT(*) FILTER (WHERE bse.cargo IS NOT NULL AND bse.cargo > 0)  AS out_count,
                  COALESCE(SUM(bse.abono)  FILTER (WHERE bse.abono IS NOT NULL), 0) AS in_total,
                  COALESCE(SUM(bse.cargo) FILTER (WHERE bse.cargo IS NOT NULL), 0) AS out_total,
                  COUNT(*) FILTER (WHERE m.match_status = 'matched')::int AS matched_count,
                  COUNT(*) FILTER (WHERE m.match_status IS DISTINCT FROM 'matched')::int AS pending_count,
                  COUNT(*) FILTER (WHERE m.match_status = 'unmatched')::int AS unmatched_count,
                  COUNT(*) FILTER (WHERE bse.bloqueado_at IS NOT NULL)::int AS blocked_count
                FROM bank_statement_entries bse
                LEFT JOIN LATERAL (
                    SELECT st.match_status
                      FROM syncfy_transactions st
                     WHERE st.emitter_id = bse.empresa_id
                       AND st.value_date::date = bse.fecha::date
                       AND st.amount = COALESCE(bse.abono, bse.cargo)
                       AND (COALESCE(st.reference,'') = COALESCE(bse.referencia,'') OR st.reference IS NULL OR bse.referencia IS NULL OR bse.referencia = '')
                     ORDER BY (st.match_status = 'matched') DESC, st.id DESC
                     LIMIT 1
                ) m ON TRUE
                WHERE ${statsConds.join(' AND ')}
            `, statsParams);
        } catch {
            stats = { rows: [{ in_count: 0, out_count: 0, in_total: 0, out_total: 0, matched_count: 0, pending_count: 0, unmatched_count: 0, blocked_count: 0 }] } as any;
        }

        // Links activos: combina Belvo + Syncfy (para UI)
        const belvoLinks = await pool.query(
            `SELECT id, institution_name, last_accessed_at AS last_sync_at, 'belvo' AS provider, TRUE AS is_active FROM belvo_links WHERE emitter_id=$1`,
            [emitterId]
        ).catch(() => ({ rows: [] as any[] }));
        const syncfyLinks = await pool.query(
            `SELECT id, institution_name, last_sync_at, twofa_required, status, 'syncfy' AS provider, is_active,
                    next_auto_sync_at, next_auto_extract_at
               FROM syncfy_credentials WHERE emitter_id=$1 AND is_active=TRUE`,
            [emitterId]
        ).catch(() => ({ rows: [] as any[] }));
        const linksRes = { rows: [...syncfyLinks.rows, ...belvoLinks.rows] };

        return res.json({
            success: true,
            movements: r.rows,
            stats: stats.rows[0],
            links: linksRes.rows,
        });
    } catch (e: any) {
        console.error('listBankMovements:', e);
        res.status(500).json({ error: 'Error listando movimientos', message: e.message });
    }
};

/**
 * GET /api/accounting/paypal/liquidaciones?desde=&hasta=
 *
 * Los cobros de PayPal, agrupados por dia de captura: que clientes y que
 * ordenes componen el dinero que PayPal liquida junto.
 *
 * Contabilidad ve el dinero de PayPal llegar en bulto y no tiene como saber de
 * quien es: "esos pagos no se le asignan a un cliente porque son un total de
 * varios pagos" (tarea 1012). El dato existe completo —las 256 capturas traen
 * su cliente— pero no habia pantalla que lo enseñara agrupado como PayPal lo
 * deposita.
 *
 * Esto NO concilia nada contra el banco a proposito: el deposito de PayPal no
 * se puede reconocer en el estado de cuenta —ninguna linea lo menciona y el
 * monto llega neto de comision—, asi que casar por monto seria adivinar, y
 * adivinar aqui es colgarle a un cliente el deposito de otro.
 */
export const listarLiquidacionesPaypal = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const desde = String((req.query.desde as string) || '').trim();
        const hasta = String((req.query.hasta as string) || '').trim();
        const params: any[] = [];
        const conds: string[] = [`ppi.status = 'captured'`, `ppi.captured_at IS NOT NULL`];
        if (desde) { params.push(desde); conds.push(`(ppi.captured_at AT TIME ZONE 'America/Monterrey')::date >= $${params.length}::date`); }
        if (hasta) { params.push(hasta); conds.push(`(ppi.captured_at AT TIME ZONE 'America/Monterrey')::date <= $${params.length}::date`); }

        const r = await pool.query(`
            SELECT ppi.id,
                   TO_CHAR(ppi.captured_at AT TIME ZONE 'America/Monterrey', 'YYYY-MM-DD') AS dia,
                   ppi.captured_at, ppi.amount, ppi.currency,
                   ppi.payment_reference, ppi.payment_order_id, ppi.capture_id,
                   u.box_id, u.full_name,
                   pp.status AS estado_orden, COALESCE(pp.facturada, FALSE) AS facturada,
                   EXISTS (SELECT 1 FROM bank_entry_applications a
                            WHERE a.reversed_at IS NULL
                              AND (a.payment_order_id = ppi.payment_order_id
                                   OR a.payment_reference = ppi.payment_reference)) AS ligado_a_banco
              FROM paypal_payment_intents ppi
              LEFT JOIN users u ON u.id = ppi.user_id
              LEFT JOIN pobox_payments pp ON pp.id = ppi.payment_order_id
             WHERE ${conds.join(' AND ')}
             ORDER BY ppi.captured_at DESC
             LIMIT 500`, params);

        // Un renglon por dia: es como PayPal deposita.
        const porDia = new Map<string, any>();
        for (const x of r.rows) {
            const dia = String(x.dia);
            if (!porDia.has(dia)) porDia.set(dia, { dia, pagos: [], total: 0, clientes: new Set<string>(), facturadas: 0 });
            const d = porDia.get(dia);
            d.pagos.push({
                id: Number(x.id),
                hora: x.captured_at,
                monto: Number(x.amount) || 0,
                moneda: x.currency || 'MXN',
                folio: x.payment_reference || null,
                orden_id: x.payment_order_id ? Number(x.payment_order_id) : null,
                casillero: x.box_id || null,
                cliente: x.full_name || null,
                facturada: !!x.facturada,
                ligado_a_banco: !!x.ligado_a_banco,
                sin_orden: !x.payment_order_id,
            });
            d.total += Number(x.amount) || 0;
            if (x.box_id) d.clientes.add(String(x.box_id));
            if (x.facturada) d.facturadas += 1;
        }

        const dias = [...porDia.values()].map((d: any) => ({
            dia: d.dia,
            pagos: d.pagos.length,
            clientes: d.clientes.size,
            total: Math.round(d.total * 100) / 100,
            facturadas: d.facturadas,
            detalle: d.pagos,
        }));

        return res.json({ success: true, dias });
    } catch (e: any) {
        console.error('listarLiquidacionesPaypal:', e);
        res.status(500).json({ error: 'Error listando cobros de PayPal', message: e.message });
    }
};

/**
 * GET /api/accounting/ordenes/buscar?q=
 *
 * Busca ordenes de pago por folio, casillero o nombre del cliente, para poder
 * ligarles el deposito del banco. Dice de una vez si ya traen deposito, que es
 * lo unico que importa al elegir.
 */
export const buscarOrdenesParaDeposito = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const q = String((req.query.q as string) || '').trim();
        if (q.length < 2) return res.json({ ordenes: [] });
        const r = await pool.query(`
            SELECT p.id, p.payment_reference, p.amount, p.payment_method, p.status,
                   TO_CHAR(p.paid_at AT TIME ZONE 'America/Monterrey', 'YYYY-MM-DD') AS pagado,
                   u.box_id, u.full_name,
                   COALESCE((SELECT SUM(a.monto_aplicado) FROM bank_entry_applications a
                              WHERE a.reversed_at IS NULL
                                AND (a.payment_order_id = p.id OR a.payment_reference = p.payment_reference)), 0)::numeric AS ya_respaldado
              FROM pobox_payments p
              LEFT JOIN users u ON u.id = p.user_id
             WHERE p.status IN ('completed', 'paid')
               AND (p.payment_reference ILIKE $1 OR u.box_id ILIKE $1 OR u.full_name ILIKE $1)
             ORDER BY p.paid_at DESC NULLS LAST
             LIMIT 20`, [`%${q}%`]);
        return res.json({
            ordenes: r.rows.map((x: any) => ({
                id: Number(x.id),
                referencia: x.payment_reference,
                monto: Number(x.amount) || 0,
                metodo: x.payment_method,
                pagado: x.pagado,
                casillero: x.box_id,
                cliente: x.full_name,
                ya_respaldado: Number(x.ya_respaldado) || 0,
            })),
        });
    } catch (e: any) {
        console.error('buscarOrdenesParaDeposito:', e);
        res.status(500).json({ error: 'Error buscando ordenes', message: e.message });
    }
};

/**
 * POST /api/accounting/bank-movements/:id/aplicar-a-orden
 * Body: { payment_order_id: number, monto?: number, nota?: string }
 *
 * Liga un deposito del estado de cuenta con la orden que pago.
 *
 * El timbrado exige que la transferencia este conciliada: si el deposito no
 * esta ligado a la orden, la factura se niega con "no esta relacionada con un
 * pago" aunque el dinero este a la vista en el estado de cuenta. Hasta ahora
 * esa liga solo la hacia el automatico o la autorizacion en Cobranza, y cuando
 * ninguno la hacia no habia forma de ligarla a mano: la orden se quedaba sin
 * poder facturar (tarea 892, lo reporto Contabilidad).
 *
 * Esto NO mueve dinero ni marca pagada ninguna orden: solo deja escrito con
 * que deposito se pago una orden que ya estaba pagada.
 */
export const aplicarDepositoAOrden = async (req: AuthRequest, res: Response): Promise<any> => {
    const { ensureLedgerSchema, aplicarAbono, saldoDisponible } = await import('./bankEntryLedger');
    const cx = await pool.connect();
    try {
        await ensureLedgerSchema();
        const entryId = parseInt(String(req.params.id), 10);
        const ordenId = parseInt(String(req.body?.payment_order_id ?? ''), 10);
        const nota = String(req.body?.nota || '').trim().slice(0, 400) || null;
        if (!Number.isFinite(entryId) || entryId <= 0) return res.status(400).json({ error: 'Movimiento invalido' });
        if (!Number.isFinite(ordenId) || ordenId <= 0) return res.status(400).json({ error: 'Falta la orden.' });

        await cx.query('BEGIN');

        const o = await cx.query(
            `SELECT id, payment_reference, amount, status, payment_method
               FROM pobox_payments WHERE id = $1`, [ordenId]);
        if (o.rows.length === 0) { await cx.query('ROLLBACK'); return res.status(404).json({ error: 'No encontre esa orden.' }); }
        const orden = o.rows[0];
        // Ligar un deposito a una orden que NO esta pagada seria cobrarla por
        // aqui, y eso se hace en Cobranza, con su autorizacion.
        if (!['completed', 'paid'].includes(String(orden.status))) {
            await cx.query('ROLLBACK');
            return res.status(409).json({
                error: `Esa orden esta en "${orden.status}", no pagada. Cobrarla se hace desde Cobranza, autorizando su comprobante.`,
            });
        }

        const yaRespaldado = Number((await cx.query(
            `SELECT COALESCE(SUM(monto_aplicado), 0)::numeric AS n FROM bank_entry_applications
              WHERE reversed_at IS NULL AND (payment_order_id = $1 OR payment_reference = $2)`,
            [ordenId, orden.payment_reference])).rows[0].n) || 0;
        const faltaPorRespaldar = Math.round((Number(orden.amount) - yaRespaldado) * 100) / 100;
        if (faltaPorRespaldar <= 0) {
            await cx.query('ROLLBACK');
            return res.status(409).json({ error: 'Esa orden ya tiene su deposito ligado completo.' });
        }

        const saldo = await saldoDisponible(cx, entryId, true);
        if (!saldo) { await cx.query('ROLLBACK'); return res.status(404).json({ error: 'No encontre ese movimiento bancario.' }); }
        const pedido = Number(req.body?.monto);
        const monto = Number.isFinite(pedido) && pedido > 0
            ? Math.min(pedido, faltaPorRespaldar, saldo.disponible)
            : Math.min(faltaPorRespaldar, saldo.disponible);
        if (!(monto > 0)) {
            await cx.query('ROLLBACK');
            return res.status(409).json({
                error: saldo.disponible <= 0
                    ? 'Ese movimiento ya esta aplicado completo a otra(s) orden(es).'
                    : 'No queda nada por ligar.',
            });
        }

        const actorId = Number((req.user as any)?.userId || (req.user as any)?.id) || null;
        const actorNombre = String((req.user as any)?.full_name || (req.user as any)?.nombre || '').trim() || null;
        await aplicarAbono(cx, {
            bankEntryId: entryId,
            montoAplicado: monto,
            origen: 'estado_cuenta',
            paymentOrderId: ordenId,
            paymentReference: orden.payment_reference || null,
            aplicadoPor: actorId,
            aplicadoPorNombre: actorNombre,
            nota: nota || 'Ligado a mano desde Contabilidad > Bancos.',
        });

        await cx.query('COMMIT');
        return res.json({
            success: true,
            monto,
            orden: { id: Number(orden.id), referencia: orden.payment_reference, monto: Number(orden.amount) },
            mensaje: `Se ligaron $${monto.toLocaleString('es-MX', { minimumFractionDigits: 2 })} del deposito a la orden `
                   + `${orden.payment_reference || orden.id}. Ya se puede facturar.`,
        });
    } catch (e: any) {
        await cx.query('ROLLBACK').catch(() => {});
        console.error('aplicarDepositoAOrden:', e?.message || e);
        return res.status(409).json({ error: e?.message || 'No se pudo ligar el deposito a la orden.' });
    } finally {
        cx.release();
    }
};

/**
 * POST /api/accounting/:emitterId/bank-movements/:id/bloqueo
 * Body: { bloquear: boolean, motivo?: string }
 *
 * Apartar un deposito para que nadie lo ocupe mientras se resuelve que se hace
 * con el —tipicamente una devolucion pedida que todavia no se ejecuta—.
 * Mientras este apartado, ninguna pantalla puede conciliarlo ni abonarlo: el
 * candado vive en el ledger, por donde pasan todas (tarea 838, la pidio
 * Direccion despues de que le pidieran una devolucion de una cantidad
 * importante y el deposito quedara suelto en la lista).
 */
export const bloquearMovimientoBancario = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const { ensureLedgerSchema } = await import('./bankEntryLedger');
        await ensureLedgerSchema();

        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        const entryId = parseInt(String(req.params.id), 10);
        if (!emitterId || !entryId) return res.status(400).json({ error: 'Movimiento invalido' });
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });

        const bloquear = req.body?.bloquear !== false;
        const motivo = String(req.body?.motivo || '').trim().slice(0, 400);
        // Un bloqueo sin motivo es un movimiento detenido sin saber por quien ni
        // para que: a los dos dias nadie se atreve a liberarlo.
        if (bloquear && motivo.length < 4) {
            return res.status(400).json({ error: 'Escribe por que se aparta este movimiento.' });
        }

        const actual = await pool.query(
            `SELECT id, abono, fecha, bloqueado_at, bloqueado_por_nombre
               FROM bank_statement_entries WHERE id = $1 AND empresa_id = $2`,
            [entryId, emitterId]
        );
        if (actual.rows.length === 0) return res.status(404).json({ error: 'No encontre ese movimiento.' });
        const mov = actual.rows[0];

        if (bloquear) {
            // Lo que ya se ocupo no se puede apartar: el dinero ya salio de ahi
            // y decir "apartado" seria mentir.
            const ocupado = await pool.query(
                `SELECT COALESCE(SUM(monto_aplicado), 0)::numeric AS aplicado
                   FROM bank_entry_applications WHERE bank_entry_id = $1 AND reversed_at IS NULL`,
                [entryId]
            );
            if (Number(ocupado.rows[0].aplicado) > 0) {
                return res.status(409).json({
                    error: 'Ese movimiento ya esta aplicado a un pago, asi que no hay nada que apartar. '
                         + 'Primero habria que revertir la aplicacion.',
                });
            }
        }

        const actorNombre = String((req.user as any)?.full_name || (req.user as any)?.nombre || '').trim() || null;
        await pool.query(
            bloquear
                ? `UPDATE bank_statement_entries
                      SET bloqueado_at = NOW(), bloqueado_por = $2, bloqueado_por_nombre = $3, bloqueo_motivo = $4
                    WHERE id = $1`
                : `UPDATE bank_statement_entries
                      SET bloqueado_at = NULL, bloqueado_por = NULL, bloqueado_por_nombre = NULL, bloqueo_motivo = NULL
                    WHERE id = $1`,
            bloquear ? [entryId, userId || null, actorNombre, motivo] : [entryId]
        );

        return res.json({
            success: true,
            bloqueado: bloquear,
            mensaje: bloquear
                ? 'Movimiento apartado. Nadie puede conciliarlo ni abonarlo hasta que se libere.'
                : 'Movimiento liberado. Vuelve a estar disponible.',
        });
    } catch (e: any) {
        console.error('bloquearMovimientoBancario:', e);
        res.status(500).json({ error: 'No se pudo cambiar el bloqueo', message: e.message });
    }
};

/**
 * POST /api/accounting/:emitterId/bank-movements/sync
 * Dispara sincronización Belvo para los links de la empresa.
 * Body opcional: { days_back?: number, link_id?: number }
 */
export const syncBankMovements = async (req: AuthRequest, res: Response): Promise<any> => {
    try {
        const userId = req.user?.userId || (req.user as any)?.id;
        const role = req.user?.role;
        const emitterId = parseInt(String(req.params.emitterId), 10);
        if (!emitterId) return res.status(400).json({ error: 'emitterId inválido' });
        const access = await checkEmitterAccess(userId!, role, emitterId);
        if (!access.ok) return res.status(403).json({ error: 'Sin acceso' });

        const { days_back = 7, link_id } = req.body || {};

        // Estrategia: si la empresa tiene credenciales Syncfy activas, sincronizamos por Syncfy.
        // Si no, intentamos Belvo (legacy) por compatibilidad.
        const syncfyService = require('./syncfyService');
        const belvoService  = require('./belvoService');

        const syncfyCount = await pool.query(
            `SELECT COUNT(*)::int AS n FROM syncfy_credentials WHERE emitter_id=$1 AND is_active=TRUE`,
            [emitterId]
        ).catch(() => ({ rows: [{ n: 0 }] }));

        if (syncfyCount.rows[0].n > 0) {
            if (!syncfyService.isSyncfyConfigured()) {
                return res.status(503).json({ error: 'Syncfy no está configurado en el servidor' });
            }
            try {
                const result = await syncfyService.syncEmitter(emitterId, Number(days_back) || 7);
                return res.json({ success: true, provider: 'syncfy', ...result });
            } catch (e: any) {
                return res.status(500).json({ error: 'Error sincronizando Syncfy', message: e.message });
            }
        }

        // Fallback Belvo (legacy)
        if (!belvoService.isBelvoConfigured || !belvoService.isBelvoConfigured()) {
            return res.status(503).json({ error: 'Ningún proveedor bancario configurado (Syncfy/Belvo)' });
        }

        const linksQ = link_id
            ? await pool.query(`SELECT id FROM belvo_links WHERE id=$1 AND emitter_id=$2 AND is_active=TRUE`, [link_id, emitterId])
            : await pool.query(`SELECT id FROM belvo_links WHERE emitter_id=$1 AND is_active=TRUE`, [emitterId]);

        if (linksQ.rows.length === 0) {
            return res.status(404).json({ error: 'Esta empresa no tiene bancos conectados' });
        }

        const results: any[] = [];
        for (const row of linksQ.rows) {
            try {
                const r = await belvoService.syncLinkTransactions(row.id, Number(days_back) || 7);
                results.push({ link_id: row.id, ...r });
            } catch (err: any) {
                results.push({ link_id: row.id, error: err.message });
            }
        }

        return res.json({ success: true, provider: 'belvo', results });
    } catch (e: any) {
        console.error('syncBankMovements:', e);
        res.status(500).json({ error: 'Error sincronizando', message: e.message });
    }
};
