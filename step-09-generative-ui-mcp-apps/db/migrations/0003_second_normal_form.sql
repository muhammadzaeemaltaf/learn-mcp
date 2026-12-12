-- 2NF: facts about a whole order move out of the line table.
create table staging.orders_2nf (
  org_id         text    not null,
  order_no       integer not null,
  order_date     date    not null,
  customer_name  text    not null,
  customer_email text    not null,
  customer_city  text    not null,
  primary key (org_id, order_no)
);

create table staging.lines_2nf (
  org_id       text    not null,
  order_no     integer not null,
  line_no      integer not null check (line_no > 0),
  product_name text    not null,
  category     text    not null,
  price        integer not null check (price > 0),     -- PKR per unit
  quantity     integer not null check (quantity > 0),
  primary key (org_id, order_no, line_no),
  foreign key (org_id, order_no) references staging.orders_2nf (org_id, order_no)
);

-- If two lines of one order disagreed, DISTINCT would keep both and the primary key would refuse them.
insert into staging.orders_2nf (org_id, order_no, order_date, customer_name, customer_email, customer_city)
select distinct org_id, order_no, order_date, customer_name, customer_email, customer_city
from staging.sales_1nf;

insert into staging.lines_2nf (org_id, order_no, line_no, product_name, category, price, quantity)
select org_id, order_no, line_no, product_name, category, price, quantity
from staging.sales_1nf;
