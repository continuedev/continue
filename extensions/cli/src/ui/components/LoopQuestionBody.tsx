import type { LoopQuestion } from "core/index.js";
import { maskCommandForDisplay } from "core/tools/permissions/displayMask.js";
import { heldCallTooLong, LOOP_GRANT_SENTENCE } from "core/util/loopMode.js";
import { Box, Text } from "ink";
import React from "react";

/**
 * Under an approval question in the loop's inbox: the whole held call when
 * the question had to cut it, and one sentence on what "Allow once" covers.
 * A terminal has no box that scrolls, so the call is printed in full, wrapped.
 * A call cut at the cap says why it has no "Allow once" (inboxActions).
 */
export const LoopHeldCall: React.FC<{ question: LoopQuestion }> = ({
  question,
}) => {
  const approval = question.kind === "approval" ? question.approval : undefined;
  if (!approval) return null;
  return (
    <>
      {approval.detail && (
        <Box flexDirection="column" paddingLeft={2}>
          <Text color="dim">
            {approval.detailCut ? "The start of the call:" : "The whole call:"}
          </Text>
          <Text wrap="wrap">{maskCommandForDisplay(approval.detail)}</Text>
        </Box>
      )}
      {approval.detailCut ? (
        <Text color="yellow">{heldCallTooLong(approval.check)}</Text>
      ) : (
        approval.scope && (
          <Text color="dim">{LOOP_GRANT_SENTENCE[approval.scope]}</Text>
        )
      )}
    </>
  );
};

/** One open question in the loop's inbox, under its heading line. */
export const LoopQuestionBody: React.FC<{ question: LoopQuestion }> = ({
  question: q,
}) => (
  <>
    <Text>{q.question}</Text>
    <LoopHeldCall question={q} />
    {q.assumption && <Text color="dim">Assumed: {q.assumption}</Text>}
    {q.options && q.options.length > 0 && (
      <Text color="dim">Choices: {q.options.join(" | ")}</Text>
    )}
  </>
);
