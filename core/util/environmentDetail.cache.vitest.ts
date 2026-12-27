import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ count: 0 }));

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return {
    ...real,
    readFileSync: ((...args: Parameters<typeof real.readFileSync>) => {
      reads.count++;
      return real.readFileSync(...args);
    }) as typeof real.readFileSync,
  };
});

import { readUserEnvironmentDetail } from "./environmentDetail";

describe("environment.detail of config.yaml is read once per change", () => {
  let dir: string;
  let file: string;
  const write = (detail: string) =>
    fs.writeFileSync(file, `environment:\n  detail: ${detail}\n`);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "env-detail-"));
    file = path.join(dir, "config.yaml");
    reads.count = 0;
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("does not read an unchanged file again, and sees a change", () => {
    write("minimal");
    expect(readUserEnvironmentDetail(file)).toBe("minimal");
    expect(readUserEnvironmentDetail(file)).toBe("minimal");
    expect(reads.count).toBe(1);

    write("full");
    expect(readUserEnvironmentDetail(file)).toBe("full");
    expect(reads.count).toBe(2);

    fs.rmSync(file);
    expect(readUserEnvironmentDetail(file)).toBeUndefined();
  });
});
