import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createAuthMiddleware,
  getServeAuthToken,
  getServeHost,
} from "./serveSecurity.js";

describe("serveSecurity", () => {
  beforeEach(() => {
    vi.stubEnv("CONTINUE_SERVER_HOST", undefined);
    vi.stubEnv("CONTINUE_SERVER_TOKEN", undefined);
    vi.stubEnv("CONTINUE_ALLOW_UNAUTHENTICATED", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("defaults host to 127.0.0.1", () => {
    expect(getServeHost({})).toBe("127.0.0.1");
    vi.stubEnv("CONTINUE_SERVER_HOST", "::1");
    expect(getServeHost({})).toBe("::1");
    expect(getServeHost({ host: "0.0.0.0" })).toBe("0.0.0.0");
  });

  it("handles getServeAuthToken correctly", () => {
    expect(getServeAuthToken({ auth: false })).toBeNull();
    expect(getServeAuthToken({ authToken: "custom-secret" })).toBe(
      "custom-secret",
    );
    vi.stubEnv("CONTINUE_API_KEY", "account-key");
    const generated = getServeAuthToken({});
    expect(generated).not.toBe("account-key");
    vi.stubEnv("CONTINUE_SERVER_TOKEN", "server-key");
    expect(getServeAuthToken({})).toBe("server-key");
    expect(generated!.length).toBeGreaterThan(16);
  });

  it("creates middleware that verifies authorization", () => {
    const middleware = createAuthMiddleware("test-secret");

    const unauthReq: any = { headers: {}, query: { token: "test-secret" } };
    const resMock: any = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const nextMock = vi.fn();

    middleware(unauthReq, resMock, nextMock);
    expect(resMock.status).toHaveBeenCalledWith(401);
    expect(nextMock).not.toHaveBeenCalled();

    const authReq: any = {
      headers: { authorization: "Bearer test-secret" },
      query: {},
    };
    middleware(authReq, resMock, nextMock);
    expect(nextMock).toHaveBeenCalledOnce();

    middleware(
      { headers: { "x-continue-token": "test-secret" } } as any,
      resMock,
      nextMock,
    );
    expect(nextMock).toHaveBeenCalledTimes(2);
  });
});
