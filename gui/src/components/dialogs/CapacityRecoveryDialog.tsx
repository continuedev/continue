import { useEffect, useRef } from "react";
import { useDispatch } from "react-redux";
import { setDialogMessage, setShowDialog } from "../../redux/slices/uiSlice";
import { Button } from "../ui/Button";

/**
 * Asks whether a capacity overflow should lower the window Continuous
 * plans for. Closing the dialog without a choice keeps the configured
 * window.
 */
export function CapacityRecoveryDialog({
  text,
  configured,
  onLower,
  onKeep,
}: {
  text: string;
  configured?: number;
  onLower: () => void;
  onKeep: () => void;
}) {
  const dispatch = useDispatch();
  const done = useRef(false);

  const finish = (choice: "lower" | "keep") => {
    if (done.current) return;
    done.current = true;
    dispatch(setShowDialog(false));
    dispatch(setDialogMessage(undefined));
    if (choice === "lower") onLower();
    else onKeep();
  };

  useEffect(
    () => () => {
      if (!done.current) onKeep();
    },
    [onKeep],
  );

  return (
    <div className="p-4 pt-0" data-testid="capacity-recovery-dialog">
      <h1 className="mb-1 text-center text-xl">Server ran out of room</h1>
      <p className="text-center text-base" style={{ whiteSpace: "pre-wrap" }}>
        {text}
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => finish("keep")}>
          {configured
            ? `Keep ${configured.toLocaleString("en-US")}`
            : "Keep the configured window"}
        </Button>
        <Button onClick={() => finish("lower")}>
          Compact and lower the window
        </Button>
      </div>
    </div>
  );
}
