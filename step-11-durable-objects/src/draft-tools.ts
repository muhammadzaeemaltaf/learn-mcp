import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createOrder, itemInput, order, orderInput } from "./order-tools";
import { toolError, untrusted } from "./replies";
import type { TenantContext } from "./tenant";
import { type Outcome, rateLimited, userState } from "./user-state";

const draft = z.object({
  customer_email: z.string(),
  items: z.array(z.object({ product_name: z.string(), quantity: z.number() })),
  status: z.enum(["open", "submitting", "unknown"]),
});

const reply = <T extends object>(summary: string, result: T) => ({
  content: [{ type: "text" as const, text: untrusted(summary, result, "names") }],
  structuredContent: result,
});

const unreadable = (tool: string, error: unknown) => {
  console.error(`${tool} failed:`, (error as Error).name);
  return toolError("The draft could not be reached. Wait a moment, then call view_draft.");
};

/** The draft belongs to the person and company in the verified token. No tool here takes either as input. */
export function registerDraftTools(server: McpServer, ctx: TenantContext) {
  const state = () => userState(ctx);

  server.registerTool(
    "add_to_draft",
    {
      title: "Set a product in the draft order",
      description:
        "Build an order over several messages: sets one product's quantity in your draft order. quantity is the total wanted, not an increase: if the draft has 30 and the user says '10 more', call view_draft first and send 40. 0 removes the product. Repeating a call changes nothing. You have one draft, for one customer. Nothing is ordered until submit_draft, and a draft left unchanged for 24 hours is deleted. For an order already complete in one message use create_order.",
      inputSchema: z.strictObject({
        customer_email: orderInput.shape.customer_email,
        product_name: itemInput.shape.product_name,
        quantity: z.number().int().min(0).max(10_000).describe("The total wanted, not an increase. 0 removes the product."),
      }),
      outputSchema: z.object({ quantity: z.number(), draft: draft.nullable() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ customer_email, product_name, quantity }) => {
      const limited = await rateLimited(ctx, "add_to_draft");
      if (limited) return limited;
      try {
        const outcome = await state().setItem(customer_email, product_name, quantity);
        if ("problem" in outcome) return toolError(outcome.problem);
        return reply(`The draft now has a total of ${quantity} for that product.`, { quantity, draft: outcome.draft });
      } catch (error) {
        return unreadable("add_to_draft", error);
      }
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description:
        "Shows your draft order: the customer and each product's current total quantity. Call it before changing a quantity by an amount ('10 more'), and before submit_draft. A draft is not an order; for saved orders use list_orders.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ draft: draft.nullable() }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      try {
        const current = await state().view();
        return reply(current ? `The draft has ${current.items.length} product(s).` : "There is no draft.", { draft: current });
      } catch (error) {
        return unreadable("view_draft", error);
      }
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Discard the draft order",
      description: "Deletes your whole draft order. It cannot be undone, so confirm with the user first. It never changes a saved order.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ cleared: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const limited = await rateLimited(ctx, "clear_draft");
      if (limited) return limited;
      try {
        const outcome = await state().clear();
        if ("problem" in outcome) return toolError(outcome.problem);
        return reply(outcome.cleared ? "The draft was discarded." : "There was no draft.", { cleared: outcome.cleared });
      } catch (error) {
        return unreadable("clear_draft", error);
      }
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft order",
      description:
        "Saves your draft as a real order, dated today (UTC), at each product's current price, then empties the draft. This writes data: show the draft with view_draft and get the user's yes first. Takes no input.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ order }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async () => {
      const limited = await rateLimited(ctx, "submit_draft");
      if (limited) return limited;
      let begun;
      try {
        begun = await state().beginSubmit();
      } catch (error) {
        return unreadable("submit_draft", error);
      }
      if ("problem" in begun) return toolError(begun.problem);
      const { customer_email, items } = begun.draft;

      const result = await createOrder(ctx, { customer_email, items });
      const outcome: Outcome = "order" in result ? "saved" : result.saved;
      try {
        await state().finishSubmit(begun.ticket, outcome);
      } catch (error) {
        // The order's own answer matters more. The mark expires, and then clear_draft works.
        console.error("submit_draft could not update the draft:", (error as Error).name);
      }
      if ("order" in result) return reply(`Created order ${result.order.order_id}, PKR ${result.order.total_pkr}.`, { order: result.order });
      return toolError(
        outcome === "not_saved"
          ? `${result.problem} Your draft is unchanged.`
          : "The order could not be confirmed. Check list_orders. Then call clear_draft, and build the draft again only if the order is not there.",
      );
    },
  );
}
