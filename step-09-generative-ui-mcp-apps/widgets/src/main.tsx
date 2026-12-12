// One app, three views: the server names the view in <body data-view>.
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { createRoot } from "react-dom/client";
import { Chart } from "./chart";
import { OrderForm } from "./order-form";
import { Orders } from "./orders";
import "./styles.css";

const VIEWS = { orders: Orders, chart: Chart, "order-form": OrderForm };

function Widget() {
  const { app, error } = useApp({ appInfo: { name: "stockroom-widgets", version: "0.1.0" }, capabilities: {} });
  // The host's theme and colours; styles.css has the fallbacks.
  useHostStyles(app, app?.getHostContext());
  const View = VIEWS[document.body.dataset.view as keyof typeof VIEWS];
  if (error) return <p role="alert">This screen could not connect to the app. The text reply has the same information.</p>;
  return View ? <View /> : <p role="alert">Unknown screen.</p>;
}

createRoot(document.getElementById("root")!).render(<Widget />);
