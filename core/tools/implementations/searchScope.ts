// File name: searchScope.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * grep_search / file_glob_search の無一致時に添える、検索範囲に関する案内。
 *
 * ripgrep は .gitignore と隠しファイル規則で降下を止めるが、dirPath で明示した
 * ディレクトリ自体は ignore 規則の配下でも走査される（実測）。
 * ただし上位の `.continue` だけでは不可で、除外規則より下の階層
 * （例 `.continue/knowledge`）を指定する必要がある。
 */
export const SEARCH_SCOPE_NOTE =
  ".gitignoreで無視されるファイルと隠しファイル・機密ファイルは検索対象外です。それらを検索したい場合は dirPath にそのディレクトリを明示してください。";
