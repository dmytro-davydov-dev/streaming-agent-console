import { useEffect, useLayoutEffect, useMemo } from "react";

import type { StreamSource } from "../App";
import type { TranscriptState } from "./model";
import type { ConnectError, HistoryStatus } from "./useTranscript";

import { isUnsupportedProtocol } from "./reducer";
import { selectBlocks } from "./selectors";
import { useTranscript } from "./useTranscript";
import { useTranscriptScroll } from "./useTranscriptScroll";
import { BlockList, TranscriptContext } from "./views/Blocks";

type Props = {
  source: StreamSource;
  threadId: string;
  /** True while a turn is streaming, whether this client sent it or a resume picked it up. */
  onBusyChange: (busy: boolean) => void;
  /** Hands the Stop button a way to cancel the live turn. */
  registerStop: (stop: () => void) => void;
  /** Reopens the thread from scratch; a resume picks up a turn still running on the service. */
  onReconnect: () => void;
  /** False when the thread speaks a protocol this console does not render, so a new turn could not be shown. */
  onWritableChange: (writable: boolean) => void;
};

export function Transcript({ onBusyChange, onReconnect, onWritableChange, registerStop, source, threadId }: Props) {
  const { cancelFailed, connectError, history, retryHistory, state } = useTranscript(source, threadId, registerStop);
  const blocks = useMemo(() => selectBlocks(state), [state]);
  const busy = isBusy(state);

  const { boxRef, contentRef, following, jumpToLatest } = useTranscriptScroll(busy);

  const unsupported = isUnsupportedProtocol(state);

  useEffect(() => onBusyChange(busy), [busy, onBusyChange]);
  useEffect(() => onWritableChange(!unsupported), [unsupported, onWritableChange]);

  // Sending is asking to see the answer, wherever the reader had scrolled to.
  useLayoutEffect(() => {
    if (source.mode === "turn") {
      jumpToLatest();
    }
  }, [source, jumpToLatest]);

  const context = useMemo(() => ({ artifacts: state.artifacts, live: busy }), [state.artifacts, busy]);

  return (
    <div className="relative h-full">
      {/* `relative` keeps absolutely positioned descendants (sr-only labels) inside the scroll box; otherwise they stretch the page. */}
      <div className="relative h-full overflow-y-auto" ref={boxRef}>
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6" ref={contentRef}>
          <HistoryBanner history={history} onRetry={retryHistory} />
          <TranscriptContext value={context}>
            <BlockList blocks={blocks} />
          </TranscriptContext>
          {unsupported ? (
            <UnsupportedProtocol version={state.protocol} />
          ) : (
            <StatusLine
              blocksShown={blocks.length > 0}
              cancelFailed={cancelFailed}
              connectError={connectError}
              history={history}
              onReconnect={onReconnect}
              state={state}
            />
          )}
        </div>
      </div>
      {!following && (
        <button
          className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 shadow-md hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-sky-500"
          onClick={jumpToLatest}
          type="button"
        >
          Jump to latest ↓
        </button>
      )}
    </div>
  );
}

function isBusy(state: TranscriptState): boolean {
  return state.phase === "streaming" || (state.phase === "connecting" && state.mode === "turn");
}

function UnsupportedProtocol({ version }: { version: number | null }) {
  return (
    <div className="mx-auto max-w-md py-16 text-center text-sm text-neutral-500" role="status">
      <p className="font-medium text-neutral-700">This thread uses protocol v{version}, which this console doesn't display.</p>
      <p className="mt-1">Only protocol v2 conversations are supported. Pick another thread to continue.</p>
    </div>
  );
}

function HistoryBanner({ history, onRetry }: { history: HistoryStatus; onRetry: () => void }) {
  if (history.status !== "failed") {
    return null;
  }
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">
      <span>Couldn't load earlier messages.</span>
      <button className="rounded border border-red-300 bg-white px-2 py-1 text-xs font-medium hover:bg-red-100" onClick={onRetry} type="button">
        Retry
      </button>
    </div>
  );
}

/** The one place that says what the thread is doing right now. */
export function StatusLine({
  blocksShown,
  cancelFailed,
  connectError,
  history,
  onReconnect,
  state,
}: {
  blocksShown: boolean;
  cancelFailed: boolean;
  connectError: ConnectError | null;
  history: HistoryStatus;
  onReconnect: () => void;
  state: TranscriptState;
}) {
  if (connectError) {
    return (
      <Notice onReconnect={onReconnect} tone="error">
        {connectError.status === 409
          ? "A turn is already running on this thread. Reconnect to follow it."
          : "Couldn't reach the assistant."}
      </Notice>
    );
  }
  const loadingHistory =
    history.status === "loading" ||
    (history.status === "idle" && (state.mode === null || (state.mode === "resume" && state.phase === "connecting")));
  if (!blocksShown && loadingHistory) {
    return (
      <p className="py-16 text-center text-sm text-neutral-400" role="status">
        Loading conversation…
      </p>
    );
  }
  if (state.phase === "connecting" && state.mode === "turn") {
    return <Activity label="Waiting for the assistant…" />;
  }
  if (state.phase === "streaming") {
    return <Activity label="Assistant is working…" />;
  }
  if (state.phase === "interrupted") {
    return (
      <Notice onReconnect={onReconnect} tone="warning">
        {state.endReason === "stalled"
          ? "The connection went silent. The assistant may still be working — reconnect to pick up where it is."
          : "The connection was lost. The assistant may still be working — reconnect to pick up where it is."}
      </Notice>
    );
  }
  if (state.phase === "stopped" && cancelFailed) {
    return (
      <Notice onReconnect={onReconnect} tone="warning">
        Stopped here, but the service didn't confirm the cancel — the turn may still be running.
      </Notice>
    );
  }
  if (!blocksShown && history.status !== "failed") {
    return (
      <p className="py-16 text-center text-sm text-neutral-400" role="status">
        No messages yet — ask the assistant something.
      </p>
    );
  }
  return null;
}

function Notice({ children, onReconnect, tone }: { children: string; onReconnect: () => void; tone: "error" | "warning" }) {
  const style = tone === "error" ? "border-red-200 bg-red-50 text-red-900" : "border-amber-200 bg-amber-50 text-amber-900";
  return (
    <div className={`flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm ${style}`} role="alert">
      <span>{children}</span>
      <button className="shrink-0 rounded border border-current/30 bg-white px-2 py-1 text-xs font-medium" onClick={onReconnect} type="button">
        Reconnect
      </button>
    </div>
  );
}

function Activity({ label }: { label: string }) {
  return (
    <p className="flex items-center gap-2 text-xs text-neutral-500" role="status">
      <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-500" />
      {label}
    </p>
  );
}
