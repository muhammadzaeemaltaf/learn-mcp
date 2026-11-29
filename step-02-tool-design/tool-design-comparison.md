# Bad tool, good tool: deleting a note

The bad version is in [`examples/bad-delete-note.ts`](examples/bad-delete-note.ts). The server does not register it. The good version is `delete_note` in [`src/index.ts`](src/index.ts).

## Side by side

| | Bad: `handle_note` | Good: `delete_note` |
| --- | --- | --- |
| Name | Could mean read, edit or delete | Says the action and the object |
| Description | None | What it does, what it returns, that deletion is permanent, and which sibling tools find and read notes |
| Input | `data?` and `type?`, any string | `id` (required, fixed format) and `confirm` (boolean, default `false`) |
| Annotations | None | `destructiveHint: true`, `readOnlyHint: false`, `idempotentHint: true` |
| First call | Deletes at once | Only previews, unless `confirm` is `true` |
| Result | Always `ok` if storage accepts the call | The note and a status, in a declared shape |
| Wrong input | Accepted, or fails with a raw error | Rejected with the expected ID format, or "use list_notes" |

## Why the good version should be called correctly more often

The model never reads the code. It decides from the name, description and schema, so each gap in the bad version is something it has to guess.

1. **Choosing the tool.** Asked to "remove the Karachi Foods note", the model can match `delete_note` directly. `handle_note` gives no reason to pick it, and a request to *read* a note might pick it too, which would delete the note.
2. **Filling the arguments.** `data` could be an ID, a title or the note text. The good schema allows one thing, an ID in a stated format, and says where to get it. A title is rejected before any code runs.
3. **A hidden rule.** The bad tool needs the storage key (`note:note_…`), while every other tool deals in IDs (`note_…`). Passing the ID deletes nothing and still returns `ok`, so the model tells the user the note is gone.
4. **Recovering from mistakes.** An error that names the expected format or the next tool lets the model correct itself. `ok` gives it nothing to correct.
5. **Limiting damage.** The good version previews first, and its annotations let the app ask the user before a destructive call. Neither is a guarantee: the model can send `confirm: true` straight away, and annotations are only hints.

## What has not been measured

These are reasons based on what the model is given, not test results. To measure the difference, register each version in turn in a local copy, send the same prompts several times in Claude and ChatGPT, and count the correct tool choices and arguments. Never register the bad version on a deployed server.
