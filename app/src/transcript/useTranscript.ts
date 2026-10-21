import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

import type { StreamSource } from "../App";
import type { HistoryStatus } from "./history";
import type { AbortReason } from "./stream";

import { cancelTurn, fetchMessages, HttpError } from "../api/client";
import { decodeFrame } from "./decode";
import { HistoryPager } from "./history";
import { SUPPORTED_PROTOCOL } from "./model";
import { initialState, reduce } from "./reducer";
import { consumeStream } from "./stream";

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
 *
 * Settled history comes from paged REST reads, newest page first once the
 * resume confirms v2. `beforeHistoryPage` runs just before a page is merged,
 * so the view can note what the reader is looking at and keep it in place.
 */
export function useTranscript(
  source: StreamSource,
  threadId: string,
  registerStop: (stop: () => void) => void,
  beforeHistoryPage: () => void,
) {
  const [state, dispatch] = useReducer(reduce, undefined, initialState);
  const [history, setHistory] = useState<HistoryStatus>({ status: "idle" });
  const [connectError, setConnectError] = useState<ConnectError | null>(null);
  /** Stop closed the stream locally, but the service may still be running the turn. */
  const [cancelFailed, setCancelFailed] = useState(false);
  const beforePage = useRef(beforeHistoryPage);
  useLayoutEffect(() => {
    beforePage.current = beforeHistoryPage;
  });
  // The component remounts for another thread, so one pager serves one thread.
  const [pager] = useState(
    () =>
      new HistoryPager(
        (cursor) => fetchMessages(threadId, cursor),
        (page, cursor) => {
          beforePage.current();
          dispatch({ exhausted: page.next_cursor === null, messages: page.messages, pageId: cursor ?? "newest", type: "history-page" });
        },
        setHistory,
      ),
  );

  useEffect(() => () => pager.detach(), [pager]);
  const loadOlderHistory = useCallback(() => pager.loadOlder(), [pager]);
  const retryHistory = useCallback(() => pager.retry(), [pager]);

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
        if (first && source.mode === "resume" && announced === SUPPORTED_PROTOCOL) {
          pager.loadNewest();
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

  return {
    cancelFailed,
    connectError,
    history,
    loadOlderHistory,
    retryHistory,
    state,
  };
}
