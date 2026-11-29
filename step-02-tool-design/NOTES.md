Live MCP URL: https://learn-mcp-step-02.zaeem-learn.workers.dev/mcp

# Step 02 notes

## What I built

A remote MCP server on Cloudflare Workers with four notes tools. The notes are stored in Workers KV, not in the Worker's memory, because Cloudflare can run many copies of a Worker and discard any of them.

| Tool | What it does |
| --- | --- |
| `list_notes` | Lists note headlines, one page at a time |
| `get_note` | Reads one note by ID |
| `create_note` | Saves a new note (`call`, `visit`, `follow_up` or `general`) |
| `delete_note` | Previews a deletion, or deletes with `confirm: true` |

The code is in `src/index.ts`. A deliberately bad tool is in `examples/bad-delete-note.ts` (never registered), compared in `tool-design-comparison.md`.

## How to run, test and deploy

Run every command inside `step-02-tool-design/`.

```bash
npm install
npm run dev          # http://localhost:8787/mcp, with a local copy of KV
npm test             # note lifecycle, bad input, concurrent creates, storage failures
npm run typecheck
```

To deploy to your own account:

1. Log in once with `npx wrangler login`.
2. Create the namespace: `npx wrangler kv namespace create NOTES`. If it offers to update the config, say no.
3. Put the printed ID in `wrangler.jsonc`, replacing the ID of the `NOTES` binding.
4. Run `npm test`, then `npm run deploy`.

## Design choices

- **Names:** each says the action and the object.
- **Descriptions:** each says what the tool returns, what it does not do, and which sibling tool to use instead.
- **Tight schemas:** note IDs have a fixed format, text has length limits, `kind` is a fixed list, and a page holds at most 50 notes.
- **Annotations:** the two read tools are marked read-only and `delete_note` is marked destructive. These are hints for the app, not access control.
- **Recoverable errors:** bad input, a missing note and a storage failure each return an error that says what to do next. The raw storage error is only logged.
- **`untrusted()` wrapper:** `list_notes`, `get_note` and `delete_note` send note text as JSON, labelled as data and not instructions. This lowers the risk of a note steering the model but cannot remove it.
- **Two-call delete:** without `confirm: true`, `delete_note` only returns the note that would be deleted.

## What I saw in Claude and ChatGPT

- Both picked the right tools.
- Both treated an injected note (a note containing instructions) as data.
- Both deleted straight away after an explicit delete request. So `confirm: true` is a hint to the model, not proof that the user agreed. The server cannot enforce the preview. Step 16 adds elicitation.
- ChatGPT only found the server when I used the connector's exact name in a new chat.

## Limits

- **No auth:** anyone with the URL can read, create and delete every note. Use only made-up data.
- **KV is eventually consistent:** a new or deleted note can take up to a minute to show everywhere.
- **No sorting:** `list_notes` does not return notes in date order.
