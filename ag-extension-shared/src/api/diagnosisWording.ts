/**
 * How a photo check's results are worded, shared by the server (which writes them) and the
 * app (which shows and translates them).
 *
 * Every result is shown as "Possible <name>", so the names themselves carry no hedging of
 * their own: vision models often write "Unconfirmed Cassava Mosaic Disease" or "Suspected
 * Caterpillar Whorl Feeding", which then reads "Possible unconfirmed ...".
 */

const HEDGE_PREFIX = /^(?:(?:possible|possibly|probable|probably|likely|suspected|unconfirmed|potential|might\s+be|may\s+be|could\s+be)\b[\s:,-]*)+/i;
const HEDGE_SUFFIX = /\s*\((?:unconfirmed|suspected|possible|not\s+confirmed)\)\s*$/i;

/** A word in capitals with at least two letters (CMD, BXW), kept as written. */
function isAcronym(word: string): boolean {
  const letters = word.replace(/[^A-Za-z]/g, '');
  return letters.length >= 2 && letters === letters.toUpperCase();
}

/**
 * A result's name without hedging words, in sentence case: "Unconfirmed Cassava Mosaic Disease
 * (CMD)" becomes "Cassava mosaic disease (CMD)". Title Case is only undone when every word is
 * capitalised, so a name already in sentence case keeps its proper nouns.
 */
export function cleanDiagnosisLabel(label: string): string {
  let text = label.trim();
  let previous = '';
  while (text !== previous) {
    previous = text;
    text = text.replace(HEDGE_PREFIX, '').replace(HEDGE_SUFFIX, '').trim();
  }
  if (!text) return label.trim();
  const words = text.split(/\s+/);
  const titleCase = words.length > 1 && words.every(w => !/^[a-z]/.test(w));
  const cased = titleCase
    ? words.map((w, i) => (i === 0 || isAcronym(w) ? w : w.toLowerCase())).join(' ')
    : text;
  return cased.charAt(0).toUpperCase() + cased.slice(1);
}

/**
 * First words that keep their capital inside a sentence: a place (Panama disease) or the
 * Latin genus of the pathogen or pest a common name starts with (Fusarium wilt).
 */
const PROPER_FIRST_WORDS = new Set([
  'panama', 'alternaria', 'aspergillus', 'bactrocera', 'bemisia', 'bipolaris', 'botrytis', 'busseola', 'cercospora',
  'chilo', 'colletotrichum', 'erwinia', 'exserohilum', 'fusarium', 'helicoverpa', 'magnaporthe', 'mycosphaerella',
  'pectobacterium', 'peronosclerospora', 'phytophthora', 'prostephanus', 'pseudomonas', 'puccinia', 'pyricularia',
  'pythium', 'ralstonia', 'rhizoctonia', 'sclerotinia', 'sesamia', 'septoria', 'sitophilus', 'spodoptera', 'striga',
  'tuta', 'ustilago', 'xanthomonas',
]);

/**
 * A cleaned name placed inside a sentence ("Possible cassava mosaic disease"): a lower-case
 * first letter, unless the first word is an acronym (CMD), a place or a genus (Fusarium wilt).
 */
export function labelInSentence(name: string): string {
  const first = name.split(/\s+/)[0] ?? '';
  if (isAcronym(first) || PROPER_FIRST_WORDS.has(first.replace(/[^A-Za-z]/g, '').toLowerCase())) return name;
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/**
 * The standard steps after a photo check, by key, so the app can show them in the reader's
 * language. The English text is what the server stores and sends.
 */
export const DIAGNOSIS_STEPS = {
  monitor: 'Monitor the affected plants and the ones around them for changes. Photograph both sides of the leaves and the whole plant.',
  do_not_move: 'Do not move plants or plant parts from this field to other fields until you know what it is.',
  record: 'Record the crop, growth stage, where in the field you see it, when it started and any recent rain or watering. Share this with your extension officer.',
  no_product_from_photo: 'Do not choose a pesticide or fertilizer from a photo alone. First find the cause, and which products are allowed where you farm.',
  check_moisture: 'Check soil moisture and drainage before changing irrigation; discoloration can have several causes.',
  test_before_fertiliser: 'A photograph cannot confirm a nutrient deficiency. Use an appropriate soil or leaf-tissue test before choosing fertilizer.',
  remove_infected: 'Pick off the worst-affected leaves and take them out of the field in a bag. Bury them away from your crops; do not compost them or leave them on the ground. Ask your extension officer before you pull out whole plants.',
  clean_tools: 'Clean your tools, hands and boots after working among affected plants, before you go to healthy ones.',
  keep_checking: 'Keep checking your crop every week. If you see a change, take a new photo and check again.',
  /** The farmer's wording of no_product_from_photo: a farmer asks an officer rather than weighing products. */
  ask_before_spray: 'Ask your extension officer before you buy or use any spray or fertilizer.',
} as const;

export type DiagnosisStepKey = keyof typeof DIAGNOSIS_STEPS;

/**
 * The hand-written entry for a cause a photo check named, for officers to check it in the
 * field: its known signs, and its steps that use no product.
 */
export interface DiseaseReference {
  /** The entry's name, in sentence case ("Late blight"). */
  name: string;
  signs: string[];
  /** General practice, never products or doses: the officer checks it fits the area. */
  nonChemicalSteps: string[];
}
