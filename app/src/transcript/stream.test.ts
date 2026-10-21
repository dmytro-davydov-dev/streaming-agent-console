import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StreamFrame } from "../api/types";

import { HttpError } from "../api/client";
import { consumeStream } from "./stream";

const KEEP_ALIVE: StreamFrame = { data: "", event: "" };
const content = (text: string): StreamFrame => ({ data: JSON.stringify({ content: text, id: "a1", type: "assistant" }), event: "streaming" });

type Step = { wait: number } | { frame: StreamFrame } | { fail: Error };

/**
 * A stream that plays `steps` on the (fake) clock and, like a fetch body,
 * rejects as soon as its signal is aborted — including mid-wait.
 */
function scripted(steps: Step[]) {
  return async function* (signal: AbortSignal): AsyncGenerator<StreamFrame> {
    for (const step of steps) {
      if ("wait" in step) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, step.wait);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("aborted", "AbortError"));
          });
        });
      } else if ("fail" in step) {
        throw step.fail;
      } else {
        signal.throwIfAborted();
        yield step.frame;
      }
    }
  };
}

function start(steps: Step[], stallMs = 15_000) {
  const abort = new AbortController();
  const seen: StreamFrame[] = [];
  const result = consumeStream(scripted(steps), abort, (frame) => seen.push(frame), stallMs);
  return { abort, result, seen };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("consumeStream", () => {
  it("ends as eof when the stream simply closes", async () => {
    const { result, seen } = start([{ frame: content("Hi") }]);
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ failure: null, reason: "eof" });
    expect(seen).toHaveLength(1);
  });

  it("keeps a long silence alive while keep-alives keep coming", async () => {
    // 75 s of no content (slow-thinking), with a keep-alive every 5 s.
    const steps: Step[] = [{ frame: content("Let me look.") }];
    for (let i = 0; i < 15; i++) {
      steps.push({ wait: 5_000 }, { frame: KEEP_ALIVE });
    }
    steps.push({ frame: content("Found it.") });
    const { result, seen } = start(steps);
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ failure: null, reason: "eof" });
    expect(seen.at(-1)).toEqual(content("Found it."));
  });

  it("aborts as stalled once keep-alives stop, even though the socket is open", async () => {
    // silent-stall: content, then 45 s with nothing at all.
    const { abort, result, seen } = start([{ frame: content("Three stand out") }, { wait: 45_000 }, { frame: content("late") }]);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(abort.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await result).toEqual({ failure: null, reason: "stalled" });
    expect(seen).toEqual([content("Three stand out")]);
  });

  it("reports a user stop as stopped, keeping what arrived", async () => {
    const { abort, result, seen } = start([{ frame: content("Partial") }, { wait: 5_000 }, { frame: content("never") }]);
    await vi.advanceTimersByTimeAsync(1_000);
    abort.abort("stopped");
    expect(await result).toEqual({ failure: null, reason: "stopped" });
    expect(seen).toEqual([content("Partial")]);
  });

  it("reports nothing when superseded by navigation or a new stream", async () => {
    const { abort, result } = start([{ frame: content("Partial") }, { wait: 5_000 }]);
    await vi.advanceTimersByTimeAsync(1_000);
    abort.abort("superseded");
    expect(await result).toEqual({ reason: "superseded" });
  });

  it("calls a broken transport dropped, and only reports a failure if nothing had arrived", async () => {
    const mid = start([{ frame: content("Partial") }, { fail: new TypeError("network error") }]);
    await vi.runAllTimersAsync();
    expect(await mid.result).toEqual({ failure: null, reason: "dropped" });

    const conflict = new HttpError("/api/threads/t/turns", 409);
    const before = start([{ fail: conflict }]);
    await vi.runAllTimersAsync();
    expect(await before.result).toEqual({ failure: conflict, reason: "dropped" });
  });

  it("stops watching once the stream has ended", async () => {
    const { abort, result } = start([{ frame: content("Done") }]);
    await vi.runAllTimersAsync();
    await result;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(abort.signal.aborted).toBe(false);
  });
});
