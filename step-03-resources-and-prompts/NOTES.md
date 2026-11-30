Live MCP URL: https://learn-mcp-step-03.zaeem-learn.workers.dev/mcp 

# Step 03 notes

## What step 03 adds

- **Resources:** every note is readable at `note://{id}` as plain text. Creating or deleting a note sends a list-changed notification to open `subscriptions/listen` streams.
- **Prompt:** `summarize_notes` ("Summarize recent notes") asks for a summary of the last 7 days of notes. Its optional `tag` is the note's kind: `call`, `visit`, `follow_up` or `general`. Anything else is rejected. The server writes the cutoff date into the message, which tells the model which tools to use, to treat note text as data, and not to create or delete notes. The message is a request, so it cannot enforce those rules.

## Tool, resource or prompt?

The test I used: if the **model** should decide when to use it, or it changes data, it is a tool. If it is read-only data with an address that the **app or user** attaches, it is a resource. If a **person** starts it, it is a prompt.

| Feature | Kind | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model needs to find notes by itself when a request does not name one. It takes a page size and a cursor. |
| `get_note` | Tool | The model needs to read a note it has just found, without waiting for a person to attach it. |
| `create_note` | Tool | It changes data. |
| `delete_note` | Tool | It destroys data, so it is marked destructive and previews before deleting. |
| `note://{id}` (template and `resources/read`) | Resource | A saved note is read-only data with a stable address, which a rep can attach on purpose. |
| `resources/list` | Resource | It lets the app show the notes that can be attached. |
| List-changed notification | Part of the resource feature | It only tells the app to list again. It is not a fourth kind of feature. |
| `summarize_notes` | Prompt | A person chooses to start this summary. It reads and changes nothing itself; it returns a message. |

`list_notes` and `get_note` overlap with `resources/list` and `resources/read` on purpose. The data is the same, but the chooser differs: the model calls the tools, while the app or user picks resources. Each app supports resources differently, so the tools are the dependable way for the model to reach notes.

## What should move

Nothing needs to move in this step.

| Feature | Suggestion | When |
| --- | --- | --- |
| `summarize_notes` | Move the procedure into a skill, so the model can use it from a plain request. Keep the prompt only if people still pick it. | Step 10 |
| `delete_note` confirmation | Stays a tool, but ask the person through elicitation, because `confirm: true` does not prove they agreed. Keep the two calls for apps without elicitation. | Step 16 |

I considered these moves and rejected them:

- **Replace `get_note` and `list_notes` with resources:** the model could no longer count on finding or reading a note.
- **Make the summary a tool:** the model already writes summaries well. The server only needs to give it the notes and the procedure.
- **Make create or delete a resource or a prompt:** resources are read-only, and a prompt only returns messages.
- **Put the note text inside the prompt's messages:** it would save tool calls, but would place user-written text straight into a message sent as the user.

## Other review findings

These are not fixed in this step.

- `list_notes` cannot filter by kind or date, so `summarize_notes` makes the model read every page, then call `get_note` once per match. This gets slower and costlier as notes grow. Filtering belongs in the list tool once the data moves to a database (step 5).
- `delete_note` has a preview (a read) and a deletion (a write) in one tool. The bundled tool design guide says Anthropic's directory rejects tools that mix reads and writes, so check this before listing the server there (step 20).
- Resource results label note text as data, but note titles in `resources/list` cannot carry that label, and a person wrote them.

## Limits

- `resources/list` shows at most 1,000 notes (one Workers KV page). Any beyond that are left out silently, regardless of age, though they can still be read by URI.
- There is no sign-in yet: anyone with the URL can read, create and delete every note. Use only made-up data.

## Why MCP prompts are rarely used today

Prompts are still in the MCP spec and are not deprecated. The step 03 brief says MCP's maintainers consider them mostly fallen out of use, and [The New Stack](https://thenewstack.io/mcp-skills-tasks-claude/) reports the lead maintainer saying so.

My understanding of the reasons:

- A person has to find the prompt and pick it. Asking in ordinary words does not run it.
- The model does not choose prompts, so a prompt does not help when nobody remembers it exists.
- Each app decides whether and how to show prompts, so users cannot count on seeing them.
- A prompt only returns ready-made messages, with simple text arguments.
- Skills now do most of the job prompts were meant for: reusable know-how.

## How a skill served over MCP (step 10) differs

| | MCP prompt | Skill over MCP |
| --- | --- | --- |
| Who picks it | The user, for example from a slash menu | Usually the model, from the skill's name and description; the user can also pick it |
| What the app sees first | The prompt's name, description and arguments | The skill's name, description and list of files, but not their contents |
| When it loads | When the user picks it (`prompts/get`) | Only when the skill is needed; its instructions are then read as resources, after the app's checks and any approval it requires |
| What it can hold | Messages built by the server | Instructions plus supporting files, read only when used |

Why a skill is meant to work better across clients:

- It does not depend on each app having a prompt menu, because the model can choose it from a plain request.
- It uses the shared Agent Skills format, and it ships with the server, so users install nothing and get updates with the server.

This is an advantage of the design, not yet of every app. Skills over MCP is a Beta extension: when the step 10 brief was written, Claude and Claude Code had it in public beta and ChatGPT supported it partly. An app without the extension will not load a server's skill. Check the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix).

Source for the skill behaviour: [Skills over MCP overview](https://modelcontextprotocol.io/extensions/skills/overview).
