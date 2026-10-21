import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import type { StreamSource } from "../App";
import type { AbortReason } from "./stream";

import { cancelTurn, fetchMessages, HttpError } from "../api/client";
import { decodeFrame } from "./decode";
import { SUPPORTED_PROTOCOL } from "./model";
import { initialState, reduce } from "./reducer";
import { consumeStream } from "./stream";

export type HistoryStatus =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "loaded"; cursor: string | null };

/** A stream that broke before its first frame. `status` is the HTTP status when the service answered at all. */
export type ConnectError = { status: number | null };

/**
 * Feeds one thread's streams into the reducer. State outlives each stream —
 * a new turn adds to the transcript the resume built — and is dropped only
 * when the component remounts for another thread.
 *
 * Also the turn's controller: `registerStop` hands the composer a Stop that
 * asks the service to cancel and closes the local reader. Unmounting or
 * opening a new stream closes the old one too, but as `superseded` — that is
 * navigation, not a Stop, so the turn is neither cancelled nor marked stopped.
 */
export function useTranscript(source: StreamSource, threadId: string, registerStop: (stop: () => void) => void) {
  const [state, dispatch] = useReducer(reduce, undefined, initialState);
  const [history, setHistory] = useState<HistoryStatus>({ status: "idle" });
  const [connectError, setConnectError] = useState<ConnectError | null>(null);
  /** Stop closed the stream locally, but the service may still be running the turn. */
  const [cancelFailed, setCancelFailed] = useState(false);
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
    registerStop(() => {
      if (abort.signal.aborted) {
        return;
      }
      setCancelFailed(false);
      cancelTurn(threadId).catch(() => setCancelFailed(true));
      abort.abort("stopped" satisfies AbortReason);
    });

    const run = async () => {
      setConnectError(null);
      dispatch({ mode: source.mode, type: "stream-open" });
      if (source.userText !== undefined) {
        dispatch({ text: source.userText, type: "local-user" });
      }
      let first = true;
      const result = await consumeStream(source.open, abort, (raw) => {
        const frame = decodeFrame(raw);
        const announced = frame.kind === "protocol" ? frame.version : null;
        if (first && source.mode === "resume" && announced === SUPPORTED_PROTOCOL && !historyRequested.current) {
          loadHistory();
        }
        first = false;
        dispatch({ frame, type: "frame" });
        if (announced !== null && announced !== SUPPORTED_PROTOCOL) {
          // The reducer has marked the thread unsupported and will read nothing more from this stream.
          abort.abort("superseded" satisfies AbortReason);
        }
      });
      if (result.reason === "superseded") {
        return;
      }
      if (result.failure !== null) {
        setConnectError({ status: result.failure instanceof HttpError ? result.failure.status : null });
      }
      dispatch({ reason: result.reason, type: "stream-end" });
    };

    // StrictMode mounts, unmounts and remounts in one go. Opening on the next tick
    // means only the surviving effect sends a request — a POST /turns that reaches
    // the service consumes a recorded turn even if the client hangs up at once.
    const timer = setTimeout(() => void run(), 0);
    return () => {
      clearTimeout(timer);
      abort.abort("superseded" satisfies AbortReason);
    };
    // `source.key` changes whenever a new stream should be opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.key]);

  return { cancelFailed, connectError, history, retryHistory: loadHistory, state };
}
