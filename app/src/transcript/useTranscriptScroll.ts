import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** Within this many px of the bottom, the reader is looking at the latest output. */
export const NEAR_BOTTOM_PX = 80;

/** The slice of a scroll container the follow logic reads and writes. */
export type ScrollBox = { scrollTop: number; readonly scrollHeight: number; readonly clientHeight: number };

type Edges = { readonly top: number; readonly bottom: number };
/** The slice of an element anchoring reads. */
export type AnchorRow = { readonly isConnected: boolean; getBoundingClientRect(): Edges };

/**
 * What the reader is looking at before older history goes in above it: the
 * first row still visible and how far it sits below the box's top edge, plus
 * the distance to the end of the content in case that row is replaced.
 */
export type Anchor = { row: AnchorRow | null; offset: number; fromEnd: number };

export function captureAnchor(box: ScrollBox & AnchorRow, rows: Iterable<AnchorRow>): Anchor {
  const top = box.getBoundingClientRect().top;
  for (const row of rows) {
    const edges = row.getBoundingClientRect();
    if (edges.bottom > top) {
      return { fromEnd: box.scrollHeight - box.scrollTop, offset: edges.top - top, row };
    }
  }
  return { fromEnd: box.scrollHeight - box.scrollTop, offset: 0, row: null };
}

/** Scrolls so the anchored row is back where it was; failing that, keeps the distance to the end. */
export function restoreAnchor(box: ScrollBox & AnchorRow, anchor: Anchor): void {
  if (anchor.row?.isConnected) {
    box.scrollTop += anchor.row.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.offset;
  } else {
    box.scrollTop = box.scrollHeight - anchor.fromEnd;
  }
}

/**
 * Decides whether the transcript keeps the newest output in view.
 *
 * Only the reader turns following off, and only by scrolling up: content
 * growth never lowers `scrollTop`, so a scroll event that finds the bottom
 * further away than the threshold — because tokens arrived after our last
 * pin — is not mistaken for the reader leaving. Coming back near the bottom,
 * or Jump to latest, turns it on again.
 */
export class FollowScroll {
  following = true;
  private lastTop = 0;
  private anchor: Anchor | null = null;

  constructor(private readonly onChange: (following: boolean) => void) {}

  /** A scroll event, whoever caused it. */
  scrolled(box: ScrollBox): void {
    const top = box.scrollTop;
    const distance = box.scrollHeight - top - box.clientHeight;
    // Content shrinking at the bottom clamps `scrollTop` down too, but leaves the box at the bottom.
    const readerScrolledUp = top < this.lastTop - 1 && distance > 1;
    this.lastTop = top;
    if (readerScrolledUp) {
      this.set(false);
    } else if (distance <= NEAR_BOTTOM_PX) {
      this.set(true);
    }
  }

  /** Content or the box changed size: keep the bottom in view if the reader is following. */
  settle(box: ScrollBox): void {
    if (this.following) {
      this.pin(box);
    }
  }

  /** Older history is about to be inserted above: keep what the reader sees in place at the next commit. */
  hold(anchor: Anchor): void {
    this.anchor = anchor;
  }

  /** The commit after `hold`: put the anchored row back, then follow as usual. */
  committed(box: ScrollBox & AnchorRow): void {
    if (this.anchor) {
      restoreAnchor(box, this.anchor);
      this.anchor = null;
      this.lastTop = box.scrollTop;
    }
    this.settle(box);
  }

  /** Jump to latest. */
  jump(box: ScrollBox): void {
    this.set(true);
    this.pin(box);
  }

  private pin(box: ScrollBox): void {
    box.scrollTop = box.scrollHeight - box.clientHeight;
    this.lastTop = box.scrollTop;
  }

  private set(following: boolean): void {
    if (following !== this.following) {
      this.following = following;
      this.onChange(following);
    }
  }
}

/**
 * Follow-scroll for the transcript. `boxRef` goes on the scrolling element,
 * `contentRef` on the element that grows inside it.
 *
 * Every render of the owner re-pins while following, so streamed frames stay in
 * view before paint. A `ResizeObserver` covers layout that changes without such
 * a render: a resized viewport always, content only while a turn is `live` —
 * once it settles, growth comes from the reader unfolding something, and they
 * want to read it from its top rather than be carried to its end.
 *
 * `holdAnchor` is called right before older history is merged; the commit
 * that inserts it restores the reader's row (native `overflow-anchor` is off
 * on the box, so the browser does not correct the same shift a second time).
 */
export function useTranscriptScroll(live: boolean) {
  const boxRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const [follow] = useState(() => new FollowScroll(setFollowing));
  const liveRef = useRef(live);

  useLayoutEffect(() => {
    liveRef.current = live;
  }, [live]);

  useLayoutEffect(() => {
    const box = boxRef.current;
    const content = contentRef.current;
    if (!box || !content) {
      return;
    }
    const onScroll = () => follow.scrolled(box);
    box.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver((entries) => {
      if (liveRef.current || entries.some((entry) => entry.target === box)) {
        follow.settle(box);
      }
    });
    observer.observe(box);
    observer.observe(content);
    return () => {
      box.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [follow]);

  useLayoutEffect(() => {
    if (boxRef.current) {
      follow.committed(boxRef.current);
    }
  });

  const holdAnchor = useCallback(() => {
    if (boxRef.current && contentRef.current) {
      follow.hold(captureAnchor(boxRef.current, contentRef.current.querySelectorAll(":scope > :not([data-anchor-skip])")));
    }
  }, [follow]);

  const jumpToLatest = useCallback(() => {
    if (boxRef.current) {
      follow.jump(boxRef.current);
    }
  }, [follow]);

  return { boxRef, contentRef, following, holdAnchor, jumpToLatest };
}
