import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lint } from '../../src/engine';
import { splitStatements } from '../../src/splitter';
import type { Migration, MigrationSet } from '../../src/types';

function migration(id: string, sql: string): Migration {
  return {
    id, index: 0, sqlPath: `${id}.sql`, sql, statements: splitStatements(sql),
    snapshot: null, prevSnapshot: null, isFirst: false,
  };
}

function makeSet(migrations: Migration[]): MigrationSet {
  return { format: 'v1', dialect: 'mysql', dir: '/x', migrations, diagnostics: [] };
}

test('severity override "off" drops a rule\'s findings entirely', async () => {
  const set = makeSet([migration('m', 'TRUNCATE `users`;')]);
  const result = await lint(set, { severityOverrides: { 'truncate-in-migration': 'off' } });
  assert.equal(result.findings.length, 0);
  assert.equal(result.summary.warnings, 0);
});

test('severity override remaps a warning to an error', async () => {
  const set = makeSet([migration('m', 'TRUNCATE `users`;')]);
  const result = await lint(set, { severityOverrides: { 'truncate-in-migration': 'error' } });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0]!.severity, 'error');
  assert.equal(result.summary.errors, 1);
  assert.equal(result.summary.warnings, 0);
});

test('inScope skips out-of-scope migrations', async () => {
  const set = makeSet([migration('old', 'TRUNCATE `a`;'), migration('new', 'TRUNCATE `b`;')]);
  const result = await lint(set, { inScope: (id) => id === 'new' });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0]!.migration, 'new');
  assert.equal(result.summary.migrationsChecked, 2); // total, not just scoped
});

test('extraDiagnostics from scope are surfaced in the result', async () => {
  const set = makeSet([migration('m', 'SELECT 1;')]);
  const result = await lint(set, {
    extraDiagnostics: [{ code: 'baseline-stale', message: 'stale' }],
  });
  assert.ok(result.diagnostics.some((d) => d.code === 'baseline-stale'));
});

// ---------- requireSuppressionReason ----------

const REASONLESS = '-- drizzle-migration-lint:disable-next-statement truncate-in-migration\nTRUNCATE `users`;';
const WITH_REASON = '-- drizzle-migration-lint:disable-next-statement truncate-in-migration nightly fixture reset\nTRUNCATE `users`;';

test('requireSuppressionReason: a reasonless suppression is not applied and is reported', async () => {
  const result = await lint(makeSet([migration('m', REASONLESS)]), { requireSuppressionReason: true });
  assert.deepEqual(
    result.findings.map((f) => [f.rule, f.line, f.suppressed]),
    [
      ['suppression-missing-reason', 1, false],
      ['truncate-in-migration', 2, false],
    ],
  );
  assert.equal(result.summary.errors, 1);
  assert.equal(result.summary.warnings, 1);
  assert.equal(result.summary.suppressed, 0);
});

test('requireSuppressionReason: a suppression with a reason still applies', async () => {
  const result = await lint(makeSet([migration('m', WITH_REASON)]), { requireSuppressionReason: true });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0]!.suppressed, true);
  assert.equal(result.summary.suppressed, 1);
  assert.equal(result.summary.errors, 0);
});

test('without requireSuppressionReason, a reasonless suppression still applies', async () => {
  const result = await lint(makeSet([migration('m', REASONLESS)]));
  assert.deepEqual(result.findings.map((f) => [f.rule, f.suppressed]), [['truncate-in-migration', true]]);
});

test('a reasonless disable-file cannot suppress the missing-reason finding itself', async () => {
  const sql = '-- drizzle-migration-lint:disable-file\nTRUNCATE `users`;';
  const result = await lint(makeSet([migration('m', sql)]), { requireSuppressionReason: true });
  assert.deepEqual(result.findings.map((f) => [f.rule, f.suppressed]), [
    ['suppression-missing-reason', false],
    ['truncate-in-migration', false],
  ]);
});

test('the missing-reason finding honours severity overrides', async () => {
  const result = await lint(makeSet([migration('m', REASONLESS)]), {
    requireSuppressionReason: true,
    severityOverrides: { 'suppression-missing-reason': 'warn' },
  });
  assert.equal(result.findings.find((f) => f.rule === 'suppression-missing-reason')!.severity, 'warn');
});
