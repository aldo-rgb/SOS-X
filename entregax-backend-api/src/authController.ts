import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { pool } from './db'; // Conexión real a PostgreSQL
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { generateReferralCode } from './commissionController';
import { sendPasswordResetEmail } from './emailService';
import { sendWelcomeWhatsapp } from './whatsappService';
import { persistAvatarBase64ToS3 } from './s3Service';

// Función para generar un ID de Casillero único consecutivo (Ej. S4000, S4001, S4002...)
// Exportada para uso en otros controllers (commissionController, crmController, socialAuthController)
export const generateBoxId = async (): Promise<string> => {
    // Crear la secuencia si no existe (idempotente)
    await pool.query(`
        CREATE SEQUENCE IF NOT EXISTS box_id_seq
            START WITH 3361
            INCREMENT BY 1
            NO MAXVALUE
            NO CYCLE
    `);

    // Obtener el siguiente valor y verificar que no esté ocupado.
    // Si está ocupado (ej. bloque S4000–S4040), avanza al siguiente automáticamente.
    for (let i = 0; i < 2000; i++) {
        const { rows } = await pool.query("SELECT nextval('box_id_seq') AS num");
        const candidate = `S${rows[0].num}`;
        const taken = await pool.query(
            'SELECT 1 FROM users WHERE box_id = $1 LIMIT 1',
            [candidate]
        );
        if (taken.rows.length === 0) return candidate;
    }

    throw new Error('No se pudo generar un box_id disponible tras 2000 intentos');
};

// Generar token JWT
const generateToken = (userId: number, email: string, role: string): string => {
    const secret = process.env.JWT_SECRET || 'fallback_secret';
    return jwt.sign(
        { userId, email, role },
        secret,
        { expiresIn: '7d' }
    );
};

// Contraseña por defecto para nuevos clientes
const DEFAULT_PASSWORD = 'Entregax123';

// ============ REGISTRO CON CONTRASEÑA ENCRIPTADA ============
export const registerUser = async (req: Request, res: Response): Promise<void> => {
    try {
        const { fullName, email, password, phone, isAdminCreated, referralCodeInput, existingBoxId } = req.body;

        // Si es creado por admin, usa contraseña por defecto y requiere cambio
        const useDefaultPassword = isAdminCreated === true;
        const actualPassword = useDefaultPassword ? DEFAULT_PASSWORD : password;
        const mustChangePassword = useDefaultPassword;

        // Validaciones básicas
        if (!fullName || !email) {
            res.status(400).json({ error: 'Nombre y email son requeridos' });
            return;
        }

        // Si no es creado por admin, requiere contraseña
        if (!useDefaultPassword && !password) {
            res.status(400).json({ error: 'La contraseña es requerida' });
            return;
        }

        // Teléfono obligatorio si es creado por admin
        if (useDefaultPassword && !phone) {
            res.status(400).json({ error: 'El número de WhatsApp es obligatorio' });
            return;
        }

        // Normalizar email (minúsculas + trim) para comparación consistente
        const normalizedEmail = String(email).toLowerCase().trim();

        // 1. Verificar si el usuario ya existe en PostgreSQL (case-insensitive)
        const userCheck = await pool.query(
            'SELECT id, box_id FROM users WHERE LOWER(email) = $1',
            [normalizedEmail]
        );

        if (userCheck.rows.length > 0) {
            res.status(409).json({
                error: 'Este correo ya está registrado. Inicia sesión o recupera tu contraseña.',
                errorCode: 'USER_EXISTS'
            });
            return;
        }

        // 1.1 Verificar si el correo existe en legacy_clients (cliente anterior sin activar)
        // Si existe y NO fue reclamado, devolvemos datos para redirigir al flujo de
        // "Activar cuenta existente".
        const legacyEmailCheck = await pool.query(
            `SELECT box_id, full_name, is_claimed, claimed_by_user_id
             FROM legacy_clients
             WHERE LOWER(email) = $1
             ORDER BY is_claimed ASC, registration_date DESC NULLS LAST
             LIMIT 1`,
            [normalizedEmail]
        );

        if (legacyEmailCheck.rows.length > 0) {
            const legacy = legacyEmailCheck.rows[0];
            if (legacy.is_claimed || legacy.claimed_by_user_id) {
                res.status(409).json({
                    error: 'Este correo ya está registrado. Inicia sesión o recupera tu contraseña.',
                    errorCode: 'USER_EXISTS'
                });
                return;
            }
            res.status(409).json({
                error: 'Este correo corresponde a un cliente anterior. Activa tu cuenta existente.',
                errorCode: 'LEGACY_EMAIL_EXISTS',
                boxId: legacy.box_id,
                fullName: legacy.full_name
            });
            return;
        }

        // 1.2 Verificar que el teléfono/WhatsApp no esté ya registrado por otro usuario.
        // Se compara por los últimos 10 dígitos (mismo criterio que el resto del sistema)
        // para ignorar prefijos de país / formato. Un mismo número no puede pertenecer a
        // dos cuentas distintas.
        const phoneDigits = String(phone || '').replace(/\D/g, '');
        if (phoneDigits.length >= 10) {
            const phoneLast10 = phoneDigits.slice(-10);
            const phoneCheck = await pool.query(
                `SELECT id FROM users
                  WHERE length(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g')) >= 10
                    AND right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10) = $1
                  LIMIT 1`,
                [phoneLast10]
            );
            if (phoneCheck.rows.length > 0) {
                res.status(409).json({
                    error: 'Este número de teléfono ya está registrado. Inicia sesión con tu cuenta existente o recupera tu contraseña.',
                    errorCode: 'PHONE_EXISTS'
                });
                return;
            }
        }

        // 1.5 Si proporciona un box_id existente, verificar que esté en legacy_clients y no en users
        let claimedBoxId: string | null = null;
        if (existingBoxId) {
            const boxIdUpper = existingBoxId.toUpperCase().trim();
            
            // Verificar que no esté ya en uso por otro usuario
            const boxInUse = await pool.query(
                'SELECT id FROM users WHERE UPPER(box_id) = $1',
                [boxIdUpper]
            );
            
            if (boxInUse.rows.length > 0) {
                res.status(400).json({ error: 'Este número de cliente ya está registrado. Si es tuyo, contacta a soporte.' });
                return;
            }
            
            // Verificar que exista en legacy_clients (es un cliente conocido)
            const legacyCheck = await pool.query(
                'SELECT box_id, full_name FROM legacy_clients WHERE UPPER(box_id) = $1',
                [boxIdUpper]
            );
            
            if (legacyCheck.rows.length > 0) {
                claimedBoxId = legacyCheck.rows[0].box_id;
                console.log(`[REGISTRO] Cliente reclamando box_id existente: ${claimedBoxId}`);
            } else {
                // Si no existe en legacy_clients, ignorar y generar uno nuevo
                console.log(`[REGISTRO] Box_id ${boxIdUpper} no encontrado en legacy_clients, se generará nuevo`);
            }
        }

        // 2. Buscar código de referido y determinar si es asesor o amigo
        let advisorId: number | null = null;  // Para asesores comerciales
        let referidoPorId: number | null = null;  // Para amigos (sistema $500)
        let referrerInfo: { id: number; role: string; name: string } | null = null;
        
        if (referralCodeInput) {
            const codeUp = referralCodeInput.toUpperCase().trim();
            // Con guión normalizado (ALDO106 -> ALDO-106) para compatibilidad con el formato viejo.
            const codeDash = codeUp.includes('-') ? codeUp : (codeUp.length >= 5 ? `${codeUp.slice(0, 4)}-${codeUp.slice(4)}` : codeUp);
            // Resolver en AMBOS sistemas: users.referral_code y codigos_referido.codigo.
            const referrerCheck = await pool.query(
                `SELECT id, role, full_name FROM users
                  WHERE UPPER(TRIM(referral_code)) = $1
                     OR UPPER(TRIM(referral_code)) = $2
                     OR id = (SELECT usuario_id FROM codigos_referido WHERE UPPER(TRIM(codigo)) = $1 AND is_active = true ORDER BY id DESC LIMIT 1)
                  LIMIT 1`,
                [codeUp, codeDash]
            );
            if (referrerCheck.rows.length > 0) {
                referrerInfo = {
                    id: referrerCheck.rows[0].id,
                    role: referrerCheck.rows[0].role,
                    name: referrerCheck.rows[0].full_name
                };
                
                // Si es asesor → asignar como advisor_id
                if (['advisor', 'sub_advisor'].includes(referrerInfo.role)) {
                    advisorId = referrerInfo.id;
                    console.log(`[REGISTRO] Cliente referido por ASESOR: ${referrerInfo.name} (ID: ${referrerInfo.id})`);
                } 
                // Si es cliente → activar sistema de referidos ($500)
                else if (referrerInfo.role === 'client') {
                    referidoPorId = referrerInfo.id;
                    console.log(`[REGISTRO] Cliente referido por AMIGO: ${referrerInfo.name} (ID: ${referrerInfo.id})`);
                }
            }
        }

        // 3. Encriptar contraseña
        const saltRounds = 10;
        const hashedPassword = await bcrypt.hash(actualPassword, saltRounds);

        // 4. Usar box_id reclamado o generar uno nuevo
        const newBoxId = claimedBoxId || await generateBoxId();

        // 5. Generar código de referido propio para el nuevo usuario
        const myReferralCode = generateReferralCode(fullName);

        // 6. Insertar en la Base de Datos con asesor y/o referido
        const newUserQuery = await pool.query(
            `INSERT INTO users (full_name, email, password, box_id, must_change_password, phone, referral_code, referred_by_id, advisor_id) 
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
            [fullName, email, hashedPassword, newBoxId, mustChangePassword, phone || null, myReferralCode, referidoPorId, advisorId]
        );

        const savedUser = newUserQuery.rows[0];

        // 6.5 Notificar a los SUPER ADMINS de cada alta nueva (push con sonido Gong).
        import('./pushService').then(({ notifyNewClientAlta }) =>
            notifyNewClientAlta(savedUser)
        ).catch(() => {});

        // 7. Si fue referido por un AMIGO, registrar en tabla referidos para sistema de $500
        if (referidoPorId) {
            try {
                await pool.query(`
                    INSERT INTO referidos (referidor_id, referido_id, codigo_usado, estado)
                    VALUES ($1, $2, $3, 'registrado')
                    ON CONFLICT (referido_id) DO NOTHING
                `, [referidoPorId, savedUser.id, (referralCodeInput || '').toUpperCase()]);
                console.log(`[REFERIDOS] Registrado: ${referrerInfo?.name} refirió a ${fullName}`);
            } catch (refError) {
                console.error('[REFERIDOS] Error al registrar referido:', refError);
            }
        }

        // 7.2 Si se registró con el enlace de un ASESOR, es beneficiario del
        //     Kit de Bienvenida (regalo por darse de alta con su asesor).
        //     Idempotente por user_id; no rompe el registro si falla.
        if (advisorId) {
            import('./welcomeKitController').then(({ addUserToKit }) =>
                addUserToKit(savedUser.id, 'Alta con enlace de asesor (Kit de Bienvenida)')
            ).then((added) => {
                if (added) console.log(`[KIT] ✅ Kit de Bienvenida asignado a ${fullName} (alta con asesor #${advisorId})`);
            }).catch((e) => console.warn('[KIT] addUserToKit en registro:', (e as Error).message));
        }

        // 7.5 Vincular órdenes y paquetes pendientes de TODOS los servicios
        try {
            // ===== MARÍTIMO (LOG) - por shipping_mark =====
            const linkedMaritime = await pool.query(`
                UPDATE maritime_orders 
                SET user_id = $1, updated_at = NOW()
                WHERE user_id IS NULL 
                AND UPPER(shipping_mark) LIKE '%' || $2 || '%'
                RETURNING ordersn
            `, [savedUser.id, newBoxId]);
            
            if (linkedMaritime.rowCount && linkedMaritime.rowCount > 0) {
                console.log(`[REGISTRO] ✅ Marítimo: ${linkedMaritime.rowCount} órdenes LOG vinculadas a ${newBoxId}`);
            }
            
            // ===== AÉREO CHINA (AIR) - china_receipts por shipping_mark =====
            const linkedReceipts = await pool.query(`
                UPDATE china_receipts 
                SET user_id = $1, updated_at = NOW()
                WHERE user_id IS NULL 
                AND UPPER(shipping_mark) = $2
                RETURNING id, fno
            `, [savedUser.id, newBoxId]);
            
            if (linkedReceipts.rowCount && linkedReceipts.rowCount > 0) {
                console.log(`[REGISTRO] ✅ Aéreo China: ${linkedReceipts.rowCount} receipts vinculados a ${newBoxId}`);
                
                // También vincular los paquetes relacionados a esos receipts
                const receiptIds = linkedReceipts.rows.map(r => r.id);
                const linkedAirPackages = await pool.query(`
                    UPDATE packages 
                    SET user_id = $1, updated_at = NOW()
                    WHERE user_id IS NULL 
                    AND china_receipt_id = ANY($2::int[])
                    RETURNING id
                `, [savedUser.id, receiptIds]);
                
                if (linkedAirPackages.rowCount && linkedAirPackages.rowCount > 0) {
                    console.log(`[REGISTRO]    → ${linkedAirPackages.rowCount} paquetes AIR vinculados`);
                }
            }
            
            // ===== DHL Monterrey - dhl_shipments por box_id =====
            const linkedDhl = await pool.query(`
                UPDATE dhl_shipments
                SET user_id = $1, updated_at = NOW()
                WHERE user_id IS NULL AND UPPER(TRIM(box_id)) = $2
                RETURNING id
            `, [savedUser.id, newBoxId]);
            if (linkedDhl.rowCount && linkedDhl.rowCount > 0) {
                console.log(`[REGISTRO] ✅ DHL: ${linkedDhl.rowCount} envíos vinculados a ${newBoxId}`);
            }

            // ===== TODOS LOS SERVICIOS - paquetes por box_id (PO Box, DHL, AIR, etc) =====
            const linkedPackages = await pool.query(`
                UPDATE packages
                SET user_id = $1, updated_at = NOW()
                WHERE user_id IS NULL
                AND UPPER(box_id) = $2
                RETURNING id, service_type
            `, [savedUser.id, newBoxId]);
            
            if (linkedPackages.rowCount && linkedPackages.rowCount > 0) {
                // Agrupar por servicio para logging
                const byService: { [key: string]: number } = {};
                linkedPackages.rows.forEach(p => {
                    const svc = p.service_type || 'unknown';
                    byService[svc] = (byService[svc] || 0) + 1;
                });
                console.log(`[REGISTRO] ✅ Paquetes vinculados a ${newBoxId}:`, byService);
            }
            
            // ===== Actualizar legacy_clients para marcar como reclamado =====
            await pool.query(`
                UPDATE legacy_clients 
                SET claimed_by_user_id = $1, claimed_at = NOW()
                WHERE UPPER(box_id) = $2 AND claimed_by_user_id IS NULL
            `, [savedUser.id, newBoxId]);
            
        } catch (linkError) {
            console.error('[REGISTRO] Error vinculando órdenes/paquetes:', linkError);
        }

        // 8. Generar token JWT
        const token = generateToken(savedUser.id, savedUser.email, savedUser.role);

        // 8.5 Mensaje de bienvenida por WhatsApp (no bloqueante).
        // Si WHATSAPP_* envs no están configuradas, la función sólo loggea.
        if (phone) {
            sendWelcomeWhatsapp({
                phone,
                fullName: savedUser.full_name,
                boxId: savedUser.box_id,
            }).catch(err => console.error('[REGISTRO] WhatsApp bienvenida falló:', err));
        }

        // 9. Responder al cliente (App/Web)
        res.status(201).json({
            message: '¡Usuario registrado exitosamente!',
            user: {
                id: savedUser.id,
                name: savedUser.full_name,
                email: savedUser.email,
                boxId: savedUser.box_id,
                role: savedUser.role,
                phone: savedUser.phone,
                phoneVerified: false,
                referralCode: savedUser.referral_code,
                referredBy: referidoPorId ? true : false,
                hasAdvisor: advisorId ? true : false
            },
            token // El usuario ya puede usar la app inmediatamente
        });

    } catch (error) {
        console.error('Error en registro:', error);
        res.status(500).json({ error: 'Error al registrar en base de datos' });
    }
};

// ============ LOGIN ============
// Acepta cuatro formatos de identificador en el campo "email":
//   1. Correo electrónico         (cualquier string con @)
//   2. Número de cliente          (box_id, ej. "S1", "S1234")
//   3. Teléfono verificado        (phone_verified = true) — sólo dígitos
//   4. Código de asesor / sub-asesor  (referral_code, ej. "LRDO-6241")
//      — sólo para roles advisor / sub_advisor (no clientes).
//
// El parámetro sigue llamándose "email" en el body para no romper la app
// móvil ni el web admin existente. Acepta también `identifier` por
// compatibilidad futura.
export const loginUser = async (req: Request, res: Response): Promise<void> => {
    try {
        const rawIdentifier = (req.body.email ?? req.body.identifier ?? '').toString().trim();
        const password = req.body.password;

        // Validaciones básicas
        if (!rawIdentifier || !password) {
            res.status(400).json({ error: 'Usuario y contraseña son requeridos' });
            return;
        }

        // 1. Detectar tipo de identificador y construir query.
        //    - Con '@'                         → email (case-insensitive)
        //    - Sólo dígitos (≥ 7)              → teléfono verificado
        //    - Contiene guión + letras+dígitos → referral_code de asesor (case-insensitive)
        //    - Cualquier otra cosa             → box_id (case-insensitive)
        const isEmail = rawIdentifier.includes('@');
        const phoneOnly = rawIdentifier.replace(/[\s\-+()]/g, '');
        const isPhone = !isEmail && /^\d{7,15}$/.test(phoneOnly);
        // Códigos de asesor: letras seguidas opcionalmente de "-NNNN".
        // Soportamos ambos formatos: "ALDO-6251" y "ALDO6251".
        const isReferralCode = !isEmail && !isPhone
            && /^[A-Za-z]{2,}[A-Za-z0-9-]+$/.test(rawIdentifier);

        let userQuery;
        if (isEmail) {
            userQuery = await pool.query(
                'SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
                [rawIdentifier]
            );
        } else if (isPhone) {
            // Sólo permitimos login por teléfono si está VERIFICADO.
            userQuery = await pool.query(
                `SELECT * FROM users
                 WHERE phone_verified = true
                   AND regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = $1
                 LIMIT 1`,
                [phoneOnly]
            );
        } else if (isReferralCode) {
            // Login con código de asesor: sólo permitido para advisor / sub_advisor.
            // Normalizamos quitando guión para tolerar "o" ↔ "ALDO6251".
            const codeUpper = rawIdentifier.toUpperCase();
            const codeNoDash = codeUpper.replace(/-/g, '');
            userQuery = await pool.query(
                `SELECT * FROM users
                 WHERE role IN ('advisor', 'sub_advisor', 'asesor', 'asesor_lider')
                   AND (
                     UPPER(referral_code) = $1
                     OR REPLACE(UPPER(referral_code), '-', '') = $2
                   )
                 LIMIT 1`,
                [codeUpper, codeNoDash]
            );
            // Si no aparece como asesor, caemos al match por box_id como fallback.
            if (userQuery.rows.length === 0) {
                userQuery = await pool.query(
                    'SELECT * FROM users WHERE UPPER(box_id) = UPPER($1) LIMIT 1',
                    [rawIdentifier]
                );
            }
        } else {
            userQuery = await pool.query(
                'SELECT * FROM users WHERE UPPER(box_id) = UPPER($1) LIMIT 1',
                [rawIdentifier]
            );
        }

        if (userQuery.rows.length === 0) {
            res.status(401).json({ error: 'Verifique su nombre de usuario y/o contraseña' });
            return;
        }

        const user = userQuery.rows[0];

        // 2. Verificar contraseña
        const validPassword = await bcrypt.compare(password, user.password);
        
        if (!validPassword) {
            res.status(401).json({ error: 'Verifique su nombre de usuario y/o contraseña' });
            return;
        }

        // 3. Generar token JWT
        const token = generateToken(user.id, user.email, user.role);

        // 3.1 Emitir el token también como cookie HttpOnly (Fase 2 hardening).
        // - HttpOnly: JS del navegador NO puede leerla → mitiga XSS robando el token.
        // - Secure: solo HTTPS en producción.
        // - SameSite=None requerido en prod para cross-site (admin.entregax.app -> api.…)
        // - SameSite=Lax en dev (localhost ↔ localhost).
        // El token sigue viajando también en el body para no romper la app móvil ni
        // sesiones web ya activas; el frontend web puede dejar de leerlo poco a poco.
        const isProd = process.env.NODE_ENV === 'production';
        res.cookie('token', token, {
            httpOnly: true,
            secure: isProd,
            sameSite: isProd ? 'none' : 'lax',
            maxAge: 7 * 24 * 60 * 60 * 1000, // 7 días, mismo expires del JWT
            path: '/',
        });

        // 4. Determinar permisos y nivel de acceso
        const permissions = ROLE_PERMISSIONS[user.role] || [];
        const isAdmin = ['super_admin', 'admin', 'branch_manager', 'director'].includes(user.role);
        const isStaff = ['advisor', 'sub_advisor', 'counter_staff', 'warehouse_ops', 'customer_service', 'repartidor', 'accountant', 'abogado', 'operaciones', 'monitoreo', 'soporte_tecnico'].includes(user.role);

        // 5. Responder con datos del usuario, token y permisos
        res.json({
            message: getWelcomeMessage(user.role, user.full_name),
            user: {
                id: user.id,
                name: user.full_name,
                email: user.email,
                boxId: user.box_id,
                role: user.role,
                phone: user.phone,
                rfc: user.rfc || null,
                isVerified: user.is_verified === true || ['verified', 'approved'].includes((user.verification_status || '').toLowerCase()),
                verificationStatus: user.verification_status || 'not_started',
                phoneVerified: user.phone_verified === true,
                // 👷 Campo para onboarding de empleados
                isEmployeeOnboarded: user.is_employee_onboarded || false,
                // 📋 Aceptación de aviso de privacidad
                privacyAcceptedAt: user.privacy_accepted_at || null,
                // 📸 Foto de perfil del empleado (limitada para no sobrecargar localStorage)
                // Si es base64 muy grande, solo enviamos los primeros 1000 chars como indicador
                profilePhotoUrl: user.profile_photo_url && user.profile_photo_url.length > 10000 
                    ? null // No enviar fotos base64 muy grandes en login
                    : (user.profile_photo_url || null),
                // Campos financieros para mostrar en App
                walletBalance: parseFloat(user.wallet_balance) || 0,
                virtualClabe: user.virtual_clabe || null,
                hasCredit: user.has_credit || false,
                creditLimit: parseFloat(user.credit_limit) || 0,
                usedCredit: parseFloat(user.used_credit) || 0,
                isCreditBlocked: user.is_credit_blocked || false
            },
            access: {
                token,
                expiresIn: '7 días',
                permissions,
                isAdmin,
                isStaff,
                canAccessWebAdmin: isAdmin || isStaff,
                canAccessMobileApp: true, // Todos pueden usar la app
                mustChangePassword: user.must_change_password || false,
                canDocumentPackages: user.is_verified === true // Solo verificados pueden documentar
            }
        });

    } catch (error: any) {
        console.error('Error en login:', error);
        res.status(500).json({ 
            error: 'Error al iniciar sesión',
            details: process.env.NODE_ENV !== 'production' ? error.message : undefined
        });
    }
};

// Mensaje de bienvenida personalizado según el rol
const getWelcomeMessage = (role: string, name: string): string => {
    const firstName = name.split(' ')[0];
    
    switch(role) {
        case 'super_admin':
            return `👑 ¡Bienvenido Jefe ${firstName}! Tienes control total del sistema.`;
        case 'branch_manager':
            return `🏢 ¡Hola ${firstName}! Panel de gerencia disponible.`;
        case 'counter_staff':
            return `💼 ¡Buen día ${firstName}! Listo para atender clientes.`;
        case 'warehouse_ops':
            return `📦 ¡Hola ${firstName}! Bodega lista para operar.`;
        default:
            return `¡Bienvenido a EntregaX, ${firstName}! Tu casillero está listo.`;
    }
};

// ============ MIDDLEWARE DE AUTENTICACIÓN ============
export interface AuthRequest extends Request {
    user?: {
        userId: number;
        /**
         * Alias de userId. El JWT solo trae userId, pero ~160 lugares del
         * backend leen `req.user.id`, que venia SIEMPRE undefined: el campo
         * "quien lo hizo" se guardaba en null, y donde el default era `|| 1`
         * el movimiento quedaba firmado por la cuenta generica de
         * administrador, que no es una persona.
         *
         * Por eso los cargos extra del 19-nov-2026 no tienen autor, y 35 de
         * los ajustes financieros de los ultimos 60 dias tampoco: es el grupo
         * mas grande, mas que cualquier persona identificada (tarea 1081).
         *
         * Se resuelve aqui, en el unico lugar por el que pasan todas las
         * peticiones, en vez de corregir 160 llamadas una por una.
         */
        id: number;
        email: string;
        role: string;
        /** Nombre real de quien pide. Tampoco viene en el JWT. */
        full_name?: string | undefined;
    };
}

// Definición de roles y sus permisos
import { carrilDe } from './carrilDeMostrador';

export const ROLES = {
    SUPER_ADMIN: 'super_admin',        // Jefe máximo - acceso total
    ADMIN: 'admin',                    // Administrador general
    DIRECTOR: 'director',              // Director de área
    BRANCH_MANAGER: 'branch_manager',  // Gerente de sucursal
    ABOGADO: 'abogado',                // Abogado
    CUSTOMER_SERVICE: 'customer_service', // Servicio a cliente
    OPERACIONES: 'operaciones',        // Operaciones marítimas
    COUNTER_STAFF: 'counter_staff',    // Personal de mostrador
    WAREHOUSE_OPS: 'warehouse_ops',    // Operaciones de bodega
    REPARTIDOR: 'repartidor',          // Repartidor / Delivery driver
    ACCOUNTANT: 'accountant',          // Contador (portal contable)
    MONITOREO: 'monitoreo',            // Monitoreo (rol de observación)
    SOPORTE_TECNICO: 'soporte_tecnico', // Soporte Técnico (helpdesk interno)
    CLIENT: 'client'                   // Cliente final
} as const;

// Jerarquía de permisos (mayor número = más poder)
const ROLE_HIERARCHY: Record<string, number> = {
    [ROLES.SUPER_ADMIN]: 100,
    [ROLES.ADMIN]: 95,
    [ROLES.DIRECTOR]: 90,
    [ROLES.BRANCH_MANAGER]: 80,
    [ROLES.ABOGADO]: 56,
    [ROLES.CUSTOMER_SERVICE]: 70,
    [ROLES.OPERACIONES]: 65,
    'advisor': 62,
    'sub_advisor': 61,
    [ROLES.COUNTER_STAFF]: 60,
    [ROLES.ACCOUNTANT]: 55,
    [ROLES.SOPORTE_TECNICO]: 63,
    [ROLES.MONITOREO]: 50,
    [ROLES.WAREHOUSE_OPS]: 40,
    [ROLES.REPARTIDOR]: 35,
    [ROLES.CLIENT]: 10,
    // Variantes con mayúsculas (para compatibilidad)
    'Operaciones': 65,
    'Super Admin': 100,
    'Admin': 95,
    'Director': 90,
    'Branch Manager': 80,
    'Abogado': 56,
    'Customer Service': 70,
    'Counter Staff': 60,
    'Advisor': 62,
    'Sub Advisor': 61,
    'Accountant': 55,
    'Contador': 55,
    'Soporte Técnico': 63,
    'Monitoreo': 50,
    'Warehouse Ops': 40,
    'Repartidor': 35,
    'Client': 10
};

// Función para normalizar roles (manejar inconsistencias)
function normalizeRoleForHierarchy(role: string): string {
    const roleMapping: Record<string, string> = {
        'Operaciones': ROLES.OPERACIONES,
        'operaciones': ROLES.OPERACIONES,
        'Super Admin': ROLES.SUPER_ADMIN,
        'super_admin': ROLES.SUPER_ADMIN,
        'Admin': ROLES.ADMIN,
        'admin': ROLES.ADMIN,
        'Director': ROLES.DIRECTOR,
        'director': ROLES.DIRECTOR,
        'Branch Manager': ROLES.BRANCH_MANAGER,
        'branch_manager': ROLES.BRANCH_MANAGER,
        'Abogado': ROLES.ABOGADO,
        'abogado': ROLES.ABOGADO,
        'Customer Service': ROLES.CUSTOMER_SERVICE,
        'customer_service': ROLES.CUSTOMER_SERVICE,
        'Counter Staff': ROLES.COUNTER_STAFF,
        'counter_staff': ROLES.COUNTER_STAFF,
        'Accountant': ROLES.ACCOUNTANT,
        'accountant': ROLES.ACCOUNTANT,
        'Contador': ROLES.ACCOUNTANT,
        'contador': ROLES.ACCOUNTANT,
        'Soporte Técnico': ROLES.SOPORTE_TECNICO,
        'soporte_tecnico': ROLES.SOPORTE_TECNICO,
        'Monitoreo': ROLES.MONITOREO,
        'monitoreo': ROLES.MONITOREO,
        'Warehouse Ops': ROLES.WAREHOUSE_OPS,
        'warehouse_ops': ROLES.WAREHOUSE_OPS,
        'Repartidor': ROLES.REPARTIDOR,
        'repartidor': ROLES.REPARTIDOR,
        'Client': ROLES.CLIENT,
        'client': ROLES.CLIENT
    };
    return roleMapping[role] || role;
}

/**
 * Devuelve el nivel jerárquico numérico a partir del rol.
 * El JWT solo trae { userId, email, role } (sin `level`), así que
 * cualquier chequeo tipo `req.user.level` es siempre 0. Usar esto.
 */
export function getRoleLevel(role?: string | null): number {
    if (!role) return 0;
    return ROLE_HIERARCHY[normalizeRoleForHierarchy(role)] || ROLE_HIERARCHY[role] || 0;
}

// Permisos por rol
export const ROLE_PERMISSIONS: Record<string, string[]> = {
    [ROLES.SUPER_ADMIN]: ['*'], // Acceso total
    [ROLES.ADMIN]: ['users:*', 'shipments:*', 'quotes:*', 'reports:*', 'settings:read'], // Admin general
    [ROLES.DIRECTOR]: ['users:read', 'shipments:*', 'quotes:*', 'reports:*'], // Director de área
    [ROLES.BRANCH_MANAGER]: ['users:read', 'users:write', 'shipments:*', 'quotes:*', 'reports:read'],
    [ROLES.ABOGADO]: ['accounting:*', 'invoices:*', 'reports:read'],
    [ROLES.CUSTOMER_SERVICE]: ['clients:*', 'support:*', 'crm:*', 'quotes:read'], // Servicio a cliente
    [ROLES.OPERACIONES]: ['shipments:*', 'maritime:*', 'quotes:read', 'reports:read'], // Operaciones marítimas
    [ROLES.COUNTER_STAFF]: ['shipments:read', 'shipments:create', 'quotes:*', 'clients:read'],
    [ROLES.ACCOUNTANT]: ['accounting:*', 'invoices:*', 'reports:read'],
    [ROLES.SOPORTE_TECNICO]: ['support:*', 'clients:read', 'shipments:read'],
    [ROLES.MONITOREO]: ['shipments:read', 'reports:read', 'inventory:read', 'clients:read'],
    [ROLES.WAREHOUSE_OPS]: ['shipments:read', 'shipments:update_status', 'inventory:*'],
    [ROLES.REPARTIDOR]: ['deliveries:*', 'shipments:read', 'shipments:update_status'], // Entregas
    [ROLES.CLIENT]: ['profile:read', 'profile:update', 'shipments:own', 'quotes:own']
};

export const authenticateToken = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.headers['authorization'];
    // Buscar token en este orden:
    //   1) Authorization: Bearer <token>   (mobile + web actual)
    //   2) ?token=...                       (descargas de archivos en <a href>)
    //   3) Cookie HttpOnly 'token'          (web tras Fase 2)
    const cookieToken = (req as any).cookies?.token;
    const token =
        (authHeader && authHeader.split(' ')[1]) ||
        (req.query.token as string) ||
        cookieToken;

    if (!token) {
        res.status(401).json({ error: 'Token de acceso requerido' });
        return;
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET || 'fallback_secret') as {
            userId: number;
            email: string;
            role: string;
        };

        // Nombre de quien pide, para firmar lo que haga. Sale de la consulta
        // que esta validacion YA hacia, asi que no cuesta una consulta extra.
        let nombreDeQuienPide: string | undefined;

        // Bloquear tokens de cuentas eliminadas, desactivadas o bloqueadas
        try {
            const r = await pool.query(
                'SELECT deleted_at, is_active, is_blocked, full_name FROM users WHERE id = $1',
                [decoded.userId]
            );
            if (r.rows.length === 0 || r.rows[0].deleted_at) {
                res.status(401).json({ error: 'Cuenta eliminada o inválida.', errorCode: 'ACCOUNT_DELETED' });
                return;
            }
            if (r.rows[0].is_active === false) {
                res.status(401).json({ error: 'Cuenta desactivada. Contacta a soporte.', errorCode: 'ACCOUNT_INACTIVE' });
                return;
            }
            if (r.rows[0].is_blocked) {
                res.status(401).json({ error: 'Cuenta bloqueada. Contacta a soporte.', errorCode: 'ACCOUNT_BLOCKED' });
                return;
            }
            nombreDeQuienPide = r.rows[0].full_name || undefined;
        } catch {
            // Si la verificación falla por DB transitoria, dejamos pasar para no romper la app;
            // el endpoint específico volverá a validar.
        }

        // `id` y `full_name` no vienen en el JWT; se agregan aqui para que
        // "quien lo hizo" quede firmado. Ver la nota en AuthRequest.
        req.user = { ...decoded, id: decoded.userId, full_name: nombreDeQuienPide };
        next();
    } catch (error) {
        res.status(403).json({
            error: 'Tu sesión expiró. Favor de cerrar y abrir tu sesión de nuevo.',
            errorCode: 'TOKEN_EXPIRED',
        });
    }
};

// ============ LOGOUT ============
// Limpia la cookie HttpOnly. La app móvil/web que use Bearer simplemente borra
// el token de su almacenamiento local; este endpoint es necesario para el modo cookie.
export const logoutUser = (_req: Request, res: Response): void => {
    const isProd = process.env.NODE_ENV === 'production';
    res.clearCookie('token', {
        httpOnly: true,
        secure: isProd,
        sameSite: isProd ? 'none' : 'lax',
        path: '/',
    });
    res.json({ message: 'Sesión cerrada' });
};

// ============ MIDDLEWARE DE AUTORIZACIÓN POR ROL ============
// Verifica si el usuario tiene uno de los roles permitidos
export const requireRole = (...allowedRoles: string[]) => {
    return (req: AuthRequest, res: Response, next: NextFunction): void => {
        if (!req.user) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        // Normalizar rol del usuario
        const userRole = normalizeRoleForHierarchy(req.user.role);

        // Super admin siempre tiene acceso
        if (userRole === ROLES.SUPER_ADMIN) {
            next();
            return;
        }

        // Verificar si el rol del usuario está en los permitidos
        if (allowedRoles.includes(userRole)) {
            next();
            return;
        }

        res.status(403).json({ 
            error: `Acceso denegado (requiere: ${allowedRoles.join(', ')})`,
            message: `Se requiere uno de estos roles: ${allowedRoles.join(', ')}`,
            tuRol: userRole,
            requiredRoles: allowedRoles,
        });
    };
};

// Verifica si el usuario tiene un nivel de acceso mínimo
export const requireMinLevel = (minRole: string) => {
    return (req: AuthRequest, res: Response, next: NextFunction): void => {
        if (!req.user) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        // Normalizar rol del usuario para manejar inconsistencias de mayúsculas
        const normalizedUserRole = normalizeRoleForHierarchy(req.user.role);
        const userLevel = ROLE_HIERARCHY[normalizedUserRole] || ROLE_HIERARCHY[req.user.role] || 0;
        const requiredLevel = ROLE_HIERARCHY[minRole] || 0;

        // DEBUG: Log para verificar niveles
        console.log(`[AUTH] User: ${req.user.email}, Role: ${req.user.role}, Normalized: ${normalizedUserRole}, UserLevel: ${userLevel}, Required: ${requiredLevel} (${minRole})`);

        if (userLevel >= requiredLevel) {
            next();
            return;
        }

        res.status(403).json({
            error: `Nivel de acceso insuficiente (requiere: ${minRole} o superior)`,
            message: `Se requiere nivel ${minRole} o superior`,
            requiredMinRole: minRole,
            tuRol: normalizedUserRole,
            tuNivel: userLevel,
            nivelRequerido: requiredLevel,
        });
    };
};

// Igual que requireMinLevel, pero además permite el paso a roles específicos
// aunque su nivel sea menor (p.ej. el Contador en el Dashboard de Cobranza).
export const requireMinLevelOrRoles = (minRole: string, ...allowedRoles: string[]) => {
    return (req: AuthRequest, res: Response, next: NextFunction): void => {
        if (!req.user) { res.status(401).json({ error: 'No autenticado' }); return; }
        const normalizedUserRole = normalizeRoleForHierarchy(req.user.role);
        const userLevel = ROLE_HIERARCHY[normalizedUserRole] || ROLE_HIERARCHY[req.user.role] || 0;
        const requiredLevel = ROLE_HIERARCHY[minRole] || 0;
        const allowed = allowedRoles.includes(normalizedUserRole) || allowedRoles.includes(req.user.role);
        if (userLevel >= requiredLevel || allowed) { next(); return; }
        res.status(403).json({ error: `Nivel de acceso insuficiente (requiere: ${minRole} o superior)`, requiredMinRole: minRole, tuRol: normalizedUserRole });
    };
};

/**
 * Nivel minimo O el modulo concedido a ESA persona.
 *
 * Hay pantallas de Administracion cuyo guardado estaba cerrado por nivel de rol,
 * y eso deja fuera a quien si es responsable del dato aunque su rol sea mas
 * bajo. El caso que lo motivo: la captura del precio mensual del contenedor
 * dedicado ELP exigia nivel admin, la tarea mensual estaba asignada a servicio
 * a cliente (nivel 70), y el precio se quedaba sin capturar mes con mes porque
 * la persona responsable no podia guardar (tarea 912).
 *
 * Bajar el nivel habria abierto el guardado a TODO servicio a cliente. En vez
 * de eso se respeta el mecanismo que ya existe para esto: el permiso de modulo,
 * que se concede persona por persona en user_module_permissions. Quien tenga
 * can_edit del modulo pasa; quien no, sigue necesitando el nivel.
 */
export const requireMinLevelOrModule = (minRole: string, panelKey: string, moduleKey: string) => {
    return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
        if (!req.user) { res.status(401).json({ error: 'No autenticado' }); return; }
        const normalizedUserRole = normalizeRoleForHierarchy(req.user.role);
        const userLevel = ROLE_HIERARCHY[normalizedUserRole] || ROLE_HIERARCHY[req.user.role] || 0;
        const requiredLevel = ROLE_HIERARCHY[minRole] || 0;
        if (userLevel >= requiredLevel) { next(); return; }
        try {
            const r = await pool.query(
                `SELECT COALESCE(can_edit, false) AS can_edit
                   FROM user_module_permissions
                  WHERE user_id = $1 AND panel_key = $2 AND module_key = $3
                  LIMIT 1`,
                [req.user.userId, panelKey, moduleKey]
            );
            if (r.rows[0]?.can_edit === true) {
                console.log(`[AUTH] ${req.user.email} pasa por permiso de modulo ${panelKey}/${moduleKey} (nivel ${userLevel} < ${requiredLevel})`);
                next();
                return;
            }
        } catch (e: any) {
            console.warn(`[AUTH] no se pudo leer el permiso de modulo ${panelKey}/${moduleKey}:`, e?.message);
        }
        res.status(403).json({
            error: `No tienes permiso para guardar aqui. Pide que te activen el modulo correspondiente en tus permisos.`,
            requiredMinRole: minRole,
            moduloRequerido: `${panelKey}/${moduleKey}`,
            tuRol: normalizedUserRole,
        });
    };
};

// ============ OBTENER PERFIL (RUTA PROTEGIDA) ============
export const getProfile = async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user?.userId;
    try {
        // Intento con query completo
        const userQuery = await pool.query(
            `SELECT u.id, u.full_name, u.email, u.box_id, u.referral_code, u.role, u.created_at,
                    COALESCE(u.is_verified, FALSE) as is_verified,
                    COALESCE(u.verification_status, 'not_started') as verification_status,
                    COALESCE(u.is_employee_onboarded, FALSE) as is_employee_onboarded,
                    u.profile_photo_url,
                    u.phone,
                    COALESCE(u.phone_verified, FALSE) as phone_verified,
                    u.rfc, u.advisor_id, u.branch_id,
                    COALESCE(u.whatsapp_verified, FALSE) as whatsapp_verified,
                    COALESCE(u.gex_auto_enabled, FALSE) as gex_auto_enabled,
                    COALESCE(u.attendance_enabled, FALSE) as attendance_enabled,
                    COALESCE(u.bloquear_envio_sin_instrucciones, FALSE) as bloquear_envio_sin_instrucciones,
                    b.name as branch_name,
                    a.full_name as advisor_name,
                    a.phone as advisor_phone,
                    a.email as advisor_email,
                    a.profile_photo_url as advisor_photo
             FROM users u
             LEFT JOIN users a ON u.advisor_id = a.id
             LEFT JOIN branches b ON b.id = u.branch_id
             WHERE u.id = $1`,
            [userId]
        );
        if (userQuery.rows.length === 0) {
            res.status(404).json({ error: 'Usuario no encontrado' });
            return;
        }
        const u = userQuery.rows[0];
        const statusOk = ['verified', 'approved'].includes((u.verification_status || '').toLowerCase());
        const isLegacy = !!(req.user as any)?.isLegacy;
        res.json({
            ...u,
            isVerified: u.is_verified === true || statusOk,
            isLegacy,
        });
    } catch (fullQueryError) {
        // Fallback: query mínimo con sólo columnas seguras del schema original
        console.warn('[getProfile] Query completo falló, usando fallback:', (fullQueryError as Error).message);
        try {
            const fallback = await pool.query(
                `SELECT u.id, u.full_name, u.email, u.role, u.created_at,
                        u.phone, u.box_id, u.branch_id,
                        b.name as branch_name
                 FROM users u
                 LEFT JOIN branches b ON b.id = u.branch_id
                 WHERE u.id = $1`,
                [userId]
            );
            if (fallback.rows.length === 0) {
                res.status(404).json({ error: 'Usuario no encontrado' });
                return;
            }
            res.json(fallback.rows[0]);
        } catch (fallbackError) {
            console.error('[getProfile] Fallback también falló:', (fallbackError as Error).message);
            res.status(500).json({ error: 'Error al obtener perfil' });
        }
    }
};

// Endpoint para ver todos los usuarios (solo para desarrollo)
export const getAllUsers = async (_req: Request, res: Response): Promise<void> => {
    try {
        const result = await pool.query(`
            SELECT u.id, u.full_name, u.email, u.box_id, u.role, u.phone, u.created_at, u.advisor_id,
                   COALESCE(u.wallet_balance, 0)::numeric AS wallet_balance,
                   COALESCE(u.has_credit, false)          AS has_credit,
                   COALESCE(u.credit_limit, 0)::numeric   AS credit_limit,
                   COALESCE(u.used_credit, 0)::numeric    AS used_credit,
                   a.full_name as advisor_name
            FROM users u
            LEFT JOIN users a ON u.advisor_id = a.id
            ORDER BY u.created_at DESC
        `);
        
        res.json({
            total: result.rows.length,
            users: result.rows
        });
    } catch (error) {
        console.error('Error al obtener usuarios:', error);
        res.status(500).json({ error: 'Error al consultar base de datos' });
    }
};

// ============ DASHBOARD SUMMARY ============
export const getDashboardSummary = async (_req: Request, res: Response): Promise<void> => {
    try {
        // Conteo total de usuarios
        const usersResult = await pool.query('SELECT COUNT(*) as total FROM users');
        const totalUsers = parseInt(usersResult.rows[0].total);

        // Conteo por roles
        const rolesResult = await pool.query(`
            SELECT role, COUNT(*) as count 
            FROM users 
            GROUP BY role
        `);
        
        const usersByRole: Record<string, number> = {};
        rolesResult.rows.forEach(row => {
            usersByRole[row.role] = parseInt(row.count);
        });

        // ========== DATOS REALES DE PAQUETES ==========
        // Paquetes en tránsito
        const inTransitResult = await pool.query(
            "SELECT COUNT(*) as count FROM packages WHERE status = 'in_transit'"
        );
        const packagesInTransit = parseInt(inTransitResult.rows[0].count);

        // Entregados hoy
        const deliveredTodayResult = await pool.query(
            "SELECT COUNT(*) as count FROM packages WHERE status = 'delivered' AND DATE(delivered_at) = CURRENT_DATE"
        );
        const deliveredToday = parseInt(deliveredTodayResult.rows[0].count);

        // Listos para recoger
        const pendingPickupResult = await pool.query(
            "SELECT COUNT(*) as count FROM packages WHERE status = 'ready_pickup'"
        );
        const pendingPickup = parseInt(pendingPickupResult.rows[0].count);

        // Recibidos hoy
        const receivedTodayResult = await pool.query(
            "SELECT COUNT(*) as count FROM packages WHERE DATE(received_at) = CURRENT_DATE"
        );
        const receivedToday = parseInt(receivedTodayResult.rows[0].count);

        // Total de paquetes
        const totalPackagesResult = await pool.query('SELECT COUNT(*) as count FROM packages');
        const totalPackages = parseInt(totalPackagesResult.rows[0].count);
        
        // Ingresos del mes (placeholder hasta implementar transacciones)
        const monthlyRevenue = 24500;   // $24.5k placeholder

        // Usuarios nuevos esta semana
        const newUsersResult = await pool.query(`
            SELECT COUNT(*) as count 
            FROM users 
            WHERE created_at >= NOW() - INTERVAL '7 days'
        `);
        const newUsersThisWeek = parseInt(newUsersResult.rows[0].count);

        res.json({
            success: true,
            data: {
                users: {
                    total: totalUsers,
                    byRole: usersByRole,
                    newThisWeek: newUsersThisWeek,
                    clients: usersByRole['client'] || 0,
                    staff: totalUsers - (usersByRole['client'] || 0)
                },
                packages: {
                    total: totalPackages,
                    inTransit: packagesInTransit,
                    deliveredToday: deliveredToday,
                    pendingPickup: pendingPickup,
                    receivedToday: receivedToday
                },
                revenue: {
                    monthly: monthlyRevenue,
                    currency: 'USD'
                }
            },
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        console.error('Error al obtener resumen del dashboard:', error);
        res.status(500).json({ error: 'Error al obtener estadísticas' });
    }
};

// ============ DASHBOARD BRANCH MANAGER (Gerente de Sucursal) ============
// GET /api/admin/dashboard/pending-charge-list
// Detalle de los paquetes con RETRASO de cobro: recibidos en CEDIS MTY o
// CDMX, sin pagar y con más de 30 días desde su ingreso. Mismo criterio y
// alcance de sucursal que la alerta del dashboard. Solo lectura.
export const getPendingChargeList = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
        const userId = req.user?.userId;
        if (!userId) { res.status(401).json({ error: 'No autenticado' }); return; }
        // Resolver la sucursal igual que el dashboard: branch del usuario o fallback MTY.
        const ur = await pool.query(`SELECT branch_id FROM users WHERE id = $1 LIMIT 1`, [userId]);
        let targetBranchId: number | null = ur.rows[0]?.branch_id || null;
        if (!targetBranchId) {
            const mty = await pool.query(`SELECT id FROM branches WHERE UPPER(code)='MTY' AND is_active=TRUE ORDER BY id ASC LIMIT 1`);
            targetBranchId = mty.rows[0]?.id || null;
        }
        const r = await pool.query(
            `
                SELECT p.id, p.tracking_internal AS guia, p.service_type,
                       COALESCE(u.box_id, p.box_id) AS box_id,
                       COALESCE(u.full_name, lc.full_name) AS cliente,
                       COALESCE(p.saldo_pendiente, p.assigned_cost_mxn, 0) AS monto,
                       p.received_at, p.status
                FROM packages p
                LEFT JOIN users u ON u.id = p.user_id
                LEFT JOIN legacy_clients lc ON p.user_id IS NULL AND p.box_id IS NOT NULL AND UPPER(p.box_id)=UPPER(lc.box_id)
                WHERE (p.is_master = TRUE OR p.master_id IS NULL)
                  AND p.status::text IN ('received_mty', 'received_cdmx', 'received_cedis')
                  AND COALESCE(p.client_paid, FALSE) = FALSE
                  AND COALESCE(p.saldo_pendiente, p.assigned_cost_mxn, 0) > 0
                  AND p.tracking_internal NOT LIKE 'USK-%'
                  AND p.received_at IS NOT NULL
                  AND p.received_at < NOW() - INTERVAL '30 days'
                  AND ($1::int IS NULL OR p.current_branch_id = $1)
                ORDER BY p.received_at ASC NULLS LAST
                LIMIT 1000
            `,
            [targetBranchId]
        );
        const rows = r.rows.map((x: any) => ({ ...x, monto: parseFloat(x.monto) || 0 }));
        const totalMonto = rows.reduce((a: number, x: any) => a + x.monto, 0);
        res.json({ total: rows.length, total_monto: totalMonto, rows });
    } catch (err: any) {
        console.error('[pending-charge-list]', err.message);
        res.status(500).json({ error: err.message });
    }
};

export const getBranchManagerDashboard = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
        const userId = req.user?.userId;
        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        const userResult = await pool.query(
            `
                SELECT u.id, u.role, u.branch_id, b.name as branch_name, b.code as branch_code, b.allowed_services as branch_allowed_services
                FROM users u
                LEFT JOIN branches b ON b.id = u.branch_id
                WHERE u.id = $1
                LIMIT 1
            `,
            [userId]
        );

        if (userResult.rows.length === 0) {
            res.status(404).json({ error: 'Usuario no encontrado' });
            return;
        }

        const user = userResult.rows[0];

        // Nombre de sucursal: priorizar la asignada; fallback a CEDIS MTY
        let targetBranchId: number | null = user.branch_id || null;
        let branchName = user.branch_name || null;
        let branchCode = user.branch_code || null;
        let branchAllowedServices: string[] = Array.isArray(user.branch_allowed_services) ? user.branch_allowed_services : [];
        if (!branchName) {
            const mtyBranch = await pool.query(
                `
                    SELECT id, name, code, allowed_services
                    FROM branches
                    WHERE UPPER(code) = 'MTY' AND is_active = TRUE
                    ORDER BY id ASC
                    LIMIT 1
                `
            );
            targetBranchId = mtyBranch.rows[0]?.id || null;
            branchName = mtyBranch.rows[0]?.name || 'CEDIS MTY';
            branchCode = mtyBranch.rows[0]?.code || 'MTY';
            branchAllowedServices = Array.isArray(mtyBranch.rows[0]?.allowed_services) ? mtyBranch.rows[0].allowed_services : [];
        }

        // En Bodega: mismo criterio que Inventario por Sucursal (status = in_stock)
        const inWarehouseResult = await pool.query(
            `
                WITH unified AS (
                    SELECT bi.status, bi.branch_id
                    FROM branch_inventory bi

                    UNION ALL

                    SELECT 'in_stock'::varchar as status, p.current_branch_id as branch_id
                    FROM packages p
                    WHERE p.current_branch_id IS NOT NULL
                      AND NOT EXISTS (
                          SELECT 1 FROM branch_inventory bi2
                          WHERE bi2.package_type = 'package' AND bi2.package_id = p.id
                      )
                )
                SELECT COUNT(*) FILTER (WHERE status = 'in_stock')::int as total
                FROM unified
                WHERE ($1::int IS NULL OR branch_id = $1)
            `,
            [targetBranchId]
        );

        // En espera: cajas en tránsito a MTY NL, separadas por origen
        //   - POBox USA (cruce desde Laredo)
        //   - Transferencias CEDIS CDMX (marítimo / aéreo China que ya salió de aduana MX)
        const waitingBoxesPoboxResult = await pool.query(
            `
                SELECT COALESCE(SUM(CASE WHEN COALESCE(p.total_boxes, 0) > 0 THEN p.total_boxes ELSE 1 END), 0)::int as total
                FROM packages p
                WHERE (p.is_master = TRUE OR p.master_id IS NULL)
                  AND p.status::text IN ('in_transit', 'in_transit_mty')
                  AND (
                    UPPER(COALESCE(p.service_type, '')) IN ('POBOX_USA', 'USA')
                    OR (p.service_type IS NULL AND p.tracking_internal LIKE 'US-%')
                  )
            `
        );

        const waitingBoxesTransferResult = await pool.query(
            `
                SELECT COALESCE(SUM(CASE WHEN COALESCE(p.total_boxes, 0) > 0 THEN p.total_boxes ELSE 1 END), 0)::int as total
                FROM packages p
                WHERE (p.is_master = TRUE OR p.master_id IS NULL)
                  AND p.status::text IN ('in_transit', 'in_transit_mty')
                  AND UPPER(COALESCE(p.service_type, '')) NOT IN ('POBOX_USA', 'USA')
                  AND NOT (p.service_type IS NULL AND p.tracking_internal LIKE 'US-%')
            `
        );

        const waitingBoxesResult = {
            rows: [{
                total: (waitingBoxesPoboxResult.rows[0]?.total || 0)
                     + (waitingBoxesTransferResult.rows[0]?.total || 0),
            }],
        };

        // En espera marítimo: solo cajas de contenedores LCL multi-cliente (WEEK)
        // que ya están en Despacho Aduanal en México. Excluye contenedores de un
        // solo cliente (FCL o LCL con client_user_id) y órdenes sin contenedor.
        const waitingMaritimeBoxesResult = await pool.query(
            `
                SELECT COALESCE(SUM(CASE WHEN COALESCE(mo.goods_num, 0) > 0 THEN mo.goods_num ELSE 1 END), 0)::int as total
                FROM maritime_orders mo
                INNER JOIN containers c ON c.id = mo.container_id
                WHERE c.type = 'LCL'
                  AND c.client_user_id IS NULL
                  AND (
                    mo.status = 'customs_mx'
                    OR LOWER(COALESCE(c.status::text, '')) IN ('customs_mx','in_customs','customs','customs_clearance')
                  )
                  AND mo.status NOT IN ('delivered', 'cancelled', 'returned')
            `
        );

        // En espera aéreo: guías AIR (AIR_CHN_MX / TDI Express) en tránsito
        const waitingAirBoxesResult = await pool.query(
            `
                SELECT COUNT(*)::int as total
                FROM packages p
                WHERE (p.is_master = TRUE OR p.master_id IS NULL)
                  AND p.status::text IN ('in_transit', 'in_transit_mty')
                  AND (
                    UPPER(COALESCE(p.service_type, '')) = 'AIR_CHN_MX'
                    OR LOWER(COALESCE(p.service_type, '')) = 'tdi_express'
                    OR p.air_source = 'tdi_express'
                  )
            `
        );

        // 📦 TDX (TDI Express) pendientes de recibir en CEDIS MTY: SOLO las cajas
        // que están EN TRÁNSITO (in_transit). El sistema distingue received_china
        // (capturado en China) de in_transit (en tránsito) — aquí contamos solo las
        // que ya van en camino y falta recibir en Monterrey.
        const waitingTdxBoxesResult = await pool.query(
            `
                SELECT COALESCE(SUM(CASE WHEN COALESCE(p.total_boxes, 0) > 0 THEN p.total_boxes ELSE 1 END), 0)::int as total
                FROM packages p
                WHERE (p.is_master = TRUE OR p.master_id IS NULL)
                  AND p.status::text IN ('in_transit', 'in_transit_mty')
                  AND (
                    LOWER(COALESCE(p.service_type, '')) = 'tdi_express'
                    OR p.air_source = 'tdi_express'
                  )
            `
        );

        // Entregas hoy: paquetes entregados hoy en ESTA sucursal.
        // ⏰ "Hoy" es el día LOCAL de México (UTC-6). La DB corre en UTC, así que
        // comparar DATE(delivered_at)=CURRENT_DATE (ambos UTC) descarta las entregas
        // de la tarde/noche local (que ya cruzaron a la fecha UTC siguiente).
        const deliveredTodayResult = await pool.query(
            `
                SELECT COUNT(*)::int as total
                FROM packages p
                WHERE (p.is_master = TRUE OR p.master_id IS NULL)
                  AND (p.delivery_status::text = 'delivered' OR p.status::text = 'delivered')
                  AND (p.delivered_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Mexico_City')::date
                      = (NOW() AT TIME ZONE 'America/Mexico_City')::date
                  AND ($1::int IS NULL OR p.current_branch_id = $1)
            `,
            [targetBranchId]
        );

        // En tránsito a ESTA sucursal: paquetes en tránsito cuyo current_branch_id
        // es el CEDIS del usuario (ej. China aéreo/marítimo ruteado a CDMX). A
        // diferencia de en_transito_pobox (que es el cruce PO Box USA→MTY, un
        // concepto solo de Monterrey), esta métrica sirve para cualquier sucursal.
        const inTransitBranchResult = await pool.query(
            `SELECT COALESCE(SUM(CASE WHEN COALESCE(p.total_boxes,0) > 0 THEN p.total_boxes ELSE 1 END),0)::int AS total
               FROM packages p
              WHERE (p.is_master = TRUE OR p.master_id IS NULL)
                AND p.status::text IN ('in_transit','in_transit_mty')
                AND $1::int IS NOT NULL AND p.current_branch_id = $1`,
            [targetBranchId]
        );

        // Retraso de cobro (alerta): paquetes recibidos en CEDIS MTY o CDMX,
        // sin pagar y con más de 30 días desde la fecha de ingreso. Ámbito por
        // sucursal del usuario (mismo criterio que la lista de detalle).
        const pendingChargeResult = await pool.query(
            `
                SELECT COUNT(*)::int as total
                FROM packages p
                WHERE (p.is_master = TRUE OR p.master_id IS NULL)
                  AND p.status::text IN ('received_mty', 'received_cdmx', 'received_cedis')
                  AND COALESCE(p.client_paid, FALSE) = FALSE
                  AND COALESCE(p.saldo_pendiente, p.assigned_cost_mxn, 0) > 0
                  AND p.tracking_internal NOT LIKE 'USK-%'
                  AND p.received_at IS NOT NULL
                  AND p.received_at < NOW() - INTERVAL '30 days'
                  AND ($1::int IS NULL OR p.current_branch_id = $1)
            `,
            [targetBranchId]
        );

        // Guías por reempacar: masters US-REPACK-* que siguen en 'received'
        // (solicitud de reempaque generada, pendiente de procesar físicamente en
        // bodega Hidalgo). Es global (PO Box USA se reempaca en Hidalgo).
        const repacksPendientesResult = await pool.query(
            `SELECT COUNT(*)::int as total
               FROM packages
              WHERE tracking_internal LIKE 'US-REPACK-%'
                AND status::text = 'received'`
        );

        // Listos para salida (PO Box / Hidalgo): mismo criterio que
        // getOutboundReadyPackages() pero solo el count. Se muestra en el
        // dashboard de Mostrador Hidalgo TX reemplazando "Entregas Hoy".
        // No aplica filtro por sucursal porque PO Box USA vive solo en Hidalgo.
        let requirePoboxInstructions = false;
        try {
            const cfg = await pool.query(
                `SELECT config_value FROM system_configurations
                 WHERE config_key = 'require_instructions_to_load_pobox' AND is_active = TRUE LIMIT 1`
            );
            requirePoboxInstructions = cfg.rows[0]?.config_value?.enabled === true;
        } catch { /* tabla puede no existir */ }
        const outboundInstructionsFilter = requirePoboxInstructions
            ? `AND (
                COALESCE(p.needs_instructions, TRUE) = FALSE
                OR p.instructions_assigned_at IS NOT NULL
                OR p.delivery_address_id IS NOT NULL
                OR p.assigned_address_id IS NOT NULL
              )`
            : '';
        const outboundReadyResult = await pool.query(
            `SELECT COUNT(*)::int AS total
               FROM packages p
               LEFT JOIN packages master ON p.master_id = master.id
              WHERE p.tracking_internal LIKE 'US-%'
                AND p.status IN ('received', 'reempacado')
                ${outboundInstructionsFilter}
                AND (
                  p.tracking_internal LIKE 'US-REPACK-%'
                  OR (p.master_id IS NOT NULL AND master.tracking_internal NOT LIKE 'US-REPACK-%')
                  OR (p.is_master = FALSE AND p.master_id IS NULL)
                  OR (p.is_master = TRUE AND COALESCE(p.total_boxes, 1) <= 1 AND p.tracking_internal NOT LIKE 'US-REPACK-%')
                )`
        );

        // Financiero real (si existen tablas de tesorería)
        let ingresosHoy = 0;
        let ingresosMes = 0;
        let saldoCaja = 0;
        try {
            const monthFinance = await pool.query(
                `
                    SELECT
                      COALESCE(SUM(CASE WHEN mf.tipo_movimiento = 'ingreso' AND (mf.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Mexico_City')::date = (NOW() AT TIME ZONE 'America/Mexico_City')::date THEN mf.monto ELSE 0 END), 0) as ingresos_hoy,
                      COALESCE(SUM(CASE WHEN mf.tipo_movimiento = 'ingreso' AND DATE_TRUNC('month', mf.created_at) = DATE_TRUNC('month', CURRENT_DATE) THEN mf.monto ELSE 0 END), 0) as ingresos_mes
                    FROM movimientos_financieros mf
                    WHERE mf.status = 'confirmado'
                `
            );

            const cashResult = await pool.query(
                `
                    SELECT COALESCE(SUM(b.saldo_actual), 0) as saldo_caja
                    FROM billeteras_sucursal b
                    WHERE b.is_active = TRUE
                `
            );

            ingresosHoy = parseFloat(monthFinance.rows[0]?.ingresos_hoy || 0) || 0;
            ingresosMes = parseFloat(monthFinance.rows[0]?.ingresos_mes || 0) || 0;
            saldoCaja = parseFloat(cashResult.rows[0]?.saldo_caja || 0) || 0;
        } catch {
            ingresosHoy = 0;
            ingresosMes = 0;
            saldoCaja = 0;
        }

        // Cuentas por cobrar: suma de saldos pendientes en CEDIS MTY
        const accountsReceivableResult = await pool.query(
            `
                SELECT COALESCE(SUM(COALESCE(p.saldo_pendiente, p.assigned_cost_mxn, 0)), 0) as total
                FROM packages p
                WHERE (p.is_master = TRUE OR p.master_id IS NULL)
                  AND (
                        p.status::text IN ('received_mty', 'received_cedis')
                        OR (p.status::text = 'received' AND p.dispatched_at IS NOT NULL)
                      )
                  AND COALESCE(p.client_paid, FALSE) = FALSE
            `
        );

        // Operaciones del día
        const operationsResult = await pool.query(
            `
                SELECT
                  COUNT(*) FILTER (WHERE (p.received_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Mexico_City')::date = (NOW() AT TIME ZONE 'America/Mexico_City')::date)::int as recepciones_hoy,
                  COUNT(*) FILTER (WHERE (p.dispatched_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Mexico_City')::date = (NOW() AT TIME ZONE 'America/Mexico_City')::date)::int as despachos_hoy,
                  COUNT(*) FILTER (WHERE p.status::text IN ('processing', 'customs', 'reempacado'))::int as consolidaciones_pendientes
                FROM packages p
                WHERE (p.is_master = TRUE OR p.master_id IS NULL)
            `
        );

        // Totales históricos: base del sistema anterior + conteo actual del sistema nuevo
        const BASE_USA          = 28901;
        const BASE_TDI          = 65591;
        const BASE_DHL          = 31100;
        const BASE_TDI_EXPRESS  = 1661;
        const BASE_MARITIMO     = 1736;
        const BASE_CONTENEDORES = 0; // Contenedores son 100% del sistema nuevo

        const totalesResult = await pool.query(`
            SELECT
              (${BASE_USA}          + (SELECT COUNT(*)::int FROM packages
               WHERE service_type = 'POBOX_USA'
                  OR (service_type IS NULL AND tracking_internal LIKE 'US-%'))) as usa,
              (${BASE_TDI}          + (SELECT COUNT(*)::int FROM china_receipts)) as tdi,
              (${BASE_DHL}          + (SELECT COUNT(*)::int FROM packages WHERE service_type = 'AA_DHL')) as dhl,
              (${BASE_TDI_EXPRESS}  + (SELECT COUNT(*)::int FROM packages WHERE air_source = 'tdi_express' AND is_master = true)) as tdi_express,
              (${BASE_MARITIMO}     + (SELECT COUNT(*)::int FROM maritime_shipments)) as maritimo,
              (${BASE_CONTENEDORES} + (SELECT COUNT(*)::int FROM containers)) as contenedores,
              (SELECT COUNT(*)::int FROM containers
                WHERE reference_code IS NULL OR TRIM(reference_code) = '') as contenedores_sin_referencia,
              (SELECT COUNT(*)::int FROM china_receipts cr
                WHERE COALESCE(
                  NULLIF(cr.international_tracking, ''),
                  (SELECT p.international_tracking FROM packages p
                    WHERE p.china_receipt_id = cr.id
                      AND p.international_tracking IS NOT NULL
                      AND p.international_tracking <> '' LIMIT 1)
                ) IS NULL) as guias_air_sin_awb
        `);
        const tot = totalesResult.rows[0] || {};

        // Equipo (solo sucursal del gerente y con checador real)
        const branchId = user.branch_id || null;
        
        let empleadosActivos = 0;
        let enTurno = 0;
        
        if (branchId) {
            const teamResult = await pool.query(
                `
                    SELECT
                      COUNT(*)::int as total_activos
                    FROM users u
                    WHERE u.role IN ('branch_manager', 'counter_staff', 'warehouse_ops', 'repartidor', 'customer_service')
                      AND COALESCE(u.is_blocked, FALSE) = FALSE
                      AND u.branch_id = $1
                `,
                [branchId]
            );
            
            empleadosActivos = teamResult.rows[0]?.total_activos || 0;
            
            const turnoResult = await pool.query(
                `
                    SELECT COUNT(DISTINCT u.id)::int as total_en_turno
                    FROM users u
                    INNER JOIN attendance_logs al ON al.user_id = u.id
                    WHERE u.role IN ('branch_manager', 'counter_staff', 'warehouse_ops', 'repartidor', 'customer_service')
                      AND COALESCE(u.is_blocked, FALSE) = FALSE
                      AND u.branch_id = $1
                      AND al.date = CURRENT_DATE
                      AND al.check_in_time IS NOT NULL
                      AND al.check_out_time IS NULL
                `,
                [branchId]
            );
            
            enTurno = turnoResult.rows[0]?.total_en_turno || 0;
        }

        // 🎫 Tickets ABIERTOS del departamento de soporte de esta sucursal (CEDIS).
        // Mismo mapeo que la web/app: MTY→'CEDIS MTY', CDMX→'CEDIS CDMX', USA→'CEDIS USA'.
        let ticketsAbiertos = 0;
        try {
            const c = String(branchCode || '').toUpperCase();
            const n = String(branchName || '').toUpperCase();
            let deptName: string | null = null;
            if (c === 'MTY' || n.includes('MTY') || n.includes('MONTERREY')) deptName = 'CEDIS MTY';
            else if (c === 'CDMX' || n.includes('CDMX') || n.includes('CIUDAD DE MEXICO') || n.includes('CIUDAD DE MÉXICO')) deptName = 'CEDIS CDMX';
            else if (c === 'TX' || c === 'USA' || n.includes('HIDALGO') || n.includes('TEXAS') || n.includes('USA')) deptName = 'CEDIS USA';
            if (deptName) {
                const tk = await pool.query(
                    `SELECT COUNT(*)::int AS n FROM support_tickets t
                       JOIN support_departments d ON d.id = t.department_id
                      WHERE d.name = $1 AND t.status::text NOT IN ('resolved','closed')`,
                    [deptName]
                );
                ticketsAbiertos = parseInt(tk.rows[0]?.n || 0) || 0;
            }
        } catch (e: any) { console.warn('[branch-dashboard] tickets abiertos:', e?.message); }

        res.json({
            tickets_abiertos: ticketsAbiertos,
            sucursal: {
                nombre: branchName || 'CEDIS MTY',
                codigo: branchCode || 'MTY',
                allowed_services: branchAllowedServices,
            },
            paquetes: {
                en_bodega: parseInt(inWarehouseResult.rows[0]?.total || 0) || 0,
                en_transito: parseInt(waitingBoxesResult.rows[0]?.total || 0) || 0,
                en_espera_cajas: parseInt(waitingBoxesResult.rows[0]?.total || 0) || 0,
                en_transito_pobox: parseInt(waitingBoxesPoboxResult.rows[0]?.total || 0) || 0,
                en_transito_branch: parseInt(inTransitBranchResult.rows[0]?.total || 0) || 0,
                en_transito_transfer_cdmx: parseInt(waitingBoxesTransferResult.rows[0]?.total || 0) || 0,
                tdx_por_recibir: parseInt(waitingTdxBoxesResult.rows[0]?.total || 0) || 0,
                en_espera_maritimo: parseInt(waitingMaritimeBoxesResult.rows[0]?.total || 0) || 0,
                en_espera_aereo: parseInt(waitingAirBoxesResult.rows[0]?.total || 0) || 0,
                entregados_hoy: parseInt(deliveredTodayResult.rows[0]?.total || 0) || 0,
                pendientes_cobro: parseInt(pendingChargeResult.rows[0]?.total || 0) || 0,
                repacks_pendientes: parseInt(repacksPendientesResult.rows[0]?.total || 0) || 0,
                listos_salida: parseInt(outboundReadyResult.rows[0]?.total || 0) || 0,
            },
            financiero: {
                ingresos_hoy: ingresosHoy,
                ingresos_mes: ingresosMes,
                saldo_caja: saldoCaja,
                cuentas_por_cobrar: parseFloat(accountsReceivableResult.rows[0]?.total || 0) || 0,
            },
            operaciones: {
                recepciones_hoy: parseInt(operationsResult.rows[0]?.recepciones_hoy || 0) || 0,
                despachos_hoy: parseInt(operationsResult.rows[0]?.despachos_hoy || 0) || 0,
                consolidaciones_pendientes: parseInt(operationsResult.rows[0]?.consolidaciones_pendientes || 0) || 0,
            },
            equipo: {
                empleados_activos: empleadosActivos,
                en_turno: enTurno,
            },
            totales_historicos: {
                usa: parseInt(tot.usa || 0) || 0,
                tdi: parseInt(tot.tdi || 0) || 0,
                dhl: parseInt(tot.dhl || 0) || 0,
                tdi_express: parseInt(tot.tdi_express || 0) || 0,
                maritimo: parseInt(tot.maritimo || 0) || 0,
                contenedores: parseInt(tot.contenedores || 0) || 0,
                contenedores_sin_referencia: parseInt(tot.contenedores_sin_referencia || 0) || 0,
                guias_air_sin_awb: parseInt(tot.guias_air_sin_awb || 0) || 0,
            },
        });
    } catch (error) {
        console.error('Error al obtener dashboard branch manager:', error);
        // Fallback seguro para evitar pantalla en blanco en frontend
        res.status(200).json({
            sucursal: {
                nombre: 'CEDIS MTY',
                codigo: 'MTY',
            },
            paquetes: {
                en_bodega: 0,
                en_transito: 0,
                en_espera_cajas: 0,
                en_transito_pobox: 0,
                en_transito_branch: 0,
                en_transito_transfer_cdmx: 0,
                tdx_por_recibir: 0,
                en_espera_maritimo: 0,
                en_espera_aereo: 0,
                entregados_hoy: 0,
                pendientes_cobro: 0,
            },
            financiero: {
                ingresos_hoy: 0,
                ingresos_mes: 0,
                saldo_caja: 0,
                cuentas_por_cobrar: 0,
            },
            operaciones: {
                recepciones_hoy: 0,
                despachos_hoy: 0,
                consolidaciones_pendientes: 0,
            },
            equipo: {
                empleados_activos: 0,
                en_turno: 0,
            },
            totales_historicos: {
                usa: 0,
                tdi: 0,
                dhl: 0,
                tdi_express: 0,
                maritimo: 0,
                contenedores: 0,
                contenedores_sin_referencia: 0,
                guias_air_sin_awb: 0,
            },
            warning: 'dashboard_fallback',
        });
    }
};

// ============ CAMBIAR CONTRASEÑA (Obligatorio en primer login) ============
// ============================================
// FORGOT PASSWORD / RESET PASSWORD
// ============================================
//
// Flujo:
//   1. Cliente pega su email a POST /api/auth/forgot-password
//   2. Si existe, generamos token aleatorio (32 bytes hex) y lo
//      guardamos hasheado con SHA-256 en password_reset_token con
//      expiración de 1h. SIEMPRE respondemos 200 (no filtrar
//      existencia de emails — protección contra enumeración).
//   3. Email lleva el token plano en URL: /reset-password?token=...
//   4. Cliente postea { token, newPassword } a POST /api/auth/reset-password
//   5. Validamos hash + expiración, hasheamos la nueva pass con bcrypt
//      y limpiamos el token.

const PASSWORD_RESET_TTL_MIN = 60;

let columnsMigrationDone = false;
const ensureResetColumns = async (): Promise<void> => {
    if (columnsMigrationDone) return;
    try {
        await pool.query(`
            ALTER TABLE users
            ADD COLUMN IF NOT EXISTS password_reset_token VARCHAR(128),
            ADD COLUMN IF NOT EXISTS password_reset_expires_at TIMESTAMPTZ
        `);
        columnsMigrationDone = true;
    } catch (err) {
        console.error('No se pudieron crear columnas password_reset_*:', err);
    }
};

const hashToken = (raw: string): string =>
    crypto.createHash('sha256').update(raw).digest('hex');

export const forgotPassword = async (req: Request, res: Response): Promise<void> => {
    try {
        await ensureResetColumns();
        const email = String(req.body?.email || '').trim().toLowerCase();
        if (!email || !email.includes('@')) {
            res.status(400).json({ error: 'Email inválido' });
            return;
        }

        const userRes = await pool.query(
            'SELECT id, email, full_name FROM users WHERE LOWER(email) = $1 LIMIT 1',
            [email]
        );

        // Decisión de producto (sobre seguridad): el cliente prefiere
        // decirle al usuario explícitamente cuando el correo no está
        // registrado en lugar de mostrar siempre el mismo mensaje
        // genérico. Pierde la protección anti-enumeración, gana
        // claridad para el usuario.
        if (userRes.rows.length === 0) {
            console.log(`[forgot-password] email no registrado: ${email}`);
            res.status(404).json({ error: 'Ese correo no está registrado en EntregaX' });
            return;
        }

        const user = userRes.rows[0];
        const rawToken = crypto.randomBytes(32).toString('hex');
        const tokenHash = hashToken(rawToken);
        const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MIN * 60_000);

        await pool.query(
            `UPDATE users
             SET password_reset_token = $1,
                 password_reset_expires_at = $2
             WHERE id = $3`,
            [tokenHash, expiresAt, user.id]
        );

        // Enviar email — si SES no está configurado, sendPasswordResetEmail
        // loguea warning y regresa { ok: false }, pero al cliente no le
        // decimos para no romper la experiencia.
        const result = await sendPasswordResetEmail(user.email, user.full_name || '', rawToken);
        if (!result.ok) {
            console.warn(`[forgot-password] email falló para ${user.email}: ${result.error}`);
        }

        res.json({ ok: true });
    } catch (err: any) {
        console.error('Error en forgotPassword:', err);
        res.status(500).json({ error: 'Error al procesar solicitud' });
    }
};

export const resetPassword = async (req: Request, res: Response): Promise<void> => {
    try {
        await ensureResetColumns();
        const token = String(req.body?.token || '').trim();
        const newPassword = String(req.body?.newPassword || '');

        if (!token) { res.status(400).json({ error: 'Token requerido' }); return; }
        if (newPassword.length < 8) {
            res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres' });
            return;
        }

        const tokenHash = hashToken(token);

        const userRes = await pool.query(
            `SELECT id, email, password_reset_expires_at
             FROM users
             WHERE password_reset_token = $1
             LIMIT 1`,
            [tokenHash]
        );

        if (userRes.rows.length === 0) {
            res.status(400).json({ error: 'Token inválido' });
            return;
        }

        const user = userRes.rows[0];
        const expiresAt = user.password_reset_expires_at
            ? new Date(user.password_reset_expires_at)
            : null;
        if (!expiresAt || expiresAt.getTime() < Date.now()) {
            res.status(400).json({ error: 'El link expiró. Solicita uno nuevo.' });
            return;
        }

        const hashed = await bcrypt.hash(newPassword, 10);
        await pool.query(
            `UPDATE users
             SET password = $1,
                 password_reset_token = NULL,
                 password_reset_expires_at = NULL,
                 must_change_password = false
             WHERE id = $2`,
            [hashed, user.id]
        );

        res.json({ ok: true });
    } catch (err: any) {
        console.error('Error en resetPassword:', err);
        res.status(500).json({ error: 'Error al cambiar contraseña' });
    }
};

export const changePassword = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as AuthRequest;
        const userId = authReq.user?.userId;
        const { currentPassword, newPassword } = req.body;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        if (!currentPassword || !newPassword) {
            res.status(400).json({ error: 'Contraseña actual y nueva son requeridas' });
            return;
        }

        // Validar que la nueva contraseña no sea la contraseña por defecto
        if (newPassword === DEFAULT_PASSWORD) {
            res.status(400).json({ error: 'No puedes usar la contraseña por defecto. Elige una contraseña diferente.' });
            return;
        }

        // Validar longitud mínima
        if (newPassword.length < 6) {
            res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
            return;
        }

        // Obtener usuario actual
        const userQuery = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
        
        if (userQuery.rows.length === 0) {
            res.status(404).json({ error: 'Usuario no encontrado' });
            return;
        }

        const user = userQuery.rows[0];

        // Verificar contraseña actual
        const validPassword = await bcrypt.compare(currentPassword, user.password);
        
        if (!validPassword) {
            res.status(401).json({ error: 'La contraseña actual es incorrecta' });
            return;
        }

        // Encriptar nueva contraseña
        const saltRounds = 10;
        const hashedNewPassword = await bcrypt.hash(newPassword, saltRounds);

        // Actualizar contraseña y quitar flag de cambio obligatorio
        await pool.query(
            'UPDATE users SET password = $1, must_change_password = false WHERE id = $2',
            [hashedNewPassword, userId]
        );

        res.json({
            success: true,
            message: '✅ Contraseña actualizada correctamente'
        });

    } catch (error) {
        console.error('Error al cambiar contraseña:', error);
        res.status(500).json({ error: 'Error al cambiar contraseña' });
    }
};

// ============ OBTENER LISTA DE ASESORES ============
export const getAdvisors = async (req: Request, res: Response): Promise<void> => {
    try {
        // Obtener todos los asesores y sub-asesores activos
        const result = await pool.query(`
            SELECT 
                u.id, 
                u.full_name, 
                u.email, 
                u.referral_code,
                (SELECT COUNT(*) FROM users WHERE referred_by_id = u.id) as clients_count
            FROM users u
            WHERE u.role IN ('advisor', 'sub_advisor')
            ORDER BY u.full_name ASC
        `);

        res.json({ advisors: result.rows });
    } catch (error) {
        console.error('Error al obtener asesores:', error);
        res.status(500).json({ error: 'Error al obtener asesores' });
    }
};

// ============ OBTENER MI ASESOR ACTUAL ============
export const getMyAdvisor = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as any;
        const userId = authReq.user?.userId;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        // Obtener el asesor referido del usuario
        const result = await pool.query(`
            SELECT 
                a.id, 
                a.full_name, 
                a.email, 
                a.referral_code
            FROM users u
            JOIN users a ON u.referred_by_id = a.id
            WHERE u.id = $1
        `, [userId]);

        if (result.rows.length === 0) {
            res.json({ advisor: null });
            return;
        }

        res.json({ advisor: result.rows[0] });
    } catch (error) {
        console.error('Error al obtener asesor:', error);
        res.status(500).json({ error: 'Error al obtener asesor' });
    }
};

// ============ ACTUALIZAR PERFIL (TELÉFONO Y REF) ============
export const updateProfile = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as any;
        const userId = authReq.user?.userId;
        const { phone, referralCode, password, twoFactorCode } = req.body;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        // Obtener usuario actual
        const userResult = await pool.query(
            'SELECT * FROM users WHERE id = $1',
            [userId]
        );

        if (userResult.rows.length === 0) {
            res.status(404).json({ error: 'Usuario no encontrado' });
            return;
        }

        const user = userResult.rows[0];

        // Si se actualiza el teléfono, requiere verificación de contraseña
        if (phone !== undefined) {
            if (!password) {
                res.status(400).json({ error: 'Contraseña requerida para actualizar teléfono' });
                return;
            }

            // Verificar contraseña
            const passwordValid = await bcrypt.compare(password, user.password);
            if (!passwordValid) {
                res.status(401).json({ error: 'Contraseña incorrecta' });
                return;
            }

            // Verificar 2FA si está habilitado
            if (user.two_factor_enabled) {
                if (!twoFactorCode) {
                    res.status(400).json({ error: 'Código 2FA requerido' });
                    return;
                }

                // Verificar código 2FA
                const codeResult = await pool.query(
                    'SELECT * FROM two_factor_codes WHERE user_id = $1 AND code = $2 AND expires_at > NOW() AND used = false',
                    [userId, twoFactorCode]
                );

                if (codeResult.rows.length === 0) {
                    res.status(401).json({ error: 'Código 2FA inválido o expirado' });
                    return;
                }

                // Marcar código como usado
                await pool.query(
                    'UPDATE two_factor_codes SET used = true WHERE id = $1',
                    [codeResult.rows[0].id]
                );
            }

            // Cooldown: 30 días entre cambios de teléfono
            const cooldownRes = await pool.query(
                `SELECT last_phone_changed_at, last_email_changed_at FROM users WHERE id = $1`, [userId]
            );
            const { last_phone_changed_at, last_email_changed_at } = cooldownRes.rows[0] || {};
            const daysSince = (d: any) => d ? (Date.now() - new Date(d).getTime()) / (1000 * 60 * 60 * 24) : null;
            const dPhone = daysSince(last_phone_changed_at);
            const dEmail = daysSince(last_email_changed_at);
            const COOLDOWN = 30;
            if (dPhone !== null && dPhone < COOLDOWN) {
                res.status(429).json({ error: `Debes esperar ${Math.ceil(COOLDOWN - dPhone)} día(s) para volver a cambiar el teléfono`, cooldownDays: Math.ceil(COOLDOWN - dPhone) });
                return;
            }
            if (dEmail !== null && dEmail < COOLDOWN) {
                res.status(429).json({ error: `Cambiaste tu correo recientemente. Debes esperar ${Math.ceil(COOLDOWN - dEmail)} día(s)`, cooldownDays: Math.ceil(COOLDOWN - dEmail) });
                return;
            }

            // Actualizar teléfono + timestamp
            await pool.query(
                'UPDATE users SET phone = $1, last_phone_changed_at = NOW() WHERE id = $2',
                [phone, userId]
            );

            // Notificaciones asíncronas (no bloquean la respuesta)
            const { notifyPhoneChanged } = await import('./accountSecurityController');
            notifyPhoneChanged(userId, phone, user.email, user.full_name).catch(() => {});
        }

        // Actualizar código de referencia propio
        if (referralCode !== undefined) {
            // Verificar que el código no esté en uso
            const codeCheck = await pool.query(
                'SELECT id FROM users WHERE referral_code = $1 AND id != $2',
                [referralCode.toUpperCase(), userId]
            );

            if (codeCheck.rows.length > 0) {
                res.status(400).json({ error: 'Código de referencia ya en uso' });
                return;
            }

            await pool.query(
                'UPDATE users SET referral_code = $1 WHERE id = $2',
                [referralCode.toUpperCase(), userId]
            );
        }

        // Actualizar RFC
        const { rfc } = req.body;
        if (rfc !== undefined) {
            await pool.query(
                'UPDATE users SET rfc = $1 WHERE id = $2',
                [rfc.toUpperCase().trim(), userId]
            );
        }

        // Obtener usuario actualizado
        const updatedUser = await pool.query(
            'SELECT id, full_name, email, phone, referral_code, rfc FROM users WHERE id = $1',
            [userId]
        );

        res.json({ 
            success: true,
            message: 'Perfil actualizado correctamente',
            user: updatedUser.rows[0]
        });
    } catch (error) {
        console.error('Error al actualizar perfil:', error);
        res.status(500).json({ error: 'Error al actualizar perfil' });
    }
};

// ============ ACTUALIZAR FOTO DE PERFIL ============
export const updateProfilePhoto = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as any;
        const userId = authReq.user?.userId;
        const { photo } = req.body; // base64 string or null

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        // Validar tamaño si es base64 (máx ~2MB)
        if (photo && photo.length > 3 * 1024 * 1024) {
            res.status(400).json({ error: 'La imagen es demasiado grande (máx 2MB)' });
            return;
        }

        // La foto se guarda en S3 y redimensionada a tamaño de avatar, NO como
        // base64 en la columna: un data-URI de varios MB por usuario hacía que
        // las listas que reincrustan avatares (p. ej. /api/tasks/mine) pesaran
        // decenas de MB por carga.
        const stored = photo ? await persistAvatarBase64ToS3(photo, `avatars/user-${userId}`) : null;

        await pool.query(
            'UPDATE users SET profile_photo_url = $1 WHERE id = $2',
            [stored || null, userId]
        );

        res.json({ success: true, message: 'Foto de perfil actualizada' });
    } catch (error) {
        console.error('Error al actualizar foto de perfil:', error);
        res.status(500).json({ error: 'Error al actualizar foto de perfil' });
    }
};

// ============ ASIGNAR ASESOR ============
export const assignAdvisor = async (req: Request, res: Response): Promise<void> => {
    try {
        const authReq = req as any;
        const userId = authReq.user?.userId;
        const { advisorId } = req.body;

        if (!userId) {
            res.status(401).json({ error: 'No autenticado' });
            return;
        }

        if (!advisorId) {
            res.status(400).json({ error: 'ID de asesor requerido' });
            return;
        }

        // Verificar que el asesor existe y es válido
        const advisorCheck = await pool.query(
            "SELECT id, full_name, role FROM users WHERE id = $1 AND role IN ('advisor', 'sub_advisor')",
            [advisorId]
        );

        if (advisorCheck.rows.length === 0) {
            res.status(404).json({ error: 'Asesor no encontrado' });
            return;
        }

        // Actualizar el asesor del usuario
        await pool.query(
            'UPDATE users SET referred_by_id = $1 WHERE id = $2',
            [advisorId, userId]
        );

        res.json({ 
            success: true,
            message: `${advisorCheck.rows[0].full_name} ahora es tu asesor`,
            advisor: advisorCheck.rows[0]
        });
    } catch (error) {
        console.error('Error al asignar asesor:', error);
        res.status(500).json({ error: 'Error al asignar asesor' });
    }
};

// ============ ACTUALIZAR USUARIO (Admin) ============
export const updateUser = async (req: Request, res: Response): Promise<void> => {
    try {
        const { id } = req.params;
        const { full_name, email, role, box_id, phone, advisor_id } = req.body;

        if (!id) {
            res.status(400).json({ error: 'ID de usuario requerido' });
            return;
        }

        // Verificar que el usuario existe
        const userCheck = await pool.query('SELECT id, role FROM users WHERE id = $1', [id]);
        if (userCheck.rows.length === 0) {
            res.status(404).json({ error: 'Usuario no encontrado' });
            return;
        }

        // Construir query dinámicamente según campos proporcionados
        const updates: string[] = [];
        const values: any[] = [];
        let paramCount = 1;

        if (full_name !== undefined) {
            updates.push(`full_name = $${paramCount++}`);
            values.push(full_name);
        }
        if (email !== undefined) {
            updates.push(`email = $${paramCount++}`);
            values.push(email);
        }
        if (role !== undefined) {
            // Validar que sea un rol válido
            const validRoles = ['super_admin', 'admin', 'director', 'branch_manager', 'accountant', 'abogado', 'customer_service', 
                               'counter_staff', 'warehouse_ops', 'monitoreo', 'advisor', 'sub_advisor', 'repartidor', 'client'];
            if (!validRoles.includes(role)) {
                res.status(400).json({ error: 'Rol no válido' });
                return;
            }
            updates.push(`role = $${paramCount++}`);
            values.push(role);
            // 📏 Regla de negocio: un ASESOR (advisor) es de nivel superior y NO
            // tiene líder. Al promover a alguien a 'advisor' se le quita el líder
            // (referred_by_id) para que empiece a ganar la comisión COMPLETA (sin
            // split 50/50). Un 'sub_advisor' sí conserva su líder.
            if (role === 'advisor') {
                updates.push(`referred_by_id = NULL`);
            }
        }
        if (box_id !== undefined) {
            updates.push(`box_id = $${paramCount++}`);
            values.push(box_id);
        }
        if (phone !== undefined) {
            updates.push(`phone = $${paramCount++}`);
            values.push(phone);
            // Si el teléfono cambia desde admin, el flag de verificación
            // debe resetearse: el dueño tendrá que reverificar el nuevo
            // número antes de poder usarlo para login OTP / 2FA.
            updates.push(`phone_verified = $${paramCount++}`);
            values.push(false);
        }
        // Actualizar advisor_id (puede ser null para quitar el asesor)
        if (advisor_id !== undefined) {
            updates.push(`advisor_id = $${paramCount++}`);
            values.push(advisor_id || null);
        }

        if (updates.length === 0) {
            res.status(400).json({ error: 'No se proporcionaron campos para actualizar' });
            return;
        }

        // Agregar ID al final de los valores
        values.push(id);

        const query = `
            UPDATE users 
            SET ${updates.join(', ')}
            WHERE id = $${paramCount}
            RETURNING id, full_name, email, role, box_id, phone, created_at
        `;

        const result = await pool.query(query, values);

        // Auto-reclamar paquetes huérfanos: si se asignó/cambió box_id, todos los
        // packages con ese box_id y user_id=NULL pasan a pertenecer a este usuario.
        if (box_id !== undefined && box_id) {
          try {
            // Reclama TODO lo que traiga ese casillero, no solo packages: las
            // guías DHL quedaban fuera y el cliente no las veía (tarea 571).
            const { reconcileOrphanShipments } = await import('./boxLinkReconcile');
            const enlazados = await reconcileOrphanShipments(box_id);
            const total = Object.values(enlazados).reduce((a, b) => a + b, 0);
            if (total > 0) {
              console.log(`[updateUser] Enlazados ${total} envíos huérfanos para user ${id} (box_id=${box_id}):`, enlazados);
            }
          } catch (claimErr) {
            console.error('[updateUser] Error reclamando paquetes huérfanos:', claimErr);
          }
        }

        res.json({ 
            success: true,
            message: 'Usuario actualizado correctamente',
            user: result.rows[0]
        });
    } catch (error) {
        console.error('Error al actualizar usuario:', error);
        res.status(500).json({ error: 'Error al actualizar usuario' });
    }
};

// ============ DASHBOARD COUNTER STAFF (Mostrador) ============
export const getCounterStaffDashboard = async (req: Request, res: Response): Promise<void> => {
    try {
        // 🏢 Cada mostrador ve SU cola, no la del pais.
        //
        // Este handler se servia con `_req`: tiraba el usuario y contaba sobre
        // toda la empresa. Medido el 18-nov-2026, el mostrador de CDMX tenia
        // enfrente 172 packing lists de Bodega China, 3 cajas TDI en China,
        // 21 cajas PO Box en la bodega de Estados Unidos y las 7 entregas de
        // mostrador de Hidalgo TX. Ni una fila suya.
        //
        // El carril va por la sucursal de quien entra, porque la caja no trae
        // sucursal mientras sigue en la bodega de origen (carrilDeMostrador.ts).
        const carril = await carrilDe(pool, req);
        // Stats de entregas
        const deliveryStatsResult = await pool.query(`
            SELECT 
                COUNT(*) FILTER (WHERE status = 'ready_pickup') as pendientes,
                COUNT(*) FILTER (WHERE status = 'delivered' AND DATE(delivered_at) = CURRENT_DATE) as realizadas_hoy,
                COUNT(*) FILTER (WHERE status = 'ready_pickup' AND received_at < NOW() - INTERVAL '4 hours') as en_espera
            FROM packages
            WHERE (is_master = true OR master_id IS NULL)
        `);
        const deliveryStats = deliveryStatsResult.rows[0];

        // Stats de cobros
        const cobrosStatsResult = await pool.query(`
            SELECT 
                COUNT(*) FILTER (WHERE saldo_pendiente > 0 AND status NOT IN ('delivered')) as pendientes,
                COUNT(*) FILTER (WHERE DATE(updated_at) = CURRENT_DATE AND saldo_pendiente = 0) as cobrados_hoy,
                COALESCE(SUM(assigned_cost_mxn) FILTER (WHERE DATE(updated_at) = CURRENT_DATE AND saldo_pendiente = 0), 0) as monto_cobrado
            FROM packages
            WHERE (is_master = true OR master_id IS NULL)
        `);
        const cobrosStats = cobrosStatsResult.rows[0];

        // Stats de recepciones
        const recepcionStatsResult = await pool.query(`
            SELECT 
                COUNT(*) FILTER (WHERE DATE(received_at) = CURRENT_DATE) as hoy,
                COUNT(*) FILTER (WHERE status = 'received' AND needs_instructions = true) as por_registrar
            FROM packages
            WHERE (is_master = true OR master_id IS NULL)
        `);
        const recepcionStats = recepcionStatsResult.rows[0];

        // Stats TDI Express para bodega China: cajas listas para envío
        // (received_china con instrucciones) y guías pendientes de tracking DHL
        // (en tránsito sin AWB asignado).
        const tdiStatsResult = carril.china ? await pool.query(`
            SELECT
              (SELECT COUNT(*) FROM packages c LEFT JOIN packages m ON m.id = c.master_id
                 WHERE c.air_source = 'tdi_express' AND COALESCE(c.is_master, false) = false
                   AND c.status::text = 'received_china'
                   AND (c.assigned_address_id IS NOT NULL OR m.assigned_address_id IS NOT NULL)) AS listas_envio,
              (SELECT COUNT(*) FROM packages m
                 WHERE m.air_source = 'tdi_express' AND m.is_master = true
                   AND (m.status::text = 'in_transit'
                        OR EXISTS (SELECT 1 FROM packages c WHERE c.master_id = m.id AND c.status::text = 'in_transit'))
                   AND NULLIF(TRIM(COALESCE(m.international_tracking, '')), '') IS NULL) AS pdte_tracking
        `) : { rows: [{ listas_envio: 0, pdte_tracking: 0 }] };
        const tdiStats = tdiStatsResult.rows[0];

        // Lista de cajas TDI listas para envío a México (received_china CON
        // instrucciones) — para el panel de bodega China.
        let dhlReadyBoxes: any[] = [];
        if (carril.china) try {
            const dr = await pool.query(`
                SELECT c.id, c.tracking_internal AS tracking, c.box_id,
                       u.full_name AS client_name,
                       COALESCE(c.air_chargeable_weight, c.weight, 0) AS weight,
                       c.received_at
                FROM packages c
                LEFT JOIN packages m ON m.id = c.master_id
                LEFT JOIN users u ON u.id = c.user_id
                WHERE c.air_source = 'tdi_express' AND COALESCE(c.is_master, false) = false
                  AND c.status::text = 'received_china'
                  AND (c.assigned_address_id IS NOT NULL OR m.assigned_address_id IS NOT NULL)
                ORDER BY c.received_at DESC NULLS LAST, c.id DESC
                LIMIT 100
            `);
            dhlReadyBoxes = dr.rows.map((r: any) => ({
                id: r.id,
                tracking: r.tracking,
                box_id: r.box_id || null,
                client_name: r.client_name || null,
                weight: parseFloat(r.weight) || 0,
            }));
        } catch (e: any) {
            console.warn('[getCounterStaffDashboard] dhlReadyBoxes:', e?.message);
        }

        // Bodega China: LOG marítimos "Recibido en China" pendientes de Packing List
        // y operaciones XPay híbridas en estado "solicitada" (pendientes de pago a proveedor).
        let bodegaChinaStats = { log_pdte_packing: 0, xpay_pdte_proveedor: 0 };
        if (carril.china) try {
            const bc = await pool.query(`
                SELECT
                  (SELECT COUNT(*) FROM maritime_orders
                     WHERE status = 'received_china'
                       AND (packing_list_url IS NULL OR packing_list_url = '')) AS log_pdte_packing,
                  (SELECT COUNT(*) FROM entangled_payment_requests
                     WHERE estatus_global = 'solicitada' AND es_hibrida IS TRUE) AS xpay_pdte_proveedor
            `);
            bodegaChinaStats = {
                log_pdte_packing: parseInt(bc.rows[0].log_pdte_packing) || 0,
                xpay_pdte_proveedor: parseInt(bc.rows[0].xpay_pdte_proveedor) || 0,
            };
        } catch (e: any) {
            console.warn('[getCounterStaffDashboard] bodega china stats:', e?.message);
        }

        // Paquetes listos para entrega (ready_pickup).
        //
        // Se acotan a la sucursal de quien pregunta. Las que siguen SIN
        // sucursal son las que no han aterrizado en Mexico —hoy las 7 son de
        // Hidalgo TX— y esas solo las ve el carril de PO Box. Una cuenta sin
        // sucursal (o quien manda arriba de todas) sigue viendolas completas.
        const pickupParams: any[] = [];
        let pickupFiltro = '';
        if (carril.branchId !== null) {
            pickupParams.push(carril.branchId);
            pickupFiltro = carril.usa
                ? `AND (p.current_branch_id = $1 OR p.current_branch_id IS NULL)`
                : `AND p.current_branch_id = $1`;
        }
        const pendingDeliveriesResult = await pool.query(`
            SELECT 
                p.id,
                p.tracking_internal as tracking,
                u.full_name as cliente,
                u.box_id,
                COALESCE(p.saldo_pendiente, 0) as monto,
                p.carrier,
                p.total_boxes,
                CASE 
                    WHEN p.saldo_pendiente > 0 THEN 'pendiente_pago'
                    ELSE 'listo'
                END as status,
                CASE 
                    WHEN p.received_at > NOW() - INTERVAL '1 hour' THEN 'hace ' || EXTRACT(MINUTES FROM (NOW() - p.received_at))::int || 'min'
                    WHEN p.received_at > NOW() - INTERVAL '24 hours' THEN 'hace ' || EXTRACT(HOURS FROM (NOW() - p.received_at))::int || 'h'
                    ELSE 'ayer'
                END as llegada
            FROM packages p
            JOIN users u ON p.user_id = u.id
            WHERE p.status = 'ready_pickup'
            AND (p.is_master = true OR p.master_id IS NULL)
            ${pickupFiltro}
            ORDER BY p.received_at DESC
            LIMIT 20
        `, pickupParams);

        res.json({
            success: true,
            stats: {
                entregas: {
                    pendientes: parseInt(deliveryStats.pendientes) || 0,
                    realizadas_hoy: parseInt(deliveryStats.realizadas_hoy) || 0,
                    en_espera: parseInt(deliveryStats.en_espera) || 0,
                },
                cobros: {
                    pendientes: parseInt(cobrosStats.pendientes) || 0,
                    cobrados_hoy: parseInt(cobrosStats.cobrados_hoy) || 0,
                    monto_cobrado: parseFloat(cobrosStats.monto_cobrado) || 0,
                },
                recepciones: {
                    hoy: parseInt(recepcionStats.hoy) || 0,
                    por_registrar: parseInt(recepcionStats.por_registrar) || 0,
                },
                tdi: {
                    listas_envio: parseInt(tdiStats.listas_envio) || 0,
                    pdte_tracking: parseInt(tdiStats.pdte_tracking) || 0,
                },
                bodegaChina: bodegaChinaStats,
            },
            pendingDeliveries: pendingDeliveriesResult.rows.map(row => {
                // Determinar si es Pick Up basado en el carrier. Se compara
                // tolerante porque el mismo pick up se guarda de tres formas
                // segun quien asigno las instrucciones: 'Pick Up Hidalgo TX',
                // 'pickup_hidalgo' o 'pickup'. Con la comparacion exacta, una
                // guia asignada desde el panel del asesor no se reconocia como
                // pick up en el mostrador.
                const isPickup = /pick[\s_-]*up/i.test(String(row.carrier || ''));
                const totalBoxes = parseInt(row.total_boxes) || 1;
                
                return {
                    id: row.id,
                    tracking: row.tracking,
                    cliente: row.cliente,
                    box_id: row.box_id,
                    // Para Pick Up mostrar en USD ($3 por caja), para otros en MXN
                    monto: isPickup ? (3 * totalBoxes) : (parseFloat(row.monto) || 0),
                    moneda: isPickup ? 'USD' : 'MXN',
                    isPickup: isPickup,
                    status: row.status,
                    llegada: row.llegada,
                };
            }),
            dhlReadyBoxes,
        });
    } catch (error) {
        console.error('Error al obtener dashboard counter staff:', error);
        res.status(500).json({ error: 'Error al obtener dashboard' });
    }
};

// ============ ELIMINACIÓN DE CUENTA (Google Play + App Store 2024) ============
// Soft-delete del usuario solicitado por él mismo.
// Cumple con:
//   - Google Play: https://support.google.com/googleplay/android-developer/answer/13327111
//   - Apple Guideline 5.1.1(v)
// Comportamiento:
//   1. Marca `users.deleted_at = NOW()` y anonimiza email/teléfono.
//   2. Cancela suscripciones recurrentes (best-effort).
//   3. Revoca el token actual (cliente debe llamar a logout también).
//   4. Conserva datos transaccionales por 30 días (retención legal),
//      luego un job de limpieza los purga.
export const deleteMyAccount = async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user?.userId;
    if (!userId) {
        res.status(401).json({ error: 'No autenticado' });
        return;
    }

    const { password, confirm } = req.body || {};

    // Doble confirmación obligatoria
    if (confirm !== 'ELIMINAR' && confirm !== 'DELETE') {
        res.status(400).json({
            error: 'Debes escribir "ELIMINAR" para confirmar la eliminación de tu cuenta.',
            errorCode: 'CONFIRMATION_REQUIRED',
        });
        return;
    }

    // Reautenticación con contraseña (defensa contra session hijacking)
    if (!password || typeof password !== 'string') {
        res.status(400).json({
            error: 'Por seguridad, ingresa tu contraseña para confirmar.',
            errorCode: 'PASSWORD_REQUIRED',
        });
        return;
    }

    try {
        // 1. Verificar contraseña actual
        const userResult = await pool.query(
            // La columna se llama `password`, no `password_hash`. Con el
            // nombre equivocado esta consulta truena, el catch devuelve 500 y
            // el cliente ve "No se pudo eliminar la cuenta": el borrado
            // self-service nunca funciono para nadie (tarea 886).
            'SELECT id, email, password, deleted_at FROM users WHERE id = $1',
            [userId]
        );
        if (userResult.rows.length === 0) {
            res.status(404).json({ error: 'Usuario no encontrado' });
            return;
        }
        const user = userResult.rows[0];
        if (user.deleted_at) {
            res.status(410).json({ error: 'Esta cuenta ya fue eliminada.' });
            return;
        }
        const passwordOk = await bcrypt.compare(password, user.password || '');
        if (!passwordOk) {
            res.status(401).json({
                error: 'Contraseña incorrecta.',
                errorCode: 'INVALID_PASSWORD',
            });
            return;
        }

        // 2. Soft-delete + anonimización de PII directa
        // Mantenemos box_id y registros transaccionales (paquetes/pagos) para
        // cumplir con obligaciones fiscales y de auditoría (CFF Art. 30: 5 años).
        const anonymizedEmail = `deleted_${userId}_${Date.now()}@entregax.deleted`;
        await pool.query(
            `UPDATE users
                SET deleted_at = NOW(),
                    email = $2,
                    phone = NULL,
                    -- profile_photo_url, no profile_photo: el segundo no
                    -- existe. Era el mismo error que password_hash y habria
                    -- tronado el UPDATE aunque el SELECT ya estuviera bien
                    -- (tarea 886).
                    profile_photo_url = NULL,
                    is_active = FALSE
              WHERE id = $1`,
            [userId, anonymizedEmail]
        );

        // 3. Cancelar suscripciones/anticipos recurrentes (best-effort)
        try {
            await pool.query(
                `UPDATE anticipos
                    SET status = 'cancelled',
                        cancelled_at = NOW(),
                        cancellation_reason = 'account_deleted'
                  WHERE user_id = $1
                    AND status IN ('active', 'pending')`,
                [userId]
            );
        } catch (e) {
            // La tabla puede no existir en algunos entornos; ignoramos.
        }

        // 4. Limpiar cookie de sesión si la usa el web
        const isProd = process.env.NODE_ENV === 'production';
        res.clearCookie('token', {
            httpOnly: true,
            secure: isProd,
            sameSite: isProd ? 'none' : 'lax',
            path: '/',
        });

        // 5. Log de auditoría (no bloqueante)
        try {
            await pool.query(
                `INSERT INTO audit_log (user_id, action, metadata, created_at)
                 VALUES ($1, 'account_deleted', $2, NOW())`,
                [userId, JSON.stringify({ ip: req.ip, ua: req.headers['user-agent'] })]
            );
        } catch (e) {
            // audit_log puede no existir; no es crítico.
        }

        res.json({
            message: 'Cuenta eliminada correctamente. Tus datos personales fueron anonimizados.',
            details: {
                deletedAt: new Date().toISOString(),
                retentionDays: 30,
                note: 'Los registros transaccionales se conservan por obligaciones fiscales y se purgan automáticamente a los 30 días.',
            },
        });
    } catch (error: any) {
        console.error('Error eliminando cuenta:', error?.message || error);
        res.status(500).json({ error: 'No se pudo eliminar la cuenta. Intenta más tarde o contacta soporte.' });
    }
};
