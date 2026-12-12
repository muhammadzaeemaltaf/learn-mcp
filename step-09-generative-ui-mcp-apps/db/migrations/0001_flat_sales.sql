-- The spreadsheet as it arrives: one row per order line, with everything repeated.
-- Deliberately badly designed; later migrations normalize it.
create schema staging;

create table staging.flat_sales (
  org_id         text    not null,
  order_no       integer not null,
  line_no        integer not null,
  order_date     date    not null,
  customer_name  text    not null,
  customer_email text    not null,
  customer_city  text    not null,
  -- Text, because some cells hold a list such as 'Basmati Rice 5kg, Green Tea 200g'.
  product_name   text    not null,
  category       text    not null,
  price          text    not null,  -- PKR per unit
  quantity       text    not null,
  primary key (org_id, order_no, line_no)
);

-- 150 orders spread over December 2025 to November 2026, with 1 to 3 lines each.
with customers (c, name, email, city) as (values
  (1,  'Karachi Foods',      'orders@karachifoods.example.com',  'Karachi'),
  (2,  'Lahore Mart',        'buy@lahoremart.example.com',       'Lahore'),
  (3,  'Multan Traders',     'info@multantraders.example.com',   'Multan'),
  (4,  'Peshawar Wholesale', 'sales@peshawarws.example.com',     'Peshawar'),
  (5,  'Quetta Stores',      'hello@quettastores.example.com',   'Quetta'),
  (6,  'Sialkot Superstore', 'team@sialkotss.example.com',       'Sialkot'),
  (7,  'Hyderabad Grocers',  'shop@hydgrocers.example.com',      'Hyderabad'),
  (8,  'Islamabad Pantry',   'contact@isbpantry.example.com',    'Islamabad'),
  (9,  'Sukkur Supplies',    'admin@sukkursupplies.example.com', 'Sukkur'),
  (10, 'Gujranwala Depot',   'depot@gujdepot.example.com',       'Gujranwala')
),
products (p, name, category, price) as (values
  (1,  'Basmati Rice 5kg',    'Grains',    2100),
  (2,  'Wheat Flour 10kg',    'Grains',    1450),
  (3,  'Chickpeas 1kg',       'Grains',     420),
  (4,  'Cooking Oil 5L',      'Oils',      2850),
  (5,  'Banaspati Ghee 1kg',  'Oils',       560),
  (6,  'Black Tea 500g',      'Beverages',  980),
  (7,  'Green Tea 200g',      'Beverages',  450),
  (8,  'Mango Juice 1L',      'Beverages',  260),
  (9,  'Red Chilli 200g',     'Spices',     320),
  (10, 'Turmeric 200g',       'Spices',     210),
  (11, 'Laundry Soap 5 pack', 'Household',  390)
),
orders as (
  select n as order_no, date '2025-12-01' + (n - 1) * 364 / 149 as order_date, 1 + (n * 7) % 10 as c
  from generate_series(1, 150) as n
)
insert into staging.flat_sales
select 'demo', o.order_no, l.line_no, o.order_date, c.name, c.email,
       -- Multan Traders "moved" in July, and only the newer rows say so.
       case when c.name = 'Multan Traders' and o.order_date >= date '2026-07-01' then 'Faisalabad' else c.city end,
       p.name, p.category, p.price::text, (1 + (o.order_no + l.line_no * 4) % 12)::text
from orders o
cross join lateral generate_series(1, 1 + o.order_no % 3) as l (line_no)
join customers c on c.c = o.c
join products p on p.p = 1 + (o.order_no * 5 + l.line_no * 3) % 11;

insert into staging.flat_sales values
  -- A customer with one order, and a product sold only on it.
  ('demo', 151, 1, '2026-08-14', 'Gwadar Mini Mart', 'owner@gwadarmini.example.com', 'Gwadar', 'Dates 1kg', 'Dry Fruit', '750', '6'),
  -- Several products in one cell.
  ('demo', 152, 1, '2026-09-03', 'Karachi Foods', 'orders@karachifoods.example.com', 'Karachi', 'Basmati Rice 5kg, Green Tea 200g', 'Grains, Beverages', '2100, 450', '4, 10'),
  ('demo', 153, 1, '2026-10-11', 'Lahore Mart', 'buy@lahoremart.example.com', 'Lahore', 'Cooking Oil 5L, Turmeric 200g, Red Chilli 200g', 'Oils, Spices, Spices', '2850, 210, 320', '2, 5, 5'),
  ('demo', 154, 1, '2026-11-20', 'Quetta Stores', 'hello@quettastores.example.com', 'Quetta', 'Black Tea 500g, Mango Juice 1L', 'Beverages, Beverages', '980, 260', '8, 24');
