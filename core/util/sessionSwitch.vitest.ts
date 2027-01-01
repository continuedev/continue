import { describe, expect, it } from "vitest";
import {
  modifyAnyConfigWithSharedConfig,
  sharedConfigSchema,
} from "../config/sharedConfig";
import { resolveSessionSwitch, SESSION_SWITCH_OPTIONS } from "./sessionSwitch";

describe("ui.sessionsOnSwitch", () => {
  it("is stop when it is not set or not known", () => {
    expect(resolveSessionSwitch(undefined)).toBe("stop");
    expect(resolveSessionSwitch({})).toBe("stop");
    expect(resolveSessionSwitch({ sessionsOnSwitch: "park" })).toBe("stop");
  });

  it("takes each of the four values from the shared config", () => {
    expect(SESSION_SWITCH_OPTIONS.map((o) => o.value)).toEqual([
      "keep",
      "pause",
      "stop",
      "ask",
    ]);
    for (const { value } of SESSION_SWITCH_OPTIONS) {
      const shared = sharedConfigSchema.parse({ sessionsOnSwitch: value });
      const config = modifyAnyConfigWithSharedConfig({} as any, shared);
      expect(resolveSessionSwitch(config.ui)).toBe(value);
    }
    expect(
      sharedConfigSchema.safeParse({ sessionsOnSwitch: "park" }).success,
    ).toBe(false);
  });

  it("says at Keep that two chats can edit the same files", () => {
    const keep = SESSION_SWITCH_OPTIONS.find((o) => o.value === "keep")!;
    expect(keep.description).toContain("edit the same files");
  });

  it("does not promise at Stop that every way of leaving asks", () => {
    const stop = SESSION_SWITCH_OPTIONS.find((o) => o.value === "stop")!;
    expect(stop.description).toContain("Most ways to leave");
  });
});
