import { ArrowRight, Link2, ShieldCheck, Sparkles } from "lucide-react";
import { GradeChip, Mark, ScriptureBlock } from "@ilmi/ui";

/**
 * The public site.
 *
 * Content-forward: the opening is the product doing its work — a real
 * question, the actual hadith that answers it, and the citation — rather than
 * a claim about what the product does. For a corpus this large, the corpus is
 * the argument.
 */
export function Site() {
  return (
    <div className="min-h-dvh bg-ground text-ink">
      <Nav />
      <Opening />
      <Chain />
      <Corpus />
      <Boundary />
      <Foot />
    </div>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */

function Nav() {
  return (
    <header className="sticky top-0 z-10 border-b border-line/70 bg-ground/80 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-6">
        <a href="/" className="flex items-center gap-2 text-accent">
          <Mark />
          <span className="font-reading text-lg tracking-tight text-ink">Ilmi</span>
        </a>
        <nav className="flex items-center gap-6 font-mono text-[0.6875rem] tracking-widest uppercase">
          <a href="#chain" className="text-ink-faint transition-colors hover:text-ink">
            Method
          </a>
          <a href="#corpus" className="hidden text-ink-faint transition-colors hover:text-ink sm:block">
            Corpus
          </a>
          <a
            href="/app"
            className="rounded-sm border border-accent/40 bg-accent-wash px-3 py-1.5 text-accent transition-colors hover:border-accent"
          >
            Ask
          </a>
        </nav>
      </div>
    </header>
  );
}

/**
 * The opening.
 *
 * No headline claiming the product is trustworthy. Instead: a question someone
 * actually asks, the narration that answers it, and where it comes from. If
 * the corpus is the value, the corpus should be the first thing on the page.
 */
function Opening() {
  return (
    <section className="opening-light border-b border-line">
      <div className="mx-auto max-w-6xl px-6 py-20 md:py-28">
        <p className="rise font-mono text-[0.6875rem] tracking-[0.2em] text-accent uppercase">
          Ask · Verified ahadith · Cited
        </p>

        <div className="mt-10 grid gap-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-20">
          <div className="rise" style={{ animationDelay: "80ms" }}>
            <p className="font-mono text-[0.6875rem] tracking-widest text-ink-faint uppercase">
              Someone asked
            </p>
            <h1 className="mt-4 font-reading text-3xl leading-[1.15] text-balance text-ink md:text-[2.75rem]">
              I ate something by mistake while I was fasting — did my fast break?
            </h1>
            <p className="mt-7 max-w-[46ch] text-ink-muted">
              The narration that answers this shares almost no words with the question.
              Searching by keyword would not find it. Ilmi does, because the corpus is
              connected — and then it shows you exactly what it found.
            </p>

            <a
              href="/app"
              className="mt-9 inline-flex items-center gap-2 rounded border border-accent/40 bg-accent-wash px-4 py-2.5 text-sm text-accent transition-colors hover:border-accent hover:bg-accent-wash/70"
            >
              Ask your own question
              <ArrowRight className="size-3.5" aria-hidden />
            </a>
          </div>

          {/* The answer, presented exactly as the product presents it. */}
          <figure className="rise m-0" style={{ animationDelay: "180ms" }}>
            <div className="rounded-lg border border-line bg-surface">
              <div className="flex items-center justify-between gap-3 border-b border-line px-6 py-3">
                <span className="font-mono text-xs tracking-wide text-ink">Sahih Bukhari 1933</span>
                <GradeChip grade="sahih" />
              </div>

              {/* Same components the app renders — a hadith must look identical
                  whether it is read in a conversation or found via search. */}
              <div className="px-6 py-7">
                <ScriptureBlock script="ar">
                  مَنْ نَسِيَ وَهُوَ صَائِمٌ فَأَكَلَ أَوْ شَرِبَ فَلْيُتِمَّ صَوْمَهُ، فَإِنَّمَا أَطْعَمَهُ اللَّهُ وَسَقَاهُ
                </ScriptureBlock>
              </div>

              <div className="border-t border-line px-6 py-5">
                <ScriptureBlock script="en" className="text-base">
                  “Whoever forgets that he is fasting and eats or drinks should complete his
                  fast, for it was Allah who fed him and gave him drink.”
                </ScriptureBlock>
              </div>

              <figcaption className="border-t border-line px-6 py-3 font-mono text-[0.6875rem] tracking-wide text-ink-faint">
                Narrated by Abu Hurayra · reached via a scholar-verified relationship
              </figcaption>
            </div>
          </figure>
        </div>
      </div>
    </section>
  );
}

/**
 * The method, stated as three constraints rather than three features.
 *
 * Each is something the system refuses to do. For a religious product the
 * refusals are more informative than the capabilities.
 */
function Chain() {
  const points = [
    {
      icon: ShieldCheck,
      title: "Never from memory",
      body: "Answers are built only from ahadith retrieved for your question. If the corpus does not cover it, Ilmi says so instead of improvising.",
    },
    {
      icon: Link2,
      title: "Every claim carries its chain",
      body: "Each statement ties to a specific narration, its collection, its reference and its grading — shown alongside the answer, never hidden behind a link.",
    },
    {
      icon: Sparkles,
      title: "Authenticated narrations only",
      body: "Weak narrations are excluded before they can reach an answer, and translations are the ones human reviewers signed off — not machine translations.",
    },
  ];

  return (
    <section id="chain" className="border-b border-line">
      <div className="mx-auto max-w-6xl px-6 py-20">
        <h2 className="max-w-[20ch] font-reading text-2xl leading-tight text-balance md:text-3xl">
          Hadith scholarship solved this a thousand years ago.
        </h2>
        <p className="mt-5 max-w-[58ch] text-ink-muted">
          A narration is not accepted because it sounds right. It is accepted because its
          chain of transmission is known, named and graded. Ilmi applies the same
          discipline to everything it says.
        </p>

        <div className="mt-14 grid gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-3">
          {points.map(({ icon: Icon, title, body }) => (
            <div key={title} className="bg-surface p-7">
              <Icon className="size-4 text-accent" aria-hidden />
              <h3 className="mt-4 font-reading text-lg text-ink">{title}</h3>
              <p className="mt-2.5 text-sm leading-relaxed text-ink-muted">{body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/** What is actually in the corpus, in numbers rather than adjectives. */
function Corpus() {
  const stats = [
    { value: "3", label: "Languages", note: "Arabic · Urdu · English" },
    { value: "sahih", label: "Grade floor", note: "Weak narrations excluded" },
    { value: "100%", label: "Cited claims", note: "No uncited assertions" },
  ];

  return (
    <section id="corpus" className="border-b border-line">
      <div className="mx-auto max-w-6xl px-6 py-20">
        <div className="grid gap-12 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1fr)] lg:gap-20">
          <div>
            <h2 className="font-reading text-2xl leading-tight text-balance md:text-3xl">
              A corpus that is checked before it is searched.
            </h2>
            <p className="mt-5 text-ink-muted">
              Every narration reaches Ilmi through a verification pipeline: translated,
              cross-referenced against established sources, corrected, and finally signed
              off by a named reviewer. Nothing enters the answerable corpus until a person
              has put their name to it.
            </p>
          </div>

          <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-line bg-line">
            {stats.map((stat) => (
              <div key={stat.label} className="bg-surface p-6">
                <dd className="font-reading text-2xl text-scripture md:text-3xl">{stat.value}</dd>
                <dt className="mt-2 font-mono text-[0.625rem] tracking-widest text-ink uppercase">
                  {stat.label}
                </dt>
                <p className="mt-1.5 text-xs leading-snug text-ink-faint">{stat.note}</p>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}

/**
 * The boundary, given a section of its own.
 *
 * Most products bury this in a footer disclaimer. Here it is a stated position,
 * because being clear about what the system will not do is part of being
 * trustworthy about what it will.
 */
function Boundary() {
  return (
    <section className="border-b border-line">
      <div className="mx-auto max-w-3xl px-6 py-20 text-center">
        <p className="font-mono text-[0.6875rem] tracking-[0.2em] text-rubric uppercase">
          What Ilmi does not do
        </p>
        <p className="mt-6 font-reading text-xl leading-relaxed text-balance text-ink md:text-2xl">
          Ilmi gives religious context and evidence. It does not issue rulings, and it does
          not resolve scholarly disagreement by choosing a side.
        </p>
        <p className="mx-auto mt-6 max-w-[52ch] text-sm text-ink-muted">
          For a question about your own circumstances, it will show you what the evidence
          says and point you to a qualified scholar for a binding answer. That boundary is
          built into the system, not written into a disclaimer.
        </p>
      </div>
    </section>
  );
}

function Foot() {
  return (
    <footer className="mx-auto max-w-6xl px-6 py-14">
      <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2 text-accent">
          <Mark />
          <span className="font-reading text-ink">Ilmi</span>
        </div>
        <p className="font-mono text-[0.6875rem] tracking-wide text-ink-faint">
          Religious context from verified ahadith — not a fatwa.
        </p>
      </div>
    </footer>
  );
}
