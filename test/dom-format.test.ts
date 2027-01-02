/** The small formatters of the panels (web/src/ui/dom.ts): pure, so they are checked without a page. */
import { describe, expect, it } from "vitest";
import { fmtDuration } from "../web/src/ui/dom.js";

describe("fmtDuration", () => {
  it("rounds the whole length: the seconds never read 60", () => {
    expect(fmtDuration(0)).toBe("0:00");
    expect(fmtDuration(59.4)).toBe("0:59");
    // Rounding the seconds alone wrote "0:60" here, and "1:60" for 119.7.
    expect(fmtDuration(59.6)).toBe("1:00");
    expect(fmtDuration(119.7)).toBe("2:00");
    expect(fmtDuration(84.3)).toBe("1:24");
    expect(fmtDuration(826.79)).toBe("13:47");
    expect(fmtDuration(-1)).toBe("0:00");
  });
});
