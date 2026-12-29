import { useEffect, useState } from "react";
import type { MiniState } from "../api";

/** The mini window is either open above everything or closed. The tray and the shortcut change it too, so the shell
 *  tells us. */
export function MiniSwitch() {
  const [s, setS] = useState<MiniState | null>(null);
  useEffect(() => {
    window.aro?.miniState().then(setS);
    return window.aro?.onMiniState(setS);
  }, []);
  if (!s) return null; // in a browser there is no such window
  return (
    <label className="mini-switch" title={s.key ? `${s.key}, also from inside a game` : undefined}>
      <span>
        Mini window
        {s.key && <small>{s.key}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="switch"
        checked={s.open}
        onChange={() => window.aro?.toggleMini()}
      />
    </label>
  );
}
