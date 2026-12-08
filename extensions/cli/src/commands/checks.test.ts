import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiRequestError, get } from "../util/apiClient.js";
import { gracefulExit } from "../util/exit.js";

import { checks } from "./checks.js";

vi.mock("../util/apiClient.js", () => ({
  get: vi.fn(),
  post: vi.fn(),
  ApiRequestError: class ApiRequestError extends Error {
    status: number;
    statusText: string;
    constructor(status: number, statusText: string, response?: string) {
      super(`API request failed: ${status} ${statusText}`);
      this.name = "ApiRequestError";
      this.status = status;
      this.statusText = statusText;
    }
  },
}));

vi.mock("../util/exit.js", () => ({
  gracefulExit: vi.fn(),
}));

describe("checks command failure handling", () => {
  const mockGet = vi.mocked(get);
  const mockGracefulExit = vi.mocked(gracefulExit);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("exits non-zero instead of swallowing a failed lookup", async () => {
    mockGet.mockRejectedValue(new ApiRequestError(404, "Not Found"));

    await expect(checks("notaurl", undefined)).rejects.toThrow();

    expect(mockGracefulExit).toHaveBeenCalledWith(1);
  });
});
