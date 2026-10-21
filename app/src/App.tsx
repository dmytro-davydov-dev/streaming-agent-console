import { useCallback, useMemo, useRef, useState } from "react";

import type { StreamFrame } from "./api/types";
import type { StreamMode } from "./transcript/model";

import { resumeThread, streamTurn } from "./api/client";
import { Composer } from "./components/Composer";
import { ThreadList } from "./components/ThreadList";
import { Transcript } from "./transcript/Transcript";

/**
 * A stream that hasn't been opened yet.
 *
 * The transcript is handed this rather than a live `AsyncIterable`, because an
 * iterator can only be consumed once: React would re-run an effect holding one
 * (in StrictMode, on every mount) and find it already exhausted. A factory can
 * be called again, so re-subscribing — after a remount, or a reconnect you
 * write yourself — just works.
 */
export type StreamSource = {
  /** Changes whenever a new stream should be opened. */
  key: string;
  mode: StreamMode;
  /** What the user sent; the turn endpoint does not echo it back. */
  userText?: string;
  open: (signal: AbortSignal) => AsyncIterable<StreamFrame>;
};

export function App() {
  const [threadId, setThreadId] = useState<string | null>(null);
  /** Changes on every (re)open, so the transcript starts from fresh state. */
  const [viewKey, setViewKey] = useState("");
  const [source, setSource] = useState<StreamSource | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  /** False on a thread whose protocol the transcript cannot render. */
  const [writable, setWritable] = useState(true);
  /** Narrow screens only: the thread list is a drawer. */
  const [navOpen, setNavOpen] = useState(false);
  /** Set by the transcript so the composer's Stop button can cancel the live turn. */
  const stopTurn = useRef<(() => void) | null>(null);
  /**
   * Mirrors `isStreaming` without waiting for a render, so two submits in the
   * same tick cannot both start a turn (the service would answer the second with 409).
   */
  const busy = useRef(false);
  const sequence = useRef(0);

  const setBusy = useCallback((value: boolean) => {
    busy.current = value;
    setIsStreaming(value);
  }, []);

  const openThread = useCallback(
    (id: string) => {
      sequence.current += 1;
      setThreadId(id);
      setViewKey(`${id}:${sequence.current}`);
      setBusy(false);
      setWritable(true);
      setNavOpen(false);
      setSource({ key: `resume:${id}:${sequence.current}`, mode: "resume", open: (signal) => resumeThread(id, signal) });
    },
    [setBusy],
  );

  const send = useCallback(
    (text: string) => {
      if (!threadId || busy.current) {
        return;
      }
      sequence.current += 1;
      setBusy(true);
      setSource({
        key: `turn:${threadId}:${sequence.current}`,
        mode: "turn",
        open: (signal) => streamTurn(threadId, text, signal),
        userText: text,
      });
    },
    [threadId, setBusy],
  );

  const stop = useCallback(() => {
    stopTurn.current?.();
  }, []);

  const transcript = useMemo(
    () =>
      threadId && source ? (
        <Transcript
          key={viewKey}
          onBusyChange={setBusy}
          onReconnect={() => openThread(threadId)}
          onWritableChange={setWritable}
          registerStop={(stopCurrent) => {
            stopTurn.current = stopCurrent;
          }}
          source={source}
          threadId={threadId}
        />
      ) : (
        <EmptyState />
      ),
    [threadId, viewKey, source, setBusy, openThread],
  );

  return (
    <div className="flex h-screen bg-neutral-50 text-neutral-900">
      {navOpen && (
        <button aria-label="Close threads" className="fixed inset-0 z-10 bg-black/20 md:hidden" onClick={() => setNavOpen(false)} type="button" />
      )}
      <aside
        className={`${navOpen ? "flex" : "hidden"} fixed inset-y-0 left-0 z-20 w-64 shrink-0 flex-col border-r border-neutral-200 bg-white md:static md:flex`}
        id="threads"
      >
        <header className="flex h-12 shrink-0 items-center border-b border-neutral-200 px-4 text-sm font-semibold">
          DOJO Assistant
        </header>
        <ThreadList onSelect={openThread} selectedId={threadId} />
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center border-b border-neutral-200 bg-white px-4 md:hidden">
          <button
            aria-controls="threads"
            aria-expanded={navOpen}
            className="rounded border border-neutral-300 px-2 py-1 text-xs font-medium"
            onClick={() => setNavOpen(true)}
            type="button"
          >
            Threads
          </button>
        </header>
        <div className="min-h-0 flex-1">{transcript}</div>
        <Composer disabled={!threadId || !writable} isStreaming={isStreaming} onSend={send} onStop={stop} />
      </main>
    </div>
  );
}

function EmptyState() {
  return <div className="flex h-full items-center justify-center text-sm text-neutral-400">Select a thread</div>;
}
