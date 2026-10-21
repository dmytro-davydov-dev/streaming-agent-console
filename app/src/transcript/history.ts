import type { MessagesPage } from "../api/types";

/**
 * Where paged REST history stands. `cursor` is what `fetchMessages` takes:
 * absent for the newest page, `null` once the beginning has been reached.
 */
export type HistoryStatus =
  | { status: "idle" }
  | { status: "loading"; cursor?: string }
  | { status: "failed"; cursor?: string; message: string }
  | { status: "loaded"; cursor: string | null };

/**
 * Walks a thread's settled history from the newest page back, one request at a
 * time. Pages are handed over newest first, each older than the last; the
 * service's cursors are absolute offsets, so turns appended meanwhile do not
 * shift them.
 *
 * `detach` forgets any request in flight — its answer is dropped — so the
 * owner can let go on unmount without racing a late page into a new view.
 */
export class HistoryPager {
  status: HistoryStatus = { status: "idle" };
  private generation = 0;
  private inFlight = false;

  constructor(
    private readonly fetchPage: (cursor?: string) => Promise<MessagesPage>,
    private readonly onPage: (page: MessagesPage, cursor: string | undefined) => void,
    private readonly onStatus: (status: HistoryStatus) => void,
  ) {}

  /** The newest page; only once. */
  loadNewest(): void {
    if (this.status.status === "idle") {
      this.load(undefined);
    }
  }

  /** The next older page, unless one is loading, the last failed, or there is none. */
  loadOlder(): void {
    if (this.status.status === "loaded" && this.status.cursor !== null) {
      this.load(this.status.cursor);
    }
  }

  /** The page that failed, again. */
  retry(): void {
    if (this.status.status === "failed") {
      this.load(this.status.cursor);
    }
  }

  detach(): void {
    this.generation += 1;
    this.inFlight = false;
  }

  private load(cursor: string | undefined): void {
    if (this.inFlight) {
      return;
    }
    this.inFlight = true;
    const generation = this.generation;
    this.set({ cursor, status: "loading" });
    this.fetchPage(cursor).then(
      (page) => {
        if (generation !== this.generation) {
          return;
        }
        this.inFlight = false;
        this.onPage(page, cursor);
        this.set({ cursor: page.next_cursor, status: "loaded" });
      },
      (cause: unknown) => {
        if (generation !== this.generation) {
          return;
        }
        this.inFlight = false;
        this.set({ cursor, message: String(cause), status: "failed" });
      },
    );
  }

  private set(status: HistoryStatus): void {
    this.status = status;
    this.onStatus(status);
  }
}
