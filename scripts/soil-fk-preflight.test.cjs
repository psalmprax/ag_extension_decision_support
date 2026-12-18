'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const migrations = path.join(root, 'ag-extension-dashboard/src/backend/prisma/migrations');
const read = name => fs.readFileSync(path.join(migrations, name, 'migration.sql'), 'utf8');
const legacyFarmerMigration = read('20270106090000_adopt_legacy_soil_farmer_key');
const legacyFieldMigration = read('20270106095000_adopt_legacy_soil_field_key');
const migration = read('20270106100000_reconcile_soil_foreign_keys');
const preflight = fs.readFileSync(path.join(__dirname, 'soil-fk-preflight.sql'), 'utf8');
const guards = text => text.match(/^DO \$\$\n[\s\S]*?^END \$\$;$/gm) || [];
// A key check: from its IF to the THEN that closes the condition.
const keyCheck = (text, variable) => {
    const start = text.indexOf(`    IF ${variable}.contype`);
    assert.ok(start >= 0, `${variable} check not found`);
    return text.slice(start, text.indexOf('    THEN\n', start));
};
const replaceOnce = (text, from, to) => {
    assert.equal(text.split(from).length, 2, `expected exactly one ${from}`);
    return text.replace(from, to);
};
// Outside its guard a legacy key migration holds only its transaction and lock, and ends with COMMIT.
const assertOnlyGuardChanges = text => {
    const [guard, ...more] = guards(text);
    assert.equal(more.length, 0);
    const statements = text.replace(guard, '<guard>').split('\n').filter(line => !line.startsWith('--')).join('\n');
    assert.equal(statements, `BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "soil_lab_results" IN ACCESS EXCLUSIVE MODE;

<guard>
COMMIT;
`);
};

// Before the legacy key migrations have run, either key may still have its legacy name.
const resolvedFarmerLookup = `      AND conname = CASE WHEN EXISTS (SELECT 1 FROM pg_constraint
                                      WHERE conrelid = 'soil_lab_results'::regclass
                                        AND conname = 'soil_lab_results_farmer_fkey')
                         THEN 'soil_lab_results_farmer_fkey'
                         ELSE 'soil_lab_results_farmer_id_fkey' END;`;
const resolvedFieldLookup = `      AND conname = CASE WHEN EXISTS (SELECT 1 FROM pg_constraint
                                      WHERE conrelid = 'soil_lab_results'::regclass
                                        AND conname = 'soil_lab_results_field_id_fkey')
                         THEN 'soil_lab_results_field_id_fkey'
                         ELSE 'soil_lab_results_field_fkey' END;`;

test('the legacy farmer key migration renames only a farmer key the reconcile migration accepts', () => {
    assert.equal(keyCheck(legacyFarmerMigration, 'farmer_fk'), keyCheck(migration, 'farmer_fk'));
    assertOnlyGuardChanges(legacyFarmerMigration);
});

test('the legacy field key migration renames only a field key the reconcile migration keeps', () => {
    assert.equal(keyCheck(legacyFieldMigration, 'keeper'), keyCheck(migration, 'keeper'));
    assertOnlyGuardChanges(legacyFieldMigration);
});

test('soil preflight runs the three migration guards in order and replaces only their changes with notices', () => {
    const [farmerGuard, fieldGuard, reconcileGuard, ...rest] = guards(preflight);
    assert.equal(rest.length, 0);
    assert.equal(farmerGuard, replaceOnce(guards(legacyFarmerMigration)[0],
        'ALTER TABLE "soil_lab_results" RENAME CONSTRAINT "soil_lab_results_farmer_id_fkey" TO "soil_lab_results_farmer_fkey";',
        "RAISE NOTICE 'Legacy soil farmer constraint found; migration will rename it';"));
    assert.equal(fieldGuard, replaceOnce(guards(legacyFieldMigration)[0],
        'ALTER TABLE "soil_lab_results" RENAME CONSTRAINT "soil_lab_results_field_fkey" TO "soil_lab_results_field_id_fkey";',
        "RAISE NOTICE 'Legacy soil field constraint found; migration will rename it';"));
    let expected = replaceOnce(guards(migration)[0],
        'ALTER TABLE "soil_lab_results" DROP CONSTRAINT "soil_lab_results_field_fkey";',
        "RAISE NOTICE 'Equivalent duplicate soil field constraint found; migration may remove it';");
    expected = replaceOnce(expected, "      AND conname = 'soil_lab_results_farmer_fkey';", resolvedFarmerLookup);
    expected = replaceOnce(expected, "      AND conname = 'soil_lab_results_field_id_fkey';", resolvedFieldLookup);
    // Before the rename the kept key is still called soil_lab_results_field_fkey: it is not its own duplicate.
    expected = replaceOnce(expected, "      AND conname = 'soil_lab_results_field_fkey';",
        "      AND conname = 'soil_lab_results_field_fkey'\n      AND oid <> keeper.oid;");
    assert.equal(reconcileGuard, expected);
    assert.match(preflight, /BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;/);
    assert.match(preflight, /SET LOCAL search_path = public, pg_catalog;/);
    assert.match(preflight, /SET LOCAL statement_timeout = '10s';/);
    assert.doesNotMatch(preflight, /\bALTER TABLE\b|\bDROP CONSTRAINT\b|\bRENAME CONSTRAINT\b|\bCOMMIT;/);
    assert.match(preflight.trim(), /ROLLBACK;$/);
});
