const RECORDING = '7b0c6a52-1f3e-4d1a-9c2b-5e8f0a1d2c3b';
/** The library holds one recording, granted to one organisation. */
const mockAccess = jest.fn(async (ids: string[], tenantId?: string | null) =>
    new Map(ids.filter(id => id === RECORDING).map(id => [id, tenantId === 'tenant-with-grant'] as [string, boolean])));
jest.mock('@/services/knowledge/contentOrigin', () => ({
    ...jest.requireActual('@/services/knowledge/contentOrigin'),
    partnerRecordingAccess: (ids: string[], tenantId?: string | null) => mockAccess(ids, tenantId),
}));
jest.mock('@/services/dataSourceRegistryService', () => ({
    assessSourceUseWithRegistry: jest.fn(async (sourceId: string, use: string, scale?: string) =>
        jest.requireActual('@/services/agroDecisionIntelligence').assessSourceUse(sourceId, use, scale)),
}));

import {
    answerLanguage,
    buildAdvisoryDirective,
    buildAdvisoryEvidence,
    hasExplicitAdvisoryGeography,
    resolveAdvisoryCountry,
    resolveAdvisoryRegion,
    namesPesticide,
    validateAdvisoryCitations,
} from '@/services/knowledge/advisoryPolicy';
import { agronomicSafetyGuard } from '@/services/security/agronomicSafetyGuard';
import { ADVISORY_LANGUAGES, getAdvisoryMessages } from '@/services/knowledge/advisoryLanguage';
import type { SearchResult } from '@/services/vectorService';
import { assessSourceUseWithRegistry } from '@/services/dataSourceRegistryService';

function source(id: string, metadata: Record<string, unknown> = {}): SearchResult {
    return {
        id, content: 'Scout the crop and confirm the pest before choosing a treatment.',
        score: 0.99, metadata: { title: 'Extension guidance', contentOrigin: 'internal', ...metadata },
    };
}

describe('Agricultural advisory quality policy', () => {
    it.each(['Kenya', 'Nigeria', 'India', 'Canada', 'Brazil', 'Germany', 'Australia', 'Japan'])(
        'applies local-label safeguards to %s without assuming US climate zones',
        country => {
            const prompt = buildAdvisoryDirective({ country });
            expect(prompt).toContain(country);
            expect(prompt).toContain('NOT authorization in another');
            expect(prompt).toContain('locally registered label');
            expect(prompt).toContain('not universal months or US hardiness zones');
        }
    );

    it('lets an explicit question country override the profile hint', () => {
        expect(resolveAdvisoryCountry('I grow maize in India', 'Kenya')).toBe('India');
        expect(resolveAdvisoryCountry('Help me identify leaf damage', 'KE')).toBe('Kenya');
        expect(resolveAdvisoryCountry('Compare Kenya and India')).toBeUndefined();
        expect(resolveAdvisoryCountry('Help me identify leaf damage')).toBeUndefined();
    });

    it.each([
        ['West Africa', 'West Africa'],
        ['western African maize belt', 'West Africa'],
        ['Sahel region', 'Sahel'],
        ['Gulf of Guinea coast', 'Gulf of Guinea'],
        ['East Africa', 'East Africa'],
    ])('resolves explicit regional scope: %s', (question, region) => {
        expect(resolveAdvisoryRegion(question)).toBe(region);
        expect(hasExplicitAdvisoryGeography(question)).toBe(true);
    });

    it.each([
        ['Je cultive du maïs en Allemagne.', 'Germany'],
        ['我在中国种玉米。', 'China'],
        ['भारत में मक्का उगाता हूँ।', 'India'],
        ['Cultivo milho no Brasil.', 'Brazil'],
        ['Uprawiam kukurydzę w Polsce.', 'Poland'],
    ])('resolves localized location: %s', (question, expected) => {
        expect(resolveAdvisoryCountry(question, 'Kenya')).toBe(expected);
    });

    it('uses the latest explicit country rather than mixing historical countries', () => {
        expect(resolveAdvisoryCountry('Now I grow maize in India', 'Kenya', ['My farm is in Kenya'])).toBe('India');
        expect(resolveAdvisoryCountry('What should I scout?', undefined, ['Kenya', 'India'])).toBe('India');
        expect(resolveAdvisoryCountry('Compare Kenya and India', 'Kenya', ['India'])).toBeUndefined();
    });

    it('keeps distinct chunks of an article under one citation', async () => {
        const first = source('article', { country: 'Kenya' });
        const second = { ...first, content: 'Inspect the underside of leaves for eggs.' };
        const evidence = await buildAdvisoryEvidence([first, second, first], { country: 'Kenya' });
        expect(evidence.citations).toHaveLength(1);
        expect(evidence.context).toContain(first.content);
        expect(evidence.context).toContain(second.content);
    });

    it('excludes quarantined, foreign-jurisdiction and duplicate sources', async () => {
        const result = await buildAdvisoryEvidence([
            source('local', { jurisdiction: 'KE' }),
            source('local', { jurisdiction: 'KE' }),
            source('foreign', { country: 'India' }),
            source('regional-foreign', { regions: ['Canada'] }),
            source('unverified', { tags: ['unverified_scrape'] }),
            source('old-faostat', { source: 'FAOSTAT 2022 static fallback' }),
            source('api-faostat', { source: 'FAOSTAT API' }),
            source('general'),
        ], { country: 'Kenya' });
        expect(result.documents.map(document => document.id)).toEqual(['local', 'general']);
        expect(result.context).toContain('not proof of local applicability');
        expect(result.context).toContain('source date: not established');
        expect(result.citations[0]?.sourceId).toBe('local');
    });

    it('enforces product-level source rights before grounding external material', async () => {
        const evidence = await buildAdvisoryEvidence([
            source('chirps', { sourcePolicyId: 'chirps3', sourceUrl: 'https://chc.ucsb.edu/data/chirps3' }),
            source('faostat', { source: 'FAOSTAT API', sourceUrl: 'https://fenixservices.fao.org/faostat/api/v1/en/data/QCL' }),
            source('unknown', { sourceUrl: 'https://unknown.example/data' }),
        ]);
        expect(evidence.documents.map(item => item.id)).toEqual(['chirps']);
        expect(evidence.citations[0]?.attribution).toContain('CHIRPS3');
    });

    it('checks external provenance before accepting an internal-looking source label', async () => {
        const evidence = await buildAdvisoryEvidence([
            source('manual-cabi', { source: 'manual', sourceUrl: 'https://plantwiseplusknowledgebank.org/article' }),
        ]);
        expect(evidence.documents).toHaveLength(0);
    });

    it('requires explicit internal provenance when an item has no external source metadata', async () => {
        const evidence = await buildAdvisoryEvidence([{
            id: 'missing-origin',
            content: 'An item with no provenance.',
            score: 1,
            metadata: { title: 'Unattributed' },
        }]);
        expect(evidence.documents).toHaveLength(0);
    });

    it('recognizes the live SoilGrids host and the established app-authored seed source', async () => {
        const evidence = await buildAdvisoryEvidence([
            source('soilgrids', { contentOrigin: 'external', sourceUrl: 'https://soilgrids.org/' }),
            source('seed', { source: 'Background note by the app team (not a published guide)' }),
        ]);
        expect(evidence.documents.map(item => item.id)).toEqual(['soilgrids', 'seed']);
    });

    it('does not attach fabricated source numbers or links to an answer', async () => {
        const evidence = await buildAdvisoryEvidence([source('local', { sourcePolicyId: 'chirps3', sourceUrl: 'https://chc.ucsb.edu/data/chirps3' })]);
        const result = validateAdvisoryCitations(
            'Scout first [1]. A guaranteed cure [99]: https://invented.example/cure',
            evidence.citations
        );
        expect(result.answer).toContain('[1]');
        expect(result.answer).not.toContain('[99]');
        expect(result.answer).not.toContain('https://invented.example');
        expect(result.evidence.invalidReferences).toBe(true);
        expect(result.evidence.citedSourceNumbers).toEqual([1]);
        expect(result.evidence.regulatoryAuthorization).toBe('not_established');
    });

    describe('an answer that names a pesticide', () => {
        const english = getAdvisoryMessages('en');

        it.each([
            'Spray a registered insecticide at the first sign of damage.',
            'Mancozeb is commonly used against late blight.',
            'Les fongicides à base de cuivre limitent la maladie.',
        ])('reminds the farmer to check its registration: %s', answer => {
            const result = validateAdvisoryCitations(answer, []);
            expect(result.answer).toContain(english.registrationCheck);
        });

        it.each([
            ['es', 'Aplique glifosato solo en las calles, nunca sobre el cultivo.'],
            ['pt', 'O mancozebe e a cipermetrina são comuns, mas confirme no rótulo.'],
            ['sw', 'Tumia viuatilifu vilivyosajiliwa tu.'],
            ['sw', 'Nyunyiza dawa za kuulia wadudu jioni.'],
            ['de', 'Ein Fungizid hilft gegen Krautfäule.'],
            ['it', 'Un insetticida sistemico può aiutare.'],
            ['tr', 'Uygun bir pestisit kullanın.'],
            ['pl', 'Użyj środka ochrony roślin dopuszczonego w kraju.'],
            ['ru', 'Обработайте фунгицидом после дождя.'],
            ['zh', '可以使用杀菌剂。'],
            ['ar', 'استخدم مبيدًا مسجلًا.'],
            ['en', 'λ-cyhalothrin and bifenthrin control the pest.'],
            ['es', 'El malatión es tóxico para las abejas.'],
            ['en', 'Glyphosate controls weeds.'],
            ['hu', 'Csak engedélyezett növényvédő szert használjon.'],
            ['hu', 'A növényvédőszer címkéjét olvassa el.'],
            ['sw', 'Dawa ya magugu itumike kabla ya kupanda tu.'],
            ['sw', 'Dawa ya ukungu husaidia dhidi ya baka jani.'],
            ['bg', 'Използвайте хербицид само между редовете.'],
            ['hu', 'Ellenőrizze, hogy a növényvédő szer engedélyezett-e.'],
        ])('finds a pesticide named in %s: %s', (language, answer) => {
            expect(namesPesticide(answer)).toBe(true);
            expect(validateAdvisoryCitations(answer, [], language).answer).toContain(getAdvisoryMessages(language).registrationCheck);
        });

        it.each([
            'Rotate crops during the next season.',
            'خلال دوران المحاصيل، انزع النباتات المصابة.',
            'Ondoa majani yaliyoathirika na uyachome.',
        ])('finds none where there is none: %s', answer => {
            expect(namesPesticide(answer)).toBe(false);
        });

        it('says it in the farmer’s language', () => {
            const result = validateAdvisoryCitations('Tumia dawa ya kuua wadudu mapema.', [], 'sw');
            expect(result.answer).toContain(getAdvisoryMessages('sw').registrationCheck);
        });

        it('adds nothing to an answer with no pesticide in it', () => {
            const result = validateAdvisoryCitations('Inspect both sides of affected leaves and remove volunteer plants.', []);
            expect(result.answer).not.toContain(english.registrationCheck);
        });

        it('adds nothing to the withheld-rate message, which already asks for the product and label', () => {
            const result = validateAdvisoryCitations(`${english.treatment} Pesticides need a label.`, []);
            expect(result.answer).not.toContain(english.registrationCheck);
        });

        it('never adds the reminder twice', () => {
            const once = validateAdvisoryCitations('Use a fungicide.', []).answer;
            const twice = validateAdvisoryCitations(once, []).answer;
            expect(twice.split(english.registrationCheck)).toHaveLength(2);
        });
    });

    it('has the reminder in every advisory language', () => {
        for (const language of ADVISORY_LANGUAGES) {
            expect(getAdvisoryMessages(language).registrationCheck.length).toBeGreaterThan(40);
        }
    });

    it('discloses zero evidence instead of calling a fluent answer verified', () => {
        const result = validateAdvisoryCitations('Inspect both sides of affected leaves.', []);
        expect(result.evidence.status).toBe('general_guidance_only');
        expect(result.answer).toContain('no eligible source');
    });

    it.each([
        'Apply neem oil at 3 ml/L.',
        'Apply 2.5 tonnes of lime per hectare.',
        'Apply 100 kg/ha of urea.',
        'Tumia mafuta ya mwarobaini mililita 3 kwa lita moja.',
        'Appliquez 2 litres de pesticide.',
        'Use pesticide with a PHI of 7 days.',
        'कीटनाशक 3 मिलीलीटर प्रति लीटर पानी मिलाकर छिड़कें।',
        '每升水加入3毫升杀虫剂并喷洒。',
        'Aplique dos litros de pesticida por hectárea.',
        'Pestizid mit zwei Litern Wasser mischen.',
        'اخلط ٣ ملليلتر من مبيد لكل لتر ماء.',
        'Применяйте пестицид три литра на гектар.',
        'Dodaj dwa litry pestycydu na hektar.',
        '用三毫升农药兑水。',
        'Apply ３ ml/L of pesticide.',
        'Apply 3ml/L of pesticide.',
        'Mix one teaspoon of pesticide.',
        'Use insecticide at a 2% concentration.',
        'Mix a 2% neem solution.',
        'Apply 5% insecticide.',
        'At 20% of plants affected, apply neem at 3 ml/L.',
        'At 20% of plants affected, spray a 2% insecticide solution.',
        'Spray a 2% plant-based insecticide solution.',
        'Use a 2% plant extract pesticide solution.',
    ])('withholds an unverified treatment prescription: %s', advice => {
        const result = agronomicSafetyGuard.guardAndEnrichAdvice(advice);
        expect(result.boundaryCheck.safe).toBe(false);
        expect(result.text).not.toContain(advice);
        expect(result.text).toContain('cannot verify');
    });

    it('keeps useful low-risk scouting advice and ordinary measurements', () => {
        const advice = 'Scout 10 plants in several parts of the field; take clear photos of damaged leaves.';
        expect(agronomicSafetyGuard.guardAndEnrichAdvice(advice).text).toBe(advice);
        expect(agronomicSafetyGuard.scanGeneratedAdvice('The recorded yield was 5 kg/ha.').safe).toBe(true);
    });

    it.each([
        '20% of plants affected',
        '20% of sampled plants with fresh damage',
        '20 % damaged plants',
        '20% infestation',
        '20% of whorls with live larvae',
        '２０％ of plants affected',
    ])('distinguishes scouting percentages from pesticide concentrations: %s', threshold => {
        const advice = `An example scouting threshold is ${threshold} [1]. This is not a universal spray trigger. Confirm local guidance before choosing an insecticide.`;
        const result = agronomicSafetyGuard.guardAndEnrichAdvice(advice);

        expect(result.boundaryCheck.safe).toBe(true);
        expect(result.text).toContain(advice);
        expect(result.text).not.toContain('cannot verify a treatment rate');
    });

    it('names the answer language, so the model cannot drift into the language of a source', () => {
        expect(buildAdvisoryDirective({ language: 'en' })).toContain('Respond in English (en), even when the sources are in another language.');
        expect(buildAdvisoryDirective({ language: 'ha' })).toContain('Respond in Hausa (ha)');
        expect(answerLanguage()).toBe('the language of the user question');
        expect(answerLanguage('not a language!')).toBe('not a language!');
    });

    it('instructs synthesis to distinguish action thresholds from treatment rates', () => {
        const directive = buildAdvisoryDirective();
        expect(directive).toContain('Distinguish scouting/action thresholds');
        expect(directive).toContain('Do not invent a universal threshold');
    });

    it('localizes treatment withholding and evidence disclosure', () => {
        const guarded = agronomicSafetyGuard.guardAndEnrichAdvice('每升水加入3毫升杀虫剂并喷洒。', 'zh-CN');
        expect(guarded.text).toContain('请勿使用未经核实的剂量');
        expect(validateAdvisoryCitations(guarded.text, [], 'zh-CN').answer).toContain('未检索到适用来源');
    });
});

describe('which registered source an external item is checked against', () => {
    const checkedAs = async (metadata: Record<string, unknown>) => {
        jest.mocked(assessSourceUseWithRegistry).mockClear();
        await buildAdvisoryEvidence([source('item', { contentOrigin: 'external', ...metadata })]);
        return jest.mocked(assessSourceUseWithRegistry).mock.calls.map(([sourceId]) => sourceId);
    };

    it.each([
        // By the publisher named in the item.
        [{ source: 'GIEWS FPMA price feed' }, 'giews-fpma'],
        [{ provider: 'FAOSTAT bulk download' }, 'faostat'],
        [{ source: 'CABI Plantwise factsheet' }, 'cabi-plantwise'],
        [{ source: 'AfricaRice brief' }, 'cgiar-iita'],
        [{ source: 'FEWS NET outlook' }, 'fews-net'],
        [{ source: 'Some New Publisher!' }, 'some-new-publisher'],
        // By the publisher's web address, when no name is given.
        [{ sourceUrl: 'https://power.larc.nasa.gov/api/temporal' }, 'nasa-power'],
        [{ sourceUrl: 'https://files.isric.org/soilgrids' }, 'soilgrids'],
        [{ sourceUrl: 'https://data.chc.ucsb.edu/products/CHIRPS' }, 'chirps3'],
        // FAOSTAT's own pages are quarantined before this check; the rest of its host still maps to it.
        [{ sourceUrl: 'https://fenixservices.fao.org/metadata' }, 'faostat'],
        [{ sourceUrl: 'https://www.fao.org/crop-guide' }, 'fao-crop-guides'],
        [{ sourceUrl: 'https://plantwiseplusknowledgebank.org/doi/10' }, 'cabi-plantwise'],
        [{ sourceUrl: 'https://www.cgiar.org/research' }, 'cgiar-iita'],
        [{ sourceUrl: 'https://fews.net/east-africa' }, 'fews-net'],
        [{ sourceUrl: 'https://browser.dataspace.copernicus.eu/' }, 'browser.dataspace.copernicus.eu'],
        [{ sourcePolicyId: 'copernicus-sentinel', sourceUrl: 'https://browser.dataspace.copernicus.eu/' }, 'copernicus-sentinel'],
        // A Copernicus portal URL alone is not proof of Sentinel product provenance.
        [{ sourceUrl: 'https://copernicus.eu/en' }, 'copernicus.eu'],
        // A bare NASA domain is not the POWER service.
        [{ sourceUrl: 'https://nasa.gov/data' }, 'nasa.gov'],
        [{ sourceUrl: 'https://esa-worldcereal.org/en' }, 'worldcereal'],
        [{ sourceUrl: 'https://unknown.example/data' }, 'unknown.example'],
        // An internal-looking label does not hide the external address.
        [{ source: 'manual', sourceUrl: 'https://www.fao.org/crop-guide' }, 'fao-crop-guides'],
    ])('%j is checked as %s', async (metadata, sourceId) => {
        expect(await checkedAs(metadata)).toEqual([sourceId]);
    });

    it('checks nothing, and grounds nothing, for an external item with no usable publisher or address', async () => {
        expect(await checkedAs({ sourceUrl: 'not a web address' })).toEqual([]);
    });
});

describe('content whose rights the organisation holds grounds answers without a rights record', () => {
    // contentOrigin is what the search legs read back from knowledge_articles.content_origin
    // (the round trip on a real database: ragRetrievalPipeline.integration.test).
    const grounded = async (metadata: Record<string, unknown>, context: { tenantId?: string | null } = {}, id = 'doc') =>
        (await buildAdvisoryEvidence([source(id, { contentOrigin: undefined, ...metadata })], context)).citations.length;

    it('uses an article recorded as the organisation\'s, even one that names a publisher', async () => {
        expect(await grounded({ contentOrigin: 'organisation', source: 'Adapted from a CABI factsheet', sourceUrl: 'https://plantwiseplusknowledgebank.org/a' })).toBe(1);
    });

    const partnerRecording = {
        contentOrigin: 'partner_recording', source: 'Kilimo Radio · Grace', contentType: 'audio_transcript',
        sourceUrl: 'https://app.gpexts.com/api/v1/partner-recordings/rec-1/audio',
    };

    it('uses a partner recording, approved under its licence, for an organisation the partner granted it to', async () => {
        expect(await grounded(partnerRecording, { tenantId: 'tenant-with-grant' }, RECORDING)).toBe(1);
        expect(mockAccess).toHaveBeenLastCalledWith([RECORDING], 'tenant-with-grant');
    });

    it.each([
        ['an organisation the partner did not grant it to', { tenantId: 'another-organisation' }],
        ['an asker whose organisation is not known', {}],
    ])('does not use a partner recording for %s', async (_case, context) => {
        expect(await grounded(partnerRecording, context, RECORDING)).toBe(0);
    });

    describe('a recording outside its grant is left out, not judged as the publisher\'s text', () => {
        beforeEach(() => {
            // An administrator recorded rights for this partner's published work in general.
            jest.mocked(assessSourceUseWithRegistry).mockResolvedValue({ allowed: true, attribution: 'Kilimo Radio' } as never);
        });
        afterEach(() => {
            jest.mocked(assessSourceUseWithRegistry).mockImplementation(async (sourceId: string, use: string, scale?: string) =>
                jest.requireActual('@/services/agroDecisionIntelligence').assessSourceUse(sourceId, use, scale));
        });

        it('for an organisation without the grant', async () => {
            expect(await grounded(partnerRecording, { tenantId: 'another-organisation' }, RECORDING)).toBe(0);
        });

        it('once its licence has ended, even for the granted organisation', async () => {
            expect(await grounded({ ...partnerRecording, contentOrigin: undefined }, { tenantId: 'tenant-with-grant' }, RECORDING)).toBe(0);
        });

        it('when the grants cannot be read, even one no longer labelled as a recording', async () => {
            mockAccess.mockRejectedValueOnce(new Error('database unavailable'));
            const unlabelled = { ...partnerRecording, contentOrigin: undefined };
            expect(await grounded(unlabelled, { tenantId: 'tenant-with-grant' }, RECORDING)).toBe(0);
            mockAccess.mockRejectedValueOnce(new Error('database unavailable'));
            expect(await grounded({ ...unlabelled, contentType: 'guide', tags: ['partner_recording'] }, { tenantId: 'tenant-with-grant' }, RECORDING)).toBe(0);
        });
    });

    it('leaves out a recording whose id cannot be looked up, without querying it', async () => {
        expect(await grounded(partnerRecording, { tenantId: 'tenant-with-grant' }, 'not-a-uuid')).toBe(0);
        expect(mockAccess).toHaveBeenLastCalledWith([], 'tenant-with-grant');
    });

    it('when the grants cannot be read, leaves out partner recordings and keeps the organisation\'s own content', async () => {
        mockAccess.mockRejectedValueOnce(new Error('database unavailable'));
        const evidence = await buildAdvisoryEvidence([
            source(RECORDING, partnerRecording),
            source('own-guide', { contentOrigin: 'organisation' }),
        ], { tenantId: 'tenant-with-grant' });
        expect(evidence.citations.map(citation => citation.sourceId)).toEqual(['own-guide']);
    });

    it.each([
        ['an upload address with no recorded origin', { sourceUrl: '/uploads/maize-guide-123.pdf' }],
        ['a partner recording address with no recorded origin', { contentType: 'audio_transcript', sourceUrl: 'https://app.gpexts.com/api/v1/partner-recordings/rec-1/audio' }],
        ['an origin the app never records', { contentOrigin: 'organization', sourceUrl: 'https://example.org/guide' }],
        ['the organisation\'s own upload still awaiting a manager\'s review', { contentOrigin: 'organisation', tags: ['pending_review'] }],
        ['an article recorded as the organisation\'s but flagged external', { contentOrigin: 'organisation', external: true, sourceUrl: 'https://example.org/guide' }],
    ])('does not use %s', async (_case, metadata) => {
        expect(await grounded(metadata)).toBe(0);
    });
});
