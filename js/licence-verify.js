// Checks the signature on a trial or licence link (see js/licence.js). Kept
// apart from the till so make-trial.html can use it without starting the till.
import { LICENCE_KEYS } from './licence-config.js';

function b64urlBytes(s) {
  const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

// The payload if the token is signed by a known key and well formed, else null.
// Expiry is not checked here.
export async function verifyToken(token) {
  try {
    const [body, sig, extra] = String(token || '').trim().split('.');
    if (!body || !sig || extra !== undefined || body.length > 4000) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64urlBytes(body)));
    if (!payload || payload.v !== 1 || !['trial', 'licence'].includes(payload.k) || !Number.isFinite(payload.exp)) return null;
    const jwk = LICENCE_KEYS.find((k) => k.kid === payload.kid);
    if (!jwk || !crypto?.subtle) return null;
    const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64urlBytes(sig), new TextEncoder().encode(body));
    return ok ? payload : null;
  } catch (_) { return null; }
}
