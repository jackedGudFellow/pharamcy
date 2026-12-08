-- 20261204_trials.sql - 7lmiq.md section 7, feature 5 (seven-day trials).
-- Run after supabase/schema.sql (or after 20261203_security.sql). One
-- transaction: if any statement fails, nothing is half-applied.
--
-- Isolation: same Supabase project, row-level security. A trial is a normal
-- shop with a row in p3d_trials. p3d_is_member and p3d_my_role stop answering
-- when it has run out, so the row policies and the p3d_push_* functions refuse
-- it even if the browser ignores the banner.
--
-- Trials are issued, not self-served: p3d_operators is filled only by the
-- database owner, p3d_issue_trial makes a one-time code for one e-mail, and
-- p3d_redeem_trial creates the trial. p3d_trial_uses is permanent.
begin;

-- A shop may carry a trial clock. Expiry is enforced by p3d_is_member and
-- p3d_my_role, not by the app. "converted" means the project owner kept the
-- shop after the trial; the clock no longer applies.
create table if not exists p3d_trials (
  shop text primary key references p3d_shops on delete cascade,
  started_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  created_by uuid not null default auth.uid(),
  status text not null default 'active' check (status in ('active', 'converted')),
  converted_at timestamptz
);
create index if not exists p3d_trials_end on p3d_trials (expires_at) where status = 'active';

-- Who may hand out trials. The database owner fills this table in the SQL
-- editor; no client can write it. An operator is a normal signed-in account.
create table if not exists p3d_operators (
  user_id uuid primary key references auth.users on delete cascade,
  added_at timestamptz not null default now()
);

-- One-time trial codes, bound to the customer's e-mail and an expiry date.
-- Only an operator makes one; only that e-mail can redeem it, once.
create table if not exists p3d_trial_codes (
  code text primary key check (code = lower(code)),
  email text not null check (email = lower(email)),
  shop_name text not null default '',
  created_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_by uuid references auth.users on delete set null,
  used_at timestamptz,
  trial_shop text references p3d_shops on delete set null
);
create index if not exists p3d_trial_codes_email on p3d_trial_codes (email);

-- The permanent trial record. Cleanup never touches this table, so deleting the
-- trial shop does not give the account or the e-mail a second free trial.
create table if not exists p3d_trial_uses (
  user_id uuid primary key,
  email text not null,
  shop text,
  started_at timestamptz not null default now()
);
create unique index if not exists p3d_trial_uses_email on p3d_trial_uses (email);

-- ===== Who may do what =====
-- A trial pharmacy is a normal shop with a clock. Once the clock has run out
-- this returns false, so every row policy and every write function below refuses
-- the shop. The banner in the app only repeats the same fact; it is not the guard.
create or replace function p3d_trial_open(s text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select not exists (
    select 1 from p3d_trials t
     where t.shop = s and t.status = 'active' and t.expires_at <= now()
  )
$$;
create or replace function p3d_is_member(s text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from p3d_members where shop = s and user_id = auth.uid())
     and p3d_trial_open(s)
$$;
create or replace function p3d_my_role(s text) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select role from p3d_members where shop = s and user_id = auth.uid() and p3d_trial_open(s)
$$;

-- After signing in: accept invites for this (confirmed) e-mail, then list my
-- pharmacies. A trial still appears after it has run out, so its owner reaches
-- the export screen instead of finding the shop silently missing from the list.
drop function if exists p3d_my_shops();
create or replace function p3d_my_shops()
returns table (shop_id text, shop_name text, my_role text, my_name text,
               trial_ends_at timestamptz, trial_status text,
               trial_days_left integer, trial_expired boolean)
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
    select m.shop, s.name, m.role, m.name,
           case when t.status = 'active' then t.expires_at else null end, t.status,
           case when t.status = 'active'
                then greatest(0, ceil(extract(epoch from (t.expires_at - now())) / 86400))::integer
                else null end,
           case when t.status = 'active' then t.expires_at <= now() else null end
    from p3d_members m join p3d_shops s on s.id = m.shop
    left join p3d_trials t on t.shop = m.shop
    where m.user_id = me order by m.added_at;
end $$;

-- The owner creates the pharmacy. A pharmacy that synced with the older shop
-- code passes that code to keep its data. A trial shop is its own allowance and
-- does not use one of the five paid shops.
create or replace function p3d_create_shop(shop_name text, code text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); sid text; mail text; nm text;
begin
  if me is null then raise exception 'not signed in'; end if;
  if code is not null and code !~ '^ph-[0-9a-f]{24}$' then raise exception 'bad pharmacy code'; end if;
  if (select count(*) from p3d_shops s where s.owner = me
        and not exists (select 1 from p3d_trials t where t.shop = s.id and t.status = 'active')) >= 5 then
    raise exception 'too many pharmacies';
  end if;
  select lower(u.email), coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name')
    into mail, nm from auth.users u where u.id = me;
  sid := coalesce(code, 'ph-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 24));
  insert into p3d_shops (id, name, owner) values (sid, coalesce(shop_name, ''), me);
  insert into p3d_members (shop, user_id, email, name, role) values (sid, me, mail, nm, 'owner');
  return sid;
end $$;

-- ===== Seven-day trials =====
-- A trial is given, not self-served. An operator (a row in p3d_operators, put
-- there by the database owner) issues a one-time code tied to the customer's
-- e-mail. Redeeming it creates the trial shop. One trial per account, ever.
create or replace function p3d_is_operator() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from p3d_operators where user_id = auth.uid())
$$;

-- The database owner or an operator may hand out a code. The SQL editor has no
-- JWT (auth.uid() is null), which is how the owner uses it before any operator
-- account exists.
create or replace function p3d_issue_trial(p_email text, p_shop_name text default '', p_days integer default 14) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); mail text; new_code text; tries integer := 0;
begin
  if me is not null and not p3d_is_operator() then raise exception 'only an operator can issue a trial code'; end if;
  mail := lower(trim(coalesce(p_email, '')));
  if mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'bad e-mail address'; end if;
  if p_days is null or p_days < 1 or p_days > 90 then raise exception 'a trial code needs between 1 and 90 days'; end if;
  if exists (select 1 from p3d_trial_uses where email = mail) then raise exception 'that e-mail already used its trial'; end if;
  loop
    tries := tries + 1;
    new_code := 'trial-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)
         || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)
         || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)
         || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)
         || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4);
    insert into p3d_trial_codes (code, email, shop_name, created_by, expires_at)
      values (new_code, mail, coalesce(nullif(trim(coalesce(p_shop_name, '')), ''), ''), me, now() + make_interval(days => p_days))
      on conflict (code) do nothing;
    if found then return new_code; end if;
    if tries >= 5 then raise exception 'could not make a trial code'; end if;
  end loop;
end $$;

-- Internal: make the shop and its demo. No client may call this directly; only
-- p3d_redeem_trial does, after checking the code and the permanent use record.
create or replace function p3d_create_trial_shop(shop_name text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); sid text; mail text; nm text; label text;
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtextextended(me::text, 0));
  select lower(u.email), coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name')
    into mail, nm from auth.users u where u.id = me;
  if exists (select 1 from p3d_trial_uses where user_id = me or email = mail) then
    raise exception 'this account has already used its trial';
  end if;
  if exists (
    select 1 from p3d_trials t join p3d_shops s on s.id = t.shop
     where s.owner = me and t.status = 'active' and t.expires_at > now()
  ) then raise exception 'a trial is already running'; end if;
  label := nullif(trim(coalesce(shop_name, '')), '');
  if label is null then label := 'Trial pharmacy'; end if;
  sid := 'ph-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 24);
  insert into p3d_shops (id, name, owner) values (sid, label, me);
  insert into p3d_members (shop, user_id, email, name, role) values (sid, me, mail, nm, 'owner');
  insert into p3d_trials (shop, expires_at, created_by) values (sid, now() + interval '7 days', me);
  perform p3d_seed_trial(sid, label);
  return sid;
end $$;

-- Redeem a code issued for this account's confirmed e-mail. The code row is
-- locked for the check, then used once. The permanent use record is written in
-- the same transaction, so a crash or a retry cannot hand out a second trial.
create or replace function p3d_redeem_trial(p_code text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); mail text; norm text; tc p3d_trial_codes%ROWTYPE; sid text;
begin
  if me is null then raise exception 'not signed in'; end if;
  norm := lower(regexp_replace(coalesce(p_code, ''), '[^a-z0-9]', '', 'g'));
  if left(norm, 5) <> 'trial' then norm := 'trial' || norm; end if;
  select c.* into tc from p3d_trial_codes c
    where replace(c.code, '-', '') = norm for update;
  if not found then raise exception 'no such trial code'; end if;
  if tc.used_at is not null then raise exception 'this trial code was already used'; end if;
  if tc.expires_at <= now() then raise exception 'this trial code has expired'; end if;
  select lower(u.email) into mail from auth.users u
    where u.id = me and u.email_confirmed_at is not null;
  if mail is null then raise exception 'confirm your e-mail before using a trial code'; end if;
  if tc.email <> mail then raise exception 'this trial code is for another e-mail'; end if;
  if exists (select 1 from p3d_trial_uses where user_id = me or email = mail) then
    raise exception 'this account has already used its trial';
  end if;
  sid := p3d_create_trial_shop(tc.shop_name);
  insert into p3d_trial_uses (user_id, email, shop) values (me, mail, sid);
  update p3d_trial_codes set used_by = me, used_at = now(), trial_shop = sid where code = tc.code;
  return sid;
end $$;

-- Data a trial starts with. It is written under the trial's own shop id, so no
-- two trials (and no real pharmacy) share a row.
create or replace function p3d_seed_trial(p_shop text, p_name text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into p3d_drugs (shop, id, data, deleted, device)
    select p_shop, d.id, d.data, false, 'seed'
    from jsonb_to_recordset($drugs$[{"id":"d01","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s1","id":"d01","name":"Panadol 500mg","nameAr":"بنادول ٥٠٠ ملغ","generic":"Paracetamol","ingredientKey":"paracetamol","barcode":"6281001100015","category":"Pain","form":"box","color":"#1d4ed8","cost":1750,"price":2500,"loc":{"unit":"A","level":3,"slot":0}}},{"id":"d02","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s1","id":"d02","name":"Panadol Extra","nameAr":"بنادول اكسترا","generic":"Paracetamol + Caffeine","ingredientKey":"paracetamol","barcode":"6281001100022","category":"Pain","form":"box","color":"#dc2626","cost":2250,"price":3250,"loc":{"unit":"A","level":3,"slot":1}}},{"id":"d03","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s1","id":"d03","name":"Adol 500mg","nameAr":"أدول ٥٠٠ ملغ","generic":"Paracetamol","ingredientKey":"paracetamol","barcode":"6291100200103","category":"Pain","form":"box","color":"#0891b2","cost":1250,"price":2000,"loc":{"unit":"A","level":3,"slot":2}}},{"id":"d04","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s1","id":"d04","name":"Brufen 400mg","nameAr":"بروفين ٤٠٠ ملغ","generic":"Ibuprofen","ingredientKey":"ibuprofen","barcode":"5000456012345","category":"Pain","form":"box","color":"#be185d","cost":2000,"price":3000,"loc":{"unit":"A","level":2,"slot":0}}},{"id":"d05","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s1","id":"d05","name":"Brufen Syrup 100ml","nameAr":"شراب بروفين","generic":"Ibuprofen","ingredientKey":"ibuprofen","barcode":"5000456012352","category":"Pain","form":"bottle","color":"#f97316","cost":2500,"price":3750,"loc":{"unit":"A","level":2,"slot":1}}},{"id":"d09","data":{"minStock":5,"rx":true,"fridge":false,"supplierId":"s3","id":"d09","name":"Augmentin 1g","nameAr":"أوگمنتين ١ غم","generic":"Amoxicillin + Clavulanate","ingredientKey":"amoxiclav","barcode":"5000123456789","category":"Antibiotic","form":"box","color":"#7c3aed","cost":7000,"price":9500,"loc":{"unit":"B","level":3,"slot":0}}},{"id":"d10","data":{"minStock":5,"rx":true,"fridge":false,"supplierId":"s3","id":"d10","name":"Amoxil 500mg","nameAr":"أموكسيل ٥٠٠ ملغ","generic":"Amoxicillin","ingredientKey":"amoxicillin","barcode":"5000123456796","category":"Antibiotic","form":"box","color":"#ca8a04","cost":3000,"price":4250,"loc":{"unit":"B","level":3,"slot":1}}},{"id":"d12","data":{"minStock":5,"rx":true,"fridge":false,"supplierId":"s3","id":"d12","name":"Flagyl 500mg","nameAr":"فلاجيل ٥٠٠ ملغ","generic":"Metronidazole","ingredientKey":"metronidazole","barcode":"3400930000116","category":"Antibiotic","form":"box","color":"#e11d48","cost":2000,"price":3000,"loc":{"unit":"B","level":2,"slot":2}}},{"id":"d15","data":{"minStock":5,"rx":true,"fridge":false,"supplierId":"s2","id":"d15","name":"Glucophage 850mg","nameAr":"گلوكوفاج ٨٥٠ ملغ","generic":"Metformin","ingredientKey":"metformin","barcode":"3400935000017","category":"Diabetes","form":"box","color":"#0284c7","cost":2500,"price":3500,"loc":{"unit":"C","level":3,"slot":0}}},{"id":"d17","data":{"minStock":5,"rx":true,"fridge":false,"supplierId":"s2","id":"d17","name":"Concor 5mg","nameAr":"كونكور ٥ ملغ","generic":"Bisoprolol","ingredientKey":"bisoprolol","barcode":"4054839000015","category":"Heart","form":"box","color":"#9333ea","cost":4000,"price":5500,"loc":{"unit":"C","level":2,"slot":0}}},{"id":"d18","data":{"minStock":5,"rx":true,"fridge":false,"supplierId":"s2","id":"d18","name":"Lipitor 20mg","nameAr":"ليبيتور ٢٠ ملغ","generic":"Atorvastatin","ingredientKey":"atorvastatin","barcode":"5415062300029","category":"Heart","form":"box","color":"#1e40af","cost":9500,"price":13000,"loc":{"unit":"C","level":2,"slot":2}}},{"id":"d21","data":{"minStock":4,"rx":true,"fridge":true,"supplierId":"s2","id":"d21","name":"Lantus SoloStar","nameAr":"لانتوس سولوستار","generic":"Insulin glargine","ingredientKey":"insulin-glargine","barcode":"3400935500012","category":"Diabetes","form":"pen","color":"#7c3aed","cost":28000,"price":35000,"loc":{"unit":"F","level":2,"slot":0}}},{"id":"d23","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s1","id":"d23","name":"Nexium 40mg","nameAr":"نيكسيوم ٤٠ ملغ","generic":"Esomeprazole","ingredientKey":"esomeprazole","barcode":"7310000000017","category":"Stomach","form":"box","color":"#a21caf","cost":10000,"price":14000,"loc":{"unit":"D","level":3,"slot":0}}},{"id":"d24","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s1","id":"d24","name":"Losec 20mg","nameAr":"لوسك ٢٠ ملغ","generic":"Omeprazole","ingredientKey":"omeprazole","barcode":"7310000000024","category":"Stomach","form":"box","color":"#be123c","cost":5000,"price":7000,"loc":{"unit":"D","level":3,"slot":1}}},{"id":"d26","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s4","id":"d26","name":"Zyrtec 10mg","nameAr":"زيرتك ١٠ ملغ","generic":"Cetirizine","ingredientKey":"cetirizine","barcode":"5410000000012","category":"Allergy","form":"box","color":"#4f46e5","cost":3000,"price":4500,"loc":{"unit":"D","level":2,"slot":2}}},{"id":"d27","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s4","id":"d27","name":"Claritine 10mg","nameAr":"كلاريتين ١٠ ملغ","generic":"Loratadine","ingredientKey":"loratadine","barcode":"5410000000029","category":"Allergy","form":"box","color":"#0ea5e9","cost":2750,"price":4000,"loc":{"unit":"D","level":2,"slot":3}}},{"id":"d28","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s4","id":"d28","name":"Otrivin Nasal Spray","nameAr":"أوتريفين بخاخ أنف","generic":"Xylometazoline","ingredientKey":"xylometazoline","barcode":"7613421000019","category":"Cold","form":"spray","color":"#0284c7","cost":2500,"price":3750,"loc":{"unit":"D","level":1,"slot":0}}},{"id":"d29","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s4","id":"d29","name":"Prospan Syrup","nameAr":"شراب بروسبان","generic":"Ivy leaf extract","ingredientKey":"ivy","barcode":"4020240000015","category":"Cold","form":"bottle","color":"#16a34a","cost":5000,"price":7500,"loc":{"unit":"D","level":1,"slot":2}}},{"id":"d30","data":{"minStock":5,"rx":true,"fridge":false,"supplierId":"s3","id":"d30","name":"Ventolin Inhaler","nameAr":"بخاخ فنتولين","generic":"Salbutamol","ingredientKey":"salbutamol","barcode":"5000123000016","category":"Respiratory","form":"inhaler","color":"#2563eb","cost":4500,"price":6500,"loc":{"unit":"D","level":0,"slot":0}}},{"id":"d31","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s4","id":"d31","name":"Centrum Adults","nameAr":"سنتروم للبالغين","generic":"Multivitamin","ingredientKey":"multivitamin","barcode":"3004620000011","category":"Vitamins","form":"bottle","color":"#7c2d12","cost":14000,"price":19000,"loc":{"unit":"E","level":3,"slot":0}}},{"id":"d33","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s1","id":"d33","name":"Fucidin Cream 2%","nameAr":"كريم فيوسيدين","generic":"Fusidic acid","ingredientKey":"fusidic-acid","barcode":"5701943000014","category":"Skin","form":"tube","color":"#dc2626","cost":4000,"price":6000,"loc":{"unit":"E","level":2,"slot":0}}},{"id":"d34","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s4","id":"d34","name":"Strepsils Honey & Lemon","nameAr":"ستربسلز عسل وليمون","generic":"Amylmetacresol","ingredientKey":"amylmetacresol","barcode":"5000158062016","category":"Cold","form":"blister","color":"#eab308","cost":2000,"price":3000,"loc":{"unit":"G","level":2,"slot":1}}},{"id":"d35","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s1","id":"d35","name":"Bepanthen Ointment","nameAr":"مرهم بيبانثين","generic":"Dexpanthenol","ingredientKey":"dexpanthenol","barcode":"4008500150010","category":"Skin","form":"tube","color":"#0f766e","cost":5000,"price":7500,"loc":{"unit":"G","level":2,"slot":3}}},{"id":"d36","data":{"minStock":5,"rx":false,"fridge":false,"supplierId":"s4","id":"d36","name":"Dettol Antiseptic","nameAr":"ديتول مطهر","generic":"Chloroxylenol","ingredientKey":"chloroxylenol","barcode":"6281006400018","category":"First aid","form":"bottle","color":"#166534","cost":3500,"price":5000,"loc":{"unit":"G","level":1,"slot":0}}}]$drugs$::jsonb) as d(id text, data jsonb);

  insert into p3d_moves (shop, id, drug, bkey, meta, delta, device)
    select p_shop, 'seed-' || v.drug || '-' || v.bkey, v.drug, v.bkey,
           jsonb_build_object('batch', v.batch, 'expiry', to_char(current_date + v.days, 'YYYY-MM-DD')),
           v.qty, 'seed'
    from (values
    ('d01', 'b1', 14, 'PN2405', 75),
    ('d01', 'b2', 50, 'PN2511', 420),
    ('d03', 'b1', 38, 'B97639', 510),
    ('d04', 'b1', 27, 'B97640', 250),
    ('d05', 'b1', 9, 'B97641', 40),
    ('d09', 'b1', 6, 'AG118', 45),
    ('d09', 'b2', 12, 'AG207', 200),
    ('d10', 'b1', 4, 'B97667', 150),
    ('d12', 'b1', 24, 'B97669', 25),
    ('d15', 'b1', 45, 'B97672', 540),
    ('d17', 'b1', 20, 'B97674', 480),
    ('d18', 'b1', 12, 'B97675', 390),
    ('d21', 'b1', 10, 'B97699', 120),
    ('d23', 'b1', 15, 'B97701', 450),
    ('d24', 'b1', 19, 'B97702', 330),
    ('d26', 'b1', 26, 'B97704', 560),
    ('d27', 'b1', 17, 'B97705', 410),
    ('d28', 'b1', 21, 'B97706', 380),
    ('d29', 'b1', 12, 'B97707', 18),
    ('d30', 'b1', 9, 'B97729', 260),
    ('d31', 'b1', 8, 'B97730', 640),
    ('d33', 'b1', 15, 'B97732', 350),
    ('d34', 'b0', 6, 'ST0925', -12),
    ('d34', 'b1', 34, 'ST2603', 460),
    ('d35', 'b1', 11, 'B97734', 520),
    ('d36', 'b1', 18, 'B97735', 900)
    ) as v(drug, bkey, qty, batch, days);

  insert into p3d_records (shop, kind, id, data, deleted, device) values
    (p_shop, 'layout', 'main', $layout$
{"room":{"width":18,"depth":13},"units":[{"id":"A","name":"Pain & Fever","nameAr":"المسكنات وخافضات الحرارة","type":"shelf","x":-5.2,"z":-5.9,"rot":0,"width":3.2,"levels":5,"slots":6,"color":"#2f7bf6"},{"id":"B","name":"Antibiotics","nameAr":"المضادات الحيوية","type":"shelf","x":-1.6,"z":-5.9,"rot":0,"width":3.2,"levels":5,"slots":6,"color":"#e2574c"},{"id":"C","name":"Chronic Care","nameAr":"الأمراض المزمنة","type":"shelf","x":2,"z":-5.9,"rot":0,"width":3.2,"levels":5,"slots":6,"color":"#8b5cf6"},{"id":"F","name":"Fridge 2–8°C","nameAr":"الثلاجة ٢–٨ م","type":"fridge","x":5.9,"z":-5.8,"rot":0,"width":1.6,"levels":4,"slots":3,"color":"#0ea5b7"},{"id":"D","name":"Cold, Allergy & Stomach","nameAr":"الزكام والحساسية والمعدة","type":"shelf","x":-8.4,"z":-0.6,"rot":1.5707963267948966,"width":3.6,"levels":5,"slots":6,"color":"#16a34a"},{"id":"E","name":"Vitamins & Skin","nameAr":"الفيتامينات والعناية بالبشرة","type":"shelf","x":8.4,"z":-0.6,"rot":-1.5707963267948966,"width":3.6,"levels":5,"slots":6,"color":"#f59e0b"},{"id":"G","name":"Island · OTC","nameAr":"الجزيرة · بدون وصفة","type":"gondola","x":0,"z":2.6,"rot":0,"width":4,"levels":4,"slots":7,"color":"#db2777"},{"id":"H","name":"Baby & Mother","nameAr":"الأم والطفل","type":"shelf","x":-8.4,"z":3.6,"rot":1.5707963267948966,"width":2.8,"levels":5,"slots":5,"color":"#ec4899"},{"id":"I","name":"Eye, Ear & Personal Care","nameAr":"العين والأذن والعناية الشخصية","type":"shelf","x":8.4,"z":3.6,"rot":-1.5707963267948966,"width":2.8,"levels":5,"slots":5,"color":"#0891b2"},{"id":"J","name":"First Aid","nameAr":"الإسعافات الأولية","type":"gondola","x":-5.2,"z":2.6,"rot":0,"width":2.6,"levels":4,"slots":5,"color":"#ef4444"},{"id":"K","name":"Diabetes Care","nameAr":"مستلزمات السكري","type":"gondola","x":6,"z":2.6,"rot":0,"width":2.2,"levels":4,"slots":4,"color":"#6366f1"}],"counter":{"x":-0.6,"z":-2.6,"width":8,"depth":0.8},"entrance":{"x":0,"z":6.5}}$layout$::jsonb, false, 'seed'),
    (p_shop, 'settings', 'shared',
      jsonb_build_object('shopName', p_name, 'shopNameAr', p_name), false, 'seed');

  insert into p3d_records (shop, kind, id, data, deleted, device)
    select p_shop, 'supplier', s->>'id', s, false, 'seed'
    from jsonb_array_elements($sup$[{"id":"s1","name":"Al-Rafidain Pharma","phone":"0770 123 4567"},{"id":"s2","name":"Baghdad Medical Supplies","phone":"0780 222 3344"},{"id":"s3","name":"Kimadia","phone":"0750 900 1122"},{"id":"s4","name":"Pioneer Drug Store","phone":"0771 555 7788"}]$sup$::jsonb) as s;
end $$;

-- Keep a trial after payment. The operator and the cleanup take the same row
-- lock, so the two cannot decide differently. The use record stays.
create or replace function p3d_convert_trial(p_shop text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare t p3d_trials%ROWTYPE;
begin
  if auth.uid() is not null and not p3d_is_operator() then
    raise exception 'only an operator can convert a trial';
  end if;
  select * into t from p3d_trials where shop = p_shop for update;
  if not found then raise exception 'no such trial'; end if;
  if t.status <> 'active' then raise exception 'this trial is not active'; end if;
  update p3d_trials set status = 'converted', converted_at = now() where shop = p_shop;
end $$;

-- Delete expired trial shops after a 14-day grace period, with their data. Only
-- an operator runs this, or the database owner schedules it. The app never calls
-- it. The permanent p3d_trial_uses rows stay, so the same account and e-mail
-- cannot start another trial. A row another session is converting is skipped
-- rather than waited for; the final delete re-checks that it is still active and
-- expired. The shop's members, invites and trial row go with it; medicines,
-- records and moves are deleted first because they carry no foreign key to
-- p3d_shops.
create or replace function p3d_cleanup_trials() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare gone text[]; n integer;
begin
  if auth.uid() is not null and not p3d_is_operator() then
    raise exception 'only an operator can clean up trials';
  end if;
  select coalesce(array_agg(x.shop), '{}') into gone
    from (select t.shop from p3d_trials t
           where t.status = 'active' and t.expires_at < now() - interval '14 days'
           for update skip locked) x;
  if cardinality(gone) = 0 then return 0; end if;
  delete from p3d_moves where shop = any(gone);
  delete from p3d_records where shop = any(gone);
  delete from p3d_drugs where shop = any(gone);
  delete from p3d_shops s
    using p3d_trials t
    where s.id = t.shop and t.shop = any(gone)
      and t.status = 'active' and t.expires_at < now() - interval '14 days';
  get diagnostics n = row_count;
  return n;
end $$;

-- ===== Trial quotas =====
-- A trial is a demonstration, not a free pharmacy: 200 medicines, 1000 saved
-- rows, 3000 stock moves, and 256 KB for any one row (a photo lives inside it).
-- The guard applies only while the trial is active; a converted trial is a
-- normal pharmacy again and has no cap.
create or replace function p3d_trial_limits() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  if not exists (select 1 from p3d_trials t where t.shop = new.shop and t.status = 'active') then
    return new;
  end if;
  if tg_table_name = 'p3d_drugs' then
    if pg_column_size(new.data) > 262144 then raise exception 'trial limit: a medicine row above 256 KB'; end if;
    if new.deleted then return new; end if;
    select count(*) into n from p3d_drugs where shop = new.shop and not deleted and id <> new.id;
    if n >= 200 then raise exception 'trial limit: 200 medicines'; end if;
  elsif tg_table_name = 'p3d_records' then
    if pg_column_size(new.data) > 262144 then raise exception 'trial limit: a saved row above 256 KB'; end if;
    if new.deleted then return new; end if;
    select count(*) into n from p3d_records
      where shop = new.shop and not deleted and not (kind = new.kind and id = new.id);
    if n >= 1000 then raise exception 'trial limit: 1000 saved rows'; end if;
  elsif tg_table_name = 'p3d_moves' then
    select count(*) into n from p3d_moves where shop = new.shop;
    if n >= 3000 then raise exception 'trial limit: 3000 stock moves'; end if;
  end if;
  return new;
end $$;
drop trigger if exists p3d_trial_limits on p3d_drugs;
create trigger p3d_trial_limits before insert or update on p3d_drugs
  for each row execute function p3d_trial_limits();
drop trigger if exists p3d_trial_limits on p3d_records;
create trigger p3d_trial_limits before insert or update on p3d_records
  for each row execute function p3d_trial_limits();
drop trigger if exists p3d_trial_limits on p3d_moves;
create trigger p3d_trial_limits before insert on p3d_moves
  for each row execute function p3d_trial_limits();

alter table p3d_trials enable row level security;
alter table p3d_operators enable row level security;
alter table p3d_trial_codes enable row level security;
alter table p3d_trial_uses enable row level security;
revoke all on p3d_trials from anon, authenticated;
revoke all on p3d_operators, p3d_trial_codes, p3d_trial_uses from anon, authenticated;
revoke execute on function p3d_is_member(text), p3d_my_role(text), p3d_my_shops(), p3d_create_shop(text, text) from public, anon;
grant execute on function p3d_is_member(text), p3d_my_role(text), p3d_my_shops(), p3d_create_shop(text, text) to authenticated;
revoke execute on function p3d_trial_open(text), p3d_seed_trial(text, text), p3d_create_trial_shop(text) from public, anon, authenticated;
revoke execute on function p3d_is_operator(), p3d_issue_trial(text, text, integer), p3d_redeem_trial(text), p3d_convert_trial(text), p3d_cleanup_trials() from public, anon;
grant execute on function p3d_issue_trial(text, text, integer), p3d_redeem_trial(text), p3d_convert_trial(text), p3d_cleanup_trials() to authenticated;

commit;
