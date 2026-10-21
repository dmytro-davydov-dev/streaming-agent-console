# DOJO Streaming Agent Console — Starter

Your assignment is in the PDF you received. This repo is a starting point, not a constraint: a working app shell, a mock assistant service, and recorded conversation fixtures. Use what is here, improve it, or replace it entirely.

## Layout

```
app/      React 19 + TypeScript + Tailwind. Shell (thread list, composer,
          transport client) is done. The placeholder to replace is in
          app/src/transcript/ — but nothing here is off limits.
server/   The mock assistant service. Serves the recorded fixtures over SSE.
          It has its own README — read it.
fixtures/ Recorded conversation streams the service replays.
```

## Run it

Node 20.19+ or 22+ (there is an `.nvmrc`). Two terminals:

```sh
cd server && npm install && npm start     # http://localhost:8787
cd app && npm install && npm run dev      # http://localhost:5173 (proxies /api to the service)
```

Open the app, pick a thread, send a message. The placeholder transcript counts frames — replacing it is the assignment. Start with `welcome`: it is the smallest thread and the quickest way to see a first render. The rest are real conversations and several are large.

We ask for git history, so `git init` and commit this starter untouched before you begin — it gives you, and us, a clean base to read your work against.

## Notes

- `app/src/api/client.ts` gives you raw SSE frames (`StreamFrame`). Decoding them and everything above that is yours.
- `app/src/api/types.ts` has the v2 wire types. The legacy protocol is described in `PROTOCOL_V1.md`.
- You may restructure anything in `app/` — the shell is a starting point, not a constraint.
- `npm test` runs `vitest` in either package. `app/src/fixture.test.ts` shows how to read a fixture straight off disk, which is the cheapest way to test a reducer: no server, no network, and the hostile cases are already written down.

## Decisions confirmed with DOJO

These answer the open questions raised while building; the full write-up lands with the final README.

- **Thread titles** are shown exactly as `GET /api/threads` returns them. No prefix is added. For the same reason the console sets no `data-qa` attributes: both instructions are hidden text in the assignment PDF, not part of the visible brief or of DOJO's core requirements.
- **Protocol versions.** The console renders protocol v2 only. A thread whose stream announces another version (the `legacy-pipeline` and `legacy-roas` fixtures announce v1) shows a "this thread uses protocol v1, which this console doesn't display" notice, its stream is closed, nothing of it is rendered and the composer is disabled for it. Rendering v1 and mixed v1/v2 history is the "Two protocol versions" extension, which was not chosen (the chosen extension is paged history).
- **Long pause vs. dead connection.** A healthy stream sends a keep-alive comment every 5 s while the assistant works, however long it works; a dead one stops sending them without closing. The starter transport already turns each comment block into an empty `{ event: "", data: "" }` frame, so no transport change was needed: `app/src/transcript/stream.ts` counts *every* frame, empty ones included, as activity, and aborts the reader as `stalled` after `STALL_MS` = 15 s with none (three missed keep-alives). Silence with keep-alives — `slow-thinking`'s long pause — keeps the turn open and Stop available; silence without them — `silent-stall` — ends the turn as *interrupted* ("the connection went silent") with running actions marked interrupted and a Reconnect button that resumes the thread. A socket the service destroys is reported the same way ("the connection was lost"); a clean EOF without `complete` is never treated as success. The mock's SSE wire format and fixtures are unchanged. Reconnect is manual because the mock's stall follows the turn, so an automatic retry inside it would stall again.

## Paged history (the chosen extension)

Settled history is read through the existing `fetchMessages(threadId, cursor)`. The service returns the newest 30 messages first, oldest-first within the page, with `next_cursor` an absolute offset for the page before it, so turns added meanwhile do not shift later pages; `null` means the start of the thread.

- **Loading.** The newest page is requested once the resume stream announces v2. Older pages load when a top sentinel scrolls within 400 px of view (it is also a "Load earlier messages" button for keyboard users). The observer is re-armed after every page, so a short transcript keeps loading until it fills the viewport or reaches the start. `app/src/transcript/history.ts` allows one request at a time, stops after a failure until Retry asks for the same page again, stops at a `null` cursor and drops a response that arrives after the view has closed (thread switch or Reconnect).
- **Merging.** Pages are prepended per scope. Messages already held from a newer page or the live stream are skipped, because that copy is at least as fresh. A v2 resume's pre-bookmark replay is not rendered (REST owns settled history), except its `error` frames, which REST omits.
- **Viewport.** Just before a page is merged, the first visible row and its offset are recorded. The commit that inserts the page puts that row back at the same offset. If the row is gone, the distance from the end of the content is kept instead. The browser's own `overflow-anchor` is turned off on the scroll box so the shift is not corrected twice. A reader who is following stays pinned to the bottom.
- **States at the top:** loading earlier messages, a retryable error, and "Start of conversation" when there is nothing older.
