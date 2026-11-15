/**
 * Verify the knowledge base's internal links.
 *
 * The docs-change contract in CLAUDE.md is only worth having if a broken vault
 * is detectable. A note that links to something that does not exist sends the
 * next reader looking for a file that was renamed or never written, which is
 * exactly the drift the contract exists to prevent.
 *
 *   bun run kb:check
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, basename } from "node:path";

const KB = ".claude/kb";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".md") ? [full] : [];
  });
}

const files = walk(KB);
const names = new Set(files.map((f) => basename(f, ".md")));

const broken: { note: string; target: string }[] = [];
const linked = new Set<string>();

for (const file of files) {
  const body = readFileSync(file, "utf8");
  // Wiki links, ignoring any |alias or #heading suffix.
  for (const match of body.matchAll(/\[\[([^\]|#]+)/g)) {
    const target = match[1]!.trim();
    linked.add(target);
    if (!names.has(target)) broken.push({ note: relative(KB, file), target });
  }
}

// `index` is the entry point and is reached from CLAUDE.md, not from a note.
const orphans = [...names].filter((n) => !linked.has(n) && n !== "index").sort();

console.log(`${files.length} notes · ${names.size} link targets`);

if (broken.length > 0) {
  console.error(`\n${broken.length} broken link(s):`);
  for (const { note, target } of broken) console.error(`  ${note} → [[${target}]]`);
}

// Orphans are a warning, not a failure: a note can be legitimately reachable
// only from CLAUDE.md or from the other repository's vault.
if (orphans.length > 0) console.warn(`\nnot linked from any note: ${orphans.join(", ")}`);

if (broken.length > 0) process.exit(1);
console.log("\nall links resolve");
