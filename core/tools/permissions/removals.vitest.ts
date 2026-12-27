import { describe, expect, it } from "vitest";

import { listEffectiveRules } from "./effectiveRules";
import {
  DEFAULT_POLICY_LEVELS,
  POLICY_LEVELS,
  POLICY_PRESET_ORDER,
} from "./policy";
import {
  LEVEL_REMOVES,
  levelReadsRules,
  presetRemovals,
  removalLines,
  removalNote,
  removedProtections,
  SANDBOX_SKIP_TEXT,
} from "./removals";
import { builtinForPreset } from "./safetyDegrees";

const at = (level: "manual" | "cautious" | "permissive" | "idgaf") => ({
  ...DEFAULT_POLICY_LEVELS,
  context: level,
  tools: level,
  edits: level,
});

describe("what a level removes", () => {
  it("has a row for every level", () => {
    expect(Object.keys(LEVEL_REMOVES).sort()).toEqual(
      [...POLICY_LEVELS].sort(),
    );
    expect(LEVEL_REMOVES.manual).toEqual([]);
    expect(LEVEL_REMOVES.cautious).toEqual([]);
    expect(LEVEL_REMOVES.automatic).toEqual(["your-answer"]);
    expect(LEVEL_REMOVES.permissive).toEqual(["asking"]);
    expect(LEVEL_REMOVES.idgaf).toEqual(["asking", "your-rules"]);
  });

  it("says which level leaves your rules unread", () => {
    expect(POLICY_LEVELS.filter((l) => !levelReadsRules(l))).toEqual(["idgaf"]);
    expect(levelReadsRules(undefined)).toBe(true);
  });

  it("removes nothing at Manual and Cautious with every check on", () => {
    for (const level of ["manual", "cautious"] as const) {
      const r = removedProtections(at(level), {});
      expect(r.levels).toEqual([]);
      expect(r.checksOff).toEqual([]);
    }
    expect(removalNote(removedProtections(at("manual"), {}))).toBeUndefined();
  });

  it("names the areas, their level and what is removed", () => {
    expect(removalLines(removedProtections(DEFAULT_POLICY_LEVELS, {}))).toEqual(
      [
        "Context use (Permissive): calls that no rule or safety check stops run without asking you.",
        "Safety checks: none is switched off.",
        SANDBOX_SKIP_TEXT,
      ],
    );
    expect(
      removalLines(
        removedProtections(at("idgaf"), { "protect-secrets": false }),
      ),
    ).toEqual([
      "Context use (IDGAF), Tool use (IDGAF), File edits (IDGAF): calls that no rule or safety check stops run without asking you.",
      "Context use (IDGAF), Tool use (IDGAF), File edits (IDGAF): your Never, Ask and floor rules are not read.",
      "Safety checks switched off (1): Ask before touching credentials.",
      SANDBOX_SKIP_TEXT,
    ]);
  });

  it("reads a Web level of its own, and only the areas asked about", () => {
    const levels = { ...at("cautious"), web: "idgaf" as const };
    expect(removedProtections(levels, {}).levels[0].areas).toEqual([
      "Web (IDGAF)",
    ]);
    expect(removedProtections(levels, {}, ["tools"]).levels).toEqual([]);
  });

  it("does not count an opt-in rule or the repeat note as a removed check", () => {
    const r = removedProtections(at("manual"), {
      "steer-repeated-calls": false,
      "check-shell-commands": false,
    });
    expect(r.checksOff).toEqual([]);
  });

  it("derives each preset from its levels and safety degree", () => {
    for (const name of POLICY_PRESET_ORDER) {
      const off = Object.keys(builtinForPreset(name)).sort();
      expect(
        presetRemovals(name)
          .checksOff.map((c) => c.id)
          .sort(),
      ).toEqual(off);
    }
    expect(presetRemovals("careful").checksOff).toEqual([]);
    expect(presetRemovals("handsOff").checksOff.length).toBeGreaterThan(0);
    expect(presetRemovals("idgaf").levels.map((l) => l.id)).toEqual([
      "asking",
      "your-rules",
    ]);
  });

  it("is a short note for a prompt: unread rules and checks off, not the level's own open door", () => {
    expect(
      removalNote(removedProtections(DEFAULT_POLICY_LEVELS, {})),
    ).toBeUndefined();
    expect(
      removalNote(
        removedProtections(at("manual"), { "ask-large-change": false }),
      ),
    ).toBe(
      "Removed by your settings: safety check: Ask before a large change.",
    );
    expect(
      removalNote(
        removedProtections(at("idgaf"), builtinForPreset("idgaf"), ["tools"]),
      ),
    ).toMatch(
      /^Removed by your settings: your Never, Ask and floor rules; \d+ safety checks\.$/,
    );
  });
});

describe("where a built-in rule's switch was set", () => {
  const rows = (builtin?: Record<string, boolean>) =>
    Object.values(
      listEffectiveRules({ ...(builtin ? { builtin } : {}) }).areas,
    ).flatMap((a) => a.builtins);

  it("is default unless permissions.yaml names the rule", () => {
    expect(rows().every((b) => b.setBy === "default")).toBe(true);
    const set = rows({
      "ask-large-change": false,
      "ask-unknown-host": true,
    });
    expect(set.find((b) => b.id === "ask-large-change")).toMatchObject({
      on: false,
      setBy: "permissions-yaml",
    });
    expect(set.find((b) => b.id === "ask-unknown-host")).toMatchObject({
      on: true,
      setBy: "permissions-yaml",
    });
  });
});
