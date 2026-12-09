import { Request, Response } from 'express';
import { pideOcurre } from './ocurreDeteccion';
import { pool } from './db';
import { AuthRequest } from './authController';
import {
  noPuedeCambiarTrasEtiqueta, enviosEtiquetadosConEstaDireccion,
  CAMPOS_DE_DESTINO, LEYENDA_TICKET,
} from './cambioDeInstrucciones';

// ============================================================================
// HELPER: Reasigna paquetes que dependen de una dirección antes de eliminarla
// ----------------------------------------------------------------------------
// Históricamente al borrar una `addresses`, las filas en `packages` que la
// referenciaban en `assigned_address_id` quedaban huérfanas (apuntando a un
// id que ya no existe). Eso rompe el cálculo de cotización PQTX, el dashboard
// de cobranza y dispara errores silenciosos en otros módulos.
// Esta función:
//   1. Para los HIJOS (master_id IS NOT NULL): los reasigna a la dirección del
//      master, si el master tiene una distinta. Así una multi-pieza se cura
//      sola conservando el destino físico.
//   2. Para MASTERS (sin master_id) o packages individuales: los pone a NULL
//      y los marca como "necesitan instrucciones" (`needs_instructions=TRUE`)
//      para que el operador/cliente vuelva a capturar la dirección antes de
//      generar etiqueta de paquetería nacional.
//   3. Devuelve un summary para loggear (cuántos quedaron huérfanos).
// ============================================================================
// La sucursal Ocurre que pidio el cliente. Lo unico que Paquete Express
// entiende es un CP: el codigo (MTY03, CUU01) es para que una persona sepa de
// cual se habla, y el CP es lo que de verdad decide a donde llega la caja.
const limpiarSucursal = (codigo: any, cp: any) => ({
  code: String(codigo ?? '').trim().toUpperCase().slice(0, 12) || null,
  zip: /^\d{5}$/.test(String(cp ?? '').trim()) ? String(cp).trim() : null,
});

export const cascadeReassignPackagesBeforeDelete = async (
    addressId: number | string
): Promise<{ reassignedChildren: number; orphanedMasters: number }> => {
    const id = Number(addressId);
    if (!Number.isFinite(id) || id <= 0) {
        return { reassignedChildren: 0, orphanedMasters: 0 };
    }
    // 1. Hijos: heredar la dirección del master si difiere.
    const reChildren = await pool.query(
        `UPDATE packages SET assigned_address_id = (
             SELECT m.assigned_address_id FROM packages m WHERE m.id = packages.master_id
         )
         WHERE assigned_address_id = $1
           AND master_id IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM packages m
              WHERE m.id = packages.master_id
                AND m.assigned_address_id IS NOT NULL
                AND m.assigned_address_id <> $1
           )
         RETURNING id`,
        [id]
    );

    // 2. Lo demás (masters o individuales): a NULL + needs_instructions = TRUE.
    //    needs_instructions es opcional: si la columna no existe, se omite.
    let orphanedRes;
    try {
        orphanedRes = await pool.query(
            `UPDATE packages
                SET assigned_address_id = NULL,
                    needs_instructions = TRUE,
                    updated_at = NOW()
              WHERE assigned_address_id = $1
              RETURNING id`,
            [id]
        );
    } catch {
        // Fallback si needs_instructions no existe en este entorno.
        orphanedRes = await pool.query(
            `UPDATE packages
                SET assigned_address_id = NULL,
                    updated_at = NOW()
              WHERE assigned_address_id = $1
              RETURNING id`,
            [id]
        );
    }

    const out = {
        reassignedChildren: reChildren.rowCount || 0,
        orphanedMasters: orphanedRes.rowCount || 0,
    };
    if (out.reassignedChildren > 0 || out.orphanedMasters > 0) {
        console.warn(
            `[addresses] Delete address ${id} → ${out.reassignedChildren} hijos reasignados, ${out.orphanedMasters} paquetes con dirección NULL`
        );
    }
    return out;
};

// Valida longitudes de los campos de dirección contra los límites de columna y
// devuelve el MOTIVO REAL (qué campo y por qué) o null si todo cabe.
const ADDRESS_FIELD_LIMITS: Array<{ key: string; label: string; max: number }> = [
    { key: 'alias', label: 'Alias', max: 50 },
    { key: 'recipientName', label: 'Nombre de quien recibe', max: 100 },
    { key: 'contact_name', label: 'Nombre de quien recibe', max: 100 },
    { key: 'street', label: 'Calle', max: 255 },
    { key: 'exteriorNumber', label: 'Número exterior', max: 60 },
    { key: 'exterior_number', label: 'Número exterior', max: 60 },
    { key: 'interiorNumber', label: 'Número interior', max: 60 },
    { key: 'interior_number', label: 'Número interior', max: 60 },
    { key: 'neighborhood', label: 'Colonia', max: 100 },
    { key: 'colony', label: 'Colonia', max: 100 },
    { key: 'city', label: 'Ciudad', max: 100 },
    { key: 'state', label: 'Estado', max: 100 },
    { key: 'zipCode', label: 'Código postal', max: 20 },
    { key: 'zip_code', label: 'Código postal', max: 20 },
    { key: 'phone', label: 'Teléfono', max: 30 },
];
export function validateAddressLengths(fields: Record<string, any>): string | null {
    for (const { key, label, max } of ADDRESS_FIELD_LIMITS) {
        const v = fields[key];
        if (v != null && String(v).length > max) {
            return `El campo "${label}" es demasiado largo: ${String(v).length} caracteres (máximo ${max}). Probablemente capturaste ahí algo que va en otro campo (p. ej. la dirección completa en "Número exterior").`;
        }
    }
    return null;
}
function addressErrorStatus(error: any): number {
    return error?.code === '22001' || error?.code === '23502' ? 400 : 500;
}
function addressErrorMessage(error: any): string {
    if (error?.code === '22001') {
        return 'Un campo de la dirección es demasiado largo (revisa Número exterior/interior, C.P. y teléfono). No se guardó.';
    }
    if (error?.code === '23502') {
        return 'Falta un campo obligatorio de la dirección.';
    }
    return error?.message ? `Error al crear dirección: ${error.message}` : 'Error al crear dirección';
}

// ============ OBTENER DIRECCIONES DEL CLIENTE ============
// IDOR-safe: ignora :userId del path; usa el userId del token. Staff (role !== client/customer/user)
// puede consultar a otro usuario explícitamente vía param para soporte/back-office.
export const getAddresses = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const authUserId = authReq.user?.userId;
        const authRole = String(authReq.user?.role || '').toLowerCase();

        if (!authUserId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        const isClient = ['client', 'customer', 'usuario', 'user', ''].includes(authRole);
        const paramUserId = req.params.userId ? Number(req.params.userId) : authUserId;

        // Cliente solo puede ver sus propias direcciones
        const targetUserId = isClient ? authUserId : paramUserId;
        if (isClient && paramUserId && Number(paramUserId) !== Number(authUserId)) {
            res.status(403).json({ error: 'No autorizado para ver direcciones de otro usuario' });
            return;
        }

        // Solo super_admin ve direcciones internas (creadas por sync); clientes y asesores no
        const isSuperAdmin = authRole === 'super_admin';
        const internalFilter = isSuperAdmin ? '' : `AND (internal_only IS NULL OR internal_only = FALSE)`;
        const result = await pool.query(
            `SELECT * FROM addresses WHERE user_id = $1 ${internalFilter} ORDER BY is_default DESC, created_at DESC`,
            [targetUserId]
        );

        res.json(result.rows);
    } catch (error) {
        console.error('Error al obtener direcciones:', error);
        res.status(500).json({ error: 'Error al obtener direcciones' });
    }
};

// ============ CREAR DIRECCIÓN ============
// IDOR-safe: el userId siempre proviene del token. Staff puede crear para otro usuario
// pasando body.userId explícitamente.
export const createAddress = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const authUserId = authReq.user?.userId;
        const authRole = String(authReq.user?.role || '').toLowerCase();

        if (!authUserId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        const isClient = ['client', 'customer', 'usuario', 'user', ''].includes(authRole);
        const bodyUserId = req.body?.userId ? Number(req.body.userId) : null;
        // Cliente: forzar su propio userId. Staff: puede asignar otro userId si lo manda en body.
        const userId = isClient ? authUserId : (bodyUserId || authUserId);

        const { 
            alias, recipientName, street, exteriorNumber, interiorNumber,
            neighborhood, city, state, zipCode, phone, reference, isDefault 
        } = req.body;

        if (!street || !city || !state || !zipCode) {
            res.status(400).json({ error: 'Faltan campos requeridos: street, city, state, zipCode' });
            return;
        }

        // Si es default, quitar el default a las demás
        if (isDefault) {
            await pool.query(
                'UPDATE addresses SET is_default = FALSE WHERE user_id = $1',
                [userId]
            );
        }

        const result = await pool.query(
            `INSERT INTO addresses 
             (user_id, alias, recipient_name, street, exterior_number, interior_number, 
              neighborhood, city, state, zip_code, phone, reference, is_default) 
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) 
             RETURNING *`,
            [userId, alias || 'Principal', recipientName, street, exteriorNumber, interiorNumber,
             neighborhood, city, state, zipCode, phone, reference, isDefault || false]
        );

        res.status(201).json({
            message: 'Dirección creada exitosamente',
            address: result.rows[0]
        });
    } catch (error) {
        console.error('Error al crear dirección:', error);
        res.status(500).json({ error: 'Error al crear dirección' });
    }
};

// ============ ACTUALIZAR DIRECCIÓN ============
export const updateAddress = async (req: Request, res: Response): Promise<void> => {
    try {
        const { id } = req.params;
        const authReq = req as AuthRequest;
        const authUserId = authReq.user?.userId;
        const authRole = String(authReq.user?.role || '').toLowerCase();
        const isClient = ['client', 'customer', 'usuario', 'user', ''].includes(authRole);

        if (!authUserId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        // IDOR guard: la dirección debe pertenecer al caller (clientes). Staff puede tocar cualquiera.
        const currentAddr = await pool.query('SELECT user_id FROM addresses WHERE id = $1', [id]);
        if (currentAddr.rows.length === 0) {
            res.status(404).json({ error: 'Dirección no encontrada' });
            return;
        }
        const ownerId = Number(currentAddr.rows[0].user_id);
        if (isClient && ownerId !== Number(authUserId)) {
            res.status(403).json({ error: 'No autorizado para esta dirección' });
            return;
        }

        const { 
            alias, recipientName, street, exteriorNumber, interiorNumber,
            neighborhood, city, state, zipCode, phone, reference, isDefault 
        } = req.body;

        // Si es default, quitar el default a las demás del MISMO dueño.
        if (isDefault) {
            await pool.query(
                'UPDATE addresses SET is_default = FALSE WHERE user_id = $1',
                [ownerId]
            );
        }

        const result = await pool.query(
            `UPDATE addresses SET 
             alias = COALESCE($1, alias),
             recipient_name = COALESCE($2, recipient_name),
             street = COALESCE($3, street),
             exterior_number = COALESCE($4, exterior_number),
             interior_number = COALESCE($5, interior_number),
             neighborhood = COALESCE($6, neighborhood),
             city = COALESCE($7, city),
             state = COALESCE($8, state),
             zip_code = COALESCE($9, zip_code),
             phone = COALESCE($10, phone),
             reference = COALESCE($11, reference),
             is_default = COALESCE($12, is_default)
             WHERE id = $13 AND user_id = $14 RETURNING *`,
            [alias, recipientName, street, exteriorNumber, interiorNumber,
             neighborhood, city, state, zipCode, phone, reference, isDefault, id, ownerId]
        );

        if (result.rows.length === 0) {
            res.status(404).json({ error: 'Dirección no encontrada' });
            return;
        }

        res.json({
            message: 'Dirección actualizada',
            address: result.rows[0]
        });
    } catch (error) {
        console.error('Error al actualizar dirección:', error);
        res.status(500).json({ error: 'Error al actualizar dirección' });
    }
};

// ============ ELIMINAR DIRECCIÓN ============
export const deleteAddress = async (req: Request, res: Response): Promise<void> => {
    try {
        const { id } = req.params;
        const authReq = req as AuthRequest;
        const authUserId = authReq.user?.userId;
        const authRole = String(authReq.user?.role || '').toLowerCase();
        const isClient = ['client', 'customer', 'usuario', 'user', ''].includes(authRole);

        if (!authUserId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        // Antes de eliminar, reasignar/limpiar paquetes que dependen de esta
        // dirección para evitar referencias huérfanas que rompen otros módulos.
        await cascadeReassignPackagesBeforeDelete(String(id));

        // IDOR guard
        const result = isClient
            ? await pool.query('DELETE FROM addresses WHERE id = $1 AND user_id = $2 RETURNING *', [id, authUserId])
            : await pool.query('DELETE FROM addresses WHERE id = $1 RETURNING *', [id]);

        if (result.rows.length === 0) {
            res.status(404).json({ error: 'Dirección no encontrada' });
            return;
        }

        res.json({ message: 'Dirección eliminada' });
    } catch (error) {
        console.error('Error al eliminar dirección:', error);
        res.status(500).json({ error: 'Error al eliminar dirección' });
    }
};

// ============ ESTABLECER DIRECCIÓN POR DEFECTO ============
export const setDefaultAddress = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const authUserId = authReq.user?.userId;
        const authRole = String(authReq.user?.role || '').toLowerCase();
        const isClient = ['client', 'customer', 'usuario', 'user', ''].includes(authRole);

        if (!authUserId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        const { userId: bodyUserId, addressId } = req.body;
        if (!addressId) {
            res.status(400).json({ error: 'addressId requerido' });
            return;
        }
        // Cliente: solo puede setear default para sí mismo; staff: puede para cualquiera.
        const userId = isClient ? authUserId : (bodyUserId ?? authUserId);

        // Validar ownership real de la dirección.
        const ownCheck = await pool.query('SELECT user_id FROM addresses WHERE id = $1', [addressId]);
        if (ownCheck.rows.length === 0) {
            res.status(404).json({ error: 'Dirección no encontrada' });
            return;
        }
        if (Number(ownCheck.rows[0].user_id) !== Number(userId)) {
            res.status(403).json({ error: 'Dirección no pertenece al usuario' });
            return;
        }

        // Quitar default a todas
        await pool.query('UPDATE addresses SET is_default = FALSE WHERE user_id = $1', [userId]);
        // Poner default a la seleccionada (con guarda extra de user_id)
        await pool.query('UPDATE addresses SET is_default = TRUE WHERE id = $1 AND user_id = $2', [addressId, userId]);

        res.json({ message: 'Dirección predeterminada actualizada' });
    } catch (error) {
        console.error('Error al establecer dirección por defecto:', error);
        res.status(500).json({ error: 'Error al establecer dirección por defecto' });
    }
};

// ============ GUARDAR PREFERENCIAS DE ENVÍO ============
export const savePreferences = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const authUserId = authReq.user?.userId;
        const authRole = String(authReq.user?.role || '').toLowerCase();
        const isClient = ['client', 'customer', 'usuario', 'user', ''].includes(authRole);

        if (!authUserId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        const { userId: bodyUserId, transport, carrier } = req.body;
        // Cliente: forzado su propio userId. Staff: puede setear el de otro.
        const userId = isClient ? authUserId : (bodyUserId ?? authUserId);

        await pool.query(
            `UPDATE users SET default_transport = $1, default_carrier = $2 WHERE id = $3`,
            [transport, carrier, userId]
        );

        res.json({ message: 'Preferencias guardadas exitosamente' });
    } catch (error) {
        console.error('Error al guardar preferencias:', error);
        res.status(500).json({ error: 'Error al guardar preferencias' });
    }
};

// ============ OBTENER PREFERENCIAS E INSTRUCCIONES DEL CLIENTE ============
export const getClientInstructions = async (req: Request, res: Response): Promise<void> => {
    try {
        const { boxId } = req.params;
        const { serviceType } = req.query; // 'usa', 'air', 'maritime', etc.

        // Buscar usuario
        const userResult = await pool.query(`
            SELECT 
                u.id,
                u.full_name,
                u.email,
                u.box_id,
                u.default_transport,
                u.default_carrier
            FROM users u
            WHERE UPPER(u.box_id) = UPPER($1)
        `, [boxId]);

        if (userResult.rows.length === 0) {
            res.status(404).json({ 
                found: false,
                error: 'Cliente no encontrado con ese casillero' 
            });
            return;
        }

        const client = userResult.rows[0];

        // Buscar direcciones del cliente
        const addressResult = await pool.query(`
            SELECT id, alias, recipient_name, street, exterior_number, interior_number,
                   neighborhood, city, state, zip_code, phone, reference, is_default, 
                   default_for_service, carrier_config
            FROM addresses 
            WHERE user_id = $1 
            ORDER BY is_default DESC, id ASC
        `, [client.id]);

        const addresses = addressResult.rows;

        // Determinar la dirección a usar:
        // 1. Si hay serviceType, buscar dirección con ese servicio
        // 2. Si no, usar la dirección is_default = true
        let defaultAddress = null;
        const serviceTypeLower = (serviceType?.toString().toLowerCase()) || '';
        const isUSAService = serviceTypeLower === 'usa' || serviceTypeLower === 'pobox_usa';
        
        // Filtrar direcciones que tienen el servicio USA asignado
        const usaAssignedAddresses = addresses.filter((addr: any) => {
            if (!addr.default_for_service) return false;
            const services = addr.default_for_service.split(',').map((s: string) => s.trim().toLowerCase());
            return services.includes('usa') || services.includes('all');
        });
        
        if (serviceType) {
            // Buscar dirección predeterminada para el tipo de servicio
            defaultAddress = addresses.find((addr: any) => {
                if (!addr.default_for_service) return false;
                const services = addr.default_for_service.split(',').map((s: string) => s.trim().toLowerCase());
                return services.includes(serviceTypeLower) || services.includes('all');
            });
        }
        
        // Para servicio USA, NO hacer fallback a la default general si no hay dirección específica
        // Para otros servicios, sí hacer fallback
        if (!defaultAddress && !isUSAService) {
            defaultAddress = addresses.find((addr: any) => addr.is_default);
        }

        // hasInstructions = true si tiene dirección predeterminada para el servicio solicitado
        // Para USA: SOLO si tiene dirección con 'usa' asignado
        const hasInstructions = !!defaultAddress;

        // ============ OBTENER INFO DE TARIFAS Y TIPO DE CAMBIO PARA PO BOX USA ============
        let poboxRatesInfo = null;
        
        if (isUSAService) {
            try {
                // Obtener tipo de cambio actual para PO Box USA
                const exchangeRateResult = await pool.query(
                    "SELECT tipo_cambio_final, ultimo_tc_api, sobreprecio, ultima_actualizacion FROM exchange_rate_config WHERE servicio = 'pobox_usa' AND estado = TRUE"
                );
                
                // Obtener tarifas de volumen activas
                const tarifasResult = await pool.query(
                    'SELECT nivel, cbm_min, cbm_max, costo, tipo_cobro, moneda FROM pobox_tarifas_volumen WHERE estado = TRUE ORDER BY nivel ASC'
                );
                
                // Obtener tarifas extras activas
                const extrasResult = await pool.query(
                    'SELECT nombre_servicio, descripcion, costo, moneda FROM pobox_tarifas_extras WHERE estado = TRUE'
                );
                
                const exchangeConfig = exchangeRateResult.rows[0];
                
                poboxRatesInfo = {
                    tipoCambio: {
                        valor: parseFloat(exchangeConfig?.tipo_cambio_final) || 17.50,
                        apiRate: parseFloat(exchangeConfig?.ultimo_tc_api) || null,
                        sobreprecio: parseFloat(exchangeConfig?.sobreprecio) || 0,
                        ultimaActualizacion: exchangeConfig?.ultima_actualizacion || null
                    },
                    tarifasVolumen: tarifasResult.rows.map((t: any) => ({
                        nivel: t.nivel,
                        cbmMin: parseFloat(t.cbm_min),
                        cbmMax: t.cbm_max ? parseFloat(t.cbm_max) : null,
                        costoUsd: parseFloat(t.costo),
                        tipoCobro: t.tipo_cobro,
                        descripcion: t.cbm_max 
                            ? `${t.cbm_min} - ${t.cbm_max} m³ = $${t.costo} USD ${t.tipo_cobro === 'fijo' ? '(fijo)' : '(por m³)'}`
                            : `${t.cbm_min}+ m³ = $${t.costo} USD por m³`
                    })),
                    tarifasExtras: extrasResult.rows.map((e: any) => ({
                        servicio: e.nombre_servicio,
                        descripcion: e.descripcion,
                        costoMxn: parseFloat(e.costo)
                    })),
                    formula: {
                        cbm: 'CBM = (Largo × Alto × Ancho) / 1,000,000',
                        cbmMinimo: 0.010,
                        nota: 'Mínimo cobrable: 0.010 m³'
                    }
                };
            } catch (ratesError) {
                console.error('Error obteniendo tarifas PO Box:', ratesError);
                // No fallar si no hay tarifas, solo no incluirlas
            }
        }

        res.json({
            found: true,
            hasInstructions,
            client: {
                id: client.id,
                name: client.full_name,
                email: client.email,
                boxId: client.box_id
            },
            preferences: {
                transport: client.default_transport || null,
                // Usar carrier de la dirección predeterminada si existe, sino del usuario
                carrier: defaultAddress?.carrier_config?.[serviceTypeLower] || 
                         defaultAddress?.carrier_config?.usa || 
                         client.default_carrier || null
            },
            addresses: addresses.map((a: any) => ({
                id: a.id,
                alias: a.alias,
                recipientName: a.recipient_name,
                city: a.city,
                isDefault: a.is_default,
                defaultForService: a.default_for_service
            })),
            // Conteo de direcciones asignadas al servicio USA
            usaAssignedAddressCount: usaAssignedAddresses.length,
            totalAddressCount: addresses.length,
            defaultAddress: defaultAddress ? {
                id: defaultAddress.id,
                alias: defaultAddress.alias,
                recipientName: defaultAddress.recipient_name,
                street: defaultAddress.street,
                exteriorNumber: defaultAddress.exterior_number,
                interiorNumber: defaultAddress.interior_number,
                neighborhood: defaultAddress.neighborhood,
                city: defaultAddress.city,
                state: defaultAddress.state,
                zipCode: defaultAddress.zip_code,
                phone: defaultAddress.phone,
                reference: defaultAddress.reference,
                defaultForService: defaultAddress.default_for_service,
                formatted: `${defaultAddress.street} ${defaultAddress.exterior_number || ''}${defaultAddress.interior_number ? ' Int. ' + defaultAddress.interior_number : ''}, ${defaultAddress.neighborhood || ''}, ${defaultAddress.city}, ${defaultAddress.state} ${defaultAddress.zip_code}`
            } : null,
            // Incluir info de tarifas PO Box si aplica
            poboxRatesInfo
        });
    } catch (error) {
        console.error('Error al obtener instrucciones del cliente:', error);
        res.status(500).json({ error: 'Error al obtener instrucciones del cliente' });
    }
};

// ============ OBTENER MIS DIRECCIONES (para app móvil con token) ============
export const getMyAddresses = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        const result = await pool.query(
            // is_ocurre viaja con la dirección: sin él, la pantalla no sabe que
            // el cliente YA aceptó la entrega en sucursal cuando la dio de alta,
            // y se lo vuelve a preguntar al asignar instrucciones (tarea 683).
            `SELECT id, alias, recipient_name as contact_name, street, exterior_number, interior_number,
                    neighborhood as colony, city, state, zip_code, phone, reference, reception_hours,
                    is_default, default_for_service, carrier_config, is_ocurre,
                    ocurre_branch_code, ocurre_branch_zip, created_at
             FROM addresses
             WHERE user_id = $1 AND (internal_only IS NULL OR internal_only = FALSE)
             ORDER BY is_default DESC, created_at DESC`,
            [userId]
        );

        res.json({ addresses: result.rows });
    } catch (error) {
        console.error('Error al obtener mis direcciones:', error);
        res.status(500).json({ error: 'Error al obtener direcciones' });
    }
};

// ============ CREAR MI DIRECCIÓN (para app móvil con token) ============
export const createMyAddress = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        const {
            alias, contact_name, street, exterior_number, interior_number,
            colony, city, state, zip_code, country, phone, reference, reception_hours, is_ocurre,
            ocurre_branch_code, ocurre_branch_zip
        } = req.body;

        if (!contact_name || !street || !exterior_number || !colony || !city || !state || !zip_code) {
            res.status(400).json({ error: 'Campos requeridos incompletos' });
            return;
        }

        // Verificar si es la primera dirección
        const countResult = await pool.query(
            'SELECT COUNT(*) FROM addresses WHERE user_id = $1',
            [userId]
        );
        const isFirst = parseInt(countResult.rows[0].count) === 0;

        const { default_for_service } = req.body;

        // Si asigna como default para un servicio, quitar ese default de otras direcciones
        if (default_for_service) {
            await pool.query(
                `UPDATE addresses SET default_for_service = NULL 
                 WHERE user_id = $1 AND default_for_service = $2`,
                [userId, default_for_service]
            );
        }

        // Validar longitudes con el MOTIVO REAL antes de insertar.
        const lengthError = validateAddressLengths({ alias, contact_name, street, exterior_number, interior_number, colony, city, state, zip_code, phone });
        if (lengthError) { res.status(400).json({ error: lengthError }); return; }

        const result = await pool.query(
            `INSERT INTO addresses
             (user_id, alias, recipient_name, street, exterior_number, interior_number,
              neighborhood, city, state, zip_code, phone, reference, reception_hours, is_default, default_for_service, is_ocurre,
              ocurre_branch_code, ocurre_branch_zip)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
             RETURNING *`,
            [userId, alias || 'Principal', contact_name, street, exterior_number, interior_number || null,
             colony, city, state, zip_code, phone || null, reference || null, reception_hours || null, isFirst, default_for_service || null,
             // Si el cliente escribió "ocurre" en la dirección, el interruptor se
             // enciende solo: nadie lo prendía y la guía salía a domicilio.
             is_ocurre === true || pideOcurre(reference, street),
             limpiarSucursal(ocurre_branch_code, ocurre_branch_zip).code,
             limpiarSucursal(ocurre_branch_code, ocurre_branch_zip).zip]
        );

        await pool.query('UPDATE users SET has_address = TRUE WHERE id = $1', [userId]);

        res.status(201).json({
            message: 'Dirección creada',
            address: result.rows[0]
        });
    } catch (error: any) {
        console.error('Error al crear dirección:', error);
        res.status(addressErrorStatus(error)).json({ error: addressErrorMessage(error) });
    }
};

// ============ ACTUALIZAR MI DIRECCIÓN (para app móvil con token) ============
export const updateMyAddress = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;
        const addressId = req.params.id;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        const {
            alias, contact_name, street, exterior_number, interior_number,
            colony, city, state, zip_code, phone, reference, reception_hours, default_for_service, is_ocurre,
            ocurre_branch_code, ocurre_branch_zip
        } = req.body;

        // 🔒 Esta direccion ya viaja en una etiqueta impresa.
        //
        // Es la puerta silenciosa: no se toca el envio, se le cambia el piso
        // debajo. La guia ya salio con el domicilio viejo y el cliente ve el
        // nuevo en su app, asi que da por hecho que se corrigio (TKT-2026-3600,
        // tarea 1030). Solo se frena lo que mueve la caja: el telefono, la
        // referencia, el horario y el alias se siguen pudiendo corregir.
        if (noPuedeCambiarTrasEtiqueta((authReq.user as any)?.role)) {
            const actual = await pool.query(
                `SELECT street, exterior_number, neighborhood, city, state, zip_code
                   FROM addresses WHERE id = $1 AND user_id = $2`,
                [addressId, userId]
            ).catch(() => ({ rows: [] as any[] }));
            const antes = actual.rows[0];
            if (antes) {
                const entrantes: Record<string, any> = {
                    street, exterior_number, colony, city, state, zip_code,
                };
                const cambia = CAMPOS_DE_DESTINO.filter(c => {
                    const v = entrantes[c.body];
                    if (v === undefined || v === null) return false;
                    return String(v).trim() !== String(antes[c.col] ?? '').trim();
                });
                if (cambia.length > 0) {
                    const envios = await enviosEtiquetadosConEstaDireccion(Number(addressId), Number(userId));
                    if (envios.length > 0) {
                        const lista = envios.slice(0, 3).map(e => e.guia).filter(Boolean).join(', ');
                        res.status(409).json({
                            error: `No se puede cambiar ${cambia.map(c => c.label).join(', ')} de esta direccion: `
                                 + `${envios.length === 1 ? 'una guia ya salio' : `${envios.length} guias ya salieron`} con ella`
                                 + `${lista ? ` (${lista})` : ''}. ${LEYENDA_TICKET}`,
                            etiquetaImpresa: true,
                            guias: envios.map(e => e.guia),
                        });
                        return;
                    }
                }
            }
        }

        // Si asigna como default para un servicio, quitar ese default de otras direcciones
        if (default_for_service) {
            await pool.query(
                `UPDATE addresses SET default_for_service = NULL
                 WHERE user_id = $1 AND default_for_service = $2 AND id != $3`,
                [userId, default_for_service, addressId]
            );
        }

        const result = await pool.query(
            `UPDATE addresses
             SET alias = COALESCE($1, alias),
                 recipient_name = COALESCE($2, recipient_name),
                 street = COALESCE($3, street),
                 exterior_number = COALESCE($4, exterior_number),
                 interior_number = COALESCE($5, interior_number),
                 neighborhood = COALESCE($6, neighborhood),
                 city = COALESCE($7, city),
                 state = COALESCE($8, state),
                 zip_code = COALESCE($9, zip_code),
                 phone = COALESCE($10, phone),
                 reference = COALESCE($11, reference),
                 reception_hours = COALESCE($12, reception_hours),
                 default_for_service = $13,
                 is_ocurre = COALESCE($16, is_ocurre),
                 ocurre_branch_code = COALESCE($17, ocurre_branch_code),
                 ocurre_branch_zip = COALESCE($18, ocurre_branch_zip)
             WHERE id = $14 AND user_id = $15
             RETURNING *`,
            [alias, contact_name, street, exterior_number, interior_number, colony, city, state, zip_code,
             phone, reference, reception_hours, default_for_service, addressId, userId,
             // Mismo criterio al editar: si el texto lo pide, se enciende. Un
             // false explícito del usuario sí manda y no se le contradice.
             typeof is_ocurre === 'boolean' ? is_ocurre : (pideOcurre(reference, street) ? true : null),
             limpiarSucursal(ocurre_branch_code, ocurre_branch_zip).code,
             limpiarSucursal(ocurre_branch_code, ocurre_branch_zip).zip]
        );

        if (result.rows.length === 0) {
            res.status(404).json({ error: 'Dirección no encontrada' });
            return;
        }

        res.json({ 
            message: 'Dirección actualizada',
            address: result.rows[0]
        });
    } catch (error) {
        console.error('Error al actualizar dirección:', error);
        res.status(500).json({ error: 'Error al actualizar dirección' });
    }
};

// ============ ELIMINAR MI DIRECCIÓN (para app móvil con token) ============
export const deleteMyAddress = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;
        const addressId = req.params.id;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        // Reasignar paquetes asociados ANTES de borrar (evita huérfanos).
        await cascadeReassignPackagesBeforeDelete(String(addressId));

        await pool.query(
            'DELETE FROM addresses WHERE id = $1 AND user_id = $2',
            [addressId, userId]
        );

        // Verificar si aún tiene direcciones
        const countResult = await pool.query(
            'SELECT COUNT(*) FROM addresses WHERE user_id = $1',
            [userId]
        );
        if (parseInt(countResult.rows[0].count) === 0) {
            await pool.query('UPDATE users SET has_address = FALSE WHERE id = $1', [userId]);
        }

        res.json({ message: 'Dirección eliminada' });
    } catch (error) {
        console.error('Error al eliminar dirección:', error);
        res.status(500).json({ error: 'Error al eliminar dirección' });
    }
};

// ============ ESTABLECER MI DIRECCIÓN PREDETERMINADA ============
export const setMyDefaultAddress = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;
        const addressId = req.params.id;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        await pool.query('UPDATE addresses SET is_default = FALSE WHERE user_id = $1', [userId]);
        await pool.query('UPDATE addresses SET is_default = TRUE WHERE id = $1 AND user_id = $2', [addressId, userId]);

        res.json({ message: 'Dirección predeterminada actualizada' });
    } catch (error) {
        console.error('Error:', error);
        res.status(500).json({ error: 'Error al actualizar' });
    }
};

// ============ ESTABLECER DIRECCIÓN PREDETERMINADA POR SERVICIO ============
export const setMyDefaultForService = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;
        const addressId = req.params.id;
        const { services, carrier_config } = req.body; // services: Array ['maritime', 'air', 'usa'], carrier_config: { usa: 'entregax_local', ... }

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        // services puede ser un array de servicios o null/vacío para quitar todos
        const serviceList = Array.isArray(services) ? services : [];
        
        if (serviceList.length === 0) {
            // Quitar todos los servicios de esta dirección
            await pool.query(
                'UPDATE addresses SET default_for_service = NULL WHERE id = $1 AND user_id = $2',
                [addressId, userId]
            );
        } else {
            // Para cada servicio, quitarlo de otras direcciones del usuario
            for (const svc of serviceList) {
                // Obtener direcciones que tienen este servicio
                const addressesWithService = await pool.query(
                    `SELECT id, default_for_service FROM addresses 
                     WHERE user_id = $1 AND id != $2 
                     AND default_for_service IS NOT NULL`,
                    [userId, addressId]
                );
                
                for (const addr of addressesWithService.rows) {
                    if (addr.default_for_service) {
                        const currentServices = addr.default_for_service.split(',').filter((s: string) => s.trim());
                        const updatedServices = currentServices.filter((s: string) => s !== svc);
                        const newValue = updatedServices.length > 0 ? updatedServices.join(',') : null;
                        await pool.query(
                            'UPDATE addresses SET default_for_service = $1 WHERE id = $2',
                            [newValue, addr.id]
                        );
                    }
                }
            }
            
            // Guardar los servicios seleccionados en esta dirección (como string separado por comas)
            const serviceString = serviceList.join(',');
            
            // Guardar también la configuración de paquetería si se proporciona
            if (carrier_config && typeof carrier_config === 'object') {
                await pool.query(
                    'UPDATE addresses SET default_for_service = $1, carrier_config = $2 WHERE id = $3 AND user_id = $4',
                    [serviceString, JSON.stringify(carrier_config), addressId, userId]
                );
            } else {
                await pool.query(
                    'UPDATE addresses SET default_for_service = $1 WHERE id = $2 AND user_id = $3',
                    [serviceString, addressId, userId]
                );
            }
            
            // Si incluye 'all', también marcar como is_default
            if (serviceList.includes('all')) {
                await pool.query('UPDATE addresses SET is_default = FALSE WHERE user_id = $1', [userId]);
                await pool.query('UPDATE addresses SET is_default = TRUE WHERE id = $1', [addressId]);
            }
        }

        res.json({ message: 'Servicios predeterminados actualizados correctamente' });
    } catch (error) {
        console.error('Error:', error);
        res.status(500).json({ error: 'Error al actualizar' });
    }
};

// ============ OBTENER DIRECCIÓN PREDETERMINADA POR SERVICIO ============
export const getDefaultAddressForService = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;
        const { service } = req.params; // 'maritime', 'air', 'usa'

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        // Buscar: primero específica del servicio, luego 'all', luego is_default
        let result = await pool.query(
            `SELECT * FROM addresses WHERE user_id = $1 AND default_for_service = $2 LIMIT 1`,
            [userId, service]
        );

        if (result.rows.length === 0) {
            result = await pool.query(
                `SELECT * FROM addresses WHERE user_id = $1 AND default_for_service = 'all' LIMIT 1`,
                [userId]
            );
        }

        if (result.rows.length === 0) {
            result = await pool.query(
                `SELECT * FROM addresses WHERE user_id = $1 AND is_default = TRUE LIMIT 1`,
                [userId]
            );
        }

        if (result.rows.length === 0) {
            res.json({ address: null });
            return;
        }

        res.json({ address: result.rows[0] });
    } catch (error) {
        console.error('Error:', error);
        res.status(500).json({ error: 'Error al obtener dirección' });
    }
};

// ============ OBTENER MIS MÉTODOS DE PAGO ============
export const getMyPaymentMethods = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        const result = await pool.query(
            `SELECT id, type, alias, last_four, card_brand, paypal_email, 
                    bank_name, clabe, is_default, created_at
             FROM payment_methods 
             WHERE user_id = $1 
             ORDER BY is_default DESC, created_at DESC`,
            [userId]
        );

        res.json({ paymentMethods: result.rows });
    } catch (error) {
        console.error('Error al obtener métodos de pago:', error);
        res.status(500).json({ error: 'Error al obtener métodos de pago' });
    }
};

// ============ CREAR MÉTODO DE PAGO ============
export const createPaymentMethod = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        const { type, alias, last_four, card_brand, holder_name, paypal_email, bank_name, clabe, beneficiary } = req.body;

        if (!type) {
            res.status(400).json({ error: 'Tipo de método de pago requerido' });
            return;
        }

        // Verificar si es el primero
        const countResult = await pool.query(
            'SELECT COUNT(*) FROM payment_methods WHERE user_id = $1',
            [userId]
        );
        const isFirst = parseInt(countResult.rows[0].count) === 0;

        const result = await pool.query(
            `INSERT INTO payment_methods 
             (user_id, type, alias, last_four, card_brand, holder_name, 
              paypal_email, bank_name, clabe, beneficiary, is_default)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
             RETURNING id, type, alias, last_four, card_brand, paypal_email, bank_name, clabe, is_default`,
            [userId, type, alias, last_four || null, card_brand || null, holder_name || null,
             paypal_email || null, bank_name || null, clabe || null, beneficiary || null, isFirst]
        );

        res.status(201).json({ 
            message: 'Método de pago guardado',
            paymentMethod: result.rows[0]
        });
    } catch (error) {
        console.error('Error al crear método de pago:', error);
        res.status(500).json({ error: 'Error al guardar método de pago' });
    }
};

// ============ ELIMINAR MÉTODO DE PAGO ============
export const deletePaymentMethod = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;
        const pmId = req.params.id;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        await pool.query(
            'DELETE FROM payment_methods WHERE id = $1 AND user_id = $2',
            [pmId, userId]
        );

        res.json({ message: 'Método de pago eliminado' });
    } catch (error) {
        console.error('Error al eliminar método de pago:', error);
        res.status(500).json({ error: 'Error al eliminar' });
    }
};

// ============ ADVISOR: OBTENER DIRECCIONES DE UN CLIENTE ============
export const getAdvisorClientAddresses = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        if (!authReq.user?.userId) { res.status(401).json({ error: 'No autenticado' }); return; }
        const clientId = Number(req.params.clientId);
        if (!clientId) { res.status(400).json({ error: 'clientId inválido' }); return; }
        const result = await pool.query(
            `SELECT id, alias, recipient_name, street, exterior_number, interior_number,
                    neighborhood AS colony, city, state, zip_code, phone, reference, reception_hours,
                    is_default, default_for_service, carrier_config, created_by_advisor_id,
                    is_ocurre
               FROM addresses
              WHERE user_id = $1
                -- Ocultar direcciones internas "EntregaX Sync" (auto-creadas por el
                -- sync); no son direcciones reales del cliente y no deben elegirse.
                AND (internal_only IS NULL OR internal_only = FALSE)
              ORDER BY is_default DESC, created_at DESC`,
            [clientId]
        );
        res.json(result.rows);
    } catch (error) {
        console.error('Error getAdvisorClientAddresses:', error);
        res.status(500).json({ error: 'Error al obtener direcciones' });
    }
};

// ============ ADVISOR: ACTUALIZAR SERVICIOS/PAQUETERÍA DE UNA DIRECCIÓN DE CLIENTE ============
export const setAdvisorClientDefaultForService = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        if (!authReq.user?.userId) { res.status(401).json({ error: 'No autenticado' }); return; }
        const clientId = Number(req.params.clientId);
        const addressId = req.params.addressId;
        const { services, carrier_config } = req.body;
        if (!clientId) { res.status(400).json({ error: 'clientId inválido' }); return; }

        const serviceList = Array.isArray(services) ? services : [];

        if (serviceList.length === 0) {
            await pool.query(
                'UPDATE addresses SET default_for_service = NULL WHERE id = $1 AND user_id = $2',
                [addressId, clientId]
            );
        } else {
            for (const svc of serviceList) {
                const others = await pool.query(
                    `SELECT id, default_for_service FROM addresses WHERE user_id = $1 AND id != $2 AND default_for_service IS NOT NULL`,
                    [clientId, addressId]
                );
                for (const addr of others.rows) {
                    const current = addr.default_for_service.split(',').filter((s: string) => s.trim());
                    const updated = current.filter((s: string) => s !== svc);
                    await pool.query(
                        'UPDATE addresses SET default_for_service = $1 WHERE id = $2',
                        [updated.length > 0 ? updated.join(',') : null, addr.id]
                    );
                }
            }
            const serviceString = serviceList.join(',');
            if (carrier_config && typeof carrier_config === 'object') {
                await pool.query(
                    'UPDATE addresses SET default_for_service = $1, carrier_config = $2 WHERE id = $3 AND user_id = $4',
                    [serviceString, JSON.stringify(carrier_config), addressId, clientId]
                );
            } else {
                await pool.query(
                    'UPDATE addresses SET default_for_service = $1 WHERE id = $2 AND user_id = $3',
                    [serviceString, addressId, clientId]
                );
            }
        }
        res.json({ message: 'Actualizado correctamente' });
    } catch (error) {
        console.error('Error setAdvisorClientDefaultForService:', error);
        res.status(500).json({ error: 'Error al actualizar' });
    }
};

// ============ CREAR DIRECCIÓN PARA CLIENTE (ASESOR) ============
export const createAdvisorClientAddress = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const advisorId = authReq.user?.userId;
        if (!advisorId) { res.status(401).json({ error: 'No autenticado' }); return; }

        const clientId = parseInt(String(req.params.clientId));
        const clientCheck = await pool.query(
            `SELECT id FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2) AND role = 'client'`,
            [clientId, advisorId]
        );
        if (clientCheck.rows.length === 0) { res.status(403).json({ error: 'Cliente no encontrado' }); return; }

        const { alias, recipientName, street, exteriorNumber, interiorNumber, neighborhood, city, state, zipCode, isDefault, phone, reference, receptionHours, notes, isOcurre, is_ocurre,
                ocurreBranchCode, ocurre_branch_code, ocurreBranchZip, ocurre_branch_zip } = req.body;
        // La sucursal pedida: web manda camelCase y la app snake_case, igual que
        // el resto de los campos de aqui.
        const sucursal = limpiarSucursal(ocurreBranchCode ?? ocurre_branch_code, ocurreBranchZip ?? ocurre_branch_zip);
        // Ocurre (recolección en sucursal). El alta del ASESOR no lo aceptaba, así
        // que toda dirección que él capturaba nacía como entrega a domicilio: al
        // generar la guía, paqueteExpressController sustituye calle/colonia/ciudad
        // por las de la sucursal solo cuando is_ocurre es true. Se admiten las dos
        // formas del campo porque web manda camelCase y la app snake_case.
        const ocurre = (isOcurre === true || is_ocurre === true || pideOcurre(reference, street));
        if (!street || !city || !state || !zipCode) {
            res.status(400).json({ error: 'Faltan campos requeridos: street, city, state, zipCode' }); return;
        }
        // Validar longitudes con el MOTIVO REAL (qué campo y por qué), en vez de
        // un 500 genérico o un truncado silencioso.
        const lengthError = validateAddressLengths({ alias, recipientName, street, exteriorNumber, interiorNumber, neighborhood, city, state, zipCode, phone });
        if (lengthError) { res.status(400).json({ error: lengthError }); return; }

        if (isDefault) {
            await pool.query(`UPDATE addresses SET is_default = FALSE WHERE user_id = $1`, [clientId]);
        }
        const result = await pool.query(
            `INSERT INTO addresses (user_id, alias, recipient_name, street, exterior_number, interior_number, neighborhood, city, state, zip_code, is_default, phone, reference, reception_hours, created_by_advisor_id, is_ocurre, ocurre_branch_code, ocurre_branch_zip)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING *`,
            [clientId, alias || 'Dirección', recipientName, street, exteriorNumber, interiorNumber, neighborhood, city, state, zipCode, isDefault || false, phone || null, notes || reference || null, receptionHours || null, advisorId, ocurre, sucursal.code, sucursal.zip]
        );
        res.status(201).json({ message: 'Dirección creada exitosamente', address: result.rows[0] });
    } catch (error: any) {
        console.error('Error createAdvisorClientAddress:', error);
        res.status(addressErrorStatus(error)).json({ error: addressErrorMessage(error) });
    }
};

// ============ ADVISOR: EDITAR DIRECCIÓN DE CLIENTE ============
// El asesor no tenía forma de corregir una dirección ya guardada: solo podía
// crear o borrar. Edita las direcciones de su cliente salvo las creadas por OTRO
// asesor (mismo candado que el borrado; las de cliente nacen con NULL y sí se
// pueden corregir).
export const updateAdvisorClientAddress = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const advisorId = authReq.user?.userId;
        if (!advisorId) { res.status(401).json({ error: 'No autenticado' }); return; }

        const clientId = parseInt(String(req.params.clientId));
        const addressId = parseInt(String(req.params.addressId));

        const clientCheck = await pool.query(
            `SELECT id FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2) AND role = 'client'`,
            [clientId, advisorId]
        );
        if (clientCheck.rows.length === 0) { res.status(403).json({ error: 'Cliente no encontrado' }); return; }

        const addrCheck = await pool.query(
            `SELECT id, created_by_advisor_id, is_ocurre, ocurre_branch_code, ocurre_branch_zip FROM addresses WHERE id = $1 AND user_id = $2`,
            [addressId, clientId]
        );
        if (addrCheck.rows.length === 0) { res.status(404).json({ error: 'Dirección no encontrada' }); return; }
        const createdBy = addrCheck.rows[0].created_by_advisor_id;
        if (createdBy !== null && Number(createdBy) !== Number(advisorId)) {
            res.status(403).json({ error: 'Solo puedes editar direcciones que hayas creado tú' });
            return;
        }

        const { alias, recipientName, street, exteriorNumber, interiorNumber, neighborhood, city, state, zipCode, isDefault, phone, reference, receptionHours, notes, isOcurre, is_ocurre,
                ocurreBranchCode, ocurre_branch_code, ocurreBranchZip, ocurre_branch_zip } = req.body;
        if (!street || !city || !state || !zipCode) {
            res.status(400).json({ error: 'Faltan campos requeridos: street, city, state, zipCode' }); return;
        }
        const lengthError = validateAddressLengths({ alias, recipientName, street, exteriorNumber, interiorNumber, neighborhood, city, state, zipCode, phone });
        if (lengthError) { res.status(400).json({ error: lengthError }); return; }

        // Ocurre: si el request no trae ninguna señal de ocurre, se PRESERVA lo que
        // ya tenía la dirección (una edición de calle/colonia no debe convertir a
        // domicilio una dirección de ocurre, ni al revés).
        const ocurreProvided = (isOcurre !== undefined || is_ocurre !== undefined
            || ocurreBranchCode !== undefined || ocurre_branch_code !== undefined);
        let finalOcurre: boolean;
        let finalBranchCode: string | null;
        let finalBranchZip: string | null;
        if (ocurreProvided) {
            const sucursal = limpiarSucursal(ocurreBranchCode ?? ocurre_branch_code, ocurreBranchZip ?? ocurre_branch_zip);
            finalOcurre = (isOcurre === true || is_ocurre === true || pideOcurre(reference, street));
            finalBranchCode = sucursal.code;
            finalBranchZip = sucursal.zip;
        } else {
            finalOcurre = addrCheck.rows[0].is_ocurre;
            finalBranchCode = addrCheck.rows[0].ocurre_branch_code;
            finalBranchZip = addrCheck.rows[0].ocurre_branch_zip;
        }

        if (isDefault) {
            await pool.query(`UPDATE addresses SET is_default = FALSE WHERE user_id = $1`, [clientId]);
        }
        const result = await pool.query(
            `UPDATE addresses SET
                alias = $3, recipient_name = $4, street = $5, exterior_number = $6, interior_number = $7,
                neighborhood = $8, city = $9, state = $10, zip_code = $11, is_default = $12, phone = $13,
                reference = $14, reception_hours = $15, is_ocurre = $16, ocurre_branch_code = $17, ocurre_branch_zip = $18
             WHERE id = $1 AND user_id = $2 RETURNING *`,
            [addressId, clientId, alias || 'Dirección', recipientName, street, exteriorNumber, interiorNumber, neighborhood, city, state, zipCode, isDefault || false, phone || null, notes || reference || null, receptionHours || null, finalOcurre, finalBranchCode, finalBranchZip]
        );
        res.json({ message: 'Dirección actualizada', address: result.rows[0] });
    } catch (error: any) {
        console.error('Error updateAdvisorClientAddress:', error);
        res.status(addressErrorStatus(error)).json({ error: addressErrorMessage(error) });
    }
};

// ============ ESTABLECER MÉTODO DE PAGO PREDETERMINADO ============
export const setDefaultPaymentMethod = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;
        const pmId = req.params.id;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        await pool.query('UPDATE payment_methods SET is_default = FALSE WHERE user_id = $1', [userId]);
        await pool.query('UPDATE payment_methods SET is_default = TRUE WHERE id = $1 AND user_id = $2', [pmId, userId]);

        res.json({ message: 'Método de pago predeterminado actualizado' });
    } catch (error) {
        console.error('Error:', error);
        res.status(500).json({ error: 'Error al actualizar' });
    }
};

// ============ ADVISOR: ELIMINAR DIRECCIÓN DE CLIENTE (solo si la creó el asesor) ============
export const deleteAdvisorClientAddress = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const advisorId = authReq.user?.userId;
        if (!advisorId) { res.status(401).json({ error: 'No autenticado' }); return; }

        const clientId = parseInt(String(req.params.clientId));
        const addressId = parseInt(String(req.params.addressId));

        // Verify client belongs to this advisor
        const clientCheck = await pool.query(
            `SELECT id FROM users WHERE id = $1 AND (advisor_id = $2 OR referred_by_id = $2) AND role = 'client'`,
            [clientId, advisorId]
        );
        if (clientCheck.rows.length === 0) {
            res.status(403).json({ error: 'Cliente no encontrado' });
            return;
        }

        // Verify address belongs to client AND was created by this advisor
        const addrCheck = await pool.query(
            `SELECT id, created_by_advisor_id FROM addresses WHERE id = $1 AND user_id = $2`,
            [addressId, clientId]
        );
        if (addrCheck.rows.length === 0) {
            res.status(404).json({ error: 'Dirección no encontrada' });
            return;
        }
        const createdBy = addrCheck.rows[0].created_by_advisor_id;
        // Allow if advisor created it, OR if legacy (NULL = before tracking was added)
        // Client-created addresses going forward will also have NULL, but new ones are
        // protected by the advisor endpoint being the only path that sets created_by_advisor_id.
        // Legacy NULLs (pre-migration) are deletable as a pragmatic fallback.
        if (createdBy !== null && Number(createdBy) !== Number(advisorId)) {
            res.status(403).json({ error: 'Solo puedes eliminar direcciones que hayas creado tú' });
            return;
        }

        // Reasignar paquetes asociados ANTES de borrar (evita huérfanos).
        await cascadeReassignPackagesBeforeDelete(String(addressId));

        await pool.query('DELETE FROM addresses WHERE id = $1', [addressId]);
        res.json({ message: 'Dirección eliminada' });
    } catch (error) {
        console.error('Error deleteAdvisorClientAddress:', error);
        res.status(500).json({ error: 'Error al eliminar dirección' });
    }
};
