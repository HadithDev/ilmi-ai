import { StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { Site } from "./Site";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing from index.html");

// Hydrate rather than render: the build step prerenders this markup into the
// HTML so the page carries its content without JavaScript.
hydrateRoot(
  root,
  <StrictMode>
    <Site />
  </StrictMode>,
);
