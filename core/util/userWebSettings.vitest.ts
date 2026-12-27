import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { applyWebSpotlight } from "./userWebSettings";

test("off writes web.spotlight: false and keeps the other web keys", () => {
  const next = applyWebSpotlight(
    { name: "t", version: "1", web: { robots: "respect" } } as any,
    false,
  );
  expect((next as any).web).toEqual({ robots: "respect", spotlight: false });
});

test("on removes the key, and the web section with it when empty", () => {
  const next = applyWebSpotlight(
    { name: "t", version: "1", web: { spotlight: false } } as any,
    true,
  );
  expect(next).toEqual({ name: "t", version: "1" });
});

describe("saveUserWebSpotlight says why it did not save", () => {
  const yaml = () => path.join(dir, "config.yaml");
  const json = () => path.join(dir, "config.json");
  let dir: string;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "web-settings-"));
    vi.stubEnv("CONTINUOUS_GLOBAL_DIR", dir);
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const save = async (enabled: boolean) =>
    (await import("./userWebSettings")).saveUserWebSpotlight(enabled);

  test("saves to config.yaml, and again when nothing changes", async () => {
    fs.writeFileSync(yaml(), "name: t\n");
    expect(await save(false)).toEqual({ saved: true });
    expect(fs.readFileSync(yaml(), "utf8")).toContain("spotlight: false");
    expect(await save(false)).toEqual({ saved: true });
  });

  test("a YAML error is named, and the file is left alone", async () => {
    fs.writeFileSync(yaml(), "name: [t\n");
    const res = await save(false);
    expect(res.saved).toBe(false);
    expect(res.error).toContain("Not editing config.yaml");
    expect(res.error).toContain("Correct the file");
    expect(fs.readFileSync(yaml(), "utf8")).toBe("name: [t\n");
  });

  test("a file that cannot be read is named", async () => {
    fs.mkdirSync(yaml());
    const res = await save(false);
    expect(res.saved).toBe(false);
    expect(res.error).toContain("config.yaml");
    expect(res.error).not.toContain("config.json");
  });

  test("with only config.json, says so and does not rewrite it", async () => {
    const text = '// mine\n{ "models": [] }\n';
    fs.writeFileSync(json(), text);
    const res = await save(false);
    expect(res.saved).toBe(false);
    expect(res.error).toContain("only a config.json");
    expect(fs.readFileSync(json(), "utf8")).toBe(text);
    expect(fs.existsSync(yaml())).toBe(false);
  });
});
