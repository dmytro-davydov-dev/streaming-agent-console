import type { ArtifactRecord, Item, TranscriptState } from "./model";

import { ROOT } from "./model";

export type ActionItem = Extract<Item, { type: "action" }>;

export type Block =
  | { kind: "item"; key: string; item: Exclude<Item, ActionItem | { type: "artifact" }> }
  | { kind: "artifact"; key: string; artifactId: string; artifact: ArtifactRecord | null }
  | { kind: "group"; key: string; entries: GroupEntry[] };

/** A group holds its actions plus whatever arrived between them (reasoning, errors), in stream order. */
export type GroupEntry =
  | { kind: "action"; key: string; item: ActionItem; children: Block[] | null }
  | Exclude<Block, { kind: "group" }>;

/**
 * Builds the nested view of one scope. Consecutive actions form a group; assistant
 * text, an artifact reference, a user turn, or a question closes it. A child scope
 * renders inside the agent action that opened it — and nowhere else.
 */
export function selectBlocks(state: TranscriptState, scope: string = ROOT): Block[] {
  return buildScope(state, scope, new Set());
}

function buildScope(state: TranscriptState, scope: string, ancestors: Set<string>): Block[] {
  const blocks: Block[] = [];
  let group: Extract<Block, { kind: "group" }> | null = null;
  const path = new Set(ancestors).add(scope);

  for (const key of state.order[scope] ?? []) {
    const item = state.items[key];
    if (!item) {
      continue;
    }
    if (item.type === "action") {
      if (!group) {
        group = { entries: [], key: `group:${key}`, kind: "group" };
        blocks.push(group);
      }
      group.entries.push({ children: childrenOf(state, item, path), item, key, kind: "action" });
      continue;
    }
    const block: Exclude<Block, { kind: "group" }> =
      item.type === "artifact"
        ? { artifact: state.artifacts[item.artifactId] ?? null, artifactId: item.artifactId, key, kind: "artifact" }
        : { item, key, kind: "item" };
    if (group && !closesGroup(item)) {
      group.entries.push(block);
    } else {
      group = null;
      blocks.push(block);
    }
  }
  return blocks;
}

function closesGroup(item: Item): boolean {
  return (
    item.type === "assistant" ||
    item.type === "artifact" ||
    item.type === "user" ||
    item.type === "question" ||
    item.type === "turn-end"
  );
}

/** null when the action opens no scope (or one it does not own, or one that would loop back on itself). */
function childrenOf(state: TranscriptState, item: ActionItem, path: Set<string>): Block[] | null {
  const child = item.action.opensScope;
  if (child === null || state.scopeParent[child] !== item.key || path.has(child)) {
    return null;
  }
  return buildScope(state, child, path);
}
