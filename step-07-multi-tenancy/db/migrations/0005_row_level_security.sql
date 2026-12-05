-- The Worker's role. No password here: a committed file must hold no secret.
-- Roles outlive "drop schema", so create it only if it is missing.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'stockroom_connector') then
    create role stockroom_connector
      nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
  -- A role of this name made in the Neon console would skip every policy.
  if exists (select 1 from pg_roles where rolname = 'stockroom_connector' and (rolsuper or rolbypassrls))
     or exists (select 1 from pg_auth_members m join pg_roles r on r.oid = m.member
                where r.rolname = 'stockroom_connector') then
    raise exception 'stockroom_connector has more rights than it should';
  end if;
end $$;

grant usage on schema public, staging to stockroom_connector;

-- Only what the tools do: no update, delete or truncate anywhere.
grant select on public.customers, public.categories, public.products,
  public.orders, public.order_items, staging.flat_sales to stockroom_connector;
grant insert on public.orders, public.order_items to stockroom_connector;

-- Every table holding company rows, the old staging steps included.
do $$
declare
  t text;
begin
  foreach t in array array[
    'public.customers', 'public.categories', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.lines_2nf'
  ] loop
    execute format('alter table %s enable row level security', t);
    -- Applies the policy to the table's owner too.
    execute format('alter table %s force row level security', t);
    -- For all roles. With no company set the comparison is not true, so no row passes.
    execute format(
      $policy$create policy tenant_isolation on %s
        using (org_id = current_setting('app.tenant_id', true))
        with check (org_id = current_setting('app.tenant_id', true))$policy$, t);
    -- Row-level security does not apply to TRUNCATE. current_user is the owner.
    execute format('revoke truncate on %s from current_user, stockroom_connector', t);
  end loop;
end $$;
