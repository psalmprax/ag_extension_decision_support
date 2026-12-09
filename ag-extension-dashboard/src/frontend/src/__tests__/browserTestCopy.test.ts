/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The real-backend journeys (tests-e2e) run only once a change reaches stage, so wording they look
 * for can go stale in a pull request that passes: #228 moved the photo prompt to a new key without
 * "on the left", the farmer journey still looked for the old sentence, and stage failed after the
 * merge. This runs with the unit tests on every pull request.
 *
 * Every text a browser test looks for must be one the app can show: a translation the code uses,
 * in any language, or text in its source. Text from the server or a test's own fixtures is listed
 * in browserTestCopy.baseline.json, which may only shrink.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap(name => {
    const entry = path.join(dir, name);
    return statSync(entry).isDirectory() ? walk(entry) : [entry];
  });
const read = (file: string) => readFileSync(file, 'utf8');

const rawSource = walk(path.join(root, 'src'))
  .filter(file => /\.tsx?$/.test(file) && !/__tests__|\.test\.tsx?$/.test(file))
  .map(read)
  .join('\n');
// Comments are not shown, and a key named only in one ("replaces ui_old_key") is not used. A
// comment opens after a space or bracket, not inside a string as in accept="image/*".
const uncommented = rawSource.replace(/(^|[\s{(])\/\*[\s\S]*?\*\//g, '$1').replace(/(^|\s)\/\/.*$/gm, '$1');
// An English default beside a key is shown only if the key is missing.
const appSource = uncommented.replace(/defaultValue:\s*(['"`])(?:(?!\1)[^\\]|\\.)*\1/g, '');

const quoted = new Set([...uncommented.matchAll(/['"`]([a-z][a-z0-9_]+)['"`]/g)].map(match => match[1]));
// Keys built from a prefix inside t(…), as t(`fieldtools_tab_${tab}`) or t('crop_' + id).
const prefixes = [...uncommented.matchAll(/\bt\(\s*(?:`([a-z][a-z0-9_]*_)\$\{|['"]([a-z][a-z0-9_]*_)['"]\s*\+)/g)].map(match => match[1] ?? match[2]);
const isUsed = (key: string) => quoted.has(key) || prefixes.some(prefix => key.startsWith(prefix));
const localesDir = path.join(root, 'public/locales');
// In every language the app speaks: the pilot journeys look for Swahili.
const translations = readdirSync(localesDir)
  .filter(file => file.endsWith('.json'))
  .flatMap(file => Object.entries(JSON.parse(read(path.join(localesDir, file))) as Record<string, unknown>))
  .filter((entry): entry is [string, string] => isUsed(entry[0]) && typeof entry[1] === 'string')
  .map(([, value]) => value);

const PLACEHOLDER = /\{\{?\w+\}?\}/g;
const hasPlaceholder = (value: string) => /\{\{?\w+\}?\}/.test(value);
// All the shown text, one piece per line, so anchored patterns can match a whole translation.
const shown = [...translations, appSource].join('\n').toLowerCase();
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const filledIn = translations
  .filter(value => hasPlaceholder(value) && value.replace(PLACEHOLDER, '').trim().length >= 6)
  .map(value => new RegExp(`^${value.split(PLACEHOLDER).map(escapeRegExp).join('.{1,40}')}$`, 'i'));

const REGEX_SYNTAX = '^$.*+?()|';
const ESCAPED_LITERAL = /[.()+*?[\]{}^$|\\/-]/;
/** Where a [character class] or {m,n} quantifier that starts at i ends. */
function blockEnd(pattern: string, i: number): number {
  const close = pattern[i] === '[' ? ']' : '}';
  let j = i;
  while (j < pattern.length && pattern[j] !== close) j += pattern[j] === '\\' ? 2 : 1;
  return j;
}

/** Words of three letters or more, each piece trimmed and lower-cased. */
const asWords = (pieces: string[]) => pieces.map(text => text.trim().toLowerCase()).filter(text => text.length >= 3 && /\p{L}/u.test(text));

/** The literal words of a pattern, split at its regex syntax and at numbers, which a screen fills in. */
function wordsOf(pattern: string): string[] {
  const pieces = [''];
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '\\') {
      // An escaped symbol is itself; \d, \s, \w and the like stand for what the screen fills in.
      const next = pattern[++i] ?? '';
      if (ESCAPED_LITERAL.test(next)) pieces[pieces.length - 1] += next;
      else pieces.push('');
    } else if (char === '[' || char === '{') {
      i = blockEnd(pattern, i);
      pieces.push('');
    } else if (REGEX_SYNTAX.includes(char) || /\d/.test(char)) {
      // (?:…), (?=…), (?!…), (?<=…), (?<!…) and (?<name>…) open with syntax, not words.
      if (char === '(') i += pattern.slice(i + 1).match(/^\?(?:[:=!]|<[=!]|<\w+>)/)?.[0].length ?? 0;
      pieces.push('');
    } else pieces[pieces.length - 1] += char;
  }
  return asWords(pieces);
}

interface LookedFor {
  where: string;
  text: string;
  found: boolean;
}
const unescape = (text: string) => text.replace(/\\(.)/g, '$1');

function judgeText(where: string, quoted: string): LookedFor {
  const words = unescape(quoted);
  if (words.includes('${')) {
    // What the test fills in is its own; the words around it must be the screen's.
    const fixed = asWords(words.split(/\$\{[^}]*\}|[()[\]{}:;,.!?"“”]/));
    return { where, text: words, found: fixed.every(word => shown.includes(word)) };
  }
  const found = shown.includes(words.toLowerCase()) || filledIn.some(template => template.test(words));
  return { where, text: words, found };
}

function judgePattern(where: string, source: string, flags: string): LookedFor {
  let regex: RegExp;
  try {
    regex = new RegExp(source, `${flags.replace(/[im]/g, '')}im`);
  } catch {
    return { where, text: `/${source}/${flags}: cannot read this pattern`, found: false };
  }
  // Every word of the pattern must be shown, in every choice it accepts, since a choice the app
  // never shows is dead text (as "No sources matched" was). One with no word of three letters or
  // more must match a shown line as a whole.
  const words = wordsOf(source);
  const found = source.includes('${') || (words.length ? words.every(word => shown.includes(word)) : regex.test(shown));
  return { where, text: `/${source}/${flags}`, found };
}

/**
 * A text in quotes, or a /pattern/, after each way a browser test looks for words on the page. A
 * name counts only as getByRole's accessible name: a fixture's or a viewport's name is not looked
 * for on the page.
 */
const LOOKS_FOR = new RegExp(
  String.raw`(?:getByText|getByLabel|getByPlaceholder|toHaveText|toContainText|hasText:|getByRole\(\s*['"][\w-]+['"]\s*,\s*\{[^}]*?\bname:)\s*\(?\s*` +
    String.raw`(?:(['"\`])((?:(?!\1)[^\\]|\\.){6,200})\1|\/((?:[^/\\\n[]|\\.|\[(?:[^\]\\]|\\.)*\])+)\/([a-z]*))`,
  'g'
);
const lookedFor: LookedFor[] = ['tests', 'tests-e2e']
  .flatMap(dir => walk(path.join(root, dir)))
  .filter(file => file.endsWith('.ts'))
  .flatMap(file => {
    const content = read(file);
    return [...content.matchAll(LOOKS_FOR)].map(match => {
      const [found, , text, pattern, flags] = match;
      const line = content.slice(0, (match.index ?? 0) + found.length).split('\n').length;
      const where = `${path.relative(root, file)}:${line}`;
      return text !== undefined ? judgeText(where, text) : judgePattern(where, pattern, flags ?? '');
    });
  });
const baseline: string[] = JSON.parse(read(path.join(root, 'src/__tests__/browserTestCopy.baseline.json')));
const unmatched = lookedFor.filter(item => !item.found);

describe('browser tests look for wording the app still shows', () => {
  it('every text a browser test looks for is one the app shows, or known server or fixture text', () => {
    const stale = unmatched.filter(item => !baseline.includes(item.text)).map(item => `${item.where}: ${item.text}`);
    expect(stale, "Update the test to what the screen says now. Only text from the server or a test's own fixtures belongs in browserTestCopy.baseline.json.").toEqual([]);
  });

  it('the list of server and fixture text holds only text a test still looks for', () => {
    const stillLookedFor = new Set(unmatched.map(item => item.text));
    expect(baseline.filter(text => !stillLookedFor.has(text))).toEqual([]);
  });
});
