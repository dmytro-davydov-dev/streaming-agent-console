import { describe, expect, it } from "vitest";

import type { ScrollBox } from "./useTranscriptScroll";

import { FollowScroll, NEAR_BOTTOM_PX } from "./useTranscriptScroll";

/** A scroll container without layout: `scrollTop` clamps like a browser's, and `scroll` reports an event. */
class Box implements ScrollBox {
  private top = 0;
  constructor(
    public scrollHeight: number,
    public readonly clientHeight = 500,
  ) {}
  get scrollTop() {
    return this.top;
  }
  set scrollTop(value: number) {
    this.top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight));
  }
  get distance() {
    return this.scrollHeight - this.top - this.clientHeight;
  }
}

function setup(height = 2000) {
  const changes: boolean[] = [];
  const follow = new FollowScroll((value) => changes.push(value));
  const box = new Box(height);
  follow.settle(box);
  follow.scrolled(box);
  return { box, changes, follow };
}

/** The reader drags or wheels to `top`. */
function scrollTo(follow: FollowScroll, box: Box, top: number) {
  box.scrollTop = top;
  follow.scrolled(box);
}

/** A frame lands and the owner re-renders. */
function grow(follow: FollowScroll, box: Box, px: number) {
  box.scrollHeight += px;
  follow.settle(box);
}

describe("follow-scroll", () => {
  it("opens at the bottom and keeps streamed output in view", () => {
    const { box, follow } = setup();
    expect(box.distance).toBe(0);
    for (let i = 0; i < 50; i += 1) {
      grow(follow, box, 18);
      follow.scrolled(box);
    }
    expect(box.distance).toBe(0);
    expect(follow.following).toBe(true);
  });

  it("lets go the moment the reader scrolls up, even inside the threshold", () => {
    const { box, changes, follow } = setup();
    scrollTo(follow, box, box.scrollTop - 30);
    expect(follow.following).toBe(false);
    expect(changes).toEqual([false]);

    const readingAt = box.scrollTop;
    grow(follow, box, 400);
    follow.scrolled(box);
    expect(box.scrollTop).toBe(readingAt);
    expect(follow.following).toBe(false);
  });

  it("follows again when the reader scrolls back near the bottom", () => {
    const { box, follow } = setup();
    scrollTo(follow, box, 200);
    scrollTo(follow, box, box.scrollHeight - box.clientHeight - NEAR_BOTTOM_PX - 40);
    expect(follow.following).toBe(false);
    scrollTo(follow, box, box.scrollHeight - box.clientHeight - NEAR_BOTTOM_PX);
    expect(follow.following).toBe(true);
    grow(follow, box, 300);
    expect(box.distance).toBe(0);
  });

  it("jumps to the latest in one action and resumes following", () => {
    const { box, changes, follow } = setup();
    scrollTo(follow, box, 100);
    grow(follow, box, 1000);
    follow.jump(box);
    expect(box.distance).toBe(0);
    expect(follow.following).toBe(true);
    expect(changes).toEqual([false, true]);
    grow(follow, box, 50);
    expect(box.distance).toBe(0);
  });

  it("does not mistake a burst of growth before the scroll event for the reader leaving", () => {
    const { box, follow } = setup();
    grow(follow, box, 20);
    // A large table renders before the event from the previous pin is delivered.
    box.scrollHeight += 900;
    follow.scrolled(box);
    expect(box.distance).toBeGreaterThan(NEAR_BOTTOM_PX);
    expect(follow.following).toBe(true);
    follow.settle(box);
    expect(box.distance).toBe(0);
  });

  it("stays following when content at the bottom shrinks and clamps the scroll position", () => {
    const { box, follow } = setup(3000);
    // Folding a sub-agent near the end.
    box.scrollHeight -= 600;
    box.scrollTop = box.scrollTop;
    follow.scrolled(box);
    expect(follow.following).toBe(true);
  });

  it("follows while the transcript is shorter than the viewport", () => {
    const { box, follow } = setup(300);
    grow(follow, box, 100);
    follow.scrolled(box);
    expect(follow.following).toBe(true);
    grow(follow, box, 400);
    expect(box.distance).toBe(0);
  });
});
