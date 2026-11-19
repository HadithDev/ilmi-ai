import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AuthProvider } from "./lib/auth";
import { initTheme } from "./lib/theme";
import "./styles.css";

// Before the first paint, so a returning user never sees a flash of the wrong
// theme. A reader who has made no choice is left unstamped on purpose — that
// is what lets `prefers-color-scheme` decide.
initTheme();

const root = document.getElementById("root");
if (!root) throw new Error("#root missing from index.html");

createRoot(root).render(
  <StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </StrictMode>,
);
