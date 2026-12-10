-- 20261210_review.sql - review fixes of 2026-12-10. Run after
-- 20261204_trials.sql (or with a fresh supabase/schema.sql, which already has
-- all of this). One transaction: nothing is half-applied.
--
-- 1. A cashier may no longer delete any record. Customers were the exception,
--    and deleting one wiped what that customer owed, with no trace.
-- 2. A device may not mark a row as written by 'server'. Audit lines from a
--    till used to be stamped 'server', so a forged line looked official.
-- 3. Every row written through the p3d_push_* functions records the account
--    that wrote it (author), set by the database from the session, never by the
--    device. Stock corrections and audit lines can be traced to a person.
begin;

alter table p3d_drugs add column if not exists author uuid;
alter table p3d_records add column if not exists author uuid;
alter table p3d_moves add column if not exists author uuid;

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
    insert into p3d_drugs (shop, id, data, deleted, device, author)
      values (s, r->>'id', r->'data', coalesce((r->>'deleted')::boolean, false), nullif(r->>'device', 'server'), auth.uid())
      on conflict (shop, id) do update set data = excluded.data, deleted = excluded.deleted, device = excluded.device, author = excluded.author;
  end loop;
end $$;

create or replace function p3d_push_records(p_rows jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb; s text; k text; r_role text; typ text; r_device text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    s := r->>'shop'; k := r->>'kind'; typ := r->'data'->>'type';
    -- 'server' marks rows only the database itself wrote (staff creation).
    -- A device may never claim it: a forged audit line would look official.
    r_device := nullif(r->>'device', 'server');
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
      -- Deleting a customer can wipe what they owe: a pharmacist's decision.
      if coalesce((r->>'deleted')::boolean, false) then raise exception 'only a pharmacist can delete %', k; end if;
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
    insert into p3d_records (shop, kind, id, data, deleted, device, author)
      values (s, k, r->>'id', r->'data', coalesce((r->>'deleted')::boolean, false), r_device, auth.uid())
      on conflict (shop, kind, id) do update set data = excluded.data, deleted = excluded.deleted, device = excluded.device, author = excluded.author;
  end loop;
end $$;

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
    insert into p3d_moves (shop, id, drug, bkey, meta, delta, device, author)
      values (s, m->>'id', m->>'drug', m->>'bkey', m->'meta', q, nullif(m->>'device', 'server'), auth.uid())
      on conflict (shop, id) do nothing;
  end loop;
end $$;

revoke execute on function p3d_push_drugs(jsonb), p3d_push_records(jsonb), p3d_push_moves(jsonb) from public, anon;
grant execute on function p3d_push_drugs(jsonb), p3d_push_records(jsonb), p3d_push_moves(jsonb) to authenticated;

commit;
