import { v4 as uuidv4 } from "uuid";

import { Session } from "..";
import { NEW_SESSION_TITLE } from "./constants";
import historyManager, { sessionMatchesWorkspace } from "./history";
import { getSessionFilePath } from "./paths";

const sessionId = uuidv4();
const testSession: Session = {
  history: [],
  title: `${sessionId} title`,
  workspaceDirectory: "workspaceDir",
  sessionId: sessionId,
};

describe("No sessions have been created", () => {
  const testSessionId = "invalid";
  const testSessionPath = getSessionFilePath(testSessionId);

  test("Listing all sessions returns empty list", () => {
    const sessions = historyManager.list({});
    expect(sessions).toEqual([]);
  });

  test("Deleting session throws error", () => {
    expect(() => {
      historyManager.delete(testSessionId);
    }).toThrow(`Session file ${testSessionPath} does not exist`);
  });

  test("Loading session returns default session", () => {
    const session = historyManager.load(testSessionId);
    expect(session).toEqual({
      history: [],
      title: NEW_SESSION_TITLE,
      workspaceDirectory: "",
      sessionId: testSessionId,
    });
  });
});

describe("Full session lifecycle", () => {
  test("Creating and listing a session", () => {
    // save and list
    historyManager.save(testSession);
    const sessions = historyManager.list({});
    const sessionExists = sessions.some(
      (session) => session?.sessionId === testSession.sessionId,
    );
    expect(sessionExists).toBe(true);
  });

  test("Loading session by ID returns correct object", () => {
    const retrievedSession = historyManager.load(testSession.sessionId);
    expect(retrievedSession).toEqual(testSession);
  });

  test("Saving session with new title updates session", () => {
    const modifiedSession = { ...testSession };
    modifiedSession.title = `Edited: ${testSession.title}`;
    historyManager.save(modifiedSession);
    const session = historyManager.load(testSession.sessionId);

    expect(session.title).toBe(modifiedSession.title);
  });

  test("Deleting session", () => {
    historyManager.delete(testSession.sessionId);
    const sessions = historyManager.list({});
    const sessionWasDeleted = sessions.every(
      (session) => session?.sessionId !== testSession.sessionId,
    );
    expect(sessionWasDeleted).toEqual(true);
  });
});

describe("Workspace directory filtering", () => {
  beforeAll(() => {
    historyManager.clearAll();
    historyManager.save({
      history: [],
      title: "Project A session 1",
      workspaceDirectory: "/home/user/project-a",
      sessionId: "ws-a-1",
    });
    historyManager.save({
      history: [],
      title: "Project B session 1",
      workspaceDirectory: "/home/user/project-b",
      sessionId: "ws-b-1",
    });
    historyManager.save({
      history: [],
      title: "Project A session 2",
      workspaceDirectory: "/home/user/project-a",
      sessionId: "ws-a-2",
    });
    historyManager.save({
      history: [],
      title: "No workspace",
      workspaceDirectory: "",
      sessionId: "ws-none",
    });
  });

  afterAll(() => {
    historyManager.clearAll();
  });

  test("Filter sessions by workspace directory", () => {
    const sessions = historyManager.list({
      workspaceDirectory: "/home/user/project-a",
    });
    expect(sessions.length).toBe(2);
    expect(
      sessions.every((s) => s.workspaceDirectory === "/home/user/project-a"),
    ).toBe(true);
  });

  test("Omitting workspace returns all sessions", () => {
    const sessions = historyManager.list({});
    expect(sessions.length).toBe(4);
  });

  test("Workspace filter is case-insensitive", () => {
    const sessions = historyManager.list({
      workspaceDirectory: "/HOME/USER/PROJECT-A",
    });
    expect(sessions.length).toBe(2);
  });

  test("Non-matching workspace returns empty list", () => {
    const sessions = historyManager.list({
      workspaceDirectory: "/home/user/nonexistent",
    });
    expect(sessions.length).toBe(0);
  });

  test("Workspace filter works with limit", () => {
    const sessions = historyManager.list({
      workspaceDirectory: "/home/user/project-a",
      limit: 1,
    });
    expect(sessions.length).toBe(1);
  });

  test("Workspace filter works with limit and offset", () => {
    const sessions = historyManager.list({
      workspaceDirectory: "/home/user/project-a",
      limit: 1,
      offset: 1,
    });
    expect(sessions.length).toBe(1);
    expect(sessions[0].sessionId).toBe("ws-a-1");
  });

  test("Multiple workspace directories match any (multi-root)", () => {
    const sessions = historyManager.list({
      workspaceDirectories: ["/home/user/project-a", "/home/user/project-b"],
    });
    expect(sessions.map((s) => s.sessionId)).toEqual([
      "ws-a-2",
      "ws-b-1",
      "ws-a-1",
    ]);
  });

  test("Empty workspaceDirectories array returns all sessions", () => {
    const sessions = historyManager.list({ workspaceDirectories: [] });
    expect(sessions.length).toBe(4);
  });

  test("Workspace filter ignores trailing slashes", () => {
    const sessions = historyManager.list({
      workspaceDirectories: ["/home/user/project-b/"],
    });
    expect(sessions.map((s) => s.sessionId)).toEqual(["ws-b-1"]);
  });

  test("Sessions without a workspace directory never match a filter", () => {
    const sessions = historyManager.list({ workspaceDirectories: [""] });
    expect(sessions.length).toBe(0);
  });
});

describe("sessionMatchesWorkspace", () => {
  test("matches file URIs case-insensitively", () => {
    expect(
      sessionMatchesWorkspace(
        { workspaceDirectory: "file:///Home/User/Test" },
        ["file:///other", "file:///home/user/test/"],
      ),
    ).toBe(true);
  });

  test("does not match a parent or child directory", () => {
    expect(
      sessionMatchesWorkspace({ workspaceDirectory: "file:///a/b" }, [
        "file:///a",
        "file:///a/b/c",
      ]),
    ).toBe(false);
  });

  test("never matches a session without a workspace directory", () => {
    expect(
      sessionMatchesWorkspace({ workspaceDirectory: "" }, ["file:///a"]),
    ).toBe(false);
  });
});

describe("Saving keeps a session's original workspace", () => {
  const id = uuidv4();
  const session: Session = {
    history: [],
    title: "keeps workspace",
    workspaceDirectory: "file:///home/user/project-a",
    sessionId: id,
  };

  afterAll(() => {
    historyManager.delete(id);
  });

  test("saving from another workspace does not move the session", () => {
    historyManager.save(session);
    historyManager.save({
      ...session,
      title: "edited in another window",
      workspaceDirectory: "file:///home/user/project-b",
    });

    expect(historyManager.load(id).workspaceDirectory).toBe(
      "file:///home/user/project-a",
    );
    const listed = historyManager.list({
      workspaceDirectories: ["file:///home/user/project-a"],
    });
    expect(listed.map((s) => [s.sessionId, s.title])).toContainEqual([
      id,
      "edited in another window",
    ]);
    expect(
      historyManager.list({
        workspaceDirectories: ["file:///home/user/project-b"],
      }),
    ).toHaveLength(0);
  });

  test("a session saved without a workspace adopts the first one it gets", () => {
    const noWsId = uuidv4();
    historyManager.save({
      ...session,
      sessionId: noWsId,
      workspaceDirectory: "",
    });
    historyManager.save({
      ...session,
      sessionId: noWsId,
      workspaceDirectory: "file:///home/user/project-b",
    });
    expect(historyManager.load(noWsId).workspaceDirectory).toBe(
      "file:///home/user/project-b",
    );
    historyManager.delete(noWsId);
  });
});

describe("Many sessions created", () => {
  test("Create 100 sessions and list all", () => {
    for (let i = 0; i < 100; i++) {
      historyManager.save({
        history: [],
        title: `${i}`,
        workspaceDirectory: "workspaceDir",
        sessionId: `${i}`,
      });
    }
    const sessions = historyManager.list({});
    expect(sessions.length).toBe(100);
  });

  test("List 10 sessions, offest by 10", () => {
    const limit = 10;
    const offset = 10;

    const sessions = historyManager.list({ offset: offset, limit: limit });
    // Sessions are now reversed, so newest (99) comes first
    const sessionIds = Array.from({ length: limit }, (_, i) =>
      (99 - offset - i).toString(),
    );
    const isSessionIdInList = (sessionId: string) =>
      sessions.some((session) => session.sessionId === sessionId);
    expect(sessionIds.every(isSessionIdInList)).toBe(true);
  });

  test("List 25 sessions, with no offset", () => {
    const limit = 25;

    const sessions = historyManager.list({ limit: limit });
    // Sessions are now reversed, so newest (99) comes first
    const sessionIds = Array.from({ length: limit }, (_, i) =>
      (99 - i).toString(),
    );

    const isSessionIdInList = (sessionId: string) =>
      sessions.some((session) => session.sessionId === sessionId);
    expect(sessionIds.every(isSessionIdInList)).toBe(true);
  });

  test("List sessions offset by 75", () => {
    const offset = 75;

    const sessions = historyManager.list({ offset: offset });
    const sessionIds = Array.from(
      { length: sessions.length - offset },
      (_, i) => (i + offset).toString(),
    );

    const isSessionIdInList = (sessionId: string) =>
      sessions.some((session) => session.sessionId === sessionId);
    expect(sessionIds.every(isSessionIdInList)).toBe(true);
  });

  test("Delete all sessions", () => {
    let sessions = historyManager.list({});

    for (let session of sessions) {
      historyManager.delete(session.sessionId);
    }
    sessions = historyManager.list({});
    expect(sessions.length).toBe(0);
  });
});
