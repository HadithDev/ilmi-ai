/**
 * A backtick in a Cypher comment is a syntax error, not a style problem.
 *
 * Cypher lives in template literals, so a backtick inside a `//` comment
 * within one terminates the string early. The symptom is a confusing
 * "Unexpected )" pointing at a line far from the cause. It has happened three
 * times in this repository, because quoting an identifier in prose is a strong
 * habit and the comment reads perfectly well.
 *
 * ┌─ Why this checks only INSIDE template literals ────────────────────────┐
 * │ A first version flagged every comment containing a backtick, which is  │
 * │ wrong: in ordinary TypeScript doc comments `backticks` are correct     │
 * │ style and used throughout. Acting on that broad check stripped 32      │
 * │ comments across 17 files and made them worse. The rule is narrow on    │
 * │ purpose.                                                              │
 * └────────────────────────────────────────────────────────────────────────┘
 */

import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return tsFiles(full);
    return full.endsWith(".ts") && !full.endsWith(".test.ts") ? [full] : [];
  });
}

/**
 * Lines that sit inside a backtick-delimited template literal.
 *
 * Counts unescaped backticks per line and tracks the parity. Crude, and good
 * enough: these files open a Cypher literal with a trailing backtick and close
 * it with a leading one, and no line legitimately contains an odd number of
 * backticks while inside a template.
 */
function linesInsideTemplate(source: string): Set<number> {
  const inside = new Set<number>();
  let depth = 0;

  source.split("\n").forEach((line, index) => {
    const stripped = line.replace(/\\`/g, "");
    const ticks = (stripped.match(/`/g) ?? []).length;
    const startedInside = depth % 2 === 1;
    if (startedInside) inside.add(index);
    depth += ticks;
    // A line that OPENS a template counts its remainder as inside, which is
    // what matters for a trailing comment on the opening line.
    if (!startedInside && ticks % 2 === 1) inside.add(index);
  });

  return inside;
}

describe("Cypher in template literals", () => {
  it("has no backtick inside a comment within a template literal", () => {
    const offenders: string[] = [];

    // Resolved from this file rather than from the cwd: `bun test` runs from
    // the workspace root, where "src" does not exist.
    const root = resolve(import.meta.dir, "..");

    for (const file of tsFiles(root)) {
      const source = readFileSync(file, "utf8");
      const inside = linesInsideTemplate(source);

      source.split("\n").forEach((line, i) => {
        if (!inside.has(i)) return;
        const trimmed = line.trim();
        if (trimmed.startsWith("//") && line.includes("`")) offenders.push(`${file}:${i + 1}`);
      });
    }

    expect(offenders).toEqual([]);
  });
});
