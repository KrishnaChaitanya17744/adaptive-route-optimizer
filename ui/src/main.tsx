import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Mini } from "./views/Mini";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>{location.hash === "#mini" ? <Mini /> : <App />}</StrictMode>,
);
