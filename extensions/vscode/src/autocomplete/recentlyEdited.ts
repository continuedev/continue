// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { RangeInFileWithContents } from "core";
import { getSymbolsForSnippet } from "core/autocomplete/context/ranking";
import type { RecentlyEditedRange } from "core/autocomplete/util/types";
import * as vscode from "vscode";

import type { VsCodeIdeUtils } from "../util/ideUtils";

type VsCodeRecentlyEditedRange = {
  uri: vscode.Uri;
  range: vscode.Range;
} & Omit<RecentlyEditedRange, "filepath" | "range">;

interface VsCodeRecentlyEditedDocument {
  timestamp: number;
  uri: vscode.Uri;
}

export class RecentlyEditedTracker {
  private static staleTime = 1000 * 60 * 2;
  private static maxRecentlyEditedRanges = 3;
  private recentlyEditedRanges: VsCodeRecentlyEditedRange[] = [];

  private recentlyEditedDocuments: VsCodeRecentlyEditedDocument[] = [];
  private static maxRecentlyEditedDocuments = 10;

  constructor(private ideUtils: VsCodeIdeUtils) {
    // TODO merge this and re-enable https://github.com/continuedev/continue/pull/8364
    // vscode.workspace.onDidChangeTextDocument((event) => {
    //   event.contentChanges.forEach((change) => {
    //     const editedRange = {
    //       uri: event.document.uri,
    //       range: new vscode.Range(
    //         new vscode.Position(change.range.start.line, 0),
    //         new vscode.Position(change.range.end.line + 1, 0),
    //       ),
    //       timestamp: Date.now(),
    //     };
    //     this.insertRange(editedRange);
    //   });
    //   this.insertDocument(event.document.uri);
    // });
    // setInterval(() => {
    //   this.removeOldEntries();
    // }, 1000 * 15);
  }

  private async insertRange(
    editedRange: Omit<VsCodeRecentlyEditedRange, "lines" | "symbols">,
  ): Promise<void> {
    if (editedRange.uri.scheme !== "file") {
      return;
    }

    // Check for overlap with any existing ranges
    for (let i = 0; i < this.recentlyEditedRanges.length; i++) {
      let range = this.recentlyEditedRanges[i];
      if (range.range.intersection(editedRange.range)) {
        const union = range.range.union(editedRange.range);
        const contents = await this._getContentsForRange({
          ...range,
          range: union,
        });
        range = {
          ...range,
          range: union,
          lines: contents.split("\n"),
          symbols: getSymbolsForSnippet(contents),
        };
        this.recentlyEditedRanges[i] = range;
        return;
      }
    }

    // Otherwise, just add the new and maintain max size
    const contents = await this._getContentsForRange(editedRange);
    const newLength = this.recentlyEditedRanges.unshift({
      ...editedRange,
      lines: contents.split("\n"),
      symbols: getSymbolsForSnippet(contents),
    });
    if (newLength >= RecentlyEditedTracker.maxRecentlyEditedRanges) {
      this.recentlyEditedRanges = this.recentlyEditedRanges.slice(
        0,
        RecentlyEditedTracker.maxRecentlyEditedRanges,
      );
    }
  }

  private insertDocument(uri: vscode.Uri): void {
    // Don't add a duplicate
    if (this.recentlyEditedDocuments.some((doc) => doc.uri === uri)) {
      return;
    }

    const newLength = this.recentlyEditedDocuments.unshift({
      uri,
      timestamp: Date.now(),
    });
    if (newLength >= RecentlyEditedTracker.maxRecentlyEditedDocuments) {
      this.recentlyEditedDocuments = this.recentlyEditedDocuments.slice(
        0,
        RecentlyEditedTracker.maxRecentlyEditedDocuments,
      );
    }
  }

  private removeOldEntries() {
    this.recentlyEditedRanges = this.recentlyEditedRanges.filter(
      (entry) => entry.timestamp > Date.now() - RecentlyEditedTracker.staleTime,
    );
  }

  private async _getContentsForRange(
    entry: Omit<VsCodeRecentlyEditedRange, "lines" | "symbols">,
  ): Promise<string> {
    const content = await this.ideUtils.readFile(entry.uri);
    if (content === null) {
      return "";
    }
    return content
      .toString()
      .split("\n")
      .slice(entry.range.start.line, entry.range.end.line + 1)
      .join("\n");
  }

  public getRecentlyEditedRanges(): Promise<RecentlyEditedRange[]> {
    return Promise.resolve(
      this.recentlyEditedRanges.map((entry) => {
        return {
          ...entry,
          filepath: entry.uri.toString(),
        };
      }),
    );
  }

  public async getRecentlyEditedDocuments(): Promise<
    RangeInFileWithContents[]
  > {
    const results = await Promise.all(
      this.recentlyEditedDocuments.map(async (entry) => {
        try {
          const contents = await vscode.workspace.fs
            .readFile(entry.uri)
            .then((content) => content.toString());
          const lines = contents.split("\n");

          return {
            filepath: entry.uri.toString(),
            contents,
            range: {
              start: { line: 0, character: 0 },
              end: {
                line: lines.length - 1,
                character: lines[lines.length - 1].length,
              },
            },
          };
        } catch (_e) {
          return null;
        }
      }),
    );

    return results.filter((result) => result !== null);
  }
}
