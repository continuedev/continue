import { ContinueErrorReason } from "core/util/errors";
import * as ideUtils from "core/util/ideUtils";
import { beforeEach, describe, expect, it, Mock, vi } from "vitest";
import { applyForEditTool } from "../../redux/thunks/handleApplyStateUpdate";
import { ClientToolExtras } from "./callClientTool";
import { multiEditImpl } from "./multiEditImpl";

vi.mock("uuid", () => ({
  v4: vi.fn(() => "test-uuid"),
}));

vi.mock("core/util/ideUtils", () => ({
  resolveRelativePathInDir: vi.fn(),
}));

vi.mock("../../redux/thunks/handleApplyStateUpdate", () => ({
  applyForEditTool: vi.fn(),
}));

describe("multiEditImpl GUI specific", () => {
  let mockExtras: ClientToolExtras;
  let mockResolveRelativePathInDir: Mock;
  let mockApplyForEditTool: Mock;

  beforeEach(() => {
    vi.clearAllMocks();

    mockResolveRelativePathInDir = vi.mocked(ideUtils.resolveRelativePathInDir);
    mockApplyForEditTool = vi.mocked(applyForEditTool);

    mockExtras = {
      getState: vi.fn(() => ({
        config: { config: { allowAnonymousTelemetry: false } },
      })) as any,
      dispatch: vi.fn() as any,
      ideMessenger: {
        ide: {
          readFile: vi.fn(),
          getWorkspaceDirs: vi.fn().mockResolvedValue(["dir1"]),
        },
        request: vi.fn(),
      } as any,
    };
  });

  describe("filepath validation", () => {
    it("should throw if filepath is missing", async () => {
      await expect(
        multiEditImpl(
          { edits: [{ old_string: "old", new_string: "new" }] },
          "id",
          mockExtras,
        ),
      ).rejects.toThrowError(
        expect.objectContaining({
          reason: ContinueErrorReason.FindAndReplaceMissingFilepath,
        }),
      );
    });

    it("should throw if file does not exist in workspace", async () => {
      mockResolveRelativePathInDir.mockResolvedValue(null);

      await expect(
        multiEditImpl(
          {
            filepath: "nonexistent.txt",
            edits: [{ old_string: "test", new_string: "new" }],
          },
          "id",
          mockExtras,
        ),
      ).rejects.toThrowError(
        expect.objectContaining({
          reason: ContinueErrorReason.FileNotFound,
        }),
      );
    });
  });

  describe("GUI integration", () => {
    beforeEach(() => {
      mockResolveRelativePathInDir.mockResolvedValue(
        "file:///dir/test/file.txt",
      );
    });

    it("should read file from IDE and dispatch edit", async () => {
      mockExtras.ideMessenger.ide.readFile = vi
        .fn()
        .mockResolvedValue("Hello world");

      await multiEditImpl(
        {
          filepath: "file.txt",
          edits: [{ old_string: "Hello", new_string: "Hi" }],
        },
        "id",
        mockExtras,
      );

      expect(mockExtras.ideMessenger.ide.readFile).toHaveBeenCalledWith(
        "file:///dir/test/file.txt",
      );
      expect(mockApplyForEditTool).toHaveBeenCalledWith({
        streamId: "test-uuid",
        toolCallId: "id",
        text: "Hi world",
        filepath: "file:///dir/test/file.txt",
        isSearchAndReplace: true,
      });
    });

    it("refuses to rewrite a file the editor could only read the first 100 KB of", async () => {
      const cut = "a".repeat(100_000);
      mockExtras.ideMessenger.ide.readFile = vi.fn().mockResolvedValue(cut);
      mockExtras.ideMessenger.ide.openFile = vi
        .fn()
        .mockResolvedValue(undefined);
      mockExtras.ideMessenger.ide.getFileStats = vi.fn().mockResolvedValue({
        "file:///dir/test/file.txt": { lastModified: 0, size: 229_380 },
      });

      await expect(
        multiEditImpl(
          {
            filepath: "file.txt",
            edits: [{ old_string: "aaa", new_string: "bbb" }],
          },
          "id",
          mockExtras,
        ),
      ).rejects.toThrowError(
        expect.objectContaining({ reason: ContinueErrorReason.FileTooLarge }),
      );
      expect(mockApplyForEditTool).not.toHaveBeenCalled();
    });

    it("should wrap IDE readFile errors", async () => {
      mockExtras.ideMessenger.ide.readFile = vi
        .fn()
        .mockRejectedValue(new Error("Read failed"));

      await expect(
        multiEditImpl(
          {
            filepath: "file.txt",
            edits: [{ old_string: "test", new_string: "new" }],
          },
          "id",
          mockExtras,
        ),
      ).rejects.toThrow("Read failed");
    });
  });

  describe("return value", () => {
    it("should return structure for async completion", async () => {
      mockResolveRelativePathInDir.mockResolvedValue(
        "file:///dir/test/file.txt",
      );
      mockExtras.ideMessenger.ide.readFile = vi.fn().mockResolvedValue("test");

      const result = await multiEditImpl(
        {
          filepath: "file.txt",
          edits: [{ old_string: "test", new_string: "new" }],
        },
        "id",
        mockExtras,
      );

      expect(result).toEqual({
        respondImmediately: false,
        output: undefined,
      });
    });
  });
});
