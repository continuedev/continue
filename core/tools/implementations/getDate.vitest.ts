// File name: getDate.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import type { ToolExtras } from "../..";
import { getDateImpl } from "./getDate";

const noExtras = {} as ToolExtras;

test("getDateImpl returns a local ISO 8601 timestamp with offset", async () => {
  const [item] = await getDateImpl({}, noExtras);
  expect(item.name).toBe("現在の日時");
  expect(item.content).toMatch(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2} \(.+\)$/,
  );
});

test("getDateImpl timestamp points to the current moment", async () => {
  const before = Date.now();
  const [item] = await getDateImpl({}, noExtras);
  const after = Date.now();
  const parsed = Date.parse(item.content.split(" ")[0]);
  expect(parsed).toBeGreaterThanOrEqual(before - 1000);
  expect(parsed).toBeLessThanOrEqual(after + 1000);
});

test("getDateImpl description contains the resolved time zone", async () => {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [item] = await getDateImpl({}, noExtras);
  expect(item.description).toContain(timeZone);
  expect(item.content).toContain(`(${timeZone})`);
});
