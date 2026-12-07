/**
 * Stand-ins for the ${…} holes of a SQL statement, for scripts/check-sql-against-schema.ts: each hole
 * gets values that fit where it sits, so the statement can be prepared against the schema instead of
 * being skipped. Kept here, under src, so its unit test is type-checked with the rest.
 */

/** Neutral stand-ins for a hole of unknown kind: nothing, a null, a number, a string. */
const STAND_INS = ['', 'NULL', '1', "'x'"];

/**
 * Stand-ins for one hole, from the text around it: a parameter number after `$`, a day count inside
 * `INTERVAL '… days'`, a condition after WHERE/AND/OR/ON/WHEN, a number after LIMIT/OFFSET or
 * ORDER BY, an expression between brackets; otherwise the neutral ones, an always-true condition
 * and an empty or always-true WHERE clause.
 */
export function standInsFor(before: string, after: string): string[] {
  const fitting = fittingStandIns(before, after);
  // The neutral ones follow, so a statement the old single stand-in prepared still prepares.
  return fitting.length === 0 ? [] : [...new Set([...fitting, ...STAND_INS])];
}

function fittingStandIns(before: string, after: string): string[] {
  const head = before.trimEnd();
  // Nothing stands in for a table's name: such a statement stays skipped.
  if (/\b(FROM|JOIN|INTO|UPDATE|TABLE)\s*$/i.test(head)) return [];
  if (/\$$/.test(before)) return ['1'];
  if (/INTERVAL\s+'\s*$/i.test(before)) return ['30'];
  if (/\b(LIMIT|OFFSET)\s*$/i.test(head)) return ['1'];
  if (/\b(WHERE|AND|OR|ON|WHEN|NOT)\s*$/i.test(head) || /^\s*(AND|OR|THEN)\b/i.test(after)) return ['TRUE', 'NULL'];
  if (/\bORDER\s+BY\s*$/i.test(head)) return ['1'];
  if (/\(\s*$/.test(head) && /^\s*\)/.test(after)) return ['0', 'NULL', 'TRUE', "'x'"];
  return ['TRUE', 'WHERE TRUE'];
}

/** Joins the parts around the chosen stand-ins; no spaces where they would split a token ($1, a.col, x::type). */
export function fill(parts: string[], standIns: string[]): string {
  return parts.slice(1).reduce((sql, part, index) => {
    const tight = /[$.]$/.test(sql) || /^::/.test(part);
    return tight ? `${sql}${standIns[index]}${part}` : `${sql} ${standIns[index]} ${part}`;
  }, parts[0]);
}

/** At most this many combinations of stand-ins are tried for one statement. */
const MAX_TRIES = 256;

/** Every combination of each hole's stand-ins, the first choices first, up to MAX_TRIES. */
export function standInChoices(parts: string[]): string[][] {
  const options = parts.slice(1).map((part, index) => standInsFor(parts[index], part));
  const choices: string[][] = [];
  const pick = (hole: number, chosen: string[]) => {
    if (choices.length >= MAX_TRIES) return;
    if (hole === options.length) { choices.push(chosen); return; }
    for (const option of options[hole]) pick(hole + 1, [...chosen, option]);
  };
  pick(0, []);
  return choices;
}
