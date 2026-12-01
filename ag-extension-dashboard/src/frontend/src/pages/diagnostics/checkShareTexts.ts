import type { useLanguage } from '@/lib/LanguageContext';

type Translate = ReturnType<typeof useLanguage>['t'];
type Wording = readonly [key: string, defaultValue: string];

/**
 * Which wording a check gets: a likeliest cause from a photo or from symptoms, or a photo with no
 * clear cause (a symptom check is only offered for sharing once it names a cause).
 */
type Variant = 'photo' | 'symptoms' | 'none';

const TITLE: Record<Variant, Wording> = {
  photo: ['share_title_photo_check_cause', 'Photo check: {disease}'],
  symptoms: ['share_title_symptom_check_cause', 'Symptom check: {disease}'],
  none: ['share_title_photo_check', 'Photo check'],
};

/** A farmer's message to their officer. */
const OFFICER: Record<Variant, Wording> = {
  photo: ['diag_officer_message', 'I checked a photo of my {crop}. The check says it may be {disease} ({percent}% sure). Can you confirm what it is?'],
  symptoms: ['diag_officer_message_symptoms', 'I checked the signs on my {crop}. The check says it may be {disease} ({percent}% sure). Can you confirm what it is?'],
  none: ['diag_officer_message_no_cause', 'I checked a photo of my {crop}. The check found no clear cause (plant health: {health}). Can you take a look?'],
};

/** Staff's chat message to a farmer, above the card. */
const MESSAGE: Record<Variant, Wording> = {
  photo: ['diag_share_message', 'Here is what the photo check found on your {crop}: it may be {disease} ({percent}% sure). This is not confirmed yet. The steps to take are below.'],
  symptoms: ['diag_share_message_symptoms', 'Here is what the symptom check found on your {crop}: it may be {disease} ({percent}% sure). This is not confirmed yet. The steps to take are below.'],
  none: ['diag_share_message_no_cause', 'Here is what the photo check found on your {crop}: no clear cause (plant health: {health}). The steps to take are below.'],
};

/** Staff's SMS to a farmer, which has no card, so it holds them back from buying anything. */
const SMS: Record<Variant, Wording> = {
  photo: ['diag_share_sms', 'Photo check on your {crop}: it may be {disease} ({percent}% sure), not confirmed yet. Please do not buy or use any spray or fertilizer until we have talked.'],
  symptoms: ['diag_share_sms_symptoms', 'Symptom check on your {crop}: it may be {disease} ({percent}% sure), not confirmed yet. Please do not buy or use any spray or fertilizer until we have talked.'],
  none: ['diag_share_sms_no_cause', 'Photo check on your {crop}: no clear cause found (plant health: {health}). Please do not buy or use any spray or fertilizer until we have talked.'],
};

export interface CheckFacts {
  source: 'photo' | 'symptoms';
  crop: string;
  /** The likeliest cause in a sentence, or '' when the check found none. */
  disease: string;
  percent: number;
  health: string;
}

/** Every text a shared check needs, in the reader's language. */
export function checkShareTexts(t: Translate, facts: CheckFacts): Record<'title' | 'officer' | 'message' | 'sms', string> {
  const variant: Variant = facts.disease ? facts.source : 'none';
  const params = { crop: facts.crop, disease: facts.disease, percent: facts.percent, health: facts.health };
  const say = ([key, defaultValue]: Wording) => t(key, { defaultValue, ...params });
  return { title: say(TITLE[variant]), officer: say(OFFICER[variant]), message: say(MESSAGE[variant]), sms: say(SMS[variant]) };
}
