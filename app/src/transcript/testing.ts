import { readFileSync } from "node:fs";

import type { StreamFrame } from "../api/types";
import type { Item, StreamEndReason, TranscriptState } from "./model";
import type { TranscriptAction } from "./reducer";
import type { Block, GroupEntry } from "./selectors";

import { decodeFrame } from "./decode";
import { initialState, reduce } from "./reducer";

const FIXTURES = new URL("../../../fixtures/", import.meta.url).pathname;

export type FixtureTurn = { frames: StreamFrame[]; killed: boolean };

/**
 * A fixture split the way the service splits it: settled history, then one
 * frame list per queued turn. A turn's frames stop at `: kill` — the client
 * never receives what the service plays after dropping the socket.
 */
export function loadFixture(name: string): { history: StreamFrame[]; turns: FixtureTurn[] } {
  const history: StreamFrame[] = [];
  const turns: FixtureTurn[] = [];
  let current: FixtureTurn | null = null;
  let event = "";
  for (const line of readFileSync(FIXTURES + name, "utf8").split("\n")) {
    if (line.startsWith(": turn")) {
      current = { frames: [], killed: false };
      turns.push(current);
    } else if (line.startsWith(": kill") && current) {
      current.killed = true;
    } else if (line.startsWith("event: ")) {
      event = line.slice(7);
    } else if (line.startsWith("data: ") && !current?.killed) {
      (current?.frames ?? history).push({ data: line.slice(6), event });
    }
  }
  return { history, turns };
}

/** What `GET /messages` returns for these frames: settled payloads, scope carried as `in_scope`. */
export function restMessages(frames: StreamFrame[]): unknown[] {
  const messages: unknown[] = [];
  for (const frame of frames) {
    const [channel, scope] = frame.event.split("|", 2);
    if (channel !== "final") {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(frame.data);
    } catch {
      continue;
    }
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      messages.push(scope ? { ...(message as object), in_scope: scope } : message);
    }
  }
  return messages;
}

export function frame(event: string, data: unknown): StreamFrame {
  return { data: typeof data === "string" ? data : JSON.stringify(data), event };
}

export function run(state: TranscriptState, ...actions: TranscriptAction[]): TranscriptState {
  return actions.reduce(reduce, state);
}

export function frames(...list: StreamFrame[]): TranscriptAction[] {
  return list.map((entry) => ({ frame: decodeFrame(entry), type: "frame" }));
}

/** Opens a live turn, feeds the frames, and ends the stream the way the transport would. */
export function playTurn(
  state: TranscriptState,
  list: StreamFrame[],
  end: "complete" | StreamEndReason = "complete",
): TranscriptState {
  const body = frames(frame("protocol", { version: 2 }), ...list);
  const tail: TranscriptAction[] =
    end === "complete" ? frames(frame("complete", {})) : [{ reason: end, type: "stream-end" }];
  return run(state, { mode: "turn", type: "stream-open" }, ...body, ...tail);
}

export function withHistory(frames: StreamFrame[]): TranscriptState {
  return run(initialState(), { exhausted: true, messages: restMessages(frames), pageId: "0", type: "history-page" });
}

/** A compact, readable shape of the rendered tree, for asserting structure without snapshotting payloads. */
export type Outline = string | { [label: string]: Outline[] };

export function outline(blocks: Block[]): Outline[] {
  return blocks.map((block): Outline => {
    switch (block.kind) {
      case "artifact":
        return `artifact ${block.artifactId}${block.artifact ? "" : " (unresolved)"}`;
      case "group":
        return { group: block.entries.map(entryOutline) };
      case "item":
        return itemLabel(block.item);
    }
  });
}

function entryOutline(entry: GroupEntry): Outline {
  if (entry.kind !== "action") {
    return outline([entry])[0];
  }
  const label = `action ${entry.item.action.id}`;
  return entry.children ? { [label]: outline(entry.children) } : label;
}

function itemLabel(item: Item): string {
  switch (item.type) {
    case "user":
    case "assistant":
    case "thinking":
    case "question":
      return `${item.type} ${item.id}`;
    case "error":
      return `error ${item.problem.title}`;
    case "unsupported":
      return `unsupported ${item.wireType}`;
    case "turn-end":
      return `turn-end ${item.outcome}`;
    default:
      return item.type;
  }
}

/** History, then every queued turn played to the end the client would see. */
export function replayAll(name: string): TranscriptState {
  const { history, turns } = loadFixture(name);
  let state = withHistory(history);
  for (const turn of turns) {
    const completes = turn.frames.some((frame) => frame.event === "complete");
    // The service completes a turn itself unless it ends on an error (or carries its own complete).
    const endsOnError = turn.frames.at(-1)?.event.startsWith("error") ?? false;
    const end = turn.killed ? "dropped" : completes || !endsOnError ? "complete" : "eof";
    state = playTurn(state, turn.frames.filter((frame) => frame.event !== "complete"), end);
  }
  return state;
}
