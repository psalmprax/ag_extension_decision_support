/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const localesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/locales');
const read = (file: string): Record<string, string> => JSON.parse(readFileSync(path.join(localesDir, file), 'utf8'));
const english = read('en.json');
const others = readdirSync(localesDir).filter(file => file.endsWith('.json') && file !== 'en.json');

/**
 * Keys the code moved to a new key with new English wording, as [old key, new key]. A locale that
 * had the old text translated must translate the new one too: the photo prompt lost "on the left"
 * and went back to English in 32 languages that had it translated.
 */
const RENAMED: Array<[string, string]> = [['ui_image_analysis_tab_upload_a_specimen_photo_on_the_left', 'image_analysis_choose_photo_to_check']];

describe('a key the code moved to keeps its translations', () => {
  it.each(RENAMED)('%s → %s', (oldKey, newKey) => {
    // The old key is how this knows which languages had the text; delete a pair here with its key.
    expect(english[oldKey], `${oldKey} was deleted: take its pair out of RENAMED`).toBeDefined();
    const lost = others.filter(file => {
      const locale = read(file);
      return locale[oldKey] && locale[oldKey] !== english[oldKey] && (!(newKey in locale) || locale[newKey] === english[newKey]);
    });
    expect(lost).toEqual([]);
  });
});
