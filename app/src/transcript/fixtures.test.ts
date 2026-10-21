import { readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { Block } from "./selectors";

import { ROOT } from "./model";
import { messageKey } from "./reducer";
import { selectBlocks } from "./selectors";
import { outline, replayAll } from "./testing";

const FIXTURES = new URL("../../../fixtures/", import.meta.url).pathname;

function visibleIds(blocks: Block[]): string[] {
  const ids: string[] = [];
  for (const block of blocks) {
    if (block.kind === "group") {
      for (const entry of block.entries) {
        if (entry.kind === "action") {
          ids.push(entry.item.key);
          ids.push(...visibleIds(entry.children ?? []));
        } else {
          ids.push(...visibleIds([entry]));
        }
      }
    } else {
      ids.push(block.key);
    }
  }
  return ids;
}

describe("recorded fixtures", () => {
  const names = readdirSync(FIXTURES).filter((name) => name.endsWith(".sse") && !name.startsWith("legacy-"));

  it.each(names)("%s reduces with every scope placed exactly once", (name) => {
    const state = replayAll(name);
    const shown = visibleIds(selectBlocks(state));
    expect(new Set(shown).size).toBe(shown.length);
    for (const [scope, parent] of Object.entries(state.scopeParent)) {
      expect(state.items[parent], `${name}: ${scope}`).toBeDefined();
    }
    // Nothing from a sub-agent scope surfaces in the main transcript.
    for (const key of state.order[ROOT] ?? []) {
      expect(state.items[key]?.scope).toBe(ROOT);
    }
  });

  it("campaign-review nests the audience specialist and renders its artifact reference", () => {
    const state = replayAll("campaign-review.sse");
    const blocks = outline(selectBlocks(state));
    expect(blocks).toContainEqual({
      group: ["action act-spend", { "action act-audience": ["thinking s1-t1", { group: ["action s1-act"] }] }],
    });
    expect(blocks).toContain("artifact art-trend");
    expect(blocks).toContain("question q-october");
  });

  it("markdown-torture ends with the final, not the accumulated deltas", () => {
    const state = replayAll("markdown-torture.sse");
    const message = state.items[messageKey(2, ROOT, "a1")];
    expect(message && "content" in message && message.content).toMatch(/^Here's the audit, tightened up:/);
  });

  it("forward-compat degrades unknown content locally", () => {
    const blocks = outline(selectBlocks(replayAll("forward-compat.sse")));
    expect(blocks).toEqual([
      "user u1",
      { group: ["action act-scan"] },
      "assistant a1",
      "unsupported signal_check",
      "artifact art-sessions-detail (unresolved)",
      "assistant a2",
      "turn-end completed",
    ]);
  });

  it("error-recovery continues past the first error and fails on the second", () => {
    const state = replayAll("error-recovery.sse");
    expect(state.phase).toBe("failed");
    expect(state.items[messageKey(2, ROOT, "act-recompute")]).toMatchObject({ interrupted: true });
    expect(outline(selectBlocks(state)).filter((entry) => typeof entry === "string" && entry.startsWith("turn-end"))).toEqual([
      "turn-end completed",
      "turn-end failed",
    ]);
  });

  it("interrupted-run leaves the running action interrupted, not failed", () => {
    const state = replayAll("interrupted-run.sse");
    expect(state.phase).toBe("interrupted");
    const attr = state.items[messageKey(2, ROOT, "act-attr")];
    expect(attr).toMatchObject({ interrupted: true });
    expect(attr?.type === "action" && attr.action.hasSucceeded).toBeNull();
  });

  it("website-audit history keeps the later final of an action delivered twice in one page", () => {
    const state = replayAll("website-audit.sse");
    expect(state.items[messageKey(2, ROOT, "act6")]).toMatchObject({
      action: { hasSucceeded: false, title: "Loaded data" },
      interrupted: false,
    });
  });

  it("homepage-gap keeps the latest delivery of a redelivered table", () => {
    const state = replayAll("homepage-gap.sse");
    expect(state.artifacts["table-2m3"]?.type).toBe("table");
  });
});
