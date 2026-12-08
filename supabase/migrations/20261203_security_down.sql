-- 20261203_security_down.sql - reverses 20261203_security.sql.
-- One transaction. The stronger 10-character password rule is reverted here
-- too, so the migration is a true pair; keeping it is safer if you do not need
-- the older behaviour. The F-01 data cleanup cannot be undone: PIN/recovery
-- rows deleted from p3d_records, and recovery hashes removed from settings, are
-- gone. That is intentional (7lmiq.md F-01) and no down migration can bring it
-- back. The `search_path` hardening is kept on the helper functions and on the
-- definer functions recreated below: it closes a privilege-escalation path and
-- does not change behaviour.
begin;

drop function if exists p3d_push_drugs(jsonb), p3d_push_records(jsonb), p3d_push_moves(jsonb);
drop function if exists p3d_cashier_kind(text);

-- The 8-character checks from before F-15.
create or replace function p3d_new_user(mail text, pw text, full_name text, shop text default null) returns uuid
language plpgsql security definer set search_path = public, extensions, auth, pg_temp as $$
declare uid uuid := gen_random_uuid(); ts timestamptz := now();
begin
  mail := lower(trim(mail));
  if mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'bad e-mail address'; end if;
  if length(coalesce(pw, '')) < 8 then raise exception 'the password needs at least 8 characters'; end if;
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

create or replace function p3d_add_staff(p_shop text, p_email text, p_password text, p_name text, p_role text) returns text
language plpgsql security definer set search_path = public, extensions, auth, pg_temp as $$
declare uid uuid; confirmed timestamptz; result text := 'added';
begin
  if p3d_my_role(p_shop) is distinct from 'owner' then raise exception 'only the owner can add staff'; end if;
  if p_role not in ('pharmacist', 'cashier') then raise exception 'the role must be pharmacist or cashier'; end if;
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
  return result;
end $$;

create or replace function p3d_set_staff_password(p_shop text, p_user uuid, p_password text) returns void
language plpgsql security definer set search_path = public, extensions, auth, pg_temp as $$
begin
  if p3d_my_role(p_shop) is distinct from 'owner' then raise exception 'only the owner can do this'; end if;
  if length(coalesce(p_password, '')) < 8 then raise exception 'the password needs at least 8 characters'; end if;
  if not exists (select 1 from p3d_members m where m.shop = p_shop and m.user_id = p_user and m.role <> 'owner') then raise exception 'not staff of this pharmacy'; end if;
  update auth.users u set encrypted_password = crypt(p_password, gen_salt('bf')), updated_at = now()
    where u.id = p_user and u.raw_app_meta_data->>'p3d_shop' = p_shop;
  if not found then raise exception 'this person made their own account: they can use "Forgot password?" instead'; end if;
end $$;

drop function if exists p3d_password_ok(text);

-- The old all-member write policies and grants.
drop policy if exists p3d_drugs_read on p3d_drugs;
drop policy if exists p3d_drugs_staff on p3d_drugs;
create policy p3d_drugs_staff on p3d_drugs for all to authenticated using (p3d_is_member(shop)) with check (p3d_is_member(shop));
drop policy if exists p3d_records_read on p3d_records;
drop policy if exists p3d_records_staff on p3d_records;
create policy p3d_records_staff on p3d_records for all to authenticated using (p3d_is_member(shop)) with check (p3d_is_member(shop));
drop policy if exists p3d_moves_read on p3d_moves;
drop policy if exists p3d_moves_staff on p3d_moves;
create policy p3d_moves_staff on p3d_moves for all to authenticated using (p3d_is_member(shop)) with check (p3d_is_member(shop));
grant insert, update on p3d_drugs, p3d_records to authenticated;
grant insert on p3d_moves to authenticated;

commit;
