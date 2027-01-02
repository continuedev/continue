import { describe, expect, it } from "vitest";
import {
  MCP_TOOL_RESULT_CHAR_CAP,
  mcpToolResultItems,
  mcpToolResultText,
} from "./mcpToolResult";

const jsonBlob = Buffer.from('{"ok":true}', "utf8").toString("base64");
const pngBlob = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]).toString("base64");

function blobResult(resource: Record<string, unknown>) {
  return mcpToolResultItems({
    content: [{ type: "resource", resource }],
  });
}

describe("mcpToolResultItems", () => {
  it("maps image, audio and resource_link to one placeholder each", () => {
    expect(
      mcpToolResultItems({
        content: [
          { type: "image", data: "AAAA", mimeType: "image/png" },
          { type: "audio", data: "AAAA", mimeType: "audio/wav" },
          {
            type: "resource_link",
            name: "spec",
            uri: "file:///tmp/spec.md",
          },
        ],
      }).map((item) => item.content),
    ).toEqual([
      "[image image/png, 3 bytes]",
      "[audio audio/wav, 3 bytes]",
      "spec file:///tmp/spec.md",
    ]);
  });

  it("yields one string item for a blob resource", () => {
    const items = mcpToolResultItems({
      content: [
        {
          type: "resource",
          resource: {
            uri: "file:///tmp/a.bin",
            blob: "AAAA",
            mimeType: "application/octet-stream",
          },
        },
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0].content).toContain("file:///tmp/a.bin");
    expect(items[0].content).not.toContain("undefined");
  });

  it("decodes a JSON blob after stripping MIME parameters and case", () => {
    for (const mimeType of [
      undefined,
      "Application/JSON",
      "application/json; charset=utf-8",
      "application/ld+json; charset=utf-8",
      "TEXT/PLAIN; charset=utf-8",
    ]) {
      const items = blobResult({
        blob: jsonBlob,
        ...(mimeType ? { mimeType } : {}),
      });
      expect(items[0].content).toBe('{"ok":true}');
    }
  });

  it("keeps a missing-MIME PNG as a binary placeholder", () => {
    const items = blobResult({ blob: pngBlob, uri: "file:///tmp/a.png" });
    expect(items[0].content).toContain("Binary resource");
    expect(items[0].content).not.toContain("\uFFFD");
  });

  it("keeps a missing-MIME blob with a NUL as a binary placeholder", () => {
    const items = blobResult({ blob: "AAAA" });
    expect(items[0].content).toContain("Binary resource");
    expect(items[0].content).toContain("application/octet-stream");
  });

  it("keeps invalid missing-MIME base64 as a binary placeholder", () => {
    const items = blobResult({ blob: "!!!" });
    expect(items[0].content).toContain("Binary resource");
    expect(items[0].content).not.toBe("");
  });

  it("keeps image/svg+xml blobs as text", () => {
    const svg = Buffer.from("<svg></svg>", "utf8").toString("base64");
    const items = blobResult({ blob: svg, mimeType: "image/svg+xml" });
    expect(items[0].content).toBe("<svg></svg>");
  });

  it("appends structured JSON when no text item already carries it", () => {
    expect(
      mcpToolResultText({
        content: [{ type: "text", text: "done" }],
        structuredContent: { ok: true },
      }),
    ).toContain('"ok": true');
  });

  it("treats missing content as empty", () => {
    expect(mcpToolResultItems({})).toEqual([]);
  });

  it("leaves a 30_000 character result uncapped", () => {
    const text = "a".repeat(MCP_TOOL_RESULT_CHAR_CAP);
    const items = mcpToolResultItems({
      content: [{ type: "text", text }],
    });
    expect(items).toHaveLength(1);
    expect(items[0].content).toBe(text);
  });

  it("caps a longer result once and notes the cut", () => {
    const text = "a".repeat(MCP_TOOL_RESULT_CHAR_CAP + 100);
    const items = mcpToolResultItems({
      content: [{ type: "text", text }],
    });
    expect(
      items[0].content.startsWith("a".repeat(MCP_TOOL_RESULT_CHAR_CAP)),
    ).toBe(true);
    expect(items[0].content).toContain(
      "(100 characters of MCP tool result truncated)",
    );
    expect(mcpToolResultText({ content: [{ type: "text", text }] })).toContain(
      "(100 characters of MCP tool result truncated)",
    );
  });

  it("caps two long items together and drops later ones", () => {
    const items = mcpToolResultItems({
      content: [
        { type: "text", text: "a".repeat(20_000) },
        { type: "text", text: "b".repeat(20_000) },
        { type: "text", text: "c".repeat(20_000) },
      ],
    });
    expect(items).toHaveLength(2);
    expect(items[0].content).toBe("a".repeat(20_000));
    expect(items[1].content.startsWith("b".repeat(10_000))).toBe(true);
    expect(items[1].content).toContain(
      "(30000 characters of MCP tool result truncated)",
    );
  });
});
