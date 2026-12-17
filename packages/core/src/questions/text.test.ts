import { describe, expect, it } from "bun:test";
import { cleanQuestion, clusterPopularity, decodeEntities, detectLanguage, percentiles, rawEngagement } from "./text.ts";

describe('question bank text', () => {
  it('decodes the entities Stack Exchange titles arrive with', () => {
    expect(decodeEntities('Is it &quot;haram&quot; to say &#39;OK&#39; &amp; smile?')).toBe(`Is it "haram" to say 'OK' & smile?`);
    expect(decodeEntities('&#x627;&#1604;')).toBe('ال');
    expect(decodeEntities('&bogus;')).toBe('&bogus;');
  });

  it('strips links, addresses and phone numbers but keeps hadith and verse numbers', () => {
    expect(cleanQuestion('Call me on +92 300 1234567 about zakat on gold?')).toBe('Call me on about zakat on gold?');
    expect(cleanQuestion('Is Bukhari 5063 about marriage? see https://x.y/z')).toBe('Is Bukhari 5063 about marriage? see');
    expect(cleanQuestion('What does 2:255 mean, mail me a@b.com')).toBe('What does 2:255 mean, mail me');
    expect(cleanQuestion('<p>Why <b>fast</b>?</p>')).toBe('Why fast ?');
  });

  it('rejects a word and cuts an essay at a word boundary', () => {
    expect(cleanQuestion('Salah?')).toBeNull();
    const long = cleanQuestion('word '.repeat(200));
    expect(long!.length).toBeLessThanOrEqual(501);
    expect(long!.endsWith('word…')).toBe(true);
  });

  it('tells English, Urdu and Arabic apart, and lets the source label win', () => {
    expect(detectLanguage('Can I pray with nail polish?')).toBe('en');
    expect(detectLanguage('کیا روزے میں دانت صاف کر سکتے ہیں؟')).toBe('ur');
    expect(detectLanguage('هل يجوز الصيام بدون سحور؟')).toBe('ar');
    expect(detectLanguage('anything', 'Urdu')).toBe('ur');
    expect(detectLanguage('quelque chose', 'fr')).toBeNull();
    expect(detectLanguage('Is music haram?', 'Unknown')).toBe('en');
  });

  it('ranks engagement within a source on a 0..1 scale', () => {
    expect(percentiles([10, 30, 20])).toEqual([0, 1, 0.5]);
    expect(percentiles([5, 5, 9])).toEqual([0.25, 0.25, 1]);
    expect(percentiles([null, null])).toEqual([0.5, 0.5]);
    expect(percentiles([7, null])).toEqual([1, 0]);
  });

  it('prefers views, then votes and answers', () => {
    expect(rawEngagement({ views: 900, score: 3, answers: 1 })).toBe(900);
    expect(rawEngagement({ score: -4, answers: 2 })).toBe(4);
    expect(rawEngagement({})).toBeNull();
  });

  it('rewards a question asked on more than one source', () => {
    expect(clusterPopularity([1, 0], 1)).toBe(3);
    expect(clusterPopularity([1, 0], 2)).toBe(4.5);
  });
});
