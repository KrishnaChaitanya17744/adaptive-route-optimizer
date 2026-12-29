import { useEffect, useRef, useState } from "react";
import type { View } from "../App";
import type { World } from "../scene/scene";

/** The 3D picture behind the page heading, and behind the whole window during start-up. Decoration only:
 *  teal while the connection is fine, amber while it is worse than usual. */
export function Stage({ view, opening, lagging }: { view: View; opening: boolean; lagging: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [world, setWorld] = useState<World | null>(null);

  useEffect(() => {
    let mine: World | null = null;
    let gone = false;
    import("../scene/scene")
      .then((m) => {
        if (!gone && box.current) setWorld((mine = m.createWorld(box.current)));
      })
      .catch((e) => console.warn("The 3D picture could not start", e));
    return () => {
      gone = true;
      mine?.dispose();
    };
  }, []);
  useEffect(() => world?.show(view, opening), [world, view, opening]);
  useEffect(() => world?.lag(lagging), [world, lagging]);

  // as high as the heading, which grows with its text
  useEffect(() => {
    const content = box.current!.parentElement!;
    const fit = new ResizeObserver(() => {
      const head = content.querySelector<HTMLElement>(".page-head");
      if (head) content.style.setProperty("--head", `${head.offsetHeight}px`);
    });
    fit.observe(content);
    return () => fit.disconnect();
  }, []);

  return <div ref={box} className={opening ? "stage stage-full" : "stage"} aria-hidden="true" />;
}
