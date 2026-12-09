/**
 * The schema is owned by prisma/migrations: production applies them before the app starts.
 * Application code that creates or alters tables at runtime drifts from the migrations
 * unseen (and once ran a duplicate-deleting DELETE at every start), so it is not allowed.
 *
 * The one exception is services/db/schema.ts: the development and test boot-time sync,
 * which pool.ts runs only after the migrations and which is off in production
 * (DB_SYNC_ON_BOOT).
 */
import fs from 'fs';
import path from 'path';

const SRC = path.resolve(__dirname, '..');
const BOOT_SYNC = path.join(SRC, 'services', 'db', 'schema.ts');
const DDL = /\b(CREATE\s+(UNIQUE\s+)?(TABLE|INDEX|EXTENSION|TYPE|SCHEMA|MATERIALIZED\s+VIEW|SEQUENCE|TRIGGER|FUNCTION)|ALTER\s+(TABLE|TYPE)|DROP\s+(TABLE|INDEX|TYPE|COLUMN))\b/i;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return ['__tests__', 'shared-api', 'node_modules'].includes(entry.name) ? [] : sourceFiles(full);
    }
    return /\.ts$/.test(entry.name) && !/\.(test|spec)\.ts$/.test(entry.name) ? [full] : [];
  });
}

export function runtimeDdl(files: string[]): string[] {
  return files.flatMap(file => fs.readFileSync(file, 'utf8').split('\n')
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => DDL.test(line))
    .map(({ line, index }) => `${path.relative(SRC, file)}:${index + 1}: ${line.trim()}`));
}

describe('runtime DDL', () => {
  it('only the development boot-time sync creates or alters tables', () => {
    const files = sourceFiles(SRC).filter(file => file !== BOOT_SYNC);
    expect(files.length).toBeGreaterThan(100);
    expect(runtimeDdl(files)).toEqual([]);
  });

  it('recognises the statements it forbids', () => {
    const sample = path.join(require('os').tmpdir(), `ddl-sample-${process.pid}.ts`);
    fs.writeFileSync(sample, [
      'await query(`CREATE TABLE IF NOT EXISTS x (id int)`);',
      "await query('create unique index if not exists i on x(id)');",
      "await query('ALTER TABLE x ADD COLUMN IF NOT EXISTS y int');",
      "const note = 'select * from created_tables';",
    ].join('\n'));
    try {
      expect(runtimeDdl([sample]).map(hit => hit.split(':')[1])).toEqual(['1', '2', '3']);
    } finally {
      fs.unlinkSync(sample);
    }
  });
});
