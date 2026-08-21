/**
 * Prerender the site to static HTML.
 *
 * The chat app is a client-rendered SPA, which is correct — it is
 * authenticated and dynamic, and there is nothing there for a search engine.
 * The public site is the opposite: it exists partly to be found, and a shell
 * with an empty <div id="root"> is not indexable content.
 *
 * So after the normal Vite build, the app is rendered to a string and injected
 * into the HTML. The result is a real document that carries its content
 * without JavaScript, which then hydrates for interactivity.
 *
 * When the corpus pages arrive (a page per hadith, per topic, per question),
 * this is the step that grows a route loop. The structure is here so that is
 * an extension rather than a rebuild.
 */

import { renderToString } from "react-dom/server";
import { createElement } from "react";
import { Site } from "./src/Site";

const DIST = "./dist/index.html";

const html = await Bun.file(DIST).text();
const markup = renderToString(createElement(Site));

// Split on the mount point rather than regex-replacing the whole body, so an
// unexpected change to index.html fails loudly instead of silently producing
// a page with no content.
const MOUNT = '<div id="root"></div>';
if (!html.includes(MOUNT)) {
  console.error(`Prerender failed: ${MOUNT} not found in ${DIST}`);
  process.exit(1);
}

await Bun.write(DIST, html.replace(MOUNT, `<div id="root">${markup}</div>`));

console.log(`Prerendered ${markup.length.toLocaleString()} bytes into ${DIST}`);
