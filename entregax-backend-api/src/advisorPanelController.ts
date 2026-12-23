// ============================================
// ADVISOR PANEL CONTROLLER
// Endpoints exclusivos para el panel del asesor
// ============================================

import { Request, Response } from 'express';
import { pool } from './db';
import { DIAS_SIN_MOVIMIENTO, sqlDiasSinMovimiento, sqlSinMovimientoCombinado } from './guiasSinMovimiento';
import { envioYaEtiquetado, noPuedeCambiarTrasEtiqueta, LEYENDA_TICKET } from './cambioDeInstrucciones';
import { cobroDhlSql } from './dhlCosting';
import { signS3UrlIfNeeded } from './s3Service';
import { asegurarColumna } from './db';
import { AEREO_PAID_ORDER_SQL, XPAY_COMPLETED_SQL, GEX_PAID_SQL } from './commissionController';
import { isMtyMetroZip } from './mtyMetroController';
import { esAereoChina, MOTIVO_SIN_POR_COBRAR } from './porCobrarAereo';

// ─── Helper: asegurar que existan columnas de onboarding (idempotente) ───
let _advisorColumnsEnsured = false;
const ensureAdvisorColumns = async () => {
  if (_advisorColumnsEnsured) return;
  try {
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS privacy_signature_url TEXT`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS contract_pdf_url TEXT`);
    await pool.query(`ALTER TABLE dhl_shipments ADD COLUMN IF NOT EXISTS national_label_url TEXT`);
    await pool.query(`ALTER TABLE packages ADD COLUMN IF NOT EXISTS national_label_url TEXT`);
    await pool.query(`ALTER TABLE maritime_orders ADD COLUMN IF NOT EXISTS gex_total_cost NUMERIC(12,2)`);
    await pool.query(`ALTER TABLE packages ADD COLUMN IF NOT EXISTS gex_total_cost NUMERIC(12,2)`);
    _advisorColumnsEnsured = true;
  } catch (e) {
    console.warn('No se pudieron asegurar columnas de advisor:', (e as any)?.message);
  }
};

// ─── Helper: obtener userId del asesor desde JWT ───
function getAdvisorId(req: Request): number | null {
  return (req as any).user?.userId || (req as any).user?.id || null;
}

// ─── Helper: verificar que el asesor esté completamente onboardeado
// (identidad verificada + aviso de privacidad / términos firmados).
// Si NO está completo, responde 403 con detalle del bloqueo y retorna false.
async function ensureAdvisorOnboarded(req: Request, res: Response): Promise<boolean> {
  await ensureAdvisorColumns();
  const advisorId = getAdvisorId(req);
  if (!advisorId) {
    res.status(401).json({ error: 'No autenticado' });
    return false;
  }
  const q = await pool.query(
    `SELECT is_verified, verification_status, privacy_accepted_at, privacy_signature_url, role
       FROM users WHERE id = $1`,
    [advisorId]
  );
  if (q.rowCount === 0) {
    res.status(404).json({ error: 'Usuario no encontrado' });
    return false;
  }
  const u = q.rows[0];
  const ADMIN_ROLES = new Set(['super_admin', 'admin', 'director']);
  if (ADMIN_ROLES.has(String(u.role).toLowerCase())) return true;
  const isVerified = !!u.is_verified && u.verification_status === 'verified';
  const hasTerms = !!u.privacy_accepted_at && !!u.privacy_signature_url;
  if (!isVerified || !hasTerms) {
    res.status(403).json({
      error: 'Onboarding incompleto',
      code: 'ADVISOR_ONBOARDING_REQUIRED',
      onboarding: {
        isVerified,
        verificationStatus: u.verification_status || 'not_started',
        privacyAccepted: !!u.privacy_accepted_at,
        hasPrivacySignature: !!u.privacy_signature_url,
      },
      message: !isVerified
        ? 'Tu cuenta está pendiente de verificación de identidad. Completa la verificación desde la app móvil para acceder a tu panel.'
        : 'Debes aceptar el aviso de privacidad y firmar el contrato de asesor desde la app móvil para continuar.',
    });
    return false;
  }
  return true;
}

// ─── 1. DASHBOARD STATS ───
export const getAdvisorDashboard = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureAdvisorColumns();
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    // Obtener info del asesor
    const advisorRes = await pool.query(
      `SELECT id, full_name, email, referral_code, box_id, role, created_at,
              is_verified, verification_status,
              privacy_accepted_at, privacy_signature_url,
              profile_photo_url, can_recovery
       FROM users WHERE id = $1`, [advisorId]
    );
    if (advisorRes.rows.length === 0) return res.status(404).json({ error: 'Asesor no encontrado' });
    const advisor = advisorRes.rows[0];

    // Contar clientes (via advisor_id OR referred_by_id)
    const clientsRes = await pool.query(`
      SELECT 
        COUNT(DISTINCT u.id) as total_clients,
        COUNT(DISTINCT CASE WHEN u.created_at >= NOW() - INTERVAL '7 days' THEN u.id END) as new_clients_7d,
        COUNT(DISTINCT CASE WHEN u.created_at >= NOW() - INTERVAL '30 days' THEN u.id END) as new_clients_30d,
        COUNT(DISTINCT CASE WHEN u.is_verified = true THEN u.id END) as verified_clients,
        COUNT(DISTINCT CASE WHEN u.verification_status = 'unverified' THEN u.id END) as pending_verification,
        -- Registrados que nunca se verificaron NI movieron nada (tarea 869)
        COUNT(DISTINCT CASE WHEN u.is_verified = false
                             AND LOWER(COALESCE(u.verification_status,'')) NOT IN ('verified','approved')
                             AND ((SELECT COUNT(*) FROM packages p WHERE p.user_id = u.id) +
                                  (SELECT COUNT(*) FROM maritime_orders mo WHERE mo.user_id = u.id) +
                                  (SELECT COUNT(*) FROM dhl_shipments ds WHERE ds.user_id = u.id)) = 0
                        THEN u.id END) as sin_activar
      FROM users u
      WHERE u.role = 'client'
        AND (u.advisor_id = $1 OR u.referred_by_id = $1)
    `, [advisorId]);
    const clientStats = clientsRes.rows[0];

    // Clientes activos (con paquetes en últimos 30 días)
    const activeRes = await pool.query(`
      SELECT COUNT(DISTINCT p.user_id) as active_clients
      FROM packages p
      JOIN users u ON p.user_id = u.id
      WHERE u.role = 'client'
        AND (u.advisor_id = $1 OR u.referred_by_id = $1)
        AND p.created_at >= NOW() - INTERVAL '30 days'
    `, [advisorId]);

    // Clientes dormidos (sin paquetes en 30+ días)
    const dormantRes = await pool.query(`
      SELECT COUNT(*) as dormant_clients
      FROM users u
      WHERE u.role = 'client'
        AND (u.advisor_id = $1 OR u.referred_by_id = $1)
        AND NOT EXISTS (
          SELECT 1 FROM packages p 
          WHERE p.user_id = u.id 
          AND p.created_at >= NOW() - INTERVAL '30 days'
        )
        AND u.created_at < NOW() - INTERVAL '7 days'
    `, [advisorId]);

    // Embarques en tránsito de sus clientes (packages + maritime + DHL)
    const shipmentsRes = await pool.query(`
      SELECT
        SUM(in_transit)   AS total_in_transit,
        SUM(missing_instr) AS missing_instructions
      FROM (
        -- packages (AIR, POBOX, TDI) — excluye hijos
        SELECT
          COUNT(*) FILTER (WHERE p.status::text IN ('in_transit','received_china','received','customs','ready_pickup','received_mty','received_cdmx','received_cdx')) AS in_transit,
          COUNT(*) FILTER (WHERE p.assigned_address_id IS NULL AND (p.destination_address IS NULL OR p.destination_address = 'Pendiente de asignar')
                             AND COALESCE(p.needs_instructions, TRUE) = TRUE
                             AND p.status::text NOT IN ('delivered','shipped','lost','returned_to_warehouse')) AS missing_instr
        FROM packages p
        JOIN users u ON (p.user_id = u.id OR (p.user_id IS NULL AND p.box_id IS NOT NULL AND UPPER(TRIM(p.box_id)) = UPPER(TRIM(u.box_id))))
        WHERE u.role = 'client'
          AND (u.advisor_id = $1 OR u.referred_by_id = $1)
          AND u.id != $1
          AND p.master_id IS NULL

        UNION ALL

        -- maritime_orders
        SELECT
          COUNT(*) FILTER (WHERE mo.status IN ('in_transit','received_china','received','customs','consolidated','at_port')) AS in_transit,
          COUNT(*) FILTER (WHERE mo.delivery_address_id IS NULL AND mo.status NOT IN ('delivered','shipped')) AS missing_instr
        FROM maritime_orders mo
        JOIN users u ON mo.user_id = u.id
        WHERE u.role = 'client'
          AND (u.advisor_id = $1 OR u.referred_by_id = $1)
          AND u.id != $1

        UNION ALL

        -- dhl_shipments
        SELECT
          COUNT(*) FILTER (WHERE ds.status IN ('in_transit','received_mty','ready_pickup')) AS in_transit,
          COUNT(*) FILTER (WHERE ds.delivery_address_id IS NULL AND ds.status NOT IN ('delivered','shipped')) AS missing_instr
        FROM dhl_shipments ds
        JOIN users u ON ds.user_id = u.id
        WHERE u.role = 'client'
          AND (u.advisor_id = $1 OR u.referred_by_id = $1)
          AND u.id != $1
      ) t
    `, [advisorId]);

    // Órdenes de pago activas del asesor (advisor_payment_orders + pobox_payments de clientes)
    // Mismo conteo que muestra la pantalla AdvisorPaymentOrders
    const pendingOrdersRes = await pool.query(`
      SELECT SUM(cnt) AS pending_orders FROM (
        SELECT COUNT(*) as cnt
        FROM advisor_payment_orders apo
        WHERE apo.advisor_id = $1
          AND apo.status NOT IN ('pagado','cancelado')
        UNION ALL
        SELECT COUNT(*) as cnt
        FROM pobox_payments pp
        JOIN users u ON u.id = pp.user_id
        WHERE (u.advisor_id = $1 OR u.referred_by_id = $1)
          AND pp.status NOT IN ('expired','cancelled','completed','paid')
          AND pp.id NOT IN (
            SELECT pobox_payment_id
            FROM advisor_payment_orders
            WHERE pobox_payment_id IS NOT NULL AND advisor_id = $1
          )
      ) t
    `, [advisorId]);

    // Guías sin cliente: user_id IS NULL y sin casillero asignado (box_id vacío)
    const unidentifiedRes = await pool.query(`
      SELECT COUNT(*) as total FROM packages p
      WHERE p.user_id IS NULL
        AND (p.box_id IS NULL OR p.box_id = '')
        AND (p.service_type = 'POBOX_USA' OR p.service_type = 'tdi_express' OR p.air_source = 'tdi_express' OR p.tracking_internal LIKE 'US-%')
        AND p.status::text NOT IN ('delivered', 'lost', 'returned_to_warehouse')
        AND (p.is_master = true OR p.master_id IS NULL)
    `);

    // Comisiones del mes actual
    const commissionsRes = await pool.query(`
      SELECT
        COALESCE(SUM(CASE WHEN COALESCE(p.saldo_pendiente, 0) = 0 AND COALESCE(p.monto_pagado, 0) > 0 AND p.updated_at >= date_trunc('month', NOW()) THEN COALESCE(p.assigned_cost_mxn, 0) END), 0) as month_volume_mxn,
        COUNT(CASE WHEN COALESCE(p.saldo_pendiente, 0) = 0 AND COALESCE(p.monto_pagado, 0) > 0 AND p.updated_at >= date_trunc('month', NOW()) THEN 1 END) as month_paid_count
      FROM packages p
      JOIN users u ON p.user_id = u.id
      WHERE u.role = 'client'
        AND (u.advisor_id = $1 OR u.referred_by_id = $1)
    `, [advisorId]);

    const commissionTotalRes = await pool.query(`
      SELECT COALESCE(SUM(commission_amount_mxn), 0) as month_commission_mxn
      FROM advisor_commissions
      WHERE advisor_id = $1
        AND created_at >= date_trunc('month', NOW())
    `, [advisorId]);

    // Registros mensuales (últimos 6 meses)
    const monthlyRes = await pool.query(`
      SELECT 
        to_char(u.created_at, 'YYYY-MM') as month,
        COUNT(*) as new_clients
      FROM users u
      WHERE u.role = 'client'
        AND (u.advisor_id = $1 OR u.referred_by_id = $1)
        AND u.created_at >= NOW() - INTERVAL '6 months'
      GROUP BY to_char(u.created_at, 'YYYY-MM')
      ORDER BY month
    `, [advisorId]);

    // Sub-asesores (si es asesor líder)
    const subAdvisorsRes = await pool.query(`
      SELECT COUNT(*) as sub_advisors
      FROM users WHERE team_leader_id = $1 AND role IN ('sub_advisor', 'asesor')
    `, [advisorId]);

    res.json({
      advisor: {
        id: advisor.id,
        fullName: advisor.full_name,
        email: advisor.email,
        referralCode: advisor.referral_code,
        boxId: advisor.box_id,
        role: advisor.role,
        joinedAt: advisor.created_at,
        isVerified: !!advisor.is_verified,
        verificationStatus: advisor.verification_status || 'not_started',
        privacyAccepted: !!advisor.privacy_accepted_at,
        privacyAcceptedAt: advisor.privacy_accepted_at,
        hasPrivacySignature: !!advisor.privacy_signature_url,
        profilePhotoUrl: advisor.profile_photo_url || null,
        canRecovery: !!advisor.can_recovery,
      },
      clients: {
        total: parseInt(clientStats.total_clients) || 0,
        new7d: parseInt(clientStats.new_clients_7d) || 0,
        new30d: parseInt(clientStats.new_clients_30d) || 0,
        verified: parseInt(clientStats.verified_clients) || 0,
        pendingVerification: parseInt(clientStats.pending_verification) || 0,
        sinActivar: parseInt(clientStats.sin_activar) || 0,
        active: parseInt(activeRes.rows[0]?.active_clients) || 0,
        dormant: parseInt(dormantRes.rows[0]?.dormant_clients) || 0,
      },
      shipments: {
        inTransit: parseInt(shipmentsRes.rows[0]?.total_in_transit) || 0,
        awaitingPayment: parseInt(pendingOrdersRes.rows[0]?.pending_orders) || 0,
        missingInstructions: parseInt(shipmentsRes.rows[0]?.missing_instructions) || 0,
        unidentifiedPackages: parseInt(unidentifiedRes.rows[0]?.total) || 0,
      },
      commissions: {
        monthVolumeMxn: parseFloat(commissionsRes.rows[0]?.month_volume_mxn) || 0,
        monthPaidCount: parseInt(commissionsRes.rows[0]?.month_paid_count) || 0,
        monthCommissionMxn: parseFloat(commissionTotalRes.rows[0]?.month_commission_mxn) || 0,
      },
      monthlyRegistrations: monthlyRes.rows,
      subAdvisors: parseInt(subAdvisorsRes.rows[0]?.sub_advisors) || 0,
    });
  } catch (error: any) {
    const msg = error?.message || String(error);
    console.error('Error fetching advisor dashboard:', msg);
    res.status(500).json({ error: `Error dashboard: ${msg}` });
  }
};

// ─── 2. MIS CLIENTES ───
export const getAdvisorClients = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureAdvisorColumns();
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    const { search, status, page = '1', limit = '50', subAdvisorId, onlyInTransit } = req.query as any;
    const offset = (parseInt(page) - 1) * parseInt(limit);

    // Si se pide el equipo de un sub-asesor, verificar que pertenezca al líder
    let targetId = advisorId;
    if (subAdvisorId) {
      const subCheck = await pool.query(
        `SELECT id FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2)`,
        [parseInt(subAdvisorId), advisorId]
      );
      if (subCheck.rows.length === 0) return res.status(403).json({ error: 'Sub-asesor no pertenece a tu equipo' });
      targetId = parseInt(subAdvisorId);
    } else {
      // Solo verificar onboarding cuando consulta sus propios clientes
      if (!(await ensureAdvisorOnboarded(req, res))) return;
    }

    let whereClause = `u.role = 'client' AND (u.advisor_id = $1 OR u.referred_by_id = $1) AND u.id != $1`;
    const params: any[] = [targetId];
    let paramIdx = 2;

    if (search) {
      whereClause += ` AND (u.full_name ILIKE $${paramIdx} OR u.email ILIKE $${paramIdx} OR u.box_id ILIKE $${paramIdx} OR u.phone ILIKE $${paramIdx})`;
      params.push(`%${search}%`);
      paramIdx++;
    }

    if (status === 'verified') {
      whereClause += ` AND (u.is_verified = true OR LOWER(u.verification_status) IN ('verified', 'approved'))`;
    } else if (status === 'pending') {
      whereClause += ` AND u.is_verified = false AND LOWER(u.verification_status) NOT IN ('verified', 'approved')`;
    } else if (status === 'unverified') {
      whereClause += ` AND u.is_verified = false AND LOWER(u.verification_status) NOT IN ('verified', 'approved')`;
    } else if (status === 'sin_activar') {
      // Se registró, nunca terminó de verificarse y nunca movió nada: 425 de
      // los 1,109 clientes. Ya dieron el primer paso y ahí se quedaron, y hoy
      // no aparecen en ninguna lista, así que nadie los empuja (tarea 869).
      whereClause += ` AND u.is_verified = false AND LOWER(COALESCE(u.verification_status,'')) NOT IN ('verified', 'approved')
        AND ((SELECT COUNT(*) FROM packages p WHERE p.user_id = u.id) +
             (SELECT COUNT(*) FROM maritime_orders mo WHERE mo.user_id = u.id) +
             (SELECT COUNT(*) FROM dhl_shipments ds WHERE ds.user_id = u.id)) = 0`;
    }

    if (onlyInTransit === 'true') {
      whereClause += ` AND (
        EXISTS (SELECT 1 FROM packages p WHERE p.user_id = u.id AND p.master_id IS NULL AND p.status::text IN ('in_transit','received_china','received','customs','ready_pickup','received_mty','received_cdmx','received_cdx'))
        OR EXISTS (SELECT 1 FROM maritime_orders mo WHERE mo.user_id = u.id AND mo.status NOT IN ('delivered','returned_to_warehouse','lost'))
        OR EXISTS (SELECT 1 FROM dhl_shipments ds WHERE ds.user_id = u.id AND ds.status IN ('in_transit','received_mty','ready_pickup','inspected'))
      )`;
    }

    const clientsRes = await pool.query(`
      SELECT
        u.id, u.full_name, u.email, u.phone, u.box_id,
        COALESCE(u.bloquear_envio_sin_instrucciones, FALSE) AS bloquear_envio_sin_instrucciones,
        -- Referencia SAF- para fondear la cartera del cliente. El asesor es
        -- quien le pasa el dato cuando el cliente quiere abonar, y hasta ahora
        -- tenia que pedirla a mostrador porque no la veia en ninguna pantalla.
        -- Solo la habilitada: una deshabilitada ya no recibe depositos y
        -- pasarla seria mandar dinero a un numero muerto.
        (SELECT w.reference FROM wallet_funding_references w
          WHERE w.user_id = u.id AND w.habilitada = TRUE LIMIT 1) AS referencia_saf,
        (u.is_verified = true OR LOWER(u.verification_status) IN ('verified', 'approved')) as is_verified,
        u.verification_status,
        u.created_at, u.recovery_status,
        -- Último envío (de las 3 tablas)
        GREATEST(
          (SELECT MAX(p.created_at) FROM packages p WHERE p.user_id = u.id),
          (SELECT MAX(mo.created_at) FROM maritime_orders mo WHERE mo.user_id = u.id),
          (SELECT MAX(ds.created_at) FROM dhl_shipments ds WHERE ds.user_id = u.id)
        ) as last_shipment_at,
        -- Total embarques (packages + maritime_orders + dhl_shipments)
        (
          (SELECT COUNT(*) FROM packages p WHERE p.user_id = u.id) +
          (SELECT COUNT(*) FROM maritime_orders mo WHERE mo.user_id = u.id) +
          (SELECT COUNT(*) FROM dhl_shipments ds WHERE ds.user_id = u.id)
        ) as total_packages,
        -- En tránsito (las 3 tablas)
        (
          (SELECT COUNT(*) FROM packages p WHERE p.user_id = u.id AND p.master_id IS NULL AND p.status::text IN ('in_transit', 'received_china', 'received', 'customs', 'ready_pickup', 'received_mty', 'received_cdmx', 'received_cdx')) +
          (SELECT COUNT(*) FROM maritime_orders mo WHERE mo.user_id = u.id AND mo.status NOT IN ('delivered', 'returned_to_warehouse', 'lost')) +
          (SELECT COUNT(*) FROM dhl_shipments ds WHERE ds.user_id = u.id AND ds.status IN ('in_transit', 'received_mty', 'ready_pickup', 'inspected'))
        ) as in_transit_count,
        -- Pendientes de pago (count) — solo lo REALMENTE pendiente: excluye
        -- pagadas/entregadas/canceladas (el saldo_pendiente puede quedar stale
        -- tras pagarse/entregarse y no reflejar un adeudo real).
        (
          (SELECT COUNT(*) FROM packages p WHERE p.user_id = u.id AND COALESCE(p.saldo_pendiente, 0) > 0 AND COALESCE(p.client_paid, false) = false AND COALESCE(p.payment_status, '') <> 'paid' AND p.status::text NOT IN ('delivered','cancelled','returned')) +
          (SELECT COUNT(*) FROM maritime_orders mo WHERE mo.user_id = u.id AND COALESCE(mo.saldo_pendiente, 0) > 0 AND COALESCE(mo.payment_status, '') <> 'paid' AND mo.status NOT IN ('delivered','cancelled')) +
          (SELECT COUNT(*) FROM dhl_shipments ds WHERE ds.user_id = u.id AND COALESCE(ds.costo_retenido, FALSE) = FALSE AND COALESCE(ds.saldo_pendiente, 0) > 0 AND ds.status NOT IN ('delivered','cancelled'))
        ) as pending_payment_count,
        -- Suma total pendiente de pago (MXN) — mismos filtros.
        (
          COALESCE((SELECT SUM(COALESCE(p.saldo_pendiente, 0)) FROM packages p WHERE p.user_id = u.id AND COALESCE(p.saldo_pendiente, 0) > 0 AND COALESCE(p.client_paid, false) = false AND COALESCE(p.payment_status, '') <> 'paid' AND p.status::text NOT IN ('delivered','cancelled','returned')), 0) +
          COALESCE((SELECT SUM(COALESCE(mo.saldo_pendiente, 0)) FROM maritime_orders mo WHERE mo.user_id = u.id AND COALESCE(mo.saldo_pendiente, 0) > 0 AND COALESCE(mo.payment_status, '') <> 'paid' AND mo.status NOT IN ('delivered','cancelled')), 0) +
          COALESCE((SELECT SUM(COALESCE(ds.saldo_pendiente, 0)) FROM dhl_shipments ds WHERE ds.user_id = u.id AND COALESCE(ds.costo_retenido, FALSE) = FALSE AND COALESCE(ds.saldo_pendiente, 0) > 0 AND ds.status NOT IN ('delivered','cancelled')), 0)
        ) as pending_payment_total,
        -- Sin instrucciones (excluye entregados)
        (
          (SELECT COUNT(*) FROM packages p WHERE p.user_id = u.id AND p.master_id IS NULL AND p.status::text NOT IN ('delivered','shipped') AND p.assigned_address_id IS NULL AND (p.destination_address IS NULL OR p.destination_address = 'Pendiente de asignar')) +
          (SELECT COUNT(*) FROM maritime_orders mo WHERE mo.user_id = u.id AND mo.status NOT IN ('delivered','shipped') AND mo.delivery_address_id IS NULL) +
          (SELECT COUNT(*) FROM dhl_shipments ds WHERE ds.user_id = u.id AND ds.status NOT IN ('delivered','shipped') AND ds.delivery_address_id IS NULL)
        ) as missing_instructions_count,
        -- Crédito de la línea del cliente, para que el asesor lo vea también en
        -- la app (tarea 124). Sale de user_service_credits, que es donde vive de
        -- verdad: users.used_credit es el global y casi siempre está en 0 — llegó
        -- a mostrar "$0.00 usado" de una clienta con $356,010 consumidos de su
        -- línea DHL (tarea 468).
        COALESCE((SELECT SUM(COALESCE(usc.used_credit, 0)) FROM user_service_credits usc
                   WHERE usc.user_id = u.id AND COALESCE(usc.credit_limit, 0) > 0), 0) as credito_usado,
        COALESCE((SELECT SUM(COALESCE(usc.credit_limit, 0)) FROM user_service_credits usc
                   WHERE usc.user_id = u.id AND COALESCE(usc.credit_limit, 0) > 0), 0) as credito_limite,
        EXISTS (SELECT 1 FROM user_service_credits usc
                 WHERE usc.user_id = u.id AND COALESCE(usc.credit_limit, 0) > 0
                   AND COALESCE(usc.is_blocked, false) = true) as credito_bloqueado
      FROM users u
      WHERE ${whereClause}
      ORDER BY u.created_at DESC
      LIMIT $${paramIdx} OFFSET $${paramIdx + 1}
    `, [...params, parseInt(limit), offset]);

    // Total count for pagination
    const countRes = await pool.query(
      `SELECT COUNT(*) as total FROM users u WHERE ${whereClause}`, params
    );

    // Classify each client's activity
    const clients = clientsRes.rows.map(c => {
      const daysSinceCreation = Math.floor((Date.now() - new Date(c.created_at).getTime()) / (1000 * 60 * 60 * 24));
      const daysSinceLastShipment = c.last_shipment_at 
        ? Math.floor((Date.now() - new Date(c.last_shipment_at).getTime()) / (1000 * 60 * 60 * 24))
        : null;

      let activityStatus: 'new' | 'active' | 'dormant' = 'dormant';
      if (daysSinceCreation <= 7) activityStatus = 'new';
      else if (daysSinceLastShipment !== null && daysSinceLastShipment <= 30) activityStatus = 'active';

      return {
        id: c.id,
        fullName: c.full_name,
        email: c.email,
        phone: c.phone,
        boxId: c.box_id,
        identityVerified: c.is_verified,
        verificationStatus: c.verification_status,
        createdAt: c.created_at,
        recoveryStatus: c.recovery_status,
        advisorNotes: null,
        lastShipmentAt: c.last_shipment_at,
        totalPackages: parseInt(c.total_packages) || 0,
        inTransitCount: parseInt(c.in_transit_count) || 0,
        pendingPaymentCount: parseInt(c.pending_payment_count) || 0,
        pendingPaymentTotal: parseFloat(c.pending_payment_total) || 0,
        missingInstructionsCount: parseInt(c.missing_instructions_count) || 0,
        // Tarea 1189: bloqueo de envío-sin-instrucciones (reempaque/pickup).
        bloquearEnvioSinInstrucciones: c.bloquear_envio_sin_instrucciones === true,
        // La consulta ya traía la referencia SAF y este mapeo la dejaba fuera,
        // así que el recuadro para copiarla nunca se dibujaba en la app.
        referencia_saf: c.referencia_saf || null,
        creditoUsado: parseFloat(c.credito_usado) || 0,
        creditoLimite: parseFloat(c.credito_limite) || 0,
        creditoBloqueado: c.credito_bloqueado === true,
        activityStatus,
        daysSinceLastShipment,
      };
    });

    res.json({
      clients,
      total: parseInt(countRes.rows[0]?.total) || 0,
      page: parseInt(page),
      limit: parseInt(limit),
    });
  } catch (error) {
    console.error('Error fetching advisor clients:', error);
    res.status(500).json({ error: 'Error al obtener clientes' });
  }
};

// ─── 2b. GUARDAR NOTA PRIVADA DEL ASESOR ───
export const saveAdvisorNote = async (req: Request, res: Response): Promise<any> => {
  try {
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    const { clientId } = req.params;
    const { note } = req.body;

    // Verificar que el cliente pertenece al asesor
    const check = await pool.query(
      `SELECT id FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2)`,
      [clientId, advisorId]
    );
    if (check.rows.length === 0) return res.status(403).json({ error: 'Cliente no pertenece a este asesor' });

    // advisor_notes column pending migration
    // await pool.query(`UPDATE users SET advisor_notes = $1 WHERE id = $2`, [note, clientId]);

    res.json({ success: true, message: 'Nota guardada (funcionalidad en desarrollo)' });
  } catch (error) {
    console.error('Error saving advisor note:', error);
    res.status(500).json({ error: 'Error al guardar nota' });
  }
};

// ─── 3. EMBARQUES DE MIS CLIENTES ───
// Combina packages (AIR_CHN_MX, POBOX_USA), maritime_orders (SEA_CHN_MX) y dhl_shipments (AA_DHL)
export const getAdvisorShipments = async (req: Request, res: Response): Promise<any> => {
  try {
    if (!(await ensureAdvisorOnboarded(req, res))) return;
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    const { filter, search, clientId, page = '1', limit = '50', payment, instructions, unidentified } = req.query as any;
    const offset = (parseInt(page) - 1) * parseInt(limit);

    // ── Caso especial: guías sin cliente (user_id IS NULL) ──
    if (unidentified === 'true') {
      const unidSQL = `
        SELECT
          'PKG-' || p.id::text AS uid,
          p.id, p.tracking_internal AS tracking,
          -- Guía internacional de verdad. Antes este alias apuntaba a
          -- tracking_provider, que es la guía de la paquetería de origen y ya
          -- viaja aparte como carrier_tracking.
          p.international_tracking AS international_tracking,
          -- Cajas del embarque: si es master manda el conteo real de sus hijas,
          -- porque total_boxes del master se queda viejo cuando se agrega o se
          -- quita una guía.
          CASE WHEN COALESCE(p.is_master, false)
               THEN GREATEST((SELECT COUNT(*) FROM packages c WHERE c.master_id = p.id AND c.duplicado_de IS NULL), 1)
               ELSE COALESCE(NULLIF(p.total_boxes, 0), 1)
          END::int AS boxes_count,
          p.status::text AS status,
          COALESCE(p.service_type, 'POBOX_USA') AS service_type,
          0::numeric AS monto, false AS client_paid,
          p.created_at,
          NULL::int AS client_id,
          'SIN CLIENTE' AS client_name,
          '' AS client_box_id,
          NULL AS client_phone,
          false AS has_instructions,
          COALESCE(p.is_master, false) AS is_master,
          (SELECT COUNT(*) FROM packages c WHERE c.master_id = p.id AND c.duplicado_de IS NULL)::int AS children_count,
          COALESCE(p.weight, 0) AS weight,
          COALESCE(p.pkg_length, 0) AS length_cm,
          COALESCE(p.pkg_width, 0) AS width_cm,
          COALESCE(p.pkg_height, 0) AS height_cm,
          p.description,
          p.tracking_provider AS carrier_tracking,
          -- Paquetería de origen real (USPS/UPS/FedEx…); 'carrier' suele ser 'BODEGA' (ubicación).
          COALESCE(NULLIF(p.origin_carrier, ''), NULLIF(p.national_carrier, ''), NULLIF(NULLIF(p.carrier, 'BODEGA'), ''), '') AS carrier_name
        FROM packages p
        WHERE p.user_id IS NULL
          AND (p.box_id IS NULL OR p.box_id = '')
          AND (p.service_type = 'POBOX_USA' OR p.service_type = 'tdi_express' OR p.air_source = 'tdi_express' OR p.tracking_internal LIKE 'US-%')
          AND p.status::text NOT IN ('delivered', 'lost', 'returned_to_warehouse')
          AND (p.is_master = true OR p.master_id IS NULL)
        ORDER BY p.created_at DESC
        LIMIT $1 OFFSET $2
      `;
      const countSQL = `
        SELECT COUNT(*) AS total FROM packages p
        WHERE p.user_id IS NULL
          AND (p.box_id IS NULL OR p.box_id = '')
          AND (p.service_type = 'POBOX_USA' OR p.service_type = 'tdi_express' OR p.air_source = 'tdi_express' OR p.tracking_internal LIKE 'US-%')
          AND p.status::text NOT IN ('delivered', 'lost', 'returned_to_warehouse')
          AND (p.is_master = true OR p.master_id IS NULL)
      `;
      const [dataRes, countRes] = await Promise.all([
        pool.query(unidSQL, [parseInt(limit), offset]),
        pool.query(countSQL),
      ]);
      return res.json({
        shipments: dataRes.rows.map((s: any) => ({
          uid: s.uid,
          id: s.id,
          tracking: s.tracking,
          tracking_number: s.tracking,
          status: s.status,
          service_type: s.service_type,
          description: s.description,
          goods_name: s.description,
          client_id: null,
          client_name: 'SIN CLIENTE',
          client_box_id: '',
          saldo_pendiente: 0,
          monto: 0,
          client_paid: false,
          has_instructions: false,
          is_master: s.is_master,
          children_count: s.children_count,
          weight: s.weight,
          length_cm: s.length_cm,
          width_cm: s.width_cm,
          height_cm: s.height_cm,
          carrier_tracking: s.carrier_tracking,
          carrier_name: s.carrier_name,
          international_tracking: s.international_tracking || null,
          boxes_count: s.boxes_count,
          total_boxes: s.boxes_count,
          is_unidentified: true,
        })),
        total: parseInt(countRes.rows[0]?.total) || 0,
      });
    }

    // ── Build dynamic WHERE parts (applied to each sub-query) ──
    const buildFilterSQL = (statusCol: string, saldoCol: string, _montoCol: string, missingInstrSQL: string, extraInTransit: string[] = []) => {
      const inTransitStatuses = ["'in_transit'", "'received_china'", "'received'", "'customs'", ...extraInTransit];
      if (filter === 'awaiting_payment') return ` AND COALESCE(${saldoCol}, 0) > 0`;
      if (filter === 'in_transit') return ` AND ${statusCol} IN (${inTransitStatuses.join(',')})`;
      if (filter === 'ready_pickup') return ` AND ${statusCol} = 'ready_pickup'`;
      if (filter === 'delivered') return ` AND ${statusCol} = 'delivered'`;
      if (filter === 'missing_instructions') return ` AND (${missingInstrSQL}) AND ${statusCol} NOT IN ('delivered', 'shipped')`;
      return '';
    };

    // ── UNION sub-queries ──
    // 1) packages (AIR_CHN_MX, POBOX_USA) — exclude children (master_id IS NOT NULL)
    // NOTA: para masters (POBOX_USA repack/consolidados) `p.status` puede quedar
    // stale porque los cambios de estado de las guías hijas no propagan hacia
    // arriba. Aquí calculamos el estado efectivo tomando la hija MENOS avanzada
    // (regla conservadora: la master no llega a "shipped/delivered" hasta que
    // todas sus hijas lo estén). Si el paquete no es master, o no tiene hijas,
    // se usa su propio status.
    const pkgSelect = `
      SELECT 
        'PKG-' || p.id::text as uid,
        p.id,
        -- Aéreo China: mostrar la guía AIR completa (child_no) en vez del código
        -- interno corto (CN-...). Para el resto, el tracking_internal normal.
        CASE WHEN p.child_no IS NOT NULL AND UPPER(p.child_no) LIKE 'AIR%' THEN p.child_no ELSE p.tracking_internal END as tracking,
        COALESCE(p.tracking_provider, p.international_tracking) as international_tracking, p.child_no,
        COALESCE(
          CASE WHEN COALESCE(p.is_master, false) THEN (
            SELECT c.status::text
              FROM packages c
             WHERE c.master_id = p.id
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
             LIMIT 1
          ) END,
          p.status::text
        ) as status, p.service_type,
        CASE
          -- REPACK: se cobra el master consolidado (pobox_venta_usd × TC).
          -- pobox_service_cost del master puede venir stale, por eso NO se usa
          -- primero; assigned_cost_mxn / saldo_pendiente (que ya son el precio
          -- consolidado) sirven de respaldo.
          WHEN p.service_type = 'POBOX_USA' AND UPPER(COALESCE(p.tracking_internal, '')) LIKE 'US-REPACK-%' THEN
            COALESCE(
              NULLIF(p.pobox_venta_usd * p.registered_exchange_rate, 0),
              NULLIF(p.assigned_cost_mxn, 0),
              NULLIF(p.saldo_pendiente, 0),
              NULLIF(p.pobox_service_cost, 0),
              0
            )
          WHEN p.service_type = 'POBOX_USA' THEN
            COALESCE(NULLIF(p.pobox_service_cost, 0), NULLIF(p.assigned_cost_mxn, 0), NULLIF(p.saldo_pendiente, 0), 0)
          WHEN UPPER(p.service_type::text) IN ('AIR_CHN_MX', 'TDI_EXPRESS', 'TDI_AEREO') THEN
            -- Aéreo/TDI: el precio AUTORITATIVO es air_sale_price (USD) × TC,
            -- IGUAL que totalCanonicoDeOrden y el rastreo de Cajito (tarea 1272).
            -- assigned_cost_mxn NO va primero: en estas guías se queda stale (un
            -- $400 de un flete que en aéreo ya va dentro) y la Nueva Orden del
            -- asesor mostraba $400 en una guía de $350 USD. La última milla ya va
            -- en el aéreo, así que no se suma flete aparte. Solo se cae a
            -- assigned_cost_mxn si no hay air_sale_price (p. ej. maestro sin sumar).
            COALESCE(
              NULLIF(p.air_sale_price, 0) * COALESCE(NULLIF(p.registered_exchange_rate, 0),
                (SELECT tipo_cambio_final FROM exchange_rate_config WHERE servicio = 'tdi' AND estado = true LIMIT 1), 1),
              NULLIF(p.assigned_cost_mxn, 0),
              NULLIF(p.saldo_pendiente, 0),
              0)
          ELSE
            COALESCE(
              NULLIF(p.assigned_cost_mxn, 0),
              NULLIF(p.saldo_pendiente, 0),
              NULLIF(p.pobox_service_cost, 0),
              NULLIF(p.air_sale_price, 0) * COALESCE(NULLIF(p.registered_exchange_rate, 0),
                (SELECT tipo_cambio_final FROM exchange_rate_config WHERE servicio = 'tdi' AND estado = true LIMIT 1), 1),
              NULLIF(p.pobox_venta_usd, 0),
              0)
        END as monto,
        CASE WHEN p.client_paid = TRUE OR p.payment_status = 'paid' OR (COALESCE(NULLIF(p.saldo_pendiente, 0), NULLIF(p.pobox_service_cost, 0), NULLIF(p.air_sale_price, 0), NULLIF(p.pobox_venta_usd, 0), 0) = 0 AND COALESCE(p.monto_pagado, 0) > 0) THEN true ELSE false END as client_paid,
        p.updated_at as paid_at,
        p.created_at,
        u.id as client_id, u.full_name as client_name, u.box_id as client_box_id, u.phone as client_phone,
        CASE WHEN p.assigned_address_id IS NOT NULL OR (p.destination_address IS NOT NULL AND p.destination_address != 'Pendiente de asignar') OR p.needs_instructions = FALSE THEN true ELSE false END as has_instructions,
        (COALESCE(p.is_master, false) OR (SELECT COUNT(*) FROM packages c WHERE c.master_id = p.id AND c.duplicado_de IS NULL) > 0) as is_master,
        (SELECT COUNT(*) FROM packages c WHERE c.master_id = p.id AND c.duplicado_de IS NULL)::int as children_count,
        COALESCE(p.has_gex, false) as has_gex,
        COALESCE(p.gex_total_cost, 0) as gex_cost,
        COALESCE(p.weight, 0) as weight,
        COALESCE(p.pkg_length, 0) as length_cm,
        COALESCE(p.pkg_width, 0) as width_cm,
        COALESCE(p.pkg_height, 0) as height_cm,
        p.description as description,
        (SELECT cso.name FROM addresses addr JOIN carrier_service_options cso ON cso.carrier_key =
          CASE p.service_type::text
            WHEN 'AIR_CHN_MX' THEN addr.carrier_config->>'china_air'
            WHEN 'POBOX_USA'   THEN addr.carrier_config->>'usa_pobox'
            WHEN 'TDI_EXPRESS' THEN addr.carrier_config->>'tdi_express'
            WHEN 'AA_DHL'      THEN addr.carrier_config->>'aa_dhl'
            ELSE NULL END
         WHERE addr.id = p.assigned_address_id LIMIT 1) as delivery_carrier_name,
        (SELECT cso.icon FROM addresses addr JOIN carrier_service_options cso ON cso.carrier_key =
          CASE p.service_type::text
            WHEN 'AIR_CHN_MX' THEN addr.carrier_config->>'china_air'
            WHEN 'POBOX_USA'   THEN addr.carrier_config->>'usa_pobox'
            WHEN 'TDI_EXPRESS' THEN addr.carrier_config->>'tdi_express'
            WHEN 'AA_DHL'      THEN addr.carrier_config->>'aa_dhl'
            ELSE NULL END
         WHERE addr.id = p.assigned_address_id LIMIT 1) as delivery_carrier_icon,
        (SELECT addr.alias FROM addresses addr WHERE addr.id = p.assigned_address_id LIMIT 1) as delivery_address_name,
        (SELECT addr.city || ', ' || addr.state FROM addresses addr WHERE addr.id = p.assigned_address_id LIMIT 1) as delivery_address_city,
        (SELECT addr.recipient_name FROM addresses addr WHERE addr.id = p.assigned_address_id LIMIT 1) as delivery_address_recipient,
        (CASE WHEN COALESCE(p.is_master, false)
              THEN (SELECT array_agg(c.tracking_internal ORDER BY c.id) FROM packages c WHERE c.master_id = p.id AND c.duplicado_de IS NULL)
              ELSE NULL END)::text[] as child_trackings,
        COALESCE(
          (SELECT COALESCE(apo.payment_reference, apo.folio) FROM advisor_payment_orders apo
           LEFT JOIN pobox_payments pp2 ON pp2.id = apo.pobox_payment_id
           WHERE apo.status NOT IN ('cancelado','pagado')
             AND (apo.pobox_payment_id IS NULL OR pp2.status NOT IN ('cancelled','expired'))
             AND apo.package_uids ? ('PKG-' || p.id::text) LIMIT 1),
          (SELECT pp.payment_reference FROM pobox_payments pp
           WHERE pp.status NOT IN ('cancelled','expired','paid','completed')
             AND pp.package_ids @> jsonb_build_array(p.id)
          -- La orden tiene que ser DEL MISMO CLIENTE que la guia. Los ids de
          -- package_ids no dicen de que tabla son y el mismo numero existe en
          -- packages, dhl_shipments y maritime_orders, asi que sin este filtro
          -- una guia salia "en orden de pago" por la orden de otro cliente y el
          -- asesor no la podia cobrar (tarea 1036).
             AND pp.user_id = p.user_id LIMIT 1)
        ) AS in_payment_order_ref,
        COALESCE(p.national_label_url, '') as national_label_url,
        COALESCE(p.national_shipping_cost, 0) as national_shipping_cost,
        0::int as boxes_count,
        -- Dias que la guia lleva sin moverse. El panel metia en "en transito"
        -- guias que no se mueven desde hace meses, asi que el numero no decia
        -- nada: 5,798 de las 9,804 no entregadas llevan mas de 60 dias en el
        -- mismo estado. La definicion vive en guiasSinMovimiento.ts (tarea 1037).
        ${sqlDiasSinMovimiento('p')} as dias_sin_movimiento,
        -- El importe de la guia, cuando sale del saldo pendiente.
        --
        -- El saldo ES base + cargos − descuentos, asi que cuando el importe
        -- sale de ahi ya trae los ajustes dentro. La pantalla armaba el total
        -- de la orden sumando importe MAS cargos, y entonces cada ajuste se
        -- cobraba dos veces: una orden de diez guias pedia $86,841.51 cuando
        -- le tocaban $78,874.73 (tarea 1096). Con esto la pantalla sabe
        -- cuando NO debe volver a sumarlos.
        (COALESCE(p.assigned_cost_mxn, 0) = 0
         AND COALESCE(p.pobox_service_cost, 0) = 0
         AND COALESCE(p.pobox_venta_usd, 0) * COALESCE(p.registered_exchange_rate, 0) = 0
         AND COALESCE(p.saldo_pendiente, 0) <> 0) as monto_es_saldo
      FROM packages p
      JOIN users u ON (
        p.user_id = u.id
        OR (p.user_id IS NULL AND p.box_id IS NOT NULL AND UPPER(TRIM(p.box_id)) = UPPER(TRIM(u.box_id)))
      )
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1) AND u.role = 'client' AND p.master_id IS NULL
        -- Dedup marítimo: si un embarque china_sea (legacy en packages) ya existe
        -- como orden marítima canónica (maritime_orders), se oculta aquí para no
        -- duplicar la fila (se muestra la versión Marítimo con "cajas").
        AND NOT (
          p.service_type::text = 'china_sea'
          AND EXISTS (SELECT 1 FROM maritime_orders mo2 WHERE mo2.ordersn = p.tracking_internal)
        )
    `;

    // 2) maritime_orders (SEA_CHN_MX)
    const marSelect = `
      SELECT 
        'MAR-' || mo.id::text as uid,
        mo.id, mo.ordersn as tracking, mo.ship_number as international_tracking, mo.bl_number as child_no,
        mo.status, 'SEA_CHN_MX' as service_type,
        COALESCE(NULLIF(mo.assigned_cost_mxn,0), NULLIF(mo.saldo_pendiente,0), 0) as monto,
        CASE WHEN COALESCE(mo.saldo_pendiente, 0) = 0 AND COALESCE(mo.monto_pagado, 0) > 0 THEN true ELSE false END as client_paid,
        mo.paid_at as paid_at,
        mo.created_at,
        u.id as client_id, u.full_name as client_name, u.box_id as client_box_id, u.phone as client_phone,
        CASE WHEN mo.delivery_address_id IS NOT NULL THEN true ELSE false END as has_instructions,
        false as is_master,
        0 as children_count,
        COALESCE(mo.has_gex, false) as has_gex,
        COALESCE(mo.gex_total_cost, 0) as gex_cost,
        COALESCE(mo.weight, 0) as weight,
        0 as length_cm,
        0 as width_cm,
        0 as height_cm,
        mo.goods_name as description,
        (SELECT cso.name FROM addresses addr JOIN carrier_service_options cso ON cso.carrier_key = addr.carrier_config->>'china_sea'
         WHERE addr.id = mo.delivery_address_id LIMIT 1) as delivery_carrier_name,
        (SELECT cso.icon FROM addresses addr JOIN carrier_service_options cso ON cso.carrier_key = addr.carrier_config->>'china_sea'
         WHERE addr.id = mo.delivery_address_id LIMIT 1) as delivery_carrier_icon,
        (SELECT addr.alias FROM addresses addr WHERE addr.id = mo.delivery_address_id LIMIT 1) as delivery_address_name,
        (SELECT addr.city || ', ' || addr.state FROM addresses addr WHERE addr.id = mo.delivery_address_id LIMIT 1) as delivery_address_city,
        (SELECT addr.recipient_name FROM addresses addr WHERE addr.id = mo.delivery_address_id LIMIT 1) as delivery_address_recipient,
        NULL::text[] as child_trackings,
        COALESCE(
          (SELECT COALESCE(apo.payment_reference, apo.folio) FROM advisor_payment_orders apo
           LEFT JOIN pobox_payments pp2 ON pp2.id = apo.pobox_payment_id
           WHERE apo.status NOT IN ('cancelado','pagado')
             AND (apo.pobox_payment_id IS NULL OR pp2.status NOT IN ('cancelled','expired'))
             AND apo.package_uids ? ('MAR-' || mo.id::text) LIMIT 1),
          (SELECT pp.payment_reference FROM pobox_payments pp
           WHERE pp.status NOT IN ('cancelled','expired','paid','completed')
             AND pp.package_ids @> jsonb_build_array(mo.id)
             AND pp.user_id = mo.user_id LIMIT 1)
        ) AS in_payment_order_ref,
        COALESCE(mo.national_label_url, '') as national_label_url,
        0::numeric as national_shipping_cost,
        COALESCE(NULLIF(mo.summary_boxes,0), NULLIF(mo.received_boxes,0), NULLIF(mo.goods_num,0), 1)::int as boxes_count,
        -- Maritimo lleva su propio historial (container_status_history) y no se
        -- mide con la misma regla; NULL deja estas filas fuera del filtro sin
        -- tener que enumerarlas.
        NULL::int as dias_sin_movimiento,
        (COALESCE(mo.assigned_cost_mxn, 0) = 0 AND COALESCE(mo.saldo_pendiente, 0) <> 0) as monto_es_saldo
      FROM maritime_orders mo
      JOIN users u ON mo.user_id = u.id
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1) AND u.role = 'client'
    `;

    // 3) dhl_shipments (AA_DHL)
    // Group JJD child guides by their 10-digit master (secondary_tracking).
    // Multiple JJDs sharing the same secondary_tracking become one master row.
    const dhlSelect = `
      SELECT
        -- El uid señala la caja sobre la que se generará la orden de pago. Si el
        -- envío está pagado a medias tiene que apuntar a una caja PENDIENTE; si
        -- apunta a la ya pagada, no hay forma de cobrar el resto.
        'DHL-' || COALESCE(MIN(ds.id) FILTER (WHERE ds.paid_at IS NULL), MIN(ds.id))::text as uid,
        MIN(ds.id) as id,
        CASE WHEN COUNT(*) > 1 THEN NULL
             ELSE MIN(ds.inbound_tracking) END as tracking,
        CASE WHEN MIN(ds.inbound_tracking) LIKE 'JJD%'
             THEN COALESCE(MIN(NULLIF(ds.secondary_tracking, '')), MIN(ds.inbound_tracking))
             ELSE NULL END as international_tracking,
        NULL::text as child_no,
        (array_agg(ds.status ORDER BY ds.id DESC))[1] as status,
        'AA_DHL' as service_type,
        -- Si el envío ya tiene cajas pagadas, el monto a cobrar es solo el de las
        -- PENDIENTES; sumarlas todas volvía a cobrar lo ya liquidado.
        SUM(CASE WHEN ds.paid_at IS NOT NULL AND EXISTS (
                      SELECT 1 FROM dhl_shipments dp
                       WHERE dp.secondary_tracking = ds.secondary_tracking
                         AND dp.user_id IS NOT DISTINCT FROM ds.user_id
                         AND dp.paid_at IS NULL)
                 THEN 0
            -- Fórmula canónica (ver dhlCosting.ts). Antes hacía
            -- import_cost_mxn + import_tax_mxn + national, y como el impuesto
            -- YA vive dentro de import_cost_mxn, lo cobraba dos veces: la
            -- instrucción decía $5,712.65 donde eran $4,785.75 (TKT-2026-2399).
            -- Tampoco se parte de total_cost_mxn: esa columna a veces trae la
            -- paquetería y a veces no, así que no sirve para decidir un cobro.
            ELSE COALESCE(NULLIF(${cobroDhlSql('ds')}, 0), ds.saldo_pendiente, 0)
            + CASE WHEN ds.has_gex THEN COALESCE((SELECT w.total_cost_mxn FROM warranties w WHERE w.gex_folio = ds.gex_folio LIMIT 1), 0) ELSE 0 END END
            ) as monto,
        -- Pagado solo si TODAS las cajas lo están. MIN() ignora los NULL, así que
        -- con una sola caja pagada el envío entero se mostraba como pagado: la
        -- guía 9473629550 (2 cajas, una pagada) aparecía saldada por $8,547
        -- habiéndose cobrado $4,273.50 (TKT-2026-2275).
        BOOL_AND(ds.paid_at IS NOT NULL) as client_paid,
        MIN(ds.paid_at) as paid_at,
        MIN(ds.created_at) as created_at,
        u.id as client_id, u.full_name as client_name, u.box_id as client_box_id, u.phone as client_phone,
        BOOL_AND(ds.delivery_address_id IS NOT NULL) as has_instructions,
        CASE WHEN COUNT(*) > 1 THEN true ELSE false END as is_master,
        COUNT(*)::int as children_count,
        BOOL_OR(COALESCE(ds.has_gex, false)) as has_gex,
        COALESCE(SUM(CASE WHEN ds.has_gex THEN (SELECT w.total_cost_mxn FROM warranties w WHERE w.gex_folio = ds.gex_folio LIMIT 1) ELSE 0 END), 0) as gex_cost,
        SUM(COALESCE(ds.weight_kg, 0)) as weight,
        MAX(COALESCE(ds.length_cm, 0)) as length_cm,
        MAX(COALESCE(ds.width_cm, 0)) as width_cm,
        MAX(COALESCE(ds.height_cm, 0)) as height_cm,
        (array_agg(ds.description ORDER BY ds.id DESC))[1] as description,
        -- Paquetería nacional REAL usada (ds.national_carrier). Si no está seteada,
        -- se cae a la configurada en la dirección (address.carrier_config->>'dhl').
        -- Antes usábamos solo la del address y por eso el panel decía "Estafeta"
        -- aunque la guía ya se hubiera generado con Paquete Express.
        (SELECT cso.name FROM carrier_service_options cso
          WHERE cso.carrier_key = COALESCE(
            MAX(ds.national_carrier),
            (SELECT addr.carrier_config->>'dhl' FROM addresses addr WHERE addr.id = MIN(ds.delivery_address_id))
          )
          LIMIT 1) as delivery_carrier_name,
        (SELECT cso.icon FROM carrier_service_options cso
          WHERE cso.carrier_key = COALESCE(
            MAX(ds.national_carrier),
            (SELECT addr.carrier_config->>'dhl' FROM addresses addr WHERE addr.id = MIN(ds.delivery_address_id))
          )
          LIMIT 1) as delivery_carrier_icon,
        (SELECT addr.alias FROM addresses addr WHERE addr.id = MIN(ds.delivery_address_id) LIMIT 1) as delivery_address_name,
        (SELECT addr.city || ', ' || addr.state FROM addresses addr WHERE addr.id = MIN(ds.delivery_address_id) LIMIT 1) as delivery_address_city,
        (SELECT addr.recipient_name FROM addresses addr WHERE addr.id = MIN(ds.delivery_address_id) LIMIT 1) as delivery_address_recipient,
        array_agg(ds.inbound_tracking ORDER BY ds.id)::text[] as child_trackings,
        COALESCE(
          (SELECT COALESCE(apo.payment_reference, apo.folio) FROM advisor_payment_orders apo
           LEFT JOIN pobox_payments pp2 ON pp2.id = apo.pobox_payment_id
           WHERE apo.status NOT IN ('cancelado','pagado')
             AND (apo.pobox_payment_id IS NULL OR pp2.status NOT IN ('cancelled','expired'))
             AND apo.package_uids ? ('DHL-' || MIN(ds.id)::text) LIMIT 1),
          (SELECT pp.payment_reference FROM pobox_payments pp
           WHERE pp.status NOT IN ('cancelled','expired','paid','completed')
             AND pp.package_ids @> jsonb_build_array(MIN(ds.id))
             AND pp.user_id = u.id LIMIT 1)
        ) AS in_payment_order_ref,
        COALESCE(MAX(ds.national_label_url), '') as national_label_url,
        -- Costo real de la paquetería nacional (suma de cajas del master).
        -- Antes estaba hardcodeado a 0 y por eso la columna "Flete Nac." salía "—".
        COALESCE(SUM(COALESCE(ds.national_cost_mxn, 0)), 0)::numeric as national_shipping_cost,
        0::int as boxes_count,
        -- DHL tampoco escribe en package_history.
        NULL::int as dias_sin_movimiento,
        false as monto_es_saldo
      FROM dhl_shipments ds
      JOIN users u ON ds.user_id = u.id
      -- Guía con proceso especial y costo retenido: tampoco la ve el asesor,
      -- porque cotizaría sobre un número que no es el real (tarea 573).
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1) AND u.role = 'client'
        AND COALESCE(ds.costo_retenido, FALSE) = FALSE
    `;
    // GROUP BY master tracking key — appended after dhlWhere so filters apply before grouping
    const dhlGroupBy = `
      GROUP BY
        CASE WHEN ds.inbound_tracking LIKE 'JJD%'
             THEN COALESCE(NULLIF(ds.secondary_tracking, ''), ds.inbound_tracking)
             ELSE ds.inbound_tracking END,
        u.id, u.full_name, u.box_id, u.phone
    `;

    // Dynamic filters per sub-query.
    // received_cdmx = recibido en sucursal CDMX (como received_mty en MTY): sigue
    // "en tránsito" hasta entregarse. Sin él, las guías recibidas en CDMX no
    // aparecían (p.ej. en el modal "Nueva Orden CTZ" del asesor).
    // OJO: 'received_cdx' NO es un valor válido del enum package_status (el válido
    // es 'received_cdmx'); incluirlo hacía que la consulta reventara con
    // "invalid input value for enum package_status" y el modal saliera VACÍO.
    const extraAllTransit = ["'received_mty'", "'received_cdmx'", "'ready_pickup'"];
    let pkgWhere = buildFilterSQL('p.status', 'p.saldo_pendiente', 'p.monto_pagado', "p.assigned_address_id IS NULL AND (p.destination_address IS NULL OR p.destination_address = 'Pendiente de asignar')", extraAllTransit);
    // Marítimo: para in_transit mostrar TODO lo que no esté entregado — evita tener que enumerar
    // cada posible status (consolidated, at_port, shipped, dispatched, processing, received_mty…)
    let marWhere = filter === 'in_transit'
      ? ` AND mo.status NOT IN ('delivered')`
      : buildFilterSQL('mo.status', 'mo.saldo_pendiente', 'mo.monto_pagado', 'mo.delivery_address_id IS NULL', extraAllTransit);
    let dhlWhere = buildFilterSQL('ds.status', 'ds.saldo_pendiente', 'ds.monto_pagado', 'ds.delivery_address_id IS NULL', extraAllTransit);

    // Client filter
    const params: any[] = [advisorId];
    let paramIdx = 2;

    if (clientId) {
      pkgWhere += ` AND u.id = $${paramIdx}`;
      marWhere += ` AND mo.user_id = $${paramIdx}`;
      dhlWhere += ` AND ds.user_id = $${paramIdx}`;
      params.push(parseInt(clientId));
      paramIdx++;
    }

    // Search filter
    if (search) {
      const searchParam = `$${paramIdx}`;
      pkgWhere += ` AND (p.tracking_internal ILIKE ${searchParam} OR p.international_tracking ILIKE ${searchParam} OR u.full_name ILIKE ${searchParam} OR u.box_id ILIKE ${searchParam})`;
      marWhere += ` AND (mo.ordersn ILIKE ${searchParam} OR mo.ship_number ILIKE ${searchParam} OR u.full_name ILIKE ${searchParam} OR u.box_id ILIKE ${searchParam})`;
      dhlWhere += ` AND (ds.inbound_tracking ILIKE ${searchParam} OR ds.secondary_tracking ILIKE ${searchParam} OR ds.national_tracking ILIKE ${searchParam} OR u.full_name ILIKE ${searchParam} OR u.box_id ILIKE ${searchParam})`;
      params.push(`%${search}%`);
      paramIdx++;
    }

    // Service type filter (optional)
    const { serviceType } = req.query as any;
    let unionParts: string[] = [];
    if (!serviceType || serviceType === 'all') {
      unionParts = [
        `${pkgSelect} ${pkgWhere}`,
        `${marSelect} ${marWhere}`,
        `${dhlSelect} ${dhlWhere} ${dhlGroupBy}`,
      ];
    } else if (serviceType === 'SEA_CHN_MX') {
      unionParts = [`${marSelect} ${marWhere}`];
    } else if (serviceType === 'AA_DHL') {
      unionParts = [`${dhlSelect} ${dhlWhere} ${dhlGroupBy}`];
    } else if (serviceType === 'TDI_EXPRESS') {
      // TDI packages: service_type stored lowercase, also identified by air_source.
      // Solo masters/standalone (NO hijas): la master agrupa sus guías y muestra
      // "N guías" (las hijas se ven al expandir). Se mantiene master_id IS NULL de
      // pkgSelect para no listar TDX-...-001/-002/-003 junto a su master.
      pkgWhere += ` AND (LOWER(p.service_type) = 'tdi_express' OR p.air_source = 'tdi_express')`;
      unionParts = [`${pkgSelect} ${pkgWhere}`];
    } else {
      // AIR_CHN_MX, POBOX_USA, etc.
      pkgWhere += ` AND p.service_type = $${paramIdx}`;
      params.push(serviceType);
      paramIdx++;
      unionParts = [`${pkgSelect} ${pkgWhere}`];
    }

    const unionQuery = unionParts.join(' UNION ALL ');

    // Outer filters on computed columns (client_paid, has_instructions, client_box_id)
    const outerConditions: string[] = [];
    // in_transit: no filtrar por client_paid — un paquete puede estar en tránsito y ya pagado
    if (payment === 'paid')    outerConditions.push('client_paid = true');
    if (payment === 'pending') outerConditions.push('client_paid = false AND monto > 0');
    if (instructions === 'yes') outerConditions.push('has_instructions = true');
    if (instructions === 'no')  outerConditions.push("has_instructions = false AND status NOT IN ('delivered', 'shipped')");
    if (unidentified === 'true') outerConditions.push("(client_box_id IS NULL OR client_box_id = '') AND status != 'delivered'");
    // Guias estancadas: sin movimiento real desde hace mas de DIAS_SIN_MOVIMIENTO
    // dias y sin cerrar. Es un filtro NUEVO: no le quita nada a "en transito",
    // solo permite verlas aparte en vez de revueltas con las que si avanzan.
    if (filter === 'sin_movimiento') outerConditions.push(sqlSinMovimientoCombinado());
    const outerWhere = outerConditions.length > 0 ? `WHERE ${outerConditions.join(' AND ')}` : '';

    // Main data query with pagination
    const dataSQL = `
      SELECT * FROM (${unionQuery}) combined
      ${outerWhere}
      ORDER BY created_at DESC
      LIMIT $${paramIdx} OFFSET $${paramIdx + 1}
    `;
    const shipmentsRes = await pool.query(dataSQL, [...params, parseInt(limit), offset]);

    // Count query
    const countSQL = `SELECT COUNT(*) as total FROM (SELECT * FROM (${unionQuery}) combined ${outerWhere}) filtered`;
    const countRes = await pool.query(countSQL, params);

    // ── Summary stats (always across ALL types, no filter applied) ──
    const statsSQL = `
      SELECT 
        COUNT(*) as total,
        COUNT(CASE WHEN status IN ('in_transit','received_china','received','customs','received_mty','consolidated','at_port','shipped') AND client_paid = false THEN 1 END) as in_transit,
        COUNT(CASE WHEN COALESCE(monto, 0) > 0 AND client_paid = false THEN 1 END) as awaiting_payment,
        COUNT(CASE WHEN has_instructions = false AND status NOT IN ('delivered', 'shipped') THEN 1 END) as missing_instructions,
        COUNT(CASE WHEN status = 'ready_pickup' THEN 1 END) as ready_pickup,
        COUNT(CASE WHEN status = 'delivered' THEN 1 END) as delivered,
        COUNT(CASE WHEN ${sqlSinMovimientoCombinado()} THEN 1 END) as sin_movimiento
      FROM (
        ${pkgSelect}
        UNION ALL
        ${marSelect}
        UNION ALL
        ${dhlSelect} ${dhlGroupBy}
      ) all_shipments
    `;
    const statsRes = await pool.query(statsSQL, [advisorId]);

    // Cargos extra (guias_ajustes_financieros): por guia_id (master/guía) y por
    // guia_tracking de las hijas (repack/consolidación). cargo_extra suma, descuento resta.
    // Los cargos en USD se convierten a MXN con el TC del servicio TDI
    // (único servicio que registra cargos en USD por ahora).
    let tcUsdToMxn = 1;
    try {
      const tcRes = await pool.query(`
        SELECT COALESCE(tipo_cambio_manual, ultimo_tc_api, 17.77) + COALESCE(sobreprecio, 0) AS tc
        FROM exchange_rate_config WHERE servicio = 'tdi' AND estado = TRUE LIMIT 1
      `);
      if (tcRes.rows.length > 0) tcUsdToMxn = Number(tcRes.rows[0].tc) || 1;
    } catch { /* fallback 1 */ }

    // 🚚 Tarifa de entrega local del catalogo, por paqueteria.
    //
    // La pantalla arma el total de la nota y necesita poder aplicar el umbral
    // "gratis desde N" con las cajas de ESA cotizacion, no con el flete que la
    // guia trae escrito de cuando se le asignaron las instrucciones (1073).
    const tarifaLocalPorCarrier = new Map<string, { porCaja: number; gratisDesde: number }>();
    try {
      const tl = await pool.query(
        `SELECT REPLACE(REPLACE(LOWER(carrier_key), '_', ''), ' ', '') AS clave,
                price_per_package::numeric AS por_caja, free_from_qty::int AS gratis_desde
           FROM carrier_service_options
          WHERE is_active = TRUE AND COALESCE(allows_collect, false) = false
            AND price_per_package IS NOT NULL`);
      for (const t of tl.rows) {
        tarifaLocalPorCarrier.set(String(t.clave), {
          porCaja: Number(t.por_caja) || 0,
          gratisDesde: Number(t.gratis_desde) || 0,
        });
      }
    } catch (e: any) {
      console.warn('[tarifa local] no se pudo leer el catalogo:', e?.message);
    }
    const tarifaLocalDe = (carrier: any) => tarifaLocalPorCarrier.get(
      String(carrier || '').toLowerCase().replace(/[_\s-]+/g, ''));
    // Que paqueteria nacional trae cada guia: el renglon del listado no la
    // lleva, asi que se pregunta aparte con los ids que ya se tienen.
    const tarifaLocalPorGuia = new Map<number, { porCaja: number; gratisDesde: number }>();

    const extraChargesByShipment: Record<string, number> = {};
    const extraChargesDescByShipment: Record<string, string> = {};
    try {
      const shipIds = shipmentsRes.rows.map((s: any) => Number(s.id)).filter((n: number) => Number.isFinite(n));
      if (shipIds.length > 0 && tarifaLocalPorCarrier.size > 0) {
        try {
          const cr = await pool.query(
            `SELECT id, COALESCE(NULLIF(national_carrier, ''), '') AS carrier
               FROM packages WHERE id = ANY($1::int[]) AND COALESCE(is_collect, false) = false`,
            [shipIds]);
          for (const f of cr.rows) {
            const t = tarifaLocalDe(f.carrier);
            if (t) tarifaLocalPorGuia.set(Number(f.id), t);
          }
        } catch (e: any) {
          console.warn('[tarifa local] no se pudo resolver por guia:', e?.message);
        }
      }
      // Conjunto de trackings PROPIOS de cada guía. Incluye el tracking principal,
      // el internacional (para DHL = secondary_tracking, que es donde se registra el
      // ajuste) y las hijas. Antes solo se usaban las hijas + guia_id; como los
      // ajustes DHL traen guia_id=0 y viven bajo secondary_tracking (no en las
      // hijas, que son los JJD inbound), quedaban en 0 y el total no sumaba el
      // cargo/descuento.
      const trkSetByShip: Record<string, Set<string>> = {};
      const allTrks = new Set<string>();
      for (const s of shipmentsRes.rows) {
        const set = new Set<string>();
        for (const t of [s.tracking, s.international_tracking]) if (t) set.add(String(t));
        if (Array.isArray(s.child_trackings)) for (const t of s.child_trackings) if (t) set.add(String(t));
        trkSetByShip[String(s.id)] = set;
        for (const t of set) allTrks.add(t);
      }
      const trkArr = Array.from(allTrks);
      if (shipIds.length > 0 || trkArr.length > 0) {
        const chRes = await pool.query(
          `SELECT guia_id, guia_tracking, tipo, monto, moneda, concepto FROM guias_ajustes_financieros
           WHERE activo = true AND (guia_id = ANY($1::int[]) OR guia_tracking = ANY($2::text[]))`,
          [shipIds, trkArr]
        );
        const ajustes = chRes.rows.map((r: any) => {
          // Convertir USD a MXN usando el TC de TDI. MXN o null se queda igual.
          const monedaUp = String(r.moneda || 'MXN').toUpperCase();
          const montoMxn = monedaUp === 'USD'
            ? (Number(r.monto) || 0) * tcUsdToMxn
            : (Number(r.monto) || 0);
          return {
            guia_id: r.guia_id != null ? Number(r.guia_id) : null,
            guia_tracking: r.guia_tracking != null ? String(r.guia_tracking) : null,
            m: (r.tipo === 'descuento' ? -1 : 1) * montoMxn,
            concepto: r.concepto || null,
          };
        });
        for (const s of shipmentsRes.rows) {
          const sid = String(s.id);
          const set = trkSetByShip[sid] || new Set<string>();
          let total = 0;
          const descs: string[] = [];
          for (const a of ajustes) {
            // Cada ajuste cuenta UNA sola vez por guía (guia_id O guia_tracking),
            // evitando doble conteo si coinciden ambos.
            const match = (a.guia_id != null && a.guia_id === Number(s.id))
              || (a.guia_tracking != null && set.has(a.guia_tracking));
            if (match) { total += a.m; if (a.concepto) descs.push(a.concepto); }
          }
          extraChargesByShipment[sid] = total;
          extraChargesDescByShipment[sid] = [...new Set(descs)].join(', ');
        }
      }
    } catch (e) {
      console.error('[getAdvisorShipments] extra charges enrichment error:', e);
    }

    res.json({
      shipments: shipmentsRes.rows.map(s => ({
        id: s.id,
        uid: s.uid,
        tracking: s.tracking,
        internationalTracking: s.international_tracking,
        childNo: s.child_no,
        status: s.status,
        serviceType: s.service_type,
        amount: parseFloat(s.monto) || 0,
        clientPaid: s.client_paid,
        paidAt: s.paid_at,
        hasInstructions: s.has_instructions,
        isMaster: s.is_master,
        childrenCount: parseInt(s.children_count) || 0,
        boxesCount: parseInt(s.boxes_count) || 0,
        hasGex: s.has_gex,
        gexCost: parseFloat(s.gex_cost) || 0,
        createdAt: s.created_at,
        clientId: s.client_id,
        clientName: s.client_name,
        clientBoxId: s.client_box_id,
        clientPhone: s.client_phone,
        weight: parseFloat(s.weight) || 0,
        lengthCm: parseFloat(s.length_cm) || 0,
        widthCm: parseFloat(s.width_cm) || 0,
        heightCm: parseFloat(s.height_cm) || 0,
        description: s.description || '',
        deliveryCarrierName: s.delivery_carrier_name || null,
        deliveryCarrierIcon: s.delivery_carrier_icon || null,
        deliveryAddressName: s.delivery_address_name || null,
        deliveryAddressCity: s.delivery_address_city || null,
        deliveryAddressRecipient: s.delivery_address_recipient || null,
        childTrackings: Array.isArray(s.child_trackings) ? s.child_trackings : [],
        inPaymentOrderRef: s.in_payment_order_ref || null,
        labelPrinted: !!(s.national_label_url && s.national_label_url !== ''),
        nationalShippingCost: parseFloat(s.national_shipping_cost) || 0,
        extraChargesTotal: extraChargesByShipment[String(s.id)] || 0,
        extraChargesDesc: extraChargesDescByShipment[String(s.id)] || '',
        // Lo que cuesta la entrega local POR CAJA y desde cuantas cajas es
        // gratis: el umbral se aplica sobre las cajas de la cotizacion (1073).
        fleteLocalPorCaja: tarifaLocalPorGuia.get(Number(s.id))?.porCaja ?? null,
        fleteLocalGratisDesde: tarifaLocalPorGuia.get(Number(s.id))?.gratisDesde ?? null,
        // El importe de arriba ya trae sus cargos y descuentos dentro: quien
        // arme un total NO debe volver a sumarlos (tarea 1096).
        amountIncludesExtras: !!s.monto_es_saldo,
        // Dias sin movimiento de la guia (null en marítimo y DHL, que no
        // escriben en package_history). Tarea 1037.
        diasSinMovimiento: s.dias_sin_movimiento != null ? Number(s.dias_sin_movimiento) : null,
      })),
      stats: {
        total: parseInt(statsRes.rows[0]?.total) || 0,
        inTransit: parseInt(statsRes.rows[0]?.in_transit) || 0,
        awaitingPayment: parseInt(statsRes.rows[0]?.awaiting_payment) || 0,
        missingInstructions: parseInt(statsRes.rows[0]?.missing_instructions) || 0,
        readyPickup: parseInt(statsRes.rows[0]?.ready_pickup) || 0,
        delivered: parseInt(statsRes.rows[0]?.delivered) || 0,
        sinMovimiento: parseInt(statsRes.rows[0]?.sin_movimiento) || 0,
      },
      // El umbral viaja con la respuesta para que el tablero no lo repita.
      diasSinMovimientoUmbral: DIAS_SIN_MOVIMIENTO,
      total: parseInt(countRes.rows[0]?.total) || 0,
      page: parseInt(page),
      limit: parseInt(limit),
    });
  } catch (error) {
    console.error('Error fetching advisor shipments:', error);
    res.status(500).json({ error: 'Error al obtener embarques' });
  }
};

// ─── 4. MIS COMISIONES ───
export const getAdvisorCommissions = async (req: Request, res: Response): Promise<any> => {
  try {
    if (!(await ensureAdvisorOnboarded(req, res))) return;
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    // 🧾 MISMA REGLA que el ledger super-admin: en PO Box solo cuentan las
    // comisiones cuya guía tiene una ORDEN DE PAGO registrada y PAGADA (y si es
    // crédito, ya liquidado). Los demás servicios (GEX/DHL/aéreo/marítimo/xpay)
    // pasan sin filtrar (aún no tienen órdenes). Referencia con alias `ac`.
    // Filtro de servicio (opcional) — usado por la app para que las tarjetas de
    // totales reflejen el servicio seleccionado (PO Box / Aéreo / Marítimo…).
    const svcTypeParam = String((req.query.service_type as string) || '').trim();
    // Filtros opcionales para el Resumen (app): fecha, servicio y estado.
    const dateRx = /^\d{4}-\d{2}-\d{2}$/;
    const fromDate = dateRx.test(String(req.query.from_date || '')) ? String(req.query.from_date) : '';
    const toDate = dateRx.test(String(req.query.to_date || '')) ? String(req.query.to_date) : '';
    // Las comisiones de ordenes a credito estan en status 'pending' pero NO se
    // pueden cobrar hasta que el cliente abone. Se separan: 'pending' = cobrable,
    // 'credit' = retenida. Asi el asesor no ve como suyo dinero que no puede pedir.
    const statusParam = (() => { const s = String(req.query.status || '').trim(); return (s === 'pending' || s === 'paid' || s === 'credit') ? s : ''; })();
    const EN_CREDITO = `COALESCE(ac.awaiting_client_payment, FALSE)`;
    // 📅 La fecha de una comisión es la del día en que se volvió COBRABLE, no
    // la del día en que nació.
    //
    // Una guía que el cliente pagó a crédito genera su comisión al vender, pero
    // el asesor no la puede cobrar hasta que el cliente liquide. El corte ya lo
    // mide así desde la tarea 840 —y el ledger del super admin también—, pero
    // esta pantalla seguía midiendo por `created_at`: el asesor liquidaba el
    // crédito de su cliente y sus comisiones no aparecían en la semana en que
    // las cobró, sino en la de meses atrás en que vendió. Un sub-asesor lo
    // reportó con una guía creada el 25 de septiembre y cobrable el 3 de
    // noviembre (TKT-2026-3773). Medido el 25-nov-2026: 1,158 comisiones de 9
    // asesores, $303,636.70, caen en una semana distinta según quién pregunte.
    //
    // Es el MISMO criterio que usan calcularCorte y el ledger; si uno cambia,
    // los tres tienen que cambiar.
    const FECHA_COBRABLE =
      `(COALESCE(ac.client_paid_at, ac.created_at) AT TIME ZONE 'UTC' AT TIME ZONE 'America/Monterrey')`;
    const POBOX_PAID = `pp_x.status IN ('completed','paid') AND (LOWER(COALESCE(pp_x.payment_method,'')) <> 'credit' OR COALESCE(pp_x.credit_settled,false) = true)`;
    // Predicado booleano "la orden del cliente ya está pagada" (sin el AND
    // inicial), para poder usarlo tanto como filtro (PAID_ORDER_FILTER) como
    // negado (1237: el bucket de comisiones cuya orden aún NO se paga).
    const PAID_ORDER_PRED = `(
        (ac.service_type <> 'pobox_usa_mx'
        OR EXISTS (SELECT 1 FROM pobox_payments pp_x WHERE pp_x.package_ids @> to_jsonb(ac.shipment_id) AND ${POBOX_PAID})
        OR EXISTS (SELECT 1 FROM pobox_payments pp_x JOIN packages pk ON pk.pobox_payment_id = pp_x.id WHERE pk.id = ac.shipment_id AND ${POBOX_PAID})
        OR EXISTS (SELECT 1 FROM pobox_payments pp_x JOIN packages pk2 ON NULLIF(pk2.payment_reference,'') = pp_x.payment_reference WHERE pk2.id = ac.shipment_id AND ${POBOX_PAID}))
        AND ${AEREO_PAID_ORDER_SQL}
        AND ${XPAY_COMPLETED_SQL}
        AND ${GEX_PAID_SQL}
    )`;
    const PAID_ORDER_FILTER = `AND ${PAID_ORDER_PRED}`;

    // Helper: agrega condiciones de fecha/servicio/estado a una query (empuja params).
    const extraFilter = (params: any[]): string => {
      let sql = '';
      if (fromDate) { params.push(fromDate); sql += ` AND ${FECHA_COBRABLE}::date >= $${params.length}::date`; }
      if (toDate) { params.push(toDate); sql += ` AND ${FECHA_COBRABLE}::date <= $${params.length}::date`; }
      if (svcTypeParam) { params.push(svcTypeParam); sql += ` AND ac.service_type = $${params.length}`; }
      if (statusParam === 'credit') { sql += ` AND ${EN_CREDITO} = TRUE`; }
      else if (statusParam === 'pending') { sql += ` AND ac.status = 'pending' AND ${EN_CREDITO} = FALSE`; }
      else if (statusParam) { params.push(statusParam); sql += ` AND ac.status = $${params.length}`; }
      return sql;
    };

    // ─── Tasas de comisión por tipo de servicio ───
    const ratesRes = await pool.query(`
      SELECT service_type, label, percentage, leader_override, fixed_fee, is_gex
      FROM commission_rates ORDER BY id
    `);

    // ─── Resumen por tipo de servicio (de advisor_commissions) ───
    const byServiceParams: any[] = [advisorId];
    const byServiceExtra = extraFilter(byServiceParams);
    const byServiceRes = await pool.query(`
      SELECT
        ac.service_type,
        COUNT(*) as total_count,
        SUM(ac.payment_amount_mxn) as total_volume,
        SUM(ac.commission_amount_mxn) as total_commission,
        SUM(ac.leader_override_amount) as total_leader_override,
        SUM(ac.gex_commission_mxn) as total_gex,
        COUNT(*) FILTER (WHERE ac.status = 'pending') as pending_count,
        SUM(ac.commission_amount_mxn) FILTER (WHERE ac.status = 'pending') as pending_commission,
        COUNT(*) FILTER (WHERE ac.status = 'paid') as paid_count,
        SUM(ac.commission_amount_mxn) FILTER (WHERE ac.status = 'paid') as paid_commission
      FROM advisor_commissions ac
      WHERE ac.advisor_id = $1 AND COALESCE(ac.penalized, false) = false
      ${byServiceExtra}
      ${PAID_ORDER_FILTER}
      GROUP BY ac.service_type
    `, byServiceParams);

    // ─── Override que gana como LÍDER, desglosado por cada SUBASESOR ───
    const subParams: any[] = [advisorId];
    const subExtra = extraFilter(subParams);
    const subAdvisorsRes = await pool.query(`
      SELECT
        ac.advisor_id AS sub_id,
        MAX(ac.advisor_name) AS sub_name,
        MAX(su.profile_photo_url) AS sub_photo,
        COUNT(*) AS count,
        COALESCE(SUM(ac.leader_override_amount), 0) AS override_total,
        COALESCE(SUM(ac.leader_override_amount) FILTER (WHERE ac.status = 'pending' AND COALESCE(ac.awaiting_client_payment, FALSE) = FALSE), 0) AS override_pending,
        COALESCE(SUM(ac.leader_override_amount) FILTER (WHERE COALESCE(ac.awaiting_client_payment, FALSE) = TRUE), 0) AS override_credit_hold,
        COALESCE(SUM(ac.leader_override_amount) FILTER (WHERE ac.status = 'paid'), 0) AS override_paid
      FROM advisor_commissions ac
      LEFT JOIN users su ON su.id = ac.advisor_id
      WHERE ac.leader_id = $1 AND COALESCE(ac.leader_override_amount, 0) > 0 AND COALESCE(ac.penalized, false) = false
      ${subExtra}
      ${PAID_ORDER_FILTER}
      GROUP BY ac.advisor_id
      ORDER BY override_total DESC
    `, subParams);

    // ─── Resumen mensual (últimos 6 meses) ───
    const monthlyRes = await pool.query(`
      SELECT 
        to_char(${FECHA_COBRABLE}, 'YYYY-MM') as month,
        COUNT(*) as count,
        SUM(ac.payment_amount_mxn) as volume,
        SUM(ac.commission_amount_mxn) as commission,
        COUNT(*) FILTER (WHERE ac.status = 'pending') as pending_count,
        SUM(ac.commission_amount_mxn) FILTER (WHERE ac.status = 'pending') as pending_amount,
        COUNT(*) FILTER (WHERE ac.status = 'paid') as paid_count,
        SUM(ac.commission_amount_mxn) FILTER (WHERE ac.status = 'paid') as paid_amount
      FROM advisor_commissions ac
      WHERE ac.advisor_id = $1 AND COALESCE(ac.penalized, false) = false
        AND ${FECHA_COBRABLE} >= NOW() - INTERVAL '6 months'
        ${svcTypeParam ? 'AND ac.service_type = $2' : ''}
      ${PAID_ORDER_FILTER}
      GROUP BY to_char(${FECHA_COBRABLE}, 'YYYY-MM')
      ORDER BY month DESC
    `, svcTypeParam ? [advisorId, svcTypeParam] : [advisorId]);

    // ─── Totales generales ───
    // Respetan el filtro de servicio: al seleccionar "PO Box" en la app, las
    // tarjetas Por Cobrar/Pagadas muestran solo ese servicio (antes mostraban
    // siempre el total general aunque se filtrara).
    const totalsParams: any[] = [advisorId];
    const totalsExtra = extraFilter(totalsParams);
    const totalsRes = await pool.query(`
      SELECT
        COUNT(*) as total_count,
        COALESCE(SUM(commission_amount_mxn), 0) as total_commission,
        COALESCE(SUM(commission_amount_mxn) FILTER (WHERE status = 'pending' AND COALESCE(awaiting_client_payment, FALSE) = FALSE), 0) as pending_commission,
        COALESCE(SUM(commission_amount_mxn) FILTER (WHERE COALESCE(awaiting_client_payment, FALSE) = TRUE), 0) as credit_hold_commission,
        COALESCE(SUM(commission_amount_mxn) FILTER (WHERE status = 'paid'), 0) as paid_commission,
        COUNT(*) FILTER (WHERE status = 'pending' AND COALESCE(awaiting_client_payment, FALSE) = FALSE) as pending_count,
        COUNT(*) FILTER (WHERE COALESCE(awaiting_client_payment, FALSE) = TRUE) as credit_hold_count,
        COUNT(*) FILTER (WHERE status = 'paid') as paid_count
      FROM advisor_commissions ac
      WHERE ac.advisor_id = $1 AND COALESCE(ac.penalized, false) = false
      ${totalsExtra}
      ${PAID_ORDER_FILTER}
    `, totalsParams);

    // ─── 1237: "En espera de pago del cliente" (orden sin pagar) ───
    // Las comisiones cuya ORDEN del cliente todavía no se paga las elimina
    // PAID_ORDER_FILTER por completo: no aparecían en ningún lado y el asesor
    // creía que faltaba su comisión (caso reportado: decenas de guías PO Box de
    // un cliente cuya orden seguía sin pagarse). Este
    // bucket las cuenta aparte, SOLO informativo: no es cobrable y no suma a "Por
    // Cobrar". Se libera solo cuando el cliente paga su orden. No incluye crédito
    // liquidable (eso es creditHold) ni penalizadas.
    const awParams: any[] = [advisorId];
    let awExtra = '';
    if (fromDate) { awParams.push(fromDate); awExtra += ` AND ${FECHA_COBRABLE}::date >= $${awParams.length}::date`; }
    if (toDate) { awParams.push(toDate); awExtra += ` AND ${FECHA_COBRABLE}::date <= $${awParams.length}::date`; }
    if (svcTypeParam) { awParams.push(svcTypeParam); awExtra += ` AND ac.service_type = $${awParams.length}`; }
    const awaitingOrderRes = await pool.query(`
      SELECT COUNT(*) AS n, COALESCE(SUM(ac.commission_amount_mxn), 0) AS monto
      FROM advisor_commissions ac
      WHERE ac.advisor_id = $1 AND COALESCE(ac.penalized, false) = false
        AND ac.status = 'pending' AND ${EN_CREDITO} = FALSE
        AND NOT ${PAID_ORDER_PRED}
        ${awExtra}
    `, awParams).catch(() => ({ rows: [{ n: 0, monto: 0 }] }));

    // Totales del OVERRIDE (lo que gana como líder por sus subasesores)
    const overrideTotal = subAdvisorsRes.rows.reduce((s, r) => s + (parseFloat(r.override_total) || 0), 0);
    const overridePending = subAdvisorsRes.rows.reduce((s, r) => s + (parseFloat(r.override_pending) || 0), 0);
    const overrideCreditHold = subAdvisorsRes.rows.reduce((s, r) => s + (parseFloat(r.override_credit_hold) || 0), 0);
    const overridePaid = subAdvisorsRes.rows.reduce((s, r) => s + (parseFloat(r.override_paid) || 0), 0);

    // ─── Últimas 20 comisiones (detalle) ───
    // Filtros opcionales del historial: por tipo de servicio y/o estado.
    const svcFilter = String((req.query.service_type as string) || '').trim();
    const statusFilter = String((req.query.status as string) || '').trim();
    const recentParams: any[] = [advisorId];
    let recentWhere = 'WHERE ac.advisor_id = $1 AND COALESCE(ac.penalized, false) = false';
    if (svcFilter) { recentParams.push(svcFilter); recentWhere += ` AND ac.service_type = $${recentParams.length}`; }
    if (statusFilter === 'credit') { recentWhere += ` AND ${EN_CREDITO} = TRUE`; }
    else if (statusFilter === 'pending') { recentWhere += ` AND ac.status = 'pending' AND ${EN_CREDITO} = FALSE`; }
    else if (statusFilter === 'paid') { recentParams.push(statusFilter); recentWhere += ` AND ac.status = $${recentParams.length}`; }
    const recentRes = await pool.query(`
      SELECT
        ac.id, ac.shipment_type, ac.service_type, ac.tracking,
        -- Guía master de DHL, para acompañar a la hija. La comisión se calcula
        -- por hija —una línea por cada una—, pero el asesor busca por la guía
        -- de 10 dígitos, que es la que le dio al cliente.
        (CASE ac.shipment_type
           WHEN 'DHL' THEN (SELECT NULLIF(d.secondary_tracking, '') FROM dhl_shipments d WHERE d.id = ac.shipment_id)
           ELSE NULL END) AS master_tracking,
        ac.client_name, cu.box_id AS client_box_id, ac.payment_amount_mxn, ac.commission_rate_pct,
        ac.commission_amount_mxn, ac.gex_commission_mxn,
        ac.status, ac.paid_to_advisor_at, ac.created_at,
        COALESCE(ac.awaiting_client_payment, FALSE) AS awaiting_client_payment
      FROM advisor_commissions ac
      LEFT JOIN users cu ON cu.id = ac.client_id
      ${recentWhere}
      ${PAID_ORDER_FILTER}
      ORDER BY ac.created_at DESC
      LIMIT ${svcFilter || statusFilter ? 200 : 50}
    `, recentParams);

    // ─── Tasa de conversión ───
    const conversionRes = await pool.query(`
      SELECT 
        COUNT(DISTINCT u.id) as total_referred,
        COUNT(DISTINCT CASE WHEN EXISTS (
          SELECT 1 FROM packages p WHERE p.user_id = u.id
        ) THEN u.id END) as with_shipments
      FROM users u
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1) AND u.role = 'client'
    `, [advisorId]);

    const totals = totalsRes.rows[0] || {};

    res.json({
      rates: ratesRes.rows.map(r => ({
        serviceType: r.service_type,
        label: r.label,
        percentage: parseFloat(r.percentage) || 0,
        leaderOverride: parseFloat(r.leader_override) || 0,
        fixedFee: parseFloat(r.fixed_fee) || 0,
        isGex: r.is_gex || false,
      })),
      byService: byServiceRes.rows.map(s => ({
        serviceType: s.service_type,
        totalCount: parseInt(s.total_count) || 0,
        totalVolume: parseFloat(s.total_volume) || 0,
        totalCommission: parseFloat(s.total_commission) || 0,
        totalLeaderOverride: parseFloat(s.total_leader_override) || 0,
        totalGex: parseFloat(s.total_gex) || 0,
        pendingCount: parseInt(s.pending_count) || 0,
        pendingCommission: parseFloat(s.pending_commission) || 0,
        paidCount: parseInt(s.paid_count) || 0,
        paidCommission: parseFloat(s.paid_commission) || 0,
      })),
      monthly: monthlyRes.rows.map(m => ({
        month: m.month,
        count: parseInt(m.count) || 0,
        volume: parseFloat(m.volume) || 0,
        commission: parseFloat(m.commission) || 0,
        pendingCount: parseInt(m.pending_count) || 0,
        pendingAmount: parseFloat(m.pending_amount) || 0,
        paidCount: parseInt(m.paid_count) || 0,
        paidAmount: parseFloat(m.paid_amount) || 0,
      })),
      totals: {
        totalCount: parseInt(totals.total_count) || 0,
        totalCommission: parseFloat(totals.total_commission) || 0,
        // "Por cobrar" = solo lo cobrable. Lo retenido por credito va aparte.
        pendingCommission: parseFloat(totals.pending_commission) || 0,
        creditHoldCommission: parseFloat(totals.credit_hold_commission) || 0,
        paidCommission: parseFloat(totals.paid_commission) || 0,
        pendingCount: parseInt(totals.pending_count) || 0,
        creditHoldCount: parseInt(totals.credit_hold_count) || 0,
        paidCount: parseInt(totals.paid_count) || 0,
        // 1237: comisiones retenidas porque el cliente aún no paga su orden.
        // Informativo: no es cobrable, se libera cuando el cliente paga.
        awaitingOrderCommission: parseFloat(awaitingOrderRes.rows[0]?.monto) || 0,
        awaitingOrderCount: parseInt(awaitingOrderRes.rows[0]?.n) || 0,
      },
      // Override que gana como líder por sus subasesores + desglose por cada uno.
      leaderOverride: {
        total: overrideTotal,
        pending: overridePending,
        creditHold: overrideCreditHold,
        paid: overridePaid,
        subCount: subAdvisorsRes.rows.length,
      },
      subAdvisors: subAdvisorsRes.rows.map(r => ({
        subId: r.sub_id,
        subName: r.sub_name,
        photoUrl: r.sub_photo || null,
        count: parseInt(r.count) || 0,
        overrideTotal: parseFloat(r.override_total) || 0,
        overridePending: parseFloat(r.override_pending) || 0,
        overrideCreditHold: parseFloat(r.override_credit_hold) || 0,
        overridePaid: parseFloat(r.override_paid) || 0,
      })),
      recent: recentRes.rows.map(r => ({
        id: r.id,
        shipmentType: r.shipment_type,
        serviceType: r.service_type,
        tracking: r.tracking,
        masterTracking: r.master_tracking || null,
        clientName: r.client_name,
        clientBoxId: r.client_box_id || null,
        paymentAmount: parseFloat(r.payment_amount_mxn) || 0,
        commissionRate: parseFloat(r.commission_rate_pct) || 0,
        commissionAmount: parseFloat(r.commission_amount_mxn) || 0,
        gexCommission: parseFloat(r.gex_commission_mxn) || 0,
        status: r.status,
        awaitingClientPayment: r.awaiting_client_payment === true,
        paidAt: r.paid_to_advisor_at,
        createdAt: r.created_at,
      })),
      conversion: {
        totalReferred: parseInt(conversionRes.rows[0]?.total_referred) || 0,
        withShipments: parseInt(conversionRes.rows[0]?.with_shipments) || 0,
        rate: conversionRes.rows[0]?.total_referred > 0
          ? ((parseInt(conversionRes.rows[0]?.with_shipments) / parseInt(conversionRes.rows[0]?.total_referred)) * 100).toFixed(1)
          : '0.0',
      },
    });
  } catch (error) {
    console.error('Error fetching advisor commissions:', error);
    res.status(500).json({ error: 'Error al obtener comisiones' });
  }
};

// ─── 5. OBTENER GUÍAS HIJAS DE UN REPACK ───
export const getRepackChildren = async (req: Request, res: Response): Promise<any> => {
  try {
    if (!(await ensureAdvisorOnboarded(req, res))) return;
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    const masterId = parseInt(req.params.id as string);
    if (!masterId) return res.status(400).json({ error: 'ID de repack inválido' });

    // Verify the master package belongs to one of the advisor's clients
    const verifyRes = await pool.query(`
      SELECT p.id FROM packages p
      JOIN users u ON p.user_id = u.id
      WHERE p.id = $1 AND (u.advisor_id = $2 OR u.referred_by_id = $2) AND u.role = 'client'
    `, [masterId, advisorId]);

    if (verifyRes.rows.length === 0) {
      return res.status(404).json({ error: 'Repack no encontrado' });
    }

    const childrenRes = await pool.query(`
      SELECT
        p.id, p.tracking_internal as tracking, p.international_tracking,
        p.status::text as status, p.service_type,
        COALESCE(p.assigned_cost_mxn, p.saldo_pendiente, p.air_sale_price, p.pobox_venta_usd, 0) as monto,
        CASE WHEN COALESCE(p.saldo_pendiente, p.air_sale_price, p.pobox_venta_usd, 0) = 0 AND COALESCE(p.monto_pagado, 0) > 0 THEN true ELSE false END as client_paid,
        p.weight,
        COALESCE(p.pkg_length, p.long_cm, 0) as length_cm,
        COALESCE(p.pkg_width, p.width_cm, 0) as width_cm,
        COALESCE(p.pkg_height, p.height_cm, 0) as height_cm,
        p.pobox_tarifa_nivel, p.description,
        COALESCE(p.gex_total_cost, 0) as gex_cost,
        p.created_at
      FROM packages p
      WHERE p.master_id = $1
      ORDER BY p.id ASC
    `, [masterId]);

    res.json({
      children: childrenRes.rows.map(c => ({
        id: c.id,
        tracking: c.tracking,
        internationalTracking: c.international_tracking,
        status: c.status,
        serviceType: c.service_type,
        amount: parseFloat(c.monto) || 0,
        clientPaid: c.client_paid,
        weight: c.weight ? parseFloat(c.weight) : null,
        lengthCm: c.length_cm ? parseFloat(c.length_cm) : null,
        widthCm: c.width_cm ? parseFloat(c.width_cm) : null,
        heightCm: c.height_cm ? parseFloat(c.height_cm) : null,
        tarifaNivel: c.pobox_tarifa_nivel != null ? Number(c.pobox_tarifa_nivel) : null,
        description: c.description,
        gexCost: parseFloat(c.gex_cost) || 0,
        createdAt: c.createdAt,
      })),
    });
  } catch (error) {
    console.error('Error fetching repack children:', error);
    res.status(500).json({ error: 'Error al obtener guías del repack' });
  }
};

// ─── 6. VER CARTERA DEL CLIENTE (para asesor) ───
export const getClientWallet = async (req: Request, res: Response): Promise<any> => {
  try {
    if (!(await ensureAdvisorOnboarded(req, res))) return;
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    const { clientId } = req.params;

    // Verificar que el cliente es suyo, o de alguien de su equipo.
    //
    // La lista de clientes (`/advisor/clients?subAdvisorId=`) ya deja al lider
    // ver los clientes de sus sub-asesores, pero esta pantalla solo aceptaba
    // los suyos directos: el lider abria la cartera de un cliente que la misma
    // app le acababa de listar y recibia "Cliente no pertenece a este asesor".
    // Son 186 clientes, con 59 movimientos que el lider no podia ver.
    const clientCheck = await pool.query(
      `SELECT u.id, u.full_name, u.email, u.box_id,
              COALESCE(u.wallet_balance, 0) as wallet_balance,
              COALESCE(u.has_credit, false) as has_credit,
              COALESCE(u.credit_limit, 0) as credit_limit,
              COALESCE(u.used_credit, 0) as used_credit
         FROM users u
        WHERE u.id = $1 AND u.role = 'client'
          AND (
            u.advisor_id = $2 OR u.referred_by_id = $2
            OR EXISTS (
              SELECT 1 FROM users s
               WHERE s.id = COALESCE(u.advisor_id, u.referred_by_id)
                 AND (s.advisor_id = $2 OR s.referred_by_id = $2)
            )
          )`,
      [clientId, advisorId]
    );
    if (clientCheck.rows.length === 0) {
      return res.status(403).json({ error: 'Cliente no pertenece a este asesor' });
    }
    const client = clientCheck.rows[0];

    // Obtener saldos por servicio - usar columnas que sabemos que existen
    // PO Box USA y Aéreo China - usar total_mxn si saldo_pendiente no existe
    let saldoPobox = 0;
    let saldoAereo = 0;
    try {
      const packagesStats = await pool.query(`
        SELECT 
          COALESCE(SUM(CASE WHEN service_type = 'POBOX_USA' AND pagado = false THEN COALESCE(total_mxn, 0) ELSE 0 END), 0) as saldo_pobox,
          COALESCE(SUM(CASE WHEN service_type = 'AIR_CHN_MX' AND pagado = false THEN COALESCE(total_mxn, 0) ELSE 0 END), 0) as saldo_aereo
        FROM packages
        WHERE user_id = $1 AND (is_master = true OR master_id IS NULL)
      `, [clientId]);
      saldoPobox = parseFloat(packagesStats.rows[0]?.saldo_pobox) || 0;
      saldoAereo = parseFloat(packagesStats.rows[0]?.saldo_aereo) || 0;
    } catch (e) {
      console.log('Packages query fallback');
    }

    // Marítimo China
    let saldoMaritimo = 0;
    try {
      const maritimeStats = await pool.query(`
        SELECT COALESCE(SUM(CASE WHEN pagado = false THEN COALESCE(total_mxn, 0) ELSE 0 END), 0) as saldo_pendiente
        FROM maritime_orders WHERE user_id = $1
      `, [clientId]);
      saldoMaritimo = parseFloat(maritimeStats.rows[0]?.saldo_pendiente) || 0;
    } catch (e) {
      console.log('Maritime query fallback');
    }

    // DHL Nacional
    let saldoDhl = 0;
    try {
      const dhlStats = await pool.query(`
        SELECT COALESCE(SUM(CASE WHEN pagado = false THEN COALESCE(total_mxn, 0) ELSE 0 END), 0) as saldo_pendiente
        FROM dhl_shipments WHERE user_id = $1
      `, [clientId]);
      saldoDhl = parseFloat(dhlStats.rows[0]?.saldo_pendiente) || 0;
    } catch (e) {
      console.log('DHL query fallback');
    }

    // Contenedores FCL
    let saldoContenedores = 0;
    try {
      const containerStats = await pool.query(`
        SELECT COALESCE(SUM(CASE WHEN client_paid = false THEN COALESCE(monto, 0) ELSE 0 END), 0) as saldo_pendiente
        FROM container_shipments WHERE user_id = $1
      `, [clientId]);
      saldoContenedores = parseFloat(containerStats.rows[0]?.saldo_pendiente) || 0;
    } catch (e) {
      console.log('Containers query fallback');
    }

    // Cotizaciones pendientes de pago
    let cotizacionesCount = 0;
    let cotizacionesTotal = 0;
    try {
      const quotationsRes = await pool.query(`
        SELECT COUNT(*) as count, COALESCE(SUM(total_usd), 0) as total
        FROM quotations 
        WHERE user_id = $1 AND status = 'pending_payment'
      `, [clientId]);
      cotizacionesCount = parseInt(quotationsRes.rows[0]?.count) || 0;
      cotizacionesTotal = parseFloat(quotationsRes.rows[0]?.total) || 0;
    } catch (e) {
      console.log('Quotations query fallback');
    }
    
    const totalPendiente = saldoPobox + saldoAereo + saldoMaritimo + saldoDhl + saldoContenedores;

    // Referencia SAF- del cliente, para que el asesor se la pueda pasar.
    const saf = await pool.query(
      `SELECT reference FROM wallet_funding_references
        WHERE user_id = $1 AND habilitada = TRUE LIMIT 1`, [clientId]
    ).catch(() => ({ rows: [] as any[] }));
    const referenciaSaf: string | null = saf.rows[0]?.reference || null;

    // Credito por servicio: es donde vive de verdad.
    const cred = await pool.query(
      `SELECT service, COALESCE(credit_limit,0)::numeric AS limite,
              COALESCE(used_credit,0)::numeric AS usado, COALESCE(is_blocked,false) AS bloqueado
         FROM user_service_credits WHERE user_id = $1 AND COALESCE(credit_limit,0) > 0
         ORDER BY used_credit DESC`,
      [clientId]
    ).catch(() => ({ rows: [] as any[] }));
    const creditoPorServicio = cred.rows.map((c: any) => ({
      servicio: String(c.service),
      limite: Number(c.limite),
      usado: Number(c.usado),
      disponible: Math.max(0, Number(c.limite) - Number(c.usado)),
      bloqueado: !!c.bloqueado,
    }));
    const creditoUsado = creditoPorServicio.reduce((n: number, c: any) => n + c.usado, 0);
    const creditoLimite = creditoPorServicio.reduce((n: number, c: any) => n + c.limite, 0);

    // Los movimientos de su cartera: qué pagos entraron con su referencia, qué
    // se le abonó y qué se aplicó a su crédito.
    //
    // El dato existía y el cliente lo ve en su app, pero el asesor —que es
    // quien cobra y a quien le preguntan— no tenía dónde verlo: este endpoint
    // devolvía saldos y ningún movimiento. De ahí la pregunta "¿hay manera de
    // ver los pagos aprobados con su referencia?" (TKT-2026-3572, tarea 1013).
    const ETIQUETA: Record<string, string> = {
      deposit_spei: 'Pago recibido',
      deposit_cash: 'Pago recibido',
      credit_settlement: 'Aplicado a su crédito',
      refund: 'Devolución',
      payment_wallet: 'Pagó con su saldo',
    };
    const mov = await pool.query(
      `SELECT id, type::text AS tipo, amount, balance_after, description,
              reference_type, reference_id, created_at
         FROM financial_transactions
        WHERE user_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT 60`, [clientId]
    ).catch(() => ({ rows: [] as any[] }));
    const movimientos = mov.rows.map((m: any) => ({
      id: Number(m.id),
      fecha: m.created_at,
      tipo: String(m.tipo),
      // 'adjustment' es las dos cosas según el signo: un saldo a favor que se
      // le abona, o una corrección que se le quita. Decirle "ajuste" a las dos
      // deja al asesor sin saber cuál fue.
      etiqueta: ETIQUETA[String(m.tipo)]
        || (Number(m.amount) >= 0 ? 'Saldo a favor' : 'Ajuste a su contra'),
      monto: Number(m.amount),
      saldo_despues: m.balance_after === null ? null : Number(m.balance_after),
      concepto: m.description || null,
      // Un pago entrado por su referencia se reconoce por aquí.
      por_su_referencia: String(m.reference_type || '') === 'wallet_funding',
    }));

    res.json({
      cliente: {
        id: client.id,
        nombre: client.full_name,
        email: client.email,
        casillero: client.box_id,
      },
      cartera: {
        total_pendiente: totalPendiente,
        moneda: 'MXN',
        saldo_por_servicio: [
          { servicio: 'PO Box USA', monto: saldoPobox, moneda: 'MXN', icono: '📦' },
          { servicio: 'Aéreo China', monto: saldoAereo, moneda: 'MXN', icono: '✈️' },
          { servicio: 'Marítimo China', monto: saldoMaritimo, moneda: 'MXN', icono: '🚢' },
          { servicio: 'Liberación MTY', monto: saldoDhl, moneda: 'MXN', icono: '📮' },
          { servicio: 'Contenedores FCL', monto: saldoContenedores, moneda: 'MXN', icono: '🏗️' },
        ].filter(s => s.monto > 0),
        cotizaciones_pendientes: {
          count: cotizacionesCount,
          total: cotizacionesTotal,
        },
        referencia_saf: referenciaSaf,
        saldo_favor: parseFloat(client.wallet_balance) || 0,
        // Credito REAL, de user_service_credits. Antes salia de users.credit_limit
        // y users.used_credit —el global, que casi siempre esta en 0— asi que el
        // asesor veia "credito usado: $0.00" de una clienta con $356,010
        // consumidos de su linea DHL (tarea 468).
        credito_por_servicio: creditoPorServicio,
        credito_usado: creditoUsado,
        credito_limite: creditoLimite,
        credito_disponible: Math.max(0, creditoLimite - creditoUsado),
      },
      movimientos,
    });
  } catch (error) {
    console.error('Error fetching client wallet:', error);
    res.status(500).json({ error: 'Error al obtener cartera del cliente' });
  }
};

// ─── 7. VER EQUIPO (para asesor líder) ───
export const getAdvisorTeam = async (req: Request, res: Response): Promise<any> => {
  try {
    await ensureAdvisorColumns();
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    // Verificar que es un asesor líder
    const advisorCheck = await pool.query(
      `SELECT id, role, referral_code FROM users WHERE id = $1`,
      [advisorId]
    );
    
    if (advisorCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }
    
    const advisor = advisorCheck.rows[0];
    const roleNorm = String(advisor.role || '').toLowerCase();
    const isLeader = ['asesor_lider', 'advisor', 'admin', 'super_admin', 'director'].includes(roleNorm);

    if (!isLeader) {
      return res.status(403).json({ error: 'Solo asesores líderes pueden ver el equipo', role: advisor.role });
    }

    // Buscar sub-asesores (los que fueron referidos por este asesor líder y son asesores)
    const teamRes = await pool.query(`
      SELECT
        u.id,
        u.full_name as name,
        u.email,
        u.phone,
        u.referral_code,
        u.role,
        u.created_at,
        u.profile_photo_url,
        CASE WHEN u.is_verified = true THEN 'active' ELSE 'inactive' END as status,
        (SELECT COUNT(*) FROM users c WHERE (c.advisor_id = u.id OR c.referred_by_id = u.id) AND c.role = 'client') as total_clients,
        (SELECT COUNT(*) FROM users c WHERE (c.advisor_id = u.id OR c.referred_by_id = u.id) AND c.role = 'client' 
         AND c.created_at >= date_trunc('month', NOW())) as monthly_clients,
        COALESCE((
          SELECT SUM(COALESCE(p.monto_pagado, p.assigned_cost_mxn, 0))
          FROM packages p 
          JOIN users c ON p.user_id = c.id 
          WHERE (c.advisor_id = u.id OR c.referred_by_id = u.id) AND c.role = 'client'
            AND COALESCE(p.saldo_pendiente, 0) = 0 
            AND COALESCE(p.monto_pagado, 0) > 0
        ), 0) as total_revenue,
        COALESCE((
          SELECT SUM(COALESCE(p.monto_pagado, p.assigned_cost_mxn, 0))
          FROM packages p 
          JOIN users c ON p.user_id = c.id 
          WHERE (c.advisor_id = u.id OR c.referred_by_id = u.id) AND c.role = 'client'
            AND COALESCE(p.saldo_pendiente, 0) = 0 
            AND COALESCE(p.monto_pagado, 0) > 0
            AND p.updated_at >= date_trunc('month', NOW())
        ), 0) as monthly_revenue
      FROM users u
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1)
        AND u.role IN ('advisor', 'asesor', 'sub_advisor')
      ORDER BY total_clients DESC, u.created_at DESC
    `, [advisorId]);

    // Calcular mi comisión del equipo (% de lo que generan mis sub-asesores)
    // Por defecto: 5% de las comisiones de los sub-asesores
    const teamCommission = teamRes.rows.reduce((sum, member) => {
      return sum + (parseFloat(member.total_revenue) * 0.05);
    }, 0);

    res.json({
      team: teamRes.rows.map(m => ({
        id: m.id,
        name: m.name,
        email: m.email,
        phone: m.phone,
        referral_code: m.referral_code,
        profile_photo_url: m.profile_photo_url || null,
        total_clients: parseInt(m.total_clients) || 0,
        monthly_clients: parseInt(m.monthly_clients) || 0,
        total_revenue: parseFloat(m.total_revenue) || 0,
        monthly_revenue: parseFloat(m.monthly_revenue) || 0,
        status: m.status,
        created_at: m.created_at,
      })),
      my_commission: teamCommission,
    });
  } catch (error) {
    console.error('Error fetching advisor team:', error);
    res.status(500).json({ error: 'Error al obtener equipo' });
  }
};

// ─── 8. TICKETS DE CLIENTES DEL ASESOR ───
export const getAdvisorClientTickets = async (req: Request, res: Response): Promise<any> => {
  try {
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    const { status, client_id, subAdvisorId } = req.query;

    // Si se pide por sub-asesor, verificar pertenencia
    let targetId = advisorId;
    if (subAdvisorId) {
      const subCheck = await pool.query(
        `SELECT id FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2)`,
        [parseInt(subAdvisorId as string), advisorId]
      );
      if (subCheck.rows.length === 0) return res.status(403).json({ error: 'Sub-asesor no pertenece a tu equipo' });
      targetId = parseInt(subAdvisorId as string);
    }

    let query = `
      SELECT
        t.id,
        t.ticket_folio,
        t.category,
        t.subject,
        t.status,
        t.priority,
        t.sentiment,
        t.created_at,
        t.updated_at,
        t.resolved_at,
        u.id as client_id,
        u.full_name as client_name,
        u.email as client_email,
        u.box_id as client_box_id,
        (SELECT COUNT(*) FROM ticket_messages WHERE ticket_id = t.id) as message_count,
        (SELECT message FROM ticket_messages WHERE ticket_id = t.id ORDER BY created_at DESC LIMIT 1) as last_message,
        (SELECT sender_type FROM ticket_messages WHERE ticket_id = t.id ORDER BY created_at DESC LIMIT 1) as last_sender
      FROM support_tickets t
      JOIN users u ON t.user_id = u.id
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1)
    `;
    const params: any[] = [targetId];

    if (status && status !== 'all') {
      params.push(status);
      query += ` AND t.status = $${params.length}`;
    }

    if (client_id) {
      params.push(client_id);
      query += ` AND t.user_id = $${params.length}`;
    }

    query += ` ORDER BY 
      CASE t.status 
        WHEN 'escalated_human' THEN 1 
        WHEN 'open_ai' THEN 2 
        WHEN 'waiting_client' THEN 3 
        ELSE 4 
      END,
      t.updated_at DESC
      LIMIT 100`;

    const result = await pool.query(query, params);

    // Stats
    const statsRes = await pool.query(`
      SELECT
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE t.status = 'open_ai') as open_ai,
        COUNT(*) FILTER (WHERE t.status = 'escalated_human') as escalated,
        COUNT(*) FILTER (WHERE t.status = 'waiting_client') as waiting,
        COUNT(*) FILTER (WHERE t.status = 'resolved') as resolved,
        COUNT(*) FILTER (WHERE t.created_at >= NOW() - INTERVAL '7 days') as last_7_days
      FROM support_tickets t
      JOIN users u ON t.user_id = u.id
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1)
    `, [targetId]);

    res.json({
      success: true,
      tickets: result.rows,
      stats: statsRes.rows[0],
    });
  } catch (error) {
    console.error('Error fetching advisor client tickets:', error);
    res.status(500).json({ error: 'Error al obtener tickets de clientes' });
  }
};

// ─── 9. DETALLE DE TICKET CON MENSAJES (para asesor) ───
export const getAdvisorTicketDetail = async (req: Request, res: Response): Promise<any> => {
  try {
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    const { ticketId } = req.params;

    // Verificar que el ticket pertenece a un cliente del asesor
    const ticketRes = await pool.query(`
      SELECT 
        t.*,
        u.full_name as client_name,
        u.email as client_email,
        u.box_id as client_box_id,
        u.phone as client_phone
      FROM support_tickets t
      JOIN users u ON t.user_id = u.id
      WHERE t.id = $1 AND (u.advisor_id = $2 OR u.referred_by_id = $2)
    `, [ticketId, advisorId]);

    if (ticketRes.rows.length === 0) {
      return res.status(404).json({ error: 'Ticket no encontrado o no pertenece a tus clientes' });
    }

    const ticket = ticketRes.rows[0];

    // Obtener mensajes
    const messagesRes = await pool.query(`
      SELECT tm.id, tm.sender_type, tm.sender_id, tm.message, tm.attachment_url, tm.attachments,
             tm.created_at, tm.edited_at, tm.deleted_at, tm.reply_to_id,
             q.sender_type AS cita_lado, q.message AS cita_texto, q.attachments AS cita_adjuntos,
             qu.full_name AS cita_autor,
             -- Quien escribio el mensaje. Faltaba, y por eso el asesor veia
             -- "Agente" tanto en lo suyo como en lo del agente (tarea 794).
             -- sender_id viene NULL en todos los mensajes de ticket, asi que
             -- el nombre del lado "cliente" solo sale del DUENO del ticket
             -- (tarea 794).
             COALESCE(su.full_name,
                      CASE WHEN tm.sender_type IN ('client','user') THEN tu.full_name END,
                      CASE WHEN tm.sender_type = 'agent' THEN 'Soporte' END) AS sender_name,
             COALESCE(tm.sender_id,
                      CASE WHEN tm.sender_type IN ('client','user') THEN tk.user_id END) AS sender_user_id,
             tk.creator_type AS ticket_creator_type,
             su.role      AS sender_role
      FROM ticket_messages tm
      LEFT JOIN ticket_messages q ON q.id = tm.reply_to_id
      LEFT JOIN users qu ON qu.id = q.sender_id
      LEFT JOIN users su ON su.id = tm.sender_id
      LEFT JOIN support_tickets tk ON tk.id = tm.ticket_id
      LEFT JOIN users tu ON tu.id = tk.user_id
      WHERE tm.ticket_id = $1
      ORDER BY tm.created_at ASC
    `, [ticketId]);

    // Firmar URLs de S3 (bucket privado) para que las imágenes sean accesibles desde la app
    const SIGN_TTL = 60 * 60 * 6; // 6 horas
    const messages = await Promise.all((messagesRes.rows || []).map(async (m: any) => {
      const out: any = { ...m };
      if (out.attachment_url) {
        out.attachment_url = await signS3UrlIfNeeded(out.attachment_url, SIGN_TTL);
      }
      if (Array.isArray(out.attachments)) {
        out.attachments = await Promise.all(out.attachments.map((u: any) =>
          typeof u === 'string' ? signS3UrlIfNeeded(u, SIGN_TTL) : u
        ));
      }
      // El mensaje citado, servido ya listo (mismo formato que el resto del
      // soporte): de quién es, qué decía y su primera imagen.
      if (out.reply_to_id) {
        const citaAdj = Array.isArray(out.cita_adjuntos) ? out.cita_adjuntos : [];
        const firmadas = await Promise.all(citaAdj.map((u: any) =>
          typeof u === 'string' ? signS3UrlIfNeeded(u, SIGN_TTL) : null
        ));
        out.reply = {
          id: out.reply_to_id,
          autor: out.cita_autor || (out.cita_lado === 'client' ? 'Cliente' : (out.cita_lado === 'ai' ? 'Cajito' : 'Soporte')),
          texto: out.cita_texto || '',
          url: firmadas.filter(Boolean)[0] || null,
        };
      } else {
        out.reply = null;
      }
      delete out.cita_lado; delete out.cita_texto; delete out.cita_adjuntos; delete out.cita_autor;
      return out;
    }));

    res.json({
      success: true,
      ticket,
      messages,
    });
  } catch (error) {
    console.error('Error fetching ticket detail:', error);
    res.status(500).json({ error: 'Error al obtener detalle del ticket' });
  }
};

// ─── 9. NOTIFICACIONES DEL ASESOR (movimientos de sus clientes) ───
export const getAdvisorNotifications = async (req: Request, res: Response): Promise<any> => {
  try {
    const advisorId = getAdvisorId(req);
    const { limit = 50, offset = 0, unreadOnly } = req.query;

    // Obtener notificaciones propias del asesor
    let ownQuery = `
      SELECT id, title, message, type, icon, is_read, action_url, data, created_at,
             'own' as source
      FROM notifications
      WHERE user_id = $1
        AND (archived_at IS NULL)
    `;
    if (unreadOnly === 'true') {
      ownQuery += ' AND is_read = false';
    }

    // Obtener actividad reciente de los clientes del asesor
    // 1. Paquetes recibidos/en tránsito/entregados de sus clientes
    const clientActivityQuery = `
      SELECT 
        'client_package' as source,
        p.id,
        CASE 
          WHEN p.status = 'received' THEN '📦 Paquete Recibido'
          WHEN p.status = 'received_china' THEN '📦 Recibido en China'
          WHEN p.status = 'processing' THEN '⚙️ En Proceso'
          WHEN p.status = 'reempacado' THEN '📋 Reempacado'
          WHEN p.status = 'in_transit' THEN '🚚 Paquete en Tránsito'
          WHEN p.status = 'delivered' THEN '✅ Paquete Entregado'
          WHEN p.status = 'customs' THEN '🛃 En Aduana'
          WHEN p.status = 'ready_pickup' THEN '📍 Listo para Recoger'
          ELSE '📦 Actualización de Paquete'
        END as title,
        CONCAT(u.full_name, ' - ', COALESCE(p.tracking_internal, 'Sin tracking'), ' (', p.status, ')') as message,
        'info' as type,
        'package-variant' as icon,
        false as is_read,
        NULL as action_url,
        json_build_object('client_id', u.id, 'package_id', p.id, 'tracking', p.tracking_internal) as data,
        COALESCE(p.updated_at, p.created_at) as created_at
      FROM packages p
      JOIN users u ON p.user_id = u.id
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1)
        AND COALESCE(p.updated_at, p.created_at) >= NOW() - INTERVAL '30 days'
      ORDER BY COALESCE(p.updated_at, p.created_at) DESC
      LIMIT 30
    `;

    // 2. Pagos recientes de sus clientes
    const clientPaymentsQuery = `
      SELECT 
        'client_payment' as source,
        pay.id,
        '💰 Pago Registrado' as title,
        CONCAT(u.full_name, ' - $', ROUND(pay.amount::numeric, 2), ' ', COALESCE(pay.currency, 'MXN')) as message,
        'success' as type,
        'cash-check' as icon,
        false as is_read,
        NULL as action_url,
        json_build_object('client_id', u.id, 'payment_id', pay.id) as data,
        pay.created_at
      FROM payment_invoices pay
      JOIN users u ON pay.user_id = u.id
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1)
        AND pay.created_at >= NOW() - INTERVAL '30 days'
      ORDER BY pay.created_at DESC
      LIMIT 20
    `;

    // 3. Nuevos clientes registrados
    const newClientsQuery = `
      SELECT 
        'new_client' as source,
        u.id,
        '🎉 Nuevo Cliente Referido' as title,
        CONCAT(u.full_name, ' se registró con tu código') as message,
        'success' as type,
        'account-plus' as icon,
        false as is_read,
        NULL as action_url,
        json_build_object('client_id', u.id) as data,
        u.created_at
      FROM users u
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1)
        AND u.role = 'client'
        AND u.created_at >= NOW() - INTERVAL '30 days'
      ORDER BY u.created_at DESC
      LIMIT 10
    `;

    // 4. Tickets de soporte de sus clientes
    const clientTicketsQuery = `
      SELECT 
        'client_ticket' as source,
        t.id,
        CASE 
          WHEN t.status = 'escalated_human' THEN '🚨 Ticket Escalado'
          WHEN t.status = 'resolved' THEN '✅ Ticket Resuelto'
          ELSE '🎫 Ticket de Soporte'
        END as title,
        CONCAT(u.full_name, ' - ', COALESCE(t.subject, t.category::text)) as message,
        CASE WHEN t.status = 'escalated_human' THEN 'error' ELSE 'info' END as type,
        'headset' as icon,
        false as is_read,
        NULL as action_url,
        json_build_object('client_id', u.id, 'ticket_id', t.id) as data,
        COALESCE(t.updated_at, t.created_at) as created_at
      FROM support_tickets t
      JOIN users u ON t.user_id = u.id
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1)
        AND COALESCE(t.updated_at, t.created_at) >= NOW() - INTERVAL '30 days'
      ORDER BY COALESCE(t.updated_at, t.created_at) DESC
      LIMIT 10
    `;

    // 5. Clientes pendientes de verificación (persistente - no expira)
    const pendingVerificationQuery = `
      SELECT 
        'pending_verification' as source,
        u.id,
        '⚠️ Cliente Pendiente de Verificación' as title,
        CONCAT(u.full_name, ' aún no ha completado su verificación') as message,
        'warning' as type,
        'alert-circle' as icon,
        false as is_read,
        NULL as action_url,
        json_build_object('client_id', u.id) as data,
        u.created_at
      FROM users u
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1)
        AND u.role = 'client'
        AND (u.verification_status = 'unverified' OR u.verification_status IS NULL)
        AND u.is_verified = false
      ORDER BY u.created_at DESC
    `;

    // 6. Verificación propia del asesor
    const ownVerificationQuery = `
      SELECT 
        'own_verification' as source,
        u.id,
        '🔴 Tu Verificación está Pendiente' as title,
        'Completa tu verificación de identidad para operar al 100%' as message,
        'error' as type,
        'alert-circle' as icon,
        false as is_read,
        NULL as action_url,
        json_build_object('action', 'verify_self') as data,
        u.created_at
      FROM users u
      WHERE u.id = $1
        AND (u.verification_status = 'unverified' OR u.verification_status IS NULL)
        AND u.is_verified = false
    `;

    const [ownRes, packagesRes, paymentsRes, clientsRes, ticketsRes, pendingVerifRes, ownVerifRes] = await Promise.all([
      pool.query(ownQuery, [advisorId]),
      pool.query(clientActivityQuery, [advisorId]),
      pool.query(clientPaymentsQuery, [advisorId]),
      pool.query(newClientsQuery, [advisorId]),
      pool.query(clientTicketsQuery, [advisorId]),
      pool.query(pendingVerificationQuery, [advisorId]),
      pool.query(ownVerificationQuery, [advisorId]),
    ]);

    // Combinar todas las notificaciones y ordenar por fecha
    const allNotifications = [
      ...ownVerifRes.rows,  // Prioridad: verificación propia arriba
      ...ownRes.rows.map(n => ({ ...n, source: 'own' })),
      ...packagesRes.rows,
      ...paymentsRes.rows,
      ...clientsRes.rows,
      ...ticketsRes.rows,
      ...pendingVerifRes.rows,
    ]
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(Number(offset), Number(offset) + Number(limit));

    // Contar no leídas propias
    const unreadCount = await pool.query(
      'SELECT COUNT(*) as count FROM notifications WHERE user_id = $1 AND is_read = false AND (archived_at IS NULL)',
      [advisorId]
    );

    // Contar actividad reciente (últimos 7 días) de clientes
    const recentActivity = await pool.query(`
      SELECT COUNT(*) as count FROM (
        SELECT p.id FROM packages p 
        JOIN users u ON p.user_id = u.id
        WHERE (u.advisor_id = $1 OR u.referred_by_id = $1) AND COALESCE(p.updated_at, p.created_at) >= NOW() - INTERVAL '7 days'
        UNION ALL
        SELECT pay.id FROM payment_invoices pay
        JOIN users u ON pay.user_id = u.id
        WHERE (u.advisor_id = $1 OR u.referred_by_id = $1) AND pay.created_at >= NOW() - INTERVAL '7 days'
      ) activity
    `, [advisorId]);

    const pendingVerifCount = pendingVerifRes.rows.length;
    const ownVerifPending = ownVerifRes.rows.length > 0 ? 1 : 0;
    const totalUnread = parseInt(unreadCount.rows[0].count) + parseInt(recentActivity.rows[0].count) + pendingVerifCount + ownVerifPending;

    res.json({
      success: true,
      notifications: allNotifications,
      unreadCount: totalUnread,
      ownUnread: parseInt(unreadCount.rows[0].count),
      clientActivity: parseInt(recentActivity.rows[0].count),
      pendingVerification: pendingVerifCount,
      ownVerificationPending: ownVerifPending > 0,
    });
  } catch (error) {
    console.error('Error fetching advisor notifications:', error);
    res.status(500).json({ error: 'Error al obtener notificaciones' });
  }
};

// Obtener conteo de no leídas para el asesor
export const getAdvisorUnreadCount = async (req: Request, res: Response): Promise<any> => {
  try {
    const advisorId = getAdvisorId(req);

    // Notificaciones propias no leídas
    const ownUnread = await pool.query(
      'SELECT COUNT(*) as count FROM notifications WHERE user_id = $1 AND is_read = false',
      [advisorId]
    );

    // Actividad reciente de clientes (últimos 3 días como "nuevas")
    const clientActivity = await pool.query(`
      SELECT COUNT(*) as count FROM (
        SELECT p.id FROM packages p 
        JOIN users u ON p.user_id = u.id
        WHERE (u.advisor_id = $1 OR u.referred_by_id = $1) AND COALESCE(p.updated_at, p.created_at) >= NOW() - INTERVAL '3 days'
        UNION ALL
        Select pay.id FROM payment_invoices pay
        JOIN users u ON pay.user_id = u.id
        WHERE (u.advisor_id = $1 OR u.referred_by_id = $1) AND pay.created_at >= NOW() - INTERVAL '3 days'
        UNION ALL
        SELECT u.id FROM users u
        WHERE (u.advisor_id = $1 OR u.referred_by_id = $1) AND u.role = 'client' AND u.created_at >= NOW() - INTERVAL '3 days'
      ) activity
    `, [advisorId]);

    // Clientes pendientes de verificación (SIEMPRE se cuentan hasta que se verifiquen)
    const pendingVerification = await pool.query(`
      SELECT COUNT(*) as count FROM users u
      WHERE (u.advisor_id = $1 OR u.referred_by_id = $1) 
        AND u.role = 'client' 
        AND (u.verification_status = 'unverified' OR u.verification_status IS NULL)
        AND u.is_verified = false
    `, [advisorId]);

    // Verificación propia del asesor pendiente
    const ownVerification = await pool.query(`
      SELECT 1 FROM users WHERE id = $1 
        AND (verification_status = 'unverified' OR verification_status IS NULL)
        AND is_verified = false
    `, [advisorId]);

    const pendingCount = parseInt(pendingVerification.rows[0].count) || 0;
    const ownVerifPending = ownVerification.rows.length > 0 ? 1 : 0;
    const total = parseInt(ownUnread.rows[0].count) + parseInt(clientActivity.rows[0].count) + pendingCount + ownVerifPending;

    res.json({
      success: true,
      count: total,
      ownUnread: parseInt(ownUnread.rows[0].count),
      clientActivity: parseInt(clientActivity.rows[0].count),
      pendingVerification: pendingCount,
      ownVerificationPending: ownVerifPending > 0,
    });
  } catch (error) {
    console.error('Error fetching advisor unread count:', error);
    res.status(500).json({ success: false, count: 0 });
  }
};

// ─── ADVISOR PACKAGES (filtrado) ───
export const getAdvisorPackages = async (req: Request, res: Response): Promise<any> => {
  try {
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    const { filter } = req.query; // 'in_transit' | 'awaiting_payment' | 'missing_instructions'

    let whereExtra = '';
    if (filter === 'awaiting_payment') {
      whereExtra = `AND COALESCE(p.saldo_pendiente, 0) > 0`;
    } else if (filter === 'missing_instructions') {
      whereExtra = `AND p.assigned_address_id IS NULL AND (p.destination_address IS NULL OR p.destination_address = 'Pendiente de asignar')`;
    }

    const result = await pool.query(`
      SELECT p.id,
             COALESCE(p.tracking_internal, p.tracking_provider) AS tracking_number,
             p.status, p.description AS goods_name, p.assigned_cost_mxn,
             p.saldo_pendiente, p.destination_address, p.assigned_address_id,
             p.created_at, p.updated_at,
             u.full_name AS client_name, u.box_id AS client_box_id
        FROM packages p
        JOIN users u ON p.user_id = u.id
       WHERE u.role = 'client'
         AND (u.advisor_id = $1 OR u.referred_by_id = $1)
         AND p.status::text IN ('in_transit', 'received_china', 'received', 'customs', 'ready_pickup')
         ${whereExtra}
       ORDER BY p.updated_at DESC
       LIMIT 200
    `, [advisorId]);

    console.log(`[getAdvisorPackages] advisorId=${advisorId} filter=${filter} rows=${result.rows.length}`);
    res.json({ packages: result.rows });
  } catch (error) {
    console.error('Error getAdvisorPackages:', error);
    res.status(500).json({ error: 'Error al obtener paquetes' });
  }
};

// ─── ADVISOR: Asignar instrucciones (dirección) a un embarque ───────────────
// uid format: PKG-{id}, MAR-{id}, DHL-{id}
export const assignAdvisorShipmentInstructions = async (req: Request, res: Response): Promise<any> => {
  try {
    if (!(await ensureAdvisorOnboarded(req, res))) return;
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    const { uid } = req.params;
    const { addressId, carrierKey, serviceKey, isCollect, wantsFacturaPaqueteria, nationalDeliveryZip } = req.body;
    const files = (req as any).files as Record<string, Express.Multer.File[]> | undefined;
    if (!uid || !addressId) return res.status(400).json({ error: 'uid y addressId requeridos' });

    // 🔒 La etiqueta ya impresa manda, tambien aqui.
    //
    // El asesor asigna instrucciones por el mismo embarque que el cliente, por
    // otra puerta. Si la guia ya salio etiquetada, cambiar el destino desde
    // aqui tampoco mueve la caja (tarea 1030). Admin y direccion no entran en
    // el candado: son quienes reetiquetan al atender el ticket.
    if (noPuedeCambiarTrasEtiqueta((req as any).user?.role)) {
      const kind = String(String(uid).split('-')[0] || '').toUpperCase();
      const pid = parseInt(String(uid).slice(String(uid).indexOf('-') + 1), 10);
      const tabla = kind === 'DHL' ? 'dhl_shipments' : kind === 'MAR' ? 'maritime_orders' : 'packages';
      const colDir = tabla === 'packages' ? 'assigned_address_id' : 'delivery_address_id';
      const etiquetada = await envioYaEtiquetado(tabla as any, pid);
      if (etiquetada) {
        const dirActual = await pool.query(
          `SELECT ${colDir} AS dir FROM ${tabla} WHERE id = $1`, [pid]
        ).catch(() => ({ rows: [] as any[] }));
        // Solo se bloquea un CAMBIO de destino ya asignado. Si la guía todavía no
        // tiene dirección (primera asignación), no hay nada que "cambiar": el
        // candado dejaba al asesor sin poder dar instrucciones por PRIMERA vez a
        // una guía que ya traía una national_label_url subida por el cliente,
        // devolviendo 409 que el front mostraba como "Error al guardar" (tarea 1210).
        const dirActualId = Number(dirActual.rows[0]?.dir) || 0;
        if (dirActualId > 0 && dirActualId !== Number(addressId)) {
          return res.status(409).json({
            error: LEYENDA_TICKET,
            etiquetaImpresa: true,
            guia: etiquetada.guia,
            carrier: etiquetada.carrier,
          });
        }
      }
    }

    const isCollectBool = isCollect === 'true' || isCollect === true;
    const wantsFacturaBool = wantsFacturaPaqueteria === 'true' || wantsFacturaPaqueteria === true;

    // Costo de paquetería por caja (Paquete Express API, incl. Ocurre). El front
    // ya cotizó vía /api/shipping/pqtx-quote; lo persistimos en
    // national_shipping_cost (× cajas del paquete). Antes quedaba en 0 porque el
    // handler asignaba el carrier pero nunca el costo.
    let pqtxPerBox = (carrierKey === 'paquete_express' && !isCollectBool)
      ? (parseFloat(req.body.nationalShippingCostPerBox) || 0)
      : 0;
    /**
     * Paqueterías que NO cobran envío nacional: la entrega local propia y el
     * pick up. Hay que poner el costo en CERO, no dejarlo como está: el UPDATE
     * de abajo solo escribe cuando hay un precio, así que al cambiar de Paquete
     * Express a entrega local se conservaba el cobro viejo. Le pasó a S20 en
     * RO-65105F71: eligió Entregax Local y la orden salió con $2,675.00 de
     * paquetería —los $535 × 5 cajas de la cotización PQTX anterior— cuando la
     * local es gratis desde 3 cajas (tarea 441).
     */
    const CARRIERS_GRATIS = ['local', 'entregax_local', 'entregax_local_mty', 'entregax_local_cdmx', 'pickup', 'pickup_hidalgo'];
    let gratisNacional = CARRIERS_GRATIS.includes(String(carrierKey || '').toLowerCase());
    // Fallback autoritativo: si es Paquete Express (no collect) y el front no mandó
    // el costo precotizado, el backend precotiza aquí (regla $400 / override) para
    // no dejar la última milla en $0. Aplica a PKG, DHL y MAR: antes solo cubría
    // PKG y por eso al asignar el asesor un embarque DHL/marítimo la paquetería
    // quedaba sin costo (el cliente sí lo generaba) — TKT-2026-2266.
    if (carrierKey === 'paquete_express' && !isCollectBool && pqtxPerBox <= 0) {
      try {
        const { quotePqtxClientPrice } = require('./paqueteExpressController');
        const pid = parseInt(String(uid).substring(String(uid).indexOf('-') + 1));
        const kind = String(uid).substring(0, String(uid).indexOf('-'));
        // Cada tabla guarda dimensiones/cajas distinto: DHL = una fila por caja
        // agrupadas por secondary_tracking; PKG = master con total_boxes.
        const dimsSql = kind === 'DHL'
          // Solo las cajas que TODAVÍA se van a enviar. Antes se contaban todas
          // las del embarque: a una caja complemento que llegó después se le
          // cotizaba la paquetería de sus hermanas ya despachadas —$462 × 3 =
          // $1,386 cuando lo correcto era una sola caja (TKT-2026-2519)—.
          // El peso también se sumaba completo, así que la tarifa salía de un
          // bulto que no existe.
          //
          // Si TODAS están despachadas se cotiza la solicitada, para no
          // devolver cero cajas al recotizar un embarque ya enviado.
          ? `WITH grupo AS (
                SELECT g.*,
                       (g.dispatched_at IS NULL
                        AND g.status NOT IN ('shipped', 'out_for_delivery', 'delivered')) AS pendiente
                  FROM dhl_shipments g
                 WHERE g.id = $1
                    OR (COALESCE(g.secondary_tracking, '') <> ''
                        AND g.secondary_tracking = (SELECT secondary_tracking FROM dhl_shipments WHERE id = $1))
             ), base AS (
                SELECT * FROM grupo WHERE pendiente
                UNION ALL
                SELECT * FROM grupo
                 WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM grupo WHERE pendiente)
             )
             SELECT COUNT(*)::int AS boxes, COALESCE(SUM(weight_kg), 1) AS weight,
                    COALESCE(MAX(length_cm), 30) AS l, COALESCE(MAX(width_cm), 30) AS w,
                    COALESCE(MAX(height_cm), 30) AS h,
                    (SELECT zip_code FROM addresses WHERE id = $2) AS zip
               FROM base`
          : kind === 'MAR'
          ? `SELECT GREATEST(COALESCE(NULLIF(received_boxes, 0), NULLIF(summary_boxes, 0), 1), 1) AS boxes,
                    COALESCE(NULLIF(weight, 0), NULLIF(summary_weight, 0), 1) AS weight,
                    30 AS l, 30 AS w, 30 AS h,
                    (SELECT zip_code FROM addresses WHERE id = $2) AS zip
               FROM maritime_orders WHERE id = $1`
          : `SELECT COALESCE(total_boxes, 1) AS boxes, COALESCE(weight, 1) AS weight,
                    COALESCE(pkg_length, 30) AS l, COALESCE(width_cm, pkg_width, 30) AS w,
                    COALESCE(height_cm, pkg_height, 30) AS h,
                    (SELECT zip_code FROM addresses WHERE id = $2) AS zip
               FROM packages WHERE id = $1`;
        const dimsRes = await pool.query(dimsSql, [pid, addressId]);
        const d = dimsRes.rows[0] || {};
        const boxesA = Number(d.boxes) || 1;
        const perBoxWeightA = Math.max(0.5, (Number(d.weight) || 1) / boxesA);
        const zip = nationalDeliveryZip || d.zip;
        if (zip) {
          const q = await quotePqtxClientPrice({
            destZipCode: String(zip), packageCount: boxesA,
            weight: perBoxWeightA, length: Number(d.l) || 30,
            width: Number(d.w) || 30, height: Number(d.h) || 30,
            // El origen decide la banda de kilómetros y con ella el precio. En una
            // caja de PO Box lo dice la caja; en DHL/marítimo, la sucursal del asesor.
            packageId: (kind !== 'DHL' && kind !== 'MAR') ? pid : null,
            userId: (req as any).user?.userId || (req as any).user?.id || null,
          });
          pqtxPerBox = (q && q.available && Number(q.pricePerBox) > 0) ? Number(q.pricePerBox) : 400;
        } else {
          pqtxPerBox = 400;
        }
        console.log(`🚚 [Última milla PQTX asesor] ${uid}: $${pqtxPerBox}/caja`);
      } catch (qErr: any) {
        console.warn(`[Última milla PQTX asesor] fallback $400 para ${uid}:`, qErr?.message);
        pqtxPerBox = 400;
      }
    }

    // 🚚 Tarifa fija por paquete configurada en el catálogo de paqueterías.
    // "Entregax Local" (entregax_pobox) se dio de alta el 5-ago con $99 por
    // paquete y gratis desde 3, pero price_per_package / free_from_qty solo se
    // leían y escribían en el panel de admin: ningún flujo de cobro los
    // consultaba, así que el envío local NUNCA se cobró en 103 guías.
    // Lo reportó Jaqueline Minero con la guía US-4157064725 (tarea 317).
    // Se resuelve leyendo el catálogo, así aplica a cualquier paquetería que
    // se configure igual sin tocar código.
    if (carrierKey && !isCollectBool && pqtxPerBox <= 0) {
      try {
        const tarifa = await pool.query(
          `SELECT price_per_package, free_from_qty
             FROM carrier_service_options
            WHERE carrier_key = $1 AND is_active = TRUE
              AND price_per_package IS NOT NULL
            LIMIT 1`,
          [carrierKey]
        );
        const precioPorPaquete = Number(tarifa.rows[0]?.price_per_package) || 0;
        if (precioPorPaquete > 0) {
          // Cuántas cajas trae el embarque: define si aplica el "gratis desde".
          const kindT = String(uid).substring(0, String(uid).indexOf('-'));
          const idT = parseInt(String(uid).substring(String(uid).indexOf('-') + 1));
          let cajas = 1;
          if (kindT === 'PKG') {
            // Cuántas cajas tiene el cliente POR ENTREGAR, no cuántas trae esta
            // guía sola.
            //
            // Antes se leía `total_boxes` de la guía. En PO Box USA cada guía
            // US- es UNA caja, así que el contador valía 1 siempre y el "gratis
            // desde 3" nunca se alcanzaba: S802 tenía 667 cajas recibidas y las
            // 667 salieron a $99 — $66,033 de última milla sobre una venta de
            // USD 13,954 (tarea 530).
            //
            // Se cuenta lo PENDIENTE y no lo ya asignado a la dirección: la
            // asignación masiva va guía por guía, así que contar lo asignado
            // haría que las primeras pagaran y las últimas salieran gratis
            // según el orden en que se procesaron.
            const c = await pool.query(
              `SELECT COALESCE(SUM(GREATEST(COALESCE(p.total_boxes, 1), 1)), 1)::int AS n
                 FROM packages p
                WHERE p.user_id = (SELECT user_id FROM packages WHERE id = $1)
                  AND p.service_type = (SELECT service_type FROM packages WHERE id = $1)
                  AND p.master_id IS NULL
                  AND COALESCE(p.client_paid, false) = false
                  AND p.status::text NOT IN ('delivered', 'shipped')`,
              [idT]);
            cajas = Number(c.rows[0]?.n) || 1;
          } else if (kindT === 'DHL') {
            const c = await pool.query(
              `SELECT COUNT(*)::int AS n FROM dhl_shipments g
                WHERE g.id = $1
                   OR (COALESCE(g.secondary_tracking,'') <> ''
                       AND g.secondary_tracking = (SELECT secondary_tracking FROM dhl_shipments WHERE id = $1))`,
              [idT]);
            cajas = Number(c.rows[0]?.n) || 1;
          }
          const gratisDesde = Number(tarifa.rows[0]?.free_from_qty) || 0;
          const esGratis = gratisDesde > 0 && cajas >= gratisDesde;
          pqtxPerBox = esGratis ? 0 : precioPorPaquete;
          if (esGratis) gratisNacional = true;
          console.log(
            `🚚 [Tarifa por paquete] ${uid} carrier=${carrierKey} cajas=${cajas} ` +
            `precio=$${precioPorPaquete}/paquete gratisDesde=${gratisDesde || '—'} → ` +
            (esGratis ? 'GRATIS' : `$${pqtxPerBox}/caja`)
          );
        }
      } catch (e: any) {
        console.warn(`[Tarifa por paquete] no se pudo resolver para ${carrierKey}:`, e?.message);
      }
    }

    /**
     * Precio fijo por caja de la etiqueta del catálogo (Evisa Prepagado "$400",
     * Estafeta "$99"). Arriba solo se cobraba si la paquetería tenía
     * price_per_package; Evisa Prepagado solo tiene price_label y se guardaba
     * en $0 cuando la asignaba el asesor (S1202, tarea 596). El panel del
     * cliente ya cobraba con esta misma etiqueta. Etiquetas en dólares no.
     */
    if (carrierKey && !isCollectBool && !gratisNacional && pqtxPerBox <= 0) {
      try {
        const et = await pool.query(
          `SELECT price_label FROM carrier_service_options
            WHERE carrier_key = $1 AND is_active = TRUE AND COALESCE(allows_collect, false) = false
            LIMIT 1`, [carrierKey]);
        const label = String(et.rows[0]?.price_label || '').trim();
        if (/^\$\s*[\d,]+(\.\d+)?\s*(mxn)?$/i.test(label)) {
          pqtxPerBox = parseFloat(label.replace(/[^0-9.]/g, '')) || 0;
          console.log(`💳 [Precio fijo asesor] ${uid} carrier=${carrierKey} → $${pqtxPerBox}/caja`);
        }
      } catch (e: any) {
        console.warn(`[Precio fijo asesor] no se pudo leer la etiqueta de ${carrierKey}:`, e?.message);
      }
    }


    // Parse uid
    const uidStr = String(uid);
    const dashIdx = uidStr.indexOf('-');
    const type = uidStr.substring(0, dashIdx);
    const rawId = uidStr.substring(dashIdx + 1);
    const shipmentId = parseInt(rawId);
    if (!shipmentId) return res.status(400).json({ error: 'uid inválido' });

    const baseUrl = `${(req as any).protocol}://${(req as any).get('host')}`;

    /**
     * Deja registro de los archivos adjuntos de la guía.
     *
     * Estaba escrito solo dentro de la rama PKG y con 'PKG' fijo, así que en una
     * guía DHL o marítima el archivo se subía a S3 y no quedaba ni una fila que
     * apuntara a él: el asesor lo cargaba, el sistema le decía que todo bien y
     * el documento no volvía a aparecer nunca (tarea 606). Los clientes de
     * Christian tienen 62 guías DHL y 140 marítimas.
     *
     * También guarda TODOS los archivos, no solo el primero. multer acepta
     * hasta 15 por campo y se guardaba únicamente el [0]; los demás quedaban en
     * S3 sin referencia.
     */
    const guardarAdjuntos = async (tipoGuia: 'PKG' | 'MAR' | 'DHL') => {
      try {
        const fileUrl = (f: any) => (f as any).location || `${baseUrl}/uploads/delivery/${f.filename}`;
        const grupos: Array<[string, any[]]> = [
          ['factura_embarque', (files?.factura || []) as any[]],
          ['guia_externa', (files?.guiaExterna || []) as any[]],
        ];
        for (const [docType, lista] of grupos) {
          for (const f of lista) {
            await pool.query(
              `INSERT INTO package_documents (package_id, shipment_type, uploaded_by, doc_type, file_url, original_filename)
               VALUES ($1, $2, $3, $4, $5, $6)`,
              [shipmentId, tipoGuia, advisorId, docType, fileUrl(f), f.originalname]
            );
          }
        }
      } catch (docErr) {
        console.warn('[assignAdvisorShipmentInstructions] No se pudo guardar documento adjunto:', docErr);
      }
    };

    let clientId: number;

    if (type === 'PKG') {
      // Verify package belongs to an advisor's client
      const pkgCheck = await pool.query(`
        SELECT p.id, p.user_id FROM packages p
        JOIN users u ON p.user_id = u.id
        WHERE p.id = $1 AND (u.advisor_id = $2 OR u.referred_by_id = $2 OR p.user_id = $2)
      `, [shipmentId, advisorId]);
      if (pkgCheck.rows.length === 0) return res.status(403).json({ error: 'Paquete no encontrado o sin permiso' });
      clientId = pkgCheck.rows[0].user_id;

      // Verify address belongs to same user
      const addrCheck = await pool.query(
        `SELECT id FROM addresses WHERE id = $1 AND user_id = $2`, [addressId, clientId]
      );
      if (addrCheck.rows.length === 0) return res.status(403).json({ error: 'Dirección no válida para este cliente' });

      const ocurreZip = (carrierKey === 'paquete_express' && nationalDeliveryZip) ? String(nationalDeliveryZip).trim() : null;

      // 🚚 Regla eVISA: TDI Aéreo (CDMX) hacia la zona metro de Monterrey se
      // despacha por pagado (EntregaX lo paga; eVISA dispersa en MTY).
      // Si el asesor eligió EntregaX Local MTY (o eVISA), guardamos el carrier
      // como 'evisa_pre' SIN costo (incluido en el flete). Solo aplica a TDI Aéreo.
      let effCarrier = carrierKey || null;
      let forceEvisaZero = false;
      {
        const info = await pool.query(
          `SELECT (p.child_no ILIKE 'AIR%' OR p.tracking_internal ILIKE 'CN-%' OR p.china_receipt_id IS NOT NULL) AS is_air,
                  UPPER(COALESCE(p.service_type::text, '')) AS service_type,
                  (SELECT zip_code FROM addresses WHERE id = $2) AS zip
             FROM packages p WHERE p.id = $1`, [shipmentId, addressId]);
        const isAir = info.rows[0]?.is_air === true;
        const zip = info.rows[0]?.zip;

        // ✈️ El aéreo China no sale por cobrar: esa entrega ya va dentro del
        // flete aéreo —es la misma razón por la que, tres líneas más abajo,
        // Paquete Express se cobra en $0— y volverla a cobrar en la puerta es
        // cobrarla dos veces. La regla vive en porCobrarAereo.ts; el panel del
        // cliente y el portal web tienen la misma. 11 guías aéreas salieron por
        // cobrar desde aquí (TKT-2026-3713).
        if (isCollectBool && esAereoChina(info.rows[0]?.service_type)) {
          console.warn(`[Instrucciones asesor] por cobrar rechazado en aéreo: packages/${shipmentId}`);
          return res.status(400).json({ error: MOTIVO_SIN_POR_COBRAR });
        }
        const localish = ['local', 'entregax_local_mty', 'entregax_local', 'evisa_pre', 'evisapre']
          .includes(String(carrierKey || '').toLowerCase());
        if (isAir && localish && await isMtyMetroZip(zip)) {
          effCarrier = 'evisa_pre';
          forceEvisaZero = true;
          pqtxPerBox = 0;
        }
        // 🛬 Aéreo China / TDI Express se venden como "todo incluido": la última
        // milla por Paquete Express YA va dentro de la tarifa aérea y no se
        // cobra aparte. Los tres paneles (cliente web, cliente móvil y el propio
        // panel del asesor) muestran "✓ INCLUIDO", pero este handler cobraba
        // igual: cuando el front no mandaba costo, caía al fallback de $400/caja.
        // Por eso el mismo embarque salía en $0 si lo asignaba el cliente y con
        // flete si lo asignaba el asesor.
        // La última milla de estos servicios se despacha por Paquete Express O
        // por eVISA Prepagado (TDI Express foráneo sale mucho por eVISA). Antes
        // solo se eximía paquete_express, así que una guía TDI Express asignada
        // por eVISA a destino foráneo cobraba $400/caja de más aunque la última
        // milla ya vaya incluida en la tarifa (TDI Express foráneo por eVISA
        // cobraba flete nacional indebido). fleteDePqtxDeLaGuia ya exime TDI
        // con cualquier carrier; este path se alinea. NO toca DHL: su eVISA
        // prepagado ($400) es cobro real, pero su svc es AA_DHL (no entra aquí).
        const svc = String(info.rows[0]?.service_type || '').toUpperCase();
        const ckUltimaMilla = String(carrierKey || '').toLowerCase();
        const esCarrierUltimaMilla = ckUltimaMilla === 'paquete_express'
          || ckUltimaMilla === 'evisa_pre' || ckUltimaMilla === 'evisapre';
        const pqtxIncluido = (svc === 'AIR_CHN_MX' || svc === 'TDI_EXPRESS' || isAir)
          && esCarrierUltimaMilla;
        if (pqtxIncluido) {
          forceEvisaZero = true;   // fuerza national_shipping_cost = 0
          pqtxPerBox = 0;
          console.log(`🛬 [Última milla incluida] ${uid} servicio=${svc || 'AIR'} carrier=${ckUltimaMilla} → sin cobro extra`);
        }
      }

      // 🏪 Pick Up en mostrador: la caja NO viaja a Monterrey, así que el flete
      // PO Box no existe en esa guía. Lo único que se cobra es la maniobra de
      // $3 USD por caja. Esta rama ya existía en el panel del cliente
      // (packageController), pero NO aquí: asignando desde el panel del asesor
      // el carrier se guardaba como 'pickup', los $3 se escribían como si fueran
      // pesos y assigned_cost_mxn conservaba el flete completo — la orden salía
      // en $9,101.13 en vez de ~$52 (US-9560882657, tarea 291).
      const _ckPickup = String(carrierKey || '').toLowerCase().replace(/[\s-]+/g, '_');
      const esPickup = _ckPickup === 'pickup' || _ckPickup === 'pick_up'
        || _ckPickup.startsWith('pickup_') || _ckPickup.startsWith('pick_up_');
      if (esPickup) {
        const tcRes = await pool.query(
          "SELECT tipo_cambio_final FROM exchange_rate_config WHERE servicio = 'pobox_usa' AND estado = TRUE LIMIT 1");
        const tcPickup = parseFloat(tcRes.rows[0]?.tipo_cambio_final) || 18.00;
        const datos = await pool.query(
          `SELECT GREATEST(COALESCE(total_boxes, 1), 1) AS cajas, COALESCE(monto_pagado, 0) AS pagado
             FROM packages WHERE id = $1`, [shipmentId]);
        const cajasPickup = Number(datos.rows[0]?.cajas) || 1;
        const totalPickup = 3 * cajasPickup * tcPickup;
        const pagadoPickup = Number(datos.rows[0]?.pagado) || 0;
        const saldoPickup = Math.max(0, Math.round((totalPickup - pagadoPickup) * 100) / 100);
        await pool.query(
          `UPDATE packages SET
             assigned_address_id = $1,
             status = 'ready_pickup',
             carrier = 'Pick Up Hidalgo TX',
             national_carrier = 'pickup_hidalgo',
             national_shipping_cost = $2,
             assigned_cost_mxn = $2,
             saldo_pendiente = $3,
             client_paid = ($3 <= 0.01),
             needs_instructions = false,
             is_collect = FALSE,
             collect_carrier = NULL,
             instructions_assigned_by_id = $4,
             instructions_assigned_at = COALESCE(instructions_assigned_at, NOW())
           WHERE id = $5`,
          [addressId, totalPickup.toFixed(2), saldoPickup, advisorId, shipmentId]);
        console.log(`🏪 [Pick Up asesor] ${uid}: ${cajasPickup} caja(s) × $3 USD × TC $${tcPickup} = $${totalPickup.toFixed(2)} MXN (sin flete PO Box)`);
        return res.json({ success: true, pickup: true, total_mxn: Number(totalPickup.toFixed(2)) });
      }

      await pool.query(
        `UPDATE packages SET
          assigned_address_id = $1,
          carrier = $2,
          national_carrier = $2,
          is_collect = $3,
          collect_carrier = $4,
          wants_factura_paqueteria = $5,
          national_delivery_zip = COALESCE($8, national_delivery_zip),
          -- Paquetería "por cobrar" (collect): el cliente paga al transportista al
          -- recibir → nuestro flete nacional debe ser 0 (no cobrarlo en la orden).
          -- Un REPACK es UNA caja física: total_boxes guarda cuántas guías consolidó
          -- (igual que en el panel del cliente).
          national_shipping_cost = CASE WHEN $10::boolean THEN 0 WHEN $9::numeric > 0 THEN $9::numeric * (CASE WHEN tracking_internal ILIKE 'US-REPACK-%' THEN 1 ELSE COALESCE(total_boxes, 1) END) ELSE national_shipping_cost END,
          -- Si el paquete aún no tiene sucursal, derivarla de su status
          -- (received_mty → CEDIS MTY, received_cdmx → CDMX), para que aparezca
          -- en las Salidas de Paquetería del repartidor de ese CEDIS.
          current_branch_id = COALESCE(current_branch_id, (
            SELECT b.id FROM branches b
             WHERE LOWER(b.code) = REPLACE(LOWER(status::text), 'received_', '') LIMIT 1
          )),
          instructions_assigned_by_id = $7,
          -- Sellar TAMBIÉN la fecha/hora: sin esto, el rastreo mostraba quién
          -- asignó las instrucciones pero nunca cuándo (assignedAt llegaba NULL).
          instructions_assigned_at = COALESCE(instructions_assigned_at, NOW())
         WHERE id = $6`,
        [addressId, effCarrier, isCollectBool, isCollectBool ? effCarrier : null, wantsFacturaBool, shipmentId, advisorId, ocurreZip, pqtxPerBox, (isCollectBool || forceEvisaZero || gratisNacional)]
      );

      // Propagar instrucciones a cajas hijas del mismo master (multipieza)
      // Ej: US-2045325393-1, US-2045325393-2 → reciben el mismo assigned_address_id
      const masterPkg = await pool.query(`SELECT tracking_internal FROM packages WHERE id = $1`, [shipmentId]);
      if (masterPkg.rows.length > 0) {
        const masterTracking = masterPkg.rows[0].tracking_internal;
        if (masterTracking) {
          await pool.query(
            `UPDATE packages SET
              assigned_address_id = $1,
              carrier = $2,
              national_carrier = $2,
              is_collect = $3,
              collect_carrier = $4,
              wants_factura_paqueteria = $5,
              national_delivery_zip = COALESCE($8, national_delivery_zip),
              national_shipping_cost = CASE WHEN $10::boolean THEN 0 WHEN $9::numeric > 0 THEN $9::numeric * COALESCE(total_boxes, 1) ELSE national_shipping_cost END,
              current_branch_id = COALESCE(current_branch_id, (
                SELECT b.id FROM branches b
                 WHERE LOWER(b.code) = REPLACE(LOWER(status::text), 'received_', '') LIMIT 1
              )),
              instructions_assigned_by_id = $6,
              instructions_assigned_at = COALESCE(instructions_assigned_at, NOW())
             WHERE tracking_internal ~ ('^' || $7 || '-\\d{1,4}$')
               AND assigned_address_id IS NULL`,
            [addressId, effCarrier, isCollectBool, isCollectBool ? effCarrier : null, wantsFacturaBool, advisorId, masterTracking, ocurreZip, pqtxPerBox, (isCollectBool || forceEvisaZero || gratisNacional)]
          );
        }
      }
      await guardarAdjuntos('PKG');
      // LOGGING TEMPORAL (tarea 1181): cazar si quedó sin flete sellado.
      try {
        const { logFleteCeroSiAplica } = require('./packageController');
        await logFleteCeroSiAplica(pool, shipmentId, 'assignAdvisorShipmentInstructions');
      } catch { /* no-op */ }

      // 🧮 Resellar el SALDO PO Box tras asignar (tarea 1206, TKT-2026-4161).
      // El UPDATE de arriba sella national_shipping_cost (el flete) pero NO
      // recalculaba assigned_cost_mxn ni saldo_pendiente, así que el saldo se
      // quedaba en la base sin el flete. La orden de pago lee ese saldo, por eso
      // la pantalla de instrucciones mostraba el flete pero la orden salía sin él
      // (US-4540013590: se veía $1,274.90 y la orden salió en $598.90, justo los
      // $676 del flete). Se recalcula con la MISMA cuenta canónica que usa la
      // orden (base + flete + GEX + ajustes), solo para PO Box.
      try {
        const svcRow = (await pool.query(
          `SELECT UPPER(COALESCE(service_type::text, '')) AS svc FROM packages WHERE id = $1`, [shipmentId])).rows[0];
        if (String(svcRow?.svc || '') === 'POBOX_USA') {
          // Red de seguridad: si es Paquete Express pagado y quedó SIN flete
          // sellado (national_shipping_cost en 0), sellarlo ahora con la misma
          // cotización (piso $400/caja) que usa la generación de guía (fix 1175).
          // Así el saldo de abajo ya lo incluye aunque el sellado de arriba no
          // haya corrido (p. ej. carrier normalizado distinto).
          try {
            const cur = (await pool.query(
              `SELECT national_carrier, is_collect, COALESCE(national_shipping_cost, 0) AS flete,
                      COALESCE(total_boxes, 1) AS cajas, assigned_address_id, user_id
                 FROM packages WHERE id = $1`, [shipmentId])).rows[0];
            const norm = String(cur?.national_carrier || '').toLowerCase().replace(/[_\s]+/g, '');
            if (cur && norm === 'paqueteexpress' && !cur.is_collect && !(Number(cur.flete) > 0)) {
              const { fleteDePqtxDeLaGuia } = require('./packageController');
              const cajas = Math.max(1, parseInt(cur.cajas, 10) || 1);
              const flete = Number(await fleteDePqtxDeLaGuia(
                pool, shipmentId, cur.assigned_address_id || null, cajas, cur.user_id || null));
              if (flete > 0) {
                await pool.query(
                  `UPDATE packages SET national_shipping_cost = $2, updated_at = NOW()
                    WHERE id = $1 AND COALESCE(national_shipping_cost, 0) = 0`, [shipmentId, flete]);
                console.log(`🚚 [Flete PO Box asesor] ${uid}: sellado faltante $${flete}`);
              }
            }
          } catch (e2: any) {
            console.warn(`[Flete PO Box asesor] no se pudo sellar el flete de ${uid}:`, e2?.message);
          }

          const { totalCanonicoDeOrden } = require('./totalDeOrden');
          const row = (await pool.query(
            `SELECT COALESCE(NULLIF(registered_exchange_rate, 0), 0) AS tc, COALESCE(monto_pagado, 0) AS pagado
               FROM packages WHERE id = $1`, [shipmentId])).rows[0] || {};
          const canon = await totalCanonicoDeOrden(pool, [shipmentId], null, Number(row.tc) || 0);
          if (canon && canon.total > 0) {
            const pagado = Number(row.pagado) || 0;
            const saldo = Math.max(0, Math.round((canon.total - pagado) * 100) / 100);
            await pool.query(
              `UPDATE packages
                  SET assigned_cost_mxn = $2,
                      saldo_pendiente = $3,
                      client_paid = ($3 <= 0.01),
                      updated_at = NOW()
                WHERE id = $1`,
              [shipmentId, canon.total, saldo]);
            console.log(`🧮 [Saldo PO Box asesor] ${uid}: total $${canon.total} (base ${canon.base} + flete ${canon.flete} + gex ${canon.gex} + ajustes ${canon.ajustes}) → saldo $${saldo}`);
          }
        }
      } catch (e: any) {
        console.warn(`[Saldo PO Box asesor] no se pudo recalcular el saldo de ${uid}:`, e?.message);
      }
    } else if (type === 'MAR') {
      const marCheck = await pool.query(`
        SELECT mo.id, mo.user_id FROM maritime_orders mo
        JOIN users u ON mo.user_id = u.id
        WHERE mo.id = $1 AND (u.advisor_id = $2 OR u.referred_by_id = $2 OR mo.user_id = $2)
      `, [shipmentId, advisorId]);
      if (marCheck.rows.length === 0) return res.status(403).json({ error: 'Orden marítima no encontrada o sin permiso' });
      clientId = marCheck.rows[0].user_id;

      const addrCheck = await pool.query(
        `SELECT id FROM addresses WHERE id = $1 AND user_id = $2`, [addressId, clientId]
      );
      if (addrCheck.rows.length === 0) return res.status(403).json({ error: 'Dirección no válida para este cliente' });

      // Mismo caso que DHL: guardar también paquetería nacional y costo. Antes
      // solo se escribía delivery_address_id y la última milla quedaba en $0
      // cuando las instrucciones las asignaba el asesor (TKT-2026-2266).
      const marBoxesRes = await pool.query(
        `SELECT GREATEST(COALESCE(NULLIF(received_boxes, 0), NULLIF(summary_boxes, 0), 1), 1)::int AS boxes
           FROM maritime_orders WHERE id = $1`, [shipmentId]);
      const marBoxes = Number(marBoxesRes.rows[0]?.boxes) || 1;
      const marCostTotal = isCollectBool ? 0 : pqtxPerBox * marBoxes;
      await pool.query(
        `UPDATE maritime_orders SET
            delivery_address_id = $1,
            national_carrier = COALESCE($3, national_carrier),
            national_shipping_cost = CASE
              WHEN $4::boolean THEN 0
              WHEN $5::numeric > 0 THEN $5::numeric
              ELSE national_shipping_cost END,
            instructions_assigned_at = COALESCE(instructions_assigned_at, NOW())
          WHERE id = $2`,
        [addressId, shipmentId, carrierKey || null, isCollectBool, marCostTotal]
      );
      console.log(`🚢 [Instrucciones asesor MAR] ${uid} carrier=${carrierKey || '-'} collect=${isCollectBool} costo=$${marCostTotal}`);
      await guardarAdjuntos('MAR');
    } else if (type === 'DHL') {
      const dhlCheck = await pool.query(`
        SELECT ds.id, ds.user_id FROM dhl_shipments ds
        JOIN users u ON ds.user_id = u.id
        WHERE ds.id = $1 AND (u.advisor_id = $2 OR u.referred_by_id = $2 OR ds.user_id = $2)
      `, [shipmentId, advisorId]);
      if (dhlCheck.rows.length === 0) return res.status(403).json({ error: 'Envío DHL no encontrado o sin permiso' });
      clientId = dhlCheck.rows[0].user_id;

      const addrCheck = await pool.query(
        `SELECT id FROM addresses WHERE id = $1 AND user_id = $2`, [addressId, clientId]
      );
      if (addrCheck.rows.length === 0) return res.status(403).json({ error: 'Dirección no válida para este cliente' });

      // Un master DHL agrupa varias guías (mismo secondary_tracking). El uid es el
      // MIN(id) del grupo, así que hay que asignar la dirección a TODAS las guías
      // del master; si no, has_instructions (BOOL_AND) queda false y parece que no
      // guardó. Para una guía suelta (sin secondary_tracking) solo actualiza esa.
      //
      // Además del address hay que persistir la paquetería nacional y su costo:
      // este handler solo guardaba delivery_address_id, así que cuando el ASESOR
      // asignaba instrucciones el flete nacional nunca se generaba (el flujo del
      // cliente sí lo hace, en packageController case 'dhl') y la guía se cobraba
      // sin última milla — TKT-2026-2266.
      //
      // Cada fila de dhl_shipments es una caja, así que el costo por caja se
      // escribe tal cual en cada fila; el panel suma national_cost_mxn del grupo.
      // "Por cobrar" (collect) → costo 0: lo paga el cliente al transportista.
      let dhlCarrier: string | null = carrierKey || null;
      let dhlCollect = isCollectBool;
      let dhlCostPerBox = isCollectBool ? 0 : pqtxPerBox;
      // 🚚 eVISA en DHL es SIEMPRE prepagado ($400), nunca "Por cobrar" (tarea
      // 1217). El catálogo tiene dos eVISA para DHL: 'evisa' (collect, $0) y
      // 'evisa_pre' ($400). Si el asesor elige cualquiera de las dos, para DHL se
      // normaliza a 'evisa_pre' y se cobra la tarifa del catálogo: eVISA no admite
      // por cobrar en DHL, así la guía nunca queda en $0 y el renglón de última
      // milla aparece en toda orden que la consuma. Raíz del patrón de 1209/1211.
      const ckNormDhl = String(carrierKey || '').toLowerCase().replace(/[_\s]+/g, '');
      if (ckNormDhl === 'evisa' || ckNormDhl === 'evisapre') {
        dhlCarrier = 'evisa_pre';
        dhlCollect = false;
        if (dhlCostPerBox <= 0) {
          try {
            const etEv = await pool.query(
              `SELECT price_label FROM carrier_service_options WHERE carrier_key = 'evisa_pre' LIMIT 1`);
            dhlCostPerBox = parseFloat(String(etEv.rows[0]?.price_label || '').replace(/[^0-9.]/g, '')) || 400;
          } catch { dhlCostPerBox = 400; }
        }
      }
      await pool.query(
        `UPDATE dhl_shipments SET
            delivery_address_id = $1,
            national_carrier = COALESCE($3, national_carrier),
            national_cost_mxn = CASE
              WHEN $4::boolean THEN 0
              WHEN $5::numeric > 0 THEN $5::numeric
              ELSE national_cost_mxn END,
            total_cost_mxn = ROUND(
              COALESCE(import_cost_usd, 0)::numeric * COALESCE(exchange_rate, 0)::numeric
              + COALESCE(import_tax_mxn, 0)::numeric
              + CASE
                  WHEN $4::boolean THEN 0
                  WHEN $5::numeric > 0 THEN $5::numeric
                  ELSE COALESCE(national_cost_mxn, 0) END::numeric, 2),
            updated_at = NOW()
          WHERE id = $2
             OR (COALESCE(secondary_tracking, '') <> ''
                 AND secondary_tracking = (SELECT secondary_tracking FROM dhl_shipments WHERE id = $2))`,
        [addressId, shipmentId, dhlCarrier, dhlCollect, dhlCostPerBox]
      );
      console.log(`🚚 [Instrucciones asesor DHL] ${uid} carrier=${dhlCarrier || '-'} collect=${dhlCollect} costo/caja=$${dhlCostPerBox}`);
      await guardarAdjuntos('DHL');
    } else {
      return res.status(400).json({ error: `Tipo de envío no soportado: ${type}` });
    }

    // Save carrier preference in address carrier_config
    if (carrierKey && serviceKey) {
      await pool.query(
        `UPDATE addresses SET carrier_config = COALESCE(carrier_config, '{}'::jsonb) || $1::jsonb WHERE id = $2`,
        [JSON.stringify({ [serviceKey]: carrierKey }), addressId]
      );
    }

    res.json({ success: true, message: 'Instrucciones asignadas correctamente' });
  } catch (error) {
    console.error('Error assignAdvisorShipmentInstructions:', error);
    res.status(500).json({ error: 'Error al asignar instrucciones' });
  }
};

// ─── Asignar cliente a paquete sin cliente ───
// PUT /api/advisor/packages/:packageId/assign-client
export const assignClientToPackage = async (req: Request, res: Response): Promise<any> => {
  try {
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    const packageId = req.params.packageId as string;
    const { clientId } = req.body;
    if (!clientId) return res.status(400).json({ error: 'clientId requerido' });

    // Verificar que el cliente pertenece al asesor
    const clientCheck = await pool.query(
      `SELECT id, full_name, box_id FROM users
       WHERE id = $1 AND role = 'client'
         AND (advisor_id = $2 OR referred_by_id = $2)`,
      [clientId, advisorId]
    );
    if (clientCheck.rows.length === 0) {
      return res.status(403).json({ error: 'Cliente no pertenece a este asesor' });
    }

    const client = clientCheck.rows[0];

    // El paquete debe existir y no tener cliente asignado
    const pkgCheck = await pool.query(
      `SELECT id, tracking_internal, master_id FROM packages WHERE id = $1 AND user_id IS NULL`,
      [packageId]
    );
    if (pkgCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Paquete no encontrado o ya tiene cliente asignado' });
    }

    // Asignar user_id y box_id a TODO el grupo master/hijas. Si se escaneó una
    // hija, resolver el id del master para no dejar master e hijas con dueños
    // distintos (el panel del cliente muestra el master).
    const groupMasterId = pkgCheck.rows[0].master_id || parseInt(packageId);
    await pool.query(
      `UPDATE packages SET user_id = $1, box_id = $2, updated_at = NOW()
       WHERE id = $3 OR master_id = $3`,
      [client.id, client.box_id, groupMasterId]
    );

    res.json({
      success: true,
      message: `Cliente ${client.full_name} asignado correctamente`,
      client: { id: client.id, fullName: client.full_name, boxId: client.box_id },
    });
  } catch (error) {
    console.error('Error assignClientToPackage:', error);
    res.status(500).json({ error: 'Error al asignar cliente' });
  }
};

/**
 * GET /api/advisor/shipment/:uid
 * Detalle unificado para PKG / MAR / DHL
 */
/**
 * GET /api/advisor/shipments/:uid/documentos
 *
 * Los archivos ya cargados de una guia. Se subian y no se volvian a ver: el
 * asesor no tenia como saber si ya habia subido la guia de paqueteria y las
 * cargaba otra vez (tarea 606).
 */
export const getAdvisorShipmentDocs = async (req: Request, res: Response): Promise<any> => {
  try {
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });
    await asegurarColumna('package_documents', 'shipment_type', "VARCHAR(8) NOT NULL DEFAULT 'PKG'");
    await asegurarColumna('package_documents', 'deleted_at', 'TIMESTAMPTZ');

    const uid = String(req.params.uid || '');
    const [tipo, idTxt] = uid.split('-');
    const id = parseInt(idTxt || '', 10);
    if (!id || !tipo) return res.status(400).json({ error: 'Guia no valida' });

    // Que la guia sea de un cliente suyo: los documentos llevan datos del envio.
    const tabla = tipo === 'DHL' ? 'dhl_shipments' : tipo === 'MAR' ? 'maritime_orders' : 'packages';
    const dueno = await pool.query(
      `SELECT 1 FROM ${tabla} t JOIN users u ON u.id = t.user_id
        WHERE t.id = $1 AND (u.advisor_id = $2 OR u.referred_by_id = $2) LIMIT 1`,
      [id, advisorId]);
    if (!dueno.rowCount) return res.status(403).json({ error: 'Guia no encontrada o sin permiso' });

    const r = await pool.query(
      `SELECT d.id, d.doc_type, d.original_filename, d.file_url, d.created_at,
              u.full_name AS subido_por
         FROM package_documents d
         LEFT JOIN users u ON u.id = d.uploaded_by
        WHERE d.package_id = $1 AND COALESCE(d.shipment_type, 'PKG') = $2
          AND d.deleted_at IS NULL
        ORDER BY d.created_at DESC`,
      [id, tipo === 'DHL' ? 'DHL' : tipo === 'MAR' ? 'MAR' : 'PKG']);

    const documentos = await Promise.all(r.rows.map(async (d) => ({
      id: d.id,
      tipo: d.doc_type,
      // El nombre venia con %20 y demas de la URL; se muestra legible.
      nombre: decodeURIComponent(String(d.original_filename || '')).replace(/\+/g, ' '),
      url: await signS3UrlIfNeeded(d.file_url, 3600),
      subido_por: d.subido_por,
      fecha: d.created_at,
    })));
    res.json({ documentos });
  } catch (e: any) {
    console.error('[advisor] documentos de la guia:', e?.message);
    res.status(500).json({ error: 'No se pudieron cargar los archivos' });
  }
};
/**
 * Subir factura, constancia o guía de paquetería a una guía YA instruida.
 *
 * Hasta ahora los documentos solo entraban por las dos rutas que asignan
 * instrucciones, y el bloque para subirlos vive dentro de ese diálogo. Pero los
 * papeles casi nunca están listos en ese momento: la factura y la constancia se
 * consiguen después de cotizar, que es justo lo que reportó Christian
 * (CJD-2026-0027, tarea 714).
 *
 * El único camino era volver a guardar instrucciones, y eso RECOTIZA: el
 * backend recalcula assigned_cost_mxn y saldo_pendiente con el precio que mande
 * la pantalla, así que subir un PDF podía cambiarle el monto al cliente si la
 * tarifa se movió. Por eso este endpoint va aparte y NO toca instrucciones ni
 * costos: solo guarda archivos.
 */
/**
 * DELETE /api/advisor/shipments/:uid/documentos/:docId
 *
 * Quita un archivo subido por error. Lo pidió Christian González en la tarea
 * 715: "poder eliminar un archivo cargado erróneamente y subir el correcto".
 *
 * Se borra en BLANDO. Un documento fiscal es evidencia: si alguien reclama qué
 * factura se usó en un embarque, un DELETE real deja la pregunta sin respuesta
 * y sin forma de saber quién lo quitó. El archivo deja de verse y de contar,
 * pero queda la huella.
 */
export const borrarAdvisorShipmentDoc = async (req: Request, res: Response): Promise<any> => {
  try {
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });
    await asegurarColumna('package_documents', 'shipment_type', "VARCHAR(8) NOT NULL DEFAULT 'PKG'");
    await asegurarColumna('package_documents', 'deleted_at', 'TIMESTAMPTZ');
    await asegurarColumna('package_documents', 'deleted_by', 'INTEGER');

    const uid = String(req.params.uid || '');
    const [tipo, idTxt] = uid.split('-');
    const id = parseInt(idTxt || '', 10);
    const docId = parseInt(String(req.params.docId || ''), 10);
    if (!id || !tipo || !docId) return res.status(400).json({ error: 'Datos incompletos' });

    // Mismo candado que para verlos y subirlos: la guía tiene que ser de un
    // cliente suyo. Sin esto, con el id del documento se podría borrar el de
    // cualquier otro asesor.
    const tabla = tipo === 'DHL' ? 'dhl_shipments' : tipo === 'MAR' ? 'maritime_orders' : 'packages';
    const dueno = await pool.query(
      `SELECT 1 FROM ${tabla} t JOIN users u ON u.id = t.user_id
        WHERE t.id = $1 AND (u.advisor_id = $2 OR u.referred_by_id = $2) LIMIT 1`,
      [id, advisorId]);
    if (!dueno.rowCount) return res.status(403).json({ error: 'Guia no encontrada o sin permiso' });

    // El documento tiene que ser DE ESA GUÍA, no solo existir.
    const r = await pool.query(
      `UPDATE package_documents
          SET deleted_at = NOW(), deleted_by = $3
        WHERE id = $1 AND package_id = $2
          AND COALESCE(shipment_type, 'PKG') = $4
          AND deleted_at IS NULL
        RETURNING doc_type, original_filename`,
      [docId, id, advisorId, tipo === 'DHL' ? 'DHL' : tipo === 'MAR' ? 'MAR' : 'PKG']);
    if (!r.rowCount) return res.status(404).json({ error: 'El archivo no existe o ya se habia quitado' });

    console.log(`[advisor] asesor ${advisorId} quitó el documento ${docId} (${r.rows[0].doc_type}) de ${uid}`);
    res.json({ ok: true, quitado: r.rows[0].original_filename || null });
  } catch (e: any) {
    console.error('[advisor] borrar documento:', e?.message);
    res.status(500).json({ error: 'No se pudo quitar el archivo' });
  }
};

export const subirAdvisorShipmentDocs = async (req: Request, res: Response): Promise<any> => {
  try {
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });
    await asegurarColumna('package_documents', 'shipment_type', "VARCHAR(8) NOT NULL DEFAULT 'PKG'");

    const uid = String(req.params.uid || '');
    const [tipo, idTxt] = uid.split('-');
    const id = parseInt(idTxt || '', 10);
    if (!id || !tipo) return res.status(400).json({ error: 'Guia no valida' });

    // Mismo candado que para verlos: la guía tiene que ser de un cliente suyo.
    const tabla = tipo === 'DHL' ? 'dhl_shipments' : tipo === 'MAR' ? 'maritime_orders' : 'packages';
    const dueno = await pool.query(
      `SELECT 1 FROM ${tabla} t JOIN users u ON u.id = t.user_id
        WHERE t.id = $1 AND (u.advisor_id = $2 OR u.referred_by_id = $2) LIMIT 1`,
      [id, advisorId]);
    if (!dueno.rowCount) return res.status(403).json({ error: 'Guia no encontrada o sin permiso' });

    const files = (req as any).files as { [campo: string]: Express.Multer.File[] } | undefined;
    const baseUrl = `${(req as any).protocol}://${(req as any).get('host')}`;
    const fileUrl = (f: any) => f.location || `${baseUrl}/uploads/delivery/${f.filename}`;
    const shipmentType = tipo === 'DHL' ? 'DHL' : tipo === 'MAR' ? 'MAR' : 'PKG';

    // Los mismos nombres de campo y los mismos doc_type que usa el guardado de
    // instrucciones, para que los archivos queden indistinguibles vengan por
    // donde vengan.
    const grupos: Array<[string, any[]]> = [
      ['factura_embarque', (files?.factura || []) as any[]],
      ['constancia', (files?.constancia || []) as any[]],
      ['guia_externa', (files?.guiaExterna || []) as any[]],
    ];

    let guardados = 0;
    for (const [docType, lista] of grupos) {
      for (const f of lista) {
        await pool.query(
          `INSERT INTO package_documents (package_id, shipment_type, uploaded_by, doc_type, file_url, original_filename)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [id, shipmentType, advisorId, docType, fileUrl(f), f.originalname]);
        guardados++;
      }
    }

    if (guardados === 0) return res.status(400).json({ error: 'No llegó ningún archivo' });
    console.log(`📎 [advisor] ${guardados} documento(s) agregados a ${uid} por el asesor ${advisorId}`);
    res.json({ success: true, guardados });
  } catch (e: any) {
    console.error('[advisor] subir documentos de la guia:', e?.message);
    res.status(500).json({ error: 'No se pudieron guardar los archivos' });
  }
};

export const getAdvisorShipmentDetail = async (req: Request, res: Response): Promise<any> => {
  try {
    const rawUid: string = (Array.isArray(req.params.uid) ? req.params.uid[0] : req.params.uid) as string;
    const uidParam: string = rawUid || '';
    const dashIdx: number = uidParam.indexOf('-');
    const prefix: string = dashIdx >= 0 ? uidParam.substring(0, dashIdx) : '';
    const id: number = dashIdx >= 0 ? parseInt(uidParam.substring(dashIdx + 1), 10) : NaN;
    if (!prefix || isNaN(id)) return res.status(400).json({ error: 'UID inválido' });

    let row: any = null;

    if (prefix === 'PKG') {
      const r = await pool.query(
        `SELECT p.id,
                p.tracking_internal,
                p.tracking_provider,
                p.origin_carrier,
                p.description,
                COALESCE(p.weight, 0) AS weight,
                COALESCE(p.air_chargeable_weight, 0) AS air_chargeable_weight,
                COALESCE(p.pkg_length, p.long_cm, 0) AS length_cm,
                COALESCE(p.pkg_width, p.width_cm, 0) AS width_cm,
                COALESCE(p.pkg_height, p.height_cm, 0) AS height_cm,
                p.image_url,
                p.status::text AS status,
                p.service_type,
                p.air_source,
                p.warehouse_location,
                COALESCE(p.is_master, false) AS is_master,
                COALESCE(p.total_boxes, 0) AS total_boxes,
                COALESCE(p.assigned_cost_mxn, 0) AS assigned_cost_mxn,
                COALESCE(p.saldo_pendiente, 0) AS saldo_pendiente,
                COALESCE(p.monto_pagado, 0) AS monto_pagado,
                COALESCE(p.pobox_service_cost, 0) AS pobox_service_cost,
                COALESCE(p.national_shipping_cost, 0) AS national_shipping_cost,
                COALESCE(p.gex_total_cost, 0) AS gex_total_cost,
                COALESCE(p.has_gex, false) AS has_gex,
                p.created_at,
                u.full_name AS client_name,
                u.box_id AS client_box_id,
                u.phone AS client_phone,
                CASE WHEN p.assigned_address_id IS NOT NULL OR (p.destination_address IS NOT NULL AND p.destination_address != 'Pendiente de asignar') OR p.needs_instructions = FALSE THEN true ELSE false END AS has_instructions
         FROM packages p
         LEFT JOIN users u ON p.user_id = u.id
         WHERE p.id = $1`,
        [id]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: 'Paquete no encontrado' });
      const p = r.rows[0];

      // Heredar tracking_provider, origin_carrier e image_url del primer hijo si el master no los tiene
      let effectiveTrackingProvider = p.tracking_provider || null;
      let effectiveOriginCarrier = p.origin_carrier || null;
      let effectiveImageUrl = p.image_url || null;
      if (p.is_master && (!effectiveTrackingProvider || !effectiveOriginCarrier || !effectiveImageUrl)) {
        try {
          const ch = await pool.query(
            `SELECT tracking_provider, origin_carrier, image_url
             FROM packages
             WHERE master_id = $1
               AND (tracking_provider IS NOT NULL OR origin_carrier IS NOT NULL OR image_url IS NOT NULL)
             ORDER BY box_number ASC LIMIT 1`,
            [id]
          );
          if (ch.rows.length > 0) {
            if (!effectiveTrackingProvider) effectiveTrackingProvider = ch.rows[0].tracking_provider || null;
            if (!effectiveOriginCarrier) effectiveOriginCarrier = ch.rows[0].origin_carrier || null;
            if (!effectiveImageUrl) effectiveImageUrl = ch.rows[0].image_url || null;
          }
        } catch { /* sin hijas — silencioso */ }
      }
      if (effectiveImageUrl) {
        try {
          const { signS3UrlIfNeeded } = await import('./s3Service');
          effectiveImageUrl = await signS3UrlIfNeeded(effectiveImageUrl);
        } catch { /* S3 no configurado */ }
      }

      row = {
        uid: uidParam, id, service_type: p.service_type || 'POBOX_USA',
        tracking_internal: p.tracking_internal || null,
        tracking_provider: effectiveTrackingProvider,
        origin_carrier: effectiveOriginCarrier,
        description: p.description || null,
        weight: parseFloat(p.weight) || null,
        // CW (peso cobrable) — para Aéreo/TDI, es lo que se cobra (mayor entre real y volumétrico).
        air_chargeable_weight: parseFloat(p.air_chargeable_weight) || null,
        air_source: p.air_source || null,
        length_cm: parseFloat(p.length_cm) || null,
        width_cm: parseFloat(p.width_cm) || null,
        height_cm: parseFloat(p.height_cm) || null,
        image_url: effectiveImageUrl,
        status: p.status,
        warehouse_location: p.warehouse_location || null,
        is_master: p.is_master,
        total_boxes: p.total_boxes,
        assigned_cost_mxn: parseFloat(p.assigned_cost_mxn) || 0,
        saldo_pendiente: parseFloat(p.saldo_pendiente) || 0,
        monto_pagado: parseFloat(p.monto_pagado) || 0,
        pobox_service_cost: parseFloat(p.pobox_service_cost) || 0,
        national_shipping_cost: parseFloat(p.national_shipping_cost) || 0,
        gex_total_cost: parseFloat(p.gex_total_cost) || 0,
        has_gex: !!p.has_gex,
        created_at: p.created_at,
        client_name: p.client_name || null,
        client_box_id: p.client_box_id || null,
        client_phone: p.client_phone || null,
        has_instructions: !!p.has_instructions,
      };

      // Guías hijas (repack/consolidación): nivel, medidas y peso (sin costo)
      let childIds: number[] = [];
      if (p.is_master) {
        try {
          const cr = await pool.query(
            `SELECT id, tracking_internal, pobox_tarifa_nivel,
                    COALESCE(weight, 0) AS weight,
                    COALESCE(pkg_length, long_cm, 0) AS length_cm,
                    COALESCE(pkg_width, width_cm, 0) AS width_cm,
                    COALESCE(pkg_height, height_cm, 0) AS height_cm
             FROM packages WHERE master_id = $1 ORDER BY box_number ASC, id ASC`,
            [id]
          );
          childIds = cr.rows.map((c: any) => c.id);
          row.children = cr.rows.map((c: any) => ({
            id: c.id,
            tracking: c.tracking_internal,
            nivel: c.pobox_tarifa_nivel ? `N${c.pobox_tarifa_nivel}` : null,
            weight: parseFloat(c.weight) || 0,
            length_cm: parseFloat(c.length_cm) || 0,
            width_cm: parseFloat(c.width_cm) || 0,
            height_cm: parseFloat(c.height_cm) || 0,
          }));
        } catch { row.children = []; }
      } else {
        row.children = [];
      }

      // Cargos extra (guias_ajustes_financieros) del master + hijas.
      // USD → MXN usando el TC del servicio TDI (único que registra USD por ahora).
      try {
        const allIds = [id, ...childIds];
        let tcUsd = 1;
        try {
          const tcR = await pool.query(`
            SELECT COALESCE(tipo_cambio_manual, ultimo_tc_api, 17.77) + COALESCE(sobreprecio, 0) AS tc
            FROM exchange_rate_config WHERE servicio = 'tdi' AND estado = TRUE LIMIT 1
          `);
          if (tcR.rows.length > 0) tcUsd = Number(tcR.rows[0].tc) || 1;
        } catch { /* fallback 1 */ }
        const ch = await pool.query(
          `SELECT tipo, monto, moneda, concepto FROM guias_ajustes_financieros
           WHERE activo = true AND guia_id = ANY($1::int[])`,
          [allIds]
        );
        let extraTotal = 0;
        const descs: string[] = [];
        for (const r2 of ch.rows) {
          const monedaUp = String(r2.moneda || 'MXN').toUpperCase();
          const montoMxn = monedaUp === 'USD'
            ? (Number(r2.monto) || 0) * tcUsd
            : (Number(r2.monto) || 0);
          extraTotal += (r2.tipo === 'descuento' ? -1 : 1) * montoMxn;
          if (r2.concepto) descs.push(r2.concepto);
        }
        row.extra_charges_total = extraTotal;
        row.extra_charges_desc = [...new Set(descs)].join(', ');
      } catch {
        row.extra_charges_total = 0;
        row.extra_charges_desc = '';
      }

    } else if (prefix === 'MAR') {
      const r = await pool.query(
        `SELECT mo.id,
                mo.ordersn AS tracking_internal,
                mo.ship_number AS tracking_provider,
                mo.bl_number AS origin_carrier,
                mo.goods_name AS description,
                COALESCE(mo.weight, 0) AS weight,
                mo.status,
                COALESCE(mo.assigned_cost_mxn, 0) AS assigned_cost_mxn,
                COALESCE(mo.saldo_pendiente, 0) AS saldo_pendiente,
                COALESCE(mo.monto_pagado, 0) AS monto_pagado,
                mo.created_at,
                u.full_name AS client_name,
                u.box_id AS client_box_id,
                u.phone AS client_phone,
                CASE WHEN mo.delivery_address_id IS NOT NULL THEN true ELSE false END AS has_instructions
         FROM maritime_orders mo
         LEFT JOIN users u ON mo.user_id = u.id
         WHERE mo.id = $1`,
        [id]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: 'Orden marítima no encontrada' });
      const m = r.rows[0];
      row = {
        uid: uidParam, id, service_type: 'SEA_CHN_MX',
        tracking_internal: m.tracking_internal || null,
        tracking_provider: m.tracking_provider || null,
        origin_carrier: m.origin_carrier || null,
        description: m.description || null,
        weight: parseFloat(m.weight) || null,
        length_cm: null, width_cm: null, height_cm: null,
        image_url: null,
        status: m.status,
        warehouse_location: null,
        is_master: false, total_boxes: 0,
        assigned_cost_mxn: parseFloat(m.assigned_cost_mxn) || 0,
        saldo_pendiente: parseFloat(m.saldo_pendiente) || 0,
        monto_pagado: parseFloat(m.monto_pagado) || 0,
        created_at: m.created_at,
        client_name: m.client_name || null,
        client_box_id: m.client_box_id || null,
        client_phone: m.client_phone || null,
        has_instructions: !!m.has_instructions,
      };

    } else if (prefix === 'DHL') {
      const r = await pool.query(
        `SELECT ds.id,
                ds.inbound_tracking AS tracking_internal,
                ds.national_tracking AS tracking_provider,
                ds.description,
                COALESCE(ds.weight_kg, 0) AS weight,
                COALESCE(ds.length_cm, 0) AS length_cm,
                COALESCE(ds.width_cm, 0) AS width_cm,
                COALESCE(ds.height_cm, 0) AS height_cm,
                ds.status,
                COALESCE(ds.total_cost_mxn, ds.saldo_pendiente, ds.import_cost_mxn, 0) AS assigned_cost_mxn,
                COALESCE(ds.saldo_pendiente, 0) AS saldo_pendiente,
                COALESCE(ds.monto_pagado, 0) AS monto_pagado,
                ds.created_at,
                u.full_name AS client_name,
                u.box_id AS client_box_id,
                u.phone AS client_phone,
                CASE WHEN ds.delivery_address_id IS NOT NULL THEN true ELSE false END AS has_instructions
         FROM dhl_shipments ds
         LEFT JOIN users u ON ds.user_id = u.id
         WHERE ds.id = $1 AND COALESCE(ds.costo_retenido, FALSE) = FALSE`,
        [id]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: 'Envío DHL no encontrado' });
      const d = r.rows[0];
      row = {
        uid: uidParam, id, service_type: 'AA_DHL',
        tracking_internal: d.tracking_internal || null,
        tracking_provider: d.tracking_provider || null,
        origin_carrier: 'DHL',
        description: d.description || null,
        weight: parseFloat(d.weight) || null,
        length_cm: parseFloat(d.length_cm) || null,
        width_cm: parseFloat(d.width_cm) || null,
        height_cm: parseFloat(d.height_cm) || null,
        image_url: null,
        status: d.status,
        warehouse_location: null,
        is_master: false, total_boxes: 0,
        assigned_cost_mxn: parseFloat(d.assigned_cost_mxn) || 0,
        saldo_pendiente: parseFloat(d.saldo_pendiente) || 0,
        monto_pagado: parseFloat(d.monto_pagado) || 0,
        created_at: d.created_at,
        client_name: d.client_name || null,
        client_box_id: d.client_box_id || null,
        client_phone: d.client_phone || null,
        has_instructions: !!d.has_instructions,
      };

    } else {
      return res.status(400).json({ error: `Tipo de paquete desconocido: ${prefix}` });
    }

    res.json(row);
  } catch (error) {
    console.error('Error getAdvisorShipmentDetail:', error);
    res.status(500).json({ error: 'Error al obtener detalle del paquete' });
  }
};

// ============================================================
// POST /api/advisor/clients/:clientId/pay-credit
// El asesor liquida crédito de SU cliente usando el saldo a favor de éste.
// ============================================================
/**
 * Por qué hace falta.
 *
 * El único camino que existía era el botón "Pagar Saldo de Crédito" de la app
 * del propio cliente. Pero el efectivo se recibe en ventanilla —Monterrey, GDL
 * y CDMX— y se abona al monedero desde acá; esperar a que el cliente entre a su
 * app a liquidar un depósito que hizo en caja no ocurre. El dinero se quedaba
 * parado: Nancy Robledo con $211,227 en el monedero y su línea DHL al 89%
 * (tarea 468).
 *
 * Reutiliza la misma lógica de pago del cliente, así que aplica el abono, marca
 * las operaciones como liquidadas y libera las comisiones retenidas — que es
 * justo lo que no estaba pasando.
 */
export const payClientCredit = async (req: Request, res: Response): Promise<any> => {
  const cx = await pool.connect();
  try {
    if (!(await ensureAdvisorOnboarded(req, res))) return;
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    const clientId = parseInt(String(req.params.clientId), 10);
    const monto = Number(req.body?.amount);
    const servicio = String(req.body?.service || '').trim();
    if (!Number.isFinite(clientId)) return res.status(400).json({ error: 'Cliente inválido' });
    if (!Number.isFinite(monto) || monto <= 0) return res.status(400).json({ error: 'Monto inválido' });

    // El cliente tiene que ser suyo. Sin esto un asesor movería el dinero de
    // cualquiera con solo cambiar el id de la URL.
    const dueno = await cx.query(
      `SELECT id, full_name, box_id FROM users
        WHERE id = $1 AND role = 'client' AND (advisor_id = $2 OR referred_by_id = $2)`,
      [clientId, advisorId]);
    if (dueno.rows.length === 0) {
      return res.status(403).json({ error: 'Ese cliente no es tuyo' });
    }

    await cx.query('BEGIN');
    const { aplicarPagoDeCredito } = await import('./financeController');
    const r = await aplicarPagoDeCredito(cx, clientId, monto, servicio || null);
    await cx.query('COMMIT');

    console.log(
      `[credito] asesor ${advisorId} liquidó $${monto.toFixed(2)} de ${r.servicio} ` +
      `para ${dueno.rows[0].box_id} ${dueno.rows[0].full_name}`
    );
    return res.json({ success: true, cliente: dueno.rows[0].full_name, ...r });
  } catch (e: any) {
    await cx.query('ROLLBACK').catch(() => {});
    console.error('[credito] payClientCredit:', e?.message);
    return res.status(400).json({ error: e?.message || 'No se pudo aplicar el pago' });
  } finally {
    cx.release();
  }
};

// ============================================================================
// POST /api/advisor/clients/claim  — enlazar un cliente YA REGISTRADO al asesor
// ----------------------------------------------------------------------------
// Resuelve la queja recurrente (tarea 1124): cuando un cliente se registra sin
// que el código de asesor llegue al formulario (el link pierde el ?ref al
// instalar la app, o el cliente deja el campo vacío), queda sin asesor. Antes
// solo Dirección/CRM podía re-enlazar a mano. Ahora el propio asesor lo liga
// por Box ID o teléfono desde su panel.
//
// Candado anti-robo (comisiones): si el cliente YA tiene un asesor DISTINTO, NO
// se reasigna — eso lo decide Dirección. Solo se permite enlazar clientes sin
// asesor (advisor_id NULL) o que ya son de este mismo asesor (idempotente).
// Se setea advisor_id (el vínculo asesor↔cliente, igual que el registro normal);
// referred_by_id NO se toca (es el sistema de referidos $500 entre clientes).
// ============================================================================
export const claimClientAsAdvisor = async (req: Request, res: Response): Promise<any> => {
  try {
    const advisorId = getAdvisorId(req);
    if (!advisorId) return res.status(401).json({ error: 'No autenticado' });

    // Solo asesores / sub-asesores pueden enlazar
    const me = await pool.query(`SELECT id, role, full_name FROM users WHERE id = $1`, [advisorId]);
    const myRole = me.rows[0]?.role;
    if (!['advisor', 'sub_advisor'].includes(myRole)) {
      return res.status(403).json({ error: 'Solo un asesor puede enlazar clientes' });
    }

    const boxIdRaw = typeof req.body?.boxId === 'string' ? req.body.boxId.trim() : '';
    const phoneRaw = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    if (!boxIdRaw && !phoneRaw) {
      return res.status(400).json({ error: 'Indica el número de casillero (Box ID) o el teléfono del cliente.' });
    }

    // Resolver al cliente por Box ID (exacto) o por los últimos 10 dígitos del teléfono
    let client: any = null;
    if (boxIdRaw) {
      const r = await pool.query(
        `SELECT id, full_name, box_id, phone, role, advisor_id FROM users WHERE UPPER(TRIM(box_id)) = $1 LIMIT 1`,
        [boxIdRaw.toUpperCase()]
      );
      client = r.rows[0] || null;
    }
    if (!client && phoneRaw) {
      const last10 = phoneRaw.replace(/\D/g, '').slice(-10);
      if (last10.length >= 10) {
        const r = await pool.query(
          `SELECT id, full_name, box_id, phone, role, advisor_id FROM users
            WHERE length(regexp_replace(COALESCE(phone,''),'\\D','','g')) >= 10
              AND right(regexp_replace(COALESCE(phone,''),'\\D','','g'), 10) = $1
              AND role = 'client'
            LIMIT 1`,
          [last10]
        );
        client = r.rows[0] || null;
      }
    }

    if (!client) {
      return res.status(404).json({ error: 'No encontré un cliente con ese casillero o teléfono. Verifica el dato.' });
    }
    if (client.role !== 'client') {
      return res.status(400).json({ error: 'Ese registro no es un cliente.' });
    }

    // Candado anti-robo: ya tiene OTRO asesor
    if (client.advisor_id && Number(client.advisor_id) !== Number(advisorId)) {
      return res.status(409).json({
        error: 'Ese cliente ya está asignado a otro asesor. Si es un error, escríbele a Dirección para reasignarlo.',
        errorCode: 'ALREADY_ASSIGNED',
      });
    }

    // Idempotente: ya es mío
    if (Number(client.advisor_id) === Number(advisorId)) {
      return res.json({
        ok: true, alreadyMine: true,
        client: { id: client.id, boxId: client.box_id, fullName: client.full_name },
        message: 'Ese cliente ya está enlazado contigo.',
      });
    }

    await pool.query(`UPDATE users SET advisor_id = $1 WHERE id = $2`, [advisorId, client.id]);
    console.log(`[ASESOR-CLAIM] asesor ${advisorId} enlazó al cliente ${client.box_id} (id ${client.id})`);

    return res.json({
      ok: true,
      client: { id: client.id, boxId: client.box_id, fullName: client.full_name },
      message: `Listo, ${client.box_id} quedó enlazado a tu cartera.`,
    });
  } catch (e: any) {
    console.error('[ASESOR-CLAIM] error:', e?.message);
    return res.status(500).json({ error: 'No se pudo enlazar al cliente. Intenta de nuevo.' });
  }
};
