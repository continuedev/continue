import { describe, expect, it } from "vitest";
import {
  AT_BOTTOM_TOLERANCE,
  scrollVerdict,
  type ScrollSample,
} from "./scrollVerdict";

const box = (scrollTop: number, scrollHeight: number): ScrollSample => ({
  scrollTop,
  scrollHeight,
  clientHeight: 500,
});

describe("scrollVerdict", () => {
  it("is at the bottom within the tolerance, however it got there", () => {
    expect(scrollVerdict(box(0, 1000), box(500, 1000))).toBe("at-bottom");
    expect(
      scrollVerdict(box(500, 1000), box(500 - AT_BOTTOM_TOLERANCE, 1000)),
    ).toBe("at-bottom");
    // clamped to the new maximum after the content shrank
    expect(scrollVerdict(box(900, 1400), box(400, 900))).toBe("at-bottom");
  });

  it("the person scrolling up leaves the bottom", () => {
    expect(scrollVerdict(box(500, 1000), box(300, 1000))).toBe("left-bottom");
    expect(scrollVerdict(box(500, 1000), box(491, 1000))).toBe("left-bottom");
  });

  it("content above shrinking while the reply grows is not the person leaving", () => {
    // A 400px thought folds above the view (anchoring lowers scrollTop) while
    // 600px of answer arrives below: further than the tolerance from the
    // bottom, scrollTop went up, but the content shrank overall
    expect(scrollVerdict(box(900, 1400), box(500, 1390))).toBe("unchanged");
    expect(scrollVerdict(box(900, 1400), box(300, 1000))).toBe("unchanged");
  });

  it("content growing below leaves the view unchanged", () => {
    expect(scrollVerdict(box(500, 1000), box(500, 1600))).toBe("unchanged");
  });

  it("a sub-pixel move is not a scroll up", () => {
    expect(scrollVerdict(box(500, 1000), box(499.5, 1100))).toBe("unchanged");
  });

  it("a person scrolling up while the content also grew still counts", () => {
    expect(scrollVerdict(box(500, 1000), box(300, 1200))).toBe("left-bottom");
  });
});
