import { describe, expect, it } from "vitest";
import { sessionSlice } from "../slices/sessionSlice";
import { WINDOW_ACTION_TYPES } from "./middleware";
import { NEW_SESSION_TYPE } from "./modelPin";
import { SPELLED_SESSION_ACTION_TYPES } from "./runControl";

/**
 * Modules loaded inside the import cycle through `sessionSlice.ts` cannot
 * read an action creator's `.type` when they load, so they spell the type out.
 * Each spelled type must still name a real action of the slice: a renamed
 * action would otherwise leave a case that never runs, with no error.
 */
const SPELLED: Record<string, readonly string[]> = {
  "middleware.ts WINDOW_ACTION_TYPES": [...WINDOW_ACTION_TYPES],
  "modelPin.ts NEW_SESSION_TYPE": [NEW_SESSION_TYPE],
  "runControl.ts SPELLED_SESSION_ACTION_TYPES": SPELLED_SESSION_ACTION_TYPES,
};

const realTypes = new Set<string>(
  Object.values(sessionSlice.actions).map((creator) => creator.type),
);

describe("action types spelled out as strings", () => {
  for (const [where, types] of Object.entries(SPELLED)) {
    it(`${where} names only real session actions`, () => {
      expect(types.length).toBeGreaterThan(0);
      const unknown = types.filter((t) => !realTypes.has(t));
      expect(unknown).toEqual([]);
    });
  }

  it("each spelled type is the creator's own `.type`", () => {
    const { actions } = sessionSlice;
    expect(NEW_SESSION_TYPE).toBe(actions.newSession.type);
    expect([...SPELLED_SESSION_ACTION_TYPES].sort()).toEqual(
      [
        actions.setInactive.type,
        actions.clearDanglingMessages.type,
        actions.newSession.type,
        actions.requestQueuedMessagesSend.type,
        actions.submitEditorAndInitAtIndex.type,
      ].sort(),
    );
    expect([...WINDOW_ACTION_TYPES].sort()).toEqual(
      [
        actions.newSession.type,
        actions.setLoadingSessionId.type,
        actions.setSessionLoadNotice.type,
        actions.setIsSessionMetadataLoading.type,
        actions.setAllSessionMetadata.type,
        actions.addSessionMetadata.type,
        actions.updateSessionMetadata.type,
        actions.deleteSessionMetadata.type,
      ].sort(),
    );
  });
});
