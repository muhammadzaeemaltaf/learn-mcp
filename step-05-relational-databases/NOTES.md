Live `/mcp` URL: https://learn-mcp-step-05.zaeem-learn.workers.dev/mcp

# Step 05 notes

## To do before the final deploy

- [x] Remove the temporary `database_ping` tool from `src/index.ts`, after the CPU measurement.

- [x] At deploy time: point `.dev.vars.migrate` at `step-05` (direct string), run `npm run db:migrate`, then `npm run db:seed -- <company id from the deployed D1>`. Point it back at `dev` afterwards.

## Testing

- Tests will use a dedicated Neon branch, `test`, created from `step-05`. Its string goes in `.dev.vars.test` (ignored by Git).
- The tests must refuse to run against the `dev` or `step-05` hosts.
- [ ] Delete the `test` branch once this step is graded (Neon Free allows 10 branches per project).

`npm test` runs three projects: `worker` (in workerd, no real database), `db` (plain Node) and then `tools` (the real MCP tools in workerd). `db` and `tools` wipe the `test` branch.

`tools` runs every tool and question as company A, before and after company B is added, and requires identical results. Checked by removing the `org_id` filter from `monthly_revenue`: that test failed, and passed again once restored.

## Migrations on a fresh branch

All 4 migrations ran cleanly on the fresh `step-05` branch, and my company was seeded: customers 11, categories 6, products 12, orders 154, order_items 308, flat_sales 304.

## Seeding your company

`npm run db:seed -- <company id>` copies the `demo` rows, including `flat_sales`, to your company in one transaction. It accepts only a lowercase UUID and refuses a company that already has rows. Run on `dev` for my company.

## CPU time with one Neon query (free plan, 10 ms limit)

Measured with `wrangler tail`, deployed version `81df53d7`, 3 December 2026 (UTC), `pg` straight to Neon's pooled host (no Hyperdrive). Milliseconds. Small samples.

| Call | Samples | CPU min / median / max | Wall time | Over 10 ms | 1102 |
| --- | --- | --- | --- | --- | --- |
| `database_ping`, first | 1 | 35 | 1444 | 1 | 0 |
| `database_ping`, later | 5 | 32 / 37 / 52 | 279 to 455 | 5 | 0 |
| `tools/list` (no Neon query) | 7 | 22 / 26 / 47 | 237 to 282 | 7 | 0 |

- All calls succeeded. The first ping followed other requests, so it was probably not a cold start.
- Calls without Neon were already over 10 ms. The gap between the medians (about 11 ms) is only a rough guide to what the query adds.
- Risk: Cloudflare tolerates occasional overruns, but can stop a Worker that goes over consistently (error 1102).

## CPU time of the sales tools (free plan, 10 ms limit)

Measured with `wrangler tail`, deployed version `ddf9b141`, 4 December 2026 (UTC). **Small samples.** First and warm calls were not separated.

| Tool | Samples | CPU (ms) | Over 10 ms |
| --- | --- | --- | --- |
| `describe_schema` | 1 | 46 | 1 |
| `answer_business_question` | 3 | 83, 58, 33 (median 58) | 3 |
| `compare_designs` | 1 | 29 | 1 |

- Question names were not logged, so the three `answer_business_question` figures cannot be matched to questions.
- Wall time for these calls was 254 to 1015 ms. Time waiting for Neon is wall time, not CPU time.
- 30 requests in the sample, all `ok`, no error 1102.
- `database_ping`, already removed, was called once by a client using a stale tool list (CPU 18 ms).
- These figures do not show that the tools returned correct data. To be confirmed from the screenshots.

**Risk:** CPU was about 3 to 8 times the free-plan limit. Cloudflare did not stop any request in this sample, but error 1102 can still happen. Step 6 adds Hyperdrive, and CPU will be measured again.

## From spreadsheet to 3NF

`0001_flat_sales.sql` loads `staging.flat_sales`: 304 rows, 154 orders, December 2025 to November 2026, company `demo`. Customer and product details repeat on every line, and three rows hold several products in one cell.

### The anomalies (run on `dev`, each rolled back)

| Anomaly | What we did | Result |
| --- | --- | --- |
| Update | Moved Karachi Foods to Thatta on order 140 only | 3 rows changed; the customer then had two cities (Karachi 28, Thatta 3) and no error was raised |
| Insert | Added a product nobody had ordered | Refused (`23502`, not-null on `order_no`): a product could not exist without a sale |
| Delete | Deleted order 151, the only order of Gwadar Mini Mart | The customer and the product `Dates 1kg` disappeared with it |

### 1NF (`0002`): one value in each cell

- **Broke it:** `product_name`, `category`, `price` and `quantity` held lists on orders 152, 153 and 154.
- **Fix:** `staging.sales_1nf`, one row per product, with `price` and `quantity` as whole numbers. 308 rows.

### 2NF (`0003`): every column depends on the whole key

- **Broke it:** with the key `(org_id, order_no, line_no)`, `order_date`, `customer_name`, `customer_email` and `customer_city` depended on `(org_id, order_no)` only.
- **Fix:** `staging.orders_2nf` (154 rows) and `staging.lines_2nf` (308 rows).

### 3NF (`0004`): no column depends on another non-key column

- **Broke it:** `customer_name` and `customer_city` depended on the customer (`customer_email`); `category` and catalog `price` depended on `product_name`.
- **Fix:** `customers` (11), `categories` (6), `products` (12), `orders` (154), `order_items` (308), all in `public`.
- **Checked:** revenue per order is the same as in `sales_1nf` for all 154 orders (total PKR 1,819,380).

### A copy kept on purpose

`order_items.unit_price` is the price at the time of sale. `products.price` is today's price. Raising it must not rewrite past revenue.

### Business assumption

The sheet gives Multan Traders two cities. The migration takes the **latest order's** details, so `customers` says Faisalabad and Multan is not kept in the new tables (it is still in `staging`). This is an assumption, not a 3NF rule: confirm it with a real client.

### Company in every key

Every table has `org_id` first in its primary key and in every foreign key, so a row cannot point at another company's row. Reads are not yet protected by the database: until row-level security (step 6), every query must filter on `org_id`.

### ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    categories ||--o{ products : groups
    orders ||--o{ order_items : contains
    products ||--o{ order_items : "sold as"

    customers {
        text org_id PK
        int customer_id PK
        text name
        text email "unique per company"
        text city
    }
    categories {
        text org_id PK
        int category_id PK
        text name "unique per company"
    }
    products {
        text org_id PK, FK
        int product_id PK
        int category_id FK
        text name "unique per company"
        int price "current, PKR"
    }
    orders {
        text org_id PK, FK
        int order_id PK
        int customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        int order_id PK, FK
        int line_no PK
        int product_id FK
        int quantity
        int unit_price "price at sale, PKR"
    }
```
