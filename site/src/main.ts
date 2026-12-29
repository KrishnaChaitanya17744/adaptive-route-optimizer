import "./style.css";
import { hero } from "./hero";
import { listenForL } from "./lag";
import { route } from "./route";
import { screens } from "./screens";
import { setup } from "./setup";
import { trace } from "./trace";

hero();
route();
trace();
screens();
setup();
listenForL();
