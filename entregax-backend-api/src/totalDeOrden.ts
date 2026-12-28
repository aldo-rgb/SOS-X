/**
 * Cuanto cobra una orden de pago, calculado en el servidor.
 *
 * El total llegaba armado por el navegador: por cada guia sumaba su importe
 * mas sus cargos extra. Pero el importe que el panel enseña ya ES el saldo de
 * la guia, y el saldo ya trae dentro esos cargos —la formula es base + cargos
 * − descuentos—, asi que todo ajuste se cobraba DOS VECES. Medido el
 * 20-nov-2026: una orden de diez guias con diez ajustes cobraba $86,841.51
 * cuando le tocaban $78,874.73, exactamente los $7,966.80 de sus ajustes
 * repetidos; y los descuentos tambien se contaban doble, restando de mas
 * (tarea 1096).
 *
 * El otro lado del mismo problema: borrar o corregir un cargo no cambiaba la
 * orden ya creada, porque el monto se congelo al crearla. Por eso esto vive
 * aparte: lo usan la creacion de la orden y el alta/baja de ajustes.
 *
 * La cuenta canonica, por guia:
 *
 *     base (sin ajustes) + ajustes activos + flete nacional + GEX
 *
 * `base` es la MISMA cadena que usa actualizarSaldoGuia para el saldo, para
 * que la orden y la guia no digan cosas distintas. El flete nacional solo se
 * suma donde se cobra aparte: en aereo, TDI y DHL ya va dentro del flete.
 */

type Db = { query: (sql: string, params?: any[]) => Promise<any> };

export interface TotalDeOrden {
  total: number;
  base: number;
  ajustes: number;
  flete: number;
  gex: number;
  guias: number;
}

/** Servicios donde la entrega nacional ya va dentro del precio del flete. */
const FLETE_INCLUYE_ENTREGA = ['AIR_CHN_MX', 'TDI_EXPRESS', 'AA_DHL'];

/**
 * @returns null cuando la orden trae guias que no viven en `packages`
 *          (maritimas y DHL viajan con ids desplazados y se cobran con otra
 *          cuenta): ahi no hay un total canonico que ofrecer.
 */
export async function totalCanonicoDeOrden(
  db: Db,
  packageIds: number[],
  paymentReference: string | null,
  tcDeLaOrden: number,
): Promise<TotalDeOrden | null> {
  const ids = (packageIds || []).map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
  if (ids.length === 0) return null;
  // Ids fuera de `packages` (maritimo +100000, DHL +300000) o guias que ya no
  // existen: la cuenta de abajo no les aplica.
  const existen = await db.query(`SELECT COUNT(*)::int AS n FROM packages WHERE id = ANY($1::int[])`, [ids]);
  if (Number(existen.rows[0]?.n) !== ids.length) return null;

  const tc = Number(tcDeLaOrden) > 0 ? Number(tcDeLaOrden) : 0;
  // El flete se lee TAL CUAL de `national_shipping_cost`: NO se aplica aquí el
  // piso de $400 del frontend. Cuando el flete se mete a mano como cargo_extra
  // (un ajuste con concepto "Costo de envío nacional"), ya entra por la cuenta
  // de `ajustes` de abajo; sumarle además el piso lo cobraría DOS veces. La red
  // contra el navegador viejo (tarea 1181) funciona igual: al asignar Paquete
  // Express el flete SÍ queda sellado en `national_shipping_cost`, así que esta
  // cuenta lo ve aunque la pantalla del cliente traiga la cotización vieja.
  const r = await db.query(
    `WITH g AS (
       SELECT p.id, p.tracking_internal, p.service_type::text AS svc,
         (CASE
            -- PO Box REPACK: la base es venta USD x TC registrado. pobox_service_cost
            -- queda stale en los repacks, por eso tanto la app como el portal web
            -- cobran USD x TC. Espejamos ese calculo aqui.
            WHEN p.service_type::text = 'POBOX_USA'
                 AND UPPER(COALESCE(p.tracking_internal, '')) LIKE 'US-REPACK-%'
              THEN COALESCE(NULLIF(p.pobox_venta_usd, 0), 0)
                   * COALESCE(NULLIF(p.registered_exchange_rate, 0), NULLIF($2::numeric, 0), 1)
            -- PO Box PICK UP en USA: el cliente recoge en Hidalgo TX y NO se cobra
            -- la tarifa PO Box ni el flete: SOLO la maniobra de $3 USD por caja, que
            -- el flujo de instrucciones ya sella en assigned_cost_mxn (= $3 x cajas x
            -- TC). Sin esta rama el total tomaba pobox_service_cost (tarifa completa)
            -- y ademas sumaba el flete, cobrando de mas (tarea 1285). El flete se pone
            -- en 0 abajo para estas guias. Se detecta por national_carrier.
            WHEN p.service_type::text = 'POBOX_USA'
                 AND COALESCE(p.national_carrier, '') = 'pickup_hidalgo'
              THEN COALESCE(NULLIF(p.assigned_cost_mxn, 0), NULLIF(p.national_shipping_cost, 0), 0)
            -- PO Box normal: la base es pobox_service_cost (sellado en recepcion con
            -- el TC registrado), NO assigned_cost_mxn. Algunas rutas recalculan
            -- assigned_cost_mxn con el TC del DIA al asignar instrucciones, asi que se
            -- desalinea del total que ve el cliente (pobox_service_cost + flete + GEX)
            -- y dispara en falso el candado "Tu cotizacion cambio" aunque no falte nada
            -- que cobrar (tarea 1192: diferencia de centavos por el TC entre recepcion
            -- y asignacion). El flete y el GEX se suman aparte abajo, igual que en
            -- PaymentSummaryScreen de la app.
            WHEN p.service_type::text = 'POBOX_USA'
              THEN COALESCE(
                     NULLIF(p.pobox_service_cost, 0),
                     NULLIF(p.pobox_venta_usd, 0) * COALESCE(NULLIF(p.registered_exchange_rate, 0), NULLIF($2::numeric, 0), 1),
                     NULLIF(p.assigned_cost_mxn, 0),
                     0)
            -- Aereo / TDI: el precio AUTORITATIVO es air_sale_price (USD) x TC,
            -- igual que el desglose por guia del detalle de la orden. NO se usa
            -- assigned_cost_mxn de primero: en estas guias se queda stale (p. ej.
            -- un $400 de un flete que en aereo ya va dentro) y hacia que el TOTAL
            -- guardado no cuadrara con la suma de renglones del desglose (tarea
            -- 1272: una guia de $350 se contaba en $400). Solo se cae a
            -- assigned_cost_mxn si no hay air_sale_price (p. ej. maestro sin sumar).
            WHEN UPPER(p.service_type::text) IN ('AIR_CHN_MX', 'TDI_EXPRESS', 'TDI_AEREO')
              THEN COALESCE(
                     NULLIF(p.air_sale_price, 0) * COALESCE(NULLIF(p.registered_exchange_rate, 0), NULLIF($2::numeric, 0), 1),
                     NULLIF(p.assigned_cost_mxn, 0),
                     0)
            ELSE COALESCE(
                   NULLIF(p.assigned_cost_mxn, 0),
                   NULLIF(p.pobox_service_cost, 0),
                   NULLIF(p.air_sale_price, 0) * COALESCE(NULLIF(p.registered_exchange_rate, 0), NULLIF($2::numeric, 0), 1),
                   NULLIF(p.pobox_venta_usd, 0) * COALESCE(NULLIF(p.registered_exchange_rate, 0), NULLIF($2::numeric, 0), 1),
                   0)
          END)::numeric AS base,
         -- Flete nacional de la guia. En multipieza el flete es UN valor de la
         -- GUIA COMPLETA, escrito IDENTICO en el master y en cada caja hija (no
         -- es una porcion por caja): hay que leerlo UNA vez, nunca sumar las
         -- hijas. El master a veces queda en 0 porque la columna no se sello al
         -- asignar (el valor si quedo en las hijas), asi que cuando el master
         -- esta en 0 se cae al valor REPRESENTATIVO de sus hijas —MAX, no SUM—.
         -- Sumar las hijas duplicaba el flete: US-8616703555 (2 cajas x $800 por
         -- guia) cobraba $1,600 cuando el flete real de la entrega es $800
         -- (tarea 1218, mismo origen que 1209/1211/1217).
         -- Pick Up en USA: la maniobra de $3 USD YA es la base (arriba) y vive
         -- tambien en national_shipping_cost; si se sumara aqui como flete se
         -- cobraria dos veces. Por eso el flete de una guia pickup es 0 (tarea 1285).
         CASE WHEN p.service_type::text = 'POBOX_USA'
                   AND COALESCE(p.national_carrier, '') = 'pickup_hidalgo'
              THEN 0
         ELSE COALESCE(
           NULLIF(p.national_shipping_cost, 0),
           (SELECT MAX(COALESCE(c.national_shipping_cost, 0))
              FROM packages c WHERE c.master_id = p.id),
           0
         ) END::numeric AS flete,
         COALESCE(p.gex_total_cost, 0)::numeric AS gex
       FROM packages p
       WHERE p.id = ANY($1::int[])
         -- Guia compensada (tarea 1282): EntregaX absorbe su costo por un
         -- problema, asi que NO entra al cobro. Se excluye del total; el costo
         -- original se conserva en la fila para reclamarlo al proveedor.
         AND COALESCE(p.compensada, false) = false
     )
     SELECT
       (SELECT COALESCE(SUM(base),0) FROM g) AS base,
       (SELECT COALESCE(SUM(CASE WHEN svc = ANY($3::text[]) THEN 0 ELSE flete END),0) FROM g) AS flete,
       (SELECT COALESCE(SUM(CASE WHEN svc = 'AA_DHL' THEN 0 ELSE gex END),0) FROM g) AS gex,
       (SELECT COUNT(*) FROM g) AS guias`,
    [ids, tc, FLETE_INCLUYE_ENTREGA],
  ).catch(() => null);
  if (!r) return null;

  const f0 = r.rows[0] || {};
  const baseSum = Number(f0.base) || 0;
  const fleteSum = Number(f0.flete) || 0;
  const gexSum = Number(f0.gex) || 0;
  const numGuias = Number(f0.guias) || 0;

  const trk = await db.query(
    `SELECT COALESCE(SUM(
              CASE WHEN aj.tipo = 'descuento' THEN -1 ELSE 1 END
              * aj.monto
              * CASE WHEN UPPER(COALESCE(aj.moneda,'MXN')) = 'USD' AND $3::numeric > 0
                     THEN $3::numeric ELSE 1 END), 0)::numeric AS ajustes
       FROM guias_ajustes_financieros aj
      WHERE aj.activo = TRUE
        AND (aj.payment_reference IS NULL OR aj.payment_reference = $2)
        AND aj.guia_tracking IN (
          SELECT p.tracking_internal FROM packages p
           WHERE (p.id = ANY($1::int[]) OR p.master_id = ANY($1::int[]))
             -- Compensada (tarea 1282): sus ajustes tampoco se cobran.
             AND COALESCE(p.compensada, false) = false)`,
    [ids, paymentReference, tc],
  );

  const base = baseSum;
  const flete = fleteSum;
  const gex = gexSum;
  const ajustes = Number(trk.rows[0]?.ajustes) || 0;
  const redondear = (n: number) => Math.round(n * 100) / 100;
  return {
    base: redondear(base), ajustes: redondear(ajustes), flete: redondear(flete), gex: redondear(gex),
    guias: numGuias,
    total: redondear(base + ajustes + flete + gex),
  };
}

/**
 * Sella en el MASTER multipieza el flete nacional de la guia completa, para que
 * las vistas que leen la columna directo (escaner, Cajito) y la cuenta canonica
 * coincidan.
 *
 * En multipieza el flete es UN valor de la guia completa, escrito identico en
 * master y cajas hijas. Si al asignar la paqueteria el valor quedo en las hijas
 * pero el master se quedo en 0, cada vista mostraba un total distinto: el escaner
 * y la orden perdian el flete (leen el master), Cajito y la app lo contaban
 * distinto. Aqui se copia al master el valor REPRESENTATIVO de sus hijas (MAX, no
 * SUM: no es una porcion por caja) y se recalcula su total con la MISMA cuenta
 * canonica. Solo guias sin pagar (tarea 1218).
 *
 * @returns cuantos masters se sellaron.
 */
export async function sellarFleteMasterMultipieza(db: Db, packageIds: number[]): Promise<number> {
  const ids = (packageIds || []).map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
  if (ids.length === 0) return 0;
  let sellados = 0;
  try {
    const r = await db.query(
      `SELECT p.id,
              COALESCE(p.monto_pagado, 0)::numeric AS pagado,
              COALESCE(NULLIF(p.registered_exchange_rate, 0), 0)::numeric AS tc,
              (SELECT MAX(COALESCE(c.national_shipping_cost, 0))
                 FROM packages c WHERE c.master_id = p.id)::numeric AS flete_hijas
         FROM packages p
        WHERE p.id = ANY($1::int[])
          AND COALESCE(p.national_shipping_cost, 0) = 0
          AND COALESCE(p.client_paid, false) = false
          AND COALESCE(p.payment_status::text, '') <> 'paid'
          AND EXISTS (SELECT 1 FROM packages c WHERE c.master_id = p.id)`,
      [ids],
    );
    for (const m of r.rows) {
      const flete = Number(m.flete_hijas) || 0;
      if (flete <= 0) continue;
      // Primero el flete, luego el total con la cuenta canonica (que ya lo ve).
      await db.query(
        `UPDATE packages SET national_shipping_cost = $2, updated_at = NOW()
          WHERE id = $1 AND COALESCE(national_shipping_cost, 0) = 0
            AND COALESCE(client_paid, false) = false
            AND COALESCE(payment_status::text, '') <> 'paid'`,
        [m.id, flete],
      );
      const canon = await totalCanonicoDeOrden(db, [Number(m.id)], null, Number(m.tc) || 0);
      if (canon && canon.total > 0) {
        const pagado = Number(m.pagado) || 0;
        const saldo = Math.max(0, Math.round((canon.total - pagado) * 100) / 100);
        await db.query(
          `UPDATE packages SET assigned_cost_mxn = $2, saldo_pendiente = $3,
                  client_paid = ($3 <= 0.01), updated_at = NOW()
            WHERE id = $1`,
          [m.id, canon.total, saldo],
        );
        console.log(`🚚 [flete master] guia ${m.id}: flete $${flete} (repr. de hijas), total $${canon.total}, saldo $${saldo}`);
      }
      sellados++;
    }
  } catch (e: any) {
    console.warn('[flete master] no pude sellar el flete del master multipieza:', e?.message);
  }
  return sellados;
}

/** Estados en los que una orden todavia se puede corregir: nadie la ha pagado. */
const ORDENES_ABIERTAS = ['pending', 'pending_payment', 'vouchers_submitted', 'vouchers_partial'];

/**
 * Mueve lo que cobran las ordenes ABIERTAS donde vive esta guia, por la
 * diferencia de un ajuste que se acaba de dar de alta o de baja.
 *
 * El monto se congelaba al crear la orden, asi que borrar o corregir un cargo
 * extra no cambiaba nada: "si se eliminan los cargos extras o modifican se
 * seguiran cobrando" (tarea 1096).
 *
 * Se suma la DIFERENCIA en vez de rehacer el total: una orden abierta puede
 * traer un total pactado a mano, y recalcularla entera se lo borraria. Medido
 * el 21-nov-2026: de 17 ordenes abiertas cuyo total no coincide con la cuenta
 * canonica, 15 difieren por otras razones que no hay que tocar.
 *
 * Las pagadas y las canceladas no se mueven: un cargo sobre una guia ya pagada
 * se cobra por su propia orden CEX.
 *
 * @param deltaMxn Positivo si la orden debe cobrar mas, negativo si menos.
 */
export async function aplicarDeltaDeAjusteEnOrdenesAbiertas(
  db: Db,
  tracking: string,
  deltaMxn: number,
): Promise<Array<{ referencia: string; antes: number; despues: number }>> {
  const cambios: Array<{ referencia: string; antes: number; despues: number }> = [];
  const delta = Math.round((Number(deltaMxn) || 0) * 100) / 100;
  if (!(Math.abs(delta) > 0.009) || !tracking) return cambios;
  try {
    const ordenes = await db.query(
      `SELECT o.id, o.payment_reference, o.amount::numeric AS amount
         FROM pobox_payments o
        WHERE o.status::text = ANY($2::text[])
          AND EXISTS (
            SELECT 1 FROM packages p
             WHERE p.tracking_internal = $1
               AND o.package_ids @> to_jsonb(ARRAY[COALESCE(p.master_id, p.id)]))`,
      [tracking, ORDENES_ABIERTAS],
    );
    for (const o of ordenes.rows) {
      const antes = Number(o.amount) || 0;
      const despues = Math.max(0, Math.round((antes + delta) * 100) / 100);
      await db.query(`UPDATE pobox_payments SET amount = $2 WHERE id = $1`, [o.id, despues]);
      // El panel del asesor y el tablero de Cobranza leen su propia copia del
      // monto; si no se mueve, la orden dice una cosa y el tablero otra.
      await db.query(
        `UPDATE advisor_payment_orders SET total_mxn = $2, updated_at = NOW()
          WHERE (pobox_payment_id = $1 OR payment_reference = $3)
            AND status NOT IN ('cancelado', 'pagado')`,
        [o.id, despues, o.payment_reference],
      ).catch(() => undefined);
      await db.query(
        `UPDATE openpay_webhook_logs SET monto_recibido = $2, monto_neto = $2
          WHERE transaction_id = $1 AND estatus_procesamiento = 'pending_payment'`,
        [o.payment_reference, despues],
      ).catch(() => undefined);
      console.log('[orden] ' + o.payment_reference + ': ' + antes.toFixed(2) + ' -> '
        + despues.toFixed(2) + ' por un ajuste de ' + tracking);
      cambios.push({ referencia: String(o.payment_reference), antes, despues });
    }
  } catch (e: any) {
    console.warn('[orden] no pude mover las ordenes abiertas de', tracking, '-', e?.message);
  }
  return cambios;
}

/**
 * La entrega local de una orden: "$99 por caja, gratis desde 3".
 *
 * El precio lo trae el catalogo (`price_per_package` y `free_from_qty`), pero
 * el umbral se evaluaba al asignar las instrucciones, y ahi todavia no existe
 * la cotizacion. Cada camino contaba algo distinto: el panel del asesor
 * contaba las cajas PENDIENTES del cliente —asi que a un cliente con
 * inventario guardado nunca se le cobraba, aunque la entrega llevara una sola
 * caja— y la app contaba las cajas de esa guia, que en PO Box siempre es una,
 * asi que siempre cobraba. Medido el 21-nov-2026 sobre 30 dias: de 266 guias
 * con entrega local, 23 salieron gratis debiendo cobrar y 14 cobraron
 * debiendo salir gratis (tarea 1073, TKT-2026-3734).
 *
 * El umbral es de la ENTREGA, y la entrega es la cotizacion: tres cajas en la
 * misma nota viajan juntas. Asi que se decide aqui, con las cajas que trae la
 * orden, y da igual quien haya asignado las instrucciones.
 *
 * Las "por cobrar" no entran: esas las paga el cliente al transportista.
 */
export interface FleteLocal {
  total: number;
  porGuia: Map<number, number>;
}

export async function fleteLocalDeLaOrden(db: Db, packageIds: number[]): Promise<FleteLocal> {
  const vacio: FleteLocal = { total: 0, porGuia: new Map() };
  const ids = (packageIds || []).map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
  if (ids.length === 0) return vacio;
  try {
    const r = await db.query(
      `SELECT p.id,
              LOWER(COALESCE(NULLIF(p.national_carrier, ''), '')) AS carrier,
              p.service_type::text AS service_type,
              UPPER(COALESCE(p.tracking_internal, '')) AS trk,
              -- REPACK es UNA caja fisica: total_boxes ahi cuenta las guias
              -- consolidadas, no las cajas.
              CASE WHEN UPPER(COALESCE(p.tracking_internal, '')) LIKE 'US-REPACK-%'
                   THEN 1 ELSE GREATEST(COALESCE(p.total_boxes, 1), 1) END AS cajas,
              c.price_per_package::numeric AS por_caja,
              c.free_from_qty::int AS gratis_desde
         FROM packages p
         LEFT JOIN carrier_service_options c
           ON REPLACE(REPLACE(LOWER(c.carrier_key), '_', ''), ' ', '')
            = REPLACE(REPLACE(LOWER(COALESCE(p.national_carrier, '')), '_', ''), ' ', '')
          AND c.is_active = TRUE
          AND COALESCE(c.allows_collect, false) = false
          AND c.price_per_package IS NOT NULL
        WHERE p.id = ANY($1::int[])
          AND COALESCE(p.is_collect, false) = false`,
      [ids],
    );

    // ⚠️ `por_caja` viene del JOIN con carrier_service_options y es NULL cuando la
    // paqueteria NO tiene precio fijo configurado (price_per_package IS NOT NULL en
    // el JOIN). Paquete Express es DINAMICO (price_label 'API', price_per_package
    // NULL): no hace match y `por_caja` sale NULL. Hay que SALTAR esas guias, NO
    // tratarlas como $0: `Number(null)` es 0 y `0 >= 0` las dejaba pasar con
    // importe 0, y `sellarFleteLocalDeLaOrden` les sellaba national_shipping_cost=0,
    // BORRANDO el flete PQTX que ya se habia sellado en la misma creacion de la
    // orden. Ese wipe es la raiz por la que 1211/1218 "no se resolvian": el flete se
    // escribia y se borraba en el mismo request (tarea 1219). Un $0 EXPLICITO
    // (carrier gratis con price_per_package=0) si se procesa: por eso se distingue
    // NULL de 0.
    // 🇲🇽 Guard PO Box MTY (tarea 1236): una guia PO Box normal entregada en la
    // zona metro de MTY cobra el flete local de entregax_pobox ($99/caja, gratis
    // desde 3). Pero muchas quedaban con el carrier local GRATIS ('local' /
    // 'EntregaX Local MTY'), que no tiene tarifa, y salian en $0 (174 guias en 30
    // dias). La raiz: al auto-asignar se leia carrier_config['usa'] cuando la
    // llave real es 'usa_pobox', asi que no tomaba entregax_pobox y caia al local
    // gratis. Ese carrier local gratis SOLO es valido en zona MTY, asi que una PO
    // Box con ese carrier ES una entrega metro MTY: se reclasifica a
    // entregax_pobox para cobrar. El Kit de Bienvenida (USK-) si va gratis y se
    // excluye.
    let poboxPer = 99, poboxFree = 3;
    try {
      const pr = await db.query(
        `SELECT price_per_package, free_from_qty FROM carrier_service_options
          WHERE carrier_key = 'entregax_pobox' AND is_active = TRUE LIMIT 1`);
      if (pr.rows[0]) {
        poboxPer = Number(pr.rows[0].price_per_package) || 99;
        poboxFree = Number(pr.rows[0].free_from_qty) || 3;
      }
    } catch { /* usa el piso 99/3 */ }

    const esLocalGratisMty = (carrier: string): boolean => {
      const n = String(carrier || '').replace(/[ _]/g, '');
      return n === 'local' || n === 'entregaxlocalmty';
    };

    type Fila = { id: number; cajas: number; carrier: string; por: number | null; gratis: number };
    const filas: Fila[] = r.rows.map((f: any) => {
      const cajas = Number(f.cajas) || 1;
      const forzarPobox = String(f.service_type) === 'POBOX_USA'
        && esLocalGratisMty(f.carrier)
        && !String(f.trk || '').startsWith('USK-');
      if (forzarPobox) {
        return { id: Number(f.id), cajas, carrier: 'entregaxpobox', por: poboxPer, gratis: poboxFree };
      }
      return {
        id: Number(f.id), cajas, carrier: String(f.carrier || ''),
        por: f.por_caja == null ? null : Number(f.por_caja),
        gratis: Number(f.gratis_desde) || 0,
      };
    });

    // El umbral "gratis desde N" se mide por la suma de cajas de ESA paqueteria
    // en la orden; las reclasificadas cuentan bajo entregax_pobox.
    const cajasPorCarrier = new Map<string, number>();
    for (const f of filas) {
      if (f.por == null || !(f.por >= 0) || !f.carrier) continue;
      cajasPorCarrier.set(f.carrier, (cajasPorCarrier.get(f.carrier) || 0) + f.cajas);
    }

    const porGuia = new Map<number, number>();
    let total = 0;
    for (const f of filas) {
      if (f.por == null || !(f.por >= 0) || !f.carrier) continue;
      const cajasDeLaOrden = cajasPorCarrier.get(f.carrier) || 0;
      const gratis = f.gratis > 0 && cajasDeLaOrden >= f.gratis;
      const importe = gratis ? 0 : Math.round(f.por * f.cajas * 100) / 100;
      porGuia.set(f.id, importe);
      total += importe;
    }
    return { total: Math.round(total * 100) / 100, porGuia };
  } catch (e: any) {
    console.warn('[flete local] no pude calcular la entrega local de la orden:', e?.message);
    return vacio;
  }
}

/**
 * Deja escrito en cada guia lo que le toca de entrega local segun ESTA orden.
 * Se llama al crearla, para que la guia y la nota digan lo mismo.
 */
export async function sellarFleteLocalDeLaOrden(db: Db, packageIds: number[]): Promise<FleteLocal> {
  const flete = await fleteLocalDeLaOrden(db, packageIds);
  for (const [id, importe] of flete.porGuia) {
    try {
      await db.query(
        `UPDATE packages SET national_shipping_cost = $2, updated_at = NOW()
          WHERE id = $1 AND COALESCE(national_shipping_cost, 0) <> $2
            AND COALESCE(client_paid, false) = false
            AND COALESCE(payment_status::text, '') <> 'paid'`,
        [id, importe],
      );
    } catch (e: any) {
      console.warn('[flete local] no pude escribir la entrega local de la guia', id, '-', e?.message);
    }
  }
  return flete;
}
