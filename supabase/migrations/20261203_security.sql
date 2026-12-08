-- 20261203_security.sql - 7lmiq.md F-01, F-02, F-05, F-15.
-- Run after supabase/schema.sql, or on an existing install created by it.
-- One transaction: if any statement fails, nothing is half-applied.
--
-- F-01: delete PIN/recovery material older versions synced.
-- F-02/F-05: device writes go through role-checked functions; the data tables
--            become read-only to the browser. Cached roles no longer decide.
-- F-15: 10-character staff passwords, creation throttle, audit row.
begin;

-- PIN salts, PIN hashes and the recovery hash stay on the device that uses them
-- (7lmiq.md F-01). Delete anything an older version synced, and remove the
-- recovery hash from shared settings rows.
delete from p3d_records where kind = 'staff';
update p3d_records set data = data - 'recovery' where kind = 'settings' and data ? 'recovery';

-- ===== Accounts the owner makes for staff =====
-- A password needs 10 characters, including a letter and a number (7lmiq.md F-15).
create or replace function p3d_password_ok(pw text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select length(coalesce(pw, '')) >= 10 and coalesce(pw, '') ~ '[A-Za-z]' and coalesce(pw, '') ~ '[0-9]'
$$;

-- A ready-to-use e-mail + password account (like Authentication → Users → Add user,
-- with the e-mail already confirmed). Only the SQL editor and the functions below
-- may call it. `shop` marks the pharmacy that made it, so that pharmacy's owner
-- may later set a new password for it.
create or replace function p3d_new_user(mail text, pw text, full_name text, shop text default null) returns uuid
language plpgsql security definer set search_path = public, extensions, auth, pg_temp as $$
declare uid uuid := gen_random_uuid(); ts timestamptz := now();
begin
  mail := lower(trim(mail));
  if mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'bad e-mail address'; end if;
  if not p3d_password_ok(pw) then raise exception 'the password needs at least 10 characters, with a letter and a number'; end if;
  if exists (select 1 from auth.users u where lower(u.email) = mail) then raise exception 'that e-mail already has an account'; end if;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change)
    values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', mail, crypt(pw, gen_salt('bf')), ts,
      jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'p3d_shop', shop),
      jsonb_build_object('full_name', nullif(trim(coalesce(full_name, '')), '')), ts, ts, '', '', '', '');
  insert into auth.identities (id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), uid::text, uid, jsonb_build_object('sub', uid::text, 'email', mail, 'email_verified', true), 'email', ts, ts, ts);
  return uid;
end $$;

-- The owner adds a member of staff. With no account yet for that e-mail, one is
-- made with the password given; an existing (confirmed) account is just added.
-- Returns 'created' or 'added'.
create or replace function p3d_add_staff(p_shop text, p_email text, p_password text, p_name text, p_role text) returns text
language plpgsql security definer set search_path = public, extensions, auth, pg_temp as $$
declare uid uuid; confirmed timestamptz; result text := 'added'; aid text := 'a' || replace(gen_random_uuid()::text, '-', '');
begin
  if p3d_my_role(p_shop) is distinct from 'owner' then raise exception 'only the owner can add staff'; end if;
  if p_role not in ('pharmacist', 'cashier') then raise exception 'the role must be pharmacist or cashier'; end if;
  -- A password is a staff-account creation, not a bulk import: 10 per 10 minutes.
  if (select count(*) from p3d_members m where m.shop = p_shop and m.role <> 'owner' and m.added_at > now() - interval '10 minutes') >= 10 then
    raise exception 'too many staff added recently, try again later';
  end if;
  p_email := lower(trim(p_email));
  select u.id, u.email_confirmed_at into uid, confirmed from auth.users u where lower(u.email) = p_email;
  if uid is null then
    uid := p3d_new_user(p_email, p_password, p_name, p_shop); result := 'created';
  elsif confirmed is null then
    raise exception 'that e-mail has an account that is not confirmed yet';
  end if;
  if exists (select 1 from p3d_members m where m.shop = p_shop and m.user_id = uid and m.role = 'owner') then raise exception 'that is the owner'; end if;
  insert into p3d_members (shop, user_id, email, name, role) values (p_shop, uid, p_email, nullif(trim(coalesce(p_name, '')), ''), p_role)
    on conflict (shop, user_id) do update set role = excluded.role, name = coalesce(excluded.name, p3d_members.name);
  delete from p3d_invites i where i.shop = p_shop and i.email = p_email;
  -- Leave a trail of who was added, so a strange account can be traced.
  insert into p3d_records (shop, kind, id, data, deleted, device)
    values (p_shop, 'audit', aid,
      jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'action', 'staff', 'detail', p_email || ' · ' || p_role), false, 'server')
    on conflict do nothing;
  return result;
end $$;

-- The owner sets a new password for an account their pharmacy made.
create or replace function p3d_set_staff_password(p_shop text, p_user uuid, p_password text) returns void
language plpgsql security definer set search_path = public, extensions, auth, pg_temp as $$
begin
  if p3d_my_role(p_shop) is distinct from 'owner' then raise exception 'only the owner can do this'; end if;
  if not p3d_password_ok(p_password) then raise exception 'the password needs at least 10 characters, with a letter and a number'; end if;
  if not exists (select 1 from p3d_members m where m.shop = p_shop and m.user_id = p_user and m.role <> 'owner') then raise exception 'not staff of this pharmacy'; end if;
  update auth.users u set encrypted_password = crypt(p_password, gen_salt('bf')), updated_at = now()
    where u.id = p_user and u.raw_app_meta_data->>'p3d_shop' = p_shop;
  if not found then raise exception 'this person made their own account: they can use "Forgot password?" instead'; end if;
end $$;

-- Pin the search path of the older helpers too. With pg_temp left implicit it
-- is searched first, so a signed-in user could create a temporary p3d_members
-- or helper and have a security-definer function read it.
alter function p3d_is_member(text) set search_path = public, pg_temp;
alter function p3d_my_role(text) set search_path = public, pg_temp;
alter function p3d_my_shops() set search_path = public, pg_temp;
alter function p3d_create_shop(text, text) set search_path = public, pg_temp;

-- ===== Device writes, checked on the server (7lmiq.md F-02, F-05) =====
-- The browser no longer writes the data tables directly. Every change goes
-- through one of these functions, which reads the caller's *current* role from
-- p3d_members. A stale cached role in a browser therefore cannot grant more
-- than the server says.
create or replace function p3d_cashier_kind(k text) returns boolean
language sql immutable set search_path = public, pg_temp as $$ select k in ('sale', 'customer', 'ledger', 'closing', 'audit') $$;

-- Medicines, prices and costs: owner or pharmacist.
create or replace function p3d_push_drugs(p_rows jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb; s text; r_role text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    s := r->>'shop';
    r_role := p3d_my_role(s);
    if r_role is null then raise exception 'not a member of this pharmacy'; end if;
    if r_role not in ('owner', 'pharmacist') then raise exception 'only a pharmacist can change medicines'; end if;
    insert into p3d_drugs (shop, id, data, deleted, device)
      values (s, r->>'id', r->'data', coalesce((r->>'deleted')::boolean, false), r->>'device')
      on conflict (shop, id) do update set data = excluded.data, deleted = excluded.deleted, device = excluded.device;
  end loop;
end $$;

-- Records: a cashier may write sales, customers, credit payments, closings and
-- audit lines, but never settings, staff, purchases/orders, write-offs, or a
-- refund. Everything else needs an owner or pharmacist.
create or replace function p3d_push_records(p_rows jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb; s text; k text; r_role text; typ text; r_device text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    s := r->>'shop'; k := r->>'kind'; typ := r->'data'->>'type';
    -- Audit lines are written by the server, not by whichever device sent them.
    r_device := case when k = 'audit' then 'server' else r->>'device' end;
    -- PIN/recovery material and medicines never travel as generic records,
    -- whatever the caller's role (7lmiq.md F-01, F-02).
    -- A legacy staff row may only be tombstoned (data null), so a device can
    -- clean up what older versions synced without ever storing a verifier.
    if k = 'staff' then
      if not coalesce((r->>'deleted')::boolean, false) or (r->'data' is not null and r->'data' <> 'null'::jsonb) then
        raise exception 'staff sign-in data stays on the device';
      end if;
    end if;
    if k = 'drug' then raise exception 'medicines go through p3d_push_drugs'; end if;
    if k = 'settings' and coalesce((r->'data') ? 'recovery', false) then raise exception 'recovery data stays on the device'; end if;
    r_role := p3d_my_role(s);
    if r_role is null then raise exception 'not a member of this pharmacy'; end if;
    if r_role not in ('owner', 'pharmacist') then
      if not p3d_cashier_kind(k) then raise exception 'only a pharmacist can change %', k; end if;
      if coalesce((r->>'deleted')::boolean, false) and k <> 'customer' then raise exception 'only a pharmacist can delete %', k; end if;
      if typ in ('refund', 'payout') then raise exception 'only a pharmacist can record a refund'; end if;
      -- An audit line is evidence: a cashier may append one but never change one.
      if k = 'audit' and exists (
          select 1 from p3d_records x where x.shop = s and x.kind = k and x.id = r->>'id'
            and (x.data is distinct from r->'data' or x.deleted is distinct from coalesce((r->>'deleted')::boolean, false))) then
        raise exception 'an audit line cannot be changed';
      end if;
      -- Rows the server wrote (the staff-creation audit, for one) are not the till's to edit.
      if exists (
          select 1 from p3d_records x where x.shop = s and x.kind = k and x.id = r->>'id' and x.device = 'server'
            and (x.data is distinct from r->'data' or x.deleted is distinct from coalesce((r->>'deleted')::boolean, false))) then
        raise exception 'a server-written row cannot be changed';
      end if;
      -- A cashier may record only the two ledger lines a sale makes: the credit
      -- it leaves and the payment that reduces it, with the matching sign.
      if k = 'ledger' then
        if coalesce(typ, '') not in ('credit', 'payment') then raise exception 'only a pharmacist can record this credit line'; end if;
        if typ = 'credit' and coalesce((r->'data'->>'amount')::numeric, 0) <= 0 then raise exception 'a credit line needs a positive amount'; end if;
        if typ = 'payment' and coalesce((r->'data'->>'amount')::numeric, 0) >= 0 then raise exception 'a payment line needs a negative amount'; end if;
      end if;
      if k = 'sale' and coalesce((r->'data'->>'total')::numeric, 0) < 0 then raise exception 'a sale total cannot be negative'; end if;
      -- A sale or credit payment is a receipt, not a draft: the same retry is
      -- fine, but a cashier cannot rewrite one that is already recorded.
      if k in ('sale', 'ledger') and exists (
          select 1 from p3d_records x where x.shop = s and x.kind = k and x.id = r->>'id'
            and (x.data is distinct from r->'data' or x.deleted is distinct from coalesce((r->>'deleted')::boolean, false))) then
        raise exception 'a cashier cannot change a recorded %', k;
      end if;
      if exists (select 1 from p3d_records x where x.shop = s and x.kind = k and x.id = r->>'id'
                 and x.data->>'type' in ('refund', 'payout')) then
        raise exception 'only a pharmacist can change a refund';
      end if;
    end if;
    insert into p3d_records (shop, kind, id, data, deleted, device)
      values (s, k, r->>'id', r->'data', coalesce((r->>'deleted')::boolean, false), r_device)
      on conflict (shop, kind, id) do update set data = excluded.data, deleted = excluded.deleted, device = excluded.device;
  end loop;
end $$;

-- Stock moves: a sale takes stock out, so a cashier may only add negative moves.
-- Receiving stock or a positive correction needs an owner or pharmacist.
create or replace function p3d_push_moves(p_moves jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare m jsonb; s text; r_role text; q integer;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  for m in select * from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) loop
    s := m->>'shop'; q := coalesce((m->>'delta')::integer, 0);
    r_role := p3d_my_role(s);
    if r_role is null then raise exception 'not a member of this pharmacy'; end if;
    if r_role not in ('owner', 'pharmacist') and q >= 0 then raise exception 'only a pharmacist can add stock'; end if;
    if not exists (select 1 from p3d_drugs d where d.shop = s and d.id = m->>'drug') then
      raise exception 'unknown medicine: %', m->>'drug';
    end if;
    insert into p3d_moves (shop, id, drug, bkey, meta, delta, device)
      values (s, m->>'id', m->>'drug', m->>'bkey', m->'meta', q, m->>'device')
      on conflict (shop, id) do nothing;
  end loop;
end $$;


alter table p3d_shops enable row level security;
alter table p3d_members enable row level security;
alter table p3d_invites enable row level security;
alter table p3d_drugs enable row level security;
alter table p3d_records enable row level security;
alter table p3d_moves enable row level security;

-- The older shop-code rules (anyone with the code) are removed.
drop policy if exists p3d_records_shop on p3d_records;
drop policy if exists p3d_moves_shop on p3d_moves;

drop policy if exists p3d_shops_read on p3d_shops;
create policy p3d_shops_read on p3d_shops for select to authenticated using (p3d_is_member(id));
drop policy if exists p3d_shops_owner on p3d_shops;
create policy p3d_shops_owner on p3d_shops for update to authenticated using (p3d_my_role(id) = 'owner') with check (p3d_my_role(id) = 'owner');

drop policy if exists p3d_members_read on p3d_members;
create policy p3d_members_read on p3d_members for select to authenticated using (p3d_is_member(shop));
drop policy if exists p3d_members_edit on p3d_members;
create policy p3d_members_edit on p3d_members for update to authenticated
  using (p3d_my_role(shop) = 'owner' and role <> 'owner') with check (p3d_my_role(shop) = 'owner' and role <> 'owner');
drop policy if exists p3d_members_remove on p3d_members;
create policy p3d_members_remove on p3d_members for delete to authenticated using (p3d_my_role(shop) = 'owner' and role <> 'owner');

drop policy if exists p3d_invites_owner on p3d_invites;
create policy p3d_invites_owner on p3d_invites for all to authenticated
  using (p3d_my_role(shop) = 'owner') with check (p3d_my_role(shop) = 'owner');

-- Data tables are read-only to the browser; writes go through the functions above.
drop policy if exists p3d_drugs_staff on p3d_drugs;
drop policy if exists p3d_drugs_read on p3d_drugs;
create policy p3d_drugs_read on p3d_drugs for select to authenticated using (p3d_is_member(shop));
drop policy if exists p3d_records_staff on p3d_records;
drop policy if exists p3d_records_read on p3d_records;
create policy p3d_records_read on p3d_records for select to authenticated using (p3d_is_member(shop));
drop policy if exists p3d_moves_staff on p3d_moves;
drop policy if exists p3d_moves_read on p3d_moves;
create policy p3d_moves_read on p3d_moves for select to authenticated using (p3d_is_member(shop));

revoke all on p3d_shops, p3d_members, p3d_invites, p3d_drugs, p3d_records, p3d_moves, p3d_stock from anon;
grant select, update on p3d_shops to authenticated;
grant select, update, delete on p3d_members to authenticated;
grant select, insert, update, delete on p3d_invites to authenticated;
revoke insert, update, delete on p3d_drugs, p3d_records, p3d_moves from authenticated;
grant select on p3d_drugs, p3d_records, p3d_moves to authenticated;
grant select on p3d_stock to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke execute on function p3d_is_member(text), p3d_my_role(text), p3d_my_shops(), p3d_create_shop(text, text) from public, anon;
grant execute on function p3d_is_member(text), p3d_my_role(text), p3d_my_shops(), p3d_create_shop(text, text) to authenticated;
revoke execute on function p3d_password_ok(text), p3d_cashier_kind(text) from public, anon, authenticated;
revoke execute on function p3d_new_user(text, text, text, text) from public, anon, authenticated;
revoke execute on function p3d_add_staff(text, text, text, text, text), p3d_set_staff_password(text, uuid, text) from public, anon;
grant execute on function p3d_add_staff(text, text, text, text, text), p3d_set_staff_password(text, uuid, text) to authenticated;
revoke execute on function p3d_push_drugs(jsonb), p3d_push_records(jsonb), p3d_push_moves(jsonb) from public, anon;
grant execute on function p3d_push_drugs(jsonb), p3d_push_records(jsonb), p3d_push_moves(jsonb) to authenticated;


commit;