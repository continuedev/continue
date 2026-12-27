/**
 * Checksums that some credential formats carry in their own text (ROADMAP
 * X16n). Pure and dependency free, like the rest of this directory: it also
 * runs in the GUI webview.
 *
 * A `ghp_` token of GitHub's 2021 format (36 characters after the prefix) ends
 * in six characters that are the CRC-32 of the 30 characters before them,
 * written in base 62 and padded with zeros on the left. The prefix is not part
 * of the sum. The example token in the base62-token project's notes on this
 * format agrees with this code. It is applied to `ghp_` only.
 *
 * A checksum says "this was issued by the provider's generator", not "this is
 * live": a random string passes one time in 2^32, and a made-up token in a
 * document or a test almost never does.
 */

/** Digits, then upper case, then lower case: the order GitHub and npm use. */
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

let table: Uint32Array | undefined;

function crcTable(): Uint32Array {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c >>> 0;
    }
  }
  return table;
}

/**
 * CRC-32 (the zlib and PNG one: reflected, polynomial 0xEDB88320) of `text`,
 * one byte per character, as an unsigned 32-bit number. Meant for ASCII: only
 * the low byte of each character is used.
 */
export function crc32(text: string): number {
  const t = crcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i++) {
    crc = t[(crc ^ text.charCodeAt(i)) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** `value` (a non-negative integer) in base 62, padded on the left with "0" to `width`. */
export function base62Encode(value: number, width = 0): string {
  let n = Math.floor(value);
  let out = "";
  while (n > 0) {
    out = BASE62[n % 62] + out;
    n = Math.floor(n / 62);
  }
  return out.padStart(Math.max(width, 1), "0");
}

/** The `suffixLen` characters that close a token whose random part is `entropy`. */
export function crc32Suffix(entropy: string, suffixLen = 6): string {
  return base62Encode(crc32(entropy), suffixLen);
}

/**
 * Whether the last `suffixLen` characters of `body` are the base-62 CRC-32 of
 * the characters before them. `body` is the token without its prefix.
 */
export function hasValidCrc32Suffix(body: string, suffixLen = 6): boolean {
  if (body.length <= suffixLen) return false;
  const cut = body.length - suffixLen;
  return crc32Suffix(body.slice(0, cut), suffixLen) === body.slice(cut);
}
