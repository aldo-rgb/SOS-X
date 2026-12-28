// ============================================
// COMMISSION SERVICE
// Genera comisiones automáticamente cuando
// una guía/embarque es pagada.
// ============================================

import { pool } from './db';
import { expandDhlGroupIds } from './dhlGroup';
import { envioSinComision } from './sinComision';

// ── Esquema: columnas para comisiones "en crédito" (retenidas hasta que el cliente cobre) ──
// awaiting_client_payment = TRUE  → la orden se pagó con crédito y el cliente aún no abona;
//   la comisión NO es pagable al asesor todavía.
// client_collected_amount = cuánto del costo de la guía ya cubrió el cliente vía abonos (FIFO).
let creditHoldSchemaReady: Promise<void> | null = null;
export function ensureCreditHoldSchema(): Promise<void> {
  if (!creditHoldSchemaReady) {
    creditHoldSchemaReady = pool.query(`
      ALTER TABLE advisor_commissions
        ADD COLUMN IF NOT EXISTS awaiting_client_payment BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS client_collected_amount NUMERIC(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS client_paid_at TIMESTAMP
    `).then(() => {}).catch((e) => {
      console.error('[CommissionService] No pude asegurar columnas de crédito:', e);
      creditHoldSchemaReady = null; // permitir reintento
    });
  }
  return creditHoldSchemaReady;
}

// Mapeo de service_type de packages → commission_rates
const SERVICE_TYPE_MAP: Record<string, string> = {
  'POBOX_USA': 'pobox_usa_mx',
  'usa': 'pobox_usa_mx',
  'pobox': 'pobox_usa_mx',
  'AIR_CHN_MX': 'aereo_china_mx',
  'air_china': 'aereo_china_mx',
  'SEA_CHN_MX': 'maritimo_china_mx',
  'sea_china': 'maritimo_china_mx',
  'AA_DHL': 'liberacion_aa_dhl',
  'dhl': 'liberacion_aa_dhl',
  'TDI_EXPRESS': 'tdi_express',
  'tdi_express': 'tdi_express',
  'tdi': 'tdi_express',
  'NACIONAL': 'nacional_mx',
  'nacional': 'nacional_mx',
  'gex_warranty': 'gex_warranty',
};

function mapServiceType(raw: string | null | undefined, shipmentType: string): string {
  if (raw && SERVICE_TYPE_MAP[raw]) return SERVICE_TYPE_MAP[raw];

  // Fallback por tipo de embarque
  switch (shipmentType) {
    case 'MAR': return 'maritimo_china_mx';
    case 'DHL': return 'liberacion_aa_dhl';
    case 'GEX': return 'gex_warranty';
    case 'PKG':
    default:
      return 'pobox_usa_mx'; // Default para paquetes sin service_type
  }
}

/**
 * Genera comisiones para una lista de paquetes que acaban de ser pagados.
 * Usa ON CONFLICT DO NOTHING para evitar duplicados.
 */
export async function generateCommissionsForPackages(
  packageIds: number[],
  opts?: { creditHold?: boolean; expectedUserId?: number | null }
): Promise<void> {
  if (!packageIds || packageIds.length === 0) return;

  try {
    for (const pkgId of packageIds) {
      // Los ids que llegan desde pobox_payments.package_ids pueden ser de packages
      // (PO Box/Aéreo/TDI), dhl_shipments o maritime_orders — y sus ids COLISIONAN
      // entre tablas. Antes se asumía siempre 'PKG', así que los pagos DHL/marítimos
      // nunca generaban comisión (o generaban la de una guía equivocada por colisión).
      // Se intenta PKG; si ese id no es un package pagado, se prueba DHL y luego MAR.
      // El primero que resuelve un embarque válido gana (ON CONFLICT ya separa por tipo).
      const okPkg = await generateCommissionForShipment('PKG', pkgId, undefined, opts);
      if (okPkg) continue;
      const okDhl = await generateCommissionForShipment('DHL', pkgId, undefined, opts);
      if (okDhl) {
        // DHL MULTICAJA: la orden referencia UNA sola caja (ej. DHL-517), pero el
        // envío agrupa varias por secondary_tracking y el cliente las pagó TODAS.
        // Las rutas de pago ya expanden el grupo para marcarlo pagado, pero la
        // comisión se generaba solo por la caja referenciada: el asesor cobraba
        // 1 de 3 cajas (ticket TKT-2026-2271, orden UW-6371B9DE).
        // Las hermanas solo generan comisión si están realmente pagadas y el
        // ON CONFLICT del INSERT evita duplicados si ya existían.
        const groupIds = await expandDhlGroupIds(pool, [pkgId]).catch(() => [pkgId]);
        for (const sibling of groupIds) {
          if (sibling === pkgId) continue;
          await generateCommissionForShipment('DHL', sibling, undefined, opts);
        }
        continue;
      }
      await generateCommissionForShipment('MAR', pkgId, undefined, opts);
    }
  } catch (error) {
    console.error('[CommissionService] Error generating commissions for packages:', error);
  }
}

/**
 * Genera comisión para un embarque específico.
 * shipmentType: 'PKG' | 'MAR' | 'DHL' | 'GEX'
 */
export async function generateCommissionForShipment(
  shipmentType: 'PKG' | 'MAR' | 'DHL' | 'GEX',
  shipmentId: number,
  overridePaymentAmount?: number,
  opts?: { creditHold?: boolean; expectedUserId?: number | null }
): Promise<boolean> {
  try {
    await ensureCreditHoldSchema();

    // 🔒 Envíos excluidos de comisión (sincronización con el sistema anterior).
    // Va ANTES de todo: este es el embudo único de las 19 rutas de pago y del
    // backfill, así que basta este candado para que una guía marcada no genere
    // comisión hoy ni dentro de seis meses. Ver `sinComision.ts`.
    if (await envioSinComision(shipmentType, shipmentId)) {
      console.log(`[CommissionService] ${shipmentType}-${shipmentId}: marcado sin comisión, no se genera.`);
      return false;
    }

    // 1. Obtener datos del embarque según tipo
    let shipmentData: {
      userId: number;
      tracking: string;
      paymentAmount: number;
      serviceType: string | null;
    } | null = null;

    if (shipmentType === 'PKG') {
      // Base de comisión = costo POR GUÍA (igual que el ingreso del reporte).
      // NO usar monto_pagado: en órdenes consolidadas trae el total de la orden
      // (sobre-cuenta) y en otras viene en 0 (no generaría comisión).
      const res = await pool.query(`
        SELECT p.user_id, p.tracking_internal,
               -- 💵 De donde sale el importe de la guia, en pesos.
               --
               -- La cadena se quedo pensada para PO Box y se tropezaba dos veces
               -- con una guia AEREA:
               --
               --  1. El precio del aereo NO vive en assigned_cost_mxn ni en
               --     pobox_service_cost: vive en air_sale_price, en DOLARES.
               --     Nunca se miraba, asi que el importe salia en cero.
               --  2. pobox_service_cost llega en 0.00 -no NULL- en esas guias,
               --     y COALESCE se queda con el cero y ya no llega a
               --     monto_pagado. Faltaba el NULLIF.
               --
               -- Con importe cero la funcion devuelve false sin decir nada, asi
               -- que el aereo no genero UNA SOLA comision desde el 28 de junio
               -- de 2026 aunque su tarifa (2.5%) lleva configurada desde mayo.
               -- Medido el 25-nov-2026: 105 guias de 24 clientes con su orden ya
               -- pagada, $817,876.18 facturados, $20,446.90 de comision que
               -- nadie cobro (TKT-2026-3882, tarea 1125).
               --
               -- El dolar se convierte con el tipo de cambio REGISTRADO en la
               -- guia; 14,781 guias aereas no traen el suyo, asi que esas caen
               -- al vigente del servicio. Es la misma cadena que usa
               -- totalCanonicoDeOrden para cobrar: la comision y el cobro miden
               -- lo mismo.
               COALESCE(
                 -- 🏷️ PO Box: la base de comisión es SOLO el servicio, sin el
                 -- flete nacional (tarea 894, decisión de Neida/Christian: el
                 -- flete que genera EntregaX es un costo de paso, no margen, y no
                 -- debe comisionar). pobox_service_cost es el servicio puro;
                 -- assigned_cost_mxn = servicio + flete. pobox_service_cost solo
                 -- existe en guías PO Box (0 en aéreo/TDI/marítimo), así que
                 -- ponerlo primero NO cambia la base de otros servicios: ahí vale
                 -- 0 y la cadena cae a assigned_cost_mxn igual que antes.
                 NULLIF(p.pobox_service_cost, 0),
                 NULLIF(p.assigned_cost_mxn, 0),
                 NULLIF(p.air_sale_price, 0) * COALESCE(
                   NULLIF(p.registered_exchange_rate, 0),
                   -- El de la NOTA con la que se cobro, antes que el vigente:
                   -- la comision es un porcentaje de lo que el cliente pago, y
                   -- el vigente de hoy sube la base 5% sobre lo facturado.
                   (SELECT NULLIF(pp_tc.tipo_cambio_usd, 0) FROM pobox_payments pp_tc
                     WHERE pp_tc.package_ids @> to_jsonb(p.id)
                       AND pp_tc.status IN ('completed','paid')
                     ORDER BY pp_tc.id DESC LIMIT 1),
                   (SELECT erc.tipo_cambio_final FROM exchange_rate_config erc
                     WHERE erc.servicio = 'tdi' AND erc.estado = TRUE LIMIT 1),
                   0),
                 NULLIF(p.pobox_venta_usd, 0) * COALESCE(
                   NULLIF(p.registered_exchange_rate, 0),
                   (SELECT erc.tipo_cambio_final FROM exchange_rate_config erc
                     WHERE erc.servicio = 'pobox_usa' AND erc.estado = TRUE LIMIT 1),
                   0),
                 NULLIF(p.monto_pagado, 0),
                 0) as payment_amount,
               p.service_type
        FROM packages p
        WHERE p.id = $1
          -- Solo genera comisión si el paquete está REALMENTE pagado. saldo_pendiente=0
          -- NO es señal de pago (una guía sin costear también trae saldo 0), por eso
          -- se exige la bandera afirmativa de pago.
          AND (p.payment_status = 'paid' OR p.client_paid = true)
          -- 🔒 El embarque debe ser DEL CLIENTE de la orden. Sin esto, un id que
          -- existe en packages y en dhl_shipments a la vez resolvía al primero
          -- que respondiera —normalmente un paquete de OTRO cliente— y el
          -- asesor de la guía DHL se quedaba sin comisión (TKT-2026-2271,
          -- caja 501 de Jesús Campos). Medido: de 271 ids colisionados, en
          -- NINGUNO el mismo cliente es dueño de las dos filas.
          AND ($2::int IS NULL OR p.user_id = $2::int)
      `, [shipmentId, opts?.expectedUserId ?? null]);

      if (res.rows.length > 0) {
        const r = res.rows[0];
        shipmentData = {
          userId: r.user_id,
          tracking: r.tracking_internal || '',
          paymentAmount: overridePaymentAmount || parseFloat(r.payment_amount) || 0,
          serviceType: r.service_type,
        };
      }
    } else if (shipmentType === 'MAR') {
      const res = await pool.query(`
        SELECT mo.user_id, COALESCE(mo.national_tracking, mo.container_number, '') as tracking_number,
               COALESCE(mo.monto_pagado, mo.assigned_cost_mxn, 0) as payment_amount
        FROM maritime_orders mo
        WHERE mo.id = $1
          AND (mo.payment_status = 'paid' OR COALESCE(mo.monto_pagado, 0) > 0)
          AND ($2::int IS NULL OR mo.user_id = $2::int)
      `, [shipmentId, opts?.expectedUserId ?? null]);

      if (res.rows.length > 0) {
        const r = res.rows[0];
        shipmentData = {
          userId: r.user_id,
          tracking: r.tracking_number || '',
          paymentAmount: overridePaymentAmount || parseFloat(r.payment_amount) || 0,
          serviceType: 'SEA_CHN_MX',
        };
      }
    } else if (shipmentType === 'DHL') {
      const res = await pool.query(`
        SELECT ds.user_id, ds.inbound_tracking as tracking_number,
               -- 🏷️ La comisión de Liberación DHL va SOLO sobre la liberación,
               -- sin el envío nacional (tarea 1289, misma regla que PO Box 894:
               -- el flete nacional es costo de paso, no margen, y no comisiona).
               -- total_cost_mxn = import_cost_mxn (liberación) + national_cost_mxn.
               GREATEST(COALESCE(ds.monto_pagado, ds.total_cost_mxn, 0) - COALESCE(ds.national_cost_mxn, 0), 0) as payment_amount
        FROM dhl_shipments ds
        WHERE ds.id = $1
          AND (COALESCE(ds.saldo_pendiente, 0) <= 0.01 AND COALESCE(ds.monto_pagado, 0) > 0)
          AND ($2::int IS NULL OR ds.user_id = $2::int)
      `, [shipmentId, opts?.expectedUserId ?? null]);

      if (res.rows.length > 0) {
        const r = res.rows[0];
        shipmentData = {
          userId: r.user_id,
          tracking: r.tracking_number || '',
          paymentAmount: overridePaymentAmount || parseFloat(r.payment_amount) || 0,
          serviceType: 'AA_DHL',
        };
      }
    } else if (shipmentType === 'GEX') {
      const res = await pool.query(`
        SELECT w.user_id, COALESCE(w.gex_folio, '') as tracking_number,
               COALESCE(w.total_cost_mxn, 0) as payment_amount,
               w.advisor_id, w.advisor_commission
        FROM warranties w
        WHERE w.id = $1 AND w.status = 'active'
      `, [shipmentId]);

      if (res.rows.length > 0) {
        const r = res.rows[0];
        shipmentData = {
          userId: r.user_id,
          tracking: r.tracking_number || '',
          paymentAmount: overridePaymentAmount || parseFloat(r.payment_amount) || 0,
          serviceType: 'gex_warranty',
        };
      }
    }

    if (!shipmentData || shipmentData.paymentAmount <= 0) {
      return false; // Este id no es un embarque pagado de este tipo → probar otro tipo
    }

    // 2. Buscar el asesor del cliente: asignación moderna (advisor_id) o, si no,
    //    el asesor que lo refirió (referred_by_id).
    const userRes = await pool.query(`
      SELECT u.id, u.full_name, COALESCE(u.advisor_id, u.referred_by_id) AS advisor_id
      FROM users u WHERE u.id = $1
    `, [shipmentData.userId]);

    if (userRes.rows.length === 0 || !userRes.rows[0].advisor_id) {
      return true; // Embarque válido de este tipo, pero cliente sin asesor: no probar otros tipos
    }

    const clientId = userRes.rows[0].id;
    const clientName = userRes.rows[0].full_name || '';
    const advisorId = userRes.rows[0].advisor_id;

    // 3. Obtener datos del asesor y su líder
    const advisorRes = await pool.query(`
      SELECT u.id, u.full_name, u.referred_by_id,
             COALESCE(l.id, NULL) as leader_id,
             COALESCE(l.full_name, NULL) as leader_name
      FROM users u
      LEFT JOIN users l ON u.referred_by_id = l.id AND l.role IN ('advisor', 'asesor_lider')
      WHERE u.id = $1
    `, [advisorId]);

    if (advisorRes.rows.length === 0) return true;

    const advisor = advisorRes.rows[0];
    const leaderId = advisor.leader_id || null;
    const leaderName = advisor.leader_name || null;

    // 4. Obtener tasa de comisión para este tipo de servicio
    let commissionServiceType = mapServiceType(shipmentData.serviceType, shipmentType);
    // TDI Express: las guías inician con "TDX-". Tienen su propia tarifa
    // (tdi_express); antes caían en el default de PO Box (10%).
    if (shipmentType === 'PKG' && /^TDX-/i.test(String(shipmentData.tracking || '').trim())) {
      commissionServiceType = 'tdi_express';
    }
    const rateRes = await pool.query(`
      SELECT percentage, leader_override, fixed_fee, is_gex
      FROM commission_rates 
      WHERE service_type = $1
    `, [commissionServiceType]);

    if (rateRes.rows.length === 0) {
      console.warn(`[CommissionService] No commission rate found for service_type: ${commissionServiceType}`);
      return true; // El embarque es de este tipo; falta configurar la tarifa (no probar otros tipos)
    }

    const rate = rateRes.rows[0];
    const percentage = parseFloat(rate.percentage) || 0;
    const leaderOverridePct = parseFloat(rate.leader_override) || 0;
    const fixedFee = parseFloat(rate.fixed_fee) || 0;
    const isGex = rate.is_gex || false;

    // 5. Calcular comisiones
    let commissionAmount: number;
    let gexCommission = 0;
    let leaderOverrideAmount = 0;
    let appliedLeaderOverridePct = 0;

    if (isGex) {
      // GEX: fee fijo completo al subasesor, líder recibe $0
      commissionAmount = fixedFee;
      gexCommission = fixedFee;
    } else {
      // Split 50/50 entre subasesor y asesor líder
      const totalCommission = (shipmentData.paymentAmount * percentage) / 100;
      if (leaderId) {
        commissionAmount = totalCommission * 0.5;
        leaderOverrideAmount = totalCommission * 0.5;
        appliedLeaderOverridePct = 50;
      } else {
        commissionAmount = totalCommission;
      }
    }

    // 6. Insertar registro de comisión (ON CONFLICT DO NOTHING para evitar duplicados)
    //
    // El candado de crédito NO se deja al criterio de quien llama. Solo dos de
    // las nueve rutas que generan comisión pasaban `creditHold`, así que una
    // orden pagada con crédito por conciliación bancaria, caja chica o el panel
    // manual generaba comisiones que se veían cobrables aunque el cliente no
    // hubiera abonado un peso (71 comisiones por $23,425.50, tarea 442). Aquí se
    // resuelve contra la propia orden: si la pagó con crédito y no está
    // liquidada, la comisión nace retenida.
    let creditHold = !!opts?.creditHold;
    if (!creditHold) {
      try {
        const esDhl = shipmentType === 'DHL';
        const cred = await pool.query(
          `SELECT 1 FROM pobox_payments pp
            WHERE LOWER(COALESCE(pp.payment_method, '')) = 'credit'
              AND COALESCE(pp.credit_settled, false) = false
              AND pp.status IN ('completed','paid')
              AND pp.package_ids @> to_jsonb($1::int)
              -- Los ids colisionan entre tablas: se distingue por el folio, que
              -- en DHL es UW- y en PO Box RO-/PP-.
              AND (($2::boolean AND (pp.payment_reference LIKE 'UW-%' OR pp.service_type = 'AA_DHL'))
                OR (NOT $2::boolean AND NOT (pp.payment_reference LIKE 'UW-%' OR pp.service_type = 'AA_DHL')))
            LIMIT 1`,
          [shipmentId, esDhl]
        );
        if (cred.rows.length > 0) {
          creditHold = true;
          console.log(`[CommissionService] ${shipmentType}-${shipmentId}: la orden se pagó con crédito sin liquidar → comisión retenida`);
        }
      } catch (e: any) {
        console.warn('[CommissionService] no se pudo verificar crédito:', e?.message);
      }
    }
    await pool.query(`
      INSERT INTO advisor_commissions (
        advisor_id, advisor_name, leader_id, leader_name,
        shipment_type, shipment_id, service_type, tracking,
        client_id, client_name,
        payment_amount_mxn, commission_rate_pct, commission_amount_mxn,
        leader_override_pct, leader_override_amount,
        gex_commission_mxn, status,
        awaiting_client_payment, client_collected_amount
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'pending', $17, 0)
      ON CONFLICT (advisor_id, shipment_type, shipment_id) DO NOTHING
    `, [
      advisorId, advisor.full_name, leaderId, leaderName,
      shipmentType, shipmentId, commissionServiceType, shipmentData.tracking,
      clientId, clientName,
      shipmentData.paymentAmount, percentage, commissionAmount,
      appliedLeaderOverridePct, leaderOverrideAmount,
      gexCommission, creditHold
    ]);

    console.log(`[CommissionService] ✅ Comisión generada${creditHold ? ' (EN CRÉDITO, retenida)' : ''}: asesor=${advisor.full_name} | tipo=${commissionServiceType} | monto=${shipmentData.paymentAmount} | comisión=$${commissionAmount.toFixed(2)} | shipment=${shipmentType}-${shipmentId}`);
    return true;

  } catch (error) {
    // No lanzar error para no afectar el flujo de pago
    console.error(`[CommissionService] Error generating commission for ${shipmentType}-${shipmentId}:`, error);
    return false;
  }
}

/**
 * Genera la comisión GEX de una garantía (usa warranties.advisor_id + advisor_commission,
 * consistente con el Reporte de Ventas). Idempotente.
 */
export async function generateGexCommissionFromWarranty(warrantyId: number): Promise<void> {
  try {
    await ensureCreditHoldSchema();
    const r = await pool.query(`
      INSERT INTO advisor_commissions
        (advisor_id, advisor_name, leader_id, leader_name, shipment_type, shipment_id, service_type, tracking,
         client_id, client_name, payment_amount_mxn, commission_rate_pct, commission_amount_mxn,
         leader_override_pct, leader_override_amount, gex_commission_mxn, status)
      -- Monto base GEX = costo de la póliza (cuota fija), NO el total con el variable del seguro.
      SELECT w.advisor_id, a.full_name, NULL, NULL, 'GEX', w.id, 'gex_warranty', w.gex_folio,
             w.user_id, c.full_name, COALESCE(NULLIF(w.fixed_fee_mxn,0), w.total_cost_mxn, 0), 0, COALESCE(w.advisor_commission,0),
             0, 0, COALESCE(w.advisor_commission,0), 'pending'
      FROM warranties w
      JOIN users a ON a.id = w.advisor_id
      LEFT JOIN users c ON c.id = w.user_id
      WHERE w.id = $1 AND w.advisor_id IS NOT NULL AND COALESCE(w.advisor_commission,0) > 0
        AND COALESCE(w.status,'') <> 'rejected'
      ON CONFLICT (advisor_id, shipment_type, shipment_id) DO NOTHING
    `, [warrantyId]);
    if (r.rowCount) console.log(`[CommissionService] ✅ Comisión GEX generada: warranty=${warrantyId}`);
  } catch (e) {
    console.error(`[CommissionService] Error generando comisión GEX warranty=${warrantyId}:`, e);
  }
}

/**
 * Genera la comisión XPAY de una operación Entangled (fórmula del asesor del Reporte:
 * base = monto × TC; asesor% = cliente% − entangled% − entregax%). Idempotente.
 */
export async function generateXpayCommission(eprId: number): Promise<void> {
  try {
    await ensureCreditHoldSchema();
    const r = await pool.query(`
      WITH x AS (
        SELECT epr.id, epr.advisor_id, epr.user_id, epr.referencia_pago,
          (COALESCE(epr.op_monto,0) * COALESCE(epr.tc_cliente_final, epr.tc_aplicado_usd, 0)) AS base_c,
          COALESCE(epr.comision_cliente_final_porcentaje,0) AS ccf,
          COALESCE(epr.comision_cobrada_porcentaje,0) AS cco,
          -- Modelo venta fija: EntregaX = venta_fija − costo. Usa el comision_entregax
          -- guardado; si no hay, lo deriva de (override = venta_fija) − costo.
          LEAST(
            COALESCE(NULLIF(epr.comision_entregax,0),
                     GREATEST(0, (SELECT COALESCE(override_porcentaje_compra,0) FROM entangled_providers WHERE is_active=true AND is_default=true ORDER BY id ASC LIMIT 1)
                                 - COALESCE(epr.comision_cobrada_porcentaje,0)), 0),
            GREATEST(0, COALESCE(epr.comision_cliente_final_porcentaje,0) - COALESCE(epr.comision_cobrada_porcentaje,0))
          ) AS pct_egx
        FROM entangled_payment_requests epr
        WHERE epr.id = $1 AND epr.advisor_id IS NOT NULL
          AND epr.estatus_global NOT IN ('cancelado','error_envio','rechazado')
      )
      INSERT INTO advisor_commissions
        (advisor_id, advisor_name, shipment_type, shipment_id, service_type, tracking,
         client_id, client_name, payment_amount_mxn, commission_rate_pct, commission_amount_mxn, status)
      SELECT x.advisor_id, a.full_name, 'XPAY', x.id, 'xpay', x.referencia_pago,
             x.user_id, c.full_name, ROUND(x.base_c,2),
             GREATEST(0, x.ccf - x.cco - x.pct_egx),
             ROUND(x.base_c * GREATEST(0, x.ccf - x.cco - x.pct_egx)/100, 2), 'pending'
      FROM x
      JOIN users a ON a.id = x.advisor_id
      LEFT JOIN users c ON c.id = x.user_id
      WHERE x.base_c * GREATEST(0, x.ccf - x.cco - x.pct_egx)/100 > 0.01
      ON CONFLICT (advisor_id, shipment_type, shipment_id) DO NOTHING
    `, [eprId]);
    if (r.rowCount) console.log(`[CommissionService] ✅ Comisión XPAY generada: epr=${eprId}`);
  } catch (e) {
    console.error(`[CommissionService] Error generando comisión XPAY epr=${eprId}:`, e);
  }
}

/**
 * Libera comisiones "en crédito" de un cliente conforme abona su línea de crédito.
 *
 * Regla (acordada con el usuario): liberación POR ORDEN COMPLETA, FIFO.
 * El abono se aplica a las guías en crédito de la más antigua a la más nueva;
 * la comisión de una guía se libera SOLO cuando esa guía queda totalmente cobrada
 * (client_collected_amount >= payment_amount_mxn). Abonos parciales se acumulan
 * sin liberar hasta cubrir la guía. Pagó más → libera más guías; pagó menos → menos.
 *
 * `db` puede ser el pool o un cliente de transacción (para correr dentro del abono).
 * Devuelve el total de comisión liberada (MXN) y cuántas guías se liberaron.
 */
/**
 * Libera las comisiones retenidas de una orden que se acaba de liquidar.
 *
 * Los tres lugares que liquidan una orden a credito —confirmacion en Cobranza,
 * auto-match bancario y aprobacion de comprobante— soltaban las comisiones con
 * `shipment_type = 'PKG'` fijo. Para una orden de DHL eso no libera nada: esas
 * comisiones viven con shipment_type 'DHL'. Resultado: el credito se le devolvia
 * al cliente pero la comision del asesor se quedaba retenida para siempre y
 * nunca entraba al corte (TKT-2026-3547, tarea 1005).
 *
 * El tipo sale del SERVICIO ya resuelto de la orden, no de adivinar la tabla:
 * los ids de package_ids COLISIONAN entre packages, dhl_shipments y
 * maritime_orders, asi que soltar por id sin decir el tipo puede liberar la
 * comision de otro asesor por un envio ajeno. Si el servicio no se pudo
 * resolver NO se libera nada: mejor que una comision llegue tarde a que se
 * pague la que no era.
 */
export async function liberarRetenidasDeOrden(
  db: { query: (text: string, params?: any[]) => Promise<any> },
  opts: { shipmentIds: number[]; service: string | null; orderRef?: string | null }
): Promise<number> {
  const ids = (opts.shipmentIds || []).map(Number).filter((n) => Number.isFinite(n));
  if (ids.length === 0) return 0;

  const tipo = ({
    dhl_liberacion: 'DHL',
    maritimo: 'MAR',
    po_box: 'PKG',
    aereo: 'PKG',
  } as Record<string, string>)[String(opts.service || '')] || null;

  if (!tipo) {
    console.warn(
      `[CommissionService] No se liberaron comisiones de ${opts.orderRef || 'la orden'}: ` +
      `servicio sin resolver (${opts.service ?? 'null'}). Se dejan retenidas a proposito.`);
    return 0;
  }

  const r = await db.query(
    `UPDATE advisor_commissions
        SET awaiting_client_payment = FALSE, client_paid_at = NOW(), updated_at = NOW()
      WHERE shipment_type = $2 AND shipment_id = ANY($1)
        AND COALESCE(awaiting_client_payment, FALSE) = TRUE`,
    [ids, tipo]
  );
  const n = r.rowCount || 0;
  if (n > 0) {
    console.log(`[CommissionService] 💧 ${n} comision(es) ${tipo} liberadas al liquidar ${opts.orderRef || ''}`);
  }
  return n;
}

export async function releaseCreditHeldCommissions(
  db: { query: (text: string, params?: any[]) => Promise<any> },
  userId: number,
  amount: number
): Promise<{ releasedAmount: number; releasedCount: number }> {
  await ensureCreditHoldSchema();
  let releasedAmount = 0;
  let releasedCount = 0;
  if (!userId || !amount || amount <= 0) return { releasedAmount, releasedCount };

  try {
    const rows = await db.query(`
      SELECT id, payment_amount_mxn, client_collected_amount, commission_amount_mxn
      FROM advisor_commissions
      WHERE client_id = $1 AND awaiting_client_payment = TRUE
      ORDER BY created_at ASC, id ASC
      FOR UPDATE
    `, [userId]);

    let remaining = amount;
    for (const r of rows.rows) {
      if (remaining <= 0.01) break;
      const base = parseFloat(r.payment_amount_mxn) || 0;
      const collected = parseFloat(r.client_collected_amount) || 0;
      const pending = Math.max(0, base - collected);

      // Guía ya cubierta pero aún marcada como retenida → liberar sin consumir abono.
      if (pending <= 0.01) {
        await db.query(
          `UPDATE advisor_commissions
             SET awaiting_client_payment = FALSE, client_paid_at = NOW()
           WHERE id = $1`, [r.id]
        );
        releasedAmount += parseFloat(r.commission_amount_mxn) || 0;
        releasedCount++;
        continue;
      }

      const toApply = Math.min(remaining, pending);
      const newCollected = collected + toApply;

      if (newCollected >= base - 0.01) {
        // Guía totalmente cobrada → liberar comisión.
        await db.query(
          `UPDATE advisor_commissions
             SET client_collected_amount = $2,
                 awaiting_client_payment = FALSE,
                 client_paid_at = NOW()
           WHERE id = $1`, [r.id, base]
        );
        releasedAmount += parseFloat(r.commission_amount_mxn) || 0;
        releasedCount++;
      } else {
        // Cobro parcial: acumular, sin liberar todavía (regla por orden completa).
        await db.query(
          `UPDATE advisor_commissions SET client_collected_amount = $2 WHERE id = $1`,
          [r.id, newCollected]
        );
      }
      remaining -= toApply;
    }

    if (releasedCount > 0) {
      console.log(`[CommissionService] 💧 Liberadas ${releasedCount} comisión(es) en crédito del cliente ${userId} por abono de $${amount.toFixed(2)} → $${releasedAmount.toFixed(2)} ahora pagables.`);
    }
  } catch (error) {
    console.error(`[CommissionService] Error liberando comisiones en crédito (cliente ${userId}):`, error);
  }

  return { releasedAmount, releasedCount };
}

/**
 * Función de backfill: Busca paquetes pagados que aún no tienen comisión generada
 * y genera las comisiones faltantes. Útil para migración inicial.
 */
export async function backfillCommissions(limitRows = 500): Promise<{ generated: number; skipped: number }> {
  let generated = 0;
  let skipped = 0;

  try {
    // Paquetes pagados de clientes con asesor, sin comisión existente
    const paidPackages = await pool.query(`
      SELECT p.id
      FROM packages p
      JOIN users u ON p.user_id = u.id
      WHERE COALESCE(u.advisor_id, u.referred_by_id) IS NOT NULL
        AND u.role = 'client'
        AND (p.payment_status = 'paid' OR p.client_paid = true)
        AND COALESCE(NULLIF(p.assigned_cost_mxn, 0), p.pobox_service_cost, p.monto_pagado, 0) > 0
        AND NOT EXISTS (
          SELECT 1 FROM advisor_commissions ac 
          WHERE ac.shipment_type = 'PKG' AND ac.shipment_id = p.id
        )
      ORDER BY p.id DESC
      LIMIT $1
    `, [limitRows]);

    console.log(`[CommissionService] Backfill: ${paidPackages.rows.length} paquetes pagados sin comisión`);

    for (const row of paidPackages.rows) {
      await generateCommissionForShipment('PKG', row.id);
      generated++;
    }

    // Maritime orders pagadas
    const paidMaritime = await pool.query(`
      SELECT mo.id
      FROM maritime_orders mo
      JOIN users u ON mo.user_id = u.id
      WHERE COALESCE(u.advisor_id, u.referred_by_id) IS NOT NULL
        AND u.role = 'client'
        AND (mo.payment_status = 'paid' OR COALESCE(mo.monto_pagado, 0) > 0)
        AND COALESCE(mo.monto_pagado, mo.assigned_cost_mxn, 0) > 0
        AND NOT EXISTS (
          SELECT 1 FROM advisor_commissions ac 
          WHERE ac.shipment_type = 'MAR' AND ac.shipment_id = mo.id
        )
      ORDER BY mo.id DESC
      LIMIT $1
    `, [limitRows]);

    console.log(`[CommissionService] Backfill: ${paidMaritime.rows.length} órdenes marítimas sin comisión`);

    for (const row of paidMaritime.rows) {
      await generateCommissionForShipment('MAR', row.id);
      generated++;
    }

    // DHL shipments pagados
    const paidDHL = await pool.query(`
      SELECT ds.id
      FROM dhl_shipments ds
      JOIN users u ON ds.user_id = u.id
      WHERE COALESCE(u.advisor_id, u.referred_by_id) IS NOT NULL
        AND u.role = 'client'
        AND COALESCE(ds.saldo_pendiente, 0) <= 0.01
        AND COALESCE(ds.monto_pagado, ds.total_cost_mxn, 0) > 0
        AND NOT EXISTS (
          SELECT 1 FROM advisor_commissions ac 
          WHERE ac.shipment_type = 'DHL' AND ac.shipment_id = ds.id
        )
      ORDER BY ds.id DESC
      LIMIT $1
    `, [limitRows]);

    console.log(`[CommissionService] Backfill: ${paidDHL.rows.length} envíos DHL sin comisión`);

    for (const row of paidDHL.rows) {
      await generateCommissionForShipment('DHL', row.id);
      generated++;
    }

    console.log(`[CommissionService] Backfill completado: ${generated} generadas, ${skipped} omitidas`);
  } catch (error) {
    console.error('[CommissionService] Error in backfill:', error);
  }

  return { generated, skipped };
}
