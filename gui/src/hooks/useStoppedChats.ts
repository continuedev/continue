import { useCallback, useContext, useEffect, useRef } from "react";
import { useStore } from "react-redux";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { useAppDispatch } from "../redux/hooks";
import {
  coreMarkSink,
  startBackgroundRecorder,
} from "../redux/sessions/backgroundRecord";
import {
  adoptStoppedChats,
  checkStoppedChats,
} from "../redux/sessions/restore";
import type { RootState } from "../redux/store";

/**
 * When to look again for a chat that another process still has open, or when core
 * did not answer. After the last one, each new session list looks again.
 */
export const LOOK_AGAIN_MS = [2_000, 5_000, 15_000, 60_000];

/**
 * Has core remember the chats that go on off screen, and finds the ones an earlier page
 * of this window left when it ended. Mounted once. The function it returns looks
 * for them, the first time it is called: call it when the chat on screen is known.
 */
export function useStoppedChats(): () => void {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const ideMessenger = useContext(IdeMessengerContext);
  const start = useRef<() => void>(undefined);

  useEffect(() => {
    const own = startBackgroundRecorder(store, coreMarkSink(ideMessenger));
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    let gone = false;
    let looking = false;
    /** What is still to be found: all of it, some chats, or nothing */
    let missing: "all" | ReadonlySet<string> | undefined;
    let looks = 0;

    const look = async () => {
      if (gone || looking || !missing) return;
      looking = true;
      clearTimeout(timer);
      try {
        const { heldElsewhere } = await dispatch(
          adoptStoppedChats(own, missing === "all" ? undefined : missing),
        );
        missing = heldElsewhere.length > 0 ? new Set(heldElsewhere) : undefined;
      } catch (error) {
        console.warn("Could not ask about the chats a reload stopped", error);
      }
      looking = false;
      const wait = LOOK_AGAIN_MS[looks++];
      if (missing && !gone && wait !== undefined) {
        timer = setTimeout(() => void look(), wait);
      }
    };
    start.current = () => {
      if (started) return;
      started = true;
      missing = "all";
      void look();
    };

    let list = store.getState().session.allSessionMetadata;
    const unsubscribe = store.subscribe(() => {
      const now = store.getState().session.allSessionMetadata;
      if (now === list) return;
      list = now;
      void look();
      void dispatch(checkStoppedChats());
    });
    return () => {
      gone = true;
      clearTimeout(timer);
      unsubscribe();
      own.dispose();
    };
  }, [store, dispatch, ideMessenger]);

  return useCallback(() => start.current?.(), []);
}
