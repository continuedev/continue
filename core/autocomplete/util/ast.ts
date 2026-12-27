// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// web-tree-sitter 0.27 renamed `SyntaxNode` to `Node`.
import type { Node as SyntaxNode, Tree } from "web-tree-sitter";

import type { RangeInFileWithContents } from "../../";
import { getParserForFile } from "../../util/treeSitter";

export type AstPath = SyntaxNode[];

export async function getAst(
  filepath: string,
  fileContents: string,
): Promise<Tree | undefined> {
  const parser = await getParserForFile(filepath);

  if (!parser) {
    return undefined;
  }

  try {
    // web-tree-sitter 0.27 returns `null` when parsing fails.
    const ast = parser.parse(fileContents);
    return ast ?? undefined;
  } catch (_e) {
    return undefined;
  }
}

export function getTreePathAtCursor(
  ast: Tree,
  cursorIndex: number,
): Promise<AstPath> {
  const path = [ast.rootNode];
  while (path[path.length - 1].childCount > 0) {
    let foundChild = false;
    for (const child of path[path.length - 1].children) {
      if (child.startIndex <= cursorIndex && child.endIndex >= cursorIndex) {
        path.push(child);
        foundChild = true;
        break;
      }
    }

    if (!foundChild) {
      break;
    }
  }

  return Promise.resolve(path);
}

export async function getScopeAroundRange(
  range: RangeInFileWithContents,
): Promise<RangeInFileWithContents | undefined> {
  const ast = await getAst(range.filepath, range.contents);
  if (!ast) {
    return undefined;
  }

  const { start: s, end: e } = range.range;
  const lines = range.contents.split("\n");
  const startIndex =
    lines.slice(0, s.line).join("\n").length +
    (lines[s.line]?.slice(s.character).length ?? 0);
  const endIndex =
    lines.slice(0, e.line).join("\n").length +
    (lines[e.line]?.slice(0, e.character).length ?? 0);

  let node = ast.rootNode;
  while (node.childCount > 0) {
    let foundChild = false;
    for (const child of node.children) {
      if (child.startIndex < startIndex && child.endIndex > endIndex) {
        node = child;
        foundChild = true;
        break;
      }
    }

    if (!foundChild) {
      break;
    }
  }

  return {
    contents: node.text,
    filepath: range.filepath,
    range: {
      start: {
        line: node.startPosition.row,
        character: node.startPosition.column,
      },
      end: {
        line: node.endPosition.row,
        character: node.endPosition.column,
      },
    },
  };
}
