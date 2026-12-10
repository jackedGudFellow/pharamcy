// A small stand-in for a Supabase project (auth + the Pharmacy 3D tables),
// answering the browser's requests inside Playwright. It follows the same
// rules as supabase/schema.sql: you only see pharmacies you are a member of.
export const URL_ = 'https://demo-ref.supabase.co';
export const KEY = 'sb_publishable_TESTKEY123456';

export function fakeSupabase(page, { appUrl = 'http://127.0.0.1:4173/', jsonbOrder = false, db: sharedDb } = {}) {
  const db = sharedDb || {
    users: [
      { id: 'u-owner', email: 'owner@x.iq', password: 'owner-pass-1', name: 'Ali Owner', confirmed: true },
      { id: 'u-cash', email: 'cash@x.iq', password: 'cash-pass-1', name: '', google: true, confirmed: true },
    ],
    tokens: new Map(), shops: [], members: [], invites: [], p3d_drugs: [], p3d_records: [], p3d_moves: [], trials: [], trialCodes: [], trialUses: [], operators: [], seq: 0,
    seen: [], down: false,
  };
  const userOf = (h) => db.tokens.get((h.authorization || '').replace(/^Bearer /, ''));
  const session = (u) => {
    const access_token = 'at-' + u.id + '-' + Math.random().toString(36).slice(2);
    db.tokens.set(access_token, u);
    return { access_token, refresh_token: 'rt-' + u.id, expires_in: 3600, token_type: 'bearer', user: { id: u.id, email: u.email, user_metadata: u.name ? { full_name: u.name } : {} } };
  };
  const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: body === undefined ? '' : JSON.stringify(body) });
  const trialOf = (shop) => db.trials.find((t) => t.shop === shop);
  // The same rule as p3d_trial_open in schema.sql.
  const trialOpen = (shop) => { const t = trialOf(shop); return !t || t.status !== 'active' || new Date(t.expires_at) > new Date(); };
  const trialActive = (shop) => { const t = trialOf(shop); return !!t && t.status === 'active' && new Date(t.expires_at) > new Date(); };
  const tooBig = (data) => JSON.stringify(data || {}).length > 262144;
  const memberOf = (u, shop) => db.members.find((m) => m.user_id === u?.id && m.shop === shop);
  const roleOf = (u, shop) => (trialOpen(shop) ? memberOf(u, shop)?.role || null : null);
  const eq = (url, k) => { const v = url.searchParams.get(k); return v && v.startsWith('eq.') ? decodeURIComponent(v.slice(3)) : null; };
  // The same rule as p3d_password_ok in schema.sql.
  const passwordOk = (pw) => String(pw || '').length >= 10 && /[A-Za-z]/.test(pw) && /[0-9]/.test(pw);
  const CASHIER_KINDS = new Set(['sale', 'customer', 'ledger', 'closing', 'audit']);
  // PostgreSQL jsonb stores keys shortest-first, then bytewise, not insertion order.
  const jb = (v) => Array.isArray(v) ? v.map(jb)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.keys(v).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)).map((k) => [k, jb(v[k])]))
      : v;
  // jsonb equality ignores key order, unlike JSON.stringify.
  const same = (a, b) => JSON.stringify(jb(a)) === JSON.stringify(jb(b));
  const put = (table, r) => {
    const key = table === 'p3d_records' ? (x) => x.shop === r.shop && x.kind === r.kind && x.id === r.id : (x) => x.shop === r.shop && x.id === r.id;
    const i = db[table].findIndex(key);
    if (i >= 0 && table === 'p3d_moves') return;
    const row = { ...r, seq: ++db.seq };
    if (i >= 0) db[table][i] = row; else db[table].push(row);
  };

  page.route(`${URL_}/auth/v1/**`, async (route) => {
    const req = route.request(), url = new URL(req.url()), h = req.headers(), path = url.pathname.replace('/auth/v1/', '');
    if (db.down) return route.abort('internetdisconnected');
    db.seen.push({ kind: 'auth', path, apikey: h.apikey, auth: h.authorization });
    const body = req.postDataJSON?.() || {};
    if (path === 'settings') return json(route, 200, { external: { email: true, google: true } });
    if (path === 'authorize') {
      const u = db.users.find((x) => x.google);
      const s = session(u);
      const back = url.searchParams.get('redirect_to') || appUrl;
      return route.fulfill({ status: 302, headers: { location: `${back}#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&token_type=bearer` } });
    }
    if (path === 'token' && url.searchParams.get('grant_type') === 'password') {
      const u = db.users.find((x) => x.email === body.email && x.password === body.password);
      return u ? json(route, 200, session(u)) : json(route, 400, { error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
    }
    if (path === 'token') { const u = db.users.find((x) => 'rt-' + x.id === body.refresh_token); return u ? json(route, 200, session(u)) : json(route, 400, { error_code: 'refresh_token_not_found' }); }
    if (path === 'signup' && db.emailLimit) return json(route, 429, { code: 429, error_code: 'over_email_send_rate_limit', msg: 'email rate limit exceeded' });
    if (path === 'signup') { db.users.push({ id: 'u-' + db.users.length, email: body.email, password: body.password, name: body.data?.full_name }); return json(route, 200, { id: 'u-new', email: body.email }); }
    if (path === 'user') { const u = userOf(h); return u ? json(route, 200, session(u).user) : json(route, 401, { msg: 'bad jwt' }); }
    if (path === 'logout') return json(route, 204);
    if (path === 'recover') return json(route, 200, {});
    return json(route, 404, { msg: 'not here' });
  });

  page.route(`${URL_}/rest/v1/**`, async (route) => {
    const req = route.request(), url = new URL(req.url()), h = req.headers(), method = req.method();
    if (db.down) return route.abort('internetdisconnected');
    const table = url.pathname.replace('/rest/v1/', '');
    const u = userOf(h);
    db.seen.push({ kind: 'rest', table, method, apikey: h.apikey, auth: h.authorization });
    if (!u) return table === 'p3d_shops' ? json(route, 401, { code: '42501', message: 'permission denied' }) : json(route, 401, { message: 'JWT required' });
    const body = req.postDataJSON?.();
    if (table === 'rpc/p3d_my_shops') {
      if (db.myShopsError) return json(route, db.myShopsError, { message: 'could not check membership' });
      for (const i of db.invites.filter((x) => x.email === u.email)) { db.members.push({ shop: i.shop, user_id: u.id, email: u.email, name: i.name || u.name, role: i.role, added_at: Date.now() }); }
      db.invites = db.invites.filter((x) => x.email !== u.email);
      return json(route, 200, db.members.filter((m) => m.user_id === u.id).map((m) => {
        const t = trialOf(m.shop);
        const active = t && t.status === 'active';
        const ms = active ? new Date(t.expires_at).getTime() - Date.now() : 0;
        return {
          shop_id: m.shop, shop_name: db.shops.find((s) => s.id === m.shop).name, my_role: m.role, my_name: m.name,
          trial_ends_at: active ? t.expires_at : null,
          trial_status: t ? t.status : null,
          trial_days_left: active ? Math.max(0, Math.ceil(ms / 864e5)) : null,
          trial_expired: active ? ms <= 0 : null,
        };
      }));
    }
    if (table === 'rpc/p3d_create_shop') {
      // Trial shops are their own allowance and do not count toward the five.
      const owned = db.shops.filter((s) => s.owner === u.id && !db.trials.some((t) => t.shop === s.id && t.status === 'active')).length;
      if (owned >= 5) return json(route, 400, { code: 'P0001', message: 'too many pharmacies' });
      const id = body.code || 'ph-' + (++db.seq).toString(16).padStart(24, '0');
      db.shops.push({ id, name: body.shop_name, owner: u.id });
      db.members.push({ shop: id, user_id: u.id, email: u.email, name: u.name, role: 'owner' });
      return json(route, 200, id);
    }
    if (table === 'rpc/p3d_redeem_trial') {
      const norm = (() => { let n = String(body.p_code || '').toLowerCase().replace(/[^a-z0-9]/g, ''); return n.startsWith('trial') ? n : 'trial' + n; })();
      const tc = db.trialCodes.find((c) => c.code.replace(/-/g, '') === norm);
      if (!tc) return json(route, 400, { code: 'P0001', message: 'no such trial code' });
      if (tc.used_at) return json(route, 400, { code: 'P0001', message: 'this trial code was already used' });
      if (new Date(tc.expires_at) <= new Date()) return json(route, 400, { code: 'P0001', message: 'this trial code has expired' });
      if (tc.email !== u.email) return json(route, 400, { code: 'P0001', message: 'this trial code is for another e-mail' });
      if (!u.confirmed) return json(route, 400, { code: 'P0001', message: 'confirm your e-mail before using a trial code' });
      if (db.trialUses.some((x) => x.user_id === u.id || x.email === u.email)) return json(route, 400, { code: 'P0001', message: 'this account has already used its trial' });
      const id = 'ph-' + (++db.seq).toString(16).padStart(24, '0');
      const name = tc.shop_name || 'Trial pharmacy';
      db.shops.push({ id, name, owner: u.id });
      db.members.push({ shop: id, user_id: u.id, email: u.email, name: u.name, role: 'owner' });
      db.trials.push({ shop: id, started_at: new Date().toISOString(), expires_at: new Date(Date.now() + 7 * 864e5).toISOString(), created_by: u.id, status: 'active' });
      // Enough demo data that the first link downloads instead of uploading.
      db.p3d_drugs.push({ shop: id, id: 't1', seq: ++db.seq, device: 'seed', deleted: false, data: { id: 't1', name: 'Trial Panadol 500mg', price: 2500, cost: 1750, category: 'Pain', form: 'box', color: '#1d4ed8' } });
      db.p3d_moves.push({ shop: id, id: 'mv-t1', drug: 't1', bkey: 'b1', meta: { batch: 'TR1', expiry: '2030-01-01' }, delta: 20, device: 'seed', seq: ++db.seq });
      db.p3d_records.push({ shop: id, kind: 'settings', id: 'shared', seq: ++db.seq, device: 'seed', deleted: false, data: { shopName: name, shopNameAr: name } });
      tc.used_by = u.id; tc.used_at = new Date().toISOString(); tc.trial_shop = id;
      db.trialUses.push({ user_id: u.id, email: u.email, shop: id, started_at: new Date().toISOString() });
      return json(route, 200, id);
    }
    if (table === 'rpc/p3d_issue_trial') {
      if (!db.operators.includes(u.id)) return json(route, 400, { code: 'P0001', message: 'only an operator can issue a trial code' });
      const email = String(body.p_email || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(route, 400, { code: 'P0001', message: 'bad e-mail address' });
      if (db.trialUses.some((x) => x.email === email)) return json(route, 400, { code: 'P0001', message: 'that e-mail already used its trial' });
      const days = Number(body.p_days || 14);
      if (!(days >= 1 && days <= 90)) return json(route, 400, { code: 'P0001', message: 'a trial code needs between 1 and 90 days' });
      const g = () => (++db.seq).toString(16).padStart(4, '0');
      const code = `trial-${g()}-${g()}-${g()}-${g()}-${g()}`;
      db.trialCodes.push({ code, email, shop_name: body.p_shop_name || '', created_by: u.id, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + days * 864e5).toISOString(), used_by: null, used_at: null, trial_shop: null });
      return json(route, 200, code);
    }
    if (table === 'rpc/p3d_cleanup_trials') {
      if (!db.operators.includes(u.id)) return json(route, 400, { code: 'P0001', message: 'only an operator can clean up trials' });
      const cut = Date.now() - 14 * 864e5;
      const gone = db.trials.filter((t) => t.status === 'active' && new Date(t.expires_at).getTime() < cut).map((t) => t.shop);
      for (const shop of gone) {
        db.p3d_moves = db.p3d_moves.filter((r) => r.shop !== shop);
        db.p3d_records = db.p3d_records.filter((r) => r.shop !== shop);
        db.p3d_drugs = db.p3d_drugs.filter((r) => r.shop !== shop);
        db.shops = db.shops.filter((s) => s.id !== shop);
        db.members = db.members.filter((m) => m.shop !== shop);
        db.trials = db.trials.filter((t) => t.shop !== shop);
        db.trialCodes.filter((c) => c.trial_shop === shop).forEach((c) => { c.trial_shop = null; });
      }
      return json(route, 200, gone.length);
    }
    if (table === 'rpc/p3d_add_staff') {
      if (roleOf(u, body.p_shop) !== 'owner') return json(route, 400, { code: 'P0001', message: 'only the owner can add staff' });
      if (!['pharmacist', 'cashier'].includes(body.p_role)) return json(route, 400, { code: 'P0001', message: 'the role must be pharmacist or cashier' });
      // 10 memberships per pharmacy per 10 minutes, like the SQL function.
      const recent = db.members.filter((m) => m.shop === body.p_shop && m.role !== 'owner' && (m.added_at || 0) > Date.now() - 10 * 60 * 1000).length;
      if (recent >= 10) return json(route, 400, { code: 'P0001', message: 'too many staff added recently, try again later' });
      let s = db.users.find((x) => x.email === body.p_email), r = 'added';
      if (!s) {
        if (!passwordOk(body.p_password)) return json(route, 400, { code: 'P0001', message: 'the password needs at least 10 characters, with a letter and a number' });
        s = { id: 'u-' + db.users.length, email: body.p_email, password: body.p_password, name: body.p_name, madeBy: body.p_shop }; db.users.push(s); r = 'created';
      }
      const prev = db.members.find((m) => m.shop === body.p_shop && m.user_id === s.id);
      db.members = db.members.filter((m) => !(m.shop === body.p_shop && m.user_id === s.id)).concat({ shop: body.p_shop, user_id: s.id, email: s.email, name: body.p_name || s.name, role: body.p_role, added_at: prev?.added_at || Date.now() });
      db.p3d_records.push({ shop: body.p_shop, kind: 'audit', id: 'a' + db.seq, data: { id: 'a' + db.seq, at: new Date().toISOString(), action: 'staff', detail: `${body.p_email} · ${body.p_role}` }, deleted: false, device: 'server', seq: ++db.seq });
      return json(route, 200, r);
    }
    if (table === 'rpc/p3d_set_staff_password') {
      const s = db.users.find((x) => x.id === body.p_user);
      if (roleOf(u, body.p_shop) !== 'owner' || s?.madeBy !== body.p_shop) return json(route, 400, { code: 'P0001', message: 'this person made their own account: they can use "Forgot password?" instead' });
      if (!passwordOk(body.p_password)) return json(route, 400, { code: 'P0001', message: 'the password needs at least 10 characters, with a letter and a number' });
      s.password = body.p_password;
      return json(route, 200, null);
    }
    // ---- Device writes: the same role checks as the p3d_push_* functions ----
    if (table === 'rpc/p3d_push_drugs') {
      const rows = body.p_rows || [];
      for (const r of rows) {
        if (!roleOf(u, r.shop)) return json(route, 400, { code: 'P0001', message: 'not a member of this pharmacy' });
        if (!['owner', 'pharmacist'].includes(roleOf(u, r.shop))) return json(route, 400, { code: 'P0001', message: 'only a pharmacist can change medicines' });
        if (trialActive(r.shop)) {
          if (tooBig(r.data)) return json(route, 400, { code: 'P0001', message: 'trial limit: a medicine row above 256 KB' });
          if (!r.deleted && db.p3d_drugs.filter((x) => x.shop === r.shop && !x.deleted && x.id !== r.id).length >= 200) {
            return json(route, 400, { code: 'P0001', message: 'trial limit: 200 medicines' });
          }
        }
      }
      rows.forEach((r) => put('p3d_drugs', { ...r, author: u.id }));
      return json(route, 200, null);
    }
    if (table === 'rpc/p3d_push_records') {
      const rows = body.p_rows || [];
      for (const r of rows) {
        if (r.kind === 'staff' && !(r.deleted && r.data == null)) return json(route, 400, { code: 'P0001', message: 'staff sign-in data stays on the device' });
        if (r.kind === 'drug') return json(route, 400, { code: 'P0001', message: 'medicines go through p3d_push_drugs' });
        if (r.kind === 'settings' && r.data && Object.prototype.hasOwnProperty.call(r.data, 'recovery')) return json(route, 400, { code: 'P0001', message: 'recovery data stays on the device' });
        const role = roleOf(u, r.shop);
        if (!role) return json(route, 400, { code: 'P0001', message: 'not a member of this pharmacy' });
        if (trialActive(r.shop)) {
          if (tooBig(r.data)) return json(route, 400, { code: 'P0001', message: 'trial limit: a saved row above 256 KB' });
          if (!r.deleted && db.p3d_records.filter((x) => x.shop === r.shop && !x.deleted && !(x.kind === r.kind && x.id === r.id)).length >= 1000) {
            return json(route, 400, { code: 'P0001', message: 'trial limit: 1000 saved rows' });
          }
        }
        if (role !== 'owner' && role !== 'pharmacist') {
          if (!CASHIER_KINDS.has(r.kind)) return json(route, 400, { code: 'P0001', message: `only a pharmacist can change ${r.kind}` });
          if (r.deleted) return json(route, 400, { code: 'P0001', message: `only a pharmacist can delete ${r.kind}` });
          if (['refund', 'payout'].includes(r.data?.type)) return json(route, 400, { code: 'P0001', message: 'only a pharmacist can record a refund' });
          const old = db.p3d_records.find((x) => x.shop === r.shop && x.kind === r.kind && x.id === r.id);
          const changed = old && (!same(old.data, r.data) || !!old.deleted !== !!r.deleted);
          if (r.kind === 'audit' && changed) return json(route, 400, { code: 'P0001', message: 'an audit line cannot be changed' });
          if (old?.device === 'server' && changed) return json(route, 400, { code: 'P0001', message: 'a server-written row cannot be changed' });
          if (r.kind === 'ledger') {
            if (!['credit', 'payment'].includes(r.data?.type)) return json(route, 400, { code: 'P0001', message: 'only a pharmacist can record this credit line' });
            if (r.data?.type === 'credit' && Number(r.data?.amount || 0) <= 0) return json(route, 400, { code: 'P0001', message: 'a credit line needs a positive amount' });
            if (r.data?.type === 'payment' && Number(r.data?.amount || 0) >= 0) return json(route, 400, { code: 'P0001', message: 'a payment line needs a negative amount' });
          }
          if (r.kind === 'sale' && Number(r.data?.total || 0) < 0) return json(route, 400, { code: 'P0001', message: 'a sale total cannot be negative' });
          if (old && ['sale', 'ledger'].includes(r.kind) && changed) return json(route, 400, { code: 'P0001', message: `a cashier cannot change a recorded ${r.kind}` });
          if (['refund', 'payout'].includes(old?.data?.type)) return json(route, 400, { code: 'P0001', message: 'only a pharmacist can change a refund' });
        }
      }
      rows.forEach((r) => put('p3d_records', { ...r, device: r.device === 'server' ? null : r.device, author: u.id }));
      return json(route, 200, null);
    }
    if (table === 'rpc/p3d_push_moves') {
      const rows = body.p_moves || [];
      for (const m of rows) {
        const role = roleOf(u, m.shop);
        if (!role) return json(route, 400, { code: 'P0001', message: 'not a member of this pharmacy' });
        if (!['owner', 'pharmacist'].includes(role) && Number(m.delta) >= 0) return json(route, 400, { code: 'P0001', message: 'only a pharmacist can add stock' });
        if (!db.p3d_drugs.some((d) => d.shop === m.shop && d.id === m.drug)) return json(route, 400, { code: 'P0001', message: `unknown medicine: ${m.drug}` });
        if (trialActive(m.shop) && db.p3d_moves.filter((x) => x.shop === m.shop).length >= 3000) {
          return json(route, 400, { code: 'P0001', message: 'trial limit: 3000 stock moves' });
        }
      }
      rows.forEach((m) => put('p3d_moves', { ...m, author: u.id }));
      return json(route, 200, null);
    }
    const shop = eq(url, 'shop');
    if (['p3d_drugs', 'p3d_records', 'p3d_moves'].includes(table)) {
      if (method === 'GET') {
        if (!roleOf(u, shop)) return json(route, 200, []);
        const gt = Number((url.searchParams.get('seq') || 'gt.0').slice(3));
        let rows = db[table].filter((r) => r.shop === shop && r.seq > gt).sort((a, b) => a.seq - b.seq);
        if (url.searchParams.get('limit')) rows = rows.slice(0, Number(url.searchParams.get('limit')));
        if (jsonbOrder) rows = rows.map((r) => ({ ...r, ...(r.data !== undefined ? { data: jb(r.data) } : {}), ...(r.meta !== undefined ? { meta: jb(r.meta) } : {}) }));
        return json(route, 200, rows);
      }
      // Table grants are select-only: a direct browser write is refused.
      return json(route, 403, { code: '42501', message: `permission denied for table ${table}` });
    }
    if (table === 'p3d_members') {
      if (method === 'GET') return json(route, 200, roleOf(u, shop) ? db.members.filter((m) => m.shop === shop && (!eq(url, 'user_id') || m.user_id === eq(url, 'user_id'))) : []);
      const owner = roleOf(u, shop) === 'owner';
      const uid = eq(url, 'user_id');
      // A cashier's PATCH/DELETE matches no row under RLS, so it is a 204 with no effect.
      if (!owner) return json(route, 204);
      // The owner row is protected by the policy's `role <> 'owner'` on both sides.
      if (method === 'PATCH' && body?.role === 'owner') return json(route, 403, { code: '42501', message: 'row-level security' });
      if (method === 'DELETE') db.members = db.members.filter((m) => !(m.shop === shop && m.user_id === uid && m.role !== 'owner'));
      if (method === 'PATCH') db.members.filter((m) => m.shop === shop && m.user_id === uid && m.role !== 'owner').forEach((m) => Object.assign(m, body));
      return json(route, 204);
    }
    if (table === 'p3d_invites') {
      if (method === 'GET') return json(route, 200, roleOf(u, shop) === 'owner' ? db.invites.filter((i) => i.shop === shop) : []);
      if (method === 'POST') {
        for (const r of body) { if (roleOf(u, r.shop) !== 'owner') return json(route, 403, { code: '42501', message: 'row-level security' }); db.invites = db.invites.filter((i) => !(i.shop === r.shop && i.email === r.email)).concat(r); }
        return json(route, 201);
      }
      // A cashier's DELETE matches no row under RLS: 204, nothing removed.
      if (roleOf(u, shop) !== 'owner') return json(route, 204);
      if (method === 'DELETE') { db.invites = db.invites.filter((i) => !(i.shop === shop && i.email === eq(url, 'email'))); return json(route, 204); }
    }
    return json(route, 404, { code: 'PGRST205', message: 'not found' });
  });
  return db;
}

// The owner's pharmacy as supabase/admin.sql makes it: the owner, and no data yet.
export function adminPharmacy(db) {
  const shop = 'ph-' + 'b'.repeat(24);
  db.shops.push({ id: shop, name: 'Main Pharmacy', owner: 'u-owner' });
  db.members.push({ shop, user_id: 'u-owner', email: 'owner@x.iq', name: 'Ali Owner', role: 'owner' });
  return shop;
}

// A pharmacy that already exists in the cloud, with one medicine and its stock.
export function seedPharmacy(db) {
  const shop = 'ph-' + 'a'.repeat(24);
  db.shops.push({ id: shop, name: 'Al-Shifa', owner: 'u-owner' });
  db.members.push({ shop, user_id: 'u-owner', email: 'owner@x.iq', name: 'Ali Owner', role: 'owner' });
  db.p3d_drugs.push({ shop, id: 'c1', seq: ++db.seq, device: 'dev-other', deleted: false, data: { id: 'c1', name: 'Cloudamol 250mg', generic: 'Paracetamol', barcode: '6200000000017', price: 4000, cost: 3000, category: 'Pain', form: 'box', color: '#1d4ed8' } });
  db.p3d_moves.push({ shop, id: 'mv1', drug: 'c1', bkey: 'b1', meta: { batch: 'CL1', expiry: '2030-01-01' }, delta: 30, device: 'dev-other', seq: ++db.seq });
  return shop;
}

// An existing seven-day trial. expired: the clock has passed. status can be
// 'converted' to model a paying shop whose old trial date is in the past.
export function seedTrial(db, { expired = false, status = 'active' } = {}) {
  const shop = 'ph-' + 'd'.repeat(24);
  db.shops.push({ id: shop, name: 'Demo Trial', owner: 'u-owner' });
  db.members.push({ shop, user_id: 'u-owner', email: 'owner@x.iq', name: 'Ali Owner', role: 'owner' });
  db.trials.push({
    shop, started_at: new Date().toISOString(), created_by: 'u-owner', status,
    expires_at: new Date(Date.now() + (status === 'active' && !expired ? 7 * 864e5 : -864e5)).toISOString(),
  });
  db.p3d_drugs.push({ shop, id: 't1', seq: ++db.seq, device: 'seed', deleted: false, data: { id: 't1', name: 'Trial Panadol 500mg', price: 2500, cost: 1750, category: 'Pain', form: 'box', color: '#1d4ed8' } });
  db.p3d_moves.push({ shop, id: 'mv-t1', drug: 't1', bkey: 'b1', meta: { batch: 'TR1', expiry: '2030-01-01' }, delta: 20, device: 'seed', seq: ++db.seq });
  db.trialUses.push({ user_id: 'u-owner', email: 'owner@x.iq', shop, started_at: new Date().toISOString() });
  return shop;
}

// A one-time code an operator would have issued. seedTrialCode(db, { email }).
export function seedTrialCode(db, { email = 'owner@x.iq', shopName = 'Demo Trial', expired = false } = {}) {
  const g = () => (++db.seq).toString(16).padStart(4, '0');
  const code = `trial-${g()}-${g()}-${g()}-${g()}-${g()}`;
  db.trialCodes.push({
    code, email, shop_name: shopName, created_by: 'u-owner', created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + (expired ? -864e5 : 14 * 864e5)).toISOString(),
    used_by: null, used_at: null, trial_shop: null,
  });
  return code;
}
