import * as fs from "fs";
import * as path from "path";

import historyManager, { newerSessionNotice } from "./history";
import { getSessionLogFilePath, getSessionsFolderPath } from "./paths";

const header = (v: number, id: string) =>
  `${JSON.stringify({ t: "header", format: "continuous-session", v, sessionId: id })}\n`;

describe("a session file from a newer build is left alone (UJ32)", () => {
  it("is not set aside, says so, and is never saved to", () => {
    const id = `newer-${Math.random().toString(36).slice(2)}`;
    const file = getSessionLogFilePath(id);
    const bytes = `${header(99, id)}{"t":"future","x":1}\n`;
    fs.writeFileSync(file, bytes);

    const result = historyManager.loadWithStatus(id);

    expect(result.damaged).toBeUndefined();
    expect(result.newerFormat).toEqual({ version: 99, file });
    expect(result.session.history).toEqual([]);
    const notice = newerSessionNotice(result.newerFormat!);
    expect(notice).toContain("format 99");
    expect(notice).toContain(file);

    // A save from this chat changes nothing on disk
    expect(
      historyManager.save({
        ...result.session,
        title: "typed here",
        history: [
          { message: { role: "user", content: "hello" }, contextItems: [] },
        ],
      }),
    ).toEqual({ rev: null, refused: true });
    expect(
      historyManager.saveDelta({
        sessionId: id,
        baseRev: 0,
        meta: { title: "typed here" },
        items: [],
      } as never),
    ).toEqual({ rev: null, refused: true });
    expect(fs.readFileSync(file, "utf8")).toBe(bytes);
    // and nothing was moved aside
    expect(
      fs.readdirSync(getSessionsFolderPath()).filter((n) => n.startsWith(id)),
    ).toEqual([path.basename(file)]);
  });

  it("reads a file of the current format as before", () => {
    const id = `current-${Math.random().toString(36).slice(2)}`;
    fs.writeFileSync(getSessionLogFilePath(id), header(1, id));
    const result = historyManager.loadWithStatus(id);
    expect(result.newerFormat).toBeUndefined();
    expect(result.damaged).toBeUndefined();
  });
});
