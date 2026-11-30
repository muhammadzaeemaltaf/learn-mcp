// DELIBERATELY BAD version of delete_note, kept for comparison only.
// Never import or register it: see ../tool-design-comparison.md.
import { env } from "cloudflare:workers";
import { z } from "zod";

export const badTool = {
  // Vague: nothing says this tool deletes.
  name: "handle_note",
  config: {
    // No description, title or annotations.
    // Loose: everything is optional, any string passes, and no field is explained.
    inputSchema: z.object({
      data: z.string().optional(),
      type: z.string().optional(),
    }),
  },
  // Deletes at once, expects the internal KV key, and `type` is silently ignored.
  handler: async ({ data }: { data?: string; type?: string }) => {
    await env.NOTES.delete(data ?? "");
    // Says "ok" even when no note matched.
    return { content: [{ type: "text" as const, text: "ok" }] };
  },
};
