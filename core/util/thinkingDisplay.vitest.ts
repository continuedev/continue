import { describe, expect, it } from "vitest";
import {
  modifyAnyConfigWithSharedConfig,
  sharedConfigSchema,
} from "../config/sharedConfig";
import {
  resolveThinkingDisplay,
  THINKING_DISPLAY_DEFAULT,
  THINKING_DISPLAY_OPTIONS,
  thinkingDefaultOpen,
} from "./thinkingDisplay";

describe("resolveThinkingDisplay", () => {
  it("is live when nothing is set", () => {
    expect(THINKING_DISPLAY_DEFAULT).toBe("live");
    expect(resolveThinkingDisplay(undefined)).toBe("live");
    expect(resolveThinkingDisplay({})).toBe("live");
  });

  it("reads the older keepThinkingExpanded: true as expanded", () => {
    expect(resolveThinkingDisplay({ keepThinkingExpanded: true })).toBe(
      "expanded",
    );
    expect(resolveThinkingDisplay({ keepThinkingExpanded: false })).toBe(
      "live",
    );
  });

  it("lets thinkingDisplay win over keepThinkingExpanded", () => {
    expect(
      resolveThinkingDisplay({
        thinkingDisplay: "collapsed",
        keepThinkingExpanded: true,
      }),
    ).toBe("collapsed");
  });

  it("ignores a value it does not know", () => {
    expect(resolveThinkingDisplay({ thinkingDisplay: "open" })).toBe("live");
  });

  it("offers each mode once", () => {
    expect(THINKING_DISPLAY_OPTIONS.map((o) => o.value)).toEqual([
      "live",
      "collapsed",
      "expanded",
    ]);
  });
});

describe("thinkingDefaultOpen", () => {
  it("opens live thinking while it streams and while it is the latest thought", () => {
    expect(thinkingDefaultOpen("live", true)).toBe(true);
    expect(thinkingDefaultOpen("live", false, true)).toBe(true);
    expect(thinkingDefaultOpen("live", false, false)).toBe(false);
    expect(thinkingDefaultOpen("live", false)).toBe(false);
  });

  it("keeps collapsed folded and expanded open either way", () => {
    for (const inProgress of [true, false]) {
      for (const isLatest of [true, false]) {
        expect(thinkingDefaultOpen("collapsed", inProgress, isLatest)).toBe(
          false,
        );
        expect(thinkingDefaultOpen("expanded", inProgress, isLatest)).toBe(
          true,
        );
      }
    }
  });
});

describe("thinkingDisplay in the shared config", () => {
  it("accepts the three modes and nothing else", () => {
    for (const value of ["live", "collapsed", "expanded"]) {
      expect(
        sharedConfigSchema.safeParse({ thinkingDisplay: value }).success,
      ).toBe(true);
    }
    expect(
      sharedConfigSchema.safeParse({ thinkingDisplay: "open" }).success,
    ).toBe(false);
  });

  it("is copied to ui.thinkingDisplay", () => {
    const config = modifyAnyConfigWithSharedConfig({ ui: {} } as any, {
      thinkingDisplay: "collapsed",
    });
    expect(config.ui?.thinkingDisplay).toBe("collapsed");
  });
});
