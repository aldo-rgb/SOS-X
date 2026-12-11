// Módulo de Reglas de Cobro (tarea 1247).
//
// Un solo lugar donde queda ESCRITO, por servicio, cómo se compone cada total:
// qué se cobra, cuándo aplica, por caja vs por master, mínimos y las excepciones
// legítimas en $0. Hoy esas reglas viven en la publicidad impresa, en comentarios
// de tareas y en la memoria de las personas; aquí quedan consultables por el
// personal y por Cajito, con vigencia e historial de cambios (no se borra la
// regla anterior, para poder auditar una orden vieja con la regla de su fecha).

import { pool } from './db';

export async function ensureReglasCobroTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS reglas_cobro (
      id               SERIAL PRIMARY KEY,
      servicio_key     TEXT NOT NULL,
      servicio_nombre  TEXT NOT NULL,
      version          INTEGER NOT NULL DEFAULT 1,
      vigencia_desde   DATE NOT NULL DEFAULT CURRENT_DATE,
      contenido        JSONB NOT NULL,
      activo           BOOLEAN NOT NULL DEFAULT TRUE,
      creado_por       INTEGER,
      creado_por_nombre TEXT,
      nota_cambio      TEXT,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_reglas_servicio ON reglas_cobro (servicio_key)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_reglas_activo ON reglas_cobro (servicio_key, activo)`);
}

// Semilla con las reglas que el propio requerimiento de la tarea 1247 fija.
// Solo se insertan si el servicio aún no tiene ninguna regla (no pisa ediciones).
const SEMILLA: Array<{ key: string; nombre: string; contenido: any }> = [
  {
    key: 'POBOX_USA', nombre: 'PO Box USA',
    contenido: {
      resumen: 'Servicio de casillero en USA. El total = tarifa del servicio PO Box (por tamaño o venta USD × TC) + flete nacional en México + GEX si aplica.',
      componentes: [
        'Servicio PO Box (tarifa por tamaño o venta USD × tipo de cambio registrado).',
        'Flete nacional en México (según destino y paquetería).',
        'GEX (garantía) si el cliente la contrató.',
      ],
      unidad_cobro: 'El servicio PO Box es por guía. El flete nacional foráneo por Paquete Express se cotiza POR CAJA vía API.',
      minimos: 'Paquete Express foráneo: mínimo $400 MXN por caja. Start Up: piso de $350 USD.',
      excepciones_cero: [
        'Entrega local en zona metropolitana de Monterrey: $99 MXN por paquete con 1 o 2 paquetes; GRATIS con 3 o más paquetes que viajan juntos.',
        'El carrier local gratis ("EntregaX Local MTY") en zona MTY se cobra como $99/gratis-desde-3 (no es realmente $0).',
      ],
      tarifas: [
        { concepto: 'PO Box Small', valor: '$19.99 USD' },
        { concepto: 'PO Box Medium', valor: '$29.99 USD' },
        { concepto: 'PO Box Large', valor: '$49.99 USD' },
        { concepto: 'Piso Start Up', valor: '$350 USD' },
        { concepto: 'Entrega local MTY (1-2 paquetes)', valor: '$99 MXN por paquete' },
        { concepto: 'Entrega local MTY (3+ paquetes)', valor: 'Gratis' },
        { concepto: 'Flete foráneo Paquete Express', valor: 'Por caja vía API, mínimo $400 MXN' },
      ],
      notas: 'En multipieza el flete nacional foráneo se cobra por caja (cada caja su guía). La entrega local MTY es un umbral de la entrega: 3 cajas en la misma cotización viajan juntas.',
    },
  },
  {
    key: 'AA_DHL', nombre: 'DHL Nacional',
    contenido: {
      resumen: 'Importación por DHL. El total = liberación (variable) + impuestos de importación + envío nacional en México.',
      componentes: [
        'Liberación DHL (variable).',
        'Impuestos de importación.',
        'Envío nacional en México.',
      ],
      unidad_cobro: 'Cuando el destino es FUERA de Nuevo León, el envío nacional se cotiza POR CAJA vía API de Paquete Express. La liberación e impuestos son por caja.',
      minimos: 'Paquete Express foráneo: mínimo $400 MXN por caja.',
      excepciones_cero: [
        'Entrega local en zona metropolitana de Monterrey por DHL: $0 (incluida).',
        'eVISA en modo "Por cobrar": $0 por diseño (el destinatario paga).',
      ],
      tarifas: [
        { concepto: 'Envío nacional foráneo', valor: 'Por caja vía API, mínimo $400 MXN' },
        { concepto: 'Sello eVISA (prepagado)', valor: '$400 MXN' },
        { concepto: 'Entrega local MTY', valor: '$0 (incluida)' },
      ],
      notas: 'Ejemplo: 2 cajas a Tampico (fuera de N.L.) = por cada caja: liberación + impuestos + $581 de envío = el total de la orden suma el envío de AMBAS cajas, no una sola.',
    },
  },
  {
    key: 'AIR_CHN_MX', nombre: 'Aéreo China (AIR)',
    contenido: {
      resumen: 'Carga aérea desde China. El precio del flete aéreo YA INCLUYE la entrega nacional (última milla).',
      componentes: [
        'Flete aéreo (incluye la última milla en México).',
      ],
      unidad_cobro: 'Por peso, con piso Start Up para guías de ≤ 15 kg.',
      minimos: 'Piso Start Up: $350 USD.',
      excepciones_cero: [
        'La última milla (envío nacional / Paquete Express) en $0.00 es CORRECTA: ya va incluida en el flete aéreo, aun a destino foráneo. NO se cobra flete Paquete Express aparte.',
      ],
      tarifas: [
        { concepto: 'Piso Start Up (≤ 15 kg)', valor: '$350 USD' },
      ],
      notas: 'Si auditas una guía AIR y ves la última milla en $0, es correcto por diseño; no es un error de cobro.',
    },
  },
  {
    key: 'START_UP', nombre: 'Start Up (piso aéreo)',
    contenido: {
      resumen: 'Tramo plano mínimo que paga toda guía aérea de ≤ 15 kg, sin importar que pese poco.',
      componentes: ['Tarifa plana mínima por guía aérea ligera.'],
      unidad_cobro: 'Por guía, como piso (si el cálculo por peso queda por debajo, se cobra el piso).',
      minimos: 'Piso de $350 USD.',
      excepciones_cero: [],
      tarifas: [
        { concepto: 'Piso Start Up', valor: '$350 USD' },
      ],
      notas: 'Ejemplo: una guía de 0.6 kg paga el tramo Start Up completo; está bien que no se cobre por kilo.',
    },
  },
  {
    key: 'TDI', nombre: 'TDI (Aéreo / Express)',
    contenido: {
      resumen: 'Servicio TDI. Como en Aéreo, la última milla ya va dentro del flete.',
      componentes: ['Flete TDI (incluye la última milla en México).'],
      unidad_cobro: 'Por peso/servicio TDI.',
      minimos: 'Según tarifa TDI vigente.',
      excepciones_cero: [
        'La última milla (Paquete Express) en $0 es CORRECTA: va incluida en el flete TDI, aun a foráneo.',
      ],
      tarifas: [],
      notas: 'La guía JJD puede llegar después de capturar en China; no es obligatoria al inicio.',
    },
  },
  {
    key: 'EVISA', nombre: 'eVISA',
    contenido: {
      resumen: 'Modalidad eVISA. Lleva un sello prepagado, salvo la excepción "Por cobrar".',
      componentes: ['Sello eVISA prepagado.'],
      unidad_cobro: 'Por guía.',
      minimos: 'Sello de $400 MXN (prepagado).',
      excepciones_cero: [
        'En modo "Por cobrar" el eVISA es $0 por diseño (el destinatario paga el flete).',
      ],
      tarifas: [
        { concepto: 'Sello eVISA (prepagado)', valor: '$400 MXN' },
        { concepto: 'eVISA "Por cobrar"', valor: '$0 (lo paga el destinatario)' },
      ],
      notas: 'En DHL, eVISA es SIEMPRE prepagado ($400), nunca "Por cobrar".',
    },
  },
];

export async function seedReglasCobro(): Promise<void> {
  await ensureReglasCobroTable();
  for (const s of SEMILLA) {
    const existe = await pool.query('SELECT 1 FROM reglas_cobro WHERE servicio_key = $1 LIMIT 1', [s.key]);
    if (existe.rows.length) continue;
    await pool.query(
      `INSERT INTO reglas_cobro (servicio_key, servicio_nombre, version, vigencia_desde, contenido, activo, creado_por_nombre, nota_cambio)
       VALUES ($1,$2,1,CURRENT_DATE,$3,TRUE,'Sistema (semilla 1247)','Regla inicial sembrada del requerimiento de la tarea 1247')`,
      [s.key, s.nombre, JSON.stringify(s.contenido)]);
  }
}

// GET /api/reglas-cobro  -> todas las reglas vigentes (consulta para personal y Cajito)
export async function listarReglasCobro(req: any, res: any): Promise<void> {
  try {
    await seedReglasCobro();
    const r = await pool.query(
      `SELECT id, servicio_key, servicio_nombre, version, vigencia_desde, contenido, creado_por_nombre, nota_cambio, created_at
         FROM reglas_cobro WHERE activo = TRUE ORDER BY servicio_nombre`);
    res.json({ success: true, reglas: r.rows });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Error al listar reglas de cobro' });
  }
}

// GET /api/reglas-cobro/:servicioKey/historial -> todas las versiones del servicio
export async function historialReglaCobro(req: any, res: any): Promise<void> {
  try {
    await ensureReglasCobroTable();
    const key = String(req.params.servicioKey || '').toUpperCase();
    const r = await pool.query(
      `SELECT id, servicio_key, servicio_nombre, version, vigencia_desde, contenido, activo,
              creado_por, creado_por_nombre, nota_cambio, created_at
         FROM reglas_cobro WHERE servicio_key = $1 ORDER BY version DESC`, [key]);
    res.json({ success: true, historial: r.rows });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Error al consultar el historial' });
  }
}

// PUT /api/reglas-cobro/:servicioKey -> nueva versión vigente (no borra la anterior)
export async function actualizarReglaCobro(req: any, res: any): Promise<void> {
  const client = await pool.connect();
  try {
    await ensureReglasCobroTable();
    const key = String(req.params.servicioKey || '').toUpperCase();
    const { contenido, vigencia_desde, nota_cambio, servicio_nombre } = req.body || {};
    if (!contenido || typeof contenido !== 'object') { res.status(400).json({ error: 'Falta el contenido de la regla' }); return; }

    await client.query('BEGIN');
    const prev = await client.query(
      `SELECT version, servicio_nombre FROM reglas_cobro WHERE servicio_key=$1 AND activo=TRUE ORDER BY version DESC LIMIT 1`, [key]);
    const nuevaVersion = prev.rows.length ? Number(prev.rows[0].version) + 1 : 1;
    const nombre = servicio_nombre || prev.rows[0]?.servicio_nombre || key;
    // La versión anterior se conserva (activo=FALSE) para auditar órdenes viejas.
    await client.query(`UPDATE reglas_cobro SET activo=FALSE WHERE servicio_key=$1 AND activo=TRUE`, [key]);
    const ins = await client.query(
      `INSERT INTO reglas_cobro (servicio_key, servicio_nombre, version, vigencia_desde, contenido, activo, creado_por, creado_por_nombre, nota_cambio)
       VALUES ($1,$2,$3,COALESCE($4::date, CURRENT_DATE),$5,TRUE,$6,$7,$8) RETURNING *`,
      [key, nombre, nuevaVersion, vigencia_desde || null, JSON.stringify(contenido),
       req.user?.userId || null, req.user?.fullName || req.user?.full_name || null, nota_cambio || null]);
    await client.query('COMMIT');
    res.json({ success: true, regla: ins.rows[0] });
  } catch (e: any) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: e?.message || 'Error al actualizar la regla' });
  } finally {
    client.release();
  }
}

/**
 * Texto plano con las reglas vigentes, para que Cajito lo cite al responder sobre
 * cobros y totales. Compacto a propósito (va en el contexto del asistente).
 */
export async function reglasCobroParaCajito(): Promise<string> {
  try {
    await seedReglasCobro();
    const r = await pool.query(
      `SELECT servicio_nombre, vigencia_desde, contenido FROM reglas_cobro WHERE activo=TRUE ORDER BY servicio_nombre`);
    const partes: string[] = [];
    for (const row of r.rows) {
      const c = row.contenido || {};
      const lineas: string[] = [`• ${row.servicio_nombre} (vigente desde ${String(row.vigencia_desde).slice(0, 10)}):`];
      if (c.resumen) lineas.push(`  ${c.resumen}`);
      if (c.unidad_cobro) lineas.push(`  Unidad: ${c.unidad_cobro}`);
      if (c.minimos) lineas.push(`  Mínimos: ${c.minimos}`);
      if (Array.isArray(c.excepciones_cero) && c.excepciones_cero.length) {
        lineas.push(`  Excepciones en $0: ${c.excepciones_cero.join(' ')}`);
      }
      if (Array.isArray(c.tarifas) && c.tarifas.length) {
        lineas.push(`  Tarifas: ${c.tarifas.map((t: any) => `${t.concepto} = ${t.valor}`).join('; ')}`);
      }
      partes.push(lineas.join('\n'));
    }
    return partes.length
      ? `REGLAS DE COBRO VIGENTES (cítalas al responder sobre cobros/totales):\n${partes.join('\n')}`
      : '';
  } catch {
    return '';
  }
}
