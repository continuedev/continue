import "@testing-library/jest-dom/vitest";
import { clearDraftsExcept } from "../drafts";

afterEach(() => {
  vi.clearAllMocks();
  // Each test's store starts in the same session id (INITIAL_SESSION_STATE),
  // so an unsent draft one test left would come back in the next (NI5)
  clearDraftsExcept([]);
});

afterAll(() => {
  vi.resetAllMocks();
});

/*
 * A test that passes its timeout is reported as failed, but its body is not
 * stopped: it runs on beside the tests after it, in the same window, document
 * and React. What it does there is charged to them. Two cases seen on a busy
 * machine: the body of a timed-out test posted its webview message into the
 * next test's editor, and the body of another left React's act() scope open,
 * after which no later render of the file was flushed and eleven tests failed
 * with "Unable to find an element" on an empty page.
 *
 * So once a test of a file has timed out, the rest of that file is not run.
 * The file fails on the test that timed out, which is the one to fix.
 */
let timedOut: string | undefined;
beforeEach((context) => {
  if (timedOut !== undefined) {
    context.skip(
      `not run: "${timedOut}" timed out earlier in this file and its body may still be running in this page. Fix that timeout, then this test runs again.`,
    );
  }
});
afterEach((context) => {
  // vitest aborts a test's signal when the test passes its timeout
  if (context.signal.aborted) timedOut = context.task.name;
});

// Suppress uncaught ProseMirror errors in test environment
window.addEventListener("error", (event) => {
  if (
    event.error?.message?.includes("getClientRects") ||
    event.error?.message?.includes("prosemirror")
  ) {
    event.preventDefault();
    return false;
  }
});

window.addEventListener("unhandledrejection", (event) => {
  if (
    event.reason?.message?.includes("getClientRects") ||
    event.reason?.message?.includes("prosemirror")
  ) {
    event.preventDefault();
    return false;
  }
});

// https://github.com/vitest-dev/vitest/issues/821
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(), // deprecated
    removeListener: vi.fn(), // deprecated
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

// Mock getBoundingClientRect and getClientRects for ProseMirror
Object.defineProperty(Element.prototype, "getClientRects", {
  value: vi.fn(() => ({
    length: 1,
    0: { top: 0, bottom: 20, left: 0, right: 100, width: 100, height: 20 },
    item: () => ({
      top: 0,
      bottom: 20,
      left: 0,
      right: 100,
      width: 100,
      height: 20,
    }),
  })),
});

Object.defineProperty(Element.prototype, "getBoundingClientRect", {
  value: vi.fn(() => ({
    top: 0,
    bottom: 20,
    left: 0,
    right: 100,
    width: 100,
    height: 20,
  })),
});
