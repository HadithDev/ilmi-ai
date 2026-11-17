import type { CollectionHolding } from "@ilmi/contracts";

/**
 * A volume on the shelf.
 *
 * ── Why it looks physical ──────────────────────────────────────────────────
 * The thing that separates a bookshelf from a bar chart is a single detail: a
 * lighting gradient ACROSS the spine's width. A flat rectangle of colour reads
 * as a UI element; the same rectangle with a dark edge, a highlight a sixth of
 * the way in, and a falloff to a dark far edge reads as a cylinder — as paper
 * wrapped around a block. Everything else here is secondary to that.
 *
 * ── Why it is sized ────────────────────────────────────────────────────────
 * Width encodes narration count and the inner fill encodes how much of the
 * volume carries embeddings, so a half-indexed book looks half-indexed without
 * anyone reading a number. The shelf is a measurement, not an illustration —
 * which is also why no spine is ever drawn for a book we merely intend to add.
 */

/**
 * Manuscript pigments: iron-gall, ochre, indigo, madder, verdigris, aubergine.
 * Assigned deterministically by name, so a collection keeps its colour between
 * visits — a shelf that reshuffles is a shelf you cannot learn.
 */
const PIGMENTS = [
  { base: "#2f3f3a", lip: "#4a6459", ink: "#d7e6de" },
  { base: "#3d3527", lip: "#63543a", ink: "#ece0c6" },
  { base: "#2c3643", lip: "#465873", ink: "#d6e0ee" },
  { base: "#3f2c27", lip: "#653d33", ink: "#f0d7cc" },
  { base: "#28352f", lip: "#3e5a4c", ink: "#d3e7da" },
  { base: "#362c3b", lip: "#54435d", ink: "#e3d5eb" },
] as const;

export function pigmentFor(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return PIGMENTS[h % PIGMENTS.length]!;
}

/**
 * Size is absolute, not relative to the largest collection on the shelf.
 *
 * Scaling against the current maximum seems obvious and is wrong: it makes the
 * biggest book maximally wide *whatever its size*, so a shelf holding a single
 * 34-narration fragment drew it as thick as a complete Sahih. The encoding
 * then says "this is the largest thing here" when the reader takes it to mean
 * "this is a lot" — and it silently rescales every spine each time a book is
 * added, so nothing on the shelf can be compared with what you saw yesterday.
 *
 * REFERENCE is a complete major collection — Bukhari is ~7,185 narrations. A
 * volume at full width is therefore a volume that is actually all there, and a
 * partial ingest looks partial. The shelf thickens as the corpus grows.
 */
const REFERENCE = 7_500;

/**
 * Square-rooted so a collection fifty times larger is about seven times wider
 * rather than fifty: a linear scale would reduce every small book to an
 * invisible sliver and make the shelf unreadable.
 */
export function spineWidth(count: number): number {
  const t = Math.min(1, Math.sqrt(Math.max(0, count) / REFERENCE));
  // Floor of 16px: below that the vertical title is unreadable and the volume
  // stops looking like a book at all.
  return Math.round(16 + t * 50);
}

export function spineHeight(count: number): number {
  const t = Math.min(1, Math.sqrt(Math.max(0, count) / REFERENCE));
  // Height varies far less than width. Real shelves hold books of similar
  // height and wildly different thickness, and the eye reads thickness as
  // quantity far more readily than it reads height.
  return Math.round(214 + t * 64);
}

/** The cylinder. Dark edge, highlight near the hinge, falloff, dark far edge. */
const LIGHTING =
  "linear-gradient(90deg," +
  " rgba(0,0,0,0.30) 0%," +
  " rgba(255,255,255,0.12) 16%," +
  " rgba(255,255,255,0.045) 40%," +
  " rgba(0,0,0,0.10) 72%," +
  " rgba(0,0,0,0.34) 100%)";

export function Spine({
  holding,
  raised,
  onHover,
  onSelect,
}: {
  holding: CollectionHolding;
  raised: boolean;
  onHover: () => void;
  onSelect: () => void;
}) {
  const p = pigmentFor(holding.name);
  const w = spineWidth(holding.hadithCount);
  const h = spineHeight(holding.hadithCount);
  const reach = holding.hadithCount > 0 ? holding.enrichedCount / holding.hadithCount : 0;

  return (
    <button
      type="button"
      onMouseEnter={onHover}
      onFocus={onHover}
      onClick={onSelect}
      aria-label={`${holding.name}: ${holding.hadithCount} ahadith, ${holding.enrichedCount} searchable`}
      className="group relative shrink-0 rounded-t-[2px] transition-[height,filter] duration-300 ease-out focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none"
      style={{
        width: w,
        // Height rather than translate: the book rises OUT of the shelf while
        // its foot stays on the board, which is how a volume actually moves
        // when you pull it. Translating the whole spine lifts the foot too and
        // reads as floating.
        height: raised ? h + 18 : h,
        background: p.base,
        filter: raised ? "brightness(1.18)" : "none",
      }}
    >
      {/* Indexed portion — drawn from the foot, like ink settling. */}
      <span
        aria-hidden
        className="absolute inset-x-0 bottom-0 rounded-b-[1px]"
        style={{ height: `${reach * 100}%`, background: p.lip, opacity: 0.4 }}
      />

      {/* The cylinder. Above the fill so the whole spine is lit as one object. */}
      <span aria-hidden className="absolute inset-0 rounded-t-[2px]" style={{ background: LIGHTING }} />

      <span className="absolute inset-x-0 top-3 bottom-8 grid place-items-center overflow-hidden">
        <span
          className="font-reading text-[0.75rem] leading-none whitespace-nowrap"
          style={{ writingMode: "vertical-rl", transform: "rotate(180deg)", color: p.ink }}
        >
          {holding.name}
        </span>
      </span>

      {/* The emblem near the foot — the one ornament, standing in for the
          publisher's device pressed into a real spine. */}
      <span
        aria-hidden
        className="absolute bottom-3 left-1/2 size-[7px] -translate-x-1/2 rounded-full"
        style={{ background: p.ink, opacity: 0.45 }}
      />
    </button>
  );
}
