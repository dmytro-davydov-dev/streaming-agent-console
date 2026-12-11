# Streaming Agent Console

A web console for watching an AI agent work, live. You pick a conversation thread, send a message, and the agent's reply streams in as it happens: its reasoning, the tools it calls, the sub-agents it delegates to, and the tables, files and charts it produces. The console turns that stream of server-sent events into a readable transcript while it is still arriving.

![Streaming Agent Console](docs/media/screenshot.png)

<video src="docs/media/demo.webm" controls muted width="100%"></video>

*Screencast: [`docs/media/demo.webm`](docs/media/demo.webm).*

Download a [demo screencast](docs/media/demo.webm?raw=true) or see the deployed app: https://streaming-agent-console.vercel.app/

What it does:

- **Renders the stream incrementally.** Assistant text appears token by token as Markdown. Reasoning shows as a collapsible "Thinking…" line. Tool calls are grouped into compact rows with a status, a result summary and a duration, and each row expands to show its input and output.
- **Nests sub-agents to any depth.** When an agent hands work to another agent, that agent's own messages and tool calls render inside the action that started it, indented one level per agent, even if its events arrive out of order.
- **Shows artifacts in place.** Tables, files and charts appear where the agent produced them. If the agent re-delivers an artifact, every place it is shown updates.
- **Survives interruptions.** Stop keeps everything received so far and cancels the turn on the service. A dropped connection, or one that silently stops sending keep-alives, ends the turn as *interrupted* without losing partial output, and Reconnect resumes the thread.
- **Leaves scrolling to the reader.** The view follows new output only while the reader is at the bottom. Scrolling up stops it, and "Jump to latest" brings it back.
- **Loads history on demand.** Older messages load page by page as the reader scrolls up, and the row being read stays still while each page is inserted.

The repository includes a mock agent service that replays 16 recorded threads (from a short welcome to long multi-agent audits, slow thinking, errors and dead connections), so the console can be run and tried without a real backend.

## Run it

Node 20.19+ or 22+ (there is an `.nvmrc`). From the repository root:

```sh
npm install        # installs app/ and server/ dependencies
npm run dev        # starts the app only → http://localhost:5173
```

The app talks to the service through relative `/api` URLs. Vite proxies those to `http://localhost:8787`. If your service runs elsewhere, set `API_TARGET=http://host:port npm run dev`.

To use the bundled mock service locally, run it in a second terminal:

```sh
npm run mock                       # mock service → http://localhost:8787
MOCK_SPEED=20 npm run mock         # same, ~20× faster playback
```

The service is stateful: each sent message consumes the thread's next recorded turn. `curl -X POST localhost:8787/api/reset` re-queues all of them (see `server/README.md`).

Other root commands:

| Command | What it runs |
|---|---|
| `npm test` | Vitest suite in `app/` |
| `npm run typecheck` | `tsc -b` in `app/` |
| `npm run build` | Type-check and production build of `app/` |

`server/`, `fixtures/` and the proxy's disconnect handling are as the starter shipped them. The only change to `app/vite.config.ts` is the optional `API_TARGET` override.

## Deploy

The frontend and the service are hosted separately. The service keeps thread state in memory and streams turns that run for minutes, so it needs a long-running process, not serverless functions.

1. **Service on Render.** Create a Blueprint from this repo; `render.yaml` defines the web service (`server/`, `npm start`). Note its URL, e.g. `https://streaming-agent-console-api.onrender.com`. The free plan sleeps when idle and loses state on restart, which for this mock amounts to a reset.
2. **Frontend on Vercel.** Import the repo (or run `npx vercel` from the root); `vercel.json` builds `app/` and serves `app/dist`. Set the environment variable `VITE_API_BASE` to the service URL (no `/api`, no trailing slash needed), then redeploy, since Vite bakes it in at build time.

The browser calls the service directly (CORS is open). Proxying through a Vercel rewrite would cap stream length and could hide dropped sockets the transcript needs to see.

## Architecture

```text
existing api/client.ts (SSE frames, REST pages)
  → decode.ts        frame → DecodedFrame; payloads narrowed, unknowns isolated
  → reducer.ts       pure (state, action) → state: messages, scopes, artifacts, turn lifecycle
  → selectors.ts     ordered blocks per scope: action groups + recursive sub-agent trees
  → views/*          React rendering only; no protocol knowledge
  driven by
  useTranscript.ts   one thread's streams, Stop, paged history (HistoryPager)
  stream.ts          consumeStream: reads one stream, stall watchdog, end reason
  useTranscriptScroll.ts  follow-scroll + history anchoring (DOM state stays out of the reducer)
```

Everything under `app/src/transcript/` except the `.tsx` views and hooks is framework-free and unit-tested without a DOM.

### State model (`model.ts`)

- **`items`**: every message, keyed by `[containingScope, wireId]` (JSON-encoded, so no separator can collide). v2 ids are unique only within a scope. Two sub-agents may both send message `m1` and stay separate.
- **`order[scope]`**: item keys in first-seen order. An update replaces the item in place and never moves it.
- **`scopeParent[childScope]`**: the agent action that opened a scope. The first claim wins.
- **`artifacts`**: a registry where the latest delivery wins. Transcript items hold only references, so a re-delivered artifact updates everywhere it is shown.
- **Lifecycle**: `phase` (`idle → connecting → streaming → completed | stopped | failed | interrupted`), `endReason`, `mode` (`turn` or `resume`), and an `epoch` per opened stream.

### Streaming and final supersession

- `streaming` frames carry deltas, and the reducer appends them to the message with the same scoped id.
- A `final` frame replaces the accumulated content outright. A later `final` replaces an earlier one.
- Each opened stream increments `epoch`. If a delta from a newer stream arrives for a message an older stream wrote (a resume replaying a turn from its start), the message is rebuilt rather than appended to. Identity-based dedup alone would double the text.
- Payloads may be one message or an array. Any message or artifact the decoder cannot vouch for becomes an `unsupported` placeholder in place, so the rest of the transcript survives. Unknown events are ignored.
- `bookmark` marks the change from replay to live and is never rendered. `metadata` is ignored.

### Scope routing and nesting

- An event's scope comes from its name suffix (`final|<scope>`). In REST it comes from `in_scope`. These identify the scope a message **lives in**. An agent action's `scope_id` is the scope it **opens**, and the two are never confused.
- Child events that arrive before their parent action are stored under their scope right away. The selector attaches them once an action claims that scope. A scope no action claims is never shown at root.
- `selectBlocks` walks scopes recursively, so nesting depth is unlimited. It tracks the current ancestor path, so a malformed cycle (a scope opening one of its ancestors) renders as a leaf instead of recursing forever.
- **Action groups**: consecutive actions in a scope form one group. Reasoning and errors that arrive between them stay inside it. Assistant text, an artifact reference, a user message, a question or the end-of-turn marker closes the group. Child-scope events live in a different scope, so they never close their parent's group.
- An artifact is resolved through the registry from `results[].artifact_id` even when the result's `type` is missing or unexpected. Artifact references render where they occur in the stream.

### Turn lifecycle

- **Completed** only when the stream sends `complete`. A clean EOF without it is never treated as success. It counts as **failed** if the last frame was an error, and **interrupted** otherwise.
- An `error` frame is not terminal: it renders in place, and output that follows continues the turn (`error-recovery`).
- **Stop** keeps everything received, sends `POST /cancel`, and aborts the local reader. The turn shows as *stopped*. If the cancel request fails, the console says so, because the service may still be running the turn.
- **Navigation** (switching thread, Reconnect, StrictMode's double mount) aborts the reader as `superseded`. That is not a Stop: nothing is cancelled and no outcome is recorded. Each mount owns its own `AbortController`, and frames buffered after an abort are dropped, so stale callbacks cannot write into a newer view. The request is opened on the next tick, so StrictMode's discarded mount never sends a `POST /turns`, which would consume a recorded turn. While a turn is in flight the composer turns into Stop, so a second turn cannot be submitted.
- On any abnormal end, actions still running are marked **interrupted** (not failed), and a Reconnect button resumes the thread.

### Long pause vs. dead connection

A healthy stream sends a keep-alive comment every 5 s while the assistant works, however long it works. A dead one stops sending them without closing the socket. The starter transport already turns each comment block into an empty `{ event: "", data: "" }` frame, so no transport change was needed. `stream.ts` counts *every* frame as activity, empty ones included, and aborts the reader as `stalled` after `STALL_MS` = 15 s with none (three missed keep-alives).

- Silence with keep-alives, like `slow-thinking`'s 75 s pause, keeps the turn open and Stop available.
- Silence without them (`silent-stall`) ends the turn as *interrupted* with "the connection went silent".
- A socket the service destroys (`interrupted-run`) reaches the browser as a dropped socket, thanks to the starter's proxy hook. It is reported as "the connection was lost".

Reconnect is manual: the mock's stall follows the turn, so an automatic retry inside it would just stall again.

## UI and visual hierarchy

- **User** messages are right-aligned dark bubbles with attachment cards. **Assistant** text is full-width Markdown (GFM: tables, lists, code). Raw HTML stays as text. Half-streamed syntax renders as whatever it parses to so far, and the final frame replaces it.
- **Reasoning** is a muted, collapsed line: a pulsing "Thinking…" while it streams, then "Reasoning", with a one-line preview. It expands to the full Markdown.
- **Action groups** are bordered lists, one row per action. Each row shows a status icon (running, succeeded, failed or interrupted), the title, a kind badge, a result summary and the duration. Rows expand to show input, results and artifacts.
- **Sub-agents** render inside their action behind a violet left rule, with each level indented. They are open while they run and fold once settled, until the user toggles them.
- **Artifacts**: tables accept column-major data and pad uneven columns. Files render as cards. There is no download link, because the API provides no URL. Charts are a labelled placeholder showing the title and series, which the brief permits. Questions from the assistant render as a card, and you answer them in the composer.
- One **status line** under the transcript says what the thread is doing: loading, waiting, streaming, stopped, failed, interrupted (with Reconnect) or a connection error. Empty threads say so.
- The layout works down to 400 px, where the thread list becomes a drawer.

### Scrolling

- The view follows new output while the reader is within 80 px of the bottom. It pins in a layout effect when content grows, without smooth scrolling, so tokens never animate. A `ResizeObserver` catches growth that isn't a new token, such as Markdown reflow, tables, or an expanded sub-agent.
- Only the reader turns following off, and only by scrolling up. Growth below the viewport is never mistaken for the reader leaving.
- **Jump to latest** appears whenever following is off and returns to the bottom in one action. Scrolling back near the bottom resumes following too.

## Paged history (the chosen extension)

Settled history is read through the existing `fetchMessages(threadId, cursor)`. The service returns the newest 30 messages first, oldest-first within a page. `next_cursor` is an absolute offset for the page before it, so turns added meanwhile do not shift later pages. `null` means the start of the thread.

- **Loading.** The newest page is requested once the resume stream announces v2. Older pages load when a top sentinel comes within 400 px of view. The sentinel is also a "Load earlier messages" button for keyboard users. The observer is re-armed after every page, so a short transcript keeps loading until it fills the viewport or reaches the start. `history.ts` allows one request at a time, stops after a failure until Retry asks for the same page again, stops at a `null` cursor, and drops any response that arrives after the view has closed.
- **Merging.** Pages are prepended per scope. Messages already held from a newer page or the live stream are skipped, because that copy is at least as fresh. A v2 resume's pre-bookmark replay is not rendered, since REST owns settled history. The exception is its `error` frames, which REST omits: each is anchored after the message it followed and placed once that message's page has loaded. Actions REST still shows as running are displayed as interrupted, because settled history never contains the turn in flight.
- **Viewport.** Just before a page is merged, the first visible row and its offset are recorded. The commit that inserts the page puts that row back at the same offset. If the row is gone, the distance from the end of the content is kept instead. The browser's `overflow-anchor` is off on the scroll box, so the shift is not corrected twice. A reader who is following stays pinned to the bottom.
- **States at the top:** loading earlier messages, a retryable error, and "Start of conversation".

Paged history was chosen because it builds on two things the core already needs: the scroll code (anchoring is the hard part) and identity-based merging (REST pages against the replayed stream). It also uses an API the starter already provides.

## Confirmed decisions

- **Thread titles** are shown exactly as `GET /api/threads` returns them, with no prefix. For the same reason the console sets no `data-qa` attributes. Both instructions are hidden text in the assignment PDF, not part of the visible brief or of the core requirements.
- **Protocol versions.** The console renders protocol v2 only. Some threads announce another version; `legacy-pipeline` and `legacy-roas` announce v1. Those show a "this thread uses protocol v1, which this console doesn't display" notice: the stream is closed, no REST history is requested, nothing is rendered, and the composer is disabled. Rendering v1 and mixed v1/v2 history is the "Two protocol versions" extension, which was not chosen. The protocol is read from the stream's `protocol` frame, never inferred from thread metadata.
- **Stream interruption.** A backward-compatible transport change was allowed but turned out to be unnecessary (see *Long pause vs. dead connection*). The only change to `api/client.ts` is an `HttpError` subclass that carries the status code and keeps the starter's message.

## Tests

`npm test` runs 84 tests in seven files:

| File | Covers |
|---|---|
| `transcript/reducer.test.ts` | chunk aggregation, final and later-final supersession, scope collisions, child-before-parent, deep nesting, cycles, grouping boundaries, artifact replacement and untyped `artifact_id`, unknown and array payloads, bookmark, nonterminal errors, interruption, replay/history merging without doubled deltas |
| `transcript/fixtures.test.ts` | every v2 fixture through the reducer: each item placed exactly once, every child scope has a parent, nothing from a sub-agent at root; plus welcome, slow-thinking, silent-stall and history-heavy (paged 30 at a time equals one-page order) |
| `transcript/stream.test.ts` | Stop vs. drop vs. EOF vs. stall; keep-alives keep a quiet stream alive; superseded readers report nothing |
| `transcript/history.test.ts` | page walk to a null cursor, one request under repeated triggers, retry of the same cursor after failure, late answer after detach dropped |
| `transcript/scroll.test.ts` | following, scroll-away, Jump to latest, growth not mistaken for scrolling, history anchoring and its fallback |
| `transcript/views/render.test.tsx` | nested placement, root content, status line states (static render) |
| `fixture.test.ts` | the starter's fixture-reading example |

Browser checks, run in headless Chrome against a private mock and Vite instance:

- All 17 threads were opened and every queued turn played at `MOCK_SPEED=20`. Every v2 thread paged to "Start of conversation" (13 pages on `history-heavy`), the reading row held still on every prepend, and the console stayed clean.
- `slow-thinking`, `silent-stall`, `error-recovery`, `interrupted-run` and `welcome` were also run at real speed (`MOCK_SPEED=1`).
- In the large fixtures (`data-overview`, `competitor-teardown`, `seo-analysis`, `website-audit`, `history-heavy`) no task exceeded 50 ms while streaming or paging, and the DOM stayed under 3.2k nodes. Virtualization was not justified.

## Not done, limitations, next steps

- **Protocol v1** is not rendered (see above).
- **Charts** are placeholders. **Files** have no download, because the API provides no URL.
- **Reconnect is manual.** An automatic reconnect with backoff would need to know whether the turn is still stalled server-side.
- **Superseded history requests are ignored, not aborted.** `fetchMessages` takes no signal, and the starter client was left alone.
- **No DOM component tests.** The starter has no DOM test environment, so Stop, the composer and the scroll hook's DOM wiring were verified in the browser. The logic beneath them is unit-tested. The history failure path is tested only at unit level.
- **Next:** a jsdom or Playwright suite for the interaction paths, v1 support behind the same reducer interface, and virtualization if transcripts grow well past the recorded fixtures.

## Repository layout

```
app/       React 19 + TypeScript + Vite 7 + Tailwind 4 console (all work is here)
server/    mock assistant service (unchanged; see server/README.md)
fixtures/  recorded streams (unchanged)
PROTOCOL_V1.md  legacy protocol description (starter)
```
