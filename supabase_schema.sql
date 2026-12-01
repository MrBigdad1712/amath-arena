-- ============================================================
-- A-Math Arena — Supabase PostgreSQL Schema & Secure PIN RPCs
-- วางสคริปต์นี้ใน Supabase SQL Editor แล้วกด Run เพียงครั้งเดียว
-- ============================================================

create extension if not exists pgcrypto;

-- 1. ตารางข้อมูลหลักของงานแข่งขัน
create table if not exists public.amath_tournaments (
  id text primary key,
  name text not null default 'การแข่งขัน A-Math (ต่อสมการคณิตศาสตร์)',
  pin_hash text not null,
  updated_at timestamptz not null default now()
);

-- 2. ตารางรุ่นแข่งขัน (แยก 1 แถวต่อ 1 รุ่น — กรรมการ ป.ปลาย กับ ม.ต้น กรอกพร้อมกันได้ไม่ทับกัน!)
-- ใช้ Composite Primary Key (tournament_id, id) เพื่อให้แต่ละเซฟ/งานแข่งมี div_primary, div_secondary แยกกันได้อย่างอิสระ
create table if not exists public.amath_divisions (
  id text not null,
  tournament_id text not null references public.amath_tournaments(id) on delete cascade,
  sort_order int not null default 0,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (tournament_id, id)
);

-- อัปเกรด PK ของฐานข้อมูลเดิมจาก (id) -> (tournament_id, id) แบบปลอดภัยไม่กระทบข้อมูลเดิม
do $$
declare
  v_pk_cols text[];
begin
  select array_agg(a.attname order by k.n)
  into v_pk_cols
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace ns on ns.oid = t.relnamespace
  cross join unnest(c.conkey) with ordinality as k(attnum, n)
  join pg_attribute a on a.attrelid = t.oid and a.attnum = k.attnum
  where ns.nspname = 'public'
    and t.relname = 'amath_divisions'
    and c.contype = 'p';

  if v_pk_cols is distinct from array['tournament_id', 'id'] then
    alter table public.amath_divisions drop constraint if exists amath_divisions_pkey;
    alter table public.amath_divisions add primary key (tournament_id, id);
  end if;
end $$;

create index if not exists idx_amath_divisions_tournament
  on public.amath_divisions (tournament_id, sort_order);

-- 3. ตั้งค่ารหัสผ่านกรรมการเริ่มต้น (PIN เริ่มต้น: 2569 — เปลี่ยนในแอปภายหลังได้)
insert into public.amath_tournaments (id, name, pin_hash)
values (
  'default',
  'การแข่งขัน A-Math (ต่อสมการคณิตศาสตร์)',
  encode(digest('2569', 'sha256'), 'hex')
)
on conflict (id) do nothing;

-- 4. เปิด Row Level Security (RLS)
alter table public.amath_tournaments enable row level security;
alter table public.amath_divisions enable row level security;

-- ให้ผู้ชมทั่วไป (anon) อ่านข้อมูลผลสดได้ แต่ห้ามอ่านคอลัมน์ pin_hash และห้ามเขียน/ลบตรงเด็ดขาด!
revoke all on public.amath_tournaments from anon, authenticated;
grant select (id, name, updated_at) on public.amath_tournaments to anon, authenticated;

revoke all on public.amath_divisions from anon, authenticated;
grant select on public.amath_divisions to anon, authenticated;

drop policy if exists "Public read tournament meta" on public.amath_tournaments;
create policy "Public read tournament meta"
  on public.amath_tournaments
  for select to anon, authenticated
  using (true);

drop policy if exists "Public read divisions" on public.amath_divisions;
create policy "Public read divisions"
  on public.amath_divisions
  for select to anon, authenticated
  using (true);

-- 5. ฟังก์ชันตรวจสอบ PIN กรรมการฝั่งเซิร์ฟเวอร์
create or replace function public.verify_amath_pin(
  p_tournament_id text,
  p_pin text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
begin
  select pin_hash into v_hash
  from public.amath_tournaments
  where id = p_tournament_id;

  if v_hash is null then
    return false;
  end if;

  return v_hash = encode(digest(coalesce(p_pin, ''), 'sha256'), 'hex');
end;
$$;

-- 6. ฟังก์ชันบันทึกข้อมูลเฉพาะ 1 รุ่น (ตรวจสอบ PIN ทุกครั้งก่อนเขียน)
create or replace function public.upsert_amath_division(
  p_tournament_id text,
  p_pin text,
  p_division_id text,
  p_sort_order int,
  p_data jsonb,
  p_tournament_name text default null
)
returns timestamptz
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_now timestamptz := now();
begin
  if not public.verify_amath_pin(p_tournament_id, p_pin) then
    raise exception 'INVALID_PIN';
  end if;

  if p_tournament_name is not null and length(trim(p_tournament_name)) > 0 then
    update public.amath_tournaments
    set name = trim(p_tournament_name), updated_at = v_now
    where id = p_tournament_id;
  else
    update public.amath_tournaments
    set updated_at = v_now
    where id = p_tournament_id;
  end if;

  insert into public.amath_divisions (id, tournament_id, sort_order, data, updated_at)
  values (p_division_id, p_tournament_id, coalesce(p_sort_order, 0), p_data, v_now)
  on conflict (tournament_id, id) do update
  set sort_order = excluded.sort_order,
      data = excluded.data,
      updated_at = v_now;

  return v_now;
end;
$$;

-- 7. ฟังก์ชันลบรุ่นแข่งขัน (ตรวจสอบ PIN ก่อนลบ)
create or replace function public.delete_amath_division(
  p_tournament_id text,
  p_pin text,
  p_division_id text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.verify_amath_pin(p_tournament_id, p_pin) then
    raise exception 'INVALID_PIN';
  end if;

  delete from public.amath_divisions
  where id = p_division_id and tournament_id = p_tournament_id;

  update public.amath_tournaments
  set updated_at = now()
  where id = p_tournament_id;

  return true;
end;
$$;

-- 8. ฟังก์ชันเปลี่ยนรหัส PIN กรรมการ
create or replace function public.change_amath_pin(
  p_tournament_id text,
  p_old_pin text,
  p_new_pin text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.verify_amath_pin(p_tournament_id, p_old_pin) then
    raise exception 'INVALID_PIN';
  end if;

  if length(trim(coalesce(p_new_pin, ''))) < 4 then
    raise exception 'PIN_TOO_SHORT';
  end if;

  update public.amath_tournaments
  set pin_hash = encode(digest(trim(p_new_pin), 'sha256'), 'hex'),
      updated_at = now()
  where id = p_tournament_id;

  return true;
end;
$$;

-- 9. ฟังก์ชันดึงรายการงานแข่ง / Save Slots ทั้งหมด (ไม่เปิดเผย pin_hash)
create or replace function public.list_amath_tournaments()
returns table (
  id text,
  name text,
  updated_at timestamptz,
  division_count int,
  team_count int,
  rounds_count int
)
language sql
security definer
set search_path = public, extensions
as $$
  select
    t.id,
    t.name,
    t.updated_at,
    count(d.id)::int as division_count,
    coalesce(sum(jsonb_array_length(coalesce(d.data->'teams', '[]'::jsonb))), 0)::int as team_count,
    coalesce(sum(jsonb_array_length(coalesce(d.data->'rounds', '[]'::jsonb))), 0)::int as rounds_count
  from public.amath_tournaments t
  left join public.amath_divisions d on d.tournament_id = t.id
  group by t.id, t.name, t.updated_at
  order by (t.id = 'default') desc, t.updated_at desc;
$$;

-- 10. ฟังก์ชันสร้างงานแข่งใหม่ หรือบันทึกสำเนา (Save As / Clone) ล็อกด้วย PIN กรรมการ
create or replace function public.create_amath_tournament(
  p_source_tid text,
  p_pin text,
  p_new_tid text,
  p_new_name text,
  p_clone_divisions boolean default false
)
returns timestamptz
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_src_id text;
  v_src_hash text;
  v_clean_tid text := lower(trim(coalesce(p_new_tid, '')));
  v_clean_name text := trim(coalesce(p_new_name, ''));
  v_now timestamptz := now();
begin
  select id, pin_hash into v_src_id, v_src_hash
  from public.amath_tournaments
  where id = coalesce(nullif(trim(p_source_tid), ''), 'default');

  if v_src_hash is null then
    select id, pin_hash into v_src_id, v_src_hash
    from public.amath_tournaments
    where id = 'default';
  end if;

  if v_src_hash is null or v_src_hash <> encode(digest(coalesce(p_pin, ''), 'sha256'), 'hex') then
    raise exception 'INVALID_PIN';
  end if;

  if v_clean_tid !~ '^[a-z0-9][a-z0-9_-]{1,47}$' then
    raise exception 'INVALID_TID';
  end if;

  if length(v_clean_name) = 0 then
    v_clean_name := 'งานแข่งขัน A-Math (' || v_clean_tid || ')';
  end if;

  if exists (select 1 from public.amath_tournaments where id = v_clean_tid) then
    raise exception 'TOURNAMENT_EXISTS';
  end if;

  insert into public.amath_tournaments (id, name, pin_hash, updated_at)
  values (v_clean_tid, v_clean_name, v_src_hash, v_now);

  if coalesce(p_clone_divisions, false) then
    insert into public.amath_divisions (id, tournament_id, sort_order, data, updated_at)
    select id, v_clean_tid, sort_order, data, v_now
    from public.amath_divisions
    where tournament_id = v_src_id;
  end if;

  return v_now;
end;
$$;

-- 11. ฟังก์ชันเปลี่ยนชื่องานแข่ง / Save Slot
create or replace function public.rename_amath_tournament(
  p_target_tid text,
  p_pin text,
  p_new_name text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.verify_amath_pin(p_target_tid, p_pin) then
    raise exception 'INVALID_PIN';
  end if;

  if length(trim(coalesce(p_new_name, ''))) = 0 then
    raise exception 'EMPTY_NAME';
  end if;

  update public.amath_tournaments
  set name = trim(p_new_name), updated_at = now()
  where id = p_target_tid;

  return true;
end;
$$;

-- 12. ฟังก์ชันลบ Save Slot ที่ไม่ใช้แล้ว (ป้องกันการลบห้องหลัก 'default')
create or replace function public.delete_amath_tournament(
  p_target_tid text,
  p_pin text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if trim(coalesce(p_target_tid, '')) = 'default' then
    raise exception 'CANNOT_DELETE_DEFAULT';
  end if;

  if not public.verify_amath_pin(p_target_tid, p_pin) then
    raise exception 'INVALID_PIN';
  end if;

  delete from public.amath_tournaments
  where id = p_target_tid;

  return true;
end;
$$;

grant execute on function public.verify_amath_pin(text, text) to anon, authenticated;
grant execute on function public.upsert_amath_division(text, text, text, int, jsonb, text) to anon, authenticated;
grant execute on function public.delete_amath_division(text, text, text) to anon, authenticated;
grant execute on function public.change_amath_pin(text, text, text) to anon, authenticated;
grant execute on function public.list_amath_tournaments() to anon, authenticated;
grant execute on function public.create_amath_tournament(text, text, text, text, boolean) to anon, authenticated;
grant execute on function public.rename_amath_tournament(text, text, text) to anon, authenticated;
grant execute on function public.delete_amath_tournament(text, text) to anon, authenticated;
