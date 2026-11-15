import { useState } from "react";
import { ChevronDown } from "lucide-react";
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
 * One piece of evidence, in the margin.
 *
 * These are the reason the product exists, so they get a column of their own
 * rather than a row of chips beneath the answer. The numeral ties the card to
 * its reference marker in the prose, the way an apparatus ties a gloss to the
 * text it comments on.
 *
 * The original Arabic is shown by default and the translation is expandable.
 * That ordering is deliberate: the Arabic is the hadith; a translation, even a
 * verified one, is a reading of it.
 */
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
      className={cn(
        "shrink-0 rounded border border-line-strong px-2 py-0.5",
        "font-mono text-[0.625rem] tracking-wide text-ink-faint",
      )}
    >
      grading not assessed
    </span>
  );
}

/** What kind of claim this is, in the reader's words rather than the schema's. */
function RungLabel({ kind }: { kind: CardCitation["kind"] }) {
  const label =
    kind === "verse" ? "Qur'an" : kind === "tafsir" ? "Commentary" : "Narration";
  return (
    <span className="font-mono text-[0.625rem] tracking-widest text-ink-faint uppercase">
      {label}
    </span>
  );
}

/**
 * One piece of evidence, in the margin.
 *
 * These are the reason the product exists, so they get a column of their own
 * rather than a row of chips beneath the answer. The numeral ties the card to
 * its reference marker in the prose, the way an apparatus ties a gloss to the
 * text it comments on.
 *
 * The original Arabic is shown by default and the translation is expandable.
 * That ordering is deliberate: the Arabic is the source; a translation, even a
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
        "group relative rounded border bg-surface transition-colors duration-200",
        active ? "border-accent/50 bg-accent-wash/40" : "border-line hover:border-line-strong",
      )}
    >
      {/* Marker rail — the tie back to the reference in the prose. */}
      <div
        aria-hidden
        className={cn(
          "absolute -start-px top-4 flex h-6 w-6 -translate-x-1/2 items-center justify-center",
          "rounded-full border font-mono text-[0.625rem] tabular",
          active
            ? "border-accent bg-accent text-ground"
            : "border-line-strong bg-raised text-ink-muted",
        )}
      >
        {index}
      </div>

      <header className="flex items-start justify-between gap-3 px-5 pt-4 pb-3">
        <div className="min-w-0">
          <RungLabel kind={citation.kind} />
          <p className="mt-1 truncate font-mono text-xs tracking-wide text-ink">
            {citation.reference}
          </p>

          {citation.kind === "hadith" && citation.narrator && (
            <p className="mt-1 truncate text-xs text-ink-faint">
              Narrated by {citation.narrator}
            </p>
          )}

          {/* Attribution is not decoration here — see the contract. */}
          {citation.kind === "tafsir" && (
            <p className="mt-1 truncate text-xs text-ink-faint">
              {citation.author ? `${citation.edition} · ${citation.author}` : citation.edition}
            </p>
          )}
        </div>

        {citation.kind === "hadith" && (
          <GradeOrCaveat grade={citation.grade} assessed={citation.gradeAssessed} />
        )}
      </header>

      {primary && (
        <div className="border-t border-line/60 px-5 py-4">
          <ScriptureBlock script="ar">{primary}</ScriptureBlock>
        </div>
      )}

      {citation.kind === "tafsir" && (
        <div className="border-t border-line/60 px-5 py-4">
          <p className="text-sm leading-relaxed text-ink-muted">{citation.excerpt}</p>
          {citation.reviewState === "imported" && (
            <p className="mt-3 font-mono text-[0.625rem] tracking-wide text-ink-faint">
              One commentator&rsquo;s reading · not independently reviewed
            </p>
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
              "flex w-full items-center justify-between gap-2 border-t border-line/60 px-5 py-2.5",
              "font-mono text-[0.6875rem] tracking-wider uppercase",
              "text-ink-faint transition-colors hover:text-accent",
            )}
          >
            <span>{expanded ? "Hide" : "Show"} translation</span>
            <ChevronDown
              aria-hidden
              className={cn("size-3.5 transition-transform", expanded && "rotate-180")}
            />
          </button>

          {expanded && (
            <div className="space-y-4 border-t border-line/60 px-5 py-4">
              {translations.map((lang) => (
                <div key={lang}>
                  <p className="mb-2 font-mono text-[0.625rem] tracking-widest text-ink-faint uppercase">
                    {lang === "en" ? "English" : "اردو"}
                  </p>
                  <ScriptureBlock script={lang}>{citation.text[lang]!}</ScriptureBlock>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <footer className="border-t border-line/60 px-5 py-2.5">
        <p className="text-xs text-ink-faint">
          <span className="text-accent/70">Cited for</span> {citation.usedFor}
        </p>
      </footer>
    </article>
  );
}
