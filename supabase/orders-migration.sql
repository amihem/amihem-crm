-- Run once in Supabase SQL Editor (only if you already use Supabase sync).
-- Creates the Orders table used by the new Orders / Indent tab.

-- ---------- orders (PO / indent received from customers) ----------
create table if not exists public.orders (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  order_no text,
  date date,
  customer_id uuid references public.customers(id) on delete set null,
  po_number text,
  po_date date,
  source text,
  status text,
  mill_name text,
  delivery_date date,
  payment_terms text,
  commission_pct numeric,
  po_text text,
  remarks text,
  lines jsonb default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists orders_user_idx on public.orders (user_id);
create index if not exists orders_customer_idx on public.orders (customer_id);

alter table public.orders enable row level security;
drop policy if exists "select own rows" on public.orders;
drop policy if exists "insert own rows" on public.orders;
drop policy if exists "update own rows" on public.orders;
drop policy if exists "delete own rows" on public.orders;
create policy "select own rows" on public.orders for select using (auth.uid() = user_id);
create policy "insert own rows" on public.orders for insert with check (auth.uid() = user_id);
create policy "update own rows" on public.orders for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "delete own rows" on public.orders for delete using (auth.uid() = user_id);
grant select, insert, update, delete on public.orders to authenticated;
