/**
 * Validación de URLs para WebViews y Linking.openURL externo.
 *
 * Solo permite HTTPS y hosts en allowlist (PayPal sandbox+prod, OpenPay,
 * backend propio). Bloquea esquemas peligrosos (javascript:, data:, file:).
 */

const ALLOWED_HOSTS = [
  // PayPal
  'paypal.com',
  'www.paypal.com',
  'www.sandbox.paypal.com',
  'sandbox.paypal.com',
  // OpenPay
  'openpay.mx',
  'sandbox-api.openpay.mx',
  'api.openpay.mx',
  // Backend propio
  'api.entregax.app',
  'sos-x-production.up.railway.app', // fallback durante la migración de dominio
  'app.entregax.com',
  'entregax.com',
];

export function isAllowedUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    // Solo HTTPS (bloquea javascript:, data:, file:, http://)
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_HOSTS.some((h) => host === h || host.endsWith('.' + h));
  } catch {
    return false;
  }
}

/**
 * Gate de navegación para el WebView de PAGOS (PayPal / OpenPay).
 *
 * El WebView de pago SOLO se abre con un approvalUrl que nos dio nuestro
 * propio backend (PayPal/OpenPay), así que el contexto ya es de confianza.
 * Dentro de ese flujo, el checkout redirige el frame a dominios que NO se
 * pueden enumerar: el banco emisor en 3-D Secure, el reCAPTCHA del login
 * (google/gstatic), los assets de PayPal (paypalobjects) y, para clientes
 * de China, paypal.cn / paypalobjects.cn. Con el allowlist estricto esos
 * saltos se bloqueaban SOLO en la app nativa (la web no tiene este candado),
 * y PayPal "no funcionaba". Aquí permitimos cualquier https y seguimos
 * bloqueando esquemas peligrosos (javascript:, data:, file:) y http://.
 */
export function isAllowedPaymentNavigation(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  // about:blank es un estado intermedio legítimo de algunos checkouts.
  if (url === 'about:blank') return true;
  try {
    const u = new URL(url);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Allowlist para schemes externos vía Linking.openURL en flujos no-WebView
 * (mapas, WhatsApp, ajustes de iOS). Bloquea cualquier URL inesperada.
 */
const ALLOWED_EXTERNAL_SCHEMES = [
  'https:',
  'mailto:',
  'tel:',
  'whatsapp:',
  'maps:',
  'comgooglemaps:',
  'app-settings:',
];

export function isSafeExternalUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  try {
    // Para URLs sin host (mailto:, tel:, app-settings:) URL parser puede fallar.
    // Validamos por prefijo de scheme.
    const lower = url.toLowerCase().trim();
    return ALLOWED_EXTERNAL_SCHEMES.some((s) => lower.startsWith(s));
  } catch {
    return false;
  }
}
