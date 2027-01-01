-- Bulk order imports: one row per import, and one per processed CSV row. Forced row-level security, as on every business table.
create table public.imports (
  org_id text not null,
  import_id uuid not null,
  created_by text not null,
  -- SHA-256 of the parsed rows, so the same CSV sent twice is noticed.
  content_hash text not null,
  total_rows integer not null check (total_rows between 1 and 500),
  status text not null default 'queued' check (status in ('queued', 'refused', 'send_failed')),
  reason text check (char_length(reason) <= 200),
  created_at timestamptz not null default now(),
  primary key (org_id, import_id)
);
create index imports_content on public.imports (org_id, content_hash, created_at);

-- The primary key is what stops a redelivered message recording, or ordering, a row twice.
create table public.import_rows (
  org_id text not null,
  import_id uuid not null,
  row_no integer not null check (row_no > 0),
  outcome text not null check (outcome in ('done', 'failed')),
  order_id integer,
  -- Can quote text from the CSV: untrusted.
  reason text check (char_length(reason) <= 200),
  primary key (org_id, import_id, row_no),
  foreign key (org_id, import_id) references public.imports (org_id, import_id),
  foreign key (org_id, order_id) references public.orders (org_id, order_id),
  check ((outcome = 'done') = (order_id is not null))
);

do $$
declare
  t text;
begin
  foreach t in array array['public.imports', 'public.import_rows'] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format(
      $policy$create policy tenant_isolation on %s
        using (org_id = current_setting('app.tenant_id', true))
        with check (org_id = current_setting('app.tenant_id', true))$policy$, t);
    execute format('grant select, insert on %s to stockroom_connector', t);
    execute format('revoke truncate on %s from current_user, stockroom_connector', t);
  end loop;
end $$;

-- Only the status and its reason ever change.
grant update (status, reason) on public.imports to stockroom_connector;
