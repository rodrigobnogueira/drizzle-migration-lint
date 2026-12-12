import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applySuppressions, missingReasonFinding, parseDirectives } from '../../src/suppressions';
import { splitStatements } from '../../src/splitter';
import type { Finding, Migration } from '../../src/types';

function finding(rule: string, line: number): Finding {
  return {
    rule: rule as Finding['rule'],
    severity: 'warn',
    message: '',
    suggestion: '',
    file: 'm.sql',
    line,
    migration: 'm',
    suppressed: false,
    docsUrl: '',
  };
}

test('parseDirectives reads both kinds with their line and rule ids', () => {
  const sql =
    '-- drizzle-migration-lint:disable-file drop-table\n' +
    'DROP TABLE "a";--> statement-breakpoint\n' +
    '-- drizzle-migration-lint:disable-next-statement drop-column,rename-column keep for now\n' +
    'ALTER TABLE "b" DROP COLUMN "c";';
  const directives = parseDirectives(sql);
  assert.equal(directives.length, 2);
  assert.deepEqual(directives[0], { kind: 'disable-file', rules: new Set(['drop-table']), reason: '', line: 1 });
  assert.equal(directives[1]!.kind, 'disable-next-statement');
  assert.deepEqual([...directives[1]!.rules!].sort(), ['drop-column', 'rename-column']);
  assert.equal(directives[1]!.reason, 'keep for now');
  assert.equal(directives[1]!.line, 3);
});

test('a directive with no rule ids means "all rules", and its whole text is the reason', () => {
  const [directive] = parseDirectives('-- drizzle-migration-lint:disable-file just because');
  assert.equal(directive!.rules, null);
  assert.equal(directive!.reason, 'just because');
});

test('a bare directive has no rules list and an empty reason', () => {
  const [directive] = parseDirectives('-- drizzle-migration-lint:disable-file   ');
  assert.equal(directive!.rules, null);
  assert.equal(directive!.reason, '');
});

test('a directive whose first token is prose (not an id list) means all rules', () => {
  const [directive] = parseDirectives('-- drizzle-migration-lint:disable-file this is only a reason');
  assert.equal(directive!.rules, null);
});

test('disable-file suppresses matching findings across the whole file', () => {
  const findings = [finding('drop-table', 2), finding('drop-column', 4)];
  applySuppressions(findings, '-- drizzle-migration-lint:disable-file drop-table', []);
  assert.equal(findings[0]!.suppressed, true);
  assert.equal(findings[1]!.suppressed, false);
});

test('disable-file with no ids suppresses every finding', () => {
  const findings = [finding('drop-table', 2), finding('rename-column', 4)];
  applySuppressions(findings, '-- drizzle-migration-lint:disable-file', []);
  assert.ok(findings.every((f) => f.suppressed));
});

test('disable-next-statement suppresses only the following statement', () => {
  const sql =
    'DROP TABLE "keep_me";--> statement-breakpoint\n' +
    '-- drizzle-migration-lint:disable-next-statement drop-table\n' +
    'DROP TABLE "silence_me";';
  const statements = splitStatements(sql);
  // statement lines: "keep_me" at 1, "silence_me" at 3 (comment on line 2 skipped)
  const findings = [finding('drop-table', 1), finding('drop-table', 3)];
  applySuppressions(findings, sql, statements);
  assert.equal(findings[0]!.suppressed, false);
  assert.equal(findings[1]!.suppressed, true);
});

test('disable-next-statement respects the rule-id filter', () => {
  const sql =
    '-- drizzle-migration-lint:disable-next-statement rename-column\n' +
    'ALTER TABLE "t" DROP COLUMN "c";';
  const statements = splitStatements(sql);
  const findings = [finding('drop-column', 2)];
  applySuppressions(findings, sql, statements);
  // the directive names a different rule, so the drop-column finding survives
  assert.equal(findings[0]!.suppressed, false);
});

test('disable-next-statement with nothing after it is a no-op', () => {
  const findings = [finding('drop-table', 1)];
  applySuppressions(findings, '-- drizzle-migration-lint:disable-next-statement drop-table', []);
  assert.equal(findings[0]!.suppressed, false);
});

// ---------- requireReason ----------

const NEXT_NO_REASON =
  '-- drizzle-migration-lint:disable-next-statement drop-column\n' +
  'ALTER TABLE "t" DROP COLUMN "c";';
const NEXT_WITH_REASON =
  '-- drizzle-migration-lint:disable-next-statement drop-column the v2 release stopped reading it\n' +
  'ALTER TABLE "t" DROP COLUMN "c";';

test('with requireReason, a suppression that has a reason still applies', () => {
  const findings = [finding('drop-column', 2)];
  const rejected = applySuppressions(findings, NEXT_WITH_REASON, splitStatements(NEXT_WITH_REASON), { requireReason: true });
  assert.equal(findings[0]!.suppressed, true);
  assert.deepEqual(rejected, []);
});

test('with requireReason, a reasonless suppression is not applied and is returned', () => {
  const findings = [finding('drop-column', 2)];
  const rejected = applySuppressions(findings, NEXT_NO_REASON, splitStatements(NEXT_NO_REASON), { requireReason: true });
  assert.equal(findings[0]!.suppressed, false);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0]!.line, 1);
});

test('with requireReason, a reasonless disable-file is not applied either', () => {
  const findings = [finding('drop-table', 2)];
  const rejected = applySuppressions(findings, '-- drizzle-migration-lint:disable-file drop-table', [], { requireReason: true });
  assert.equal(findings[0]!.suppressed, false);
  assert.equal(rejected.length, 1);
});

test('without requireReason, a reasonless suppression applies as before', () => {
  for (const options of [undefined, { requireReason: false }]) {
    const findings = [finding('drop-column', 2)];
    const rejected = applySuppressions(findings, NEXT_NO_REASON, splitStatements(NEXT_NO_REASON), options);
    assert.equal(findings[0]!.suppressed, true);
    assert.deepEqual(rejected, []);
  }
});

const MIGRATION: Migration = {
  id: 'm1', index: 1, sqlPath: 'm1.sql', sql: '', statements: [],
  snapshot: null, prevSnapshot: null, isFirst: false,
};

test('missingReasonFinding spells out the syntax with the directive kind and its rule ids', () => {
  const [directive] = parseDirectives('\n-- drizzle-migration-lint:disable-next-statement drop-column,drop-index');
  const found = missingReasonFinding(MIGRATION, directive!);
  assert.equal(found.rule, 'suppression-missing-reason');
  assert.equal(found.severity, 'error');
  assert.equal(found.line, 2);
  assert.equal(found.file, 'm1.sql');
  assert.equal(found.migration, 'm1');
  assert.equal(found.suppressed, false);
  assert.match(found.message, /disable-next-statement comment gives no reason/);
  assert.equal(
    found.suggestion,
    'Add the reason after the rule ids: -- drizzle-migration-lint:disable-next-statement drop-column,drop-index <reason>',
  );
  assert.match(found.docsUrl, /#suppression-missing-reason$/);
});

test('missingReasonFinding uses a rule-id placeholder for a directive without ids', () => {
  const [directive] = parseDirectives('-- drizzle-migration-lint:disable-file');
  const found = missingReasonFinding(MIGRATION, directive!);
  assert.match(found.suggestion, /disable-file <rule-id>\[,<rule-id>\.\.\.\] <reason>$/);
});
