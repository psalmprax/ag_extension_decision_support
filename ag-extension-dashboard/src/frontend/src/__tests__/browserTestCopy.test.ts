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
    } else if (REGEX_SYNTAX.includes(char) || /\d/.test(char)) pieces.push('');
    else pieces[pieces.length - 1] += char;
  }
  return pieces.map(text => text.trim().toLowerCase()).filter(text => text.length >= 6);
}

/** Where the token at i ends: an escape, a [character class], or one character. */
function tokenEnd(pattern: string, i: number): number {
  if (pattern[i] === '\\') return i + 1;
  return pattern[i] === '[' ? blockEnd(pattern, i) : i;
}

/** Where the (…) group that opens at i closes. */
function groupEnd(pattern: string, i: number): number {
  let depth = 0;
  for (let j = i; j < pattern.length; j = tokenEnd(pattern, j) + 1) {
    if (pattern[j] === '(') depth++;
    if (pattern[j] === ')' && --depth === 0) return j;
  }
  return pattern.length;
}

/** The pattern split at each | outside groups and character classes. */
function alternatives(pattern: string): string[] {
  const parts = [''];
  for (let i = 0; i < pattern.length; i++) {
    const end = pattern[i] === '(' ? groupEnd(pattern, i) : tokenEnd(pattern, i);
    if (pattern[i] === '|') parts.push('');
    else parts[parts.length - 1] += pattern.slice(i, end + 1);
    i = end;
  }
  return parts;
}

/** The pattern without its top-level (…) groups of alternatives, and those groups' insides. */
function choiceGroups(pattern: string): { rest: string; groups: string[] } {
  const groups: string[] = [];
  let rest = '';
  for (let i = 0; i < pattern.length; i++) {
    const end = pattern[i] === '(' ? groupEnd(pattern, i) : tokenEnd(pattern, i);
    const inside = pattern[i] === '(' ? pattern.slice(i + 1, end).replace(/^\?(?::|<\w+>)/, '') : '';
    if (alternatives(inside).length > 1) groups.push(inside);
    rest += alternatives(inside).length > 1 ? ' ' : pattern.slice(i, end + 1);
    i = end;
  }
  return { rest, groups };
}

/**
 * Whether a pattern's own words are shown: every word, in every choice of its alternatives, since a
 * choice the app never shows is dead text (as "No sources matched" was). Null when it has no word
 * of six letters or more to judge by.
 */
function patternShown(pattern: string): boolean | null {
  const choices = alternatives(pattern);
  if (choices.length > 1) {
    const verdicts = choices.map(patternShown);
    return verdicts.includes(false) ? false : verdicts.includes(true) ? true : null;
  }
  const { rest, groups } = choiceGroups(pattern);
  const verdicts = [...wordsOf(rest).map(word => shown.includes(word)), ...groups.map(patternShown).filter((verdict): verdict is boolean => verdict !== null)];
  return verdicts.length ? verdicts.every(Boolean) : null;
}

interface LookedFor {
  where: string;
  text: string;
  found: boolean;
}
const unescape = (text: string) => text.replace(/\\(.)/g, '$1');

function judgeText(where: string, quoted: string): LookedFor {
  const words = unescape(quoted);
  const found = words.includes('${') || shown.includes(words.toLowerCase()) || filledIn.some(template => template.test(words));
  return { where, text: words, found };
}

function judgePattern(where: string, source: string, flags: string): LookedFor {
  let regex: RegExp;
  try {
    regex = new RegExp(source, `${flags.replace(/[im]/g, '')}im`);
  } catch {
    return { where, text: `/${source}/${flags}: cannot read this pattern`, found: false };
  }
  // A pattern with no word of six letters or more must match a shown line as a whole.
  const found = source.includes('${') || (patternShown(source) ?? regex.test(shown));
  return { where, text: `/${source}/${flags}`, found };
}

/** A text in quotes, or a /pattern/, after each way a browser test looks for words on the page. */
const LOOKS_FOR = /(?:getByText|getByLabel|getByPlaceholder|toHaveText|toContainText|name:|hasText:)\s*\(?\s*(?:(['"`])((?:(?!\1)[^\\]|\\.){6,200})\1|\/((?:[^/\\\n[]|\\.|\[(?:[^\]\\]|\\.)*\])+)\/([a-z]*))/g;
const lookedFor: LookedFor[] = ['tests', 'tests-e2e']
  .flatMap(dir => walk(path.join(root, dir)))
  .filter(file => file.endsWith('.ts'))
  .flatMap(file =>
    read(file)
      .split('\n')
      .flatMap((line, index) =>
        [...line.matchAll(LOOKS_FOR)].map(([, , text, pattern, flags]) => {
          const where = `${path.relative(root, file)}:${index + 1}`;
          return text !== undefined ? judgeText(where, text) : judgePattern(where, pattern, flags ?? '');
        })
      )
  );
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
