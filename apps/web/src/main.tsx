import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { ToastHost } from "./ui.js";
import { MenuHost, TipHost } from "./menu.js";
import { initTheme } from "./theme.js";
import { initBranding } from "./brand.js";
import "./styles.css";
import { connectAtriumFrame } from "./lib/atrium-frame.js";

initTheme();
initBranding();

// Inside Atrium: change pages in place when Atrium's menu is used, and tell Atrium where we are.
connectAtriumFrame();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
    <ToastHost />
    <MenuHost />
    <TipHost />
  </StrictMode>,
);
