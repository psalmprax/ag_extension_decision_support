import type { DiagnosisStepKey } from '@/shared-api/diagnosisWording';

/**
 * Which steps follow a photo check, by the kind of problem it found, and which of a disease
 * entry's own steps use no product. Products and doses never come from a photo.
 */

/** Steps that stop a named disease spreading: shown to farmers too, never products. */
export const HYGIENE_STEP_KEYS: DiagnosisStepKey[] = ['remove_infected', 'clean_tools'];

export interface ProblemSeen {
  /** The model judged the plant healthy. */
  healthy: boolean;
  /** It named a cause, or judged the plant diseased. */
  cause: boolean;
  /** The likeliest cause is a disease (not a pest, a weed or damage), so hygiene steps apply. */
  namedDisease: boolean;
  /** The plant looks stressed or short of nutrients. */
  stressed: boolean;
}

/**
 * Doing steps first and the product line last: hygiene for a named disease, keep it in the
 * field, water and drainage for stress, then watch, record, test and ask before any product.
 * A healthy plant only needs checking again.
 */
export function chooseStepKeys({ healthy, cause, namedDisease, stressed }: ProblemSeen): DiagnosisStepKey[] {
  if (healthy && !cause && !stressed) return ['keep_checking'];
  const keys: DiagnosisStepKey[] = [];
  if (cause && namedDisease) keys.push(...HYGIENE_STEP_KEYS);
  // Plants stay in the field unless the only finding is stress, which does not spread.
  if (cause || !stressed) keys.push('do_not_move');
  if (stressed) keys.push('check_moisture');
  keys.push('monitor', 'record');
  if (stressed) keys.push('test_before_fertiliser');
  keys.push('no_product_from_photo');
  return keys;
}

const words = (text: string): string[] =>
  text.toLowerCase().replace(/\bgrey\b/g, 'gray').split(/[^a-z0-9]+/).filter(Boolean);

/** Words in an entry's id that do not tell one entry from another. */
const GENERIC_ID_WORDS = new Set(['virus', 'disease', 'weed']);

/**
 * The entry a result's name refers to: every telling word of the entry's id is in the name, and
 * the most specific entry wins ("Coffee leaf rust" is coffee_leaf_rust, not rust).
 */
export function matchReferenceId(label: string, ids: string[]): string | undefined {
  const named = new Set(words(label));
  let best: { id: string; size: number } | undefined;
  for (const id of ids) {
    const telling = id.split('_').filter(word => !GENERIC_ID_WORDS.has(word));
    if (telling.length === 0 || !telling.every(word => named.has(word))) continue;
    if (!best || telling.length > best.size) best = { id, size: telling.length };
  }
  return best?.id;
}

/** Words that name a plant disease rather than a pest, a weed or damage. */
const DISEASE_WORDS = new Set([
  'anthracnose', 'bacterial', 'blast', 'blight', 'canker', 'disease', 'fungal', 'greening', 'mildew', 'mold',
  'mosaic', 'mould', 'necrosis', 'rosette', 'rot', 'rust', 'scab', 'sigatoka', 'smut', 'spot', 'streak', 'viral',
  'virus', 'wilt',
]);

/** Whether a result's name is a disease, by its entry when it has one, otherwise by its words. */
export function isDiseaseName(label: string, entryId: string | undefined, notDiseases: ReadonlySet<string>): boolean {
  if (entryId) return !notDiseases.has(entryId);
  return words(label).some(word => DISEASE_WORDS.has(word));
}

/** Product words: a step that names a product, a dose or a feed is not shown from a photo. */
const PRODUCT_STEP = /\b(?:fungicid|insecticid|pesticid|biopesticid|bactericid|herbicid|chemical|spray|neem|bicarbonate|bacillus|bt\b|product|registered|label|disinfect|fertili[sz]|npk|nitrogen|potassium|urea|lime\b|copper|sulphur|sulfur|dose|rate\b)/i;

/**
 * An entry's steps that use no product, treatment first, without repeats. Lines that only say
 * there is no cure are left out: they are not steps.
 */
export function nonChemicalSteps(treatment: string[], prevention: string[]): string[] {
  return [...new Set([...treatment, ...prevention])]
    .filter(step => !PRODUCT_STEP.test(step) && !/^no\b/i.test(step.trim()));
}
