https://learn-mcp-step-09.zaeem-learn.workers.dev/mcp

# Step 09: Generative UI with MCP Apps

Stockroom's ask: customers' staff find long text tables hard to read in a chat. This step gives the step 8 server three real screens that appear in Claude and ChatGPT: an orders table, a sales chart and an order form. The model picks the screen that fits the question.

## What was built

- **One React app, three screens.** A single React app is bundled by Vite into one self-contained HTML file (444 KB, 125 KB gzipped, no CDN, no external scripts). The Worker serves it as three `ui://` resources that differ only in which view they show.
- **Orders table** is linked to `list_orders`. It shows 25 rows by default (maximum 50), expandable order lines, and a "Next page" button that calls `list_orders` again through the host with the same filters and the cursor.
- **Sales chart** is linked to `get_sales_summary`. It has "By month", "By product" and "By customer" buttons that call the tool again. The values are written out next to the bars, so no meaning is carried by length or colour alone.
- **Order form** is linked to a new read-only tool, `open_order_form`, which returns the company name, customers and products. The form shows the company name, lets the user review the order, locks the button while sending, and calls `create_order` from inside the widget only when "Place order" is clicked. After an unclear failure it says to check `list_orders`.
- **Every tool still returns a text summary and structured data**, so apps that show no screens still answer from the data.
- Only the standard `@modelcontextprotocol/ext-apps` APIs are used, with nothing Claude-specific or ChatGPT-specific.
- **Choosing the screen:** I improved the tool descriptions so each says which question it answers and which screen it shows, and that the reply should be short because the screen already shows the data. `open_order_form` says it is the way to start any new order. `answer_business_question` now says it shows no screen and sends top customers, top products and sales by month to `get_sales_summary`.

## Evidence

![Claude: orders table, sales chart, order form](claude.png)

![ChatGPT: orders table, sales chart, order form](chatgpt.png)

- In Claude (company Cedar Ridge) all three screens render, and the replies under them are short.
- In ChatGPT (company Brightline, on the enterprise tier) all three screens render too.
- The Worker was about 805 KiB gzipped when I measured it after the orders table was added (the free plan allows 3 MB). I did not measure it again after the chart and form.

## Tenancy

- A widget's tool calls go through the host to `/mcp` with the signed-in user's token, so the existing per-request company membership check runs on every call. No tool takes a company ID.
- Seen live: the two companies share the same sample data, but orders #157 to #159 that I created in Cedar Ridge never appear in Brightline's list, and the customer totals differ by exactly those orders.
- Text that comes from the data (customer names and so on) is rendered as React text, never as HTML. A test fails if any widget source uses `innerHTML` or `dangerouslySetInnerHTML`, and in headless Chrome a customer name containing an `<img onerror>` tag showed as plain text.

## Tests

- Typecheck is clean.
- Latest results on the final code: worker 108 of 108, db 12 of 12, matrix 125 of 125, query-check and tenancy 157 of 157. That is 402 of 402 tests in 27 files, run in separate groups.
- An earlier full run, before the last description change, passed 400 of 400. One full run showed 290 passed and 112 skipped because two test files lost their Neon connection during setup. No test failed, and the same groups passed when I reran them. The tests that need a database run from my home network, and the connection drops now and then.
- New tests: a test that no widget uses `innerHTML`, and a database test that opening the order form writes no order.
- Tried in headless Chrome against a fake host: the three screens, a hostile customer name, "Next page" with the right cursor, an error reply, and a double click on "Place order" (one call sent).

## Differences between Claude and ChatGPT

- Claude asks once to choose the connector ("Use Stockroom Step 9 for this"), then shows the screen. ChatGPT opens it directly.
- Claude keeps the reply under a screen short. ChatGPT often writes some of the data again under the screen.
- For "Which customers buy the most from us?" Claude shows the chart. ChatGPT wrote its own table without a screen. I think it used a different tool, or an old tool description that it had kept, but I did not confirm which.
- The first time, Claude did not show the table until I removed and added the connector again, because it had kept the old tool list.

## Known limits

- The protection against a second order is only in the widget. The server treats two `create_order` calls as two orders, so reopening the form and submitting again can create a duplicate.
- If someone reconnects as another company, an old form could still be on screen. It shows its company name so this is visible, but that does not prevent it.
- I did not test light mode, keyboard-only use, an offline submit, or an expired sign-in myself, and I tested Claude on the web only.
- The widgets were not tried in a separate preview page. Their look and clicks were checked in Claude and ChatGPT.

## Reflection

1. 
2. 
3. 
