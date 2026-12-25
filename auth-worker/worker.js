// Duly sign-in helper (Cloudflare Worker).
// Google only gives browser apps one-hour sign-ins. This helper swaps the one-time sign-in code for a
// long-lived refresh key, encrypts that key so only this helper can read it, and later uses it to get
// fresh one-hour sign-ins. Nothing is stored here: each device keeps its own encrypted key.
// Secrets (set with `wrangler secret put`, never committed): CLIENT_SECRET, ENC_KEY (base64, 32 bytes).
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

async function key(env) {
  return crypto.subtle.importKey('raw', unb64u(env.ENC_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(env, text, clientId) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(clientId) }, await key(env), new TextEncoder().encode(text));
  const out = new Uint8Array(12 + ct.byteLength); out.set(iv); out.set(new Uint8Array(ct), 12);
  return b64u(out);
}
async function open(env, blob, clientId) {
  const raw = unb64u(blob);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: new TextEncoder().encode(clientId) }, await key(env), raw.slice(12));
  return new TextDecoder().decode(pt);
}

async function google(env, params) {
  const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, client_secret: env.CLIENT_SECRET }) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const ok = allowed.includes(origin);
    const cors = ok ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' } : {};
    const send = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: ok ? 204 : 403, headers: cors });
    if (!ok) return send(403, { error: 'origin_not_allowed' });
    if (req.method !== 'POST') return send(405, { error: 'method_not_allowed' });

    let b; try { b = await req.json() } catch { return send(400, { error: 'bad_json' }) }
    const clientId = String(b.client_id || '');
    if (!/\.apps\.googleusercontent\.com$/.test(clientId) || (env.CLIENT_ID && clientId !== env.CLIENT_ID)) return send(400, { error: 'bad_client' });
    const path = new URL(req.url).pathname;

    if (path === '/exchange') {
      const { status, data } = await google(env, { code: String(b.code || ''), client_id: clientId, redirect_uri: 'postmessage', grant_type: 'authorization_code' });
      if (status !== 200) return send(status === 400 ? 400 : 502, { error: data.error || 'exchange_failed', detail: data.error_description || '' });
      return send(200, { access_token: data.access_token, expires_in: data.expires_in, scope: data.scope,
        rt: data.refresh_token ? await seal(env, data.refresh_token, clientId) : null });
    }

    let rt; try { rt = await open(env, String(b.rt || ''), clientId) } catch { return send(401, { error: 'invalid_grant' }) }

    if (path === '/refresh') {
      const { status, data } = await google(env, { refresh_token: rt, client_id: clientId, grant_type: 'refresh_token' });
      if (status === 400 || status === 401) return send(401, { error: data.error || 'invalid_grant' });
      if (status !== 200) return send(502, { error: data.error || 'refresh_failed' });
      return send(200, { access_token: data.access_token, expires_in: data.expires_in, scope: data.scope });
    }
    if (path === '/revoke') {
      await fetch(REVOKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: rt }) }).catch(() => {});
      return send(200, { ok: true });
    }
    return send(404, { error: 'not_found' });
  }
};
