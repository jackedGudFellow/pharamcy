// Real-Postgres check for the R1 security review (7lmiq.md F-02/F-05/F-15).
// Starts a throwaway postgres:16 container, applies the shipped SQL to a fresh
// database and to an old (base) database + the migration, runs the role matrix,
// and compares the two catalogs. Not part of `npm test`: it needs Docker.
//
//   node tests/db/verify.mjs
//
// Prints a JSON report and exits non-zero when a case disagrees with the SQL.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const BASE = 'f5bd43c2cd41a4b2316bdf8634ec31ef50d2179c';
const NAME = 'p3d-r1-' + process.pid;
const OWNER = '11111111-1111-1111-1111-111111111111';
const PH = '22222222-2222-2222-2222-222222222222';
const CASH = '33333333-3333-3333-3333-333333333333';
const NEW = '44444444-4444-4444-4444-444444444444';
const SHOP = 'ph-test';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const psql = (db, sql) => spawnSync('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-tA', '-F', '|', '-f', '-'], { input: sql, encoding: 'utf8' });
const apply = (db, sql) => {
  const r = psql(db, sql);
  if (r.status !== 0) throw new Error(`SQL failed in ${db}:\n${r.stderr}\n${r.stdout}`);
};
const q = (db, sql) => { const r = psql(db, sql); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
const json = (v) => `$json$${JSON.stringify(v)}$json$::jsonb`;
const runAs = (db, user, sql) => {
  const anon = user === 'anon';
  const role = anon ? 'anon' : 'authenticated';
  const who = anon ? '' : `select set_config('request.jwt.claim.sub', '${user}', false);\n`;
  const r = psql(db, `set role ${role};\n${who}${sql};`);
  return { ok: r.status === 0, err: (r.stderr || '').trim().split('\n').filter((x) => /ERROR/.test(x)).join(' ') };
};
const runAsVal = (db, user, sql) => {
  const r = psql(db, `set role authenticated;\nselect set_config('request.jwt.claim.sub', '${user}', false);\n${sql};`);
  return { ok: r.status === 0, out: r.stdout.trim().split('\n').pop().trim(), err: (r.stderr || '').trim().split('\n').filter((x) => /ERROR/.test(x)).join(' ') };
};

const schema = readFileSync(`${ROOT}/supabase/schema.sql`, 'utf8');
const stub = readFileSync(`${ROOT}/tests/db/stub.sql`, 'utf8');
const migration = readFileSync(`${ROOT}/supabase/migrations/20261203_security.sql`, 'utf8');
const trials = readFileSync(`${ROOT}/supabase/migrations/20261204_trials.sql`, 'utf8');
// The schema before this branch, from the repository itself. Using this
// worktree keeps the test independent of the other agents' worktrees.
const msys = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
const oldSchema = execFileSync('C:\\msys64\\usr\\bin\\bash.exe', ['-lc', `git -C ${msys(ROOT)} show ${BASE}:supabase/schema.sql`], { encoding: 'utf8' });

const seed = `
insert into auth.users (id, email, email_confirmed_at) values
  ('${OWNER}', 'owner@x.iq', now()), ('${PH}', 'ph@x.iq', now()), ('${CASH}', 'cash@x.iq', now()), ('${NEW}', 'new@x.iq', now());
insert into p3d_shops (id, name, owner) values ('${SHOP}', 'Test pharmacy', '${OWNER}');
insert into p3d_members (shop, user_id, email, name, role) values
  ('${SHOP}', '${OWNER}', 'owner@x.iq', 'Owner', 'owner'),
  ('${SHOP}', '${PH}', 'ph@x.iq', 'Pharmacist', 'pharmacist'),
  ('${SHOP}', '${CASH}', 'cash@x.iq', 'Cashier', 'cashier');
insert into p3d_drugs (shop, id, data, deleted, device) values
  ('${SHOP}', 'c1', '{"id":"c1","name":"Cloudamol","price":4000,"cost":3000}'::jsonb, false, 'seed');
insert into p3d_records (shop, kind, id, data, deleted, device) values
  ('${SHOP}', 'audit', 'a-server', '{"id":"a-server","action":"staff"}'::jsonb, false, 'server');
insert into p3d_invites (shop, email, name, role) values ('${SHOP}', 'invite@x.iq', 'Invite', 'cashier');
`;

// The p3d_push_* argument is the array itself; PostgREST unwraps { p_rows: ... }.
const rows = (p) => json(p);
const moves = (p) => json(p);
const drug = (price) => ({ shop: SHOP, id: 'c1', data: { id: 'c1', name: 'Cloudamol', price, cost: 3000 }, deleted: false, device: 'case' });
const rec = (kind, id, data, deleted = false) => ({ shop: SHOP, kind, id, data, deleted, device: 'case' });

const cases = [
  ['owner_drugs', OWNER, `select p3d_push_drugs(${rows([drug(4500)])})`, 'ok'],
  ['pharmacist_drugs', PH, `select p3d_push_drugs(${rows([drug(4600)])})`, 'ok'],
  ['cashier_drugs', CASH, `select p3d_push_drugs(${rows([drug(1)])})`, 'denied'],
  ['owner_settings', OWNER, `select p3d_push_records(${rows([rec('settings', 'shared', { shopName: 'Owner set' })])})`, 'ok'],
  ['cashier_settings', CASH, `select p3d_push_records(${rows([rec('settings', 'shared', { shopName: 'Hacked' })])})`, 'denied'],
  ['pharmacist_writeoff', PH, `select p3d_push_records(${rows([rec('writeoff', 'w-ph', { id: 'w-ph', qty: 1 })])})`, 'ok'],
  ['cashier_writeoff', CASH, `select p3d_push_records(${rows([rec('writeoff', 'w1', { id: 'w1', qty: 1 })])})`, 'denied'],
  ['cashier_sale', CASH, `select p3d_push_records(${rows([rec('sale', 's1', { id: 's1', total: 4000, paid: 4000, items: [] })])})`, 'ok'],
  ['cashier_sale_overwrite', CASH, `select p3d_push_records(${rows([rec('sale', 's1', { id: 's1', total: 5000, paid: 5000, items: [] })])})`, 'denied'],
  ['cashier_delete_sale', CASH, `select p3d_push_records(${rows([rec('sale', 's1', null, true)])})`, 'denied'],
  ['cashier_refund', CASH, `select p3d_push_records(${rows([rec('sale', 'r-c', { id: 'r-c', type: 'refund', total: 4000 })])})`, 'denied'],
  ['pharmacist_refund', PH, `select p3d_push_records(${rows([rec('sale', 'r-ph', { id: 'r-ph', type: 'refund', total: 4000 })])})`, 'ok'],
  ['cashier_ledger_credit', CASH, `select p3d_push_records(${rows([rec('ledger', 'l-credit', { id: 'l-credit', type: 'credit', amount: 1000 })])})`, 'ok'],
  ['cashier_ledger_payment', CASH, `select p3d_push_records(${rows([rec('ledger', 'l-pay', { id: 'l-pay', type: 'payment', amount: -500 })])})`, 'ok'],
  ['cashier_ledger_payout', CASH, `select p3d_push_records(${rows([rec('ledger', 'l-payout', { id: 'l-payout', type: 'payout', amount: 500 })])})`, 'denied'],
  ['cashier_ledger_credit_negative', CASH, `select p3d_push_records(${rows([rec('ledger', 'l-cn', { id: 'l-cn', type: 'credit', amount: -1 })])})`, 'denied'],
  ['cashier_ledger_payment_positive', CASH, `select p3d_push_records(${rows([rec('ledger', 'l-pp', { id: 'l-pp', type: 'payment', amount: 1 })])})`, 'denied'],
  ['cashier_ledger_unknown', CASH, `select p3d_push_records(${rows([rec('ledger', 'l-x', { id: 'l-x', type: 'adjust', amount: 1 })])})`, 'denied'],
  ['cashier_audit_append', CASH, `select p3d_push_records(${rows([rec('audit', 'a-cash', { id: 'a-cash', action: 'sale' })])})`, 'ok'],
  ['cashier_audit_overwrite', CASH, `select p3d_push_records(${rows([rec('audit', 'a-cash', { id: 'a-cash', action: 'edited' })])})`, 'denied'],
  ['cashier_server_row_overwrite', CASH, `select p3d_push_records(${rows([rec('audit', 'a-server', { id: 'a-server', action: 'edited' })])})`, 'denied'],
  ['cashier_move_negative', CASH, `select p3d_push_moves(${moves([{ shop: SHOP, id: 'm-c', drug: 'c1', bkey: 'b1', meta: { batch: 'B' }, delta: -1, device: 'case' }])})`, 'ok'],
  ['cashier_move_positive', CASH, `select p3d_push_moves(${moves([{ shop: SHOP, id: 'm-p', drug: 'c1', bkey: 'b1', meta: { batch: 'B' }, delta: 1, device: 'case' }])})`, 'denied'],
  ['cashier_move_unknown', CASH, `select p3d_push_moves(${moves([{ shop: SHOP, id: 'm-u', drug: 'nope', bkey: 'b1', meta: {}, delta: -1, device: 'case' }])})`, 'denied'],
  ['cashier_direct_drug_write', CASH, `insert into p3d_drugs (shop, id, data, deleted, device) values ('${SHOP}', 'c2', '{"id":"c2"}'::jsonb, false, 'case')`, 'denied'],
  ['owner_direct_drug_write', OWNER, `insert into p3d_drugs (shop, id, data, deleted, device) values ('${SHOP}', 'c3', '{"id":"c3"}'::jsonb, false, 'case')`, 'denied'],
  ['cashier_direct_member_insert', CASH, `insert into p3d_members (shop, user_id, email, role) values ('${SHOP}', '${CASH}', 'cash@x.iq', 'owner')`, 'denied'],
  ['cashier_direct_record_insert', CASH, `insert into p3d_records (shop, kind, id, data, deleted, device) values ('${SHOP}', 'settings', 'shared', '{"shopName":"Hacked"}'::jsonb, false, 'case')`, 'denied'],
  ['cashier_direct_record_update', CASH, `update p3d_records set data = '{"action":"edited"}'::jsonb where shop = '${SHOP}' and id = 'a-server'`, 'denied'],
  ['cashier_direct_record_delete', CASH, `delete from p3d_records where shop = '${SHOP}' and id = 'a-server'`, 'denied'],
  ['cashier_direct_move_insert', CASH, `insert into p3d_moves (shop, id, drug, bkey, meta, delta, device) values ('${SHOP}', 'm-direct', 'c1', 'b1', '{}'::jsonb, -1, 'case')`, 'denied'],
  ['cashier_direct_move_update', CASH, `update p3d_moves set delta = 99 where shop = '${SHOP}'`, 'denied'],
  ['cashier_direct_move_delete', CASH, `delete from p3d_moves where shop = '${SHOP}'`, 'denied'],
  ['owner_direct_record_write', OWNER, `insert into p3d_records (shop, kind, id, data, deleted, device) values ('${SHOP}', 'settings', 'owner-direct', '{}'::jsonb, false, 'case')`, 'denied'],
  ['cashier_add_staff', CASH, `select p3d_add_staff('${SHOP}', 'new@x.iq', 'StrongPass1', 'New', 'cashier')`, 'denied'],
  ['anon_push_drugs', 'anon', `select p3d_push_drugs(${rows([drug(1)])})`, 'denied'],
  ['anon_push_records', 'anon', `select p3d_push_records(${rows([rec('sale', 'anon-s', { id: 'anon-s', total: 1 })])})`, 'denied'],
  ['anon_push_moves', 'anon', `select p3d_push_moves(${moves([{ shop: SHOP, id: 'anon-m', drug: 'c1', bkey: 'b1', meta: {}, delta: -1, device: 'anon' }])})`, 'denied'],
  ['anon_add_staff', 'anon', `select p3d_add_staff('${SHOP}', 'anon@x.iq', 'StrongPass1', 'Anon', 'cashier')`, 'denied'],
  ['cashier_member_promote', CASH, `update p3d_members set role = 'owner' where shop = '${SHOP}' and user_id = '${CASH}'`, 'ok'],
  ['cashier_delete_owner', CASH, `delete from p3d_members where shop = '${SHOP}' and user_id = '${OWNER}'`, 'ok'],
  ['cashier_delete_invite', CASH, `delete from p3d_invites where shop = '${SHOP}' and email = 'invite@x.iq'`, 'ok'],
];

function start() {
  try { docker('rm', '-f', NAME); } catch (_) { /* none */ }
  docker('run', '--rm', '-d', '--name', NAME, '-e', 'POSTGRES_PASSWORD=pgpass', 'postgres:16');
}

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    const r = spawnSync('docker', ['exec', NAME, 'pg_isready', '-U', 'postgres', '-q']);
    if (r.status === 0) return;
    await sleep(1000);
  }
  throw new Error('postgres did not become ready');
}

function snapshot(db) {
  return q(db, `
select 'fn|' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')|' || p.prosecdef || '|' || coalesce(array_to_string(p.proconfig, ','), '') || '|' || md5(p.prosrc)
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname like 'p3d_%'
union all
select 'policy|' || tablename || '|' || policyname || '|' || cmd || '|' || coalesce(qual, '') || '|' || coalesce(with_check, '')
  from pg_policies where schemaname = 'public'
union all
select 'table grant|' || table_name || '|' || privilege_type
  from information_schema.role_table_grants where grantee = 'authenticated' and table_schema = 'public'
union all
select 'routine grant|' || routine_name || '|' || privilege_type
  from information_schema.role_routine_grants where grantee = 'authenticated' and routine_schema = 'public'
order by 1`).split('\n').filter(Boolean);
}

async function main() {
  start();
  await waitReady();
  try {
    apply('postgres', 'create database p3d_fresh; create database p3d_upgrade; create database p3d_base;');

    apply('p3d_fresh', `${stub}\n${schema}\n${seed}`);
    apply('p3d_upgrade', `${stub}\n${oldSchema}\n${migration}\n${trials}\n${seed}`);
    apply('p3d_base', `${stub}\n${oldSchema}\n${seed}`);

    // ===== operator-issued seven-day trials =====
    const trial = [];
    const add = (name, expect, got, pass) => trial.push({ name, expect, got, pass: pass ?? String(got) === String(expect) });
    // F4: the migration must carry one copy of each function, and the same body
    // as schema.sql. A future edit to one copy would otherwise drift silently.
    const bodyOf = (text, fn) => {
      const m = text.match(new RegExp(`create or replace function ${fn}\\([\\s\\S]*?\\nend \\$\\$;`));
      return m ? m[0].replace(/\s+/g, ' ').trim() : '';
    };
    for (const fn of ['p3d_is_operator', 'p3d_issue_trial', 'p3d_create_trial_shop', 'p3d_redeem_trial', 'p3d_seed_trial', 'p3d_cleanup_trials', 'p3d_convert_trial', 'p3d_my_shops']) {
      const a = bodyOf(schema, fn), b = bodyOf(trials, fn);
      add(`migration_body_${fn}`, 'same', a && b && a === b ? 'same' : 'different');
    }
    q('p3d_fresh', `insert into p3d_operators (user_id) values ('${PH}')`);

    add('operator_table_client', 'denied', runAs('p3d_fresh', CASH, `insert into p3d_operators (user_id) values ('${CASH}')`).ok ? 'ok' : 'denied');
    add('codes_not_readable', 'denied', runAs('p3d_fresh', CASH, `select count(*) from p3d_trial_codes`).ok ? 'ok' : 'denied');
    add('uses_not_readable', 'denied', runAs('p3d_fresh', CASH, `select count(*) from p3d_trial_uses`).ok ? 'ok' : 'denied');
    add('issue_non_operator', 'denied', runAsVal('p3d_fresh', OWNER, `select p3d_issue_trial('cash@x.iq', 'Cash demo')`).ok ? 'ok' : 'denied');
    const codeCash = runAsVal('p3d_fresh', PH, `select p3d_issue_trial('cash@x.iq', 'Cash demo')`).out;
    add('issue_operator', 'trial-code', /^trial-[0-9a-f]{4}(-[0-9a-f]{4}){4}$/.test(codeCash) ? 'trial-code' : codeCash);
    add('cleanup_non_operator', 'denied', runAsVal('p3d_fresh', OWNER, `select p3d_cleanup_trials()`).ok ? 'ok' : 'denied');
    add('direct_trial_denied', 'denied', runAsVal('p3d_fresh', CASH, `select p3d_create_trial_shop('Direct')`).ok ? 'ok' : 'denied');
    add('redeem_wrong_email', 'denied', runAsVal('p3d_fresh', OWNER, `select p3d_redeem_trial('${codeCash}')`).ok ? 'ok' : 'denied');

    const made = runAsVal('p3d_fresh', CASH, `select p3d_redeem_trial('${codeCash}')`);
    const SID = made.out;
    add('code_redeem', 'ok', made.ok ? 'ok' : 'denied', made.ok);
    add('trial_id', 'ph-24hex', /^ph-[0-9a-f]{24}$/.test(SID) ? 'ph-24hex' : SID);
    add('trial_seeded', '24|26|6', q('p3d_fresh', `select (select count(*) from p3d_drugs where shop = '${SID}') || '|' ||
      (select count(*) from p3d_moves where shop = '${SID}') || '|' ||
      (select count(*) from p3d_records where shop = '${SID}')`));
    add('use_record', '1', q('p3d_fresh', `select count(*) from p3d_trial_uses where email = 'cash@x.iq'`));
    add('code_once', 'denied', runAsVal('p3d_fresh', CASH, `select p3d_redeem_trial('${codeCash}')`).ok ? 'ok' : 'denied');
    add('issue_after_use', 'denied', runAsVal('p3d_fresh', PH, `select p3d_issue_trial('cash@x.iq', 'Again')`).ok ? 'ok' : 'denied');
    q('p3d_fresh', `insert into p3d_trial_codes (code, email, shop_name, expires_at)
      values ('trial-dead-beef-dead-beef-dead', 'cash@x.iq', 'Second', now() + interval '14 days')`);
    add('renewal_blocked', 'denied', runAsVal('p3d_fresh', CASH, `select p3d_redeem_trial('trial-dead-beef-dead-beef-dead')`).ok ? 'ok' : 'denied');
    add('use_kept_one', '1', q('p3d_fresh', `select count(*) from p3d_trial_uses where email = 'cash@x.iq'`));
    add('trial_days', '7|false', runAsVal('p3d_fresh', CASH, `select trial_days_left || '|' || trial_expired from p3d_my_shops() where shop_id = '${SID}'`).out);
    add('trial_push_live', 'ok', runAs('p3d_fresh', CASH, `select p3d_push_drugs(${rows([{ shop: SID, id: 't1', data: { id: 't1', name: 'Trial drug', price: 1000, cost: 500 }, deleted: false, device: 'case' }])})`).ok ? 'ok' : 'denied');

    q('p3d_fresh', `update p3d_trials set expires_at = now() - interval '1 day' where shop = '${SID}'`);
    add('trial_expired_read', '0', runAsVal('p3d_fresh', CASH, `select count(*) from p3d_drugs where shop = '${SID}'`).out);
    add('trial_expired_role', 'null', runAsVal('p3d_fresh', CASH, `select coalesce(p3d_my_role('${SID}'), 'null')`).out);
    add('trial_expired_listed', '0|true', runAsVal('p3d_fresh', CASH, `select trial_days_left || '|' || trial_expired from p3d_my_shops() where shop_id = '${SID}'`).out);
    add('trial_expired_push', 'denied', runAs('p3d_fresh', CASH, `select p3d_push_drugs(${rows([{ shop: SID, id: 't2', data: { id: 't2', name: 'Blocked' }, deleted: false, device: 'case' }])})`).ok ? 'ok' : 'denied');
    add('trial_expired_records', 'denied', runAs('p3d_fresh', CASH, `select p3d_push_records(${rows([{ shop: SID, kind: 'settings', id: 'shared', data: { shopName: 'Blocked' }, deleted: false, device: 'case' }])})`).ok ? 'ok' : 'denied');

    // The project owner keeps a trial by converting it. An operator does it with
    // the RPC, which takes the same row lock as cleanup.
    add('convert_non_operator', 'denied', runAsVal('p3d_fresh', OWNER, `select p3d_convert_trial('${SID}')`).ok ? 'ok' : 'denied');
    add('convert_operator', 'ok', runAsVal('p3d_fresh', PH, `select p3d_convert_trial('${SID}')`).ok ? 'ok' : 'denied');
    add('trial_converted_read', '25', runAsVal('p3d_fresh', CASH, `select count(*) from p3d_drugs where shop = '${SID}'`).out);
    add('trial_converted_listed', 'null|null|null', runAsVal('p3d_fresh', CASH, `select coalesce(trial_days_left::text, 'null') || '|' || coalesce(trial_expired::text, 'null') || '|' || coalesce(trial_ends_at::text, 'null') from p3d_my_shops() where shop_id = '${SID}'`).out);
    add('trial_converted_push', 'ok', runAs('p3d_fresh', CASH, `select p3d_push_drugs(${rows([{ shop: SID, id: 't3', data: { id: 't3', name: 'Kept' }, deleted: false, device: 'case' }])})`).ok ? 'ok' : 'denied');

    // An unused code stops working after its own expiry date.
    const codeExpired = runAsVal('p3d_fresh', PH, `select p3d_issue_trial('owner@x.iq', 'Owner demo', 1)`).out;
    q('p3d_fresh', `update p3d_trial_codes set expires_at = now() - interval '1 day' where code = '${codeExpired}'`);
    add('code_expired', 'denied', runAsVal('p3d_fresh', OWNER, `select p3d_redeem_trial('${codeExpired}')`).ok ? 'ok' : 'denied');

    // Cleanup is operator-only, deletes the shop and its data, and keeps the use.
    const codeNew = runAsVal('p3d_fresh', PH, `select p3d_issue_trial('new@x.iq', 'New demo')`).out;
    const newTrial = runAsVal('p3d_fresh', NEW, `select p3d_redeem_trial('${codeNew}')`).out;
    add('new_account_trial', 'ph-24hex', /^ph-[0-9a-f]{24}$/.test(newTrial) ? 'ph-24hex' : newTrial);
    q('p3d_fresh', `update p3d_trials set expires_at = now() - interval '15 days' where shop = '${newTrial}'`);
    add('cleanup_non_operator_2', 'denied', runAsVal('p3d_fresh', OWNER, `select p3d_cleanup_trials()`).ok ? 'ok' : 'denied');
    add('cleanup_operator', '1', runAsVal('p3d_fresh', PH, `select p3d_cleanup_trials()`).out);
    add('cleanup_data', '0|0|0|0', q('p3d_fresh', `select (select count(*) from p3d_shops where id = '${newTrial}') || '|' ||
      (select count(*) from p3d_drugs where shop = '${newTrial}') || '|' ||
      (select count(*) from p3d_records where shop = '${newTrial}') || '|' ||
      (select count(*) from p3d_moves where shop = '${newTrial}')`));
    add('cleanup_uses_kept', '1', q('p3d_fresh', `select count(*) from p3d_trial_uses where email = 'new@x.iq'`));
    q('p3d_fresh', `insert into p3d_trial_codes (code, email, shop_name, expires_at)
      values ('trial-feed-face-feed-face-feed', 'new@x.iq', 'Again', now() + interval '14 days')`);
    add('renewal_after_cleanup', 'denied', runAsVal('p3d_fresh', NEW, `select p3d_redeem_trial('trial-feed-face-feed-face-feed')`).ok ? 'ok' : 'denied');
    add('trial_converted_survives_cleanup', '1', q('p3d_fresh', `select count(*) from p3d_shops where id = '${SID}'`));

    // A trial does not use one of the owner's five paid shops.
    const codePh = runAsVal('p3d_fresh', PH, `select p3d_issue_trial('ph@x.iq', 'PH demo')`).out;
    const phTrial = runAsVal('p3d_fresh', PH, `select p3d_redeem_trial('${codePh}')`).out;
    add('trial_shop_exists', 'ph-24hex', /^ph-[0-9a-f]{24}$/.test(phTrial) ? 'ph-24hex' : phTrial);
    let shopsMade = 0;
    for (let i = 1; i <= 5; i++) if (runAs('p3d_fresh', PH, `select p3d_create_shop('Paid ${i}')`).ok) shopsMade++;
    add('trial_shop_allowance', '5', shopsMade);
    add('trial_shop_limit', 'denied', runAs('p3d_fresh', PH, `select p3d_create_shop('Paid 6')`).ok ? 'ok' : 'denied');

    // Quotas: 200 medicines, then one more; and a 256 KB row.
    const codeQuota = runAsVal('p3d_fresh', PH, `select p3d_issue_trial('owner@x.iq', 'Quota demo')`).out;
    const quotaTrial = runAsVal('p3d_fresh', OWNER, `select p3d_redeem_trial('${codeQuota}')`).out;
    add('quota_trial_exists', 'ph-24hex', /^ph-[0-9a-f]{24}$/.test(quotaTrial) ? 'ph-24hex' : quotaTrial);
    const bulk = (from, to) => `select p3d_push_drugs((
      select jsonb_agg(jsonb_build_object('shop', '${quotaTrial}', 'id', 'q' || n,
        'data', jsonb_build_object('id', 'q' || n, 'name', 'Q' || n, 'price', 1000, 'cost', 500),
        'deleted', false, 'device', 'case'))
      from generate_series(${from}, ${to}) n))`;
    add('trial_quota_fill', 'ok', runAs('p3d_fresh', OWNER, bulk(1, 176)).ok ? 'ok' : 'denied');
    add('trial_quota_count', '200', q('p3d_fresh', `select count(*) from p3d_drugs where shop = '${quotaTrial}'`));
    add('trial_quota_over', 'denied', runAs('p3d_fresh', OWNER, bulk(177, 177)).ok ? 'ok' : 'denied');
    const bigRow = `select p3d_push_drugs(jsonb_build_array(jsonb_build_object('shop', '${quotaTrial}', 'id', 'big',
      'data', jsonb_build_object('id', 'big', 'name', 'Big', 'photo', 'data:image/jpeg;base64,' ||
        (select string_agg(md5(n::text), '') from generate_series(1, 30000) n)),
      'deleted', false, 'device', 'case')))`;
    add('trial_quota_row_size', 'denied', runAs('p3d_fresh', OWNER, bigRow).ok ? 'ok' : 'denied');
    const bigDeleted = bigRow.replace("'deleted', false", "'deleted', true");
    add('trial_quota_deleted_size', 'denied', runAs('p3d_fresh', OWNER, bigDeleted).ok ? 'ok' : 'denied');

    // F5: a conversion holding the trial row lock is not deleted by cleanup.
    q('p3d_fresh', `update p3d_trials set expires_at = now() - interval '15 days' where shop = '${phTrial}'`);
    const holder = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'p3d_fresh', '-v', 'ON_ERROR_STOP=1', '-tA', '-f', '-'], { stdio: ['pipe', 'ignore', 'pipe'] });
    holder.stdin.end(`set role authenticated;\nselect set_config('request.jwt.claim.sub', '${PH}', false);\nbegin;\nselect p3d_convert_trial('${phTrial}');\nselect pg_sleep(4);\ncommit;\n`);
    await new Promise((r) => setTimeout(r, 1500));
    add('cleanup_skips_converting', '0', runAsVal('p3d_fresh', PH, `select p3d_cleanup_trials()`).out);
    await new Promise((r) => holder.on('close', r));
    add('converted_after_race', 'converted', q('p3d_fresh', `select status from p3d_trials where shop = '${phTrial}'`));


    const results = cases.map(([name, user, sql, expect]) => {
      const r = runAs('p3d_fresh', user, sql);
      return { name, expect, got: r.ok ? 'ok' : 'denied', pass: (r.ok ? 'ok' : 'denied') === expect, err: r.err };
    });

    // The three "ok" membership cases above must have changed nothing.
    const state = {
      cashierRole: q('p3d_fresh', `select role from p3d_members where shop = '${SHOP}' and user_id = '${CASH}'`),
      ownerPresent: q('p3d_fresh', `select count(*) from p3d_members where shop = '${SHOP}' and user_id = '${OWNER}'`),
      invitePresent: q('p3d_fresh', `select count(*) from p3d_invites where shop = '${SHOP}' and email = 'invite@x.iq'`),
    };
    results.push(
      { name: 'cashier_member_promote_effect', expect: 'cashier', got: state.cashierRole, pass: state.cashierRole === 'cashier' },
      { name: 'cashier_delete_owner_effect', expect: '1', got: state.ownerPresent, pass: state.ownerPresent === '1' },
      { name: 'cashier_delete_invite_effect', expect: '1', got: state.invitePresent, pass: state.invitePresent === '1' },
    );

    // Base f5bd43c has no push functions; the vulnerable path is a direct write.
    const baseWrites = [
      ['base_cashier_insert_drug', `insert into p3d_drugs (shop, id, data, deleted, device) values ('${SHOP}', 'b1', '{"id":"b1"}'::jsonb, false, 'base')`],
      ['base_cashier_update_drug', `update p3d_drugs set data = '{"id":"c1","price":1}'::jsonb where shop = '${SHOP}' and id = 'c1'`],
      ['base_cashier_settings', `insert into p3d_records (shop, kind, id, data, deleted, device) values ('${SHOP}', 'settings', 'shared', '{"shopName":"Hacked"}'::jsonb, false, 'base')`],
      ['base_cashier_writeoff', `insert into p3d_records (shop, kind, id, data, deleted, device) values ('${SHOP}', 'writeoff', 'w1', '{"id":"w1"}'::jsonb, false, 'base')`],
      ['base_cashier_audit_overwrite', `update p3d_records set data = '{"id":"a-server","action":"edited"}'::jsonb where shop = '${SHOP}' and id = 'a-server'`],
      ['base_cashier_move_insert', `insert into p3d_moves (shop, id, drug, bkey, meta, delta, device) values ('${SHOP}', 'base-m', 'c1', 'b1', '{}'::jsonb, -1, 'base')`],
    ].map(([name, sql]) => {
      const r = runAs('p3d_base', CASH, sql);
      return { name, expect: 'allowed on base', got: r.ok ? 'allowed' : 'denied', pass: r.ok, err: r.err };
    });

    const fresh = snapshot('p3d_fresh');
    const upgrade = snapshot('p3d_upgrade');
    const onlyFresh = fresh.filter((x) => !upgrade.includes(x));
    const onlyUpgrade = upgrade.filter((x) => !fresh.includes(x));

    const failed = results.filter((r) => !r.pass);
    const trialFailed = trial.filter((r) => !r.pass);
    console.log(JSON.stringify({
      fresh: { cases: results.length, passed: results.length - failed.length, failed },
      trials: { cases: trial.length, passed: trial.length - trialFailed.length, failed: trialFailed },
      base: { cases: baseWrites.length, allowed: baseWrites.filter((r) => r.pass).length, results: baseWrites },
      catalog: { freshLines: fresh.length, upgradeLines: upgrade.length, onlyFresh, onlyUpgrade },
    }, null, 2));
    if (failed.length || trialFailed.length || baseWrites.some((r) => !r.pass) || onlyFresh.length || onlyUpgrade.length) process.exitCode = 1;
  } finally {
    try { docker('rm', '-f', NAME); } catch (_) { /* already gone */ }
  }
}

main().catch((e) => { console.error(e.stack || e); try { docker('rm', '-f', NAME); } catch (_) { /* */ } process.exitCode = 1; });
