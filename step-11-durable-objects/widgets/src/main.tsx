// One app, three views: the server names the view in <body data-view>.
import { createRoot } from "react-dom/client";
import { Chart } from "./chart";
import { OrderForm } from "./order-form";
import { Orders } from "./orders";
import "./styles.css";

const VIEWS = { orders: Orders, chart: Chart, "order-form": OrderForm };
const View = VIEWS[document.body.dataset.view as keyof typeof VIEWS];

createRoot(document.getElementById("root")!).render(View ? <View /> : <p role="alert">Unknown screen.</p>);
