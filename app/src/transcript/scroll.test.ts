import { describe, expect, it } from "vitest";

import type { ScrollBox } from "./useTranscriptScroll";

import { captureAnchor, FollowScroll, NEAR_BOTTOM_PX } from "./useTranscriptScroll";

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

/** Rows stacked in a box at the viewport's top edge, so geometry can be measured. */
class Layout extends Box {
  rows: Row[];
  constructor(heights: number[]) {
    super(0);
    this.rows = heights.map((height, i) => new Row(this, `r${i}`, height));
    this.reflow();
  }
  reflow() {
    this.scrollHeight = this.rows.reduce((sum, row) => sum + row.height, 0);
  }
  topOf(row: Row) {
    let y = 0;
    for (const other of this.rows) {
      if (other === row) {
        return y;
      }
      y += other.height;
    }
    throw new Error("detached row");
  }
  getBoundingClientRect() {
    return { bottom: this.clientHeight, top: 0 };
  }
  readonly isConnected = true;
  /** The first row whose top is in view, and where. */
  firstVisible() {
    const row = this.rows.find((r) => this.topOf(r) >= this.scrollTop)!;
    return { offset: this.topOf(row) - this.scrollTop, row: row.name };
  }
}

class Row {
  constructor(
    private readonly layout: Layout,
    readonly name: string,
    public height: number,
  ) {}
  get isConnected() {
    return this.layout.rows.includes(this);
  }
  getBoundingClientRect() {
    const top = this.layout.topOf(this) - this.layout.scrollTop;
    return { bottom: top + this.height, top };
  }
}

/** A history page goes in above, the way the hook does it: capture, merge, commit. */
function prepend(follow: FollowScroll, layout: Layout, heights: number[], alsoBelow = 0) {
  follow.hold(captureAnchor(layout, layout.rows));
  const older = heights.map((height, i) => new Row(layout, `old${i}`, height));
  layout.rows = [...older, ...layout.rows];
  if (alsoBelow) {
    layout.rows.push(new Row(layout, "live", alsoBelow));
  }
  layout.reflow();
  follow.committed(layout);
  follow.scrolled(layout);
}

describe("history anchoring", () => {
  function reading() {
    const changes: boolean[] = [];
    const follow = new FollowScroll((value) => changes.push(value));
    const layout = new Layout(Array.from({ length: 20 }, () => 150));
    follow.settle(layout);
    follow.scrolled(layout);
    layout.scrollTop = 1000;
    follow.scrolled(layout);
    return { changes, follow, layout };
  }

  it("keeps the row the reader is on where it was when older rows go in above", () => {
    const { follow, layout } = reading();
    const before = layout.firstVisible();
    prepend(follow, layout, [400, 90, 333]);
    expect(layout.firstVisible()).toEqual(before);
    expect(follow.following).toBe(false);
  });

  it("holds the row even when live output lands below in the same commit", () => {
    const { follow, layout } = reading();
    const before = layout.firstVisible();
    prepend(follow, layout, [500], 700);
    expect(layout.firstVisible()).toEqual(before);
  });

  it("falls back to the distance from the end when the anchored row is gone", () => {
    const { follow, layout } = reading();
    const fromEnd = layout.scrollHeight - layout.scrollTop;
    follow.hold(captureAnchor(layout, layout.rows));
    layout.rows = [new Row(layout, "old", 600), ...layout.rows.slice(1).filter((row) => row.name !== "r6")];
    layout.reflow();
    follow.committed(layout);
    expect(layout.scrollHeight - layout.scrollTop).toBe(fromEnd);
  });

  it("stays at the bottom for a reader who is following", () => {
    const follow = new FollowScroll(() => {});
    const layout = new Layout([200, 200, 200]);
    follow.settle(layout);
    follow.scrolled(layout);
    prepend(follow, layout, [300, 300]);
    expect(layout.distance).toBe(0);
    expect(follow.following).toBe(true);
  });
});
