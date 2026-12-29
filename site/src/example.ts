import data from "./example.json";
import type { Cause, FixesResult, Moment, Session } from "../../ui/src/types";

/** The example match, one entry per second. Made by make_example.py with the app's own analysis. */
export const example = data as unknown as {
  n: number[]; // internet, ms
  r: number[]; // router, ms
  d: number[]; // this PC's download, Mbit/s
  session: Session;
  past: Session[];
  fixes: FixesResult;
};

export const SECONDS = example.n.length;

/** The lag moment each second belongs to, if any. */
export const momentAt: (Moment | undefined)[] = Array(SECONDS);
for (const m of example.session.moments) for (let t = m.start; t <= m.end; t++) momentAt[t] = m;

/** The four places lag can start, in the order the app shows them. */
export const PLACES: Cause[] = ["busy", "local", "isp", "beyond"];
