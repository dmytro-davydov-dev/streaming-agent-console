import type { CommandQuestion, FileAttachment, ProblemDetails, StreamFrame } from "../api/types";
import type { ActionResultView, ArtifactRecord, WireMessage } from "./model";

import { ROOT } from "./model";

/** What one SSE frame means, independent of protocol version. */
export type DecodedFrame =
  /** A blank dispatch — keep-alive comments end up here. Proof the connection is alive, nothing more. */
  | { kind: "activity" }
  | { kind: "protocol"; version: number }
  | { kind: "messages"; channel: "streaming" | "final"; scope: string; messages: WireMessage[]; ns: 1 | 2 }
  | { kind: "error"; scope: string; problem: ProblemDetails; terminal: boolean }
  | { kind: "complete" }
  | { kind: "unknown"; event: string };

export function decodeFrame(frame: StreamFrame): DecodedFrame {
  if (frame.event === "" && frame.data === "") {
    return { kind: "activity" };
  }
  const bar = frame.event.indexOf("|");
  const channel = bar < 0 ? frame.event : frame.event.slice(0, bar);
  const scope = bar < 0 ? ROOT : frame.event.slice(bar + 1);
  const payload = parseJson(frame.data);

  switch (channel) {
    case "protocol": {
      const version = isRecord(payload) ? payload.version : undefined;
      return typeof version === "number" ? { kind: "protocol", version } : { event: frame.event, kind: "unknown" };
    }
    case "streaming":
    case "final": {
      if (payload === undefined) {
        return { event: frame.event, kind: "unknown" };
      }
      const raw = Array.isArray(payload) ? payload : [payload];
      return { channel, kind: "messages", messages: raw.map(normalizeMessage), ns: 2, scope };
    }
    case "error":
      return { kind: "error", problem: normalizeProblem(payload), scope, terminal: false };
    case "complete":
    case "done":
      return { kind: "complete" };
    case "fail":
      // v1's failure frame ends the turn, unlike a v2 error frame.
      return {
        kind: "error",
        problem: { detail: stringOr(isRecord(payload) ? payload.message : undefined, ""), title: "The turn failed" },
        scope: ROOT,
        terminal: true,
      };
    case "message":
      return decodeLegacyMessage(payload) ?? { event: frame.event, kind: "unknown" };
    default:
      return { event: frame.event, kind: "unknown" };
  }
}

/** Narrows one v2 message. Never throws: whatever cannot be read becomes `unsupported`. */
export function normalizeMessage(raw: unknown): WireMessage {
  if (!isRecord(raw)) {
    return { id: null, type: "unsupported", wireType: typeof raw };
  }
  const type = typeof raw.type === "string" ? raw.type : "unknown";
  const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : null;
  const unsupported: WireMessage = { id, type: "unsupported", wireType: type };

  switch (type) {
    case "user":
      return id === null
        ? unsupported
        : { attachments: arrayOf(raw.file_attachments, normalizeAttachment), content: stringOr(raw.content, ""), id, type };
    case "assistant":
    case "thinking":
      return id === null ? unsupported : { content: stringOr(raw.content, ""), id, type };
    case "action":
      return id === null
        ? unsupported
        : {
            artifacts: arrayOf(raw.artifacts, normalizeArtifact),
            endedAt: stringOr(raw.ended_at, null),
            hasSucceeded: typeof raw.has_succeeded === "boolean" ? raw.has_succeeded : null,
            icon: stringOr(raw.icon, ""),
            id,
            input: raw.input,
            kind: stringOr(raw.kind, "tool"),
            opensScope: typeof raw.scope_id === "string" && raw.scope_id !== "" ? raw.scope_id : null,
            results: arrayOf(raw.results, normalizeResult),
            startedAt: stringOr(raw.started_at, null),
            title: stringOr(raw.title, "Untitled action"),
            type,
          };
    case "artifact":
      return typeof raw.artifact_id === "string" ? { artifactId: raw.artifact_id, type } : unsupported;
    case "command":
      if (raw.command === "ask-user-question" && id !== null) {
        return { id, questions: arrayOf(raw.questions, normalizeQuestion), type: "question" };
      }
      return { id, type: "unsupported", wireType: `command:${stringOr(raw.command, "unknown")}` };
    case "bookmark":
      return { type };
    case "metadata":
      return { type };
    default:
      return unsupported;
  }
}

function normalizeResult(raw: unknown): ActionResultView | null {
  if (!isRecord(raw)) {
    return null;
  }
  // `type` is unreliable: an artifact_id is a pointer whatever `type` claims.
  return {
    artifactId: typeof raw.artifact_id === "string" && raw.artifact_id !== "" ? raw.artifact_id : null,
    icon: stringOr(raw.icon, null),
    title: stringOr(raw.title, null),
  };
}

export function normalizeArtifact(raw: unknown): ArtifactRecord | null {
  if (!isRecord(raw) || typeof raw.id !== "string") {
    return null;
  }
  const id = raw.id;
  switch (raw.type) {
    case "chart":
      return {
        data: Array.isArray(raw.data) ? raw.data : [],
        id,
        layout: isRecord(raw.layout) ? raw.layout : {},
        type: "chart",
      };
    case "table": {
      if (!isRecord(raw.columns)) {
        return { id, type: "unsupported", wireType: "table" };
      }
      const columns: Record<string, unknown[]> = {};
      for (const [name, cells] of Object.entries(raw.columns)) {
        columns[name] = Array.isArray(cells) ? cells : [];
      }
      return { columns, id, type: "table" };
    }
    case "file":
      return {
        fileName: stringOr(raw.file_name, id),
        fileSize: typeof raw.file_size === "number" ? raw.file_size : null,
        fileType: stringOr(raw.file_type, null),
        id,
        type: "file",
      };
    default:
      return { id, type: "unsupported", wireType: typeof raw.type === "string" ? raw.type : "unknown" };
  }
}

function normalizeAttachment(raw: unknown): FileAttachment | null {
  if (!isRecord(raw) || typeof raw.file_name !== "string") {
    return null;
  }
  return {
    file_name: raw.file_name,
    file_size: typeof raw.file_size === "number" ? raw.file_size : undefined,
    file_type: typeof raw.file_type === "string" ? raw.file_type : undefined,
    id: stringOr(raw.id, raw.file_name),
    type: "file",
  };
}

function normalizeQuestion(raw: unknown): CommandQuestion | null {
  if (!isRecord(raw) || typeof raw.question !== "string") {
    return null;
  }
  return {
    header: stringOr(raw.header, ""),
    id: stringOr(raw.id, ""),
    multi_select: raw.multi_select === true,
    options: arrayOf(raw.options, (option) =>
      isRecord(option) && typeof option.label === "string"
        ? { description: stringOr(option.description, undefined), label: option.label }
        : null,
    ),
    question: raw.question,
  };
}

function normalizeProblem(raw: unknown): ProblemDetails {
  if (!isRecord(raw)) {
    return { title: "Something went wrong" };
  }
  return {
    detail: stringOr(raw.detail, undefined),
    status: typeof raw.status === "number" ? raw.status : undefined,
    title: stringOr(raw.title, "Something went wrong"),
  };
}

/**
 * Protocol v1 (PROTOCOL_V1.md), mapped onto the same messages v2 produces so
 * nothing downstream branches on version. Identity is the thread-wide `seq`,
 * kept in its own namespace so it cannot collide with a v2 id.
 */
export function decodeLegacyMessage(payload: unknown): DecodedFrame | null {
  const message = normalizeLegacy(payload);
  if (!message) {
    return null;
  }
  return { channel: message.channel, kind: "messages", messages: [message.message], ns: 1, scope: ROOT };
}

function normalizeLegacy(payload: unknown): { channel: "streaming" | "final"; message: WireMessage } | null {
  if (!isRecord(payload) || typeof payload.seq !== "number") {
    return null;
  }
  const id = String(payload.seq);
  switch (payload.kind) {
    case "user":
      return { channel: "final", message: { attachments: [], content: stringOr(payload.body, ""), id, type: "user" } };
    case "bot":
      if (typeof payload.append === "string") {
        return { channel: "streaming", message: { content: payload.append, id, type: "assistant" } };
      }
      if (typeof payload.body === "string") {
        return { channel: "final", message: { content: payload.body, id, type: "assistant" } };
      }
      // `done` without a body settles what the appends built; an empty delta does exactly that.
      return { channel: "streaming", message: { content: "", id, type: "assistant" } };
    case "tool":
      return {
        channel: "final",
        message: {
          artifacts: arrayOf(payload.attachments, normalizeArtifact),
          endedAt: null,
          hasSucceeded: payload.status === "ok" ? true : payload.status === "error" ? false : null,
          icon: "",
          id,
          input: undefined,
          kind: "tool",
          opensScope: null,
          results: [],
          startedAt: null,
          title: stringOr(payload.name, "Tool call"),
          type: "action",
        },
      };
    default:
      return { channel: "final", message: { id, type: "unsupported", wireType: `v1:${String(payload.kind)}` } };
  }
}

// ---- narrowing helpers ----

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOr<T>(value: unknown, fallback: T): string | T {
  return typeof value === "string" ? value : fallback;
}

function arrayOf<T>(value: unknown, map: (entry: unknown) => T | null): T[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: T[] = [];
  for (const entry of value) {
    const mapped = map(entry);
    if (mapped !== null) {
      out.push(mapped);
    }
  }
  return out;
}
