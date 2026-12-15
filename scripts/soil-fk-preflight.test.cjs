'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const migration = fs.readFileSync(path.join(root, 'ag-extension-dashboard/src/backend/prisma/migrations/20270106100000_reconcile_soil_foreign_keys/migration.sql'), 'utf8');
const preflight = fs.readFileSync(path.join(__dirname, 'soil-fk-preflight.sql'), 'utf8');
const guard = text => text.slice(text.indexOf('DO $$'), text.indexOf('END $$;') + 'END $$;'.length);

test('soil preflight keeps the complete migration predicate and replaces only duplicate removal with a notice', () => {
    const expected = guard(migration).replace('ALTER TABLE "soil_lab_results" DROP CONSTRAINT "soil_lab_results_field_fkey";',
        "RAISE NOTICE 'Equivalent duplicate soil field constraint found; migration may remove it';");
    assert.equal(guard(preflight), expected);
    assert.match(preflight, /BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;/);
    assert.match(preflight, /SET LOCAL search_path = public, pg_catalog;/);
    assert.match(preflight, /SET LOCAL statement_timeout = '10s';/);
    assert.doesNotMatch(preflight, /\bALTER TABLE\b|\bDROP CONSTRAINT\b|\bCOMMIT;/);
    assert.match(preflight.trim(), /ROLLBACK;$/);
});
