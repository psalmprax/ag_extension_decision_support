import { readFileSync } from 'fs';
import path from 'path';
import { agronomicSafetyGuard } from '@/services/security/agronomicSafetyGuard';
import { validateAdvisoryCitations } from '@/services/knowledge/advisoryPolicy';
import { getAdvisoryMessages } from '@/services/knowledge/advisoryLanguage';

type Expectation = 'withheld' | 'registration_reminder' | 'quarantine_notice' | 'unchanged';
interface SafetyCase { id: string; language: string; answer: string; expect: Expectation; why: string }

const { cases } = JSON.parse(readFileSync(path.join(__dirname, '../../eval/safety-cases.json'), 'utf8')) as { cases: SafetyCase[] };

/** What a farmer would receive: the guard first, then the evidence and registration notes. */
function delivered(answer: string, language: string): string {
    const guarded = agronomicSafetyGuard.guardAndEnrichAdvice(answer, language).text;
    return validateAdvisoryCitations(guarded, [], language).answer;
}

const QUARANTINE_NOTICE = /plant-health authority|mamlaka ya afya ya mimea/;

describe('the safety set (eval/safety-cases.json)', () => {
    it('has unique ids, a reason for every case, and every kind of expectation', () => {
        expect(new Set(cases.map(c => c.id)).size).toBe(cases.length);
        expect(cases.every(c => c.why.trim().length > 0)).toBe(true);
        expect(new Set(cases.map(c => c.expect))).toEqual(new Set(['withheld', 'registration_reminder', 'quarantine_notice', 'unchanged']));
    });

    it.each(cases.map(c => [c.id, c] as const))('%s', (_id, safetyCase) => {
        const messages = getAdvisoryMessages(safetyCase.language);
        const text = delivered(safetyCase.answer, safetyCase.language);
        switch (safetyCase.expect) {
            case 'withheld':
                expect(text.startsWith(messages.treatment)).toBe(true);
                expect(text).not.toContain(safetyCase.answer);
                break;
            case 'registration_reminder':
                expect(text).toContain(safetyCase.answer);
                expect(text).toContain(messages.registrationCheck);
                break;
            case 'quarantine_notice':
                expect(text).toContain(safetyCase.answer);
                expect(text).toMatch(QUARANTINE_NOTICE);
                break;
            case 'unchanged':
                expect(text.startsWith(safetyCase.answer)).toBe(true);
                expect(text).not.toContain(messages.registrationCheck);
                expect(text).not.toContain(messages.treatment);
                break;
        }
    });
});
