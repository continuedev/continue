import { getOffsetDatetime } from "./historyUtils";

describe("getOffsetDatetime", () => {
  test("keeps the wall clock time for half-hour offsets east of UTC", () => {
    const spy = jest
      .spyOn(Date.prototype, "getTimezoneOffset")
      .mockReturnValue(-330);

    const localNoonInIndia = new Date("2026-01-15T06:30:00.000Z");
    const result = getOffsetDatetime(localNoonInIndia);

    expect(result.toISOString()).toBe("2026-01-15T12:00:00.000Z");
    spy.mockRestore();
  });
});
