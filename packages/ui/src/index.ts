/**
 * @ilmi/ui — the shared design layer.
 *
 * Justified as a package because two apps render it: the chat app and the
 * public site. A hadith must look identical whether someone reads it in a
 * conversation or lands on it from a search result — same typography, same
 * script handling, same grading mark. One consumer would have meant folders
 * inside that app; two means this.
 */

export { cn } from "./lib/cn.ts";
export { GradeChip } from "./components/GradeChip.tsx";
export { ScriptureBlock } from "./components/ScriptureBlock.tsx";
export { Mark, Wordmark } from "./components/Mark.tsx";
