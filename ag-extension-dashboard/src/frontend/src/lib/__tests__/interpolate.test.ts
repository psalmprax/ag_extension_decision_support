import { describe, expect, it } from 'vitest';
import { interpolate } from '../interpolate';

describe('filling a translation', () => {
  it('puts each value in its placeholders, everywhere it appears', () => {
    expect(interpolate('{name} has {count} farmers; {name} is active', { name: 'Amina', count: 3 })).toBe(
      'Amina has 3 farmers; Amina is active',
    );
  });

  it('inserts a value as written, even when it holds $ sequences', () => {
    // A search box entry or a farmer's name could hold these; String.replace would expand them.
    expect(interpolate('No diagnoses match “{search}”.', { search: "$& $1 $$ $' $`" })).toBe("No diagnoses match “$& $1 $$ $' $`”.");
  });

  it('leaves defaultValue and empty values alone', () => {
    expect(interpolate('{a} {b} {defaultValue}', { a: null, b: undefined, defaultValue: 'x' })).toBe('{a} {b} {defaultValue}');
  });
});
