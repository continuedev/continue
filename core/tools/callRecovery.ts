/**
 * What the product changed about a tool call before running it: the record
 * kept on the call's state (`ToolCallState.recoveries`) and the words the
 * editor's badge and the terminal's line show for it.
 *
 * Every summary is display text: masked like the call's arguments are
 * (permissions/displayMask.ts) and clipped. Nothing here is fed back into a
 * call, a rule or a request. Pure, so the GUI bundles it.
 */
import type { ToolArgRepair, ToolCallRecovery } from "..";
import { maskJsonTextForDisplay } from "./permissions/displayJsonText";
import { maskNamedForDisplay } from "./permissions/displayMask";

/** How much of a value a summary keeps. */
export const RECOVERY_SUMMARY_CHARS = 160;

/**
 * The start of the id of a call recovered from text. The same value as
 * `RECOVERED_CALL_ID_PREFIX` in openai-adapters, which the GUI cannot import
 * (callRecovery.vitest.ts fails when they differ).
 */
export const RECOVERED_ID_PREFIX = "recovered_";

function clip(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > RECOVERY_SUMMARY_CHARS
    ? `${line.slice(0, RECOVERY_SUMMARY_CHARS)}...`
    : line;
}

/** A value as a person is shown it, with `name` counting for what is secret. */
function shown(name: string, value: unknown): string {
  // Argument text inside a string hides by the names written in it
  const read =
    typeof value === "string" && /^\s*[{[]/.test(value)
      ? maskJsonTextForDisplay(value)
      : value;
  const masked = (
    maskNamedForDisplay({ [name]: read }) as Record<string, unknown>
  )[name];
  return JSON.stringify(masked) ?? "undefined";
}

/** The call's arguments, masked, as one line. */
function shownArguments(args: unknown): string {
  return clip(JSON.stringify(maskNamedForDisplay(args)) ?? "undefined");
}

/** The record for a call the model wrote as text, or nothing for any other. */
export function textCallRecovery(
  toolCallId: string | undefined,
  toolName: string,
): ToolCallRecovery[] {
  if (!toolCallId?.startsWith(RECOVERED_ID_PREFIX)) return [];
  return [
    {
      kind: "text-call",
      before: "text in the reply",
      after: clip(`a call to ${toolName}`),
    },
  ];
}

export function toolNameRecovery(from: string, to: string): ToolCallRecovery {
  return { kind: "tool-name", before: clip(from), after: clip(to) };
}

/** Argument text that was not valid JSON, and what was read from it. */
export function jsonRecovery(raw: string, args: unknown): ToolCallRecovery {
  return {
    kind: "json",
    before: clip(maskJsonTextForDisplay(raw)),
    after: shownArguments(args),
  };
}

/** One record for each value read as the type the tool's schema declares. */
export function argumentTypeRecoveries(
  repairs: readonly ToolArgRepair[],
): ToolCallRecovery[] {
  return repairs.map(({ argument, from, to }) => ({
    kind: "argument-type" as const,
    // An object sent where the tool takes text: `from` is that text
    before: clip(
      `${argument}: ${from === to ? "an object or list" : shown(argument, from)}`,
    ),
    after: clip(
      `${argument}: ${from === to ? "its JSON text" : shown(argument, to)}`,
    ),
  }));
}

/** Whether two values are the same, whatever order their keys are in. */
function sameValue(a: unknown, b: unknown): boolean {
  const text = (value: unknown) =>
    JSON.stringify(value, (_key, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)),
          )
        : v,
    );
  return text(a) === text(b);
}

/** Arguments moved or renamed into the shape the tool takes. */
export function argumentShapeRecoveries(
  before: unknown,
  after: unknown,
): ToolCallRecovery[] {
  if (sameValue(before, after)) return [];
  return [
    {
      kind: "argument-shape",
      before: shownArguments(before),
      after: shownArguments(after),
    },
  ];
}

/** Arguments a PreToolUse hook replaced; nothing when it sent them back. */
export function hookRecovery(
  before: unknown,
  after: unknown,
): ToolCallRecovery[] {
  if (sameValue(before, after)) return [];
  return [
    {
      kind: "hook",
      before: shownArguments(before),
      after: shownArguments(after),
    },
  ];
}

/** `existing` with each of `more` that is not already there. */
export function withRecoveries(
  existing: readonly ToolCallRecovery[] | undefined,
  more: readonly ToolCallRecovery[],
): ToolCallRecovery[] {
  const all = [...(existing ?? [])];
  for (const next of more) {
    if (
      !all.some(
        (r) =>
          r.kind === next.kind &&
          r.before === next.before &&
          r.after === next.after,
      )
    ) {
      all.push(next);
    }
  }
  return all;
}

/** What one record says, in plain words. */
export function describeRecovery({
  kind,
  before,
  after,
}: ToolCallRecovery): string {
  switch (kind) {
    case "text-call":
      return `The model wrote this call as text. It was made into ${after}.`;
    case "tool-name":
      return `The model asked for ${before}, which is not a tool here. It was taken as ${after}.`;
    case "json":
      return `The arguments were not valid JSON: ${before} was read as ${after}.`;
    case "argument-type":
      return `An argument was changed to the type the tool takes: ${before} became ${after}.`;
    case "argument-shape":
      return `The arguments were rearranged into the shape the tool takes: ${before} became ${after}.`;
    case "hook":
      return `A hook you configured changed the arguments: ${before} became ${after}.`;
  }
}

const SHORT: Record<ToolCallRecovery["kind"], string> = {
  "text-call": "written as text",
  "tool-name": "tool name",
  json: "invalid JSON",
  "argument-type": "argument type",
  "argument-shape": "argument shape",
  hook: "changed by a hook",
};

/** One line for the terminal, without the values where there are several. */
export function recoveryLine(recoveries: readonly ToolCallRecovery[]): string {
  if (recoveries.length === 1) {
    const [{ kind, before, after }] = recoveries;
    return kind === "text-call"
      ? "Recovered: written as text, read as a call"
      : `Recovered (${SHORT[kind]}): ${before} -> ${after}`;
  }
  const kinds = [...new Set(recoveries.map((r) => SHORT[r.kind]))];
  return `Recovered: ${kinds.join(", ")}`;
}
