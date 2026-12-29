// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ILLM } from "../..";
import { countTokensAsync } from "../../llm/countTokens";
import { ContinueError, ContinueErrorReason } from "../../util/errors";

/**
 * 読み取り上限の判定に必要な最小限のモデル情報。
 * core の `ILLM` 全体を要求しないため、core の `ConfigHandler` を起動しないクライアント
 * （CLI など）がモデル情報を供給できる。
 */
export type ReadTokenLimitModel = Pick<ILLM, "title" | "contextLength">;

export async function throwIfFileExceedsReadTokenLimit(
  content: string,
  model: ReadTokenLimitModel | null,
) {
  if (model) {
    const tokens = await countTokensAsync(content, model.title);
    const tokenLimit = model.contextLength / 32;
    if (tokens > tokenLimit) {
      throw new ContinueError(
        ContinueErrorReason.FileTooLarge,
        `読み込む予定の範囲が${tokens}トークンと制限の${tokenLimit}トークンより大きいです`,
      );
    }
  }
}
