// File name: serve.monitor.ts
// © 2026 Schwarzemona All rights reserved.

const DETAIL_MAX_LENGTH = 140;

function collapseMonitorText(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
}

function truncateMonitorText(
  value: string,
  maxLength = DETAIL_MAX_LENGTH,
): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, Math.max(0, maxLength - 3))}...`;
}

function stringifyMonitorValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof Error) {
    return value.message;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }

  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "[unserializable]";
  }
}

export function formatServeMonitorUser(message: string): string {
  return `[serve:user] ${message}`;
}

export function formatServeMonitorAssistant(content: string): string {
  return `[serve:assistant] ${content}`;
}

export function formatServeMonitorToolStart(
  toolName: string,
  args?: unknown,
): string {
  const detail = stringifyMonitorValue(args);
  if (!detail) {
    return `[serve:tool:start] ${toolName}`;
  }
  return `[serve:tool:start] ${toolName} ${truncateMonitorText(
    collapseMonitorText(detail),
  )}`;
}

export function formatServeMonitorToolResult(
  toolName: string,
  status: string,
  result?: string,
): string {
  return `[serve:tool:result] ${toolName} ${status} (${result?.length ?? 0} chars)`;
}

export function formatServeMonitorToolError(
  toolName: string | undefined,
  error: string,
): string {
  return `[serve:tool:error] ${toolName ?? "tool"} ${truncateMonitorText(
    collapseMonitorText(error),
  )}`;
}

export function formatServeMonitorSystem(message: string): string {
  return `[serve:system] ${message}`;
}

export function formatServeMonitorPermission(
  toolName: string,
  requestId: string,
): string {
  return `[serve:permission] tool=${toolName} requestId=${requestId} approveWith=POST /permission`;
}
