import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { ProgressBar, ToastHost } from "./ui.js";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ProgressBar />
    <App />
    <ToastHost />
  </StrictMode>,
);
