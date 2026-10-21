import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import type { StreamSource } from "../App";
import type { StreamEndReason } from "./model";

import { fetchMessages } from "../api/client";
import { decodeFrame } from "./decode";
import { initialState, reduce } from "./reducer";

export type HistoryStatus =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "loaded"; cursor: string | null };

/**
 * Feeds one thread's streams into the reducer. State outlives each stream —
 * a new turn adds to the transcript the resume built — and is dropped only
 * when the component remounts for another thread.
 */
export function useTranscript(source: StreamSource, threadId: string, registerAbort: (abort: () => void) => void) {
  const [state, dispatch] = useReducer(reduce, undefined, initialState);
  const [history, setHistory] = useState<HistoryStatus>({ status: "idle" });
  /** Set when a stream could not be opened at all, so there is nothing to call interrupted. */
  const [connectError, setConnectError] = useState<string | null>(null);
  const historyRequested = useRef(false);

  const loadHistory = useCallback(() => {
    historyRequested.current = true;
    setHistory({ status: "loading" });
    fetchMessages(threadId)
      .then((page) => {
        dispatch({ exhausted: page.next_cursor === null, messages: page.messages, pageId: "newest", type: "history-page" });
        setHistory({ cursor: page.next_cursor, status: "loaded" });
      })
      .catch((cause: unknown) => setHistory({ message: String(cause), status: "failed" }));
  }, [threadId]);

  useEffect(() => {
    const abort = new AbortController();
    registerAbort(() => abort.abort("stopped"));

    const consume = async () => {
      setConnectError(null);
      dispatch({ mode: source.mode, type: "stream-open" });
      if (source.userText !== undefined) {
        dispatch({ text: source.userText, type: "local-user" });
      }
      let received = false;
      let reason: StreamEndReason = "eof";
      try {
        for await (const raw of source.open(abort.signal)) {
          const frame = decodeFrame(raw);
          // Only a v2 resume leaves settled history to REST; a v1 replay is reduced as it arrives.
          if (!received && source.mode === "resume" && frame.kind === "protocol" && frame.version === 2) {
            if (!historyRequested.current) {
              loadHistory();
            }
          }
          received = true;
          dispatch({ frame, type: "frame" });
        }
      } catch (cause) {
        reason = "dropped";
        if (!received && !abort.signal.aborted) {
          setConnectError(String(cause));
        }
      }
      if (abort.signal.reason === "superseded") {
        return;
      }
      dispatch({ reason: abort.signal.aborted ? "stopped" : reason, type: "stream-end" });
    };

    // StrictMode mounts, unmounts and remounts in one go. Opening on the next tick
    // means only the surviving effect sends a request — a POST /turns that reaches
    // the service consumes a recorded turn even if the client hangs up at once.
    const timer = setTimeout(() => void consume(), 0);
    return () => {
      clearTimeout(timer);
      abort.abort("superseded");
    };
    // `source.key` changes whenever a new stream should be opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.key]);

  return { connectError, history, retryHistory: loadHistory, state };
}
