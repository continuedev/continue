import {
  newOutputMeter,
  noteOutput,
  type OutputReading,
} from "core/llm/outputRate.js";
import type { ChatCompletionChunk } from "openai/resources/chat/completions.mjs";

import { reasoningTextOfDelta } from "./reasoning.js";
import type { StreamCallbacks } from "./streamChatResponse.types.js";

/** The status row is handed a reading at most this often. */
export const OUTPUT_READING_INTERVAL_MS = 1000;

/**
 * Where one request's output is counted for the status row's live rate
 * (core/llm/outputRate.ts, the IDE's meter): characters of reasoning, text
 * and tool-call arguments by arrival time, and the provider's running count
 * of completion tokens when a chunk carries one. Counts and times only.
 */
export interface OutputMeterSink {
  /** A chunk of the reply arrived */
  chunk(chunk: ChatCompletionChunk): void;
  /** The reply ended, however it ended: the reading is cleared, once */
  end(): void;
}

function outputCharsOf(chunk: ChatCompletionChunk): number {
  const delta = chunk.choices?.[0]?.delta;
  if (!delta) return 0;
  let chars = typeof delta.content === "string" ? delta.content.length : 0;
  // The reasoning fields are not in the SDK's type
  chars += reasoningTextOfDelta(
    delta as unknown as Record<string, unknown>,
  ).length;
  for (const call of delta.tool_calls ?? []) {
    chars += call.function?.arguments?.length ?? 0;
  }
  return chars;
}

/**
 * The sink for a request, or none when nobody asked for readings (headless
 * runs, `cn serve`). The first output is handed over at once, later output at
 * most once per OUTPUT_READING_INTERVAL_MS; each reading is a copy.
 */
export function outputMeterSinkFor(
  callbacks: StreamCallbacks | undefined,
  now: () => number = Date.now,
): OutputMeterSink | undefined {
  const emit = callbacks?.onOutputReading;
  if (!emit) return undefined;
  const meter = newOutputMeter();
  let last: number | undefined;
  let shown = false;
  return {
    chunk(chunk) {
      const chars = outputCharsOf(chunk);
      const counted = chunk.usage?.completion_tokens;
      // Once output has started, a chunk without any is still data: the
      // reading's time moves on, so no silence is said over it
      if (!chars && !counted && meter.firstAt === undefined) return;
      const t = now();
      noteOutput(meter, t, chars, counted ?? undefined);
      if (meter.firstAt === undefined) return;
      if (last !== undefined && t - last < OUTPUT_READING_INTERVAL_MS) return;
      last = t;
      shown = true;
      emit({ meter: structuredClone(meter), at: t });
    },
    end() {
      if (!shown) return;
      shown = false;
      emit(undefined);
    },
  };
}

const NO_SINK: OutputMeterSink = { chunk() {}, end() {} };

/** The request's sink; one that counts nothing when no row shows the rate. */
export function outputSinkFor(
  callbacks: StreamCallbacks | undefined,
  isHeadless: boolean,
): OutputMeterSink {
  return (isHeadless ? undefined : outputMeterSinkFor(callbacks)) ?? NO_SINK;
}

/**
 * The reading the status row shows, held outside React state so that a new
 * one redraws the row and nothing else (the conversation above it does not
 * render again once a second).
 */
export interface OutputReadingStore {
  get(): OutputReading | undefined;
  set(reading: OutputReading | undefined): void;
  subscribe(listener: () => void): () => void;
}

export function createOutputReadingStore(): OutputReadingStore {
  let reading: OutputReading | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => reading,
    set(next) {
      if (next === reading) return;
      reading = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type { OutputReading };
