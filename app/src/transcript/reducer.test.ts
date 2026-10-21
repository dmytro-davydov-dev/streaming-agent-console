import { describe, expect, it } from "vitest";

import type { Item } from "./model";

import { ROOT } from "./model";
import { initialState, messageKey } from "./reducer";
import { selectBlocks } from "./selectors";
import { frame, frames, outline, playTurn, run } from "./testing";

const user = (id: string, content = "hi") => ({ content, id, timestamp: "2026-08-01T00:00:00Z", type: "user" });
const assistant = (id: string, content: string) => ({ content, id, type: "assistant" });
const thinking = (id: string, content = "…") => ({ content, id, type: "thinking" });
const action = (id: string, extra: Record<string, unknown> = {}) => ({
  has_succeeded: true,
  icon: "tool",
  id,
  kind: "tool",
  title: id,
  type: "action",
  ...extra,
});

function item(state: ReturnType<typeof initialState>, id: string, scope = ROOT): Item | undefined {
  return state.items[messageKey(2, scope, id)];
}

function content(state: ReturnType<typeof initialState>, id: string, scope = ROOT): string | undefined {
  const found = item(state, id, scope);
  return found && "content" in found ? found.content : undefined;
}

describe("streaming and supersession", () => {
  it("accumulates chunks for one id into one message, then lets each final replace it", () => {
    let state = playTurn(initialState(), [
      frame("streaming", assistant("a1", "Hel")),
      frame("streaming", assistant("a1", "lo, wor")),
      frame("streaming", assistant("a1", "ld")),
    ], "eof");
    expect(content(state, "a1")).toBe("Hello, world");
    expect(state.order[ROOT].filter((key) => key === messageKey(2, ROOT, "a1"))).toHaveLength(1);

    state = run(state, ...frames(frame("final", assistant("a1", "Final text"))));
    expect(content(state, "a1")).toBe("Final text");
    state = run(state, ...frames(frame("final", assistant("a1", "Corrected"))));
    expect(content(state, "a1")).toBe("Corrected");
  });

  it("keeps a message at its first-seen position when it is updated", () => {
    const state = playTurn(initialState(), [
      frame("final", action("act-1", { has_succeeded: null, title: "Calling researcher" })),
      frame("final", assistant("a1", "text")),
      frame("final", action("act-1", { title: "Called researcher" })),
    ]);
    expect(outline(selectBlocks(state))).toEqual([{ group: ["action act-1"] }, "assistant a1", "turn-end completed"]);
    const updated = item(state, "act-1");
    expect(updated?.type === "action" && updated.action.title).toBe("Called researcher");
  });

  it("does not double a message when a later stream replays its deltas from the start", () => {
    const chunks = [frame("streaming", assistant("a1", "one ")), frame("streaming", assistant("a1", "two"))];
    let state = playTurn(initialState(), chunks, "dropped");
    // Reconnecting replays the in-flight turn's emitted frames from its first delta.
    state = run(state, { mode: "resume", type: "stream-open" }, ...frames(frame("final", { type: "bookmark" }), ...chunks));
    expect(content(state, "a1")).toBe("one two");
  });

  it("processes array payloads in order", () => {
    const state = playTurn(initialState(), [frame("final", [thinking("t1"), assistant("a1", "x")])]);
    expect(outline(selectBlocks(state))).toEqual(["thinking t1", "assistant a1", "turn-end completed"]);
  });
});

describe("scopes", () => {
  it("reduces the assignment's example turn to its nested shape", () => {
    const state = playTurn(initialState(), [
      frame("final", user("u1", "How did Q3 do?")),
      frame("final", thinking("t1")),
      frame("final", action("act-spend", { artifacts: [{ columns: { a: [1] }, id: "art-trend", type: "table" }] })),
      frame("final", action("act-bench")),
      frame("final|aud", thinking("s-t1")),
      frame("final|aud", action("s-act")),
      frame("final", action("act-agent", { kind: "agent", scope_id: "aud" })),
      frame("final", { artifact_id: "art-trend", type: "artifact" }),
      frame("streaming", assistant("a1", "Blended ROAS ")),
      frame("streaming", assistant("a1", "of 3.1")),
      frame("final", assistant("a1", "Blended ROAS of 3.1 across three channels...")),
    ]);

    expect(outline(selectBlocks(state))).toEqual([
      "user u1",
      "thinking t1",
      {
        group: [
          "action act-spend",
          "action act-bench",
          { "action act-agent": ["thinking s-t1", { group: ["action s-act"] }] },
        ],
      },
      "artifact art-trend",
      "assistant a1",
      "turn-end completed",
    ]);
  });

  it("does not confuse the same message id in different scopes", () => {
    const state = playTurn(initialState(), [
      frame("final", assistant("m1", "root")),
      frame("final|s1", assistant("m1", "child")),
    ]);
    expect(content(state, "m1")).toBe("root");
    expect(content(state, "m1", "s1")).toBe("child");
  });

  it("nests at arbitrary depth, children arriving before every parent", () => {
    const state = playTurn(initialState(), [
      frame("final|c", assistant("deep", "deepest")),
      frame("final|b", action("open-c", { kind: "agent", scope_id: "c" })),
      frame("final|a", action("open-b", { kind: "agent", scope_id: "b" })),
      frame("final", action("open-a", { kind: "agent", scope_id: "a" })),
    ]);
    expect(outline(selectBlocks(state))).toEqual([
      { group: [{ "action open-a": [{ group: [{ "action open-b": [{ group: [{ "action open-c": ["assistant deep"] }] }] }] }] }] },
      "turn-end completed",
    ]);
  });

  it("holds an orphan scope without placing it in the main transcript", () => {
    const state = playTurn(initialState(), [frame("final|nobody", thinking("lost")), frame("final", assistant("a1", "x"))]);
    expect(outline(selectBlocks(state))).toEqual(["assistant a1", "turn-end completed"]);
    expect(state.order.nobody).toHaveLength(1);
  });

  it("survives scopes that open each other", () => {
    const state = playTurn(initialState(), [
      frame("final", action("open-a", { kind: "agent", scope_id: "a" })),
      frame("final|a", action("open-b", { kind: "agent", scope_id: "b" })),
      frame("final|b", action("open-a-again", { kind: "agent", scope_id: "a" })),
      frame("final|a", action("open-a-self", { kind: "agent", scope_id: "a" })),
    ]);
    expect(outline(selectBlocks(state))).toEqual([
      { group: [{ "action open-a": [{ group: [{ "action open-b": [{ group: ["action open-a-again"] }] }, "action open-a-self"] }] }] },
      "turn-end completed",
    ]);
  });

  it("terminates on a scope cycle that never reaches the root", () => {
    const state = playTurn(initialState(), [
      frame("final|b", action("x-opens-a", { kind: "agent", scope_id: "a" })),
      frame("final|a", action("y-opens-b", { kind: "agent", scope_id: "b" })),
    ]);
    expect(outline(selectBlocks(state))).toEqual(["turn-end completed"]);
    expect(outline(selectBlocks(state, "a"))).toEqual([
      { group: [{ "action y-opens-b": [{ group: ["action x-opens-a"] }] }] },
    ]);
  });
});

describe("action groups", () => {
  it("keeps reasoning between actions inside the group and closes on text or artifact", () => {
    const state = playTurn(initialState(), [
      frame("final", action("x1")),
      frame("final", thinking("t-mid")),
      frame("final", action("x2")),
      frame("final", assistant("a1", "text")),
      frame("final", action("x3")),
      frame("final", { artifact_id: "nope", type: "artifact" }),
      frame("final", action("x4")),
    ]);
    expect(outline(selectBlocks(state))).toEqual([
      { group: ["action x1", "thinking t-mid", "action x2"] },
      "assistant a1",
      { group: ["action x3"] },
      "artifact nope (unresolved)",
      { group: ["action x4"] },
      "turn-end completed",
    ]);
  });

  it("does not let child-scope activity close the parent's group", () => {
    const state = playTurn(initialState(), [
      frame("final", action("agent", { kind: "agent", scope_id: "s" })),
      frame("final|s", assistant("child-text", "inside")),
      frame("final", action("after")),
    ]);
    expect(outline(selectBlocks(state))).toEqual([
      { group: [{ "action agent": ["assistant child-text"] }, "action after"] },
      "turn-end completed",
    ]);
  });
});

describe("artifacts", () => {
  it("resolves references to the latest delivery", () => {
    const state = playTurn(initialState(), [
      frame("final", action("x1", { artifacts: [{ id: "t", type: "file", file_name: "v1.csv", file_type: "text/csv", file_size: 1 }] })),
      frame("final", { artifact_id: "t", type: "artifact" }),
      frame("final", action("x2", { artifacts: [{ id: "t", type: "file", file_name: "v2.csv", file_type: "text/csv", file_size: 2 }] })),
    ]);
    const ref = selectBlocks(state).find((block) => block.kind === "artifact");
    expect(ref?.kind === "artifact" && ref.artifact?.type === "file" && ref.artifact.fileName).toBe("v2.csv");
  });

  it("reads results[].artifact_id whatever its type says", () => {
    const state = playTurn(initialState(), [
      frame("final", action("x1", { results: [{ artifact_id: "f1" }, { artifact_id: "f2", type: "text" }, { title: "plain" }] })),
    ]);
    const found = item(state, "x1");
    expect(found?.type === "action" && found.action.results.map((result) => result.artifactId)).toEqual(["f1", "f2", null]);
  });

  it("keeps an unknown artifact type as a local placeholder", () => {
    const state = playTurn(initialState(), [frame("final", action("x1", { artifacts: [{ id: "geo", type: "geo_heatmap" }] }))]);
    expect(state.artifacts.geo).toEqual({ id: "geo", type: "unsupported", wireType: "geo_heatmap" });
  });
});

describe("unknown and malformed content", () => {
  it("isolates unknown types, malformed JSON and unknown channels", () => {
    const state = playTurn(initialState(), [
      frame("final", assistant("a1", "before")),
      frame("final", { id: "x1", type: "signal_check" }),
      frame("final", "{not json"),
      frame("telemetry", { anything: true }),
      frame("final", { type: "assistant" }),
      frame("final", assistant("a2", "after")),
    ]);
    expect(outline(selectBlocks(state))).toEqual([
      "assistant a1",
      "unsupported signal_check",
      "unsupported assistant",
      "assistant a2",
      "turn-end completed",
    ]);
  });

  it("ignores keep-alive dispatches and metadata", () => {
    const state = playTurn(initialState(), [frame("", ""), frame("final", { type: "metadata" }), frame("", "")]);
    expect(outline(selectBlocks(state))).toEqual(["turn-end completed"]);
  });
});

describe("turn lifecycle", () => {
  it("treats an error frame as content and lets the turn complete after it", () => {
    const state = playTurn(initialState(), [
      frame("error", { detail: "timeout", status: 502, title: "Provider down" }),
      frame("final", assistant("a1", "carrying on")),
    ]);
    expect(state.phase).toBe("completed");
    expect(outline(selectBlocks(state))).toEqual(["error Provider down", "assistant a1", "turn-end completed"]);
  });

  it("fails a turn whose stream ends on an error, interrupting the action left running", () => {
    const state = playTurn(
      initialState(),
      [frame("final", action("job", { has_succeeded: null })), frame("error", { status: 500, title: "Crashed" })],
      "eof",
    );
    expect(state.phase).toBe("failed");
    expect(item(state, "job")).toMatchObject({ interrupted: true });
  });

  it("calls an unexpected end interrupted, never complete, and never fails the running action", () => {
    for (const end of ["eof", "dropped", "stalled"] as const) {
      const state = playTurn(initialState(), [frame("final", action("job", { has_succeeded: null }))], end);
      expect(state.phase).toBe("interrupted");
      expect(state.endReason).toBe(end);
      expect(item(state, "job")).toMatchObject({ action: { hasSucceeded: null }, interrupted: true });
    }
  });

  it("interrupts, not fails, an action still running when the user stops", () => {
    const state = playTurn(initialState(), [frame("final", action("job", { has_succeeded: null }))], "stopped");
    expect(state.phase).toBe("stopped");
    expect(item(state, "job")).toMatchObject({ action: { hasSucceeded: null }, interrupted: true });
  });

  it("keeps everything received when the user stops", () => {
    let state = run(
      initialState(),
      { text: "go", type: "local-user" },
      { mode: "turn", type: "stream-open" },
      ...frames(frame("streaming", assistant("a1", "partial "))),
    );
    expect(state.phase).toBe("streaming");
    state = run(state, { reason: "stopped", type: "stream-end" });
    expect(state.phase).toBe("stopped");
    expect(content(state, "a1")).toBe("partial ");
    expect(outline(selectBlocks(state))).toEqual(['user ["local",0]', "assistant a1", "turn-end stopped"]);
  });

  it("ignores a transport end that follows the protocol's own end", () => {
    let state = playTurn(initialState(), [frame("final", assistant("a1", "x"))]);
    state = run(state, { reason: "dropped", type: "stream-end" });
    expect(state.phase).toBe("completed");
  });

  it("settles a resume of an idle thread without inventing a turn", () => {
    const state = run(
      initialState(),
      { mode: "resume", type: "stream-open" },
      ...frames(frame("protocol", { version: 2 }), frame("final", user("u1")), frame("final", { type: "bookmark" }), frame("complete", {})),
    );
    expect(state.phase).toBe("idle");
    expect(outline(selectBlocks(state))).toEqual([]);
  });
});

describe("history and replay", () => {
  it("prepends older pages, routes in_scope, and skips what is already held", () => {
    let state = run(initialState(), {
      exhausted: false,
      messages: [user("u2"), assistant("a2", "newer")],
      pageId: "2",
      type: "history-page",
    });
    state = run(state, {
      exhausted: true,
      messages: [
        user("u1"),
        { ...thinking("st"), in_scope: "s1" },
        action("agent", { kind: "agent", scope_id: "s1" }),
        assistant("a1", "older"),
        user("u2"),
      ],
      pageId: "1",
      type: "history-page",
    });
    expect(outline(selectBlocks(state))).toEqual([
      "user u1",
      { group: [{ "action agent": ["thinking st"] }] },
      "assistant a1",
      "user u2",
      "assistant a2",
    ]);
  });

  it("lets a later copy in the same page win, but never over what the live stream delivered", () => {
    const table = (cells: number[]) => ({ columns: { n: cells }, id: "tbl", type: "table" });
    let state = playTurn(initialState(), [frame("final", action("live", { artifacts: [table([9])] }))]);
    state = run(state, {
      exhausted: true,
      messages: [
        action("job", { has_succeeded: null, title: "Running", artifacts: [table([1])] }),
        action("job", { has_succeeded: false, title: "Failed", artifacts: [table([2])] }),
      ],
      pageId: "0",
      type: "history-page",
    });
    expect(item(state, "job")).toMatchObject({ action: { hasSucceeded: false, title: "Failed" }, interrupted: false });
    expect(state.artifacts.tbl).toMatchObject({ columns: { n: [9] } });
    expect(outline(selectBlocks(state))[0]).toEqual({ group: ["action job", "action live"] });
  });

  it("marks an action history left running as interrupted", () => {
    const state = run(initialState(), {
      exhausted: true,
      messages: [action("job", { has_succeeded: null })],
      pageId: "0",
      type: "history-page",
    });
    expect(item(state, "job")).toMatchObject({ interrupted: true });
  });

  it("leaves pre-bookmark replay to REST, but places replayed errors after the message they followed", () => {
    let state = run(
      initialState(),
      { mode: "resume", type: "stream-open" },
      ...frames(
        frame("protocol", { version: 2 }),
        frame("final", user("u1")),
        frame("final", action("bench", { has_succeeded: false })),
        frame("error", { title: "Provider down" }),
        frame("final", assistant("a1", "anyway")),
        frame("final", { type: "bookmark" }),
        frame("streaming", assistant("live", "now")),
      ),
    );
    expect(outline(selectBlocks(state))).toEqual(["assistant live"]);
    expect(state.phase).toBe("streaming");

    state = run(state, {
      exhausted: true,
      messages: [user("u1"), action("bench", { has_succeeded: false }), assistant("a1", "anyway")],
      pageId: "0",
      type: "history-page",
    });
    expect(outline(selectBlocks(state))).toEqual([
      "user u1",
      { group: ["action bench", "error Provider down"] },
      "assistant a1",
      "assistant live",
    ]);
  });

  it("keeps live content when a REST page overlaps it", () => {
    let state = run(
      initialState(),
      { mode: "resume", type: "stream-open" },
      ...frames(frame("final", { type: "bookmark" }), frame("final", assistant("a9", "live final"))),
    );
    state = run(state, { exhausted: true, messages: [user("u9"), assistant("a9", "settled")], pageId: "0", type: "history-page" });
    expect(content(state, "a9")).toBe("live final");
    expect(outline(selectBlocks(state))).toEqual(["user u9", "assistant a9"]);
  });
});

describe("protocol v1", () => {
  it("maps legacy frames onto the same transcript, reducing its replay as history", () => {
    const state = run(
      initialState(),
      { mode: "resume", type: "stream-open" },
      ...frames(
        frame("protocol", { version: 1 }),
        frame("message", { at: "2026-03-11T10:05:00Z", body: "hi", kind: "user", seq: 1 }),
        frame("message", { kind: "tool", name: "Check", seq: 2, status: "running" }),
        frame("message", { attachments: [{ id: "c", type: "chart", data: [], layout: {} }], kind: "tool", name: "Check", seq: 2, status: "ok" }),
        frame("message", { append: "Hel", kind: "bot", seq: 3 }),
        frame("message", { append: "lo", kind: "bot", seq: 3 }),
        frame("message", { done: true, kind: "bot", seq: 3 }),
        frame("done", {}),
      ),
    );
    expect(state.historySource).toBe("replay");
    expect(outline(selectBlocks(state))).toEqual(["user 1", { group: ["action 2"] }, "assistant 3", "turn-end completed"]);
    expect(state.items[messageKey(1, ROOT, "3")]).toMatchObject({ content: "Hello" });
    expect(state.artifacts.c?.type).toBe("chart");
  });

  it("fails a v1 turn on its fail frame", () => {
    const state = run(
      initialState(),
      { mode: "turn", type: "stream-open" },
      ...frames(frame("protocol", { version: 1 }), frame("fail", { message: "boom" })),
    );
    expect(state.phase).toBe("failed");
  });
});
