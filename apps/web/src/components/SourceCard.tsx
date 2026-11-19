import { useState } from "react";
import { cn, GradeChip, ScriptureBlock } from "@ilmi/ui";

/**
 * What a card needs to render.
 *
 * Kept local rather than importing the contract type, because a stored
 * citation and a live one differ slightly and the card should not care which
 * it was given. It is a union for the same reason the contract is: the graph
 * holds verses and commentary as well as narrations, and a card that can only
 * shape a hadith is a card those sources cannot reach a reader through.
 */
export type CardCitation =
  | {
      kind: "hadith";
      id: string;
      /** The citation line, e.g. "Sahih Bukhari 1933". */
      reference: string;
      collection: string;
      /** The kitab. Shown because it is the strongest topical signal we have. */
      chapterName?: string | undefined;
      grade: string;
      /**
       * Whether anyone actually graded it.
       *
       * Not optional. Upstream's grade column is an importer default on
       * virtually every row, so a card that prints a bare "sahih" asserts the
       * strongest word in the vocabulary about evidence nobody assessed.
       */
      gradeAssessed: boolean;
      /** Whether a person read the text, or only a checking pipeline. */
      verification: "ai_checked" | "human_verified";
      text: { ar?: string | undefined; ur?: string | undefined; en?: string | undefined };
      narrator?: string | undefined;
      usedFor: string;
    }
  | {
      kind: "verse";
      id: string;
      reference: string;
      /** The Uthmani text. This *is* the verse; the renderings are not. */
      textUthmani: string;
      text: { ur?: string | undefined; en?: string | undefined };
      usedFor: string;
    }
  | {
      kind: "tafsir";
      id: string;
      reference: string;
      /** Required. An unattributed interpretation reads as a claim about Islam. */
      edition: string;
      author?: string | undefined;
      excerpt: string;
      /** `imported` describes every section today — bulk-loaded, unreviewed. */
      reviewState: "imported" | "reviewed" | "signed_off";
      usedFor: string;
    };

/**
 * A grade a reader can trust, or an honest statement that they cannot.
 *
 * Upstream's grade column defaults to `sahih` and nothing writes it after
 * import, so for virtually the whole corpus the grade is a default rather than
 * a judgement. Printing it bare would be the single most misleading thing this
 * interface could do — so when nobody assessed it, the card says so instead.
 */
function GradeOrCaveat({ grade, assessed }: { grade: string; assessed: boolean }) {
  if (assessed) return <GradeChip grade={grade} className="shrink-0" />;
  return (
    <span
      title="This collection's source carried no grading field, so the recorded grade is a default rather than a scholarly judgement."
      className="label shrink-0 cursor-help decoration-dotted underline-offset-2 [text-decoration-line:underline]"
    >
      grade not assessed
    </span>
  );
}

/** What kind of claim this is, in the reader's words rather than the schema's. */
const KIND_LABEL = {
  verse: "Qur'an",
  tafsir: "Commentary",
  hadith: "Narration",
} as const;

/**
 * One piece of evidence, in the margin.
 *
 * These are the reason the product exists, so they get a column of their own
 * rather than a row of chips beneath the answer. The numeral ties the card to
 * its reference marker in the prose, the way an apparatus ties a gloss to the
 * text it comments on.
 *
 * ── What changed, and why ──────────────────────────────────────────────────
 * This card carried six hairline rules — under the header, above the Arabic,
 * above the toggle, above the translations, above the footer — plus an outer
 * border and a numeral badge floating half-outside it. Seventeen border and
 * radius declarations in one component. Each rule was defensible alone and
 * together they turned a quotation into a form.
 *
 * Every internal rule is gone. Space separates the regions now, which is what
 * space is for, and the numeral sits in the header where it can be read with
 * the reference instead of straddling the edge.
 *
 * The Arabic is shown by default and the translation is expandable. That
 * ordering is deliberate: the Arabic is the hadith; a translation, even a
 * verified one, is a reading of it.
 */
export function SourceCard({
  index,
  citation,
  active,
}: {
  index: number;
  citation: CardCitation;
  active?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  // The Arabic shown without expanding, and what sits behind the toggle.
  const primary =
    citation.kind === "hadith"
      ? citation.text.ar
      : citation.kind === "verse"
        ? citation.textUthmani
        : undefined;
  const translations =
    citation.kind === "tafsir"
      ? []
      : (["en", "ur"] as const).filter((lang) => citation.text[lang]);

  return (
    <article
      className={cn(
        "rounded-lg border bg-surface px-5 py-4 transition-colors duration-200",
        active ? "border-accent bg-accent-wash" : "border-line hover:border-line-strong",
      )}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-baseline gap-2">
            <span
              aria-hidden
              className={cn(
                "font-mono text-xs tabular",
                active ? "text-accent" : "text-ink-faint",
              )}
            >
              {index}
            </span>
            <span className="truncate font-mono text-xs tracking-wide text-ink">
              {citation.reference}
            </span>
          </p>

          <p className="label mt-1 truncate">
            {citation.kind === "hadith" && citation.narrator
              ? `${KIND_LABEL.hadith} · ${citation.narrator}`
              : citation.kind === "tafsir"
                ? // Attribution is not decoration here — see the contract.
                  citation.author
                  ? `${citation.edition} · ${citation.author}`
                  : citation.edition
                : KIND_LABEL[citation.kind]}
          </p>
        </div>

        {citation.kind === "hadith" && (
          <GradeOrCaveat grade={citation.grade} assessed={citation.gradeAssessed} />
        )}
      </header>

      {primary && (
        <div className="mt-4">
          <ScriptureBlock script="ar">{primary}</ScriptureBlock>
        </div>
      )}

      {citation.kind === "tafsir" && (
        <div className="mt-4">
          <p className="text-sm leading-relaxed text-ink-muted">{citation.excerpt}</p>
          {citation.reviewState === "imported" && (
            <p className="label mt-3">One commentator&rsquo;s reading · not independently reviewed</p>
          )}
        </div>
      )}

      {translations.length > 0 && citation.kind !== "tafsir" && (
        <>
          <button
            type="button"
            onClick={() => setExpanded((open) => !open)}
            aria-expanded={expanded}
            className={cn(
              "link mt-4 py-1 text-xs text-ink-muted transition-colors hover:text-ink",
            )}
          >
            {expanded ? "Hide translation" : "Show translation"}
          </button>

          {expanded && (
            <div className="mt-4 space-y-4">
              {translations.map((lang) => (
                <div key={lang}>
                  <p className="label mb-1.5">{lang === "en" ? "English" : "اردو"}</p>
                  <ScriptureBlock script={lang}>{citation.text[lang]!}</ScriptureBlock>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <p className="label mt-4">Cited for {citation.usedFor}</p>
    </article>
  );
}
