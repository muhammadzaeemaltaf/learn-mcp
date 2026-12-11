-- 3NF: each customer, category and product is described once. Every key starts with
-- org_id, so no row can point at another company's row.
create table public.customers (
  org_id      text    not null,
  customer_id integer not null,
  name        text    not null check (trim(name) <> ''),
  email       text    not null check (position('@' in email) > 1),
  city        text    not null check (trim(city) <> ''),
  primary key (org_id, customer_id),
  unique (org_id, email)
);

create table public.categories (
  org_id      text    not null,
  category_id integer not null,
  name        text    not null check (trim(name) <> ''),
  primary key (org_id, category_id),
  unique (org_id, name)
);

create table public.products (
  org_id      text    not null,
  product_id  integer not null,
  category_id integer not null,
  name        text    not null check (trim(name) <> ''),
  price       integer not null check (price > 0),  -- current price, PKR per unit
  primary key (org_id, product_id),
  unique (org_id, name),
  foreign key (org_id, category_id) references public.categories (org_id, category_id)
);

create table public.orders (
  org_id      text    not null,
  order_id    integer not null,
  customer_id integer not null,
  order_date  date    not null,
  primary key (org_id, order_id),
  foreign key (org_id, customer_id) references public.customers (org_id, customer_id)
);

create table public.order_items (
  org_id     text    not null,
  order_id   integer not null,
  line_no    integer not null check (line_no > 0),
  product_id integer not null,
  quantity   integer not null check (quantity > 0),
  -- A copy on purpose: the price at the time of sale, which must not follow products.price.
  unit_price integer not null check (unit_price > 0),
  primary key (org_id, order_id, line_no),
  foreign key (org_id, order_id) references public.orders (org_id, order_id),
  foreign key (org_id, product_id) references public.products (org_id, product_id)
);

-- The sheet gives one customer two cities. Their most recent order wins.
insert into public.customers (org_id, customer_id, name, email, city)
select org_id, row_number() over (partition by org_id order by customer_email), customer_name, customer_email, customer_city
from (
  select distinct on (org_id, customer_email) org_id, customer_email, customer_name, customer_city
  from staging.orders_2nf
  order by org_id, customer_email, order_date desc, order_no desc
) as latest;

insert into public.categories (org_id, category_id, name)
select org_id, row_number() over (partition by org_id order by category), category
from (select distinct org_id, category from staging.lines_2nf) as found;

-- A product with two categories or prices would appear twice, and unique (org_id, name) would refuse it.
insert into public.products (org_id, product_id, category_id, name, price)
select found.org_id, row_number() over (partition by found.org_id order by found.product_name),
       c.category_id, found.product_name, found.price
from (select distinct org_id, product_name, category, price from staging.lines_2nf) as found
join public.categories as c on c.org_id = found.org_id and c.name = found.category;

insert into public.orders (org_id, order_id, customer_id, order_date)
select o.org_id, o.order_no, c.customer_id, o.order_date
from staging.orders_2nf as o
join public.customers as c on c.org_id = o.org_id and c.email = o.customer_email;

insert into public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
select l.org_id, l.order_no, l.line_no, p.product_id, l.quantity, l.price
from staging.lines_2nf as l
join public.products as p on p.org_id = l.org_id and p.name = l.product_name;
