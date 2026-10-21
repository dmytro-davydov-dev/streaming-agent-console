import type { CommandQuestion, FileAttachment, ProblemDetails } from "../api/types";

/** Scope of the main thread. A frame with no `|<scope_id>` suffix (or an empty one) belongs here. */
export const ROOT = "";

/**
 * The only wire protocol this console renders. A stream announcing another
 * (v1 legacy threads) leaves the thread unsupported: v1 and mixed v1/v2
 * history are the "Two protocol versions" extension, which was not chosen.
 */
export const SUPPORTED_PROTOCOL = 2;

/**
 * Wire messages after narrowing. Anything the decoder cannot vouch for becomes
 * `unsupported` so it can render as a local placeholder instead of breaking
 * the transcript.
 */
export type WireMessage =
  | { type: "user"; id: string; content: string; attachments: FileAttachment[] }
  | { type: "assistant" | "thinking"; id: string; content: string }
  | ({ type: "action" } & ActionData)
  | { type: "artifact"; artifactId: string }
  | { type: "question"; id: string; questions: CommandQuestion[] }
  | { type: "bookmark" }
  | { type: "metadata" }
  | { type: "unsupported"; id: string | null; wireType: string };

export type ActionData = {
  id: string;
  title: string;
  icon: string;
  kind: string;
  input: unknown;
  results: ActionResultView[];
  /** null while running. */
  hasSucceeded: boolean | null;
  artifacts: ArtifactRecord[];
  /** The child scope this action opens (agent actions). Distinct from the scope the action lives in. */
  opensScope: string | null;
  startedAt: string | null;
  endedAt: string | null;
};

export type ActionResultView = { title: string | null; icon: string | null; artifactId: string | null };

export type ArtifactRecord =
  | { id: string; type: "chart"; data: unknown[]; layout: Record<string, unknown> }
  | { id: string; type: "table"; columns: Record<string, unknown[]> }
  | { id: string; type: "file"; fileName: string; fileType: string | null; fileSize: number | null }
  | { id: string; type: "unsupported"; wireType: string };

/** One message as the transcript holds it. Keyed by containing scope + wire id. */
export type Item =
  | { type: "user"; key: string; scope: string; id: string; content: string; attachments: FileAttachment[] }
  | { type: "assistant" | "thinking"; key: string; scope: string; id: string; content: string; settled: boolean; epoch: number }
  | { type: "action"; key: string; scope: string; action: ActionData; interrupted: boolean }
  | { type: "artifact"; key: string; scope: string; artifactId: string }
  | { type: "question"; key: string; scope: string; id: string; questions: CommandQuestion[] }
  | { type: "error"; key: string; scope: string; problem: ProblemDetails }
  | { type: "unsupported"; key: string; scope: string; wireType: string }
  | { type: "turn-end"; key: string; scope: string; outcome: TurnOutcome; reason: EndReason };

/** How a stream that carried a live turn ended. */
export type TurnOutcome = "completed" | "stopped" | "failed" | "interrupted";

/** Transport-level ways a stream can stop without the protocol saying so. */
export type StreamEndReason = "eof" | "dropped" | "stopped" | "stalled";
export type EndReason = "complete" | "error" | StreamEndReason;

/**
 * - `idle`: nothing in flight (thread opened with no live turn, or not opened).
 * - `connecting`: request sent, no live content yet (a resume replaying history stays here until its bookmark).
 * - `streaming`: live content has arrived and the stream is open.
 * - the rest: how the most recent live turn ended.
 */
export type TurnPhase = "idle" | "connecting" | "streaming" | TurnOutcome;

export type StreamMode = "turn" | "resume";

export type TranscriptState = {
  items: Record<string, Item>;
  /** Item keys per scope, in first-seen order. Scopes may exist before (or without) their parent action. */
  order: Record<string, string[]>;
  /** child scope → key of the agent action that opened it. First claim wins. */
  scopeParent: Record<string, string>;
  /** Latest delivery wins. */
  artifacts: Record<string, ArtifactRecord>;
  /** Protocol announced by the current stream. Never inferred from thread metadata. Anything but `SUPPORTED_PROTOCOL` stops reduction. */
  protocol: number | null;
  phase: TurnPhase;
  endReason: EndReason | null;
  mode: StreamMode | null;
  /** Increments for every stream opened; lets replayed deltas replace rather than double up. */
  epoch: number;
  /** A v2 resume replays settled history before its bookmark; paged REST reads own that history instead. */
  replaying: boolean;
  /** Last content key seen per scope during replay, so a replayed error can be anchored after it. */
  replayAnchor: Record<string, string | null>;
  /** Errors from replayed history whose anchor message has not been loaded yet. */
  pendingErrors: { scope: string; anchor: string | null; item: Item }[];
  /** True once live content arrived on the current stream (a resume of an idle thread has none). */
  sawLiveContent: boolean;
  sawComplete: boolean;
  /** Last live frame was an error frame: a stream ending right after it failed. */
  endedOnError: boolean;
  /** Monotonic counter for items with no wire id (artifact references, errors, markers). */
  serial: number;
};
