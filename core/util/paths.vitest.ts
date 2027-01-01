// File name: paths.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import fs from "node:fs";
import * as path from "path";

import { getContinueGlobalPath, getGlobalContextFilePath } from "./paths";

const NEW_PATH = path.join(getContinueGlobalPath(), "globalContext.json");
const LEGACY_PATH = path.join(
  getContinueGlobalPath(),
  "index",
  "globalContext.json",
);

function cleanup() {
  fs.rmSync(NEW_PATH, { force: true });
  fs.rmSync(path.dirname(LEGACY_PATH), { recursive: true, force: true });
}

beforeEach(cleanup);
afterEach(cleanup);

test("getGlobalContextFilePath returns the file directly under the global dir", () => {
  const filePath = getGlobalContextFilePath();
  expect(filePath).toBe(NEW_PATH);
});

test("getGlobalContextFilePath migrates legacy index/globalContext.json to the new location", () => {
  fs.mkdirSync(path.dirname(LEGACY_PATH), { recursive: true });
  const contents = JSON.stringify({ indexingPaused: true });
  fs.writeFileSync(LEGACY_PATH, contents);

  const filePath = getGlobalContextFilePath();

  expect(filePath).toBe(NEW_PATH);
  expect(fs.existsSync(LEGACY_PATH)).toBe(false);
  expect(fs.readFileSync(NEW_PATH, "utf8")).toBe(contents);
});

test("getGlobalContextFilePath does not overwrite an existing file at the new location", () => {
  fs.mkdirSync(path.dirname(LEGACY_PATH), { recursive: true });
  fs.writeFileSync(LEGACY_PATH, JSON.stringify({ indexingPaused: true }));
  const newContents = JSON.stringify({ indexingPaused: false });
  fs.writeFileSync(NEW_PATH, newContents);

  const filePath = getGlobalContextFilePath();

  expect(filePath).toBe(NEW_PATH);
  expect(fs.readFileSync(NEW_PATH, "utf8")).toBe(newContents);
  // 既存の新ファイルがある場合、旧ファイルは移動しない（上書き防止）
  expect(fs.existsSync(LEGACY_PATH)).toBe(true);
});
