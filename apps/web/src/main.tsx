import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { ToastHost } from "./ui.js";
import { MenuHost, TipHost } from "./menu.js";
import { initTheme } from "./theme.js";
import { initBranding } from "./brand.js";
import "./styles.css";

initTheme();
initBranding();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
    <ToastHost />
    <MenuHost />
    <TipHost />
  </StrictMode>,
);
