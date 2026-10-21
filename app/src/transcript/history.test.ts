import { describe, expect, it } from "vitest";

import type { MessagesPage } from "../api/types";
import type { HistoryStatus } from "./history";

import { HistoryPager } from "./history";

/** A service whose answers the test releases by hand. */
function setup() {
  const requests: { cursor?: string; resolve: (page: MessagesPage) => void; reject: (cause: unknown) => void }[] = [];
  const pages: (string | undefined)[] = [];
  const statuses: HistoryStatus[] = [];
  const pager = new HistoryPager(
    (cursor) => new Promise((resolve, reject) => requests.push({ cursor, reject, resolve })),
    (_page, cursor) => pages.push(cursor),
    (status) => statuses.push(status),
  );
  const answer = async (next: string | null) => {
    requests.shift()!.resolve({ messages: [], next_cursor: next });
    await Promise.resolve();
  };
  const fail = async () => {
    requests.shift()!.reject(new Error("503"));
    await Promise.resolve();
  };
  return { answer, fail, pager, pages, requests, statuses };
}

describe("history pager", () => {
  it("walks back page by page and stops at a null cursor", async () => {
    const { answer, pager, pages, requests } = setup();
    pager.loadNewest();
    await answer("60");
    pager.loadOlder();
    expect(requests[0].cursor).toBe("60");
    await answer("30");
    pager.loadOlder();
    await answer(null);
    expect(pages).toEqual([undefined, "60", "30"]);
    expect(pager.status).toEqual({ cursor: null, status: "loaded" });

    pager.loadOlder();
    pager.loadNewest();
    expect(requests).toHaveLength(0);
  });

  it("sends one request however often the sentinel fires", async () => {
    const { answer, pager, requests } = setup();
    pager.loadNewest();
    pager.loadNewest();
    pager.loadOlder();
    expect(requests).toHaveLength(1);
    await answer("30");
    pager.loadOlder();
    pager.loadOlder();
    expect(requests).toHaveLength(1);
  });

  it("stops on a failure until retried, then asks for the same page", async () => {
    const { answer, fail, pager, pages, requests } = setup();
    pager.loadNewest();
    await answer("30");
    pager.loadOlder();
    await fail();
    expect(pager.status).toMatchObject({ cursor: "30", status: "failed" });

    pager.loadOlder();
    expect(requests).toHaveLength(0);
    pager.retry();
    expect(requests[0].cursor).toBe("30");
    await answer(null);
    expect(pages).toEqual([undefined, "30"]);
  });

  it("drops a page that lands after the view let go", async () => {
    const { answer, pager, pages, statuses } = setup();
    pager.loadNewest();
    pager.detach();
    await answer("30");
    expect(pages).toEqual([]);
    expect(statuses).toEqual([{ cursor: undefined, status: "loading" }]);
  });
});
