import type { App } from "@modelcontextprotocol/ext-apps";
import { useState } from "react";
import { Screen, useWidget } from "./use-widget";

// The shape list_orders returns in structuredContent.
type Order = {
  order_id: number;
  order_date: string;
  customer: string;
  customer_email: string;
  total_pkr: number;
  items: { product: string; quantity: number; unit_price_pkr: number }[];
};
type Page = { orders: Order[]; page: { count: number; total_pkr: number }; nextCursor?: string };
type ToolResult = Awaited<ReturnType<App["callServerTool"]>>;

const pkr = (amount: number) => `PKR ${amount.toLocaleString("en-US")}`;
const errorText = (result: ToolResult) => result.content?.find((c) => c.type === "text")?.text ?? "The orders could not be loaded.";

export function Orders() {
  const [args, setArgs] = useState<Record<string, unknown>>({});
  const [data, setData] = useState<Page>();
  const [number, setNumber] = useState(1);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");

  const show = (result: ToolResult, page: number) => {
    if (result.isError || !result.structuredContent) return setMessage(errorText(result));
    setData(result.structuredContent as Page);
    setNumber(page);
    setMessage("");
  };

  const { app, error } = useWidget((created) => {
    // The first call's filters, which every later page must repeat.
    created.ontoolinput = ({ arguments: input }) => setArgs(input ?? {});
    created.ontoolresult = (result) => show(result, 1);
    created.ontoolcancelled = () => setMessage("The request was cancelled.");
  });

  async function nextPage() {
    if (!app || loading || !data?.nextCursor) return;
    setLoading(true);
    try {
      // Goes through the host, so the server checks the user and company as for any other call.
      show(await app.callServerTool({ name: "list_orders", arguments: { ...args, cursor: data.nextCursor } }), number + 1);
    } catch {
      setMessage("The next page could not be loaded. Try again.");
    } finally {
      setLoading(false);
    }
  }

  const canCall = Boolean(app?.getHostCapabilities()?.serverTools);
  return (
    <Screen title="Orders" error={error}>
      <p role="status">
        {loading ? "Loading…" : data ? `Page ${number}: ${data.page.count} order(s), ${pkr(data.page.total_pkr)}.` : message ? "" : "Waiting for orders…"}
      </p>
      {message && <p role="alert">{message}</p>}
      {data && data.orders.length === 0 && <p>No orders match.</p>}
      {data && data.orders.length > 0 && (
        // Focusable, so a keyboard can scroll a table wider than the chat.
        <div className="scroll" tabIndex={0} role="region" aria-label="Orders table">
          <table>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Date</th>
                <th scope="col">Customer</th>
                <th scope="col">Items</th>
                <th scope="col" className="number">Total</th>
              </tr>
            </thead>
            <tbody>
              {data.orders.map((order) => (
                <tr key={order.order_id}>
                  <th scope="row">#{order.order_id}</th>
                  <td>{order.order_date}</td>
                  <td>
                    {order.customer}
                    <br />
                    <span className="muted">{order.customer_email}</span>
                  </td>
                  <td>
                    <details>
                      <summary>{order.items.length} line(s)</summary>
                      <ul>
                        {order.items.map((item, i) => (
                          <li key={i}>
                            {item.quantity} × {item.product} at {pkr(item.unit_price_pkr)}
                          </li>
                        ))}
                      </ul>
                    </details>
                  </td>
                  <td className="number">{pkr(order.total_pkr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && (data.nextCursor || number > 1) && (
        canCall ? (
          // aria-disabled, not disabled: a disabled button drops keyboard focus.
          <button type="button" onClick={nextPage} aria-disabled={loading || !data.nextCursor}>
            {data.nextCursor ? "Next page" : "No more pages"}
          </button>
        ) : (
          <p>Ask in the chat for the next page.</p>
        )
      )}
    </Screen>
  );
}
