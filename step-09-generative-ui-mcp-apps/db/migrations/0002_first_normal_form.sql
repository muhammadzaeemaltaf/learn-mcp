-- 1NF: one value in each cell. Lists in flat_sales become one row per product.
create table staging.sales_1nf (
  org_id         text    not null,
  order_no       integer not null,
  line_no        integer not null check (line_no > 0),
  order_date     date    not null,
  customer_name  text    not null,
  customer_email text    not null,
  customer_city  text    not null,
  product_name   text    not null check (position(',' in product_name) = 0),
  category       text    not null,
  price          integer not null check (price > 0),     -- PKR per unit
  quantity       integer not null check (quantity > 0),
  primary key (org_id, order_no, line_no)
);

insert into staging.sales_1nf (
  org_id, order_no, line_no, order_date, customer_name, customer_email, customer_city,
  product_name, category, price, quantity
)
select f.org_id, f.order_no,
       row_number() over (partition by f.org_id, f.order_no order by f.line_no, item.position),
       f.order_date, f.customer_name, f.customer_email, f.customer_city,
       item.product_name, item.category, item.price::integer, item.quantity::integer
from staging.flat_sales as f
cross join lateral unnest(
  string_to_array(f.product_name, ', '),
  string_to_array(f.category, ', '),
  string_to_array(f.price, ', '),
  string_to_array(f.quantity, ', ')
) with ordinality as item (product_name, category, price, quantity, position);
