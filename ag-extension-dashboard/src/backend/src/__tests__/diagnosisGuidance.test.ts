import { chooseStepKeys, isDiseaseName, matchReferenceId, nonChemicalSteps } from '../services/diagnosisGuidance';
import { plantDiseaseService } from '../services/plantDiseaseService';
import { cleanDiagnosisLabel } from '@/shared-api/diagnosisWording';

const seen = { healthy: false, cause: false, namedDisease: false, stressed: false };

describe('steps after a photo check, by the kind of problem', () => {
  it('starts a named disease with hygiene and keeps the product line last', () => {
    expect(chooseStepKeys({ ...seen, cause: true, namedDisease: true }))
      .toEqual(['remove_infected', 'clean_tools', 'do_not_move', 'monitor', 'record', 'no_product_from_photo']);
  });

  it('gives a pest or an unknown cause no hygiene steps', () => {
    expect(chooseStepKeys({ ...seen, cause: true })).toEqual(['do_not_move', 'monitor', 'record', 'no_product_from_photo']);
    expect(chooseStepKeys(seen)).toEqual(['do_not_move', 'monitor', 'record', 'no_product_from_photo']);
  });

  it('checks water and tests before fertiliser for stress, which does not spread', () => {
    expect(chooseStepKeys({ ...seen, stressed: true }))
      .toEqual(['check_moisture', 'monitor', 'record', 'test_before_fertiliser', 'no_product_from_photo']);
    expect(chooseStepKeys({ ...seen, healthy: true, stressed: true })[0]).toBe('check_moisture');
  });

  it('only asks for another check when the plant looks healthy', () => {
    expect(chooseStepKeys({ ...seen, healthy: true })).toEqual(['keep_checking']);
    expect(chooseStepKeys({ ...seen, healthy: true, cause: true, namedDisease: true })[0]).toBe('remove_infected');
  });
});

describe('finding the hand-written entry a result names', () => {
  const ids = ['rust', 'coffee_leaf_rust', 'leaf_spot', 'gray_leaf_spot', 'mosaic_virus', 'late_blight', 'early_blight', 'striga_weed'];

  it('matches every telling word of an entry, preferring the most specific', () => {
    expect(matchReferenceId('Common rust', ids)).toBe('rust');
    expect(matchReferenceId('Coffee leaf rust', ids)).toBe('coffee_leaf_rust');
    expect(matchReferenceId('Grey leaf spot', ids)).toBe('gray_leaf_spot');
    expect(matchReferenceId('Cassava mosaic disease (CMD)', ids)).toBe('mosaic_virus');
    expect(matchReferenceId('Striga', ids)).toBe('striga_weed');
    expect(matchReferenceId('Fusarium wilt TR4', [...ids, 'fusarium_tr4'])).toBe('fusarium_tr4');
  });

  it('does not guess when a telling word is missing', () => {
    expect(matchReferenceId('Blight', ids)).toBeUndefined();
    expect(matchReferenceId('Northern leaf blight', ids)).toBeUndefined();
    expect(matchReferenceId('Virus', ids)).toBeUndefined();
  });

  it('tells diseases from pests, weeds and damage', () => {
    const notDiseases = new Set(['fall_armyworm', 'striga_weed']);
    expect(isDiseaseName('Fall armyworm', 'fall_armyworm', notDiseases)).toBe(false);
    expect(isDiseaseName('Striga', 'striga_weed', notDiseases)).toBe(false);
    expect(isDiseaseName('Late blight', 'late_blight', notDiseases)).toBe(true);
    expect(isDiseaseName('Downy mildew', undefined, notDiseases)).toBe(true);
    expect(isDiseaseName('Fusarium wilt', undefined, notDiseases)).toBe(true);
    expect(isDiseaseName('Aphids', undefined, notDiseases)).toBe(false);
    expect(isDiseaseName('Sunscald', undefined, notDiseases)).toBe(false);
  });
});

describe('non-chemical steps', () => {
  it('drops products, feeds and "no cure" lines, and repeats', () => {
    expect(nonChemicalSteps(
      ['No cure for viral diseases', 'Apply a fungicide registered for this disease', 'Remove infected leaves', 'Treat soil with lime or urea'],
      ['Remove infected leaves', 'Avoid excessive nitrogen', 'Plant resistant varieties'],
    )).toEqual(['Remove infected leaves', 'Plant resistant varieties']);
  });

  // An independent product list, so a gap in the filter's own pattern shows here.
  // "Allelochemical" (desmodium in push-pull) is a plant at work, not a product.
  const PRODUCT = /fungicide|insecticide|pesticide|bactericide|spray|product|registered|label|fertili[sz]|urea|\blime\b|disinfect|neem|bacillus|\bbt\b|\bchemical|compound|nitrogen|potassium|npk/i;

  it.each(plantDiseaseService.getAllDiseases())('%s: its own entry, its signs, and no product in its steps', name => {
    const reference = plantDiseaseService.fieldReference(name);
    expect(reference?.name.toLowerCase()).toBe(cleanDiagnosisLabel(name).toLowerCase());
    expect(reference?.signs.length).toBeGreaterThan(0);
    expect(reference?.nonChemicalSteps.filter(step => PRODUCT.test(step))).toEqual([]);
  });
});
