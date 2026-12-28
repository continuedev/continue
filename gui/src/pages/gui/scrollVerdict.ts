/**
 * Whether a scroll event means the person scrolled away from the bottom.
 *
 * `scrollTop` also moves upward when the content above the viewport shrinks
 * (a thinking block folding, a tool card collapsing): the browser keeps the
 * visible text where it was by lowering `scrollTop` (scroll anchoring), or
 * clamps it to the new maximum. If the reply grew in the same moment, the
 * view is then more than a few pixels from the bottom, and the old rule
 * ("scrollTop went up, and not at the bottom") read that as the person
 * leaving, paused following and showed "Jump to latest" for no reason.
 *
 * A move upward is the person's only when the content did not shrink at the
 * same time.
 */

/** Pixels from the bottom that still count as being at the bottom. */
export const AT_BOTTOM_TOLERANCE = 8;

export interface ScrollSample {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export type ScrollVerdict = "at-bottom" | "left-bottom" | "unchanged";

/**
 * What a scroll event means, given the previous sample of the same box.
 * `at-bottom` resumes following, `left-bottom` pauses it, `unchanged` leaves
 * it as it was (content grew below, or the content shrank under the view).
 */
export function scrollVerdict(
  previous: ScrollSample,
  current: ScrollSample,
): ScrollVerdict {
  const distance =
    current.scrollHeight - current.scrollTop - current.clientHeight;
  if (distance <= AT_BOTTOM_TOLERANCE) return "at-bottom";
  const movedUp = current.scrollTop < previous.scrollTop - 1;
  const shrank = current.scrollHeight < previous.scrollHeight - 1;
  return movedUp && !shrank ? "left-bottom" : "unchanged";
}
