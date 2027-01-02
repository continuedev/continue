/**
 * Stops the model when the first token, or a later token, is late.
 * The clocks run on the character stream, before line filters wait for a
 * newline that a stalled model never sends.
 */
export async function* stopOnTokenTimeouts(
  stream: AsyncGenerator<string>,
  firstTokenMs: number,
  interTokenMs: number,
  fullStop: () => void,
): AsyncGenerator<string> {
  const iterator = stream[Symbol.asyncIterator]();
  let seen = false;
  while (true) {
    const wait = seen ? interTokenMs : firstTokenMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), wait);
    });
    const winner = await Promise.race([
      iterator.next().then((r) => ({ tag: "next" as const, r })),
      timeout.then(() => ({ tag: "timeout" as const })),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    if (winner.tag === "timeout") {
      fullStop();
      return;
    }
    if (winner.r.done) return;
    seen = true;
    yield winner.r.value;
  }
}

export async function* stopAfterMaxProcessingTime(
  stream: AsyncGenerator<string>,
  maxTimeMs: number,
  fullStop: () => void,
): AsyncGenerator<string> {
  const startTime = Date.now();

  for await (const chunk of stream) {
    yield chunk;

    if (Date.now() - startTime > maxTimeMs) {
      fullStop();
      return;
    }
  }
}
