import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AuthProvider } from "./lib/auth";
import { applyTheme, storedTheme } from "./lib/theme";
import "./styles.css";

// Applied before the first paint so a returning user never sees a flash of
// the wrong theme.
applyTheme(storedTheme());

const root = document.getElementById("root");
if (!root) throw new Error("#root missing from index.html");

createRoot(root).render(
  <StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </StrictMode>,
);
