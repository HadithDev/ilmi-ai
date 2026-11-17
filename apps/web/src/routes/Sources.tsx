import { useEffect, useState } from "react";
import { ArrowLeft, Loader2 } from "lucide-react";
import type { CollectionHolding, LibraryResponse } from "@ilmi/contracts";
import { getLibrary } from "../lib/api";

/**
 * The library, as a shelf.
 *
 * Every number here is counted from the graph at request time. Nothing is
 * aspirational: a collection appears because narrations from it are present
 * and can be retrieved, not because we intend to add it. A shelf showing books
 * we hope to hold would be the single most dishonest surface in the product —
 * it is the page a reader consults to decide what the answers rest on.
 *
 * ── Why the spines are sized ───────────────────────────────────────────────
 * Spine WIDTH encodes how many narrations the collection has, and the FILL
 * encodes how many of those are enriched and therefore reachable by
 * retrieval. So a half-ingested book looks half-ingested from across the room,
 * and nobody has to read a number to see it. This is the same inversion the
 * tokens describe: the interface recedes, the corpus is what has presence.
 */

/**
 * Spine colours, drawn from the manuscript palette rather than picked for
 * variety: iron-gall, malachite, ochre, indigo, madder, verdigris. Assigned
 * deterministically by name so a collection keeps its colour between visits —
 * a shelf that reshuffles its colours is a shelf you cannot learn.
 */
const PIGMENTS = [
  { spine: "#2b3b37", edge: "#3f5f53", ink: "#cfe0d8" },
  { spine: "#3a3326", edge: "#5c4f36", ink: "#e8dcc2" },
  { spine: "#2a3340", edge: "#3d4c60", ink: "#d2dcea" },
  { spine: "#3b2a26", edge: "#5a3a31", ink: "#ecd3c9" },
  { spine: "#26332e", edge: "#364b42", ink: "#cfe3d9" },
  { spine: "#332a38", edge: "#4a3c52", ink: "#e0d2e8" },
] as const;

function pigment(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return PIGMENTS[h % PIGMENTS.length]!;
}

/** Spine width in px, compressed so one large collection cannot crush the rest. */
function spineWidth(count: number, max: number): number {
  if (max <= 0) return 34;
  const t = Math.sqrt(count / max); // sqrt, so small books stay legible
  return Math.round(34 + t * 34);
}

function spineHeight(count: number, max: number): number {
  if (max <= 0) return 220;
  const t = Math.sqrt(count / max);
  return Math.round(190 + t * 70);
}

export function Sources({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<LibraryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);

  useEffect(() => {
    getLibrary()
      .then(setData)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load the library"));
  }, []);

  const collections = data?.collections ?? [];
  const max = collections.reduce((m, c) => Math.max(m, c.hadithCount), 0);
  const active = collections.find((c) => c.name === hovered) ?? null;

  return (
    <div className="min-h-dvh bg-ground text-ink">
      <header className="flex h-12 items-center border-b border-line bg-surface px-3">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-2 rounded px-2 py-1 text-sm text-ink-faint transition-colors hover:bg-raised hover:text-ink"
        >
          <ArrowLeft className="size-4" aria-hidden />
          Back to chat
        </button>
      </header>

      <main className="mx-auto max-w-5xl px-6 pt-16 pb-24">
        <p className="font-mono text-[0.6875rem] tracking-widest text-accent uppercase">Sources</p>
        <h1 className="mt-4 font-reading text-3xl leading-tight text-ink">The Ilmi library</h1>
        <p className="mt-4 max-w-[58ch] leading-relaxed text-ink-muted">
          Every answer Ilmi gives is built only from what is on this shelf, and cites the narration
          it came from. Nothing here is aspirational — these are counted from the corpus itself at
          the moment you loaded this page.
        </p>

        {error && (
          <p className="mt-10 rounded border border-line bg-surface px-4 py-3 text-sm text-ink-muted">
            {error}
          </p>
        )}

        {!data && !error && (
          <div className="mt-20 grid place-items-center">
            <Loader2 className="size-5 animate-spin text-ink-faint" aria-label="Loading" />
          </div>
        )}

        {data && (
          <>
            <Totals totals={data.totals} />

            {collections.length === 0 ? (
              <p className="mt-16 rounded border border-line bg-surface px-5 py-6 text-ink-muted">
                The shelf is empty. No narrations have been ingested yet, so Ilmi cannot answer
                from anything — and will say so rather than answering from memory.
              </p>
            ) : (
              <>
                {/* The shelf */}
                <div className="mt-20 select-none">
                  <div
                    className="flex items-end justify-center gap-[3px]"
                    style={{ minHeight: 280 }}
                    onMouseLeave={() => setHovered(null)}
                  >
                    {collections.map((c) => (
                      <Spine
                        key={c.name}
                        holding={c}
                        max={max}
                        raised={hovered === c.name}
                        onHover={() => setHovered(c.name)}
                      />
                    ))}
                  </div>

                  {/* The shelf board itself — a hairline, not furniture. */}
                  <div className="mx-auto h-px max-w-xl bg-line-strong" />

                  {/* Reserved height: the caption appearing must not shift the
                      shelf upward, which would make hovering feel unstable. */}
                  <div className="mt-5 grid h-12 place-items-center text-center">
                    {active ? (
                      <div>
                        <p className="font-reading text-lg text-scripture">{active.name}</p>
                        <p className="mt-1 font-mono text-[0.6875rem] tracking-wider text-ink-faint">
                          {active.hadithCount.toLocaleString()} ahadith ·{" "}
                          {active.translationCount.toLocaleString()} translations
                        </p>
                      </div>
                    ) : (
                      <p className="font-mono text-[0.6875rem] tracking-widest text-ink-faint uppercase">
                        Hover a volume
                      </p>
                    )}
                  </div>
                </div>

                <div className="mt-20 space-y-3">
                  {collections.map((c) => (
                    <HoldingCard key={c.name} holding={c} />
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function Totals({ totals }: { totals: LibraryResponse["totals"] }) {
  const items = [
    { label: "Collections", value: totals.collections },
    { label: "Ahadith", value: totals.hadith },
    { label: "Translations", value: totals.translations },
    { label: "Searchable", value: totals.enriched },
  ];
  return (
    <dl className="mt-12 grid grid-cols-2 gap-px overflow-hidden rounded border border-line bg-line sm:grid-cols-4">
      {items.map((i) => (
        <div key={i.label} className="bg-surface px-5 py-4">
          <dd className="font-reading text-2xl text-ink">{i.value.toLocaleString()}</dd>
          <dt className="mt-1 font-mono text-[0.625rem] tracking-widest text-ink-faint uppercase">
            {i.label}
          </dt>
        </div>
      ))}
    </dl>
  );
}

function Spine({
  holding,
  max,
  raised,
  onHover,
}: {
  holding: CollectionHolding;
  max: number;
  raised: boolean;
  onHover: () => void;
}) {
  const p = pigment(holding.name);
  const w = spineWidth(holding.hadithCount, max);
  const h = spineHeight(holding.hadithCount, max);
  // The portion of this collection that retrieval can actually reach.
  const reach = holding.hadithCount > 0 ? holding.enrichedCount / holding.hadithCount : 0;

  return (
    <button
      type="button"
      onMouseEnter={onHover}
      onFocus={onHover}
      aria-label={`${holding.name}, ${holding.hadithCount} ahadith`}
      className="relative overflow-hidden rounded-t-[2px] transition-transform duration-200 ease-out focus:outline-none"
      style={{
        width: w,
        height: h,
        background: p.spine,
        borderInlineStart: `1px solid ${p.edge}`,
        borderInlineEnd: `1px solid ${p.edge}`,
        borderTop: `1px solid ${p.edge}`,
        transform: raised ? "translateY(-14px)" : "none",
      }}
    >
      {/* Enriched fill: how much of this volume is reachable by retrieval.
          Drawn from the bottom, like ink settling. */}
      <span
        aria-hidden
        className="absolute inset-x-0 bottom-0"
        style={{ height: `${reach * 100}%`, background: p.edge, opacity: 0.45 }}
      />
      <span
        className="absolute inset-0 grid place-items-center"
        style={{ color: p.ink }}
      >
        <span
          className="font-reading text-[0.8125rem] whitespace-nowrap"
          style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}
        >
          {holding.name}
        </span>
      </span>
    </button>
  );
}

function HoldingCard({ holding }: { holding: CollectionHolding }) {
  const reachable = holding.hadithCount > 0 && holding.enrichedCount < holding.hadithCount;
  return (
    <div className="rounded border border-line bg-surface px-5 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="font-reading text-lg text-scripture">{holding.name}</h2>
        <p className="font-mono text-[0.6875rem] tracking-wider text-ink-faint">
          {holding.hadithCount.toLocaleString()} ahadith
        </p>
      </div>

      <dl className="mt-3 flex flex-wrap gap-x-7 gap-y-1 font-mono text-[0.6875rem] text-ink-faint">
        <Stat label="Arabic" value={holding.byLanguage.ar} />
        <Stat label="English" value={holding.byLanguage.en} />
        <Stat label="Urdu" value={holding.byLanguage.ur} />
        {holding.chapterCount > 0 && <Stat label="Kitabs" value={holding.chapterCount} />}
      </dl>

      {reachable && (
        // Stated rather than hidden: a narration without embeddings is in the
        // graph and cannot be retrieved, so the total alone would promise more
        // than the system can answer from.
        <p className="mt-3 text-xs text-ink-muted">
          {holding.enrichedCount.toLocaleString()} of {holding.hadithCount.toLocaleString()} are
          searchable so far — the rest are loaded but not yet indexed, and cannot be cited.
        </p>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex gap-2">
      <dt className="tracking-widest uppercase">{label}</dt>
      <dd className="text-ink-muted">{value.toLocaleString()}</dd>
    </div>
  );
}
