import { useEffect, useMemo } from "react";

import type { StreamSource } from "../App";
import type { TranscriptState } from "./model";
import type { HistoryStatus } from "./useTranscript";

import { selectBlocks } from "./selectors";
import { useTranscript } from "./useTranscript";
import { BlockList, TranscriptContext } from "./views/Blocks";

type Props = {
  source: StreamSource;
  threadId: string;
  /** True while a turn is streaming, whether this client sent it or a resume picked it up. */
  onBusyChange: (busy: boolean) => void;
  /** Hands the Stop button a way to abort the live stream. */
  registerAbort: (abort: () => void) => void;
};

export function Transcript({ onBusyChange, registerAbort, source, threadId }: Props) {
  const { connectError, history, retryHistory, state } = useTranscript(source, threadId, registerAbort);
  const blocks = useMemo(() => selectBlocks(state), [state]);
  const busy = isBusy(state);

  useEffect(() => onBusyChange(busy), [busy, onBusyChange]);

  const context = useMemo(() => ({ artifacts: state.artifacts, live: busy }), [state.artifacts, busy]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
        <HistoryBanner history={history} onRetry={retryHistory} />
        <TranscriptContext value={context}>
          <BlockList blocks={blocks} />
        </TranscriptContext>
        <StatusLine blocksShown={blocks.length > 0} connectError={connectError} history={history} state={state} />
      </div>
    </div>
  );
}

function isBusy(state: TranscriptState): boolean {
  return state.phase === "streaming" || (state.phase === "connecting" && state.mode === "turn");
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
function StatusLine({
  blocksShown,
  connectError,
  history,
  state,
}: {
  blocksShown: boolean;
  connectError: string | null;
  history: HistoryStatus;
  state: TranscriptState;
}) {
  if (connectError) {
    return (
      <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">
        Couldn't reach the assistant. Reopen the thread to try again.
      </p>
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
  if (!blocksShown && history.status !== "failed") {
    return (
      <p className="py-16 text-center text-sm text-neutral-400" role="status">
        No messages yet — ask the assistant something.
      </p>
    );
  }
  return null;
}

function Activity({ label }: { label: string }) {
  return (
    <p className="flex items-center gap-2 text-xs text-neutral-500" role="status">
      <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-500" />
      {label}
    </p>
  );
}
