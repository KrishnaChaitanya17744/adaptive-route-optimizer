import { useState } from "react";
import { api } from "../api";

/** State of one "press to run" check. */
export function useCheck<T>(path: string) {
  const [res, setRes] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (body: object = {}) => {
    setBusy(true);
    setErr(null);
    try {
      setRes(await api<T>(path, { method: "POST", body }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { res, busy, err, run };
}
