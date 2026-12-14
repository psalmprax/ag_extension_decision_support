/**
 * The schema is owned by prisma/migrations: production applies them before the app starts.
 * Application code that creates or alters tables at runtime drifts from the migrations
 * unseen (and once ran a duplicate-deleting DELETE at every start), so it is not allowed.
 *
 * Development and test use the same migration chain. No application source
 * file is exempt from this rule.
 */
import fs from 'fs';
import path from 'path';

const SRC = path.resolve(__dirname, '..');
// \s+ also spans line breaks, so a statement split over lines is still found. Temporary
// tables (CREATE TEMP TABLE ... ON COMMIT DROP) live for one transaction and are not schema,
// so they are not matched. TRUNCATE is matched in capitals only: in lower case it is a word.
const DDL = new RegExp([
  String.raw`\bCREATE\s+(OR\s+REPLACE\s+)?(UNLOGGED\s+|UNIQUE\s+)?` +
    String.raw`(TABLE|INDEX|EXTENSION|TYPE|SCHEMA|(MATERIALIZED\s+)?VIEW|SEQUENCE|TRIGGER|FUNCTION|PROCEDURE|RULE|POLICY|DOMAIN)\b`,
  String.raw`\bALTER\s+(TABLE|TYPE|INDEX|VIEW|SEQUENCE|SCHEMA|FUNCTION|DOMAIN)\b`,
  String.raw`\bDROP\s+(TABLE|INDEX|TYPE|COLUMN|VIEW|SCHEMA|SEQUENCE|TRIGGER|FUNCTION|EXTENSION|POLICY)\b`,
].join('|'), 'gi');
const TRUNCATE = /\bTRUNCATE\s+(TABLE\s+)?["\w]/g;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return ['__tests__', 'shared-api', 'node_modules'].includes(entry.name) ? [] : sourceFiles(full);
    }
    return /\.(ts|js|cjs|mjs)$/.test(entry.name) && !/\.(test|spec)\.[cm]?[tj]s$/.test(entry.name) ? [full] : [];
  });
}

export function runtimeDdl(files: string[]): string[] {
  return files.flatMap(file => {
    const text = fs.readFileSync(file, 'utf8');
    return [...text.matchAll(DDL), ...text.matchAll(TRUNCATE)].map(match => {
      const line = text.slice(0, match.index).split('\n').length;
      return `${path.relative(SRC, file)}:${line}: ${match[0].replace(/\s+/g, ' ')}`;
    });
  });
}

describe('runtime DDL', () => {
  it('no application source file creates or alters persistent schema objects', () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(100);
    expect(runtimeDdl(files)).toEqual([]);
  });

  it('boot schema readiness does not rewrite tenant ownership, demo flags or membership', () => {
    const boot = fs.readFileSync(path.join(SRC, 'services', 'db', 'schema.ts'), 'utf8');
    expect(boot).not.toMatch(/\b(?:UPDATE\s+(?:users|farmers)|INSERT\s+INTO\s+(?:tenants|tenant_memberships)|DELETE\s+FROM)\b/i);
  });

  it('database pool startup never seeds synthetic records', () => {
    const source = fs.readFileSync(path.join(SRC, 'services', 'db', 'pool.ts'), 'utf8');
    expect(source).not.toMatch(/\bINSERT\s+INTO\b/i);
    expect(source).not.toMatch(/\bseedInitialData\b/);
  });

  it('recognises the statements it forbids', () => {
    const sample = path.join(require('os').tmpdir(), `ddl-sample-${process.pid}.ts`);
    fs.writeFileSync(sample, [
      'await query(`CREATE TABLE IF NOT EXISTS x (id int)`);',
      "await query('create unique index if not exists i on x(id)');",
      "await query('ALTER TABLE x ADD COLUMN IF NOT EXISTS y int');",
      "const note = 'select * from created_tables';",
      'await query(`CREATE OR REPLACE VIEW v AS SELECT 1`);',
      'await query(`CREATE TEMP TABLE t ON COMMIT DROP AS SELECT 1`);',
      'await query(`CREATE',
      '  TABLE split_over_lines (id int)`);',
      "await query('TRUNCATE outreach_messages');",
      "const words = 'we create views and truncate the list, then drop the table of contents';",
    ].join('\n'));
    try {
      expect(runtimeDdl([sample]).map(hit => hit.split(':')[1])).toEqual(['1', '2', '3', '5', '7', '9']);
    } finally {
      fs.unlinkSync(sample);
    }
  });
});
