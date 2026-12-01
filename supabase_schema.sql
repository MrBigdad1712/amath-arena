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
create table if not exists public.amath_divisions (
  id text primary key,
  tournament_id text not null references public.amath_tournaments(id) on delete cascade,
  sort_order int not null default 0,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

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
  on conflict (id) do update
  set sort_order = excluded.sort_order,
      data = excluded.data,
      updated_at = v_now
  where public.amath_divisions.tournament_id = p_tournament_id;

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

grant execute on function public.verify_amath_pin(text, text) to anon, authenticated;
grant execute on function public.upsert_amath_division(text, text, text, int, jsonb, text) to anon, authenticated;
grant execute on function public.delete_amath_division(text, text, text) to anon, authenticated;
grant execute on function public.change_amath_pin(text, text, text) to anon, authenticated;
