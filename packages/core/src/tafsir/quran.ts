/**
 * Ayah addressing for corpora keyed by `surah:ayah`.
 *
 * The counts are the Hafs numbering every QUL export uses (6,236 ayahs). An
 * import checks each file's keys against them exactly, so a file with a
 * missing, extra or mistyped key is refused rather than half-loaded.
 */

export const AYAH_COUNTS: readonly number[] = [
  7, 286, 200, 176, 120, 165, 206, 75, 129, 109, 123, 111, 43, 52, 99, 128, 111, 110, 98, 135, 112, 78,
  118, 64, 77, 227, 93, 88, 69, 60, 34, 30, 73, 54, 45, 83, 182, 88, 75, 85, 54, 53, 89, 59, 37, 35, 38,
  29, 18, 45, 60, 49, 62, 55, 78, 96, 29, 22, 24, 13, 14, 11, 11, 18, 12, 12, 30, 52, 52, 44, 28, 28, 20,
  56, 40, 31, 50, 40, 46, 42, 29, 19, 36, 25, 22, 17, 19, 26, 30, 20, 15, 21, 11, 8, 8, 19, 5, 8, 8, 11,
  11, 8, 3, 9, 5, 4, 7, 3, 6, 3, 5, 4, 5, 6,
];

export const TOTAL_AYAHS = 6236;

export interface AyahRef {
  surah: number;
  ayah: number;
}

/** `null` for anything that is not a real ayah, including `2:0` and `115:1`. */
export function parseAyahKey(key: string): AyahRef | null {
  const m = /^(\d{1,3}):(\d{1,3})$/.exec(key.trim());
  if (!m) return null;
  const surah = Number(m[1]);
  const ayah = Number(m[2]);
  const count = AYAH_COUNTS[surah - 1];
  if (count === undefined || ayah < 1 || ayah > count) return null;
  return { surah, ayah };
}

/** Reading order: surah, then ayah. */
export function compareAyahKeys(a: string, b: string): number {
  const x = parseAyahKey(a);
  const y = parseAyahKey(b);
  if (!x || !y) return a < b ? -1 : a > b ? 1 : 0;
  return x.surah - y.surah || x.ayah - y.ayah;
}

/** Every ayah key, in reading order. */
export function allAyahKeys(): string[] {
  const keys: string[] = [];
  AYAH_COUNTS.forEach((count, i) => {
    for (let a = 1; a <= count; a++) keys.push(`${i + 1}:${a}`);
  });
  return keys;
}
