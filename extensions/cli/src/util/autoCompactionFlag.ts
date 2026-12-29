// File name: autoCompactionFlag.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * 自動圧縮(auto compaction)の on/off を保持する設定。
 * GUI の `experimental.autoCompactConversation` に対応する CLI 側の一覧で、
 * `--no-auto-compact` フラグで off にする(既定は on)。
 */
let autoCompactionEnabled = true;

export function setAutoCompactionEnabled(enabled: boolean): void {
  autoCompactionEnabled = enabled;
}

export function isAutoCompactionEnabled(): boolean {
  return autoCompactionEnabled;
}
