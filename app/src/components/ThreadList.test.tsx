import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ThreadListLoading } from "./ThreadList";

describe("thread list loading state", () => {
  it("says it is loading instead of rendering an empty sidebar", () => {
    const html = renderToStaticMarkup(<ThreadListLoading slow={false} />);
    expect(html).toContain("Loading threads");
    expect(html).not.toContain("Waking up");
  });

  it("explains a slow first load as the service waking up", () => {
    const html = renderToStaticMarkup(<ThreadListLoading slow />);
    expect(html).toContain("Loading threads");
    expect(html).toContain("Waking up the service");
  });
});
