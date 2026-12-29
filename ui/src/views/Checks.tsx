import { LinkCheck } from "../components/LinkCheck";
import { LoadCheck } from "../components/LoadCheck";
import { PathCheck } from "../components/PathCheck";
import { ReadyCheck } from "../components/ReadyCheck";
import { RouteWay } from "../components/RouteWay";
import { TrialCheck } from "../components/TrialCheck";
import { UdpCheck } from "../components/UdpCheck";
import { WifiCheck } from "../components/WifiCheck";
import { PageHead } from "../components/ui";
import type { Status } from "../types";

export function Checks({ status }: { status: Status | null }) {
  return (
    <div className="checks-page">
      <PageHead title="Checks">
        Find out what is wrong, try something, and see whether it helped. Nothing here runs until you press a button.
      </PageHead>
      <ReadyCheck />
      <PathCheck />
      <WifiCheck />
      <TrialCheck />
      <RouteWay status={status} />
      <UdpCheck />
      <LoadCheck />
      <LinkCheck />
    </div>
  );
}
