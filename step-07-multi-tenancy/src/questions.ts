// Every SQL statement the sales tools can run. The model only picks a name.
// $1 is always the company from the verified token. Each table filters on it, and
// each join matches org_id as well as the ID. Row-level security is the second
// guard: neither one replaces the other.

export const REVENUE = "sum(i.quantity * i.unit_price)::float8";

export const ITEMS_WITH_ORDERS = `public.order_items i
  join public.orders o on o.org_id = i.org_id and o.order_id = i.order_id`;

export const QUESTIONS = {
  monthly_revenue: {
    asks: "Revenue in PKR for each month, newest first.",
    sql: `select to_char(o.order_date, 'YYYY-MM') as month, ${REVENUE} as revenue_pkr
      from ${ITEMS_WITH_ORDERS}
      where i.org_id = $1 group by 1 order by 1 desc limit 50`,
  },
  orders_per_month: {
    asks: "Number of orders in each month, newest first.",
    sql: `select to_char(o.order_date, 'YYYY-MM') as month, count(*)::int as orders
      from public.orders o
      where o.org_id = $1 group by 1 order by 1 desc limit 50`,
  },
  average_order_value: {
    asks: "Average order value in PKR for each month, newest first.",
    sql: `select to_char(o.order_date, 'YYYY-MM') as month,
        round(sum(i.quantity * i.unit_price)::numeric / count(distinct o.order_id))::float8 as average_order_pkr
      from ${ITEMS_WITH_ORDERS}
      where i.org_id = $1 group by 1 order by 1 desc limit 50`,
  },
  top_products: {
    asks: "The 10 products with the most revenue.",
    sql: `select p.name as product, ${REVENUE} as revenue_pkr, sum(i.quantity)::int as units
      from public.order_items i
      join public.products p on p.org_id = i.org_id and p.product_id = i.product_id
      where i.org_id = $1 group by p.product_id, p.name order by 2 desc, 1 limit 10`,
  },
  top_products_by_quantity: {
    asks: "The 10 products with the most units sold.",
    sql: `select p.name as product, sum(i.quantity)::int as units, ${REVENUE} as revenue_pkr
      from public.order_items i
      join public.products p on p.org_id = i.org_id and p.product_id = i.product_id
      where i.org_id = $1 group by p.product_id, p.name order by 2 desc, 1 limit 10`,
  },
  revenue_by_category: {
    asks: "Revenue in PKR for each product category.",
    sql: `select c.name as category, ${REVENUE} as revenue_pkr
      from public.order_items i
      join public.products p on p.org_id = i.org_id and p.product_id = i.product_id
      join public.categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where i.org_id = $1 group by c.category_id, c.name order by 2 desc, 1 limit 50`,
  },
  best_customers: {
    asks: "The 10 customers who spent the most, over all time.",
    sql: `select c.name as customer, ${REVENUE} as revenue_pkr, count(distinct o.order_id)::int as orders
      from ${ITEMS_WITH_ORDERS}
      join public.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
      where i.org_id = $1 group by c.customer_id, c.name order by 2 desc, 1 limit 10`,
  },
  top_customers_latest_month: {
    asks: "The 10 customers who spent the most in the latest month that has sales (the month is in each row).",
    sql: `select to_char(o.order_date, 'YYYY-MM') as month, c.name as customer, ${REVENUE} as revenue_pkr
      from ${ITEMS_WITH_ORDERS}
      join public.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
      where i.org_id = $1
        and o.order_date >= (select date_trunc('month', max(l.order_date))::date from public.orders l where l.org_id = $1)
      group by 1, c.customer_id, c.name order by 3 desc, 2 limit 10`,
  },
  revenue_by_city: {
    asks: "Revenue in PKR by the customer's city.",
    sql: `select c.city, ${REVENUE} as revenue_pkr
      from ${ITEMS_WITH_ORDERS}
      join public.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
      where i.org_id = $1 group by c.city order by 2 desc, 1 limit 50`,
  },
  inactive_customers: {
    asks: "The 10 customers whose last order is the oldest, with that date.",
    sql: `select c.name as customer, max(o.order_date)::text as last_order
      from public.customers c
      join public.orders o on o.org_id = c.org_id and o.customer_id = c.customer_id
      where c.org_id = $1 group by c.customer_id, c.name order by 2, 1 limit 10`,
  },
} as const;

// Both designs, for comparison. The spreadsheet cannot total a cell holding a list,
// so those rows are left out of its figures and reported separately.
const SINGLE = "f.org_id = $1 and position(',' in f.product_name) = 0";
const FLAT_REVENUE = "sum(f.quantity::int * f.price::int)::float8";

export const COMPARISONS = {
  revenue_by_customer: {
    flat: `select f.customer_name as label, ${FLAT_REVENUE} as revenue from staging.flat_sales f where ${SINGLE} group by 1`,
    normalized: `select c.name as label, ${REVENUE} as revenue from ${ITEMS_WITH_ORDERS}
      join public.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
      where i.org_id = $1 group by 1`,
  },
  revenue_by_city: {
    flat: `select f.customer_city as label, ${FLAT_REVENUE} as revenue from staging.flat_sales f where ${SINGLE} group by 1`,
    normalized: `select c.city as label, ${REVENUE} as revenue from ${ITEMS_WITH_ORDERS}
      join public.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
      where i.org_id = $1 group by 1`,
  },
  revenue_by_product: {
    flat: `select f.product_name as label, ${FLAT_REVENUE} as revenue from staging.flat_sales f where ${SINGLE} group by 1`,
    normalized: `select p.name as label, ${REVENUE} as revenue from public.order_items i
      join public.products p on p.org_id = i.org_id and p.product_id = i.product_id
      where i.org_id = $1 group by 1`,
  },
} as const;

/** One statement, so one round trip. */
export function comparisonSql(name: keyof typeof COMPARISONS) {
  const { flat, normalized } = COMPARISONS[name];
  return `with flat as (${flat}), normalized as (${normalized}),
  differences as (
    select label, f.revenue as flat_pkr, n.revenue as normalized_pkr
    from flat f full join normalized n using (label)
    where f.revenue is distinct from n.revenue
    order by label limit 50
  ),
  conflicts as (
    select f.customer_email as email, array_agg(distinct f.customer_name) as names, array_agg(distinct f.customer_city) as cities
    from staging.flat_sales f where f.org_id = $1
    group by f.customer_email having count(distinct (f.customer_name, f.customer_city)) > 1
    order by 1 limit 20
  ),
  lists as (
    select f.order_no, f.product_name as products
    from staging.flat_sales f where f.org_id = $1 and position(',' in f.product_name) > 0
    order by 1 limit 20
  )
  select
    (select count(*)::int from staging.flat_sales f where f.org_id = $1) as flat_rows,
    (select coalesce(sum(revenue), 0) from flat) as flat_total_pkr,
    (select coalesce(sum(revenue), 0) from normalized) as normalized_total_pkr,
    (select coalesce(json_agg(d), '[]') from differences d) as differences,
    (select coalesce(json_agg(c), '[]') from conflicts c) as customers_with_conflicting_details,
    (select coalesce(json_agg(l), '[]') from lists l) as rows_with_lists_in_a_cell`;
}

// Structure only, from Postgres's own catalog. No company data, so no $1.
export const SCHEMA_SQL = `select n.nspname || '.' || t.relname as table,
    (select json_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) order by a.attnum)
       from pg_attribute a where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped) as columns,
    (select coalesce(json_agg(pg_get_constraintdef(k.oid) order by k.contype desc, k.conname), '[]')
       from pg_constraint k where k.conrelid = t.oid and k.contype in ('p', 'f', 'u')) as keys
  from pg_class t join pg_namespace n on n.oid = t.relnamespace
  where t.relkind = 'r' and (n.nspname, t.relname) in
    (('public', 'customers'), ('public', 'categories'), ('public', 'products'),
     ('public', 'orders'), ('public', 'order_items'), ('staging', 'flat_sales'))
  order by 1`;
