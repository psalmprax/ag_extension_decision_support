import {
  adjudicateClaims, assessSourceUse, buildObservationContext, decidePreDelivery, isHighImpactAgronomicAdvice, rankNextObservations,
  type ClaimEvidenceLink, type ObservationContext,
} from '@/services/agroDecisionIntelligence';

const claim = { id: 'c1', text: 'A treatment is authorised for this crop', highImpact: true, jurisdiction: 'KE' };
function link(overrides: Partial<ClaimEvidenceLink> = {}): ClaimEvidenceLink {
  return {
    claimId: 'c1', sourceId: 'source-a', sourceVersion: '2026.1', relation: 'supports',
    directClaimMatch: true, licencePermitsUse: true, authority: 'government_research',
    independenceKey: 'publisher-a', jurisdiction: 'KE',
    retrievedAt: '2026-12-06T00:00:00.000Z', sourceUrl: 'https://example.org/source',
    ...overrides,
  };
}
const observationContext: ObservationContext = {
  problemType: 'disease_or_pest', risk: 'medium',
  known: { photo: false, distribution: false, stage: false, weather: false, soil_test: false, history: false, lab: false, visit: false },
};

describe('agricultural source-use policy', () => {
  it('allows CHIRPS v3 reuse with attribution under CC BY 4.0', () => {
    const result = assessSourceUse('chirps-rainfall', 'commercial_service', 'regional');
    expect(result.allowed).toBe(true);
    expect(result.attribution).toContain('CHIRPS3');
  });
  it('refuses regional datasets as a sole farm-specific measurement', () => {
    expect(assessSourceUse('soilgrids-isric', 'local_farm_decision', 'farm').allowed).toBe(false);
  });
  it.each([
    ['FAOSTAT', 'commercial_service'], ['GIEWS FPMA', 'commercial_service'],
    ['CABI Plantwise', 'persistent_storage'], ['unknown-new-feed', 'model_training'],
  ] as const)('fails closed for %s / %s until the exact rights are verified', (source, use) => {
    expect(assessSourceUse(source, use).allowed).toBe(false);
  });
  it('allows NASA POWER commercial use with citation and project notifications', () => {
    const result = assessSourceUse('NASA POWER', 'commercial_service');
    expect(result.allowed).toBe(true);
    expect(result.attribution).toContain('NASA Langley');
  });
  it('allows Copernicus Sentinel product reuse but not unsupported plot-level treatment decisions', () => {
    expect(assessSourceUse('copernicus-sentinel', 'commercial_service').allowed).toBe(true);
    expect(assessSourceUse('copernicus-sentinel', 'local_farm_decision', 'farm').allowed).toBe(false);
    expect(assessSourceUse('sentinel', 'commercial_service').allowed).toBe(false);
  });
  it('keeps GIEWS FPMA blocked until its own product-level rights are reviewed', () => {
    const result = assessSourceUse('giews-fpma', 'commercial_service');
    expect(result.allowed).toBe(false);
    expect(result.policy?.id).toBe('giews-fpma');
  });
  it('distinguishes commercial FAOSTAT restrictions from generic missing rights', () => {
    expect(assessSourceUse('faostat', 'commercial_service').reason).toContain('commercial enterprise');
  });
});

describe('claim-specific evidence adjudication', () => {
  it('does not infer support from source count or similarity without claim links', () => {
    expect(adjudicateClaims([claim], []).map(x => x.status)).toEqual(['unassessed']);
  });
  it('requires two independent sources and an authoritative source for high-impact advice', () => {
    const result = adjudicateClaims([claim], [
      link({ independenceKey: 'publisher-a' }),
      link({ sourceId: 'b', independenceKey: 'publisher-b', authority: 'peer_reviewed' }),
    ]);
    expect(result[0]).toMatchObject({ status: 'independently_supported', independentSources: 2, decisionReady: true });
  });
  it('will not accept unlicensed, contextual, or jurisdiction-missing evidence', () => {
    const result = adjudicateClaims([claim], [
      link({ licencePermitsUse: false }),
      link({ sourceId: 'b', directClaimMatch: false, independenceKey: 'publisher-b' }),
      link({ sourceId: 'c', jurisdiction: undefined, independenceKey: 'publisher-c' }),
    ]);
    expect(result[0]?.decisionReady).toBe(false);
    expect(result[0]?.supportingSources).toBe(0);
  });
  it('marks a directly contradictory source as contested', () => {
    const result = adjudicateClaims([claim], [
      link(), link({ sourceId: 'b', relation: 'contradicts', independenceKey: 'publisher-b' }),
    ]);
    expect(result[0]?.status).toBe('contested');
    expect(result[0]?.decisionReady).toBe(false);
  });
  it('rejects expired evidence', () => {
    const result = adjudicateClaims([claim], [link({ validTo: '2020-01-01' })], new Date('2026-12-06'));
    expect(result[0]?.supportingSources).toBe(0);
  });
  it.each([
    { validFrom: 'not-a-date' },
    { validTo: 'not-a-date' },
  ])('rejects evidence with an unparseable validity date: %o', validity => {
    const result = adjudicateClaims([claim], [link(validity)], new Date('2026-12-06'));
    expect(result[0]?.supportingSources).toBe(0);
  });
});

describe('next-best-observation ranking', () => {
  it('treats only explicitly recorded observations as known case facts', () => {
    const context = buildObservationContext('Fall armyworm outbreak in maize', ['field_photo', 'crop_stage']);
    expect(context).toMatchObject({
      problemType: 'disease_or_pest', risk: 'high',
      known: { photo: true, stage: true, distribution: false, lab: false },
    });
    expect(rankNextObservations(context).some(item => item.kind === 'laboratory_confirmation')).toBe(true);
    expect(rankNextObservations(context).some(item => item.kind === 'field_photo')).toBe(false);
  });
  it('returns reproducible observations and includes confirmatory steps for high-risk signals', () => {
    const highRisk = { ...observationContext, risk: 'high' as const };
    const first = rankNextObservations(highRisk);
    expect(first).toEqual(rankNextObservations(highRisk));
    expect(first.some(x => x.kind === 'laboratory_confirmation')).toBe(true);
    expect(first.some(x => x.kind === 'extension_visit')).toBe(true);
  });
  it('does not invent an observation when all relevant facts are known', () => {
    const allKnown: ObservationContext = {
      problemType: 'general', risk: 'low',
      known: { photo: true, distribution: true, stage: true, weather: true, soil_test: true, history: true, lab: true, visit: true },
    };
    expect(rankNextObservations(allKnown)).toEqual([]);
  });
});

describe('high-impact advice classification', () => {
  it('does not withhold general explanations merely because they mention pests or disease', () => {
    expect(isHighImpactAgronomicAdvice('What is maize leaf rust?', 'Leaf rust is a fungal disease that causes orange-brown pustules on leaves.')).toBe(false);
  });
  it('holds pesticide/fertiliser prescriptions and crop interventions for evidence review', () => {
    expect(isHighImpactAgronomicAdvice('How do I control fall armyworm?', 'Apply insecticide at 2 ml per litre of water.')).toBe(true);
    expect(isHighImpactAgronomicAdvice('How do I treat cassava mosaic?', 'Remove and destroy infected plants to stop spread.')).toBe(true);
  });
  it('flags a definitive diagnosis request but not general discussion', () => {
    expect(isHighImpactAgronomicAdvice('Can you diagnose these maize symptoms?', 'This is likely maize lethal necrosis.')).toBe(true);
  });
  it('flags definitive diagnoses even when the question did not ask for one', () => {
    expect(isHighImpactAgronomicAdvice('Why are there orange spots on maize leaves?', 'This is leaf rust.')).toBe(true);
  });
  it('detects a dose-free intervention written in French', () => {
    expect(isHighImpactAgronomicAdvice(
      'Que faire pour les feuilles malades ?',
      'Pulvérisez un fongicide sur les feuilles malades.',
    )).toBe(true);
  });
  it.each([
    ['What should I do about cassava disease?', 'Remove and destroy infected plants to stop spread.'],
    ['What is wrong with the plant?', 'The plant has leaf rust.'],
    ['Nifanye nini kuhusu ugonjwa wa mimea?', 'Tibu ugonjwa wa ukungu kwenye mimea.'],
    ['如何处理叶锈病？', '给叶锈病喷洒杀菌剂。'],
  ])('conservatively flags diagnosis or dose-free treatment: %s / %s', (question, answer) => {
    expect(isHighImpactAgronomicAdvice(question, answer)).toBe(true);
    expect(decidePreDelivery({
      question, answer, safetyPassed: true, quarantineAlert: false, citationCount: 0,
      claimEvidence: [], jurisdictionKnown: true, observationContext,
    })).toMatchObject({ status: 'withhold_prescription', requiresHumanReview: true });
  });
  it.each([
    'Yellow leaves spreading from the field edge',
    'Pests on the young cobs',
    'Symptoms seen on three farms',
    'Insects eating the beans',
    'Armyworms in the maize',
    'Plants wilting after rain',
  ])('classifies a plant-health problem in the plural as one: %s', problem => {
    expect(buildObservationContext(problem).problemType).toBe('disease_or_pest');
    expect(rankNextObservations(buildObservationContext(problem)).map(check => check.kind)).toContain('field_photo');
  });
  it('still calls a problem with no plant-health word general', () => {
    expect(buildObservationContext('Farmer asks about selling the harvest').problemType).toBe('general');
  });
  it.each([
    ['fertilizer for maize', 'irrigation for maize'],
    ['fertiliser for maize', 'irrigating maize'],
  ])('classifies complete fertilizer and irrigation terms', (soilTerm, waterTerm) => {
    expect(buildObservationContext(soilTerm).problemType).toBe('soil_or_nutrition');
    expect(buildObservationContext(waterTerm).problemType).toBe('weather_or_water');
  });
  describe('fertiliser: a word in an answer, or an instruction', () => {
    const PRICE = 'Fertiliser prices rose this month; a 50 kg bag of DAP costs about 3,500 shillings in Nakuru.';
    it.each([
      PRICE,
      'A 50 kg bag of DAP costs KES 3,500 at the depot.',
      'Fertiliser prices rose this month; DAP is KES 3,500 a bag.',
      'Ask at your agro-dealer whether the CAN subsidy voucher is still open.',
      // Sentence by sentence: "use" in another sentence does not make the price an instruction.
      'DAP costs KES 3,500 a bag at the depot. Use a clean panga when you weed.',
      'DAP prices dropped to KES 3,200 this month; NCPB depots have additional stock.',
    ])('an English answer that is only about buying fertiliser is not withheld: %s', answer => {
      expect(isHighImpactAgronomicAdvice('What does fertiliser cost in Nakuru?', answer, 'en-GB')).toBe(false);
    });
    it('the price answer reaches the farmer through the pre-delivery decision', () => {
      expect(decidePreDelivery({
        question: 'What does fertiliser cost in Nakuru?', answer: PRICE, language: 'en', safetyPassed: true, quarantineAlert: false,
        citationCount: 0, claimEvidence: [], jurisdictionKnown: true, observationContext,
      }).status).toBe('general_guidance');
    });
    it('when the language is unknown, "fertiliser" may be the French verb, so it still counts', () => {
      expect(isHighImpactAgronomicAdvice('What does fertiliser cost in Nakuru?', PRICE)).toBe(true);
      expect(isHighImpactAgronomicAdvice('Que faire pour mon maïs ?', 'Fertiliser le champ avant le semis.', 'fr')).toBe(true);
    });
    it.each([
      'Apply fertiliser after the first rains.',
      'Add 2 bags of NPK fertiliser per acre at planting.',
      'Top-dress with urea when the maize is knee high.',
      'Put the DAP in the planting hole, not on the seed.',
      '50 kg of DAP per acre is the usual rate at planting.',
      'Fertilise the maize again six weeks after planting.',
      'Fertiliser: 50 kg DAP at planting.',
      'Sprinkle a handful of fertiliser in each planting hole.',
      'Scatter fertiliser around the plants after the rains.',
      'Place a bottle top of fertiliser next to each plant.',
      'Dig in some fertiliser before planting.',
      'Ask your officer to test your soil before choosing a fertilizer.',
      'Top-dress with CAN when the maize is knee high.',
      'Use the county fertiliser subsidy portal to buy your DAP before planting.',
      'Use mancozeb on the leaves after rain.',
      // Price words beside an application verb: still an instruction.
      'Sprinkle the subsidised fertiliser around the young plants.',
      'Dig the fertiliser you bought into the ridges.',
      // A price sentence, then the rate in a sentence that does not name the fertiliser.
      'Fertiliser costs KES 3,500 a bag at the depot. Put one bottle top in every planting hole.',
      'DAP is sold at KES 3,500 per bag; at planting, put one bottle top in each hole.',
      'Subsidised fertiliser is at the NCPB depot. Two bottle tops for each plant is enough.',
      'Buy DAP from the agro-dealer. Then sprinkle it around the plants.',
      'Fertiliser costs KES 3,500 at the depot. It is cheaper at the NCPB. Sprinkle a handful around the young plants.',
    ])('an English fertiliser or product instruction is still held for evidence: %s', answer => {
      expect(isHighImpactAgronomicAdvice('How should I feed my maize?', answer, 'en')).toBe(true);
    });
    it.each([
      ['fr', 'Le sol doit être fertilisé avant le semis.'],
      ['fr', 'Fertilisez le maïs après la pluie.'],
      ['es', 'Fertilice el maíz después de la lluvia.'],
      ['pt', 'É preciso fertilizar o milho depois da chuva.'],
      ['fr', "Appliquez 50 kg d'engrais par hectare au semis."],
      ['sw', 'Weka mbolea gramu 5 kila shimo wakati wa kupanda.'],
      ['es', 'Use 2 sacos de abono por hectárea.'],
      ['pt', 'Coloque adubo ao redor de cada planta.'],
      // A rate with "per" in the answer's own language.
      ['fr', 'Comptez 20 ml par litre.'],
      ['es', 'Son 20 ml por litro.'],
      ['sw', 'Changanya 20 ml kwa lita moja.'],
    ])('fertilising written in %s is an instruction: %s', (language, answer) => {
      expect(isHighImpactAgronomicAdvice('?', answer, language)).toBe(true);
    });
  });
  it('classifies the generated answer before its appended no-evidence notice', () => {
    const { validateAdvisoryCitations } = jest.requireActual('@/services/knowledge/advisoryPolicy') as typeof import('@/services/knowledge/advisoryPolicy');
    const answer = validateAdvisoryCitations('Leaf rust is a fungal disease that causes orange-brown pustules on leaves.', []).classificationText;
    expect(isHighImpactAgronomicAdvice('What is leaf rust?', answer)).toBe(false);
  });
});

describe('pre-delivery decision gate', () => {
  const base = {
    question: 'What should I apply to this diseased crop?',
    answer: 'Apply a fungicide at 2 L/ha.', safetyPassed: true, quarantineAlert: false,
    citationCount: 3, claimEvidence: [], jurisdictionKnown: true, observationContext,
  };
  it('withholds high-impact prescriptions when the answer claims are not adjudicated', () => {
    expect(decidePreDelivery(base)).toMatchObject({
      status: 'withhold_prescription', allowSpecificAction: false, requiresHumanReview: true,
    });
  });
  it('escalates quarantine signals before delivery', () => {
    expect(decidePreDelivery({ ...base, quarantineAlert: true }).status).toBe('escalate');
  });
  it('withholds high-impact recommendations without an established jurisdiction', () => {
    const supported = adjudicateClaims([claim], [
      link(), link({ sourceId: 'b', independenceKey: 'publisher-b', authority: 'peer_reviewed' }),
    ]);
    expect(decidePreDelivery({ ...base, claimEvidence: supported, jurisdictionKnown: false }).status)
      .toBe('withhold_prescription');
  });
  it('allows a high-impact action only after passing claim adjudication and safety checks', () => {
    const supported = adjudicateClaims([claim], [
      link(), link({ sourceId: 'b', independenceKey: 'publisher-b', authority: 'peer_reviewed' }),
    ]);
    expect(decidePreDelivery({ ...base, claimEvidence: supported }).status).toBe('claim_supported');
  });
  it('withholds a failed agronomic safety screen even when evidence is strong', () => {
    const supported = adjudicateClaims([claim], [
      link(), link({ sourceId: 'b', independenceKey: 'publisher-b', authority: 'peer_reviewed' }),
    ]);
    expect(decidePreDelivery({ ...base, claimEvidence: supported, safetyPassed: false }).allowSpecificAction).toBe(false);
  });
});

describe('which observations are asked for, per kind of problem', () => {
  const nothingKnown = observationContext.known;
  const kindsFor = (problemType: ObservationContext['problemType'], risk: ObservationContext['risk'], known: ObservationContext['known'] = {}) =>
    rankNextObservations({ problemType, risk, known: { ...nothingKnown, ...known } }, 5).map(item => item.kind).sort();

  it.each([
    ['soil_or_nutrition', 'medium', {}, ['crop_stage', 'planting_and_input_history', 'soil_test']],
    ['soil_or_nutrition', 'medium', { soil_test: true }, ['crop_stage', 'planting_and_input_history']],
    ['weather_or_water', 'medium', {}, ['crop_stage', 'recent_weather', 'symptom_distribution']],
    ['weather_or_water', 'medium', { weather: true, stage: true }, ['symptom_distribution']],
    ['general', 'low', {}, ['crop_stage', 'planting_and_input_history']],
    ['disease_or_pest', 'medium', {}, ['crop_stage', 'field_photo', 'planting_and_input_history', 'symptom_distribution']],
    ['disease_or_pest', 'high', { photo: true }, ['crop_stage', 'extension_visit', 'laboratory_confirmation', 'planting_and_input_history', 'symptom_distribution']],
    ['disease_or_pest', 'high', { photo: true, distribution: true, stage: true, history: true, lab: true, visit: true }, []],
  ] as const)('%s at %s risk with %j known asks for %j', (problemType, risk, known, expected) => {
    expect(kindsFor(problemType, risk, known)).toEqual([...expected]);
  });
});

describe('the status and reasons given for each kind of claim evidence', () => {
  const lowImpact = { ...claim, highImpact: false };
  it.each([
    ['no evidence', [], 'unassessed', ['No eligible, claim-specific supporting evidence was supplied.']],
    ['only contextual citations', [link({ directClaimMatch: false })], 'context_only', [
      'Some citations are contextual and do not directly address the claim.',
      'No eligible, claim-specific supporting evidence was supplied.',
    ]],
    ['one authoritative source', [link()], 'single_source_support', ['Independent corroboration is not established.']],
    ['two independent sources, none authoritative', [link({ authority: 'other' }), link({ sourceId: 'source-b', independenceKey: 'publisher-b', authority: 'other' })],
      'single_source_support', ['No authoritative or expert-reviewed source supports the claim.']],
    ['two independent sources, one authoritative', [link(), link({ sourceId: 'source-b', independenceKey: 'publisher-b', authority: 'other' })],
      'independently_supported', []],
    ['a contradicting source', [link(), link({ sourceId: 'source-b', independenceKey: 'publisher-b', relation: 'contradicts' })], 'contested', [
      'At least one eligible source contradicts the claim.',
      'Independent corroboration is not established.',
    ]],
    ['evidence not licensed for this use', [link({ licencePermitsUse: false })], 'context_only', [
      'Some candidate evidence is not licensed for this use.',
      'No eligible, claim-specific supporting evidence was supplied.',
    ]],
  ] as const)('%s', (_case, links, status, reasons) => {
    const [result] = adjudicateClaims([lowImpact], [...links]);
    expect(result.status).toBe(status);
    expect(result.reasons).toEqual([...reasons]);
    expect(result.decisionReady).toBe(status === 'independently_supported' || status === 'single_source_support');
  });
});
