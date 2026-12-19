// ============================================================================
// GUÍAS EXTRA DHL DE SANKIE — REGISTRO DE LO QUE LE DEBEMOS (tarea 974)
// ============================================================================
// Sankie (China) manda guías EXTRA por DHL. Hoy eso se lleva por correo. Esta
// captura mueve ese paso al sistema con UN SOLO propósito: saber cuánto dinero
// le debemos a Sankie. Son guías de captura LIBRE —se teclea el número de guía
// DHL, no se busca en el sistema y NO tienen relación con las guías TDX—.
//
// Por cada guía se registra, como dice el borrador validado con Leidy:
//   - Número de guía DHL, número de cajas y costo por caja (lo que Sankie
//     cobra en origen → lo que le debemos).
//   - El SUPUESTO de cobro con que llega:
//       1  Todo pagado en China (EntregaX no cobra; sale libre).
//       2  Flete pagado en China (se cobra solo liberación/impuestos/envío nal).
//       3  Cobrar todo: China indica un monto CERRADO a cobrar al cliente.
//       4  Flete pagado; cobrar solo liberación/impuestos/envío nal Y ADEMÁS
//          acreditar una ganancia a Sankie. Exige adjuntar la CN (credit note)
//          y el monto a acreditar. OJO: el monto a acreditar SOLO se registra
//          aquí; cómo se refleja en el corte/abono es decisión aparte.
//
// Lo que le debemos a Sankie = costo por caja × número de cajas. El panel suma
// el total por moneda. Esto NO genera cobros al cliente ni mueve crédito: es
// solo el registro de la deuda con Sankie. Exclusivo del mostrador de Sankie
// (china@entregax.com).
// ============================================================================
import { Response } from 'express';
import { pool } from './db';
import { AuthRequest } from './authController';
import { persistBase64ToS3, signS3UrlIfNeeded } from './s3Service';

const EMAIL_SANKIE = 'china@entregax.com';          // mostrador de Sankie (da de alta guías)
const EMAIL_SANKIE_CLIENTE = 'sankie@entregax.com'; // cuenta cliente S105 (recibe el saldo a favor)
const SERVICIO_SALDO = 'AA_DHL';                    // bolsa DHL de la billetera por servicio

export const esMostradorSankie = (req: AuthRequest): boolean => {
  const email = String((req as any).user?.email || '').toLowerCase();
  const role = String((req as any).user?.role || '').toLowerCase();
  return email === EMAIL_SANKIE || role === 'super_admin';
};

// Fase 2 (admin): ver la deuda y hacer el corte. Lo ve el mostrador de Sankie
// y los roles de administración; el corte lo restringe además el middleware
// requireMinLevelOrModule('admin', 'admin_mx_cedis', 'sankie_deuda').
const puedeVerDeuda = (req: AuthRequest): boolean => {
  const role = String((req as any).user?.role || '').toLowerCase();
  return esMostradorSankie(req) || ['admin', 'director'].includes(role);
};

const guard = (req: AuthRequest, res: Response): boolean => {
  if (!esMostradorSankie(req)) {
    res.status(403).json({ error: 'Esta herramienta es exclusiva del mostrador de Sankie.' });
    return false;
  }
  return true;
};

const guardVer = (req: AuthRequest, res: Response): boolean => {
  if (!puedeVerDeuda(req)) {
    res.status(403).json({ error: 'No tienes acceso a la deuda de Sankie.' });
    return false;
  }
  return true;
};

// Resuelve el id de la cuenta cliente de Sankie (S105) por correo. No se
// hardcodea el id para que siga funcionando si cambia en la base.
const getSankieClienteId = async (): Promise<number | null> => {
  const r = await pool.query(`SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`, [EMAIL_SANKIE_CLIENTE]);
  return r.rows[0]?.id ? Number(r.rows[0].id) : null;
};

let tablaLista = false;
const ensureTabla = async (): Promise<void> => {
  if (tablaLista) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sankie_dhl_deuda (
      id                    SERIAL PRIMARY KEY,
      guia_dhl              TEXT NOT NULL,
      num_cajas             INTEGER,
      costo_por_caja        NUMERIC(12,2),
      moneda_costo          TEXT DEFAULT 'USD',
      debemos_sankie        NUMERIC(12,2),
      supuesto              SMALLINT NOT NULL CHECK (supuesto IN (1, 2, 3, 4)),
      monto_cobrar_cliente  NUMERIC(12,2),
      moneda_cobro          TEXT DEFAULT 'USD',
      cliente               TEXT,
      nota                  TEXT,
      saldada               BOOLEAN NOT NULL DEFAULT FALSE,
      set_by                INTEGER,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`).catch(() => {});
  // Liga cada guía al corte que la saldó (fase 2).
  await pool.query(`ALTER TABLE sankie_dhl_deuda ADD COLUMN IF NOT EXISTS corte_id INTEGER`).catch(() => {});
  // Supuesto 4 (tarea 974, cambio de JS): además de cobrar liberación/impuestos/
  // envío nacional, acredita una ganancia a Sankie. Guarda el monto a acreditar,
  // su moneda y la CN (credit note) que lo respalda. Se amplía el CHECK a 1..4.
  await pool.query(`ALTER TABLE sankie_dhl_deuda DROP CONSTRAINT IF EXISTS sankie_dhl_deuda_supuesto_check`).catch(() => {});
  await pool.query(`ALTER TABLE sankie_dhl_deuda ADD CONSTRAINT sankie_dhl_deuda_supuesto_chk CHECK (supuesto IN (1,2,3,4))`).catch(() => {});
  await pool.query(`ALTER TABLE sankie_dhl_deuda ADD COLUMN IF NOT EXISTS monto_acreditar NUMERIC(12,2)`).catch(() => {});
  await pool.query(`ALTER TABLE sankie_dhl_deuda ADD COLUMN IF NOT EXISTS moneda_acreditar TEXT DEFAULT 'USD'`).catch(() => {});
  await pool.query(`ALTER TABLE sankie_dhl_deuda ADD COLUMN IF NOT EXISTS cn_url TEXT`).catch(() => {});
  // Revisión de lo que sube Sankie (tarea 974, pedido de JS c2525/c2526): Leidy y
  // JC ven cada captura y la ACEPTAN o RECHAZAN. Solo lo ACEPTADO entra al corte.
  // Lo ya capturado antes de este flujo se da por aceptado (no se estanca deuda
  // vieja); de aquí en adelante toda captura nueva nace 'pendiente'.
  await pool.query(`ALTER TABLE sankie_dhl_deuda ADD COLUMN IF NOT EXISTS estado TEXT`).catch(() => {});
  await pool.query(`UPDATE sankie_dhl_deuda SET estado = 'aceptada' WHERE estado IS NULL`).catch(() => {});
  await pool.query(`ALTER TABLE sankie_dhl_deuda ALTER COLUMN estado SET DEFAULT 'pendiente'`).catch(() => {});
  await pool.query(`ALTER TABLE sankie_dhl_deuda ADD COLUMN IF NOT EXISTS revisado_por INTEGER`).catch(() => {});
  await pool.query(`ALTER TABLE sankie_dhl_deuda ADD COLUMN IF NOT EXISTS revisado_nombre TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE sankie_dhl_deuda ADD COLUMN IF NOT EXISTS revisado_at TIMESTAMPTZ`).catch(() => {});
  await pool.query(`ALTER TABLE sankie_dhl_deuda ADD COLUMN IF NOT EXISTS motivo_rechazo TEXT`).catch(() => {});
  // Cortes: cada vez que se salda un bloque de guías y se abona a S105.
  // La deuda vive en USD/MXN; el abono a la billetera (MXN) convierte el USD
  // con el tipo de cambio capturado al autorizar el corte.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sankie_dhl_cortes (
      id                 SERIAL PRIMARY KEY,
      num_guias          INTEGER NOT NULL,
      total_usd          NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_mxn          NUMERIC(12,2) NOT NULL DEFAULT 0,
      tipo_cambio        NUMERIC(12,4),
      total_abonado_mxn  NUMERIC(12,2) NOT NULL DEFAULT 0,
      saldo_user_id      INTEGER,
      autorizado_por     TEXT NOT NULL,
      nota               TEXT,
      set_by             INTEGER,
      created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`).catch(() => {});
  // Registra el módulo en el panel admin CEDIS para que se pueda conceder por
  // persona en Permisos (super_admin siempre lo ve).
  await pool.query(
    `INSERT INTO admin_panel_modules (panel_key, module_key, module_name, description, icon, sort_order, is_active)
     VALUES ('admin_mx_cedis', 'sankie_deuda', 'Gestión de deuda Sankie',
             'Guías extra DHL de Sankie: corte y abono del saldo a favor', 'Payments', 7, TRUE)
     ON CONFLICT (panel_key, module_key) DO NOTHING`
  ).catch(() => {});
  tablaLista = true;
};

const money = (v: any): number | null => (v != null && Number(v) > 0 ? Math.round(Number(v) * 100) / 100 : null);
const moneda = (v: any): string => (['USD', 'MXN'].includes(String(v || '').toUpperCase()) ? String(v).toUpperCase() : 'USD');

// ============================================================================
// POST /api/sankie/dhl-deuda  — registrar una guía extra DHL
// Body: { guia_dhl, num_cajas?, costo_por_caja?, moneda_costo?, supuesto (1|2|3),
//         monto_cobrar_cliente?, moneda_cobro?, cliente?, nota? }
// ============================================================================
export const crearGuiaDhlSankie = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    if (!guard(req, res)) return;
    await ensureTabla();
    const b = req.body || {};
    const guia = String(b.guia_dhl || '').trim();
    if (!guia) return res.status(400).json({ error: 'Escribe el número de guía DHL.' });
    const supuesto = Number(b.supuesto);
    if (![1, 2, 3, 4].includes(supuesto)) {
      return res.status(400).json({ error: 'Elige un supuesto válido: 1, 2, 3 o 4.' });
    }
    const numCajas = b.num_cajas != null && Number(b.num_cajas) > 0 ? Math.floor(Number(b.num_cajas)) : null;
    const costoCaja = money(b.costo_por_caja);
    const monedaCosto = moneda(b.moneda_costo);
    // Lo que le debemos a Sankie: costo por caja × cajas (si vienen ambos).
    const debemos = costoCaja != null && numCajas != null ? Math.round(costoCaja * numCajas * 100) / 100 : costoCaja;

    // El supuesto 3 es un monto cerrado a cobrar al cliente.
    let montoCobrar: number | null = null;
    let monedaCobro: string | null = null;
    if (supuesto === 3) {
      montoCobrar = money(b.monto_cobrar_cliente);
      if (montoCobrar == null) {
        return res.status(400).json({ error: 'El supuesto 3 (cobrar todo) necesita el monto total a cobrar al cliente.' });
      }
      monedaCobro = moneda(b.moneda_cobro);
    }

    // El supuesto 4 cobra lo mismo que el 2 (liberación/impuestos/envío nacional)
    // y ADEMÁS acredita una ganancia a Sankie: exige el monto a acreditar y la CN
    // (credit note) que lo respalda. La CN llega como data-URL y se guarda en S3.
    let montoAcreditar: number | null = null;
    let monedaAcreditar: string | null = null;
    let cnUrl: string | null = null;
    if (supuesto === 4) {
      montoAcreditar = money(b.monto_acreditar);
      if (montoAcreditar == null) {
        return res.status(400).json({ error: 'El supuesto 4 necesita el monto a acreditar a Sankie.' });
      }
      monedaAcreditar = moneda(b.moneda_acreditar);
      const cnRaw = String(b.cn_file || b.cn_url || '').trim();
      if (!cnRaw) {
        return res.status(400).json({ error: 'El supuesto 4 necesita adjuntar la CN (credit note).' });
      }
      cnUrl = (await persistBase64ToS3(cnRaw, 'sankie-dhl/cn')) || cnRaw;
    }
    const quien = Number((req as any).user?.userId || (req as any).user?.id) || null;

    const r = await pool.query(
      `INSERT INTO sankie_dhl_deuda
         (guia_dhl, num_cajas, costo_por_caja, moneda_costo, debemos_sankie, supuesto,
          monto_cobrar_cliente, moneda_cobro, monto_acreditar, moneda_acreditar, cn_url, cliente, nota, set_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING id`,
      [guia, numCajas, costoCaja, monedaCosto, debemos, supuesto,
       montoCobrar, monedaCobro, montoAcreditar, monedaAcreditar, cnUrl,
       String(b.cliente || '').trim() || null, String(b.nota || '').trim() || null, quien]
    );
    return res.json({
      success: true,
      id: r.rows[0].id,
      guia_dhl: guia,
      supuesto,
      debemos_sankie: debemos,
      moneda_costo: monedaCosto,
      mensaje: debemos != null
        ? `Guía registrada. Le debemos a Sankie ${monedaCosto} ${debemos.toFixed(2)} por esta guía.`
        : 'Guía registrada.',
    });
  } catch (e: any) {
    console.error('[sankie-dhl crear]', e?.message);
    return res.status(500).json({ error: 'No pude registrar la guía.' });
  }
};

// ============================================================================
// GET /api/sankie/dhl-deuda  — listado + total de lo que le debemos a Sankie
// ============================================================================
export const listarGuiasDhlSankie = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    if (!guardVer(req, res)) return;
    await ensureTabla();
    const r = await pool.query(
      `SELECT id, guia_dhl, num_cajas, costo_por_caja, moneda_costo, debemos_sankie,
              supuesto, monto_cobrar_cliente, moneda_cobro,
              monto_acreditar, moneda_acreditar, cn_url, cliente, nota, saldada, corte_id,
              COALESCE(estado, 'aceptada') AS estado, revisado_nombre, motivo_rechazo,
              TO_CHAR(revisado_at AT TIME ZONE 'America/Monterrey', 'YYYY-MM-DD HH24:MI') AS revisado,
              TO_CHAR(created_at AT TIME ZONE 'America/Monterrey', 'YYYY-MM-DD HH24:MI') AS registrado
         FROM sankie_dhl_deuda
        ORDER BY created_at DESC
        LIMIT 500`);
    // El bucket es privado: la CN se firma antes de devolverla (si no, da AccessDenied).
    for (const row of r.rows) {
      if (row.cn_url) row.cn_url = await signS3UrlIfNeeded(row.cn_url);
    }
    // Total de lo que le debemos a Sankie, por moneda, SOLO lo aceptado y sin
    // saldar. Incluye el costo por cajas (moneda_costo) Y la ganancia a acreditar
    // del supuesto 4 (moneda_acreditar), cada uno en su propia moneda.
    const tot = await pool.query(
      `SELECT moneda, SUM(total)::numeric AS total, SUM(guias)::int AS guias FROM (
         SELECT moneda_costo AS moneda, COALESCE(SUM(debemos_sankie), 0)::numeric AS total, COUNT(*)::int AS guias
           FROM sankie_dhl_deuda
          WHERE saldada = FALSE AND debemos_sankie IS NOT NULL AND COALESCE(estado,'aceptada') = 'aceptada'
          GROUP BY moneda_costo
         UNION ALL
         SELECT moneda_acreditar AS moneda, COALESCE(SUM(monto_acreditar), 0)::numeric AS total, 0 AS guias
           FROM sankie_dhl_deuda
          WHERE saldada = FALSE AND monto_acreditar IS NOT NULL AND COALESCE(estado,'aceptada') = 'aceptada'
          GROUP BY moneda_acreditar
       ) q
       GROUP BY moneda
       HAVING SUM(total) > 0
       ORDER BY moneda`);
    return res.json({ success: true, guias: r.rows, totales: tot.rows });
  } catch (e: any) {
    console.error('[sankie-dhl listar]', e?.message);
    return res.status(500).json({ error: 'No pude listar las guías.' });
  }
};

// ============================================================================
// PATCH /api/sankie/dhl-deuda/:id/saldada  — marcar/desmarcar como saldada
// Body: { saldada: boolean }
// ============================================================================
export const marcarSaldadaDhlSankie = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    if (!guard(req, res)) return;
    await ensureTabla();
    const id = Number(req.params.id);
    if (!id) return res.status(400).json({ error: 'id inválido' });
    const saldada = req.body?.saldada === true;
    await pool.query(`UPDATE sankie_dhl_deuda SET saldada = $2, updated_at = NOW() WHERE id = $1`, [id, saldada]);
    return res.json({ success: true, id, saldada });
  } catch (e: any) {
    console.error('[sankie-dhl saldada]', e?.message);
    return res.status(500).json({ error: 'No pude actualizar.' });
  }
};

// ============================================================================
// PATCH /api/sankie/dhl-deuda/:id/revision  — Leidy/JC aceptan o rechazan
// Body: { estado: 'aceptada' | 'rechazada', motivo? }
// Solo lo ACEPTADO entra al corte. Al rechazar se guarda el motivo. No se puede
// re-revisar una guía ya saldada. Gate: rol admin+ o módulo admin_mx_cedis/
// sankie_deuda (lo mismo que ve y hace el corte), concedible por persona.
// ============================================================================
export const revisarGuiaDhlSankie = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    await ensureTabla();
    const id = Number(req.params.id);
    if (!id) return res.status(400).json({ error: 'id inválido' });
    const estado = String(req.body?.estado || '').toLowerCase();
    if (!['aceptada', 'rechazada'].includes(estado)) {
      return res.status(400).json({ error: 'Estado inválido: usa "aceptada" o "rechazada".' });
    }
    const motivo = String(req.body?.motivo || '').trim() || null;
    if (estado === 'rechazada' && !motivo) {
      return res.status(400).json({ error: 'Escribe el motivo del rechazo.' });
    }
    const cur = await pool.query(`SELECT saldada FROM sankie_dhl_deuda WHERE id = $1`, [id]);
    if (cur.rows.length === 0) return res.status(404).json({ error: 'No encontré la guía.' });
    if (cur.rows[0].saldada) return res.status(400).json({ error: 'Esta guía ya fue saldada en un corte; no se puede re-revisar.' });

    const quien = Number((req as any).user?.userId || (req as any).user?.id) || null;
    const nombre = String((req as any).user?.full_name || (req as any).user?.name || '').trim() || null;
    await pool.query(
      `UPDATE sankie_dhl_deuda
          SET estado = $2, motivo_rechazo = $3, revisado_por = $4, revisado_nombre = $5,
              revisado_at = NOW(), updated_at = NOW()
        WHERE id = $1`,
      [id, estado, estado === 'rechazada' ? motivo : null, quien, nombre]
    );
    return res.json({ success: true, id, estado });
  } catch (e: any) {
    console.error('[sankie-dhl revision]', e?.message);
    return res.status(500).json({ error: 'No pude guardar la revisión.' });
  }
};

// ============================================================================
// FASE 2 — CORTE Y ABONO (admin)
// ============================================================================
// El corte agrupa las guías que todavía le debemos a Sankie, las salda y abona
// el total como SALDO A FAVOR del servicio DHL en la cuenta cliente de Sankie
// (S105), que es la bolsa que después puede gastar en sus envíos.
//
// La deuda se captura en USD/MXN; la billetera por servicio es en MXN, así que
// si hay guías en USD el corte exige un tipo de cambio y abona el equivalente
// en MXN. Todo bajo autorización (quién autorizó, p. ej. Juan Carlos) y en una
// sola transacción: o se salda todo y se abona, o no se toca nada.

// ----------------------------------------------------------------------------
// GET /api/sankie/dhl-deuda/cortes  — historial de cortes
// ----------------------------------------------------------------------------
export const listarCortesDhlSankie = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    await ensureTabla();
    const r = await pool.query(
      `SELECT id, num_guias, total_usd, total_mxn, tipo_cambio, total_abonado_mxn,
              autorizado_por, nota,
              TO_CHAR(created_at AT TIME ZONE 'America/Monterrey', 'YYYY-MM-DD HH24:MI') AS fecha
         FROM sankie_dhl_cortes
        ORDER BY created_at DESC
        LIMIT 200`);
    return res.json({ success: true, cortes: r.rows });
  } catch (e: any) {
    console.error('[sankie-dhl cortes]', e?.message);
    return res.status(500).json({ error: 'No pude listar los cortes.' });
  }
};

// ----------------------------------------------------------------------------
// POST /api/sankie/dhl-deuda/corte  — hacer corte y abonar a S105
// Body: { ids?: number[], tipo_cambio?: number, autorizado_por, nota? }
//   - ids: guías a incluir; si no vienen, se toman TODAS las no saldadas.
//   - tipo_cambio: USD→MXN, obligatorio si el corte incluye guías en USD.
// ----------------------------------------------------------------------------
export const hacerCorteDhlSankie = async (req: AuthRequest, res: Response): Promise<any> => {
  const client = await pool.connect();
  try {
    await ensureTabla();
    const b = req.body || {};
    const autorizadoPor = String(b.autorizado_por || '').trim();
    if (!autorizadoPor) {
      return res.status(400).json({ error: 'Escribe quién autorizó el corte (p. ej. Juan Carlos).' });
    }
    const ids = Array.isArray(b.ids) ? b.ids.map((x: any) => Number(x)).filter((n: number) => n > 0) : null;
    const tc = b.tipo_cambio != null && Number(b.tipo_cambio) > 0 ? Math.round(Number(b.tipo_cambio) * 10000) / 10000 : null;
    const nota = String(b.nota || '').trim() || null;
    const quien = Number((req as any).user?.userId || (req as any).user?.id) || null;

    const saldoUserId = await getSankieClienteId();
    if (!saldoUserId) {
      return res.status(400).json({ error: `No encontré la cuenta cliente de Sankie (${EMAIL_SANKIE_CLIENTE}).` });
    }

    await client.query('BEGIN');
    // Candado sobre las guías elegibles para evitar doble corte en paralelo.
    // Solo entra lo ACEPTADO por Leidy/JC (lo pendiente o rechazado no se corta).
    // Elegible = tiene costo por cajas O ganancia a acreditar (supuesto 4).
    const sel = await client.query(
      `SELECT id, moneda_costo, debemos_sankie, moneda_acreditar, monto_acreditar
         FROM sankie_dhl_deuda
        WHERE saldada = FALSE
          AND COALESCE(estado,'aceptada') = 'aceptada'
          AND (debemos_sankie IS NOT NULL OR monto_acreditar IS NOT NULL)
          ${ids ? 'AND id = ANY($1::int[])' : ''}
        FOR UPDATE`,
      ids ? [ids] : []
    );
    if (sel.rows.length === 0) {
      await client.query('ROLLBACK'); return res.status(400).json({ error: 'No hay guías aceptadas con saldo por cortar.' });
    }

    // Lo que le debemos a Sankie por cada guía = costo por cajas (moneda_costo) +
    // ganancia a acreditar del supuesto 4 (moneda_acreditar). Cada monto cae en el
    // bucket de SU moneda; el USD se convierte a MXN con el TC del corte (igual que
    // la deuda por cajas, opción A aprobada por JS en c2523).
    let totUsd = 0, totMxn = 0;
    const addBucket = (monto: any, mon: any) => {
      const m = Number(monto) || 0;
      if (!(m > 0)) return;
      if (String(mon || '').toUpperCase() === 'USD') totUsd += m; else totMxn += m;
    };
    for (const row of sel.rows) {
      addBucket(row.debemos_sankie, row.moneda_costo);
      addBucket(row.monto_acreditar, row.moneda_acreditar);
    }
    totUsd = Math.round(totUsd * 100) / 100;
    totMxn = Math.round(totMxn * 100) / 100;

    if (totUsd > 0 && !tc) {
      await client.query('ROLLBACK'); return res.status(400).json({ error: 'El corte incluye guías en USD. Escribe el tipo de cambio USD→MXN para convertir el abono.' });
    }
    const usdEnMxn = totUsd > 0 && tc ? Math.round(totUsd * tc * 100) / 100 : 0;
    const totalAbonoMxn = Math.round((totMxn + usdEnMxn) * 100) / 100;
    if (!(totalAbonoMxn > 0)) {
      await client.query('ROLLBACK'); return res.status(400).json({ error: 'El total a abonar es cero.' });
    }

    const corte = await client.query(
      `INSERT INTO sankie_dhl_cortes
         (num_guias, total_usd, total_mxn, tipo_cambio, total_abonado_mxn, saldo_user_id, autorizado_por, nota, set_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [sel.rows.length, totUsd, totMxn, tc, totalAbonoMxn, saldoUserId, autorizadoPor, nota, quien]
    );
    const corteId = Number(corte.rows[0].id);

    await client.query(
      `UPDATE sankie_dhl_deuda SET saldada = TRUE, corte_id = $2, updated_at = NOW()
        WHERE id = ANY($1::int[])`,
      [sel.rows.map((r: any) => Number(r.id)), corteId]
    );

    // Abona a la billetera por servicio (MXN) de S105 — mismo destino que el
    // excedente de una orden, vía el helper compartido.
    const { abonarBilleteraServicio } = await import('./voucherController');
    const abonado = await abonarBilleteraServicio(client, {
      userId: saldoUserId,
      serviceType: SERVICIO_SALDO,
      monto: totalAbonoMxn,
      currency: 'MXN',
      concepto: `Corte deuda Sankie #${corteId}: ${sel.rows.length} guía(s) DHL`
        + (totUsd > 0 ? ` (USD ${totUsd.toFixed(2)} a TC ${tc})` : '')
        + `. Autorizó: ${autorizadoPor}.`,
      createdBy: quien,
    });

    await client.query('COMMIT');
    return res.json({
      success: true,
      corte_id: corteId,
      num_guias: sel.rows.length,
      total_usd: totUsd,
      total_mxn: totMxn,
      tipo_cambio: tc,
      abonado_mxn: abonado,
      saldo_cuenta: 'S105',
      mensaje: `Corte #${corteId} listo. Se abonaron MXN ${abonado.toFixed(2)} al saldo a favor DHL de S105.`,
    });
  } catch (e: any) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[sankie-dhl corte]', e?.message);
    return res.status(500).json({ error: 'No pude hacer el corte.' });
  } finally {
    client.release();
  }
};
