-- Pharmacy 3D: makes the owner (admin) account and the pharmacy.
-- Run schema.sql first. Then:
--   1. Change the four values below (the password: at least 8 characters).
--   2. Press Run. The account is ready at once (no confirmation e-mail).
--   3. Delete this snippet from the SQL editor afterwards: it holds the password.
-- If the e-mail already has an account (made in the app), its password is left as it is.
do $$
declare
  owner_email    text := 'you@example.com';
  owner_password text := 'change-me-please';
  owner_name     text := 'Your name';
  pharmacy_name  text := 'Your pharmacy';
  uid uuid; sid text;
begin
  if owner_email = 'you@example.com' or owner_password = 'change-me-please' then
    raise exception 'Change the e-mail and password at the top first';
  end if;
  select id into uid from auth.users where lower(email) = lower(trim(owner_email));
  if uid is null then
    uid := p3d_new_user(owner_email, owner_password, owner_name);
  else
    update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = uid;
  end if;
  select shop into sid from p3d_members where user_id = uid and role = 'owner' limit 1;
  if sid is null then
    sid := 'ph-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 24);
    insert into p3d_shops (id, name, owner) values (sid, pharmacy_name, uid);
    insert into p3d_members (shop, user_id, email, name, role) values (sid, uid, lower(trim(owner_email)), owner_name, 'owner');
  end if;
  raise notice 'Ready: % is the owner of "%" (%)', owner_email, pharmacy_name, sid;
end $$;
