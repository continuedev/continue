/** Core's count of the last compiled prompt, by session. Runtime only. */
const lastCompiled = new Map<string, number>();

export function noteCompiledPromptTokens(
  sessionId: string,
  tokens: number | undefined,
): void {
  if (!sessionId || tokens === undefined || !(tokens > 0)) return;
  lastCompiled.set(sessionId, tokens);
}

export function compiledPromptTokensFor(sessionId: string): number | undefined {
  return lastCompiled.get(sessionId);
}

/** For tests. */
export function resetCompiledPromptTokens(): void {
  lastCompiled.clear();
}
