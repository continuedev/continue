import { describe, expect, it, vi } from "vitest";

// The first import of the app's module graph is transformed cold here: it
// took about 30 s on a loaded machine, past the 5 s default
vi.setConfig({ testTimeout: 120_000 });

/**
 * The modules that add reducer cases from outside `sessionSlice.ts`, loaded
 * together as the app loads them. Pause (`runControl.ts`) and the model pin
 * (`modelPin.ts`) both register a case for `session/newSession`.
 */
describe("the app's runtime cases together", () => {
  it("import together without throwing", async () => {
    await expect(
      Promise.all([
        import("../store"),
        import("./runControl"),
        import("./modelPin"),
        import("./status"),
        import("./statusWriter"),
        import("../thunks/sendSessionInput"),
        import("../../hooks/useRuntimeDrivers"),
        import("../../hooks/useRuntimeRouting"),
      ]),
    ).resolves.toHaveLength(8);
  });

  it("all run on one action: newSession lifts a pause and drops a pin", async () => {
    const { setupStore } = await import("../store");
    const { MockIdeMessenger } = await import("../../context/MockIdeMessenger");
    const { pauseSession, isPaused } = await import("./runControl");
    const { pinChatModel } = await import("./modelPin");
    const { newSession } = await import("../slices/sessionSlice");

    const store = setupStore({ ideMessenger: new MockIdeMessenger() });
    store.dispatch(pinChatModel({ title: "Model X" }));
    store.dispatch(pauseSession());
    expect(store.getState().session.modelTitle).toBe("Model X");
    expect(isPaused(store.getState().session)).toBe(true);

    store.dispatch(newSession());
    expect(store.getState().session.modelTitle).toBeUndefined();
    expect(isPaused(store.getState().session)).toBe(false);
  });
});
