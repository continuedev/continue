// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import {
  convertLegacyModeFlags,
  buildPermissionOverrides,
  processCommandFlags,
} from "./flagProcessor.js";
import { isAutoCompactionEnabled } from "../util/autoCompactionFlag.js";

describe("convertLegacyModeFlags", () => {
  test("should return 'plan' when readonly is true", () => {
    expect(convertLegacyModeFlags(true, false)).toBe("plan");
  });

  test("should return 'auto' when auto is true", () => {
    expect(convertLegacyModeFlags(false, true)).toBe("auto");
  });

  test("should return undefined when both flags are false", () => {
    expect(convertLegacyModeFlags(false, false)).toBeUndefined();
  });

  test("should return undefined when no flags provided", () => {
    expect(convertLegacyModeFlags()).toBeUndefined();
  });

  test("should throw error when both readonly and auto are true", () => {
    expect(() => convertLegacyModeFlags(true, true)).toThrow(
      "Cannot use both --readonly and --auto flags together",
    );
  });
});

describe("buildPermissionOverrides", () => {
  test("should build permission overrides with all parameters", () => {
    const result = buildPermissionOverrides(
      ["readFile"],
      ["writeFile"],
      ["runTerminalCommand"],
      "plan",
    );

    expect(result).toEqual({
      allow: ["readFile"],
      ask: ["writeFile"],
      exclude: ["runTerminalCommand"],
      mode: "plan",
    });
  });

  test("should handle undefined parameters", () => {
    const result = buildPermissionOverrides();

    expect(result).toEqual({
      allow: undefined,
      ask: undefined,
      exclude: undefined,
      mode: undefined,
    });
  });

  test("should handle partial parameters", () => {
    const result = buildPermissionOverrides(["readFile"], undefined, ["Write"]);

    expect(result).toEqual({
      allow: ["readFile"],
      ask: undefined,
      exclude: ["Write"],
      mode: undefined,
    });
  });
});

describe("processCommandFlags", () => {
  test("should process readonly flag correctly", () => {
    const result = processCommandFlags({
      readonly: true,
      allow: ["readFile"],
      exclude: ["Write"],
    });

    expect(result).toEqual({
      mode: "plan",
      autoCompactEnabled: true,
      permissionOverrides: {
        allow: ["readFile"],
        ask: undefined,
        exclude: ["Write"],
        mode: "plan",
      },
    });
  });

  test("should process auto flag correctly", () => {
    const result = processCommandFlags({
      auto: true,
      ask: ["writeFile"],
    });

    expect(result).toEqual({
      mode: "auto",
      autoCompactEnabled: true,
      permissionOverrides: {
        allow: undefined,
        ask: ["writeFile"],
        exclude: undefined,
        mode: "auto",
      },
    });
  });

  test("should handle no mode flags", () => {
    const result = processCommandFlags({
      allow: ["readFile", "searchCode"],
    });

    expect(result).toEqual({
      mode: undefined,
      autoCompactEnabled: true,
      permissionOverrides: {
        allow: ["readFile", "searchCode"],
        ask: undefined,
        exclude: undefined,
        mode: undefined,
      },
    });
  });

  test("should throw error for conflicting flags", () => {
    expect(() =>
      processCommandFlags({
        readonly: true,
        auto: true,
      }),
    ).toThrow("Cannot use both --readonly and --auto flags together");
  });

  test("should handle empty options", () => {
    const result = processCommandFlags({});

    expect(result).toEqual({
      mode: undefined,
      autoCompactEnabled: true,
      permissionOverrides: {
        allow: undefined,
        ask: undefined,
        exclude: undefined,
        mode: undefined,
      },
    });
  });

  test("should disable auto compaction for --no-auto-compact", () => {
    const result = processCommandFlags({ autoCompact: false });

    expect(result.autoCompactEnabled).toBe(false);
    // 処理直後は実行時フラグも無効化されている
    expect(isAutoCompactionEnabled()).toBe(false);
  });

  test("should keep auto compaction enabled by default", () => {
    expect(processCommandFlags({}).autoCompactEnabled).toBe(true);
    expect(isAutoCompactionEnabled()).toBe(true);
  });
});
