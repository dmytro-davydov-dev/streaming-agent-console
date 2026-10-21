import type { DecodedFrame } from "./decode";
import type {
  ActionData,
  EndReason,
  Item,
  StreamEndReason,
  StreamMode,
  TranscriptState,
  TurnOutcome,
  WireMessage,
} from "./model";

import { decodeLegacyMessage, isRecord, normalizeMessage } from "./decode";
import { ROOT } from "./model";

export type TranscriptAction =
  | { type: "stream-open"; mode: StreamMode }
  | { type: "frame"; frame: DecodedFrame }
  /** The transport stopped without a protocol terminal frame. Ignored once the turn has ended. */
  | { type: "stream-end"; reason: StreamEndReason }
  /** The live turn endpoint does not echo the user's text, so the client shows it itself. */
  | { type: "local-user"; text: string }
  /** One REST page of settled history, older than everything already held. */
  | { type: "history-page"; messages: unknown[]; pageId: string; exhausted: boolean };

export function initialState(): TranscriptState {
  return {
    artifacts: {},
    endReason: null,
    endedOnError: false,
    epoch: 0,
    historySource: "rest",
    items: {},
    mode: null,
    order: {},
    pendingErrors: [],
    phase: "idle",
    protocol: null,
    replayAnchor: {},
    replaying: false,
    sawComplete: false,
    sawLiveContent: false,
    scopeParent: {},
    serial: 0,
  };
}

export function reduce(state: TranscriptState, action: TranscriptAction): TranscriptState {
  switch (action.type) {
    case "stream-open":
      return {
        ...state,
        endReason: null,
        endedOnError: false,
        epoch: state.epoch + 1,
        mode: action.mode,
        phase: "connecting",
        replayAnchor: {},
        replaying: action.mode === "resume",
        sawComplete: false,
        sawLiveContent: false,
      };
    case "frame":
      return reduceFrame(state, action.frame);
    case "stream-end": {
      if (state.phase !== "connecting" && state.phase !== "streaming") {
        return state;
      }
      const d = draft(state);
      const outcome: TurnOutcome =
        action.reason === "stopped" ? "stopped" : action.reason === "eof" && d.endedOnError ? "failed" : "interrupted";
      finish(d, outcome, action.reason);
      return d;
    }
    case "local-user": {
      const d = draft(state);
      const key = JSON.stringify(["local", d.serial++]);
      append(d, ROOT, { attachments: [], content: action.text, id: key, key, scope: ROOT, type: "user" });
      return d;
    }
    case "history-page":
      return mergeHistory(state, action.messages, action.pageId, action.exhausted);
  }
}

function reduceFrame(state: TranscriptState, frame: DecodedFrame): TranscriptState {
  switch (frame.kind) {
    case "activity":
    case "unknown":
      return state;
    case "protocol": {
      if (state.replaying && frame.version === 1) {
        // No bookmark will come: v1 replay is history and must be reduced as it arrives.
        return { ...state, historySource: "replay", protocol: 1, replaying: false };
      }
      return state.protocol === frame.version ? state : { ...state, protocol: frame.version };
    }
    case "complete": {
      const d = draft(state);
      d.replaying = false;
      d.sawComplete = true;
      if (d.mode === "turn" || d.sawLiveContent) {
        finish(d, "completed", "complete");
      } else {
        d.phase = "idle";
      }
      return d;
    }
    case "error": {
      const d = draft(state);
      const key = JSON.stringify(["error", d.serial++]);
      const item: Item = { key, problem: frame.problem, scope: frame.scope, type: "error" };
      if (d.replaying) {
        placeAnchored(d, { anchor: d.replayAnchor[frame.scope] ?? null, item, scope: frame.scope }, false);
        return d;
      }
      append(d, frame.scope, item);
      markLive(d);
      d.endedOnError = true;
      if (frame.terminal) {
        finish(d, "failed", "error");
      }
      return d;
    }
    case "messages": {
      const d = draft(state);
      for (const message of frame.messages) {
        if (d.replaying && frame.ns === 2) {
          if (message.type === "bookmark") {
            d.replaying = false;
          } else if ("id" in message && message.id !== null && message.type !== "unsupported") {
            d.replayAnchor[frame.scope] = messageKey(frame.ns, frame.scope, message.id);
          }
          continue;
        }
        applyLive(d, frame.ns, frame.scope, frame.channel, message);
      }
      return d;
    }
  }
}

function applyLive(d: TranscriptState, ns: 1 | 2, scope: string, channel: "streaming" | "final", m: WireMessage): void {
  switch (m.type) {
    case "bookmark":
    case "metadata":
      return;
    case "artifact": {
      const key = refKey(ns, scope, m.artifactId, lastMessageKey(d, scope));
      if (!d.items[key]) {
        append(d, scope, { artifactId: m.artifactId, key, scope, type: "artifact" });
      }
      markLive(d);
      return;
    }
    case "unsupported": {
      const key = m.id !== null ? messageKey(ns, scope, m.id) : JSON.stringify(["unsupported", d.serial++]);
      upsert(d, scope, { key, scope, type: "unsupported", wireType: m.wireType });
      markLive(d);
      return;
    }
    case "assistant":
    case "thinking": {
      const key = messageKey(ns, scope, m.id);
      const existing = d.items[key];
      let content = m.content;
      if (channel === "streaming" && existing?.type === m.type) {
        if (existing.epoch === d.epoch) {
          content = existing.content + m.content;
        } else if (m.content === "") {
          content = existing.content;
        }
        // A delta from a newer stream for content an older one wrote is a replay from
        // the turn's start: it rebuilds the message rather than appending to it.
      }
      upsert(d, scope, { content, epoch: d.epoch, id: m.id, key, scope, settled: channel === "final", type: m.type });
      markLive(d);
      return;
    }
    case "action": {
      const key = messageKey(ns, scope, m.id);
      const { type: _type, ...action } = m;
      upsert(d, scope, { action, interrupted: false, key, scope, type: "action" });
      registerAction(d, key, action, () => true);
      markLive(d);
      return;
    }
    case "user": {
      const key = messageKey(ns, scope, m.id);
      upsert(d, scope, { attachments: m.attachments, content: m.content, id: m.id, key, scope, type: "user" });
      markLive(d);
      return;
    }
    case "question": {
      const key = messageKey(ns, scope, m.id);
      upsert(d, scope, { id: m.id, key, questions: m.questions, scope, type: "question" });
      markLive(d);
      return;
    }
  }
}

function mergeHistory(state: TranscriptState, messages: unknown[], pageId: string, exhausted: boolean): TranscriptState {
  const d = draft(state);
  const added: Record<string, string[]> = {};
  const previous: Record<string, string> = {};
  const fromPage = new Set<string>();
  /** Artifacts this page delivered; a later delivery in the page replaces them, older-held ones it does not. */
  const pageArtifacts = new Set<string>();

  for (const raw of messages) {
    const { message, ns, scope } = normalizeHistoryEntry(raw);
    const prev = previous[scope] ?? `page:${pageId}`;
    let item: Item;
    switch (message.type) {
      case "bookmark":
      case "metadata":
        continue;
      case "artifact": {
        const key = refKey(ns, scope, message.artifactId, prev);
        item = { artifactId: message.artifactId, key, scope, type: "artifact" };
        break;
      }
      case "unsupported": {
        const key = message.id !== null ? messageKey(ns, scope, message.id) : JSON.stringify(["unsupported", d.serial++]);
        item = { key, scope, type: "unsupported", wireType: message.wireType };
        break;
      }
      case "assistant":
      case "thinking": {
        const key = messageKey(ns, scope, message.id);
        item = { content: message.content, epoch: -1, id: message.id, key, scope, settled: true, type: message.type };
        break;
      }
      case "action": {
        const key = messageKey(ns, scope, message.id);
        const { type: _type, ...action } = message;
        // Settled history never holds the turn in flight, so an action still
        // marked running there was cut off and will never settle.
        item = { action, interrupted: action.hasSucceeded === null, key, scope, type: "action" };
        break;
      }
      case "user": {
        const key = messageKey(ns, scope, message.id);
        item = { attachments: message.attachments, content: message.content, id: message.id, key, scope, type: "user" };
        break;
      }
      case "question": {
        const key = messageKey(ns, scope, message.id);
        item = { id: message.id, key, questions: message.questions, scope, type: "question" };
        break;
      }
    }
    previous[scope] = item.key;
    if (fromPage.has(item.key)) {
      // A later copy in the same page is a later final: it replaces in place.
      d.items[item.key] = item;
    } else if (d.items[item.key]) {
      // Already held — from a newer page or the live stream, which is at least as fresh.
      continue;
    } else {
      d.items[item.key] = item;
      fromPage.add(item.key);
      (added[scope] ??= []).push(item.key);
    }
    if (item.type === "action") {
      registerAction(d, item.key, item.action, (id) => {
        if (pageArtifacts.has(id) || !d.artifacts[id]) {
          pageArtifacts.add(id);
          return true;
        }
        return false;
      });
    }
  }

  for (const [scope, keys] of Object.entries(added)) {
    d.order[scope] = [...keys, ...(d.order[scope] ?? [])];
  }
  const pending = d.pendingErrors;
  d.pendingErrors = [];
  for (const entry of pending) {
    placeAnchored(d, entry, exhausted);
  }
  return d;
}

function normalizeHistoryEntry(raw: unknown): { message: WireMessage; ns: 1 | 2; scope: string } {
  if (isRecord(raw) && typeof raw.type !== "string" && typeof raw.seq === "number") {
    const legacy = decodeLegacyMessage(raw);
    if (legacy?.kind === "messages" && legacy.messages[0]) {
      return { message: legacy.messages[0], ns: 1, scope: ROOT };
    }
  }
  // REST names the containing scope `in_scope`; an action's `scope_id` is the scope it opens.
  const scope = isRecord(raw) && typeof raw.in_scope === "string" ? raw.in_scope : ROOT;
  return { message: normalizeMessage(raw), ns: 2, scope };
}

// ---- helpers (operate on a draft) ----

function draft(state: TranscriptState): TranscriptState {
  return {
    ...state,
    artifacts: { ...state.artifacts },
    items: { ...state.items },
    order: { ...state.order },
    pendingErrors: [...state.pendingErrors],
    replayAnchor: { ...state.replayAnchor },
    scopeParent: { ...state.scopeParent },
  };
}

/** A v2 id is unique only within its scope; v1 seq lives in its own namespace. */
export function messageKey(ns: 1 | 2, scope: string, id: string): string {
  return JSON.stringify([ns, scope, id]);
}

/**
 * Artifact references carry no id of their own. The message they follow is
 * the same in REST history and on the stream, which makes it a stable identity
 * across both sources.
 */
function refKey(ns: 1 | 2, scope: string, artifactId: string, after: string | null): string {
  return JSON.stringify([ns, scope, "artifact", artifactId, after]);
}

function lastMessageKey(d: TranscriptState, scope: string): string | null {
  const keys = d.order[scope] ?? [];
  for (let index = keys.length - 1; index >= 0; index--) {
    const item = d.items[keys[index]];
    if (item && item.type !== "error" && item.type !== "turn-end") {
      return item.key;
    }
  }
  return null;
}

function append(d: TranscriptState, scope: string, item: Item): void {
  d.items[item.key] = item;
  d.order[scope] = [...(d.order[scope] ?? []), item.key];
}

/** Replaces in place, keeping first-seen position; appends if new. */
function upsert(d: TranscriptState, scope: string, item: Item): void {
  if (d.items[item.key]) {
    d.items[item.key] = item;
  } else {
    append(d, scope, item);
  }
}

/** `replaces` decides per artifact: live deliveries are the latest by definition; an older history page only fills gaps. */
function registerAction(d: TranscriptState, key: string, action: ActionData, replaces: (artifactId: string) => boolean): void {
  for (const artifact of action.artifacts) {
    if (replaces(artifact.id)) {
      d.artifacts[artifact.id] = artifact;
    }
  }
  if (action.opensScope !== null && !d.scopeParent[action.opensScope]) {
    d.scopeParent[action.opensScope] = key;
  }
}

function markLive(d: TranscriptState): void {
  d.sawLiveContent = true;
  d.endedOnError = false;
  if (d.phase === "connecting") {
    d.phase = "streaming";
  }
}

function finish(d: TranscriptState, outcome: TurnOutcome, reason: EndReason): void {
  d.phase = outcome;
  d.endReason = reason;
  if (d.mode === "turn" || d.sawLiveContent) {
    const key = JSON.stringify(["turn-end", d.serial++]);
    append(d, ROOT, { key, outcome, reason, scope: ROOT, type: "turn-end" });
  }
  if (outcome === "completed") {
    return;
  }
  for (const [key, item] of Object.entries(d.items)) {
    if (item.type === "action" && item.action.hasSucceeded === null && !item.interrupted) {
      d.items[key] = { ...item, interrupted: true };
    }
  }
}

/**
 * Places an error from replayed history after the message it followed. If that
 * message is on a page not loaded yet, the error waits for it; one that opened
 * its scope waits until history is exhausted.
 */
function placeAnchored(
  d: TranscriptState,
  entry: { scope: string; anchor: string | null; item: Item },
  exhausted: boolean,
): void {
  const keys = d.order[entry.scope] ?? [];
  let index: number;
  if (entry.anchor === null) {
    if (!exhausted) {
      d.pendingErrors.push(entry);
      return;
    }
    index = 0;
  } else {
    const at = keys.indexOf(entry.anchor);
    if (at < 0) {
      d.pendingErrors.push(entry);
      return;
    }
    index = at + 1;
    while (index < keys.length && d.items[keys[index]]?.type === "error") {
      index++;
    }
  }
  d.items[entry.item.key] = entry.item;
  d.order[entry.scope] = [...keys.slice(0, index), entry.item.key, ...keys.slice(index)];
}
