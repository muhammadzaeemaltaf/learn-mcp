import { useCallback, useRef, useState } from "react";
import { pkr, Screen, textOf, useWidget } from "./use-widget";

// The shape open_order_form returns in structuredContent.
type Options = {
  company: string;
  customers: { name: string; email: string }[];
  products: { name: string; price_pkr: number }[];
  capped: boolean;
};
type Line = { key: number; product: string; quantity: number };
type Created = { order: { order_id: number; total_pkr: number } };

const UNCLEAR = "The order may or may not have been created. Check list_orders (ask to see your latest orders) before trying again.";

export function OrderForm() {
  const [data, setData] = useState<Options>();
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState<Line[]>([{ key: 0, product: "", quantity: 1 }]);
  const [step, setStep] = useState<"edit" | "review" | "done">("edit");
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState("");
  const [created, setCreated] = useState<Created["order"]>();
  const [unclear, setUnclear] = useState(false);
  const nextKey = useRef(1);
  // A ref, not state: a second click can arrive before React re-renders.
  const busy = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  // A step change removes the focused button, so focus moves to the new step for keyboard users.
  const returned = useRef(false);
  const focusStep = useCallback((element: HTMLElement | null) => element?.focus(), []);
  const focusOnReturn = useCallback((element: HTMLFormElement | null) => {
    form.current = element;
    if (returned.current) element?.focus();
  }, []);

  const { app, error } = useWidget((host) => {
    host.ontoolresult = (result) => {
      if (result.isError || !result.structuredContent) return setMessage(textOf(result) ?? "The form could not be loaded.");
      setData(result.structuredContent as Options);
    };
    host.ontoolcancelled = () => setMessage("The request was cancelled.");
  });

  const price = (name: string) => data?.products.find((p) => p.name === name)?.price_pkr ?? 0;
  const total = lines.reduce((sum, line) => sum + price(line.product) * line.quantity, 0);
  const change = (key: number, part: Partial<Line>) => setLines(lines.map((line) => (line.key === key ? { ...line, ...part } : line)));

  // Not a form submission: a host may sandbox the widget without allow-forms.
  function review() {
    if (!form.current?.reportValidity()) return;
    if (new Set(lines.map((line) => line.product)).size !== lines.length) return setMessage("List each product once, with its full quantity.");
    setMessage("");
    setStep("review");
  }

  async function place() {
    if (!app || busy.current) return;
    busy.current = true;
    setSending(true);
    setMessage("");
    try {
      // The host runs this as the signed-in user; the server takes the company from their token, never from here.
      const result = await app.callServerTool({
        name: "create_order",
        arguments: { customer_email: customer, items: lines.map((line) => ({ product_name: line.product, quantity: line.quantity })) },
      });
      if (result.isError || !result.structuredContent) {
        const text = textOf(result) ?? UNCLEAR;
        setUnclear(!text.includes("No order was created"));
        setMessage(text.includes("No order was created") ? text : `${text} ${UNCLEAR}`);
      } else {
        setCreated((result.structuredContent as Created).order);
        setStep("done");
      }
    } catch {
      setUnclear(true);
      setMessage(UNCLEAR);
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  function back() {
    returned.current = true;
    setMessage("");
    setUnclear(false);
    setStep("edit");
  }

  function startAgain() {
    setLines([{ key: nextKey.current++, product: "", quantity: 1 }]);
    setCustomer("");
    back();
  }

  const canCall = Boolean(app?.getHostCapabilities()?.serverTools);
  return (
    <Screen title={data ? `New order for ${data.company}` : "New order"} error={error}>
      {!data && !message && <p role="status">Waiting for the form…</p>}
      {message && <p role="alert">{message}</p>}
      {data?.capped && <p>The lists show the first entries only. Ask in the chat for a customer or product that is missing.</p>}

      {data && step === "edit" && (
        <form ref={focusOnReturn} tabIndex={-1} aria-label="Order details" onSubmit={(e) => e.preventDefault()}>
          <label>
            Customer
            <select required value={customer} onChange={(e) => setCustomer(e.target.value)}>
              <option value="">Choose a customer</option>
              {data.customers.map((c) => (
                <option key={c.email} value={c.email}>
                  {c.name} ({c.email})
                </option>
              ))}
            </select>
          </label>
          {lines.map((line, i) => (
            <fieldset key={line.key}>
              <legend>Line {i + 1}</legend>
              <label>
                Product
                <select required value={line.product} onChange={(e) => change(line.key, { product: e.target.value })}>
                  <option value="">Choose a product</option>
                  {data.products.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name} ({pkr(p.price_pkr)})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Quantity
                <input type="number" required min={1} max={10000} step={1} value={line.quantity || ""} onChange={(e) => change(line.key, { quantity: Number(e.target.value) })} />
              </label>
              {lines.length > 1 && (
                <button type="button" onClick={() => setLines(lines.filter((other) => other.key !== line.key))}>
                  Remove line {i + 1}
                </button>
              )}
            </fieldset>
          ))}
          {lines.length < 20 && (
            <button type="button" onClick={() => setLines([...lines, { key: nextKey.current++, product: "", quantity: 1 }])}>
              Add a line
            </button>
          )}{" "}
          <button type="button" onClick={review}>
            Review order
          </button>
        </form>
      )}

      {data && step === "review" && (
        <section ref={focusStep} tabIndex={-1} aria-label="Review order">
          <p>
            <strong>{data.company}</strong> will record this order for {customer}:
          </p>
          <ul>
            {lines.map((line) => (
              <li key={line.key}>
                {line.quantity} × {line.product} at {pkr(price(line.product))}
              </li>
            ))}
          </ul>
          <p>Total at current prices: {pkr(total)}</p>
          {sending && <p role="status">Sending…</p>}
          {!canCall && <p>This app cannot send from the form. Ask in the chat to create the order.</p>}
          {/* After an unclear failure there is no Place button: check first, then go back. */}
          {canCall && !unclear && (
            <button type="button" onClick={place} aria-disabled={sending}>
              {sending ? "Sending…" : "Place order"}
            </button>
          )}{" "}
          <button type="button" onClick={() => !sending && back()} aria-disabled={sending}>
            Back to edit
          </button>
        </section>
      )}

      {step === "done" && created && (
        <section ref={focusStep} tabIndex={-1} aria-label="Order created">
          <p role="status">
            Created order #{created.order_id}, {pkr(created.total_pkr)}.
          </p>
          <button type="button" onClick={startAgain}>
            New order
          </button>
        </section>
      )}
    </Screen>
  );
}
