import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import App from "./App";

try {
  const saved = localStorage.getItem("pocketcontext.echo.color-scheme");
  const dark = saved === "dark" || (!saved && matchMedia("(prefers-color-scheme: dark)").matches);
  const scheme = dark ? "dark" : "light";
  document.documentElement.dataset.colorScheme = scheme;
  document.documentElement.dataset.theme = scheme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#111518" : "#f8f9fa");
} catch {
  // ignore storage/media errors in restricted contexts
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
