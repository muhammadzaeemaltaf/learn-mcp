// Pure CSV reading for bulk_import_orders: the header and the limits. Each row's values are checked by the consumer.
export const HEADER = ["customer_email", "product_name", "quantity"];
export const MAX_ROWS = 500;
export const MAX_BYTES = 100_000;
export const BATCH_ROWS = 50;

export type ImportRow = { rowNo: number; customer_email: string; product_name: string; quantity: string };

/** RFC 4180 fields: quotes may hold commas, line breaks and doubled quotes. Null if a quote is never closed. */
function records(text: string) {
  const all: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") record.push(field), (field = "");
    else if (c === "\n") all.push([...record, field]), (record = []), (field = "");
    else if (c !== "\r") field += c;
  }
  if (quoted) return null;
  all.push([...record, field]);
  // Blank lines are not rows.
  return all.filter((r) => r.length > 1 || r[0]!.trim() !== "");
}

export function parseImport(csv: string): { rows: ImportRow[] } | { problem: string } {
  if (new TextEncoder().encode(csv).length > MAX_BYTES) return { problem: `The CSV is over ${MAX_BYTES / 1000} KB. Split it into smaller files.` };
  const [header, ...body] = records(csv.replace(/^\uFEFF/, "")) ?? [];
  if (!header) return { problem: "The CSV is empty or has a quote that is never closed." };
  if (header.map((h) => h.trim()).join() !== HEADER.join()) return { problem: `The first line must be exactly: ${HEADER.join()}` };
  if (body.length === 0) return { problem: "The CSV has a header but no rows." };
  if (body.length > MAX_ROWS) return { problem: `The CSV has ${body.length} rows; the limit is ${MAX_ROWS}. Split it into smaller files.` };
  // A wrong count usually means an unquoted comma, which would shift values into the wrong columns.
  const bad = body.findIndex((r) => r.length !== HEADER.length);
  if (bad !== -1) return { problem: `Row ${bad + 1} does not have ${HEADER.length} columns. Put a value that contains a comma in double quotes.` };
  return { rows: body.map(([email, product, quantity], i) => ({ rowNo: i + 1, customer_email: email!.trim(), product_name: product!.trim(), quantity: quantity!.trim() })) };
}
