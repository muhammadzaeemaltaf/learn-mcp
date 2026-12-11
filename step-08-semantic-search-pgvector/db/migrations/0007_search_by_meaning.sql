-- Search by meaning: policy passages and product descriptions, with their embeddings (bge-m3, 1,024 numbers).
create extension if not exists vector;

create table public.policy_documents (
  org_id      text        not null,
  document_id uuid        not null default gen_random_uuid(),
  name        text        not null check (trim(name) <> ''),
  added_by    text        not null,
  added_at    timestamptz not null default now(),
  primary key (org_id, document_id),
  unique (org_id, name)
);

-- One rule per row. The company and the vector share the row, so a search filters before it ranks.
create table public.policy_passages (
  org_id          text         not null,
  document_id     uuid         not null,
  line            integer      not null check (line > 0),
  content         text         not null check (trim(content) <> '' and length(content) <= 2000),
  embedding       vector(1024) not null,
  -- Vectors from different models are not comparable: a search reads only the model it embeds with.
  embedding_model text         not null,
  primary key (org_id, document_id, line),
  foreign key (org_id, document_id) references public.policy_documents (org_id, document_id) on delete cascade
);

alter table public.products
  add column description text,
  add column description_embedding vector(1024);

-- Insert, and delete to replace a document. No update, and nobody gets TRUNCATE.
grant select, insert, delete on public.policy_documents, public.policy_passages to stockroom_connector;

do $$
declare
  t text;
begin
  foreach t in array array['public.policy_documents', 'public.policy_passages'] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format(
      $policy$create policy tenant_isolation on %s
        using (org_id = current_setting('app.tenant_id', true))
        with check (org_id = current_setting('app.tenant_id', true))$policy$, t);
    execute format('revoke truncate on %s from current_user, stockroom_connector', t);
  end loop;
end $$;

-- The sample products' descriptions. The embeddings are filled in by npm run embed.
-- Forced row-level security covers the owner too, so this runs as the demo company, for this transaction only.
select set_config('app.tenant_id', 'demo', true);
update public.products as p set description = d.description
from (values
  ('Basmati Rice 5kg',    'Long-grain aromatic rice in a five kilogram bag, for biryani and pulao.'),
  ('Wheat Flour 10kg',    'Whole wheat flour in a ten kilogram sack, for roti, chapati and baking.'),
  ('Chickpeas 1kg',       'Dried chickpeas, a protein-rich pulse that keeps for months in a cupboard.'),
  ('Cooking Oil 5L',      'Refined vegetable oil in a five litre can, for everyday frying.'),
  ('Banaspati Ghee 1kg',  'Hydrogenated vegetable ghee for rich curries, sweets and parathas.'),
  ('Black Tea 500g',      'Loose black tea leaves for strong milk tea.'),
  ('Green Tea 200g',      'Light unfermented green tea leaves, often drunk without milk.'),
  ('Mango Juice 1L',      'Ready-to-drink mango fruit juice, best served chilled.'),
  ('Red Chilli 200g',     'Ground hot red chilli powder that adds heat and colour to food.'),
  ('Turmeric 200g',       'Ground yellow turmeric spice, used in curries and home remedies.'),
  ('Laundry Soap 5 pack', 'Five bars of soap for washing clothes by hand.'),
  ('Dates 1kg',           'Dried dates, a naturally sweet snack popular for breaking a fast.')
) as d (name, description)
where p.name = d.name;
