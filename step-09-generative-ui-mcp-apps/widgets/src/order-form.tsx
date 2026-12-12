import { Screen, useWidget } from "./use-widget";

export function OrderForm() {
  const { error } = useWidget();
  return (
    <Screen title="New order" error={error}>
      <p>No data yet.</p>
    </Screen>
  );
}
