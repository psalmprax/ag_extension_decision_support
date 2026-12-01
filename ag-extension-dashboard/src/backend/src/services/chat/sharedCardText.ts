/**
 * A shared card as plain text, for a farmer who reads their thread by SMS, WhatsApp or
 * Telegram, where cards do not show. The same facts as the card, in the farmer's language
 * (English, Kiswahili, French or Portuguese; others get English, as for every channel
 * notice). Names the card carries (a crop, a disease, a place, an answer) stay as written.
 * The Kiswahili, French and Portuguese wording should be checked by a native speaker, like
 * the rest of the channel copy.
 */
import type { SharedAlertCard, SharedCard, SharedConditionsCard, SharedDiagnosisCard, SharedVisitCard } from '@/shared-api/chatShare';
import { smsLanguage, type SmsLanguage } from '@/services/sms/smsCopy';
import { weatherConditionText } from '@/services/notify/noticeCopy';
import { timeZoneFor } from '@/services/country/localTime';
import { findCountry } from '@/shared-api/countries';
import { toPlainText } from './plainText';
import { shareFallbackContent } from './sharedCards';

const COPY = {
    check_photo: {
        en: 'Photo check of {crop} ({date}): it may be {cause}. This is not confirmed yet.',
        sw: 'Ukaguzi wa picha wa {crop} ({date}): huenda ni {cause}. Bado haijathibitishwa.',
        fr: 'Contrôle photo de {crop} ({date}) : il pourrait s’agir de {cause}. Ce n’est pas encore confirmé.',
        pt: 'Verificação por foto de {crop} ({date}): pode ser {cause}. Ainda não está confirmado.',
    },
    check_symptoms: {
        en: 'Symptom check of {crop} ({date}): it may be {cause}. This is not confirmed yet.',
        sw: 'Ukaguzi wa dalili wa {crop} ({date}): huenda ni {cause}. Bado haijathibitishwa.',
        fr: 'Contrôle des symptômes de {crop} ({date}) : il pourrait s’agir de {cause}. Ce n’est pas encore confirmé.',
        pt: 'Verificação de sintomas de {crop} ({date}): pode ser {cause}. Ainda não está confirmado.',
    },
    check_no_cause: {
        en: 'Photo check of {crop} ({date}): no clear cause found.',
        sw: 'Ukaguzi wa picha wa {crop} ({date}): hakuna chanzo wazi kilichopatikana.',
        fr: 'Contrôle photo de {crop} ({date}) : aucune cause claire trouvée.',
        pt: 'Verificação por foto de {crop} ({date}): não foi encontrada uma causa clara.',
    },
    cause_sure: {
        en: '{cause} ({percent}% sure)',
        sw: '{cause} (uhakika {percent}%)',
        fr: '{cause} (sûr à {percent} %)',
        pt: '{cause} ({percent}% de certeza)',
    },
    no_products: {
        en: 'Do not buy or use any spray or fertilizer until we have talked.',
        sw: 'Usinunue wala usitumie dawa yoyote ya kunyunyizia au mbolea hadi tuzungumze.',
        fr: 'N’achetez et n’utilisez aucun produit à pulvériser ni engrais avant que nous en ayons parlé.',
        pt: 'Não compre nem use nenhum produto para pulverizar nem fertilizante até falarmos.',
    },
    your_crop: { en: 'your crop', sw: 'zao lako', fr: 'votre culture', pt: 'a sua cultura' },
    sources: { en: 'Sources: {titles}', sw: 'Vyanzo: {titles}', fr: 'Sources : {titles}', pt: 'Fontes: {titles}' },
    guide: { en: 'Guide: {title}', sw: 'Mwongozo: {title}', fr: 'Guide : {title}', pt: 'Guia: {title}' },
    guide_from: { en: 'From {source}', sw: 'Kutoka {source}', fr: 'Source : {source}', pt: 'Fonte: {source}' },
    general: {
        en: 'General guidance, not checked against a source.',
        sw: 'Huu ni mwongozo wa jumla, haujakaguliwa dhidi ya chanzo.',
        fr: 'Conseil général, non vérifié dans une source.',
        pt: 'Orientação geral, não verificada numa fonte.',
    },
    alert_title: { en: 'Alert ({date}):', sw: 'Tahadhari ({date}):', fr: 'Alerte ({date}) :', pt: 'Alerta ({date}):' },
    crop_stress: {
        en: 'Satellite images show your {crop} was less green last month than usual for the time of year.',
        sw: 'Picha za setilaiti zinaonyesha kwamba mwezi uliopita {crop} yako haikuwa ya kijani kama kawaida kwa wakati huu wa mwaka.',
        fr: 'Selon les images satellite, votre culture de {crop} était moins verte le mois dernier que d’habitude à cette période de l’année.',
        pt: 'As imagens de satélite mostram que, no mês passado, a sua cultura de {crop} esteve menos verde do que o habitual para esta época do ano.',
    },
    crop_stress_field: {
        en: 'Satellite images show your field "{field}" ({crop}) was less green last month than usual for the time of year.',
        sw: 'Picha za setilaiti zinaonyesha kwamba mwezi uliopita shamba lako "{field}" ({crop}) halikuwa la kijani kama kawaida kwa wakati huu wa mwaka.',
        fr: 'Selon les images satellite, votre parcelle « {field} » ({crop}) était moins verte le mois dernier que d’habitude à cette période de l’année.',
        pt: 'As imagens de satélite mostram que, no mês passado, o seu campo "{field}" ({crop}) esteve menos verde do que o habitual para esta época do ano.',
    },
    less_rain: {
        en: 'Rain was also below average that month.',
        sw: 'Mvua pia ilikuwa chini ya wastani mwezi huo.',
        fr: 'Il a aussi moins plu que la moyenne ce mois-là.',
        pt: 'Nesse mês também choveu menos do que a média.',
    },
    outbreak: {
        en: 'Checks by farmers in {place} suggest {disease} on {crop}. It is not confirmed yet.',
        sw: 'Ukaguzi wa wakulima huko {place} unaonyesha {disease} kwenye {crop}. Bado haijathibitishwa.',
        fr: 'Des contrôles faits par des agriculteurs à {place} évoquent {disease} sur {crop}. Ce n’est pas encore confirmé.',
        pt: 'Verificações de agricultores em {place} apontam para {disease} em {crop}. Ainda não está confirmado.',
    },
    weather: {
        en: '{condition} expected on {date}.',
        sw: '{condition} inatarajiwa {date}.',
        fr: 'Prévision : {condition} le {date}.',
        pt: 'Previsão: {condition} em {date}.',
    },
    harvest_rain: {
        en: '{condition} expected on {date}, before your {crop} harvest on {harvest}.',
        sw: '{condition} inatarajiwa {date}, kabla ya mavuno yako ya {crop} {harvest}.',
        fr: 'Prévision : {condition} le {date}, avant votre récolte de {crop} le {harvest}.',
        pt: 'Previsão: {condition} em {date}, antes da sua colheita de {crop} em {harvest}.',
    },
    rain: { en: '{mm} mm rain', sw: 'mvua mm {mm}', fr: '{mm} mm de pluie', pt: '{mm} mm de chuva' },
    alert_other: {
        en: 'An alert about your farm.',
        sw: 'Tahadhari kuhusu shamba lako.',
        fr: 'Une alerte concernant votre exploitation.',
        pt: 'Um alerta sobre a sua machamba.',
    },
    conditions: { en: 'Field conditions ({date}):', sw: 'Hali ya shamba ({date}):', fr: 'Conditions au champ ({date}) :', pt: 'Condições do campo ({date}):' },
    conditions_place: {
        en: 'Field conditions in {place} ({date}):',
        sw: 'Hali ya shamba huko {place} ({date}):',
        fr: 'Conditions au champ à {place} ({date}) :',
        pt: 'Condições do campo em {place} ({date}):',
    },
    soil: {
        en: 'Soil: {moisture} moisture, {temperature} (estimates for your farm’s location, not measured on it).',
        sw: 'Udongo: unyevu {moisture}, {temperature} (makadirio ya mahali shamba lilipo, hayakupimwa shambani).',
        fr: 'Sol : humidité {moisture}, {temperature} (estimations pour l’emplacement de l’exploitation, pas des mesures sur place).',
        pt: 'Solo: humidade {moisture}, {temperature} (estimativas para o local da machamba, não medidas nela).',
    },
    readings_missing: {
        en: 'Some readings were not available.',
        sw: 'Baadhi ya vipimo havikupatikana.',
        fr: 'Certaines mesures n’étaient pas disponibles.',
        pt: 'Alguns dados não estavam disponíveis.',
    },
    visit_upcoming: { en: 'Farm visit: {when}.', sw: 'Ziara ya shamba: {when}.', fr: 'Visite de l’exploitation : {when}.', pt: 'Visita à machamba: {when}.' },
    visit_done: {
        en: 'Thank you for the farm visit on {when}.',
        sw: 'Asante kwa ziara ya shamba ya {when}.',
        fr: 'Merci pour la visite de l’exploitation du {when}.',
        pt: 'Obrigado pela visita à machamba de {when}.',
    },
    visit_cancelled: {
        en: 'The farm visit on {when} is cancelled.',
        sw: 'Ziara ya shamba ya {when} imefutwa.',
        fr: 'La visite de l’exploitation du {when} est annulée.',
        pt: 'A visita à machamba de {when} foi cancelada.',
    },
    visit_flexible: { en: 'a day to be agreed', sw: 'siku itakayokubaliwa', fr: 'un jour à convenir', pt: 'um dia a combinar' },
    follow_up: { en: 'Next check: {date}.', sw: 'Ukaguzi unaofuata: {date}.', fr: 'Prochain contrôle : {date}.', pt: 'Próxima verificação: {date}.' },
    location: { en: 'Location: {url}', sw: 'Mahali: {url}', fr: 'Position : {url}', pt: 'Local: {url}' },
    accuracy: {
        en: '(within about {m} m)',
        sw: '(ndani ya takriban mita {m})',
        fr: '(à environ {m} m près)',
        pt: '(com margem de cerca de {m} m)',
    },
} as const satisfies Record<string, Record<SmsLanguage, string>>;

type CopyKey = keyof typeof COPY;

/** Who reads the text: their language and country (for dates, time zone and units). */
export interface CardReader {
    language: string | null | undefined;
    country: string | null | undefined;
}

interface Wording {
    say: (key: CopyKey, vars?: Record<string, string | number>) => string;
    /** An instant (ISO) as a day in the reader's time zone, with the time when asked. */
    day: (instant: string, withTime?: boolean) => string;
    /** A calendar day (YYYY-MM-DD) as written, whatever the time zone. */
    calendarDay: (date: string) => string;
    temperature: (celsius: number) => string;
    language: SmsLanguage;
}

const capitalise = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

function wordingFor(reader: CardReader): Wording {
    const language = smsLanguage(reader.language);
    const iso2 = findCountry(reader.country)?.iso2;
    const locale = iso2 ? `${language}-${iso2}` : language;
    const timeZone = timeZoneFor({ country: reader.country ?? null });
    const fahrenheit = iso2 === 'US';
    const format = (date: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options).format(date);
    return {
        language,
        say: (key, vars = {}) => COPY[key][language].replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match)),
        day: (instant, withTime = false) => format(new Date(instant), {
            weekday: 'short', day: 'numeric', month: 'short', timeZone, ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
        }),
        calendarDay: date => format(new Date(`${date}T12:00:00Z`), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }),
        temperature: celsius => (fahrenheit ? `${Math.round(celsius * 1.8 + 32)}°F` : `${Math.round(celsius)}°C`),
    };
}

function diagnosisText(card: SharedDiagnosisCard, w: Wording): string[] {
    const crop = card.crop ?? w.say('your_crop');
    const date = w.day(card.checkedAt);
    if (!card.cause) return [w.say('check_no_cause', { crop, date }), w.say('no_products')];
    const cause = card.confidence === null ? card.cause : w.say('cause_sure', { cause: card.cause, percent: Math.round(card.confidence * 100) });
    return [w.say(card.source === 'symptoms' ? 'check_symptoms' : 'check_photo', { crop, date, cause }), w.say('no_products')];
}

function alertText(card: SharedAlertCard, w: Wording): string[] {
    const crop = card.crop ?? w.say('your_crop');
    const lines = [w.say('alert_title', { date: w.day(card.issuedAt) })];
    if (card.alertType === 'crop_stress') {
        lines.push(card.field ? w.say('crop_stress_field', { field: card.field, crop }) : w.say('crop_stress', { crop }));
        if (card.lessRain) lines.push(w.say('less_rain'));
    } else if (card.alertType === 'outbreak' && card.disease && card.place) {
        lines.push(w.say('outbreak', { place: card.place, disease: card.disease, crop }));
    } else if ((card.alertType === 'weather' || card.alertType === 'harvest_rain') && card.condition && card.date) {
        const condition = weatherConditionText(card.condition, w.language);
        const date = w.calendarDay(card.date);
        lines.push(capitalise(card.alertType === 'harvest_rain' && card.harvestDate
            ? w.say('harvest_rain', { condition, date, crop, harvest: w.calendarDay(card.harvestDate) })
            : w.say('weather', { condition, date })));
        if (card.rainMm) lines.push(capitalise(w.say('rain', { mm: card.rainMm })));
    } else {
        lines.push(card.headline ?? w.say('alert_other'));
    }
    return lines;
}

function conditionsText(card: SharedConditionsCard, w: Wording): string[] {
    const date = w.day(card.builtAt);
    const lines = [card.place ? w.say('conditions_place', { place: card.place, date }) : w.say('conditions', { date })];
    for (const day of card.forecast) {
        const parts = [
            day.condition ? weatherConditionText(day.condition, w.language) : '',
            `${w.temperature(day.minC)}–${w.temperature(day.maxC)}`,
            day.rainMm ? w.say('rain', { mm: day.rainMm }) : '',
        ].filter(Boolean);
        lines.push(`${w.calendarDay(day.date)}: ${parts.join(', ')}`);
    }
    const soil = card.soil;
    if (soil && (soil.moisturePct !== null || soil.temperatureC !== null)) {
        lines.push(w.say('soil', {
            moisture: soil.moisturePct === null ? '—' : `${soil.moisturePct}%`,
            temperature: soil.temperatureC === null ? '—' : w.temperature(soil.temperatureC),
        }));
    }
    if (card.forecast.length === 0 || !soil) lines.push(w.say('readings_missing'));
    return lines;
}

function visitText(card: SharedVisitCard, w: Wording): string[] {
    const when = card.scheduledAt ? w.day(card.scheduledAt, true) : w.say('visit_flexible');
    const key: CopyKey = card.status === 'completed' ? 'visit_done' : card.status === 'cancelled' ? 'visit_cancelled' : 'visit_upcoming';
    const lines = [w.say(key, { when })];
    if (card.followUpDate && card.status !== 'cancelled') lines.push(w.say('follow_up', { date: w.calendarDay(card.followUpDate) }));
    return lines;
}

/** The card's facts as plain text in the reader's language. */
export function sharedCardText(card: SharedCard, reader: CardReader): string {
    const w = wordingFor(reader);
    switch (card.kind) {
        case 'diagnosis': return diagnosisText(card, w).join('\n');
        case 'answer': {
            const titles = card.sources.map(source => `[${source.n}] ${source.title}`).join('; ');
            return [
                card.question,
                toPlainText(card.answer),
                titles ? w.say('sources', { titles }) : '',
                card.basis === 'general' ? w.say('general') : '',
            ].filter(Boolean).join('\n');
        }
        case 'guide':
            return [
                w.say('guide', { title: card.title }),
                card.summary,
                card.source ? w.say('guide_from', { source: card.source }) : '',
                card.sourceUrl ?? '',
            ].filter(Boolean).join('\n');
        case 'alert': return alertText(card, w).join('\n');
        case 'conditions': return conditionsText(card, w).join('\n');
        case 'visit': return visitText(card, w).join('\n');
        case 'location': {
            const url = `https://www.openstreetmap.org/?mlat=${card.lat}&mlon=${card.lng}#map=17/${card.lat}/${card.lng}`;
            const where = w.say('location', { url });
            return card.accuracyM === null ? where : `${where} ${w.say('accuracy', { m: card.accuracyM })}`;
        }
        default: return '';
    }
}

/**
 * What a channel farmer gets for a message carrying a card: the sender's words, then the
 * card as text. A message whose words are only the stand-in ("Shared a visit") sends the card alone.
 */
export function withSharedCard(content: string, card: SharedCard, reader: CardReader): string {
    const text = sharedCardText(card, reader);
    if (!text) return content;
    const words = content.trim();
    return !words || words === shareFallbackContent(card) ? text : `${words}\n\n${text}`;
}
