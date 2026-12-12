import { useState } from "react";
import { pkr, Screen, textOf, useWidget, type ToolResult } from "./use-widget";

// The shape get_sales_summary returns in structuredContent.
type Summary = {
  group_by: string;
  rows: { label: string; revenue_pkr: number; units: number; orders: number }[];
  total_pkr: number;
  capped: boolean;
};

const GROUPS = ["month", "product", "customer"];

export function Chart() {
  const [args, setArgs] = useState<Record<string, unknown>>({});
  const [data, setData] = useState<Summary>();
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");

  const show = (result: ToolResult) => {
    if (result.isError || !result.structuredContent) return setMessage(textOf(result) ?? "The summary could not be loaded.");
    setData(result.structuredContent as Summary);
    setMessage("");
  };

  const { app, error } = useWidget((created) => {
    // The dates asked for, which a regrouped chart must keep.
    created.ontoolinput = ({ arguments: input }) => setArgs(input ?? {});
    created.ontoolresult = show;
    created.ontoolcancelled = () => setMessage("The request was cancelled.");
  });

  async function groupBy(group: string) {
    if (!app || loading || group === data?.group_by) return;
    setLoading(true);
    try {
      // Through the host, as the signed-in user: the server checks the company again.
      show(await app.callServerTool({ name: "get_sales_summary", arguments: { ...args, group_by: group } }));
    } catch {
      setMessage("The summary could not be loaded. Try again.");
    } finally {
      setLoading(false);
    }
  }

  const max = Math.max(1, ...(data?.rows.map((row) => row.revenue_pkr) ?? []));
  return (
    <Screen title="Sales summary" error={error}>
      <p role="status">
        {loading ? "Loading…" : data ? `Sales by ${data.group_by}: ${pkr(data.total_pkr)} in total.` : message ? "" : "Waiting for sales…"}
      </p>
      {message && <p role="alert">{message}</p>}
      {data && app?.getHostCapabilities()?.serverTools && (
        <div role="group" aria-label="Group sales by">
          {GROUPS.map((group) => (
            <button key={group} type="button" aria-pressed={group === data.group_by} aria-disabled={loading} onClick={() => groupBy(group)}>
              {group === data.group_by ? "✓ " : ""}By {group}
            </button>
          ))}
        </div>
      )}
      {data && data.rows.length === 0 && <p>No sales in this range.</p>}
      {data && data.rows.length > 0 && (
        <div className="scroll" tabIndex={0} role="region" aria-label="Sales chart">
          <table>
            <thead>
              <tr>
                <th scope="col">{data.group_by}</th>
                <th scope="col" className="bars">
                  Chart
                </th>
                <th scope="col" className="number">Revenue</th>
                <th scope="col" className="number">Units</th>
                <th scope="col" className="number">Orders</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row">{row.label}</th>
                  {/* Decoration only: the number beside it says the same. */}
                  <td className="bars" aria-hidden="true">
                    <div className="bar" style={{ width: `${(row.revenue_pkr / max) * 100}%` }} />
                  </td>
                  <td className="number">{pkr(row.revenue_pkr)}</td>
                  <td className="number">{row.units}</td>
                  <td className="number">{row.orders}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data?.capped && <p>Only the first {data.rows.length} rows are shown; the total covers the whole range.</p>}
    </Screen>
  );
}
