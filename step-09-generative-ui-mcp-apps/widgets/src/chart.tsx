import { Screen, useWidget } from "./use-widget";

export function Chart() {
  const { error } = useWidget();
  return (
    <Screen title="Sales summary" error={error}>
      <p>No data yet.</p>
    </Screen>
  );
}
