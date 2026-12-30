import { useLiveSessionIds } from "../../hooks/useRuntimeRouting";
import { LiveRegions } from "./LiveRegions";
import { useApprovalAttention } from "./useApprovalAttention";
import { useChatAnnouncements } from "./useChatAnnouncements";
import { useHostAttention, useSessionHostAttention } from "./useHostAttention";

/** What one live session tells the editor, on screen or not */
function SessionAttention({ sessionId }: { sessionId: string }) {
  useApprovalAttention(sessionId);
  useSessionHostAttention(sessionId);
  return null;
}

/** The live regions plus the hook that feeds them from the chat. Mount once. */
export function ChatAnnouncer() {
  useChatAnnouncements();
  useHostAttention();
  const liveSessionIds = useLiveSessionIds();
  return (
    <>
      <LiveRegions />
      {liveSessionIds.map((id) => (
        <SessionAttention key={id} sessionId={id} />
      ))}
    </>
  );
}
