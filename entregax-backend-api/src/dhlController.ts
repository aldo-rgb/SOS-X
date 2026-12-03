// ============================================
// CONTROLADOR DHL MONTERREY 🚚
// Gestión de envíos AA DHL (Liberación Aérea)
// ============================================

import { Request, Response } from 'express';
import { PoolClient } from 'pg';
import { pool } from './db';
import * as skydropx from './services/skydropxService';
import { createNotification } from './notificationController';
import { signS3UrlIfNeeded } from './s3Service';
import { prealertaPendienteDe, ensureSchemaPrealertas } from './dhlPrealertas';

// =========================================
// TARIFAS DHL
// =========================================

// GET /api/admin/dhl/rates - Obtener todas las tarifas
export const getDhlRates = async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(`
      SELECT * FROM dhl_rates 
      ORDER BY rate_type
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo tarifas DHL:', error);
    res.status(500).json({ error: 'Error al obtener tarifas' });
  }
};

// PUT /api/admin/dhl/rates/:id - Actualizar tarifa
export const updateDhlRate = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { rate_name, price_usd, description, is_active } = req.body;

    const result = await pool.query(`
      UPDATE dhl_rates 
      SET rate_name = COALESCE($1, rate_name),
          price_usd = COALESCE($2, price_usd),
          description = COALESCE($3, description),
          is_active = COALESCE($4, is_active),
          updated_at = NOW()
      WHERE id = $5
      RETURNING *
    `, [rate_name, price_usd, description, is_active, id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Tarifa no encontrada' });
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error actualizando tarifa DHL:', error);
    res.status(500).json({ error: 'Error al actualizar tarifa' });
  }
};

// =========================================
// TARIFAS DE COSTO (Lo que nos cuesta a nosotros)
// =========================================

// GET /api/admin/dhl/cost-rates - Obtener tarifas de costo
export const getDhlCostRates = async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(`
      SELECT id, rate_type, rate_name, cost_usd, description, is_active,
             COALESCE(costo_agencia, 0) as costo_agencia,
             COALESCE(costo_liberacion, 0) as costo_liberacion,
             COALESCE(costo_otros, 0) as costo_otros,
             created_at, updated_at
      FROM dhl_cost_rates 
      ORDER BY rate_type
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo tarifas de costo DHL:', error);
    res.status(500).json({ error: 'Error al obtener tarifas de costo' });
  }
};

// PUT /api/admin/dhl/cost-rates/:id - Actualizar tarifa de costo
export const updateDhlCostRate = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { rate_name, cost_usd, description, is_active, costo_agencia, costo_liberacion, costo_otros } = req.body;

    // Si vienen los desgloses, calcular cost_usd como la suma
    const agencia = parseFloat(costo_agencia) || 0;
    const liberacion = parseFloat(costo_liberacion) || 0;
    const otros = parseFloat(costo_otros) || 0;
    const hasBreakdown = costo_agencia !== undefined || costo_liberacion !== undefined || costo_otros !== undefined;
    const totalCost = hasBreakdown ? (agencia + liberacion + otros) : cost_usd;

    const result = await pool.query(`
      UPDATE dhl_cost_rates 
      SET rate_name = COALESCE($1, rate_name),
          cost_usd = COALESCE($2, cost_usd),
          description = COALESCE($3, description),
          is_active = COALESCE($4, is_active),
          costo_agencia = COALESCE($5, costo_agencia),
          costo_liberacion = COALESCE($6, costo_liberacion),
          costo_otros = COALESCE($7, costo_otros),
          updated_at = NOW()
      WHERE id = $8
      RETURNING *
    `, [rate_name, totalCost, description, is_active, agencia, liberacion, otros, id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Tarifa de costo no encontrada' });
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error actualizando tarifa de costo DHL:', error);
    res.status(500).json({ error: 'Error al actualizar tarifa de costo' });
  }
};

// =========================================
// COSTEO DE ENVÍOS (Lista de cajas con costos)
// =========================================

// GET /api/admin/dhl/costing - Obtener lista de cajas con costeo
export const getDhlCosting = async (req: Request, res: Response) => {
  try {
    const { 
      status, 
      search, 
      date_from, 
      date_to, 
      has_cost,
      payment_status,
      limit = 100, 
      offset = 0 
    } = req.query;

    let query = `
      SELECT 
        ds.id,
        ds.inbound_tracking,
        ds.product_type,
        ds.description,
        ds.weight_kg,
        ds.length_cm,
        ds.width_cm,
        ds.height_cm,
        ds.volumetric_weight,
        ds.status,
        ds.created_at,
        ds.inspected_at,
        ds.assigned_cost_usd,
        ds.cost_rate_type,
        ds.cost_assigned_at,
        ds.cost_payment_status,
        ds.cost_paid_at,
        ds.cost_payment_batch_id,
        u.full_name as client_name,
        u.box_id as client_box_id,
        u.email as client_email,
        cost_user.full_name as cost_assigned_by_name,
        paid_user.full_name as cost_paid_by_name,
        cr.cost_usd as rate_cost_usd,
        cr.costo_agencia as rate_costo_agencia,
        cr.costo_liberacion as rate_costo_liberacion,
        cr.costo_otros as rate_costo_otros,
        pb.batch_number as payment_batch_number
      FROM dhl_shipments ds
      LEFT JOIN users u ON ds.user_id = u.id
      LEFT JOIN users cost_user ON ds.cost_assigned_by = cost_user.id
      LEFT JOIN users paid_user ON ds.cost_paid_by = paid_user.id
      LEFT JOIN dhl_cost_rates cr ON ds.cost_rate_type = cr.rate_type
      LEFT JOIN dhl_cost_payment_batches pb ON ds.cost_payment_batch_id = pb.id
      WHERE 1=1
    `;

    const params: any[] = [];
    let paramIndex = 1;

    if (status && status !== 'all') {
      query += ` AND ds.status = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }

    if (search) {
      query += ` AND (ds.inbound_tracking ILIKE $${paramIndex} OR u.full_name ILIKE $${paramIndex} OR u.box_id ILIKE $${paramIndex})`;
      params.push(`%${search}%`);
      paramIndex++;
    }

    if (date_from) {
      query += ` AND ds.created_at >= $${paramIndex}::date`;
      params.push(date_from);
      paramIndex++;
    }

    if (date_to) {
      query += ` AND ds.created_at < ($${paramIndex}::date + interval '1 day')`;
      params.push(date_to);
      paramIndex++;
    }

    if (has_cost === 'true') {
      query += ` AND ds.assigned_cost_usd IS NOT NULL`;
    } else if (has_cost === 'false') {
      query += ` AND ds.assigned_cost_usd IS NULL`;
    }

    if (payment_status && payment_status !== 'all') {
      if (payment_status === 'paid') {
        query += ` AND ds.cost_payment_status = 'paid'`;
      } else if (payment_status === 'pending') {
        query += ` AND (ds.cost_payment_status = 'pending' OR ds.cost_payment_status IS NULL) AND ds.assigned_cost_usd IS NOT NULL`;
      }
    }

    // Obtener conteo total con los mismos filtros
    const countQueryBase = query.replace(/SELECT[\s\S]+?FROM dhl_shipments/, 'SELECT COUNT(*) as count FROM dhl_shipments');
    const countResult = await pool.query(countQueryBase, params);
    const total = parseInt((countResult.rows[0] as { count: string })?.count || '0');

    query += ` ORDER BY ds.created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(limit, offset);

    const result = await pool.query(query, params);

    // Estadísticas usando los mismos filtros de fecha
    let statsQuery = `
      SELECT 
        COUNT(*) as total_shipments,
        COUNT(ds.assigned_cost_usd) as with_cost,
        COUNT(*) - COUNT(ds.assigned_cost_usd) as without_cost,
        SUM(COALESCE(ds.assigned_cost_usd, 0)) as total_cost_usd,
        COUNT(CASE WHEN ds.cost_rate_type = 'standard' THEN 1 END) as standard_count,
        COUNT(CASE WHEN ds.cost_rate_type = 'high_value' THEN 1 END) as high_value_count,
        COUNT(CASE WHEN ds.cost_rate_type = 'medical' THEN 1 END) as medical_count,
        COUNT(CASE WHEN ds.cost_payment_status = 'paid' THEN 1 END) as paid_count,
        COUNT(CASE WHEN (ds.cost_payment_status = 'pending' OR ds.cost_payment_status IS NULL) AND ds.assigned_cost_usd IS NOT NULL THEN 1 END) as unpaid_count,
        SUM(CASE WHEN ds.cost_payment_status = 'paid' THEN COALESCE(ds.assigned_cost_usd, 0) ELSE 0 END) as total_paid,
        SUM(CASE WHEN (ds.cost_payment_status = 'pending' OR ds.cost_payment_status IS NULL) AND ds.assigned_cost_usd IS NOT NULL THEN ds.assigned_cost_usd ELSE 0 END) as total_unpaid,
        SUM(CASE WHEN ds.cost_rate_type = 'standard' AND ds.assigned_cost_usd IS NOT NULL THEN COALESCE(cr.costo_agencia, 0) ELSE 0 END) as total_agencia_standard,
        SUM(CASE WHEN ds.cost_rate_type = 'standard' AND ds.assigned_cost_usd IS NOT NULL THEN COALESCE(cr.costo_liberacion, 0) ELSE 0 END) as total_liberacion_standard,
        SUM(CASE WHEN ds.cost_rate_type = 'high_value' AND ds.assigned_cost_usd IS NOT NULL THEN COALESCE(cr.costo_agencia, 0) ELSE 0 END) as total_agencia_hv,
        SUM(CASE WHEN ds.cost_rate_type = 'high_value' AND ds.assigned_cost_usd IS NOT NULL THEN COALESCE(cr.costo_liberacion, 0) ELSE 0 END) as total_liberacion_hv,
        SUM(CASE WHEN ds.assigned_cost_usd IS NOT NULL THEN COALESCE(cr.costo_agencia, 0) ELSE 0 END) as total_agencia,
        SUM(CASE WHEN ds.assigned_cost_usd IS NOT NULL THEN COALESCE(cr.costo_liberacion, 0) ELSE 0 END) as total_liberacion,
        SUM(CASE WHEN ds.assigned_cost_usd IS NOT NULL THEN COALESCE(cr.costo_otros, 0) ELSE 0 END) as total_otros
      FROM dhl_shipments ds
      LEFT JOIN dhl_cost_rates cr ON ds.cost_rate_type = cr.rate_type
      WHERE 1=1
    `;
    const statsParams: any[] = [];
    let statsParamIdx = 1;

    if (date_from) {
      statsQuery += ` AND ds.created_at >= $${statsParamIdx}::date`;
      statsParams.push(date_from);
      statsParamIdx++;
    }
    if (date_to) {
      statsQuery += ` AND ds.created_at < ($${statsParamIdx}::date + interval '1 day')`;
      statsParams.push(date_to);
      statsParamIdx++;
    }
    if (payment_status && payment_status !== 'all') {
      if (payment_status === 'paid') {
        statsQuery += ` AND ds.cost_payment_status = 'paid'`;
      } else if (payment_status === 'pending') {
        statsQuery += ` AND (ds.cost_payment_status = 'pending' OR ds.cost_payment_status IS NULL) AND ds.assigned_cost_usd IS NOT NULL`;
      }
    }

    const statsResult = await pool.query(statsQuery, statsParams);

    res.json({
      data: result.rows,
      total,
      stats: statsResult.rows[0]
    });
  } catch (error) {
    console.error('Error obteniendo costeo DHL:', error);
    res.status(500).json({ error: 'Error al obtener costeo' });
  }
};

// POST /api/admin/dhl/costing/mark-paid - Marcar lote como pagado
export const markDhlCostPaid = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.userId;
    const { shipment_ids, notes } = req.body;

    if (!shipment_ids || !Array.isArray(shipment_ids) || shipment_ids.length === 0) {
      return res.status(400).json({ error: 'Se requieren IDs de envíos' });
    }

    // Generar número de lote
    const batchNumber = `PAY-DHL-${Date.now()}`;

    // Calcular totales del lote usando las tarifas de costo asignadas
    const totalsResult = await pool.query(`
      SELECT 
        COUNT(*) as total_shipments,
        SUM(COALESCE(cr.costo_agencia, 0)) as total_agencia,
        SUM(COALESCE(cr.costo_liberacion, 0)) as total_liberacion,
        SUM(COALESCE(cr.costo_otros, 0)) as total_otros,
        SUM(COALESCE(ds.assigned_cost_usd, 0)) as total_amount,
        MIN(ds.created_at)::date as date_from,
        MAX(ds.created_at)::date as date_to
      FROM dhl_shipments ds
      LEFT JOIN dhl_cost_rates cr ON ds.cost_rate_type = cr.rate_type
      WHERE ds.id = ANY($1)
    `, [shipment_ids]);

    const totals = totalsResult.rows[0];

    // Crear lote de pago
    const batchResult = await pool.query(`
      INSERT INTO dhl_cost_payment_batches (batch_number, total_shipments, total_agencia, total_liberacion, total_otros, total_amount, date_from, date_to, notes, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *
    `, [batchNumber, totals.total_shipments, totals.total_agencia, totals.total_liberacion, totals.total_otros, totals.total_amount, totals.date_from, totals.date_to, notes || null, userId]);

    const batchId = batchResult.rows[0].id;

    // Marcar envíos como pagados
    await pool.query(`
      UPDATE dhl_shipments 
      SET cost_payment_status = 'paid',
          cost_paid_at = NOW(),
          cost_paid_by = $1,
          cost_payment_batch_id = $2
      WHERE id = ANY($3)
    `, [userId, batchId, shipment_ids]);

    res.json({
      success: true,
      batch: batchResult.rows[0],
      message: `Lote ${batchNumber} creado: ${totals.total_shipments} envíos marcados como pagados`
    });
  } catch (error) {
    console.error('Error marcando pago DHL:', error);
    res.status(500).json({ error: 'Error al marcar como pagado' });
  }
};

// GET /api/admin/dhl/costing/payment-batches - Obtener historial de lotes de pago
export const getDhlPaymentBatches = async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(`
      SELECT pb.*, u.full_name as created_by_name
      FROM dhl_cost_payment_batches pb
      LEFT JOIN users u ON pb.created_by = u.id
      ORDER BY pb.created_at DESC
      LIMIT 50
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo lotes de pago:', error);
    res.status(500).json({ error: 'Error al obtener lotes de pago' });
  }
};

// GET /api/admin/dhl/costing/profitability - Reporte de utilidades
export const getDhlProfitability = async (req: Request, res: Response) => {
  try {
    const { date_from, date_to, search } = req.query;

    let query = `
      SELECT 
        ds.id,
        ds.inbound_tracking,
        ds.product_type,
        ds.weight_kg,
        ds.status,
        ds.created_at,
        ds.import_cost_usd,
        ds.import_cost_mxn,
        ds.exchange_rate,
        ds.assigned_cost_usd,
        ds.cost_rate_type,
        ds.cost_payment_status,
        COALESCE(ds.monto_pagado, 0) as monto_pagado,
        ds.saldo_pendiente,
        ds.paid_at,
        u.full_name as client_name,
        u.box_id as client_box_id,
        u.dhl_standard_price,
        u.dhl_high_value_price,
        cr.costo_agencia as rate_costo_agencia,
        cr.costo_liberacion as rate_costo_liberacion,
        cr.costo_otros as rate_costo_otros
      FROM dhl_shipments ds
      LEFT JOIN users u ON ds.user_id = u.id
      LEFT JOIN dhl_cost_rates cr ON ds.cost_rate_type = cr.rate_type
      WHERE ds.assigned_cost_usd IS NOT NULL
    `;

    const params: any[] = [];
    let paramIndex = 1;

    if (date_from) {
      query += ` AND ds.created_at >= $${paramIndex}::date`;
      params.push(date_from);
      paramIndex++;
    }
    if (date_to) {
      query += ` AND ds.created_at < ($${paramIndex}::date + interval '1 day')`;
      params.push(date_to);
      paramIndex++;
    }
    if (search) {
      query += ` AND (ds.inbound_tracking ILIKE $${paramIndex} OR u.full_name ILIKE $${paramIndex} OR u.box_id ILIKE $${paramIndex})`;
      params.push(`%${search}%`);
      paramIndex++;
    }

    query += ` ORDER BY ds.created_at DESC`;

    const result = await pool.query(query, params);

    // Calcular totales
    let totalRevenue = 0;
    let totalCost = 0;
    let totalAgencia = 0;
    let totalLiberacion = 0;
    let totalOtros = 0;
    let totalCobrado = 0;
    let totalPorCobrar = 0;
    let standardCount = 0;
    let hvCount = 0;

    const rows = result.rows.map((r: any) => {
      const revenue = parseFloat(r.import_cost_mxn) || 0;
      const cost = parseFloat(r.assigned_cost_usd) || 0;
      const agencia = parseFloat(r.rate_costo_agencia) || 0;
      const liberacion = parseFloat(r.rate_costo_liberacion) || 0;
      const otros = parseFloat(r.rate_costo_otros) || 0;
      const profit = revenue - cost;
      const cobrado = parseFloat(r.monto_pagado) || 0;
      const porCobrar = revenue - cobrado;

      totalRevenue += revenue;
      totalCost += cost;
      totalAgencia += agencia;
      totalLiberacion += liberacion;
      totalOtros += otros;
      totalCobrado += cobrado;
      totalPorCobrar += porCobrar;
      if (r.product_type === 'standard') standardCount++;
      else hvCount++;

      return {
        ...r,
        revenue,
        cost,
        agencia,
        liberacion,
        otros,
        profit,
        cobrado,
        por_cobrar: porCobrar,
        is_paid: !!r.paid_at
      };
    });

    res.json({
      data: rows,
      summary: {
        total_shipments: rows.length,
        standard_count: standardCount,
        hv_count: hvCount,
        total_revenue: totalRevenue,
        total_cost: totalCost,
        total_agencia: totalAgencia,
        total_liberacion: totalLiberacion,
        total_otros: totalOtros,
        total_profit: totalRevenue - totalCost,
        total_cobrado: totalCobrado,
        total_por_cobrar: totalPorCobrar
      }
    });
  } catch (error) {
    console.error('Error obteniendo utilidades DHL:', error);
    res.status(500).json({ error: 'Error al obtener utilidades' });
  }
};

// POST /api/admin/dhl/costing/assign - Asignar costo a envíos
export const assignDhlCost = async (req: Request, res: Response) => {
  try {
    const { shipment_ids, cost_rate_type, custom_cost_usd } = req.body;
    const userId = (req as any).user?.userId;

    if (!shipment_ids || !Array.isArray(shipment_ids) || shipment_ids.length === 0) {
      return res.status(400).json({ error: 'Se requieren IDs de envíos' });
    }

    // Si no se proporciona costo personalizado, obtener de las tarifas
    let costUsd = custom_cost_usd;
    if (!costUsd && cost_rate_type) {
      const rateResult = await pool.query(
        'SELECT cost_usd FROM dhl_cost_rates WHERE rate_type = $1',
        [cost_rate_type]
      );
      if (rateResult.rows.length > 0) {
        costUsd = rateResult.rows[0].cost_usd;
      }
    }

    if (costUsd === undefined) {
      return res.status(400).json({ error: 'Se requiere tipo de tarifa o costo personalizado' });
    }

    // Actualizar los envíos
    const result = await pool.query(`
      UPDATE dhl_shipments 
      SET assigned_cost_usd = $1,
          cost_rate_type = $2,
          cost_assigned_at = NOW(),
          cost_assigned_by = $3
      WHERE id = ANY($4)
      RETURNING id, inbound_tracking, assigned_cost_usd, cost_rate_type
    `, [costUsd, cost_rate_type || 'custom', userId, shipment_ids]);

    res.json({
      success: true,
      message: `Costo asignado a ${result.rows.length} envío(s)`,
      updated: result.rows
    });
  } catch (error) {
    console.error('Error asignando costo DHL:', error);
    res.status(500).json({ error: 'Error al asignar costo' });
  }
};

// POST /api/admin/dhl/costing/auto-assign - Auto-asignar costos basado en tipo
export const autoAssignDhlCosts = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.userId;

    // Obtener tarifas actuales
    const ratesResult = await pool.query('SELECT rate_type, cost_usd FROM dhl_cost_rates');
    const rates: Record<string, number> = {};
    ratesResult.rows.forEach((r: any) => {
      rates[r.rate_type] = parseFloat(r.cost_usd);
    });

    // Actualizar envíos sin costo asignado
    const standardResult = await pool.query(`
      UPDATE dhl_shipments 
      SET assigned_cost_usd = $1,
          cost_rate_type = 'standard',
          cost_assigned_at = NOW(),
          cost_assigned_by = $2
      WHERE assigned_cost_usd IS NULL 
        AND (product_type = 'standard' OR product_type IS NULL)
      RETURNING id
    `, [rates['standard'] || 0, userId]);

    const highValueResult = await pool.query(`
      UPDATE dhl_shipments 
      SET assigned_cost_usd = $1,
          cost_rate_type = 'high_value',
          cost_assigned_at = NOW(),
          cost_assigned_by = $2
      WHERE assigned_cost_usd IS NULL 
        AND product_type = 'high_value'
      RETURNING id
    `, [rates['high_value'] || 0, userId]);

    const medicalResult = await pool.query(`
      UPDATE dhl_shipments
      SET assigned_cost_usd = $1,
          cost_rate_type = 'medical',
          cost_assigned_at = NOW(),
          cost_assigned_by = $2
      WHERE assigned_cost_usd IS NULL
        AND product_type = 'medical'
      RETURNING id
    `, [rates['medical'] || 0, userId]);

    res.json({
      success: true,
      message: 'Costos auto-asignados',
      standardUpdated: standardResult.rows.length,
      highValueUpdated: highValueResult.rows.length,
      medicalUpdated: medicalResult.rows.length,
      totalUpdated: standardResult.rows.length + highValueResult.rows.length + medicalResult.rows.length
    });
  } catch (error) {
    console.error('Error auto-asignando costos DHL:', error);
    res.status(500).json({ error: 'Error al auto-asignar costos' });
  }
};

// =========================================
// PRECIOS ESPECIALES POR CLIENTE
// =========================================

// GET /api/admin/dhl/client-pricing - Listar clientes con precios especiales
export const getClientPricing = async (req: Request, res: Response) => {
  try {
    const { search } = req.query;
    
    let query = `
      SELECT 
        u.id,
        u.full_name,
        u.email,
        u.box_id,
        u.dhl_standard_price,
        u.dhl_high_value_price,
        u.dhl_medical_price,
        (SELECT COUNT(*) FROM dhl_shipments WHERE user_id = u.id) as total_shipments
      FROM users u
      WHERE u.role = 'client'
    `;

    const params: any[] = [];
    if (search) {
      query += ` AND (u.full_name ILIKE $1 OR u.email ILIKE $1 OR u.box_id ILIKE $1)`;
      params.push(`%${search}%`);
    }

    query += ` ORDER BY u.full_name LIMIT 100`;

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo precios de clientes:', error);
    res.status(500).json({ error: 'Error al obtener precios' });
  }
};

// PUT /api/admin/dhl/client-pricing/:userId - Asignar precio especial
export const updateClientPricing = async (req: Request, res: Response) => {
  try {
    const { userId } = req.params;
    const { dhl_standard_price, dhl_high_value_price, dhl_medical_price } = req.body;

    const result = await pool.query(`
      UPDATE users
      SET dhl_standard_price = COALESCE($1, dhl_standard_price),
          dhl_high_value_price = COALESCE($2, dhl_high_value_price),
          dhl_medical_price = COALESCE($3, dhl_medical_price)
      WHERE id = $4
      RETURNING id, full_name, email, box_id, dhl_standard_price, dhl_high_value_price, dhl_medical_price
    `, [dhl_standard_price, dhl_high_value_price, dhl_medical_price, userId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error actualizando precio de cliente:', error);
    res.status(500).json({ error: 'Error al actualizar precio' });
  }
};

// =========================================
// OPERACIONES DE BODEGA
// =========================================

// GET /api/admin/dhl/shipments - Listar envíos DHL
export const getDhlShipments = async (req: Request, res: Response) => {
  try {
    const { status, search, limit = 50, offset = 0 } = req.query;

    let query = `
      SELECT 
        ds.*,
        ds.inspected_at as received_at,
        COALESCE(u.full_name, lc.full_name) as client_name,
        COALESCE(u.email, lc.email) as client_email,
        COALESCE(u.box_id, lc.box_id, ds.box_id) as client_box_id,
        inspector.full_name as inspector_name,
        a.street as delivery_street,
        a.city as delivery_city,
        a.state as delivery_state,
        a.zip_code as delivery_zip
      FROM dhl_shipments ds
      LEFT JOIN users u ON ds.user_id = u.id
      LEFT JOIN legacy_clients lc
        ON ds.user_id IS NULL
       AND ds.box_id IS NOT NULL
       AND UPPER(TRIM(ds.box_id)) = UPPER(TRIM(lc.box_id))
      LEFT JOIN users inspector ON ds.inspected_by = inspector.id
      LEFT JOIN addresses a ON ds.delivery_address_id = a.id
      WHERE 1=1
    `;

    const params: any[] = [];
    let paramIndex = 1;

    if (status && status !== 'all') {
      query += ` AND ds.status = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }

    if (search) {
      query += ` AND (ds.inbound_tracking ILIKE $${paramIndex}
                    OR ds.secondary_tracking ILIKE $${paramIndex}
                    OR COALESCE(u.full_name, lc.full_name) ILIKE $${paramIndex}
                    OR COALESCE(u.box_id, lc.box_id, ds.box_id) ILIKE $${paramIndex})`;
      params.push(`%${search}%`);
      paramIndex++;
    }

    query += ` ORDER BY ds.created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(limit, offset);

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo envíos DHL:', error);
    res.status(500).json({ error: 'Error al obtener envíos' });
  }
};

/**
 * Preparación de la tabla de DHL: UNA VEZ por proceso.
 *
 * Esto corría en CADA recepción de caja, y traía dos cosas caras:
 *  · dos ALTER TABLE, que aunque no cambien nada piden lock EXCLUSIVO sobre
 *    dhl_shipments;
 *  · un UPDATE con LIKE '%¿%' sobre TODA la tabla —sin índice posible— que
 *    ademas escribe WAL.
 *
 * Con el disco de Railway degradado (incidente US West del 29-ago) eso hacía
 * que recibir una caja tardara una eternidad y bloqueara al resto: cada escaneo
 * barría la tabla completa y se formaba detrás de un lock exclusivo. La
 * limpieza de caracteres del escáner español es una reparación de datos vieja,
 * no algo que deba correr por cada caja.
 */
let _recepcionDhlLista = false;
let _recepcionDhlEnCurso: Promise<void> | null = null;
const ensureRecepcionDhlLista = async (): Promise<void> => {
  if (_recepcionDhlLista) return;
  if (_recepcionDhlEnCurso) return _recepcionDhlEnCurso;
  _recepcionDhlEnCurso = (async () => {
    try {
      await pool.query(`ALTER TABLE dhl_shipments
        ADD COLUMN IF NOT EXISTS secondary_tracking VARCHAR(100),
        ADD COLUMN IF NOT EXISTS import_tax_mxn NUMERIC(10,2) DEFAULT 0`);
      await pool.query(`
        UPDATE dhl_shipments
           SET inbound_tracking   = REPLACE(REPLACE(inbound_tracking, '¿', '+'), '?', '+'),
               secondary_tracking = REPLACE(REPLACE(secondary_tracking, '¿', '+'), '?', '+')
         WHERE inbound_tracking   LIKE '%¿%' OR inbound_tracking   LIKE '%?%'
            OR secondary_tracking LIKE '%¿%' OR secondary_tracking LIKE '%?%'`);
      _recepcionDhlLista = true;
    } catch (e: any) {
      console.warn('[dhl] ensureRecepcionDhlLista:', e?.message);
    } finally {
      _recepcionDhlEnCurso = null;
    }
  })();
  return _recepcionDhlEnCurso;
};

// POST /api/admin/dhl/receive - Recibir y auditar paquete
export const receiveDhlPackage = async (req: Request, res: Response) => {
  try {
    await ensureRecepcionDhlLista();

    const {
      inbound_tracking,
      secondary_tracking,
      client_id,
      box_id,
      product_type,
      description,
      weight_kg,
      length_cm,
      width_cm,
      height_cm,
      photos
    } = req.body;

    const inspectorId = (req as any).user?.userId;

    if (!inbound_tracking) {
      return res.status(400).json({ error: 'Tracking de entrada es requerido' });
    }

    // 🚫 Bloqueo por servicio: DHL vive en dhl_shipments; si alguna de las guías
    // (corta/master o larga) existe en `packages` con air_source/service_type
    // distinto de DHL (típicamente tdi_express / TDX, que también usa 10 dígitos),
    // NO se puede recibir por DHL. Espejo de /shipments/lookup-master. El frontend
    // ya avisa, pero esto es la validación dura (no se puede saltar).
    const codesToCheck = [secondary_tracking, inbound_tracking]
      .map((c: any) => String(c || '').trim())
      .filter((c: string) => c.length >= 4);
    if (codesToCheck.length > 0) {
      const svcRes = await pool.query(
        `SELECT LOWER(COALESCE(NULLIF(air_source, ''), service_type::text)) AS svc
           FROM packages
          WHERE international_tracking = ANY($1::text[])
             OR tracking_internal      = ANY($1::text[])
             OR tracking_provider      = ANY($1::text[])
          LIMIT 5`,
        [codesToCheck]
      );
      const wrong = svcRes.rows.find((r: any) => {
        const svc = String(r.svc || '');
        return svc && svc !== 'dhl' && svc !== 'aa_dhl' && svc !== 'unknown';
      });
      if (wrong) {
        const svc = String(wrong.svc);
        return res.status(409).json({
          error: svc === 'tdi_express'
            ? 'Esta guía pertenece a TDX (TDI Express), no a DHL. Recíbela por su proceso correcto.'
            : `Esta guía pertenece al servicio "${svc.toUpperCase()}", no a DHL Express.`,
          service_type: svc,
        });
      }
    }

    // Verificar si ya existe
    const existing = await pool.query(
      'SELECT id FROM dhl_shipments WHERE inbound_tracking = $1',
      [inbound_tracking]
    );
    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'Este tracking ya fue registrado' });
    }

    // Buscar cliente por ID o box_id. Si no está en `users`, buscar también en
    // `legacy_clients` (clientes históricos). Un legacy reclamado usa su
    // claimed_by_user_id; uno no reclamado se recibe con user_id NULL + box_id
    // (igual que aéreo/marítimo), y se le queda ligado por Box ID cuando active
    // su cuenta.
    let userId = client_id;
    let effectiveBoxId = box_id || null;
    if (!userId && box_id) {
      const userResult = await pool.query(
        'SELECT id, box_id FROM users WHERE UPPER(box_id) = UPPER($1)',
        [box_id]
      );
      if (userResult.rows.length > 0) {
        userId = userResult.rows[0].id;
        effectiveBoxId = userResult.rows[0].box_id;
      } else {
        const legacyResult = await pool.query(
          'SELECT box_id, claimed_by_user_id FROM legacy_clients WHERE UPPER(box_id) = UPPER($1) LIMIT 1',
          [box_id]
        );
        if (legacyResult.rows.length > 0) {
          effectiveBoxId = legacyResult.rows[0].box_id;
          if (legacyResult.rows[0].claimed_by_user_id) {
            userId = legacyResult.rows[0].claimed_by_user_id;
          }
          // legacy no reclamado → userId queda null; se recibe por Box ID.
        }
      }
    }

    // Debe existir al menos un Box ID válido (de users o de legacy_clients).
    if (!userId && !effectiveBoxId) {
      return res.status(400).json({ error: 'Cliente no encontrado. Proporcione ID o Box ID válido' });
    }
    // Si vino box_id pero no se resolvió a users ni a legacy, es inválido.
    if (!userId && box_id && !effectiveBoxId) {
      return res.status(400).json({ error: 'Cliente no encontrado. Proporcione ID o Box ID válido' });
    }

    // Precios DHL: del cliente si tiene cuenta; si es legacy sin cuenta, usar
    // el precio por defecto del sistema (mismos defaults que una cuenta nueva).
    const DEFAULT_DHL_STANDARD = 145;
    const DEFAULT_DHL_HIGH_VALUE = 225;
    const DEFAULT_DHL_MEDICAL = 300;   // Artículos médicos (tarea 1164)
    let pricing: { dhl_standard_price: any; dhl_high_value_price: any; dhl_medical_price: any } = {
      dhl_standard_price: DEFAULT_DHL_STANDARD,
      dhl_high_value_price: DEFAULT_DHL_HIGH_VALUE,
      dhl_medical_price: DEFAULT_DHL_MEDICAL,
    };
    if (userId) {
      const userPricing = await pool.query(
        'SELECT dhl_standard_price, dhl_high_value_price, dhl_medical_price FROM users WHERE id = $1',
        [userId]
      );
      if (userPricing.rows[0]) {
        const up = userPricing.rows[0];
        pricing = {
          dhl_standard_price: up.dhl_standard_price ?? DEFAULT_DHL_STANDARD,
          dhl_high_value_price: up.dhl_high_value_price ?? DEFAULT_DHL_HIGH_VALUE,
          // Si el cliente aún no tiene precio médico propio, cae al default del sistema.
          dhl_medical_price: up.dhl_medical_price ?? DEFAULT_DHL_MEDICAL,
        };
      }
    }

    // Determinar precio según tipo de producto
    const priceType = product_type || 'standard';
    const importCostUsd = priceType === 'high_value'
      ? parseFloat(pricing.dhl_high_value_price)
      : priceType === 'medical'
        ? parseFloat(pricing.dhl_medical_price)
        : parseFloat(pricing.dhl_standard_price);

    // Obtener tipo de cambio live, mismo orden que el dashboard web:
    // 1) tipo_cambio_final de exchange_rate_config para dhl_monterrey
    // 2) ultimo_tc_api de cualquier fila activa en exchange_rate_config
    // 3) último rate registrado en la tabla exchange_rates (histórico API)
    let exchangeRate = 0;
    try {
      const fxRes = await pool.query(
        `SELECT
           COALESCE(
             (SELECT tipo_cambio_final FROM exchange_rate_config WHERE servicio = 'dhl_monterrey' AND estado = true LIMIT 1),
             (SELECT ultimo_tc_api      FROM exchange_rate_config WHERE estado = true AND ultimo_tc_api IS NOT NULL ORDER BY id DESC LIMIT 1),
             (SELECT rate               FROM exchange_rates ORDER BY created_at DESC LIMIT 1)
           )::numeric as tc`
      );
      if (fxRes.rows.length > 0 && fxRes.rows[0].tc) {
        exchangeRate = parseFloat(fxRes.rows[0].tc) || 0;
      }
    } catch (_) { /* DB no disponible */ }
    if (!exchangeRate || exchangeRate <= 0) {
      console.warn('[DHL] No se pudo obtener TC desde DB, usando último conocido o 18.50');
      exchangeRate = 18.50;
    }
    const importCostMxn = importCostUsd * exchangeRate;

    // Calcular peso volumétrico
    const volWeight = (length_cm && width_cm && height_cm) 
      ? (length_cm * width_cm * height_cm) / 5000 
      : null;

    // Obtener costo interno (lo que nos cuesta a nosotros) basado en tipo
    const costRateResult = await pool.query(
      'SELECT cost_usd FROM dhl_cost_rates WHERE rate_type = $1 AND is_active = true',
      [priceType]
    );
    const internalCost = costRateResult.rows.length > 0 ? parseFloat(costRateResult.rows[0].cost_usd) : null;

    // Impuesto DHL: si ya hay una nota de impuestos registrada para esta guía
    // (caja chica) y su monto es >= al default, se aplica ese monto; si no, el default.
    const importTaxMxn = await resolveDhlTaxForNewBox(
      [inbound_tracking, secondary_tracking], secondary_tracking, userId || null);
    let totalWithTax = importCostMxn !== null ? importCostMxn + importTaxMxn : importTaxMxn;

    // Guía con proceso especial (pedimento individual, agencia externa): su
    // costo no sale de la tarifa, lo determina quien hizo el trámite (tarea 573).
    //
    // Si la prealerta ya trae el costo, la guía sigue su curso normal: entra con
    // ese número en vez del de tarifa y al cliente se le avisa como siempre.
    // Si todavía no lo trae, se captura igual —para que la caja no quede sin
    // registro en bodega— pero SIN costo y sin avisarle al cliente: si no,
    // vería un número que no es.
    const prealerta = await prealertaPendienteDe([inbound_tracking, secondary_tracking]);
    const costoPrealerta = prealerta && prealerta.costo_mxn != null ? Number(prealerta.costo_mxn) : null;
    const retenida = !!prealerta && costoPrealerta === null;
    let costoUsdFinal = importCostUsd;
    if (costoPrealerta !== null) {
      totalWithTax = costoPrealerta;
      costoUsdFinal = exchangeRate > 0 ? Math.round((costoPrealerta / exchangeRate) * 100) / 100 : importCostUsd;
    } else if (prealerta) {
      totalWithTax = 0;
    }

    // Insertar registro con costo interno auto-asignado
    const result = await pool.query(`
      INSERT INTO dhl_shipments (
        inbound_tracking, secondary_tracking, user_id, box_id, product_type, description,
        weight_kg, length_cm, width_cm, height_cm, volumetric_weight,
        photos, inspected_by, inspected_at,
        exchange_rate, import_cost_usd, import_cost_mxn, import_tax_mxn,
        assigned_cost_usd, cost_rate_type, cost_assigned_at, cost_assigned_by,
        cost_payment_status,
        total_cost_mxn,
        status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), $14, $15, $16, $20, $17, $18, NOW(), $19, 'pending', COALESCE($16::numeric,0), 'received_mty')
      RETURNING *
    `, [
      inbound_tracking, secondary_tracking || null,
      userId || null, effectiveBoxId, priceType, description,
      weight_kg, length_cm, width_cm, height_cm, volWeight,
      JSON.stringify(photos || []), inspectorId,
      exchangeRate, costoUsdFinal, totalWithTax,
      internalCost, internalCost ? priceType : null, internalCost ? inspectorId : null,
      importTaxMxn
    ]);

    // La guía queda retenida: existe y se puede rastrear, pero su costo no se
    // muestra al cliente ni a su asesor hasta que operaciones asigne el real.
    if (prealerta) {
      if (retenida) {
        await pool.query(`UPDATE dhl_shipments SET costo_retenido = TRUE WHERE id = $1`, [result.rows[0].id]);
      }
      await pool.query(
        `UPDATE dhl_prealertas
            SET shipment_id = $2, llego_at = NOW()${retenida ? '' : ', estado = \'liberada\', liberada_at = NOW()'}
          WHERE id = $1`,
        [prealerta.id, result.rows[0].id]);
    }

    // Con nota de impuestos ya registrada, la caja nueva cambia el reparto: se
    // vuelve a cruzar para que todas las cajas no pagadas lleven su parte y la
    // suma de la guía no pase del total.
    try {
      const notaGuia = await getDhlTaxNote([inbound_tracking, secondary_tracking]);
      if (notaGuia) {
        await crossDhlTaxNote(secondary_tracking || inbound_tracking, notaGuia.amount, notaGuia.pieces);
      }
    } catch (e: any) { console.warn('[DHL] re-cruce de nota tras alta:', e?.message); }

    // Enviar notificación al usuario (solo si tiene cuenta; los legacy sin
    // cuenta no tienen a quién notificar hasta que activen su usuario).
    // Con prealerta el aviso se guarda para cuando tenga su costo real.
    if (userId && !retenida) {
    await createNotification(
      userId,
      'PACKAGE_RECEIVED',
      `📦 Tu paquete DHL con guía ${secondary_tracking || inbound_tracking} ha llegado a nuestro CEDIS en Monterrey y ha sido auditado correctamente.`,
      {
        tracking: secondary_tracking || inbound_tracking,
        shipmentId: result.rows[0].id,
        service: 'DHL'
      },
      '/dhl-dashboard'
    );
    }

    // ===== Notificación Push + WhatsApp según preferencias del cliente =====
    if (userId && !retenida) try {
      const prefRow = await pool.query(
        `SELECT notif_push, notif_whatsapp, notif_dhl, phone, phone_verified, whatsapp_verified, full_name
         FROM users WHERE id = $1`,
        [userId]
      );
      const prefs = prefRow.rows[0] || {};
      const wantPush = prefs.notif_push !== false;
      const wantService = prefs.notif_dhl !== false;
      const wantWhatsapp = prefs.notif_whatsapp !== false && (prefs.phone_verified === true || prefs.whatsapp_verified === true);

      const notifTitle = `📦 Paquete recibido · DHL`;
      const masterTracking = secondary_tracking || inbound_tracking;
      const notifBody = `Tu paquete DHL ${masterTracking} llegó a nuestro CEDIS en Monterrey.`;
      const notifData = { screen: 'Home', tracking: masterTracking, service: 'DHL' };

      if (wantPush && wantService) {
        const { sendPushToUsers } = await import('./pushService').catch(() => ({ sendPushToUsers: undefined })) as any;
        if (typeof sendPushToUsers === 'function') {
          await sendPushToUsers([userId], { title: notifTitle, body: notifBody, data: notifData, notificationType: 'package_received' }).catch((e: any) => console.warn('[DHL/push] failed:', e?.message));
        }
      }

      if (wantWhatsapp && wantService && prefs.phone) {
        const { sendPoboxReceptionNotification } = await import('./whatsappService').catch(() => ({ sendPoboxReceptionNotification: undefined })) as any;
        if (typeof sendPoboxReceptionNotification === 'function') {
          // DHL: 1 caja; guía origen = tracking DHL de entrada (inbound_tracking)
          await sendPoboxReceptionNotification(prefs.phone, prefs.full_name || 'Cliente', masterTracking, 1, inbound_tracking || masterTracking, 'DHL').catch((e: any) => console.warn('[DHL/whatsapp] failed:', e?.message));
        } else {
          console.warn('[DHL/whatsapp] sendPoboxReceptionNotification no disponible');
        }
      } else {
        console.log('[DHL/whatsapp] skip — wantWhatsapp:', wantWhatsapp, 'wantService:', wantService, 'phone:', !!prefs.phone);
      }
    } catch (notifErr: any) {
      console.warn('[DHL] Error enviando notificaciones push/whatsapp:', notifErr?.message);
    }

    res.json({
      success: true,
      message: 'Paquete recibido y auditado',
      shipment: result.rows[0]
    });
  } catch (error) {
    console.error('Error recibiendo paquete DHL:', error);
    res.status(500).json({ error: 'Error al registrar paquete' });
  }
};

// POST /api/admin/dhl/quote - Cotizar última milla
export const quoteDhlShipment = async (req: Request, res: Response) => {
  try {
    const { shipment_id, address_id } = req.body;

    // Obtener datos del envío
    const shipmentResult = await pool.query(
      'SELECT * FROM dhl_shipments WHERE id = $1',
      [shipment_id]
    );
    if (shipmentResult.rows.length === 0) {
      return res.status(404).json({ error: 'Envío no encontrado' });
    }
    const shipment = shipmentResult.rows[0];

    // Obtener dirección de destino
    const addressResult = await pool.query(
      'SELECT * FROM addresses WHERE id = $1',
      [address_id]
    );
    if (addressResult.rows.length === 0) {
      return res.status(404).json({ error: 'Dirección no encontrada' });
    }
    const address = addressResult.rows[0];

    // Cotizar con Skydropx - usar la firma correcta (originZip, destZip, parcel)
    const weight = Math.max(
      parseFloat(shipment.weight_kg) || 1,
      parseFloat(shipment.volumetric_weight) || 1
    );

    const parcel = {
      weight,
      length: parseFloat(shipment.length_cm) || 30,
      width: parseFloat(shipment.width_cm) || 30,
      height: parseFloat(shipment.height_cm) || 30
    };

    // Cotizar desde MTY (64000) al destino
    const rates = await skydropx.quoteShipment('64000', address.zip_code, parcel);

    // Calcular totales
    const ratesWithTotal = rates.map((rate: any) => ({
      ...rate,
      import_cost_mxn: parseFloat(shipment.import_cost_mxn),
      national_cost_mxn: rate.totalPrice,
      total_cost_mxn: parseFloat(shipment.import_cost_mxn) + rate.totalPrice
    }));

    res.json({
      shipment,
      address,
      rates: ratesWithTotal
    });
  } catch (error) {
    console.error('Error cotizando envío DHL:', error);
    res.status(500).json({ error: 'Error al cotizar envío' });
  }
};

// POST /api/admin/dhl/dispatch - Despachar con guía nacional
export const dispatchDhlShipment = async (req: Request, res: Response) => {
  try {
    const { shipment_id, address_id, carrier_code } = req.body;
    const dispatchedBy = (req as any).user?.userId;

    // Obtener datos del envío
    const shipmentResult = await pool.query(
      'SELECT * FROM dhl_shipments WHERE id = $1',
      [shipment_id]
    );
    if (shipmentResult.rows.length === 0) {
      return res.status(404).json({ error: 'Envío no encontrado' });
    }
    const shipment = shipmentResult.rows[0];

    if (shipment.status === 'dispatched') {
      return res.status(400).json({ error: 'Este envío ya fue despachado' });
    }

    // Obtener dirección
    const addressResult = await pool.query(
      'SELECT * FROM addresses WHERE id = $1',
      [address_id]
    );
    if (addressResult.rows.length === 0) {
      return res.status(404).json({ error: 'Dirección no encontrada' });
    }
    const address = addressResult.rows[0];

    // Crear envío en Skydropx
    const weight = Math.max(
      parseFloat(shipment.weight_kg) || 1,
      parseFloat(shipment.volumetric_weight) || 1
    );

    // Preparar dirección destino
    const addressTo = {
      name: address.full_name,
      address1: address.street,
      city: address.city,
      province: address.state,
      zip: address.zip_code,
      country: 'MX',
      phone: address.phone || '0000000000',
      email: address.email || 'envio@entregax.com'
    };

    // Preparar paquete
    const parcel = {
      weight,
      length: parseFloat(shipment.length_cm) || 30,
      width: parseFloat(shipment.width_cm) || 30,
      height: parseFloat(shipment.height_cm) || 30
    };

    const skydropxResult = await skydropx.createShipment(addressTo, parcel);

    if (!skydropxResult.success || !skydropxResult.rates || skydropxResult.rates.length === 0) {
      return res.status(500).json({ error: 'No se pudo crear el envío en Skydropx' });
    }

    // Seleccionar la tarifa (por ahora la primera/más barata)
    const selectedRate = skydropxResult.rates[0]!;

    // Generar etiqueta
    const labelResult = await skydropx.createLabel(selectedRate.id);

    if (!labelResult.success) {
      return res.status(500).json({ error: 'No se pudo generar la etiqueta' });
    }

    // Actualizar registro
    const updateResult = await pool.query(`
      UPDATE dhl_shipments 
      SET delivery_address_id = $1,
          national_carrier = $2,
          national_tracking = $3,
          national_cost_mxn = $4,
          national_label_url = $5,
          total_cost_mxn = import_cost_mxn + $4,
          status = 'dispatched',
          dispatched_at = NOW(),
          dispatched_by = $6,
          updated_at = NOW()
      WHERE id = $7
      RETURNING *
    `, [
      address_id,
      selectedRate.provider,
      labelResult.trackingNumber,
      selectedRate.totalPrice,
      labelResult.labelUrl,
      dispatchedBy,
      shipment_id
    ]);

    // Enviar notificación de despacho al usuario
    await createNotification(
      shipment.user_id,
      'PACKAGE_IN_TRANSIT',
      `🚚 Tu paquete DHL con guía ${shipment.inbound_tracking} ha sido despachado. Guía nacional: ${labelResult.trackingNumber} (${selectedRate.provider})`,
      { 
        tracking: shipment.inbound_tracking,
        nationalTracking: labelResult.trackingNumber,
        carrier: selectedRate.provider,
        service: 'DHL'
      },
      '/dhl-dashboard'
    );

    res.json({
      success: true,
      message: 'Envío despachado exitosamente',
      shipment: updateResult.rows[0],
      label_url: labelResult.labelUrl,
      tracking_number: labelResult.trackingNumber
    });
  } catch (error) {
    console.error('Error despachando envío DHL:', error);
    res.status(500).json({ error: 'Error al despachar envío' });
  }
};

// =========================================
// ESTADÍSTICAS
// =========================================

// GET /api/admin/dhl/stats - Estadísticas del dashboard
export const getDhlStats = async (_req: Request, res: Response) => {
  try {
    // Totales por status
    const statusStats = await pool.query(`
      SELECT 
        status,
        COUNT(*) as count,
        SUM(import_cost_mxn) as import_total,
        SUM(national_cost_mxn) as national_total,
        SUM(total_cost_mxn) as grand_total
      FROM dhl_shipments
      GROUP BY status
    `);

    // Hoy
    const todayStats = await pool.query(`
      SELECT 
        COUNT(*) as received_today,
        SUM(CASE WHEN status = 'dispatched' THEN 1 ELSE 0 END) as dispatched_today
      FROM dhl_shipments
      WHERE DATE(created_at) = CURRENT_DATE
    `);

    // Por tipo de producto
    const productStats = await pool.query(`
      SELECT 
        product_type,
        COUNT(*) as count
      FROM dhl_shipments
      GROUP BY product_type
    `);

    // Top clientes
    const topClients = await pool.query(`
      SELECT 
        u.id,
        u.full_name,
        u.box_id,
        COUNT(*) as shipments,
        SUM(ds.total_cost_mxn) as total_spent
      FROM dhl_shipments ds
      JOIN users u ON ds.user_id = u.id
      GROUP BY u.id, u.full_name, u.box_id
      ORDER BY shipments DESC
      LIMIT 10
    `);

    res.json({
      by_status: statusStats.rows,
      today: todayStats.rows[0],
      by_product_type: productStats.rows,
      top_clients: topClients.rows
    });
  } catch (error) {
    console.error('Error obteniendo estadísticas DHL:', error);
    res.status(500).json({ error: 'Error al obtener estadísticas' });
  }
};

// =========================================
// ENDPOINTS PARA CLIENTE (APP MÓVIL)
// =========================================

// GET /api/client/dhl/pending - Paquetes pendientes de pago
export const getClientDhlPending = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.userId;

    const result = await pool.query(`
      SELECT 
        ds.*,
        a.street as delivery_street,
        a.city as delivery_city,
        a.state as delivery_state
      FROM dhl_shipments ds
      LEFT JOIN addresses a ON ds.delivery_address_id = a.id
      WHERE ds.user_id = $1
        -- Guía con proceso especial: no se le enseña al cliente mientras su
        -- costo siga retenido, para que no vea un número que no es (tarea 573).
        AND COALESCE(ds.costo_retenido, FALSE) = FALSE
        AND ds.status IN ('received_mty', 'quoted')
      ORDER BY ds.created_at DESC
    `, [userId]);

    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo paquetes pendientes:', error);
    res.status(500).json({ error: 'Error al obtener paquetes' });
  }
};

// GET /api/client/dhl/history - Historial de envíos
export const getClientDhlHistory = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.userId;

    const result = await pool.query(`
      SELECT 
        ds.*,
        a.street as delivery_street,
        a.city as delivery_city,
        a.state as delivery_state
      FROM dhl_shipments ds
      LEFT JOIN addresses a ON ds.delivery_address_id = a.id
      WHERE ds.user_id = $1
        -- Retenida por proceso especial: todavía no es suya de cara al cliente.
        AND COALESCE(ds.costo_retenido, FALSE) = FALSE
      ORDER BY ds.created_at DESC
      LIMIT 50
    `, [userId]);

    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo historial DHL:', error);
    res.status(500).json({ error: 'Error al obtener historial' });
  }
};

// POST /api/client/dhl/quote - Cliente cotiza última milla
export const clientQuoteDhl = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.userId;
    const { shipment_id, address_id } = req.body;

    // Verificar que el envío pertenece al cliente
    const shipmentResult = await pool.query(
      'SELECT * FROM dhl_shipments WHERE id = $1 AND user_id = $2',
      [shipment_id, userId]
    );
    if (shipmentResult.rows.length === 0) {
      return res.status(404).json({ error: 'Envío no encontrado' });
    }
    const shipment = shipmentResult.rows[0];

    // Verificar que la dirección pertenece al cliente
    const addressResult = await pool.query(
      'SELECT * FROM addresses WHERE id = $1 AND user_id = $2',
      [address_id, userId]
    );
    if (addressResult.rows.length === 0) {
      return res.status(404).json({ error: 'Dirección no encontrada' });
    }
    const address = addressResult.rows[0];

    // Cotizar con Skydropx - usar firma correcta (originZip, destZip, parcel)
    const weight = Math.max(
      parseFloat(shipment.weight_kg) || 1,
      parseFloat(shipment.volumetric_weight) || 1
    );

    const parcel = {
      weight,
      length: parseFloat(shipment.length_cm) || 30,
      width: parseFloat(shipment.width_cm) || 30,
      height: parseFloat(shipment.height_cm) || 30
    };

    // Cotizar desde MTY (64000) al destino
    const rates = await skydropx.quoteShipment('64000', address.zip_code, parcel);

    // Calcular totales
    const ratesWithTotal = rates.map((rate: any) => ({
      carrier: rate.provider,
      service: rate.serviceName,
      delivery_days: rate.deliveryDays,
      national_cost_mxn: rate.totalPrice,
      import_cost_mxn: parseFloat(shipment.import_cost_mxn),
      total_cost_mxn: parseFloat(shipment.import_cost_mxn) + rate.totalPrice
    }));

    // Actualizar estado del envío
    await pool.query(
      'UPDATE dhl_shipments SET status = $1, delivery_address_id = $2, updated_at = NOW() WHERE id = $3',
      ['quoted', address_id, shipment_id]
    );

    res.json({
      shipment: {
        id: shipment.id,
        tracking: shipment.inbound_tracking,
        product_type: shipment.product_type,
        import_cost_usd: shipment.import_cost_usd,
        import_cost_mxn: shipment.import_cost_mxn
      },
      address: {
        id: address.id,
        full_name: address.full_name,
        street: address.street,
        city: address.city,
        state: address.state,
        zip_code: address.zip_code
      },
      rates: ratesWithTotal
    });
  } catch (error) {
    console.error('Error cotizando DHL:', error);
    res.status(500).json({ error: 'Error al cotizar' });
  }
};

// =========================================
// IA: MEDICIÓN DE CAJAS CON VISIÓN POR COMPUTADORA
// POST /api/admin/dhl/measure-box
// Recibe imagen base64 y retorna dimensiones L x W x H
// =========================================

/**
 * Medición de cajas usando análisis de imagen.
 * En producción, esto se conectaría a un servicio Python con OpenCV.
 * Por ahora, usamos estimación basada en detección de bordes simple.
 * 
 * La plantilla verde de 50x50 cm sirve como referencia para escalar.
 */
export const measureBoxFromImage = async (req: Request, res: Response) => {
  try {
    const { image } = req.body;

    if (!image) {
      return res.status(400).json({ error: 'Se requiere imagen en base64' });
    }

    // En producción: Enviar a microservicio Python con OpenCV
    // Por ahora: Estimación básica o valores default
    
    // Simular procesamiento de IA (en producción llamar a servicio externo)
    // const pythonResponse = await axios.post('http://ai-service:5000/measure', { image });
    
    // Valores estimados (en producción vendrían del análisis de imagen)
    // TODO: Implementar servicio Python con OpenCV para medición real
    const estimatedDimensions = estimateBoxDimensions(image);

    res.json({
      success: true,
      ...estimatedDimensions,
      method: 'estimation', // Cambiar a 'opencv' cuando se implemente
      message: 'Medidas estimadas. Verifica y ajusta si es necesario.'
    });

  } catch (error) {
    console.error('Error midiendo caja:', error);
    res.status(500).json({ 
      error: 'Error al procesar imagen',
      success: false,
      // Valores default para que el flujo pueda continuar
      length_cm: 30,
      width_cm: 25,
      height_cm: 20
    });
  }
};

/**
 * Estimación básica de dimensiones basada en análisis de imagen.
 * En una implementación real, esto usaría OpenCV para:
 * 1. Detectar la plantilla verde de referencia (50x50 cm)
 * 2. Detectar los bordes de la caja
 * 3. Calcular pixeles por centímetro
 * 4. Medir largo, ancho y alto
 */
function estimateBoxDimensions(imageBase64: string): { length_cm: number; width_cm: number; height_cm: number; confidence: number } {
  // Analizar tamaño de la imagen en base64
  const imageSize = imageBase64.length;
  
  // Heurística simple basada en tamaño de imagen
  // Imágenes más grandes = mejor resolución = cajas más grandes detectadas
  // Esto es solo un placeholder - la implementación real usaría visión por computadora
  
  let length_cm = 35;
  let width_cm = 25;
  let height_cm = 20;
  let confidence = 0.6;

  // Variación basada en características de la imagen
  if (imageSize > 500000) {
    // Imagen de alta resolución
    length_cm = Math.round(30 + Math.random() * 20);
    width_cm = Math.round(20 + Math.random() * 15);
    height_cm = Math.round(15 + Math.random() * 15);
    confidence = 0.75;
  } else if (imageSize > 200000) {
    // Imagen media
    length_cm = Math.round(25 + Math.random() * 15);
    width_cm = Math.round(18 + Math.random() * 12);
    height_cm = Math.round(12 + Math.random() * 10);
    confidence = 0.65;
  }

  return {
    length_cm,
    width_cm,
    height_cm,
    confidence
  };
}

// =========================================
// ¿LA GUIA YA ENTRO EN UN COBRO?
// =========================================
// Una guía que ya va dentro de una orden de pago no se puede borrar ni cambiar
// de suite: el pago la referencia por id y, si desaparece, el cobro ya no cuadra
// guía por guía y nadie puede reconstruir qué se pagó (tarea 673).
//
// Devuelve el folio del cobro que la retiene, o null si está libre.
const cobroQueRetieneGuia = async (
  client: PoolClient,
  ship: any
): Promise<string | null> => {
  // Se busca primero el cobro concreto para poder nombrarlo: decirle al
  // operador "está en el cobro UW-84444F3F" le sirve, "ya está pagada" no.
  //
  // pobox_payments.package_ids puede traer los ids como número o como texto, y
  // los ids de DHL colisionan con los de packages: de ahí el filtro por
  // service_type.
  const pago = await client.query(
    `SELECT payment_reference, id FROM pobox_payments
      WHERE service_type = 'AA_DHL'
        AND status <> 'cancelled'
        AND jsonb_typeof(package_ids) = 'array'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(package_ids) e WHERE e = $1
        )
      ORDER BY created_at DESC
      LIMIT 1`,
    [String(ship.id)]
  );
  if (pago.rows.length > 0) {
    return String(pago.rows[0].payment_reference || `pago #${pago.rows[0].id}`);
  }

  const guias = [ship.secondary_tracking, ship.inbound_tracking]
    .filter(Boolean)
    .map((g: any) => String(g));
  if (guias.length > 0) {
    const orden = await client.query(
      `SELECT folio FROM advisor_payment_orders
        WHERE status <> 'cancelado'
          AND jsonb_typeof(trackings) = 'array'
          AND EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(trackings) t WHERE t = ANY($1::text[])
          )
        ORDER BY created_at DESC
        LIMIT 1`,
      [guias]
    );
    if (orden.rows.length > 0) return String(orden.rows[0].folio);
  }

  // Red de seguridad: ya tiene dinero aplicado aunque no encontremos la orden.
  if (Number(ship.monto_pagado || 0) > 0) {
    return String(ship.payment_reference || 'un pago ya registrado');
  }

  return null;
};

// Deja constancia en audit_log de lo que se hizo con una guía, con la fila
// completa en metadata. El borrado no dejaba ningún rastro y los montos con que
// se capturó una guía eliminada eran irrecuperables (tarea 673).
const registrarMovimientoGuia = async (
  client: PoolClient,
  accion: string,
  ship: any,
  userId: number,
  detalles: Record<string, any>
) => {
  await client.query(
    `INSERT INTO audit_log (action, entity_type, entity_id, user_id, details, metadata)
     VALUES ($1, 'dhl_shipment', $2, $3, $4::jsonb, $5::jsonb)`,
    [accion, ship.id, userId || null, JSON.stringify(detalles), JSON.stringify(ship)]
  );
};

// =========================================
// ELIMINAR GUIA DHL (solo Super Admin)
// =========================================
// DELETE /api/admin/dhl/shipments/:id
export const deleteDhlShipment = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const userId = (req as any).user?.userId;
  const role = String((req as any).user?.role || '').toLowerCase();
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: 'ID invalido' });
  }

  // Autorización: super_admin/admin, o usuario con permiso de EDICIÓN del panel
  // DHL Monterrey (ops_mx_cedis).
  if (!['super_admin', 'admin'].includes(role)) {
    const perm = await pool.query(
      `SELECT 1 FROM user_panel_permissions
        WHERE user_id = $1 AND panel_key = 'ops_mx_cedis' AND can_edit = TRUE
        LIMIT 1`,
      [userId]
    );
    if (perm.rows.length === 0) {
      return res.status(403).json({ error: 'No autorizado para eliminar guías DHL. Requiere permiso de edición del módulo DHL Monterrey.' });
    }
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT * FROM dhl_shipments WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (found.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Guia no encontrada' });
    }
    const ship = found.rows[0];

    // Candado: si la guía ya va dentro de un cobro, borrarla descuadra el pago.
    // Se captura con la suite equivocada, se borra, se recaptura con la correcta
    // y el pago queda apuntando a un id que ya no existe (tarea 673).
    const cobro = await cobroQueRetieneGuia(client, ship);
    if (cobro) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `Esta guía ya está incluida en el cobro ${cobro}. No se puede eliminar porque el pago dejaría de cuadrar. Si la suite está equivocada usa "Cambiar suite"; si el cobro ya está pagado, repórtalo para resolverlo junto con el pago.`,
        cobro,
      });
    }

    // Constancia del borrado con la fila completa: antes no quedaba ningún
    // rastro y los montos de una guía eliminada eran irrecuperables.
    await registrarMovimientoGuia(client, 'dhl_shipment_delete', ship, userId, {
      inbound_tracking: ship.inbound_tracking,
      secondary_tracking: ship.secondary_tracking,
      box_id: ship.box_id,
      total_cost_mxn: ship.total_cost_mxn,
      motivo: String(req.body?.motivo || '').trim() || null,
    });

    // Limpieza de dependencias conocidas (best-effort por tabla).
    // SAVEPOINT is required: a failed query aborts the entire PG transaction,
    // so swallowing the JS error is not enough — we must also rollback to the savepoint.
    const cleanup = [
      `DELETE FROM dhl_shipment_payments WHERE shipment_id = $1`,
      `DELETE FROM dhl_shipment_audit_log WHERE shipment_id = $1`,
      `UPDATE caja_chica_movements SET dhl_shipment_id = NULL WHERE dhl_shipment_id = $1`,
      `UPDATE commissions SET reference_id = NULL WHERE reference_type = 'dhl_shipment' AND reference_id = $1`,
    ];
    for (let i = 0; i < cleanup.length; i++) {
      const sp = `sp_dhl_cleanup_${i}`;
      await client.query(`SAVEPOINT ${sp}`);
      try {
        await client.query(cleanup[i]!, [id]);
        await client.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (_) {
        await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
      }
    }

    await client.query('DELETE FROM dhl_shipments WHERE id = $1', [id]);
    await client.query('COMMIT');

    console.log(`[DHL] Guia #${id} (${ship.inbound_tracking}) eliminada por usuario #${userId}`);
    return res.json({
      success: true,
      message: `Guia ${ship.inbound_tracking} eliminada`,
      shipment_id: id,
    });
  } catch (error: any) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error eliminando guia DHL:', error);
    return res.status(500).json({ error: 'Error al eliminar guia', details: error?.message });
  } finally {
    client.release();
  }
};

// =========================================
// CAMBIAR LA SUITE DE UNA GUIA DHL
// =========================================
// PATCH /api/admin/dhl/shipments/:id/suite
// body: { box_id: string, motivo?: string }
//
// Cuando una guía se captura con la suite equivocada, hasta ahora la única
// salida era borrarla y volverla a capturar. Eso es lo que rompió el cobro de
// la tarea 673. Aquí se reasigna al cliente correcto sin borrar nada.
export const cambiarSuiteDhlShipment = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const userId = (req as any).user?.userId;
  const role = String((req as any).user?.role || '').toLowerCase();
  const boxIdDestino = String(req.body?.box_id || '').trim().toUpperCase();

  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: 'ID invalido' });
  }
  if (!boxIdDestino) {
    return res.status(400).json({ error: 'Indica la suite a la que pertenece la guía' });
  }

  // Mismo permiso que eliminar: es una corrección de la misma naturaleza.
  if (!['super_admin', 'admin'].includes(role)) {
    const perm = await pool.query(
      `SELECT 1 FROM user_panel_permissions
        WHERE user_id = $1 AND panel_key = 'ops_mx_cedis' AND can_edit = TRUE
        LIMIT 1`,
      [userId]
    );
    if (perm.rows.length === 0) {
      return res.status(403).json({ error: 'No autorizado para cambiar la suite. Requiere permiso de edición del módulo DHL Monterrey.' });
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT * FROM dhl_shipments WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (found.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Guia no encontrada' });
    }
    const ship = found.rows[0];

    if (String(ship.box_id || '').toUpperCase() === boxIdDestino) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `La guía ya está en la suite ${boxIdDestino}` });
    }

    // Mover de cliente una guía ya cobrada mueve dinero entre dos cuentas: eso
    // no se resuelve desde esta pantalla.
    const cobro = await cobroQueRetieneGuia(client, ship);
    if (cobro) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `Esta guía ya está incluida en el cobro ${cobro}. Cambiarla de suite movería dinero entre dos clientes, así que hay que resolverlo junto con el pago. Repórtalo en vez de borrarla.`,
        cobro,
      });
    }

    const destino = await client.query(
      `SELECT id, box_id, full_name FROM users
        WHERE UPPER(TRIM(box_id)) = $1 AND is_active = TRUE
        LIMIT 1`,
      [boxIdDestino]
    );
    if (destino.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: `No existe un cliente activo con la suite ${boxIdDestino}` });
    }
    const cliente = destino.rows[0];

    await registrarMovimientoGuia(client, 'dhl_shipment_suite_change', ship, userId, {
      inbound_tracking: ship.inbound_tracking,
      secondary_tracking: ship.secondary_tracking,
      suite_anterior: ship.box_id,
      suite_nueva: cliente.box_id,
      user_id_anterior: ship.user_id,
      user_id_nuevo: cliente.id,
      motivo: String(req.body?.motivo || '').trim() || null,
    });

    await client.query(
      `UPDATE dhl_shipments
          SET user_id = $1, box_id = $2, updated_at = NOW()
        WHERE id = $3`,
      [cliente.id, cliente.box_id, id]
    );
    await client.query('COMMIT');

    console.log(`[DHL] Guia #${id} (${ship.inbound_tracking}) movida de ${ship.box_id} a ${cliente.box_id} por usuario #${userId}`);
    return res.json({
      success: true,
      message: `Guía ${ship.inbound_tracking} movida de ${ship.box_id} a ${cliente.box_id} (${cliente.full_name}). El costo se queda como se capturó: revísalo si la tarifa del cliente nuevo es distinta.`,
      shipment_id: id,
      box_id: cliente.box_id,
    });
  } catch (error: any) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error cambiando suite de guia DHL:', error);
    return res.status(500).json({ error: 'Error al cambiar la suite', details: error?.message });
  } finally {
    client.release();
  }
};

// =========================================
// CAMBIAR TIPO DE PRODUCTO (requiere PIN de supervisor)
// =========================================
// PATCH /api/admin/dhl/shipments/:id/product-type
// body: { product_type: 'standard' | 'high_value' | 'medical', supervisor_pin: string }
export const updateDhlShipmentProductType = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const { product_type, supervisor_pin } = req.body || {};
  const requesterId = (req as any).user?.userId;

  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: 'ID invalido' });
  }
  if (!['standard', 'high_value', 'medical'].includes(product_type)) {
    return res.status(400).json({ error: 'product_type debe ser standard, high_value o medical' });
  }
  if (!supervisor_pin || String(supervisor_pin).trim().length < 4) {
    return res.status(400).json({ error: 'PIN de supervisor requerido' });
  }

  try {
    // 1) Validar PIN de supervisor (mismos roles que validateSupervisor)
    const { puedeTenerPinSql } = await import('./warehouseController');
    const sup = await pool.query(
      `SELECT u.id, u.full_name, u.email, u.role
       FROM users u
       WHERE (u.supervisor_pin = $1 OR u.supervisor_pin_corto = $1)
         AND ${puedeTenerPinSql('u')}
       LIMIT 1`,
      [String(supervisor_pin).trim()]
    );
    if (sup.rows.length === 0) {
      try {
        await pool.query(
          `INSERT INTO supervisor_authorizations (requester_id, action_type, success, ip_address, created_at)
           VALUES ($1, $2, FALSE, $3, NOW())`,
          [requesterId || null, 'dhl_product_type_change', (req as any).ip]
        );
      } catch (_) { /* tabla puede no existir */ }
      // ¿Quien intenta puede tener PIN y todavía no lo creó? Se le dice cómo, en
      // vez de dejarlo seguir usando el PIN de otra cuenta.
      const yo = requesterId ? await pool.query(
        `SELECT (u.supervisor_pin IS NOT NULL OR u.supervisor_pin_corto IS NOT NULL) AS tiene_pin, ${puedeTenerPinSql('u')} AS puede
           FROM users u WHERE u.id = $1`, [requesterId]).catch(() => ({ rows: [] as any[] })) : { rows: [] as any[] };
      if (yo.rows[0]?.puede && !yo.rows[0]?.tiene_pin) {
        return res.status(403).json({
          error: 'PIN incorrecto. Todavía no tienes tu propio PIN de supervisor.',
          crear_pin: true,
          ayuda: 'Crea tu PIN personal: cada autorización queda a tu nombre. El PIN de otra cuenta ya no sirve para autorizar por ti.',
        });
      }
      return res.status(403).json({ error: 'PIN de supervisor incorrecto' });
    }
    const supervisor = sup.rows[0];

    // 2) Obtener guia, tipo anterior e insumos para recalcular el precio.
    const cur = await pool.query(
      `SELECT ds.id, ds.inbound_tracking, ds.secondary_tracking, ds.product_type, ds.user_id,
              ds.exchange_rate, ds.import_tax_mxn, ds.national_cost_mxn,
              ds.import_cost_usd, ds.import_cost_mxn, ds.total_cost_mxn,
              ds.paid_at, ds.monto_pagado,
              u.full_name AS client_name, u.box_id AS client_box_id,
              u.dhl_standard_price, u.dhl_high_value_price, u.dhl_medical_price
       FROM dhl_shipments ds
       LEFT JOIN users u ON u.id = ds.user_id
       WHERE ds.id = $1`,
      [id]
    );
    if (cur.rows.length === 0) {
      return res.status(404).json({ error: 'Guia no encontrada' });
    }
    const before = cur.rows[0];
    const oldType: string = before.product_type || 'standard';
    if (oldType === product_type) {
      return res.json({
        success: true,
        message: 'El tipo ya esta asignado, sin cambios',
        shipment_id: id,
        product_type,
        supervisor_name: supervisor.full_name,
      });
    }

    // 3) Recalcular el precio según la tarifa del nuevo tipo (solo si NO está
    //    pagada). import_cost_mxn = tarifaUSD × TC-de-la-guía + impuesto;
    //    total = eso + costo nacional. Las pagadas conservan su precio.
    const tariffStd = before.dhl_standard_price != null ? Number(before.dhl_standard_price) : 145;
    const tariffHv = before.dhl_high_value_price != null ? Number(before.dhl_high_value_price) : 225;
    const tariffMed = before.dhl_medical_price != null ? Number(before.dhl_medical_price) : 300;
    const newUsd = product_type === 'high_value' ? tariffHv
      : product_type === 'medical' ? tariffMed
      : tariffStd;
    const isPaid = before.paid_at != null || Number(before.monto_pagado || 0) > 0;
    const tc = Number(before.exchange_rate || 0);
    const tax = Number(before.import_tax_mxn || 0);
    const national = Number(before.national_cost_mxn || 0);
    let newImportMxn: number | null = null;
    let newTotal: number | null = null;
    if (!isPaid && tc > 0) {
      newImportMxn = Math.round((newUsd * tc + tax) * 100) / 100;
      newTotal = Math.round((newUsd * tc + tax + national) * 100) / 100;
      await pool.query(
        `UPDATE dhl_shipments
            SET product_type = $1, import_cost_usd = $2, import_cost_mxn = $3, total_cost_mxn = $4, updated_at = NOW()
          WHERE id = $5`,
        [product_type, newUsd, newImportMxn, newTotal, id]
      );
    } else {
      // Pagada (o sin TC): solo cambia la etiqueta, se conserva el precio.
      await pool.query(
        `UPDATE dhl_shipments SET product_type = $1, updated_at = NOW() WHERE id = $2`,
        [product_type, id]
      );
    }

    // 3.5) Historial de cambios de tipo de producto (guía + supervisor).
    await pool.query(`
      CREATE TABLE IF NOT EXISTS dhl_product_type_history (
        id SERIAL PRIMARY KEY,
        shipment_id INTEGER NOT NULL,
        tracking TEXT,
        box_id TEXT,
        client_name TEXT,
        old_type TEXT,
        new_type TEXT,
        old_total_mxn NUMERIC,
        new_total_mxn NUMERIC,
        price_recalculated BOOLEAN DEFAULT FALSE,
        supervisor_id INTEGER,
        supervisor_name TEXT,
        requester_id INTEGER,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `).catch(() => {});
    await pool.query(
      `INSERT INTO dhl_product_type_history
         (shipment_id, tracking, box_id, client_name, old_type, new_type, old_total_mxn, new_total_mxn, price_recalculated, supervisor_id, supervisor_name, requester_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        id,
        before.secondary_tracking || before.inbound_tracking,
        before.client_box_id || null,
        before.client_name || null,
        oldType, product_type,
        before.total_cost_mxn != null ? Number(before.total_cost_mxn) : null,
        newTotal != null ? newTotal : (before.total_cost_mxn != null ? Number(before.total_cost_mxn) : null),
        !isPaid && tc > 0,
        supervisor.id, supervisor.full_name, requesterId || null,
      ]
    ).catch((e) => console.warn('[DHL] historial tipo producto:', (e as Error).message));

    // 4) Log de autorizacion
    try {
      await pool.query(
        `INSERT INTO supervisor_authorizations
           (supervisor_id, supervisor_name, requester_id, action_type, success, ip_address, created_at)
         VALUES ($1, $2, $3, $4, TRUE, $5, NOW())`,
        [supervisor.id, supervisor.full_name, requesterId || null, 'dhl_product_type_change', (req as any).ip]
      );
    } catch (_) { /* tabla puede no existir */ }

    // 5) Notificar a director / admin / super_admin
    const labelOf = (t: string) => (t === 'high_value' ? 'Especifica' : t === 'medical' ? 'Articulos medicos' : 'General');
    const title = 'Tipo de producto DHL actualizado';
    const message =
      `Guia ${before.inbound_tracking} (${before.client_name || 'sin cliente'} - ${before.client_box_id || '-'}) ` +
      `cambio de "${labelOf(oldType)}" a "${labelOf(product_type)}". ` +
      `Autorizado por ${supervisor.full_name} (${supervisor.role}).`;

    try {
      const recipients = await pool.query(
        `SELECT id FROM users WHERE role IN ('super_admin','admin','director') AND is_active IS DISTINCT FROM FALSE`
      );
      const dataPayload = JSON.stringify({
        shipment_id: id,
        inbound_tracking: before.inbound_tracking,
        old_product_type: oldType,
        new_product_type: product_type,
        supervisor_id: supervisor.id,
        supervisor_name: supervisor.full_name,
      });
      for (const row of recipients.rows) {
        try {
          await pool.query(
            `INSERT INTO notifications (user_id, title, message, type, icon, data)
             VALUES ($1, $2, $3, 'system', 'edit', $4)`,
            [row.id, title, message, dataPayload]
          );
        } catch (_) { /* swallow individual errors */ }
      }
    } catch (e) {
      console.warn('No se pudieron enviar notificaciones de cambio de product_type:', (e as any)?.message);
    }

    console.log(
      `[DHL] Guia #${id} (${before.inbound_tracking}) product_type ${oldType} -> ${product_type} por ${supervisor.full_name}`
    );

    return res.json({
      success: true,
      message: newTotal != null ? 'Tipo de producto y precio actualizados' : 'Tipo de producto actualizado (guía pagada: precio sin cambios)',
      shipment_id: id,
      old_product_type: oldType,
      new_product_type: product_type,
      price_recalculated: newTotal != null,
      old_total_mxn: before.total_cost_mxn != null ? Number(before.total_cost_mxn) : null,
      new_total_mxn: newTotal,
      supervisor_name: supervisor.full_name,
    });
  } catch (error: any) {
    console.error('Error actualizando product_type DHL:', error);
    return res.status(500).json({ error: 'Error al actualizar tipo de producto', details: error?.message });
  }
};

// ─── DHL Import Tax Setting ───────────────────────────────────────────────────

const DHL_TAX_KEY = 'dhl_import_tax_mxn';
const DHL_TAX_DEFAULT = 390;

const ensureSettingsTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS system_settings (
      key   VARCHAR(100) PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
};

export const getDhlImportTaxSetting = async (_req: Request, res: Response): Promise<void> => {
  try {
    await ensureSettingsTable();
    const row = await pool.query('SELECT value FROM system_settings WHERE key = $1', [DHL_TAX_KEY]);
    const value = row.rows.length > 0 ? parseFloat(row.rows[0].value) : DHL_TAX_DEFAULT;
    res.json({ key: DHL_TAX_KEY, value });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
};

export const updateDhlImportTaxSetting = async (req: Request, res: Response): Promise<void> => {
  try {
    await ensureSettingsTable();
    const value = parseFloat(req.body?.value);
    if (isNaN(value) || value < 0) { res.status(400).json({ error: 'Valor inválido' }); return; }
    await pool.query(`
      INSERT INTO system_settings (key, value, updated_at) VALUES ($1, $2, NOW())
      ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()
    `, [DHL_TAX_KEY, String(value)]);
    res.json({ key: DHL_TAX_KEY, value });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
};

export const getDhlImportTaxMxn = async (): Promise<number> => {
  try {
    await ensureSettingsTable();
    const row = await pool.query('SELECT value FROM system_settings WHERE key = $1', [DHL_TAX_KEY]);
    return row.rows.length > 0 ? parseFloat(row.rows[0].value) : DHL_TAX_DEFAULT;
  } catch {
    return DHL_TAX_DEFAULT;
  }
};

// Nota de impuestos (impuestos_dhl) aprobada más reciente que corresponda a
// alguno de los trackings dados: { amount, pieces } o null si no existe.
// pieces = número de cajas que cubre la nota (el impuesto se reparte entre ellas).
export const getDhlTaxNote = async (trackings: (string | null | undefined)[]): Promise<{ amount: number; pieces: number } | null> => {
  const keys = Array.from(new Set(trackings.filter(Boolean).map(t => String(t).trim()))).filter(k => k.length > 0);
  if (keys.length === 0) return null;
  const r = await pool.query(`
    SELECT amount_mxn, COALESCE(pieces, 1) AS pieces FROM petty_cash_movements
    WHERE category = 'impuestos_dhl' AND movement_type = 'expense' AND status = 'approved'
      AND concept = ANY($1)
    ORDER BY created_at DESC LIMIT 1
  `, [keys]);
  if (!r.rows.length) return null;
  return { amount: parseFloat(r.rows[0].amount_mxn) || 0, pieces: Math.max(1, parseInt(r.rows[0].pieces) || 1) };
};

// Impuesto efectivo POR CAJA según la regla:
//  - per-caja = monto de la nota / número de cajas (piezas)
//  - si per-caja >= default → usa per-caja; si no (o no hay nota) → usa default
/**
 * Impuesto DHL que le toca a una caja que se está registrando AHORA.
 *
 * El impuesto es por ENVÍO, no por caja: una guía múltiple de hasta 5 cajas paga
 * un solo cobro (el default, $390). Antes cada caja recibía el default completo,
 * así que una guía de 3 piezas cobraba $1,170 en vez de $390 — reportado en la
 * guía 8350500432 (tarea #299).
 *
 * Si hay nota de impuestos registrada para la guía, manda la nota: su monto ya
 * viene repartido entre las piezas por resolveDhlEffectiveTax.
 *
 * Más de 5 cajas: se cobra otro bloque. Las cajas 1, 6, 11… llevan el impuesto;
 * las intermedias van en 0.
 */
export const CAJAS_POR_COBRO_IMPUESTO = 5;

/**
 * Impuesto TOTAL de una guía con nota de DHL: el mayor entre la nota y el
 * mínimo (default) por cada bloque de 5 cajas. El mínimo es por GUÍA.
 *
 * Antes se comparaba el mínimo contra lo que le tocaba a CADA caja: una nota de
 * $293.69 en una guía de 2 cajas daba $146.85 por caja, "menos que $390", y cada
 * caja quedaba en $390 → $780 por guía. Así se cobró doble a S91 en 2145372176,
 * 9941228231 y 6006890750 (TKT-2026-2696, tarea 586).
 */
export const impuestoTotalDeGuia = (montoNota: number, cajas: number, minimo: number): number =>
  Math.max(Number(montoNota) || 0, minimo * Math.ceil(Math.max(1, cajas) / CAJAS_POR_COBRO_IMPUESTO));

export const resolveDhlTaxForNewBox = async (
  trackings: (string | null | undefined)[],
  secondaryTracking: string | null | undefined,
  userId: number | null
): Promise<number> => {
  const efectivo = await resolveDhlEffectiveTax(trackings);
  const tk = secondaryTracking ? String(secondaryTracking).trim() : '';
  if (!tk) return efectivo;

  // Con nota: parte proporcional del total de la guía, contando esta caja. El
  // alta vuelve a cruzar la nota después de insertar para dejar parejas a
  // todas las cajas (ver createDhlShipment).
  const note = await getDhlTaxNote(trackings);
  if (note) {
    const def = await getDhlImportTaxMxn();
    const prevN = await pool.query(
      `SELECT COUNT(*)::int n FROM dhl_shipments WHERE secondary_tracking = $1 OR inbound_tracking = $1`, [tk]);
    const cajas = Math.max(note.pieces, (Number(prevN.rows[0]?.n) || 0) + 1);
    return Math.round((impuestoTotalDeGuia(note.amount, cajas, def) / cajas) * 100) / 100;
  }

  // Sin nota: el default se cobra UNA vez por cada bloque de 5 cajas del envío.
  const prev = await pool.query(
    `SELECT COUNT(*)::int n FROM dhl_shipments
      WHERE secondary_tracking = $1
        AND user_id IS NOT DISTINCT FROM $2`,
    [tk, userId]
  );
  const yaRegistradas = Number(prev.rows[0]?.n) || 0;
  const esInicioDeBloque = yaRegistradas % CAJAS_POR_COBRO_IMPUESTO === 0;
  if (!esInicioDeBloque) {
    console.log(`[DHL] caja ${yaRegistradas + 1} del envío ${tk}: sin impuesto (ya cubierto por el cobro del bloque)`);
    return 0;
  }
  return efectivo;
};

export const resolveDhlEffectiveTax = async (trackings: (string | null | undefined)[]): Promise<number> => {
  const def = await getDhlImportTaxMxn();
  const note = await getDhlTaxNote(trackings);
  if (!note) return def;
  const perBox = note.amount / note.pieces;
  return perBox >= def ? Math.round(perBox * 100) / 100 : def;
};

// Cruza una nota de impuestos hacia la(s) guía(s) correspondiente(s):
//  - el monto de la nota se reparte entre el número de cajas (pieces)
//  - solo a guías NO pagadas por el cliente (paid_at IS NULL y status previo a pago)
//  - si el per-caja es >= default aplica ese monto; si es menor, deja el default
//  - si la guía ya está pagada, no se toca.
// Devuelve cuántas guías se actualizaron.
export const crossDhlTaxNote = async (tracking: string | null | undefined, noteAmount: number, pieces = 1): Promise<number> => {
  const tk = tracking ? String(tracking).trim() : '';
  if (!tk) return 0;
  const def = await getDhlImportTaxMxn();

  // Las piezas de la nota NO se creen a ciegas. El UPDATE de abajo escribe el
  // monto en TODAS las cajas de la guía, así que repartir entre menos cajas de
  // las que se van a cobrar multiplica la nota. Quien captura en Caja Chica deja
  // `pieces` en 1 por default, y una guía de 3 bultos terminaba cobrando la nota
  // tres veces: la 4164740403 (nota $917.14) salió en $2,751.42 y el cliente la
  // pagó (TKT-2026-2620, tarea 542). Van 13 guías así.
  //
  // Se reparte entre las cajas REALES cuando son más que las declaradas. Al
  // revés no: si la nota dice más piezas de las que hay registradas todavía,
  // se respeta —las que faltan van a llegar y les toca su parte—. Con esto la
  // suma cobrada en la guía nunca puede pasar del monto de la nota.
  let piezas = Math.max(1, pieces);
  try {
    const c = await pool.query(
      `SELECT COUNT(*)::int AS n FROM dhl_shipments
        WHERE inbound_tracking = $1 OR secondary_tracking = $1`, [tk]);
    const reales = Number(c.rows[0]?.n || 0);
    if (reales > piezas) {
      console.warn(
        `[crossDhlTaxNote] la nota de ${tk} declara ${piezas} pieza(s) y la guía ` +
        `tiene ${reales} caja(s); se reparte entre ${reales} para no multiplicar la nota.`);
      piezas = reales;
    }
  } catch (e: any) {
    console.warn('[crossDhlTaxNote] no pude contar las cajas de la guía:', e?.message);
  }

  // Total de la guía = mayor entre la nota y el mínimo por guía; se reparte
  // parejo entre las cajas. Antes el mínimo se aplicaba a cada caja y una guía
  // de 2 cajas con nota menor a $390 cobraba $780.
  const totalGuia = impuestoTotalDeGuia(noteAmount, piezas, def);
  const effective = Math.round((totalGuia / piezas) * 100) / 100;
  // import_cost_mxn = servicio (usd×TC) + impuesto; total = servicio + impuesto + nacional.
  // Se recalcula desde usd×TC para que actualizar el impuesto no lo duplique.
  const r = await pool.query(`
    UPDATE dhl_shipments
       SET import_tax_mxn = $1,
           import_cost_mxn = ROUND(COALESCE(import_cost_usd,0)::numeric * COALESCE(exchange_rate,0)::numeric + $1::numeric, 2),
           total_cost_mxn  = ROUND(COALESCE(import_cost_usd,0)::numeric * COALESCE(exchange_rate,0)::numeric + $1::numeric + COALESCE(national_cost_mxn,0)::numeric, 2),
           updated_at = NOW()
     WHERE (inbound_tracking = $2 OR secondary_tracking = $2)
       AND paid_at IS NULL
       AND status NOT IN ('paid', 'dispatched', 'in_transit', 'delivered')
  `, [effective, tk]);
  if (r.rowCount && r.rowCount > 0) return r.rowCount;

  // 0 filas → la guía no existe o el cliente YA la pagó. Si está pagada, ya no se
  // le suma al saldo; en su lugar se genera una orden cobrable CEX por la DIFERENCIA
  // (impuesto real − lo que ya se cobró en import_tax_mxn, ej. los $350 default).
  try {
    const g = await pool.query(`
      SELECT id, user_id, COALESCE(import_tax_mxn, 0)::numeric AS tax_charged
        FROM dhl_shipments
       WHERE (inbound_tracking = $1 OR secondary_tracking = $1)
         AND (paid_at IS NOT NULL OR status IN ('paid','dispatched','in_transit','delivered'))
       LIMIT 1`, [tk]);
    if (g.rows.length === 0) return 0;
    const row = g.rows[0];
    if (!row.user_id) return 0;
    const alreadyCharged = Number(row.tax_charged) || 0;
    // Regla: SOLO se cobra si la nota (impuesto real) supera $400. La banda $350–$400
    // se absorbe (no genera cargo). Notas ≤ $350 tampoco hacen nada (no hay reembolso).
    const CEX_MIN_NOTE = 400;
    if (effective <= CEX_MIN_NOTE) return 0;
    // Se cobra solo la diferencia faltante (impuesto real − lo ya cobrado, ej. $350).
    const diff = Math.round((effective - alreadyCharged) * 100) / 100;
    if (diff <= 0.5) return 0; // ya estaba cubierto
    // Dedup: no duplicar el CEX de impuestos si ya se generó uno para esta guía.
    // El dedup mira TODOS los estados, no solo los activos: un cargo pendiente
    // o ya rechazado no debe volver a generarse si la nota llega dos veces.
    const dup = await pool.query(
      `SELECT 1 FROM guias_ajustes_financieros
        WHERE guia_tracking = $1 AND servicio = 'dhl' AND concepto ILIKE 'Impuestos DHL%'
          AND (activo = TRUE OR estado_validacion IN ('pendiente','rechazado'))
        LIMIT 1`, [tk]);
    if (dup.rows.length > 0) return 0;
    // ⏸️ El cargo NO se cobra solo: queda PENDIENTE DE VALIDACIÓN.
    // No todo lo que cobra DHL le corresponde al cliente —una guía declarada en
    // $50 USD o menos no lleva impuesto adicional, solo el default— y hasta
    // ahora el sistema se lo subía completo sin que nadie lo revisara
    // (tarea 482, Ricardo Méndez). Se guarda con activo=false para que no toque
    // ningún saldo ni cotización; al aceptarlo se genera el CEX de verdad.
    // El concepto dice de dónde sale: sin esto el asesor solo veía "Impuestos
    // DHL (diferencia por cobrar)" en una orden a su nombre y parecía suya
    // (TKT-2026-2395).
    const { ensureCargoExtraSchema } = await import('./customerServiceController');
    await ensureCargoExtraSchema();
    await pool.query(
      `INSERT INTO guias_ajustes_financieros
         (guia_id, guia_tracking, servicio, tipo, monto, moneda, concepto, notas,
          cliente_id, activo, estado_validacion)
       VALUES ($1,$2,'dhl','cargo_extra',$3,'MXN',$4,$5,$6,FALSE,'pendiente')`,
      [Number(row.id), tk, diff,
       `Impuestos DHL guía ${tk}: la nota real fue $${effective.toFixed(2)} y se habían cobrado $${alreadyCharged.toFixed(2)}`,
       `Generado por el sistema al llegar la nota de DHL. Requiere validación antes de cobrarse al cliente.`,
       Number(row.user_id)]
    );
    console.log(`  ⏸️ [DHL tax] Guía pagada ${tk} → cargo de $${diff} PENDIENTE de validación (real ${effective} − cobrado ${alreadyCharged})`);
  } catch (e: any) { console.error('[crossDhlTaxNote] CEX diferencia:', e?.message || e); }
  return 0;
};

// GET /api/admin/dhl/import-tax/expenses
// Lista los gastos de "Impuestos DHL" registrados por el operador de caja chica
// (petty_cash_movements categoría 'impuestos_dhl'): guía (concept), monto, fecha,
// estado, foto del comprobante (evidence_url firmada) y sucursal.
export const getDhlImportTaxExpenses = async (req: Request, res: Response): Promise<void> => {
  try {
    const { search, limit = 500 } = req.query;
    const params: any[] = [];
    let where = `WHERE m.category = 'impuestos_dhl' AND m.movement_type = 'expense'`;
    if (search) {
      params.push(`%${search}%`);
      where += ` AND (m.concept ILIKE $${params.length} OR b.name ILIKE $${params.length})`;
    }
    params.push(Number(limit) || 200);
    const result = await pool.query(`
      SELECT
        m.id,
        m.concept           AS guia,
        m.amount_mxn        AS monto,
        COALESCE(m.pieces, 1) AS pieces,
        m.currency,
        m.status,
        m.evidence_url,
        m.created_at        AS fecha,
        b.name              AS sucursal,
        u.full_name         AS registrado_por
      FROM petty_cash_movements m
      LEFT JOIN branches b ON b.id = m.branch_id
      LEFT JOIN users u ON u.id = m.created_by
      ${where}
      ORDER BY m.created_at DESC
      LIMIT $${params.length}
    `, params);

    const expenses = await Promise.all(result.rows.map(async (r: any) => {
      const monto = parseFloat(r.monto) || 0;
      const pieces = Math.max(1, parseInt(r.pieces) || 1);
      return {
        id: r.id,
        guia: r.guia || '',
        monto,
        pieces,
        per_caja: Math.round((monto / pieces) * 100) / 100,
        currency: r.currency || 'MXN',
        status: r.status,
        fecha: r.fecha,
        sucursal: r.sucursal || '—',
        registrado_por: r.registrado_por || '—',
        evidence_url: await signS3UrlIfNeeded(r.evidence_url),
      };
    }));

    const total = expenses.reduce((s, e) => s + (e.monto || 0), 0);
    res.json({ success: true, expenses, count: expenses.length, total });
  } catch (e: any) {
    console.error('Error obteniendo gastos de impuestos DHL:', e);
    res.status(500).json({ error: e.message });
  }
};


export const updateDhlShipmentStatus = async (req: Request, res: Response): Promise<void> => {
  const id = Number(req.params.id);
  const { status } = req.body || {};
  const VALID = ['received_mty', 'quoted', 'paid', 'dispatched', 'in_transit', 'delivered', 'returned'];

  if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ error: 'ID inválido' }); return; }
  if (!status || !VALID.includes(status)) {
    res.status(400).json({ error: `Status inválido. Valores permitidos: ${VALID.join(', ')}` }); return;
  }

  try {
    const result = await pool.query(
      `UPDATE dhl_shipments SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING id, status`,
      [status, id]
    );
    if (result.rowCount === 0) { res.status(404).json({ error: 'Guía no encontrada' }); return; }
    res.json({ success: true, id, status });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
};
