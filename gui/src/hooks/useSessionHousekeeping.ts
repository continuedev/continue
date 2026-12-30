import { useContext, useEffect } from "react";
import { useStore } from "react-redux";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { useAppDispatch } from "../redux/hooks";
import {
  coreStatusSink,
  startStatusWriter,
} from "../redux/sessions/statusWriter";
import { evictIdleRuntimes, MAX_IDLE_PARKED } from "../redux/sessions/switch";
import type { RootState } from "../redux/store";

/** How long the sessions must be quiet before idle ones are looked for */
export const EVICT_DELAY_MS = 1000;

/**
 * What the window does for its live sessions as a whole: writes each one's
 * status to core when it changes, and closes the idle ones beyond the limit
 * when a parked session ends its work (a switch does so itself). Mounted once.
 */
export function useSessionHousekeeping() {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const ideMessenger = useContext(IdeMessengerContext);

  useEffect(() => {
    const writer = startStatusWriter(store, coreStatusSink(ideMessenger));
    return () => writer.dispose();
  }, [store, ideMessenger]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = store.getState().runtimes.parked;
    const unsubscribe = store.subscribe(() => {
      const { parked } = store.getState().runtimes;
      if (parked === last) return;
      last = parked;
      if (Object.keys(parked).length <= MAX_IDLE_PARKED) return;
      clearTimeout(timer);
      timer = setTimeout(
        () => void dispatch(evictIdleRuntimes()),
        EVICT_DELAY_MS,
      );
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [store, dispatch]);
}
