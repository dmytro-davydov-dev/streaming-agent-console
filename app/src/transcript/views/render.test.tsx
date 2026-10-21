import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { StreamEndReason, TranscriptState } from "../model";

import { initialState } from "../reducer";
import { selectBlocks } from "../selectors";
import { frame, frames, playTurn, replayAll, run } from "../testing";
import { StatusLine } from "../Transcript";
import { BlockList, TranscriptContext } from "./Blocks";

function render(state: TranscriptState, live = false): string {
  return renderToStaticMarkup(
    <TranscriptContext value={{ artifacts: state.artifacts, live }}>
      <BlockList blocks={selectBlocks(state)} />
    </TranscriptContext>,
  );
}

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("transcript rendering", () => {
  it("renders a sub-agent's work inside the action that delegated to it", () => {
    // A sub-agent mid-run: its scope arrives first, the delegating action is still running.
    const state = run(
      initialState(),
      { mode: "turn", type: "stream-open" },
      { text: "How did Q3 do?", type: "local-user" },
      ...frames(
        frame("protocol", { version: 2 }),
        frame("final", { content: "Looking.", id: "t1", type: "thinking" }),
        frame("final|aud", { content: "Overlap first.", id: "s-t1", type: "thinking" }),
        frame("final|aud", { has_succeeded: true, icon: "", id: "s-act", title: "Compute overlap", type: "action" }),
        frame("streaming", { icon: "", id: "act-agent", kind: "agent", scope_id: "aud", title: "Audience specialist", type: "action" }),
      ),
    );
    const html = render(state, true);
    const agent = html.indexOf("Audience specialist");
    expect(html.indexOf("How did Q3 do?")).toBeLessThan(agent);
    // The child scope arrived first but renders after — inside — its parent action.
    expect(html.indexOf("Overlap first.")).toBeGreaterThan(agent);
    expect(html.indexOf("Compute overlap")).toBeGreaterThan(agent);
    expect(html).toContain('role="group"');
  });

  it("renders a recorded thread without losing any root message", () => {
    const state = replayAll("campaign-review.sse");
    const html = render(state);
    const escape = (text: string) => renderToStaticMarkup(<>{text}</>);
    const root = (state.order[""] ?? []).map((key) => state.items[key]);
    const shown = root.flatMap((item) =>
      item?.type === "user" ? [item.content] : item?.type === "action" ? [item.action.title] : [],
    );
    expect(shown.length).toBeGreaterThan(3);
    for (const text of shown) {
      expect(html).toContain(escape(text));
    }
  });

  it("pads uneven table columns and degrades unknown artifacts in place", () => {
    const state = run(
      initialState(),
      { mode: "turn", type: "stream-open" },
      ...frames(
        frame("protocol", { version: 2 }),
        frame("final", {
          artifacts: [
            { columns: { channel: ["LinkedIn", "Google", "Meta"], roas: [3.1, 2.4] }, id: "tbl", type: "table" },
            { id: "map", type: "heatmap" },
          ],
          has_succeeded: true,
          icon: "",
          id: "act",
          title: "Build table",
          type: "action",
        }),
        frame("final", { artifact_id: "tbl", type: "artifact" }),
        frame("final", { artifact_id: "map", type: "artifact" }),
        frame("final", { artifact_id: "missing", type: "artifact" }),
      ),
    );
    const html = render(state);
    expect(count(html, "<tr")).toBe(4);
    expect(html).toContain("<td");
    expect(html).toMatch(/Meta<\/td><td[^>]*><\/td>/);
    expect(html).toContain("Unsupported artifact type <code>heatmap</code>");
    expect(html).toContain("<code>missing</code> was referenced but never delivered");
  });
});

describe("status line", () => {
  const status = (state: TranscriptState, extra: Partial<Parameters<typeof StatusLine>[0]> = {}) =>
    renderToStaticMarkup(
      <StatusLine
        blocksShown
        cancelFailed={false}
        connectError={null}
        history={{ cursor: null, status: "loaded" }}
        onReconnect={() => {}}
        state={state}
        {...extra}
      />,
    );
  const turn = (end: "complete" | StreamEndReason) => playTurn(initialState(), [frame("streaming", { content: "x", id: "a1", type: "assistant" })], end);

  it("tells streaming, stopped, completed, stalled and dropped apart", () => {
    const live = run(initialState(), { mode: "turn", type: "stream-open" }, ...frames(frame("streaming", { content: "x", id: "a1", type: "assistant" })));
    expect(status(live)).toContain("Assistant is working");
    expect(status(turn("complete"))).toBe("");
    expect(status(turn("stopped"))).toBe("");
    expect(status(turn("stalled"))).toContain("went silent");
    expect(status(turn("dropped"))).toContain("connection was lost");
    expect(status(turn("dropped"))).toContain("Reconnect");
  });

  it("says when a stop could not be confirmed, or a turn is already running", () => {
    expect(status(turn("stopped"), { cancelFailed: true })).toContain("may still be running");
    expect(status(initialState(), { connectError: { status: 409 } })).toContain("already running");
    expect(status(initialState(), { connectError: { status: null } })).toContain("reach the assistant");
  });
});
