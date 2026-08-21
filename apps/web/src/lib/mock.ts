/**
 * Fixture data for building the interface before the agent exists.
 *
 * Deliberately shaped as real `AskResponse` values rather than convenient
 * placeholders, and deliberately awkward: a long Arabic hadith, an Urdu
 * translation in Nastaliq, and a `partial` sufficiency answer. Designing
 * against tidy fixtures is how layouts that break on real content get shipped.
 *
 * The hadith below is the canonical example from the retrieval design — the
 * question and the text that answers it share almost no vocabulary.
 */

export interface MockCitation {
  hadithId: string;
  reference: string;
  collection: string;
  grade: "sahih";
  text: { ar?: string; ur?: string; en?: string };
  narrator: string;
  usedFor: string;
}

export interface MockTurn {
  id: string;
  question: string;
  answer: string;
  citations: MockCitation[];
  sufficiency: "sufficient" | "partial" | "none";
  traversal: Array<{ from: string; edge: string; to: string; status: "verified" | "derived" }>;
}

export const CITATIONS: MockCitation[] = [
  {
    hadithId: "bukhari-1933",
    reference: "Sahih Bukhari 1933",
    collection: "Sahih Bukhari",
    grade: "sahih",
    narrator: "Abu Hurayra",
    usedFor: "the forgetfulness exception",
    text: {
      ar: "مَنْ نَسِيَ وَهُوَ صَائِمٌ فَأَكَلَ أَوْ شَرِبَ فَلْيُتِمَّ صَوْمَهُ، فَإِنَّمَا أَطْعَمَهُ اللَّهُ وَسَقَاهُ",
      ur: "جو شخص روزے کی حالت میں بھول کر کھا پی لے تو اسے چاہیے کہ اپنا روزہ پورا کرے، کیونکہ اسے اللہ نے کھلایا اور پلایا ہے۔",
      en: "Whoever forgets that he is fasting and eats or drinks should complete his fast, for it was Allah who fed him and gave him drink.",
    },
  },
  {
    hadithId: "muslim-1155",
    reference: "Sahih Muslim 1155",
    collection: "Sahih Muslim",
    grade: "sahih",
    narrator: "Abu Hurayra",
    usedFor: "corroborating narration",
    text: {
      ar: "إِذَا نَسِيَ فَأَكَلَ وَشَرِبَ فَلْيُتِمَّ صَوْمَهُ",
      en: "If he forgets and eats and drinks, let him complete his fast.",
    },
  },
];

export const TURN: MockTurn = {
  id: "t1",
  question: "I ate something by mistake while I was fasting — did my fast break?",
  answer:
    "The verified narrations address this situation directly. Eating or drinking " +
    "out of forgetfulness while fasting does not invalidate the fast, and the " +
    "person is instructed to complete the day as normal.[1] A parallel narration " +
    "in another collection records the same ruling in shorter form.[2]\n\n" +
    "The reasoning given in the text itself is notable: the act is attributed to " +
    "divine provision rather than to the person's own choice, which is why it " +
    "falls outside the ordinary nullifiers of fasting.\n\n" +
    "This is the general position the evidence supports. Circumstances vary, and " +
    "a qualified scholar is the right person to consult for a binding ruling on " +
    "your specific case.",
  citations: CITATIONS,
  sufficiency: "sufficient",
  traversal: [
    { from: "Nullifiers of fasting", edge: "ABOUT", to: "bukhari-1934", status: "derived" },
    { from: "bukhari-1934", edge: "QUALIFIES", to: "bukhari-1933", status: "verified" },
    { from: "bukhari-1933", edge: "CORROBORATES", to: "muslim-1155", status: "derived" },
  ],
};

export const RECENT = [
  "Ruling on combining prayers when travelling",
  "What invalidates wudu",
  "Zakat on gold held as savings",
  "Making up missed fasts after Ramadan",
];
