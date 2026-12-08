-- 20261204_trials_down.sql - reverses 20261204_trials.sql.
-- One transaction. Every trial shop and its data is deleted, so export a trial
-- before running this. Trial codes, operators and the permanent use records are
-- removed too: this is the down migration, not a normal cleanup. Everything
-- else returns to the definitions from 20261203_security.sql.
begin;

drop trigger if exists p3d_trial_limits on p3d_drugs;
drop trigger if exists p3d_trial_limits on p3d_records;
drop trigger if exists p3d_trial_limits on p3d_moves;
drop function if exists p3d_trial_limits();
drop function if exists p3d_redeem_trial(text);
drop function if exists p3d_issue_trial(text, text, integer);
drop function if exists p3d_is_operator();
drop function if exists p3d_create_trial_shop(text);
drop function if exists p3d_seed_trial(text, text);
drop function if exists p3d_cleanup_trials();
drop function if exists p3d_trial_open(text);

-- Remove the trial shops and their data: without the clock they would become
-- free permanent pharmacies.
delete from p3d_moves where shop in (select shop from p3d_trials);
delete from p3d_records where shop in (select shop from p3d_trials);
delete from p3d_drugs where shop in (select shop from p3d_trials);
delete from p3d_shops where id in (select shop from p3d_trials);
drop table if exists p3d_trial_codes;
drop table if exists p3d_trial_uses;
drop table if exists p3d_operators;
drop table if exists p3d_trials;

create or replace function p3d_is_member(s text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from p3d_members where shop = s and user_id = auth.uid())
$$;
create or replace function p3d_my_role(s text) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select role from p3d_members where shop = s and user_id = auth.uid()
$$;

drop function if exists p3d_my_shops();
create or replace function p3d_my_shops()
returns table (shop_id text, shop_name text, my_role text, my_name text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); mail text; nm text;
begin
  if me is null then raise exception 'not signed in'; end if;
  select lower(u.email), coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name')
    into mail, nm from auth.users u where u.id = me and u.email_confirmed_at is not null;
  if mail is not null then
    insert into p3d_members (shop, user_id, email, name, role)
      select i.shop, me, mail, coalesce(nullif(i.name, ''), nm), i.role from p3d_invites i where i.email = mail
      on conflict do nothing;
    delete from p3d_invites i where i.email = mail;
  end if;
  return query
    select m.shop, s.name, m.role, m.name
    from p3d_members m join p3d_shops s on s.id = m.shop
    where m.user_id = me order by m.added_at;
end $$;

create or replace function p3d_create_shop(shop_name text, code text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); sid text; mail text; nm text;
begin
  if me is null then raise exception 'not signed in'; end if;
  if code is not null and code !~ '^ph-[0-9a-f]{24}$' then raise exception 'bad pharmacy code'; end if;
  if (select count(*) from p3d_shops where owner = me) >= 5 then raise exception 'too many pharmacies'; end if;
  select lower(u.email), coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name')
    into mail, nm from auth.users u where u.id = me;
  sid := coalesce(code, 'ph-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 24));
  insert into p3d_shops (id, name, owner) values (sid, coalesce(shop_name, ''), me);
  insert into p3d_members (shop, user_id, email, name, role) values (sid, me, mail, nm, 'owner');
  return sid;
end $$;

revoke execute on function p3d_is_member(text), p3d_my_role(text), p3d_my_shops(), p3d_create_shop(text, text) from public, anon;
grant execute on function p3d_is_member(text), p3d_my_role(text), p3d_my_shops(), p3d_create_shop(text, text) to authenticated;

commit;
