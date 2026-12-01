import { describe, expect, it } from 'vitest';
import { farmerSteps } from '../farmerSteps';

describe('a photo result’s steps, as a farmer sees them', () => {
  it('keeps the server’s order, leaves out the officer’s steps and asks an officer about products', () => {
    expect(farmerSteps(['remove_infected', 'clean_tools', 'do_not_move', 'check_moisture', 'monitor', 'record', 'test_before_fertiliser', 'no_product_from_photo']))
      .toEqual(['remove_infected', 'clean_tools', 'do_not_move', 'check_moisture', 'monitor', 'ask_before_spray']);
  });

  it('reads older results the same way, and a healthy plant needs only another check', () => {
    expect(farmerSteps(['monitor', 'do_not_move', 'record', 'no_product_from_photo'])).toEqual(['monitor', 'do_not_move', 'ask_before_spray']);
    expect(farmerSteps(['keep_checking'])).toEqual(['keep_checking']);
    expect(farmerSteps(undefined)).toBeUndefined();
  });
});
