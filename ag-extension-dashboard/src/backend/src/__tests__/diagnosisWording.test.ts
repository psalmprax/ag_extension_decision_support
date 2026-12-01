jest.mock('../services/aiProvider/aiProvider', () => ({ AIRouter: { routeRequest: jest.fn() } }));

import { AIRouter } from '../services/aiProvider/aiProvider';
import { plantDiseaseService } from '../services/plantDiseaseService';
import { cleanDiagnosisLabel, labelInSentence } from '@/shared-api/diagnosisWording';

describe('result names', () => {
  it('lose the model’s own hedging and Title Case, keeping acronyms and proper names', () => {
    expect(cleanDiagnosisLabel('Unconfirmed Cassava Mosaic Disease')).toBe('Cassava mosaic disease');
    expect(cleanDiagnosisLabel('Suspected Cassava Mosaic Disease (CMD)')).toBe('Cassava mosaic disease (CMD)');
    expect(cleanDiagnosisLabel('Might be Unconfirmed Nitrogen Deficiency')).toBe('Nitrogen deficiency');
    expect(cleanDiagnosisLabel('Whorl Feeding Damage (Unconfirmed)')).toBe('Whorl feeding damage');
    expect(cleanDiagnosisLabel('Possible Panama disease')).toBe('Panama disease');
    expect(cleanDiagnosisLabel('late blight')).toBe('Late blight');
    expect(cleanDiagnosisLabel('Unconfirmed')).toBe('Unconfirmed');
  });

  it('read naturally inside a sentence, keeping places, genera and acronyms capitalised', () => {
    expect(labelInSentence('Cassava mosaic disease')).toBe('cassava mosaic disease');
    expect(labelInSentence('Panama disease')).toBe('Panama disease');
    expect(labelInSentence('Fusarium wilt')).toBe('Fusarium wilt');
    expect(labelInSentence('Xanthomonas wilt of banana')).toBe('Xanthomonas wilt of banana');
    expect(labelInSentence('CMD')).toBe('CMD');
  });
});

describe('the photo check', () => {
  const answer = (body: Record<string, unknown>) => ({ analysis: JSON.stringify({ overallHealth: 'stressed', nutrientDeficiencies: [], confidence: 40, ...body }) });

  it('names the crop it sees and gives plain names, which the app shows as possible', async () => {
    (AIRouter.routeRequest as jest.Mock).mockResolvedValueOnce(answer({
      detectedCrop: ' Cassava ',
      diseases: [{ disease: 'Unconfirmed Cassava Mosaic Disease', confidence: 30, severity: 'mild', description: 'A virus', symptoms: [] }],
    }));
    const result = await plantDiseaseService.analyzeImage('image');
    const prompt = (AIRouter.routeRequest as jest.Mock).mock.calls[0][1].prompt as string;
    expect(prompt).toContain('"detectedCrop"');
    expect(prompt).toContain('without words such as "unconfirmed", "suspected", "possible" or "might be"');
    expect(prompt).not.toContain('label possible causes as unconfirmed');
    expect(result.detectedCrop).toBe('cassava');
    expect(result.diseases[0].disease).toBe('Cassava mosaic disease');
    expect(result.stepKeys).toEqual([
      'remove_infected', 'clean_tools', 'do_not_move', 'check_moisture', 'monitor', 'record', 'test_before_fertiliser', 'no_product_from_photo',
    ]);
  });

  it('drops a crop the model was unsure of, and leads a named disease with the steps that stop it spreading', async () => {
    (AIRouter.routeRequest as jest.Mock).mockResolvedValueOnce(answer({
      detectedCrop: 'unknown', overallHealth: 'diseased',
      diseases: [{ disease: 'Suspected Leaf Rust', confidence: 60, severity: 'mild', description: 'Spots', symptoms: [] }],
    }));
    const result = await plantDiseaseService.analyzeImage('image', 'maize');
    expect(result.detectedCrop).toBeNull();
    expect(result.diseases[0].disease).toBe('Leaf rust');
    expect(result.stepKeys).toEqual(['remove_infected', 'clean_tools', 'do_not_move', 'monitor', 'record', 'no_product_from_photo']);
    expect(result.recommendations[0]).toMatch(/^Pick off the worst-affected leaves/);
  });

  it('gives a pest no hygiene steps, and a healthy plant only another check', async () => {
    (AIRouter.routeRequest as jest.Mock)
      .mockResolvedValueOnce(answer({ overallHealth: 'diseased', diseases: [{ disease: 'Fall armyworm', confidence: 70, severity: 'moderate', description: 'Caterpillars', symptoms: [] }] }))
      .mockResolvedValueOnce(answer({ overallHealth: 'healthy', diseases: [] }));
    expect((await plantDiseaseService.analyzeImage('image', 'maize')).stepKeys)
      .toEqual(['do_not_move', 'monitor', 'record', 'no_product_from_photo']);
    expect((await plantDiseaseService.analyzeImage('image', 'maize')).stepKeys).toEqual(['keep_checking']);
  });

  it('gives a cause with an entry its known signs and non-chemical steps, and leaves products out', async () => {
    (AIRouter.routeRequest as jest.Mock).mockResolvedValueOnce(answer({
      overallHealth: 'diseased',
      diseases: [
        { disease: 'Late blight', confidence: 60, severity: 'severe', description: 'Lesions', symptoms: ['Dark patches'] },
        { disease: 'Sunscald', confidence: 20, severity: 'mild', description: 'Pale patches', symptoms: [] },
      ],
    }));
    const [blight, sunscald] = (await plantDiseaseService.analyzeImage('image', 'tomato')).diseases;
    expect(blight.reference?.name).toBe('Late blight');
    expect(blight.reference?.signs).toContain('White fungal growth on leaf undersides');
    expect(blight.reference?.nonChemicalSteps).toEqual([
      'Remove and destroy infected plant parts', 'Ensure proper spacing for air circulation',
      'Use resistant varieties', 'Avoid overhead irrigation', 'Rotate away from tomato and potato',
    ]);
    expect(blight.treatment).toEqual([expect.stringMatching(/^We do not suggest a treatment/)]);
    expect(sunscald.reference).toBeUndefined();
  });

  it('ignores a reference the model wrote itself', async () => {
    (AIRouter.routeRequest as jest.Mock).mockResolvedValueOnce(answer({
      overallHealth: 'diseased',
      diseases: [{ disease: 'Sunscald', confidence: 50, severity: 'mild', description: 'Pale patches', symptoms: [],
        reference: { name: 'Sunscald', signs: [], nonChemicalSteps: ['Spray 2 ml/L of a product'] } }],
    }));
    expect((await plantDiseaseService.analyzeImage('image', 'tomato')).diseases[0].reference).toBeUndefined();
  });

});
