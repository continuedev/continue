// File name: getDate.ts
// © 2026 Schwarzemona All rights reserved.
import type { ToolImpl } from ".";

/** Date を ローカルタイムゾーンの壁時計時刻による ISO 8601 文字列へ整形する。 */
function toLocalIso(date: Date): string {
  const pad = (n: number, width = 2): string =>
    String(Math.abs(n)).padStart(width, "0");

  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  // タイムゾーンオフセットを適用した「壁時計時刻」としての Date
  const local = new Date(date.getTime() + offsetMinutes * 60_000);

  return (
    `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}` +
    `T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(offsetMinutes) / 60))}:${pad(Math.abs(offsetMinutes) % 60)}`
  );
}

export const getDateImpl: ToolImpl = () => {
  const now = new Date();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return Promise.resolve([
    {
      name: "現在の日時",
      description: `タイムゾーン: ${timeZone}`,
      content: `${toLocalIso(now)} (${timeZone})`,
    },
  ]);
};
