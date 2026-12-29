import { useEffect, useState } from "react";
import { Button, Notice } from "./ui";

/** Is WireGuard on this PC? null while unknown, and in a plain browser, where nothing can be installed. */
export function useWireGuard() {
  const [present, setPresent] = useState<boolean | null>(null);
  useEffect(() => {
    window.aro?.hasWireGuard().then(setPresent);
  }, []);
  return [present, setPresent] as const;
}

/** For when Setup couldn't get WireGuard, for example because the PC was offline. */
export function InstallWireGuard({ onInstalled }: { onInstalled: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const install = async () => {
    setBusy(true);
    setErr(null);
    const r = await window.aro!.installWireGuard();
    setBusy(false);
    if (r.ok) onInstalled();
    else setErr(r.message ?? "WireGuard was not installed");
  };

  return (
    <>
      <Notice
        tone="warn"
        action={
          <Button kind="primary" busy={busy} onClick={install}>
            Install WireGuard
          </Button>
        }
      >
        The relay needs WireGuard, which isn't on this PC. This downloads it from wireguard.com and checks its signature.
        Windows then asks for your permission
      </Notice>
      {err && <Notice tone="bad">{err}</Notice>}
    </>
  );
}
