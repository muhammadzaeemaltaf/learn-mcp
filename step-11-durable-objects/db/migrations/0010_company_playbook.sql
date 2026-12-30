-- One playbook per company, under the same forced row-level security as every business table.
-- A company with no row has no company-playbook skill: there are no defaults.
create table public.company_playbook (
  org_id text primary key,
  monthly_sales_target numeric(14, 2) not null check (monthly_sales_target >= 0),
  -- The server limits each line to 200 characters; the database limits how many.
  product_terms text[] not null check (cardinality(product_terms) <= 10),
  signoff_steps text[] not null check (cardinality(signoff_steps) <= 10),
  updated_at timestamptz not null default now(),
  updated_by text not null
);

alter table public.company_playbook enable row level security;
-- Applies the policy to the table's owner too.
alter table public.company_playbook force row level security;
create policy tenant_isolation on public.company_playbook
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- Read and change, never delete. Row-level security does not apply to TRUNCATE, so nobody gets it.
grant select, insert, update on public.company_playbook to stockroom_connector;
revoke truncate on public.company_playbook from current_user, stockroom_connector;
