import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Loader2, Search } from "lucide-react";
import type { CollectionHolding, LibraryResponse } from "@ilmi/contracts";
import { getLibrary } from "../lib/api";
import { Spine, pigmentFor } from "../components/Spine";

/**
 * The library, as a shelf.
 *
 * Every number is counted from the graph at request time. Nothing here is
 * aspirational: a collection appears because its narrations are present and
 * retrievable, not because we intend to add it. This is the page a reader
 * consults to decide what the answers rest on, so a shelf showing books we
 * hoped to hold would be the single most dishonest surface in the product.
 */
export function Sources({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<LibraryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    getLibrary()
      .then(setData)
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : "Could not load the library"),
      );
  }, []);

  const all = data?.collections ?? [];
  const max = all.reduce((m, c) => Math.max(m, c.hadithCount), 0);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? all.filter((c) => c.name.toLowerCase().includes(q)) : all;
  }, [all, query]);

  // Hover wins over selection, so moving along the shelf always previews the
  // volume under the cursor rather than arguing with an earlier click.
  const shown = all.find((c) => c.name === (hovered ?? selected)) ?? null;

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

      <main className="mx-auto max-w-5xl px-6 pt-16 pb-28">
        <div className="text-center">
          <h1 className="font-reading text-3xl leading-tight text-ink">The Ilmi library</h1>
          <p className="mx-auto mt-3 max-w-[46ch] leading-relaxed text-ink-muted">
            Every answer is built only from what is on this shelf, and cites the narration it came
            from. These are counted from the corpus itself, not from a list of intentions.
          </p>
        </div>

        {error && (
          <p className="mx-auto mt-12 max-w-md rounded border border-line bg-surface px-4 py-3 text-center text-sm text-ink-muted">
            {error}
          </p>
        )}

        {!data && !error && (
          <div className="mt-24 grid place-items-center">
            <Loader2 className="size-5 animate-spin text-ink-faint" aria-label="Loading" />
          </div>
        )}

        {data && all.length === 0 && (
          <p className="mx-auto mt-16 max-w-lg rounded border border-line bg-surface px-5 py-6 text-center text-ink-muted">
            The shelf is empty. Nothing has been ingested, so Ilmi cannot answer from anything —
            and will say so rather than answering from memory.
          </p>
        )}

        {data && all.length > 0 && (
          <>
            <label className="relative mx-auto mt-10 block max-w-md">
              <Search
                className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-faint"
                aria-hidden
              />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search collections"
                className="w-full rounded-full border border-line bg-surface py-2.5 ps-10 pe-4 text-sm text-ink placeholder:text-ink-faint focus:border-accent-dim focus:outline-none"
              />
            </label>

            {/* ── The shelf ───────────────────────────────────────────────── */}
            <section className="mt-16" aria-label="Collections">
              <div
                className="flex items-end justify-center gap-[3px]"
                style={{ minHeight: 300 }}
                onMouseLeave={() => setHovered(null)}
              >
                {matches.map((c) => (
                  <Spine
                    key={c.name}
                    holding={c}
                    max={max}
                    raised={(hovered ?? selected) === c.name}
                    onHover={() => setHovered(c.name)}
                    onSelect={() => setSelected(c.name)}
                  />
                ))}
              </div>

              {/* The board. Wider than the books, a hairline rather than
                  furniture — the volumes should be the only solid things. */}
              <div className="mx-auto h-px w-full max-w-lg bg-line-strong" />
              <div
                aria-hidden
                className="mx-auto h-6 w-full max-w-lg"
                style={{
                  background:
                    "linear-gradient(to bottom, rgba(0,0,0,0.45), rgba(0,0,0,0))",
                }}
              />

              {/* Reserved height: the caption appearing must not shift the
                  shelf, which would make hovering feel unstable. */}
              <div className="grid h-16 place-items-center text-center">
                {shown ? (
                  <div>
                    <p className="font-reading text-lg text-scripture">{shown.name}</p>
                    <p className="mt-1 font-mono text-[0.6875rem] tracking-wider text-ink-faint">
                      {shown.hadithCount.toLocaleString()} ahadith ·{" "}
                      {shown.translationCount.toLocaleString()} translations ·{" "}
                      {shown.enrichedCount.toLocaleString()} searchable
                    </p>
                  </div>
                ) : (
                  <p className="font-mono text-[0.625rem] tracking-widest text-ink-faint uppercase">
                    Hover a volume
                  </p>
                )}
              </div>
            </section>

            <Totals totals={data.totals} />

            <section className="mt-14" aria-label="Holdings">
              <p className="font-mono text-[0.625rem] tracking-widest text-ink-faint uppercase">
                Browse · {matches.length} of {all.length}
              </p>
              <ul className="mt-4 divide-y divide-line overflow-hidden rounded border border-line">
                {matches.map((c, i) => (
                  <HoldingRow key={c.name} index={i + 1} holding={c} />
                ))}
              </ul>
            </section>

            <p className="mt-10 text-center text-xs text-ink-faint">
              Collections are added as they pass verification upstream. What is not on this shelf
              cannot be cited, and Ilmi will decline rather than answer without it.
            </p>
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
    <dl className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded border border-line bg-line sm:grid-cols-4">
      {items.map((i) => (
        <div key={i.label} className="bg-surface px-5 py-4 text-center">
          <dd className="font-reading text-2xl text-ink">{i.value.toLocaleString()}</dd>
          <dt className="mt-1 font-mono text-[0.625rem] tracking-widest text-ink-faint uppercase">
            {i.label}
          </dt>
        </div>
      ))}
    </dl>
  );
}

function HoldingRow({ holding, index }: { holding: CollectionHolding; index: number }) {
  const p = pigmentFor(holding.name);
  const partial = holding.hadithCount > 0 && holding.enrichedCount < holding.hadithCount;

  return (
    <li className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-surface px-5 py-4">
      <span className="font-mono text-[0.625rem] text-ink-faint tabular-nums">
        {String(index).padStart(2, "0")}
      </span>
      <span
        aria-hidden
        className="h-7 w-[5px] shrink-0 rounded-[1px]"
        style={{ background: p.lip }}
      />
      <div className="min-w-0 flex-1">
        <p className="font-reading text-base text-scripture">{holding.name}</p>
        <p className="mt-0.5 font-mono text-[0.625rem] tracking-wider text-ink-faint">
          AR {holding.byLanguage.ar.toLocaleString()} · EN {holding.byLanguage.en.toLocaleString()}{" "}
          · UR {holding.byLanguage.ur.toLocaleString()}
          {holding.chapterCount > 0 && ` · ${holding.chapterCount} kitabs`}
        </p>
      </div>
      <div className="text-end">
        <p className="font-reading text-lg text-ink">{holding.hadithCount.toLocaleString()}</p>
        <p className="font-mono text-[0.625rem] tracking-widest text-ink-faint uppercase">
          ahadith
        </p>
      </div>
      {partial && (
        // Stated, never hidden: a narration without embeddings is in the graph
        // and cannot be retrieved, so the total alone promises more than the
        // system can answer from.
        <p className="w-full text-xs text-ink-muted">
          {holding.enrichedCount.toLocaleString()} of {holding.hadithCount.toLocaleString()}{" "}
          searchable — the rest are loaded but not indexed, and cannot be cited yet.
        </p>
      )}
    </li>
  );
}
