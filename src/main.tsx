import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { resolveTheme, setPageTheme } from "./lib/theme";
import { loadSettings } from "./lib/storage";
import "./styles/tokens.css";
import "./styles/components.css";
import "./styles/forms.css";
import "./styles/app.css";
import "./styles/panels.css";

async function start() {
  // In a plain browser there is no Rust side; a SQLite-in-WASM stand-in lets the UI be worked on.
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    await (await import("./lib/mock")).installMockBackend();
  }

  // Colour the page before the first render, so it never flashes the wrong theme.
  setPageTheme(resolveTheme(loadSettings().theme));

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

start();
