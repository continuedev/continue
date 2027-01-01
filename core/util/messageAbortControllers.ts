/**
 * The abort controllers of in-flight requests from the webview, by message
 * id, so that an "abort" message can find the request it names.
 *
 * An entry used to be removed only when its request was aborted. A request
 * that finished normally, which is nearly all of them, left its entry for
 * the life of the extension host.
 */
export class MessageAbortControllers {
  private readonly controllers = new Map<string, AbortController>();
  /** Session each in-flight request belongs to, when the caller named one. */
  private readonly sessions = new Map<string, string | undefined>();
  /**
   * Requests that must finish before Send or Resume. Background summarize
   * and pre-warm are left out: sending already stops those.
   */
  private readonly blocksBusy = new Map<string, boolean>();

  get size(): number {
    return this.controllers.size;
  }

  add(id: string, sessionId?: string, blocksBusy = true): AbortController {
    const controller = new AbortController();
    this.controllers.set(id, controller);
    this.sessions.set(id, sessionId);
    this.blocksBusy.set(id, blocksBusy);
    controller.signal.addEventListener("abort", () =>
      this.release(id, controller),
    );
    return controller;
  }

  /**
   * True when this session has an in-flight request that Send or Resume
   * must wait for, or when an untagged blocking request is running (those
   * still block every session).
   */
  busyFor(sessionId: string): boolean {
    for (const [id, sid] of this.sessions) {
      if (this.blocksBusy.get(id) === false) continue;
      if (sid === undefined || sid === sessionId) return true;
    }
    return false;
  }

  abort(id: string): void {
    this.controllers.get(id)?.abort();
  }

  /** Aborts every in-flight request. Used when the webview is replaced. */
  abortAll(): void {
    for (const controller of this.controllers.values()) {
      controller.abort();
    }
  }

  /** Forgets a finished request, unless its id has been reused since. */
  release(id: string, controller: AbortController): void {
    if (this.controllers.get(id) === controller) {
      this.controllers.delete(id);
      this.sessions.delete(id);
      this.blocksBusy.delete(id);
    }
  }

  /**
   * Passes a stream through unchanged (values, return value, errors, and
   * early return) and releases its controller when the stream ends.
   */
  async *releaseWhenDone<T, TReturn>(
    id: string,
    controller: AbortController,
    stream: AsyncGenerator<T, TReturn>,
  ): AsyncGenerator<T, TReturn> {
    try {
      return yield* stream;
    } finally {
      this.release(id, controller);
    }
  }
}
