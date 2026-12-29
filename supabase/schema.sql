-- ExpiryGuard cloud database (Supabase / PostgreSQL)
--
-- Run once in your Supabase project: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- Safe to run again (everything is "if not exists" / "or replace").
--
-- Tables
--   products  one row per saved product (what "My Products" shows)
--   scans     one row per scan that was saved: what OCR read, what the parser detected,
--             what was finally saved, and which fields the user corrected
-- Storage
--   scan-photos (private bucket)  <user id>/<product id>.jpg
--
-- Every row belongs to the signed-in user (user_id = auth.uid()); row level security makes
-- sure nobody can read or change another user's products, scans or photos.

-- ---------------------------------------------------------------------------
-- products
-- ---------------------------------------------------------------------------
create table if not exists public.products (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name             text not null check (length(trim(name)) > 0),
  -- dates are kept as text: 'YYYY-MM-DD' (day precision) or 'YYYY-MM' (month only, e.g. "06/2027")
  mfg_date         text check (mfg_date is null or mfg_date ~ '^\d{4}-\d{2}(-\d{2})?$'),
  expiry_date      text check (expiry_date is null or expiry_date ~ '^\d{4}-\d{2}(-\d{2})?$'),
  best_before_date text check (best_before_date is null or best_before_date ~ '^\d{4}-\d{2}(-\d{2})?$'),
  ocr_text         text not null default '',
  photo_path       text,                         -- object in the scan-photos bucket
  expiry_status    text,                         -- snapshot at save time; the app recalculates live
  scan_date        timestamptz not null default now(),
  updated_at       timestamptz,
  local_id         text,                         -- id the product had in browser storage (import)
  created_at       timestamptz not null default now()
);

create index if not exists products_user_idx on public.products (user_id, scan_date desc);
-- importing the same browser product twice is a no-op (upsert on user_id, local_id).
-- Not a partial index: ON CONFLICT needs a plain one; NULL local_ids never clash with each other.
create unique index if not exists products_user_local_idx on public.products (user_id, local_id);

alter table public.products enable row level security;

drop policy if exists "products: own rows" on public.products;
create policy "products: own rows" on public.products
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- scans (scan history and corrections)
-- ---------------------------------------------------------------------------
create table if not exists public.scans (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  product_id      uuid references public.products (id) on delete set null,
  created_at      timestamptz not null default now(),
  source          text,          -- 'camera' | 'upload' | 'manual'
  engine          text,          -- which reading was used: 'model' | 'normal' | 'auto'
  ocr_text        text not null default '',
  ocr_confidence  real,
  -- what the app read: { name, mfgDate, expiryDate, bestBeforeDate } (null = not found)
  detected        jsonb not null default '{}'::jsonb,
  -- what was saved, same shape
  saved           jsonb not null default '{}'::jsonb,
  -- the fields the user changed: { field: { detected, saved } }; empty = nothing corrected
  corrections     jsonb not null default '{}'::jsonb,
  -- every date the parser found (raw text, label, readings) - for measuring accuracy
  candidates      jsonb not null default '[]'::jsonb,
  warnings        jsonb not null default '[]'::jsonb,
  photo_path      text
);

create index if not exists scans_user_idx on public.scans (user_id, created_at desc);

alter table public.scans enable row level security;

drop policy if exists "scans: own rows" on public.scans;
create policy "scans: own rows" on public.scans
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- photos: private bucket, one folder per user
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('scan-photos', 'scan-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "scan-photos: own folder read" on storage.objects;
create policy "scan-photos: own folder read" on storage.objects
  for select to authenticated
  using (bucket_id = 'scan-photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "scan-photos: own folder write" on storage.objects;
create policy "scan-photos: own folder write" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'scan-photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "scan-photos: own folder update" on storage.objects;
create policy "scan-photos: own folder update" on storage.objects
  for update to authenticated
  using (bucket_id = 'scan-photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "scan-photos: own folder delete" on storage.objects;
create policy "scan-photos: own folder delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'scan-photos' and (storage.foldername(name))[1] = auth.uid()::text);


-- ---------------------------------------------------------------------------
-- inventory: quantity, batch, cost, category, and what was done with the stock
-- (safe to run on a project created before these existed)
-- ---------------------------------------------------------------------------
alter table public.products add column if not exists quantity integer not null default 1 check (quantity >= 0);
alter table public.products add column if not exists barcode text;
alter table public.products add column if not exists batch_no text;
alter table public.products add column if not exists category text;
alter table public.products add column if not exists unit_cost numeric(12,2) check (unit_cost >= 0);

create table if not exists public.stock_actions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  product_id  uuid not null references public.products (id) on delete cascade,
  action_type text not null check (action_type in ('sold', 'removed', 'returned', 'received', 'done', 'reopened')),
  quantity    integer not null check (quantity >= 0),
  note        text not null default '',
  created_at  timestamptz not null default now()
);
create index if not exists stock_actions_user_idx on public.stock_actions (user_id, created_at desc);

alter table public.stock_actions enable row level security;
drop policy if exists "stock_actions: read own" on public.stock_actions;
create policy "stock_actions: read own" on public.stock_actions
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "stock_actions: add own" on public.stock_actions;
create policy "stock_actions: add own" on public.stock_actions
  for insert to authenticated
  with check (user_id = auth.uid() and exists (select 1 from public.products p where p.id = product_id and p.user_id = auth.uid()));

-- Changes the quantity and records the action together. Runs as the signed-in user, so the row
-- level security above and on products applies.
create or replace function public.record_stock_action(p_product uuid, p_type text, p_quantity integer, p_note text default '')
returns void language plpgsql security invoker set search_path = '' as $$
declare
  delta integer := case when p_type in ('sold', 'removed', 'returned') then -p_quantity when p_type = 'received' then p_quantity else 0 end;
begin
  if p_quantity < 0 then raise exception 'Invalid quantity.'; end if;
  if delta <> 0 then
    update public.products set quantity = quantity + delta, updated_at = now()
      where id = p_product and quantity + delta >= 0;
    if not found then raise exception 'There are not that many units in stock.'; end if;
  end if;
  insert into public.stock_actions (product_id, action_type, quantity, note)
    values (p_product, p_type, p_quantity, coalesce(p_note, ''));
end $$;
revoke execute on function public.record_stock_action(uuid, text, integer, text) from public, anon;
grant execute on function public.record_stock_action(uuid, text, integer, text) to authenticated;
