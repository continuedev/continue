/**
 * What following the paths of one tool call has cost and learned
 * (realPath.ts), so that two thousand paths under one folder ask the disk
 * about that folder once. The caller makes one for a call and passes it with
 * every path of that call. It is never kept between calls, where the disk may
 * have changed.
 */
export interface LinkWalk {
  /** The real path of each path already followed */
  seen: Map<string, string>;
  /** Looks at the disk so far */
  reads: number;
  /** Set once `COMMAND_LIMITS.mcpArgDiskReads` is passed: nothing more is followed */
  spent?: boolean;
}

export const newLinkWalk = (): LinkWalk => ({ seen: new Map(), reads: 0 });
