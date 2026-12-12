-- One row of settings per company, under the same forced row-level security as every business table.
-- A company with no row has no settings: the tools say so and never invent defaults.
create table public.company_settings (
  org_id text primary key,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  -- 1 = January ... 12 = December: the month the company's fiscal year starts.
  fiscal_year_start_month smallint not null check (fiscal_year_start_month between 1 and 12),
  sales_threshold numeric(14, 2) not null check (sales_threshold >= 0),
  updated_at timestamptz not null default now(),
  updated_by text not null
);

alter table public.company_settings enable row level security;
-- Applies the policy to the table's owner too.
alter table public.company_settings force row level security;
create policy tenant_isolation on public.company_settings
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- Read and change, never delete. Row-level security does not apply to TRUNCATE, so nobody gets it.
grant select, insert, update on public.company_settings to stockroom_connector;
revoke truncate on public.company_settings from current_user, stockroom_connector;

-- The demo company's settings, copied to a seeded company like the rest of the sample data.
-- Forced row-level security covers the owner too, so this runs as the demo company, for this transaction only.
select set_config('app.tenant_id', 'demo', true);
insert into public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
values ('demo', 'PKR', 7, 100000, 'migration');
