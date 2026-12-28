-- Which tier each company is on. Routing data only: no business data, settings or secrets.
-- No row means the shared tier. An enterprise company must name the Hyperdrive binding of its own database.
create table tenants (
  org_id text primary key references organization (id) on delete cascade,
  tier text not null default 'shared' check (tier in ('shared', 'enterprise')),
  hyperdrive_binding text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  check (tier = 'shared' or hyperdrive_binding is not null)
);
