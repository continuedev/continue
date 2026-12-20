import { getOffsetDatetime } from "./historyUtils";

describe("getOffsetDatetime", () => {
  test.each<[number, string]>([
    [-330, "2026-01-16T00:00:00.000Z"],
    [-345, "2026-01-16T00:15:00.000Z"],
    [210, "2026-01-15T15:00:00.000Z"],
    [0, "2026-01-15T18:30:00.000Z"],
  ])(
    "applies an offset of %i minutes without mutating the date",
    (offset, expected) => {
      const date = new Date("2026-01-15T18:30:00.000Z");
      date.getTimezoneOffset = () => offset;

      expect(getOffsetDatetime(date).toISOString()).toBe(expected);
      expect(date.toISOString()).toBe("2026-01-15T18:30:00.000Z");
    },
  );
});
