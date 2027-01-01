// The queue consumer for bulk imports. Delivery is at least once, so every write here is safe to repeat.
// Errors: bad data is recorded on the row and acknowledged, because it can never succeed. Anything thrown
// (D1 or Neon unreachable, a timeout, a failed transaction) retries that one message.
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "./db";
import type { ImportRow } from "./import-csv";
import type { ImportMessage } from "./import-tools";
import { companyRoute, hasRole, resolveTenant, TenantEnvelope } from "./tenant";

const Message: z.ZodType<ImportMessage> = z.strictObject({
  envelope: TenantEnvelope,
  importId: z.uuid(),
  rows: z
    .array(z.strictObject({ rowNo: z.number().int().min(1).max(500), customer_email: z.string(), product_name: z.string(), quantity: z.string() }))
    .min(1)
    .max(50),
});

const Values = z.object({
  customer_email: z.email("The customer email is not a valid address.").max(254),
  product_name: z.string().min(1, "The product name is empty.").max(200, "The product name is too long."),
  quantity: z.string().regex(/^\d{1,5}$/, "Quantity must be a whole number from 1 to 10000.").transform(Number).pipe(z.number().min(1, "Quantity must be at least 1.").max(10_000, "Quantity must be at most 10000.")),
});

// Reasons can quote the CSV, which is untrusted, so they are cut to what the column allows.
const cap = (text: string) => [...text].slice(0, 200).join("");

type Outcome = { rowNo: number; orderId: number | null; reason: string | null };

async function record(db: Client, orgId: string, importId: string, outcomes: Outcome[]) {
  if (outcomes.length === 0) return;
  await db.query(
    `insert into public.import_rows (org_id, import_id, row_no, outcome, order_id, reason)
     select $1, $2, x.row_no, case when x.order_id is null then 'failed' else 'done' end, x.order_id, x.reason
     from unnest($3::int[], $4::int[], $5::text[]) as x(row_no, order_id, reason)
     on conflict (org_id, import_id, row_no) do nothing`,
    [orgId, importId, outcomes.map((o) => o.rowNo), outcomes.map((o) => o.orderId), outcomes.map((o) => o.reason)],
  );
}

/** The import's status, locked until commit so two deliveries of a message take turns. Null if it is not this company's and person's. */
async function lockImport(db: Client, { orgId, userId }: TenantEnvelope, importId: string): Promise<string | null> {
  const { rows } = await db.query("select status from public.imports where org_id = $1 and import_id = $2 and created_by = $3 for update", [orgId, importId, userId]);
  return rows[0]?.status ?? null;
}

/** A few set-based statements, so the order-number lock is held briefly and a batch stays within the query limits. */
async function insertOrders(db: Client, orgId: string, importId: string, rows: ImportRow[]) {
  const done = await db.query("select row_no from public.import_rows where org_id = $1 and import_id = $2 and row_no = any($3::int[])", [orgId, importId, rows.map((r) => r.rowNo)]);
  const seen = new Set(done.rows.map((r) => r.row_no));

  const outcomes: Outcome[] = [];
  const checked: (z.infer<typeof Values> & { rowNo: number })[] = [];
  for (const { rowNo, ...values } of rows) {
    if (seen.has(rowNo)) continue;
    const parsed = Values.safeParse(values);
    if (parsed.success) checked.push({ rowNo, ...parsed.data });
    else outcomes.push({ rowNo, orderId: null, reason: cap(parsed.error.issues[0]!.message) });
  }

  const customers = await db.query("select email, customer_id from public.customers where org_id = $1 and email = any($2::text[])", [orgId, checked.map((r) => r.customer_email)]);
  const products = await db.query("select name, product_id from public.products where org_id = $1 and name = any($2::text[])", [orgId, checked.map((r) => r.product_name)]);
  const customerIds = new Map<string, number>(customers.rows.map((c) => [c.email, c.customer_id]));
  const productIds = new Map<string, number>(products.rows.map((p) => [p.name, p.product_id]));

  const valid: { rowNo: number; customerId: number; productId: number; quantity: number }[] = [];
  for (const row of checked) {
    const customerId = customerIds.get(row.customer_email);
    const productId = productIds.get(row.product_name);
    if (customerId === undefined) outcomes.push({ rowNo: row.rowNo, orderId: null, reason: cap(`Customer not found: ${row.customer_email}`) });
    else if (productId === undefined) outcomes.push({ rowNo: row.rowNo, orderId: null, reason: cap(`Product not found: ${row.product_name}`) });
    else valid.push({ rowNo: row.rowNo, customerId, productId, quantity: row.quantity });
  }

  if (valid.length > 0) {
    // The same lock create_order takes: order numbers count up per company.
    await db.query("select pg_advisory_xact_lock(hashtext('order:' || $1))", [orgId]);
    const last = (await db.query("select coalesce(max(order_id), 0) as n from public.orders where org_id = $1", [orgId])).rows[0].n as number;
    const orderIds = valid.map((_, i) => last + i + 1);
    await db.query(
      `insert into public.orders (org_id, order_id, customer_id, order_date)
       select $1, x.order_id, x.customer_id, (now() at time zone 'utc')::date
       from unnest($2::int[], $3::int[]) as x(order_id, customer_id)`,
      [orgId, orderIds, valid.map((r) => r.customerId)],
    );
    await db.query(
      `insert into public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       select $1, x.order_id, 1, p.product_id, x.quantity, p.price
       from unnest($2::int[], $3::int[], $4::int[]) as x(order_id, product_id, quantity)
       join public.products p on p.org_id = $1 and p.product_id = x.product_id`,
      [orgId, orderIds, valid.map((r) => r.productId), valid.map((r) => r.quantity)],
    );
    valid.forEach((r, i) => outcomes.push({ rowNo: r.rowNo, orderId: orderIds[i]!, reason: null }));
  }
  // Same transaction as the orders: a row has both its order and its record, or neither.
  await record(db, orgId, importId, outcomes);
}

async function importRows({ envelope, importId, rows }: ImportMessage) {
  const { orgId } = envelope;
  // Read now, not when the import started: the person may have been removed or demoted since.
  const member = await resolveTenant(env.AUTH_DB, envelope);
  const refusal = !member
    ? "The person who started this import is no longer a member of the company."
    : hasRole(member, "admin", "owner")
      ? null
      : "The person who started this import no longer has a role that may import orders.";
  const route = member ?? { orgId, ...(await companyRoute(env.AUTH_DB, orgId)) };

  await forTenant(route, async (db) => {
    // Not found, already refused or never queued: nothing to do.
    if ((await lockImport(db, envelope, importId)) !== "queued") return;
    if (!refusal) return insertOrders(db, orgId, importId, rows);
    await db.query("update public.imports set status = 'refused', reason = $3 where org_id = $1 and import_id = $2", [orgId, importId, refusal]);
    console.log("import refused", { orgId, importId, requestId: envelope.requestId });
  });
}

/** A message that ran out of retries. It only marks rows failed, as the server itself, so no membership is needed. */
async function failRows({ envelope, importId, rows }: ImportMessage) {
  const { orgId } = envelope;
  await forTenant({ orgId, ...(await companyRoute(env.AUTH_DB, orgId)) }, async (db) => {
    if ((await lockImport(db, envelope, importId)) !== "queued") return;
    const reason = "Not processed: the server kept failing on this batch. Nothing was saved for this row; send it again.";
    // Rows that did commit keep their outcome.
    await record(db, orgId, importId, rows.map((r) => ({ rowNo: r.rowNo, orderId: null, reason })));
    console.log("import rows dead-lettered", { orgId, importId, requestId: envelope.requestId });
  });
}

export async function consumeImports(batch: MessageBatch<unknown>) {
  const handle = batch.queue.endsWith("-dlq") ? failRows : importRows;
  // Each message is acknowledged or retried alone, so one bad message does not re-run the others.
  for (const message of batch.messages) {
    const parsed = Message.safeParse(message.body);
    if (!parsed.success) {
      console.error("import message has the wrong shape, dropped", message.id);
      message.ack();
      continue;
    }
    try {
      await handle(parsed.data);
      message.ack();
    } catch (error) {
      console.error("import message failed, will retry", message.id, (error as { code?: string }).code ?? (error as Error).name);
      message.retry();
    }
  }
}
