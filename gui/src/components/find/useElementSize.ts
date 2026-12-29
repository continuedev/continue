// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { RefObject } from "react";
import { useEffect, useState } from "react";

interface ElementSize {
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  isResizing: boolean;
}

export const useElementSize = (
  ref: RefObject<HTMLElement | null>,
  debounceMs = 250,
): ElementSize => {
  const [size, setSize] = useState<ElementSize>({
    clientWidth: 0,
    clientHeight: 0,
    scrollWidth: 0,
    scrollHeight: 0,
    isResizing: false,
  });

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    // Id of the currently pending debounce timer, cleared on unmount so that
    // no setState can fire after the component (or test environment) is gone
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const updateSize = () => {
      const measurements = {
        clientWidth: element.clientWidth,
        clientHeight: element.clientHeight,
        scrollWidth: element.scrollWidth,
        scrollHeight: element.scrollHeight,
      };

      setSize((prev) => ({ ...prev, isResizing: true }));

      // Cancel the previous debounce so only the latest measurement is applied
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      timeoutId = setTimeout(() => {
        timeoutId = undefined;
        setSize({
          ...measurements,
          isResizing: false,
        });
      }, debounceMs);
    };

    // Create ResizeObserver instance
    const resizeObserver = new ResizeObserver(() => {
      updateSize();
    });

    // Start observing the element
    resizeObserver.observe(element);

    // Initial size calculation
    updateSize();

    // Cleanup
    return () => {
      resizeObserver.disconnect();
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
        timeoutId = undefined;
      }
    };
  }, [ref, debounceMs]);

  return size;
};
