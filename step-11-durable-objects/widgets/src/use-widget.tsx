// What every view shares: the host connection, its theme and safe areas, and the page frame.
import type { App } from "@modelcontextprotocol/ext-apps";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useEffect, type ReactNode } from "react";

/** onAppCreated runs before connecting, so a view misses none of the host's notifications. */
export function useWidget(onAppCreated?: (app: App) => void) {
  const state = useApp({ appInfo: { name: "stockroom-widgets", version: "0.1.0" }, capabilities: {}, onAppCreated });
  // The host's theme and colours; styles.css has the fallbacks.
  useHostStyles(state.app, state.app?.getHostContext());
  useEffect(() => {
    const inset = state.app?.getHostContext()?.safeAreaInsets;
    if (inset) document.body.style.padding = [inset.top, inset.right, inset.bottom, inset.left].map((px) => `${px + 12}px`).join(" ");
  }, [state.app, state.isConnected]);
  return state;
}

export type ToolResult = Awaited<ReturnType<App["callServerTool"]>>;
export const pkr = (amount: number) => `PKR ${amount.toLocaleString("en-US")}`;
export const textOf = (result: ToolResult) => result.content?.find((c) => c.type === "text")?.text;

export function Screen({ title, error, children }: { title: string; error: Error | null; children: ReactNode }) {
  if (error) return <p role="alert">This screen could not connect to the app. The text reply has the same information.</p>;
  return (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  );
}
