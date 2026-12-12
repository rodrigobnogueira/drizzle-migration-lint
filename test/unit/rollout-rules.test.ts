import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteWithoutWhere } from '../../src/rules/pg/delete-without-where';
import { dropType } from '../../src/rules/pg/drop-type';
import { renameEnumValue } from '../../src/rules/pg/rename-enum-value';
import { renameType } from '../../src/rules/pg/rename-type';
import { updateWithoutWhere } from '../../src/rules/pg/update-without-where';
import { SIZE_SENSITIVE_RULES } from '../../src/rules';
import { dropConstraint } from '../../src/rules/universal/drop-constraint';
import { dropIndex } from '../../src/rules/universal/drop-index';
import { splitStatements } from '../../src/splitter';
import type { Dialect, DiffOp, Migration, MigrationSet, Rule, RuleContext } from '../../src/types';
import { pgContext, snapshotWithColumns } from '../support/pg';
import { textDmlStatements, topLevelTokens } from '../../src/dml-text';
import { parseTableRef } from '../../src/identifiers';

async function run(rule: Rule, sql: string, opts?: Parameters<typeof pgContext>[1]) {
  return rule.check(await pgContext(sql, opts));
}

/** A statement-text context for the dialects without an AST layer. */
function textContext(dialect: Dialect, sql: string, opts: { newTables?: string[]; diffOps?: DiffOp[] } = {}): RuleContext {
  const migration: Migration = {
    id: 'm', index: 1, sqlPath: 'm.sql', sql, statements: splitStatements(sql),
    snapshot: null, prevSnapshot: null, isFirst: false,
  };
  const set: MigrationSet = { format: 'legacy', dialect, dir: '/x', migrations: [migration], diagnostics: [] };
  return { set, migration, newTables: new Set(opts.newTables ?? []), diffOps: opts.diffOps ?? [], pgStatements: [] };
}

const DROP_KIDS: DiffOp = { kind: 'drop-table', table: 'kids', line: 1 };

// ---------- drop-index (postgres) ----------

test('drop-index warns on a plain postgres DROP INDEX, with the lock note and the CONCURRENTLY recipe', async () => {
  const findings = await run(dropIndex, 'DROP INDEX "users_email_idx";');
  assert.equal(findings.length, 1);
  const [found] = findings;
  assert.equal(found!.rule, 'drop-index');
  assert.equal(found!.severity, 'warn');
  assert.match(found!.message, /Dropping index "users_email_idx" removes uniqueness or query-plan support/);
  assert.match(found!.message, /ACCESS EXCLUSIVE/);
  assert.match(found!.suggestion, /DROP INDEX CONCURRENTLY/);
  assert.equal(found!.table, undefined);
  assert.match(found!.docsUrl, /#drop-index$/);
});

test('drop-index still warns on DROP INDEX CONCURRENTLY, without the lock note', async () => {
  const findings = await run(dropIndex, 'DROP INDEX CONCURRENTLY IF EXISTS "users_email_idx";');
  assert.equal(findings.length, 1);
  assert.doesNotMatch(findings[0]!.message, /ACCESS EXCLUSIVE/);
});

test('drop-index reports each index of a multi-target drop, schema-qualified', async () => {
  const findings = await run(dropIndex, 'DROP INDEX "auth"."a", "public"."b";');
  assert.deepEqual(
    findings.map((f) => f.message.match(/index "([^"]+)"/)?.[1]),
    ['auth.a', 'b'],
  );
});

test('drop-index ignores other DROP statements and index creation', async () => {
  assert.equal((await run(dropIndex, 'DROP TABLE "users";')).length, 0);
  assert.equal((await run(dropIndex, 'DROP TYPE "status";')).length, 0);
  assert.equal((await run(dropIndex, 'CREATE INDEX "i" ON "users" ("e");')).length, 0);
});

// ---------- drop-index (mysql / sqlite) ----------

test('drop-index reads mysql DROP INDEX ... ON and ALTER TABLE ... DROP INDEX', () => {
  const sql =
    'DROP INDEX `users_email_idx` ON `users`;--> statement-breakpoint\n' +
    'ALTER TABLE `users` DROP INDEX `users_handle_uq`;';
  const findings = dropIndex.check(textContext('mysql', sql));
  assert.equal(findings.length, 2);
  assert.match(findings[0]!.message, /index "users_email_idx" on "users"/);
  assert.doesNotMatch(findings[0]!.message, /ACCESS EXCLUSIVE/);
  assert.doesNotMatch(findings[0]!.suggestion, /CONCURRENTLY/);
  assert.equal(findings[0]!.table, 'users');
  assert.match(findings[1]!.message, /index "users_handle_uq" on "users"/);
  assert.equal(findings[1]!.line, 2);
});

test('drop-index reads sqlite DROP INDEX [IF EXISTS] without a table', () => {
  const findings = dropIndex.check(textContext('sqlite', 'DROP INDEX IF EXISTS `users_email_idx`;'));
  assert.equal(findings.length, 1);
  assert.match(findings[0]!.message, /^Dropping index "users_email_idx" removes/);
  assert.equal(findings[0]!.table, undefined);
});

test('drop-index exempts a named table that is new, or dropped in this migration', () => {
  const sql = 'DROP INDEX `i` ON `kids`;';
  assert.equal(dropIndex.check(textContext('mysql', sql, { newTables: ['kids'] })).length, 0);
  assert.equal(dropIndex.check(textContext('mysql', sql, { diffOps: [DROP_KIDS] })).length, 0);
  assert.equal(dropIndex.check(textContext('mysql', sql)).length, 1);
});

test('drop-index skips the mysql index backing a foreign key dropped in the same migration', () => {
  const sql =
    'ALTER TABLE `users` DROP CONSTRAINT `users_org_fk`;--> statement-breakpoint\n' +
    'DROP INDEX `users_org_fk` ON `users`;--> statement-breakpoint\n' +
    'DROP INDEX `users_org_fk` ON `other`;';
  const findings = dropIndex.check(textContext('mysql', sql));
  // same name on a different table is a different index
  assert.equal(findings.length, 1);
  assert.match(findings[0]!.message, /on "other"/);
});

test('drop-index ignores statements that drop no index', () => {
  assert.equal(dropIndex.check(textContext('mysql', 'ALTER TABLE `t` DROP COLUMN `c`;')).length, 0);
});

// ---------- drop-constraint ----------

test('drop-constraint warns on postgres DROP CONSTRAINT, naming table and constraint', async () => {
  const findings = await run(dropConstraint, 'ALTER TABLE "users" DROP CONSTRAINT "users_handle_uq";');
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.severity, 'warn');
  assert.equal(findings[0]!.table, 'users');
  assert.match(findings[0]!.message, /Dropping constraint "users_handle_uq" from "users" removes a guarantee/);
  assert.match(findings[0]!.docsUrl, /#drop-constraint$/);
});

test('drop-constraint exempts new tables and tables dropped by the same migration', async () => {
  const sql = 'ALTER TABLE "kids" DROP CONSTRAINT "kids_parent_fk";';
  assert.equal((await run(dropConstraint, sql, { newTables: ['kids'] })).length, 0);
  assert.equal((await run(dropConstraint, sql, { diffOps: [DROP_KIDS] })).length, 0);
  // a non-table diff op does not exempt anything
  assert.equal((await run(dropConstraint, sql, { diffOps: [{ kind: 'drop-column', table: 'kids', column: 'x', line: 1 }] })).length, 1);
});

test('drop-constraint ignores DROP NOT NULL, DROP COLUMN and ADD CONSTRAINT', async () => {
  assert.equal((await run(dropConstraint, 'ALTER TABLE "t" ALTER COLUMN "c" DROP NOT NULL;')).length, 0);
  assert.equal((await run(dropConstraint, 'ALTER TABLE "t" DROP COLUMN "c";')).length, 0);
  assert.equal((await run(dropConstraint, 'ALTER TABLE "t" ADD CONSTRAINT "c" CHECK (x > 0) NOT VALID;')).length, 0);
});

test('drop-constraint reads the mysql forms, including DROP PRIMARY KEY', () => {
  const sql =
    'ALTER TABLE `users` DROP CONSTRAINT `age_ck`;--> statement-breakpoint\n' +
    'ALTER TABLE `users` DROP FOREIGN KEY `users_org_fk`;--> statement-breakpoint\n' +
    'ALTER TABLE `users` DROP CHECK `c2`;--> statement-breakpoint\n' +
    'ALTER TABLE `users` DROP PRIMARY KEY;--> statement-breakpoint\n' +
    'ALTER TABLE `users` DROP INDEX `users_handle_uq`;';
  const findings = dropConstraint.check(textContext('mysql', sql));
  assert.deepEqual(
    findings.map((f) => f.message.match(/^Dropping (.+?) from/)?.[1]),
    ['constraint "age_ck"', 'constraint "users_org_fk"', 'constraint "c2"', 'the primary key'],
  );
  assert.deepEqual(findings.map((f) => f.line), [1, 2, 3, 4]);
});

test('drop-constraint exempts a dropped mysql table', () => {
  const sql = 'ALTER TABLE `kids` DROP FOREIGN KEY `kids_parent_fk`;';
  assert.equal(dropConstraint.check(textContext('mysql', sql, { diffOps: [DROP_KIDS] })).length, 0);
});

test('drop-constraint and drop-index are not registered for dialects they cannot read', () => {
  assert.deepEqual(dropConstraint.dialects, ['postgresql', 'mysql']);
  assert.deepEqual(dropIndex.dialects, ['postgresql', 'mysql', 'sqlite']);
});

// ---------- drop-type ----------

test('drop-type warns on DROP TYPE, and calls out CASCADE', async () => {
  const plain = await run(dropType, 'DROP TYPE "public"."mood";');
  assert.equal(plain.length, 1);
  assert.equal(plain[0]!.severity, 'warn');
  assert.match(plain[0]!.message, /^Dropping type "mood" breaks still-deployed code/);
  assert.doesNotMatch(plain[0]!.message, /CASCADE/);
  assert.match(plain[0]!.suggestion, /after every column that uses it is gone/);
  assert.match(plain[0]!.docsUrl, /#drop-type$/);

  const cascade = await run(dropType, 'DROP TYPE IF EXISTS "auth"."a", "b" CASCADE;');
  assert.equal(cascade.length, 2);
  assert.match(cascade[0]!.message, /type "auth\.a".*CASCADE also drops every column/);
  assert.match(cascade[1]!.message, /type "b"/);
});

test('drop-type recognises drizzle-kit\'s enum rebuild (drop, then re-create the same name)', async () => {
  const sql =
    'ALTER TABLE "users" ALTER COLUMN "st" SET DATA TYPE text;--> statement-breakpoint\n' +
    'DROP TYPE "public"."status";--> statement-breakpoint\n' +
    `CREATE TYPE "public"."status" AS ENUM('active', 'banned');`;
  const findings = await run(dropType, sql);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.line, 2);
  assert.match(findings[0]!.message, /Dropping and re-creating type "status" \(drizzle-kit's enum rebuild/);
  assert.match(findings[0]!.suggestion, /Stop writing the removed value/);
});

test('drop-type exempts a type created earlier in the same migration', async () => {
  const sql = `CREATE TYPE "tmp" AS ENUM('a');--> statement-breakpoint\nDROP TYPE "tmp";`;
  assert.equal((await run(dropType, sql)).length, 0);
  const composite = 'CREATE TYPE "pair" AS (a int, b int);--> statement-breakpoint\nDROP TYPE "pair";';
  assert.equal((await run(dropType, composite)).length, 0);
});

test('drop-type ignores DROP INDEX and DROP DOMAIN', async () => {
  assert.equal((await run(dropType, 'DROP INDEX "i";')).length, 0);
  assert.equal((await run(dropType, 'DROP DOMAIN "d";')).length, 0);
});

// ---------- rename-type ----------

test('rename-type warns on ALTER TYPE ... RENAME TO', async () => {
  const findings = await run(renameType, 'ALTER TYPE "public"."status" RENAME TO "state";');
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.severity, 'warn');
  assert.match(findings[0]!.message, /Renaming type "status" to "state" breaks still-deployed SQL that names the old type/);
  assert.match(findings[0]!.message, /AWS Data API driver/);
  assert.match(findings[0]!.suggestion, /^If no raw SQL, function, view or trigger names the old type, suppress/);
  assert.match(findings[0]!.docsUrl, /#rename-type$/);
});

test('rename-type warns on ALTER TYPE ... SET SCHEMA', async () => {
  const findings = await run(renameType, 'ALTER TYPE "status" SET SCHEMA "billing";');
  assert.equal(findings.length, 1);
  assert.match(findings[0]!.message, /Renaming type "status" to "billing\.status"/);
});

test('rename-type ignores renames of other objects and a type created earlier', async () => {
  assert.equal((await run(renameType, 'ALTER TABLE "a" RENAME TO "b";')).length, 0);
  assert.equal((await run(renameType, 'ALTER TABLE "a" SET SCHEMA "s";')).length, 0);
  assert.equal((await run(renameType, `ALTER TYPE "status" RENAME VALUE 'a' TO 'b';`)).length, 0);
  const sql = `CREATE TYPE "tmp" AS ENUM('a');--> statement-breakpoint\nALTER TYPE "tmp" RENAME TO "tmp2";`;
  assert.equal((await run(renameType, sql)).length, 0);
});

// ---------- rename-enum-value ----------

test('rename-enum-value warns on RENAME VALUE, not on ADD VALUE', async () => {
  const findings = await run(renameEnumValue, `ALTER TYPE "auth"."status" RENAME VALUE 'gone' TO 'deleted';`);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.severity, 'warn');
  assert.match(findings[0]!.message, /Renaming value 'gone' to 'deleted' in enum "auth\.status"/);
  assert.match(findings[0]!.docsUrl, /#rename-enum-value$/);
  assert.equal((await run(renameEnumValue, `ALTER TYPE "status" ADD VALUE 'x';`)).length, 0);
  assert.equal((await run(renameEnumValue, 'ALTER TABLE "t" ADD COLUMN "c" int;')).length, 0);
});

test('rename-enum-value exempts an enum created earlier in the same migration', async () => {
  const sql = `CREATE TYPE "e" AS ENUM('a');--> statement-breakpoint\nALTER TYPE "e" RENAME VALUE 'a' TO 'b';`;
  assert.equal((await run(renameEnumValue, sql)).length, 0);
});

// ---------- update-without-where / delete-without-where ----------

test('update-without-where warns on a whole-table UPDATE and carries the table', async () => {
  const findings = await run(updateWithoutWhere, 'UPDATE "auth"."users" SET "active" = true;');
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.severity, 'warn');
  assert.equal(findings[0]!.table, 'auth.users');
  assert.match(findings[0]!.message, /UPDATE on "auth\.users" without a WHERE clause/);
  assert.match(findings[0]!.docsUrl, /#update-without-where$/);
});

test('update-without-where: UPDATE ... WHERE is not flagged, a WHERE only in a subquery is', async () => {
  assert.equal((await run(updateWithoutWhere, 'UPDATE "users" SET "x" = 1 WHERE "id" < 100;')).length, 0);
  const sub = await run(updateWithoutWhere, 'UPDATE "users" SET "x" = (SELECT 1 FROM "t" WHERE "t"."a" = 1);');
  assert.equal(sub.length, 1);
});

test('update-without-where exempts a new table and ignores DELETE', async () => {
  assert.equal((await run(updateWithoutWhere, 'UPDATE "users" SET "x" = 1;', { newTables: ['users'] })).length, 0);
  assert.equal((await run(updateWithoutWhere, 'DELETE FROM "users";')).length, 0);
});

test('delete-without-where warns on a whole-table DELETE, not with WHERE or on a new table', async () => {
  const findings = await run(deleteWithoutWhere, 'DELETE FROM "sessions";');
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.severity, 'warn');
  assert.match(findings[0]!.message, /DELETE on "sessions" without a WHERE clause removes every row/);
  assert.match(findings[0]!.docsUrl, /#delete-without-where$/);
  assert.equal((await run(deleteWithoutWhere, 'DELETE FROM "sessions" WHERE "expired";')).length, 0);
  assert.equal((await run(deleteWithoutWhere, 'DELETE FROM "sessions";', { newTables: ['sessions'] })).length, 0);
  assert.equal((await run(deleteWithoutWhere, 'UPDATE "sessions" SET "x" = 1;')).length, 0);
});

test('only update-without-where is size-sensitive among the new rules', () => {
  assert.equal(SIZE_SENSITIVE_RULES.has('update-without-where'), true);
  for (const id of ['delete-without-where', 'drop-index', 'drop-constraint', 'drop-type', 'rename-type', 'rename-enum-value'] as const) {
    assert.equal(SIZE_SENSITIVE_RULES.has(id), false, id);
  }
});

// ---------- defensive fallbacks for degenerate AST nodes ----------

function syntheticContext(kind: string, node: Record<string, unknown>): RuleContext {
  const migration: Migration = {
    id: 'm', index: 1, sqlPath: 'm.sql', sql: '', statements: [],
    snapshot: null, prevSnapshot: null, isFirst: false,
  };
  const set: MigrationSet = { format: 'v1', dialect: 'postgresql', dir: '/x', migrations: [migration], diagnostics: [] };
  return { set, migration, newTables: new Set(), diffOps: [], pgStatements: [{ kind, node, line: 1 }] };
}

test('new rules tolerate AST nodes missing optional fields', () => {
  assert.equal(dropIndex.check(syntheticContext('DropStmt', { removeType: 'OBJECT_INDEX' })).length, 0);
  assert.match(dropIndex.check(syntheticContext('DropStmt', { removeType: 'OBJECT_INDEX', objects: [{}] }))[0]!.message, /index ""/);
  assert.equal(dropType.check(syntheticContext('DropStmt', { removeType: 'OBJECT_TYPE' })).length, 0);
  assert.match(dropType.check(syntheticContext('DropStmt', { removeType: 'OBJECT_TYPE', objects: [{}] }))[0]!.message, /type ""/);
  assert.match(
    dropConstraint.check(syntheticContext('AlterTableStmt', { cmds: [{ AlterTableCmd: { subtype: 'AT_DropConstraint' } }] }))[0]!.message,
    /constraint "" from ""/,
  );
  assert.match(renameType.check(syntheticContext('RenameStmt', { renameType: 'OBJECT_TYPE' }))[0]!.message, /type "" to ""/);
  assert.match(renameType.check(syntheticContext('AlterObjectSchemaStmt', { objectType: 'OBJECT_TYPE' }))[0]!.message, /type "" to "\."/);
  assert.match(updateWithoutWhere.check(syntheticContext('UpdateStmt', {}))[0]!.message, /UPDATE on ""/);
});


// ---------- drop-type: how the previous schema used the type ----------

const MOOD_USED = snapshotWithColumns('users', { id: 'serial', mood: 'mood' });
const MOOD_GONE = snapshotWithColumns('users', { id: 'serial' });
const MOOD_ARRAY = snapshotWithColumns('users', { id: 'serial', moods: 'mood[]' });

test('drop-type is quiet when the columns that used the type are gone, since their own rules report them', async () => {
  const sql = 'DROP TYPE "mood";';
  assert.equal((await run(dropType, sql, { prevSnapshot: MOOD_USED, snapshot: MOOD_GONE })).length, 0);
  assert.equal((await run(dropType, sql, { prevSnapshot: MOOD_ARRAY, snapshot: MOOD_GONE })).length, 0, 'an array column uses the type too');
  assert.equal((await run(dropType, 'DROP TYPE "public"."mood";', { prevSnapshot: MOOD_USED, snapshot: MOOD_GONE })).length, 0);
  assert.equal((await run(dropType, 'DROP TYPE "billing"."mood";', { prevSnapshot: MOOD_USED, snapshot: MOOD_GONE })).length, 0, 'a snapshot names the type without its schema');
});

test('drop-type says so when no column used the type, and suggests a reasoned suppression', async () => {
  const findings = await run(dropType, 'DROP TYPE "mood";', { prevSnapshot: MOOD_GONE, snapshot: MOOD_GONE });
  assert.equal(findings.length, 1);
  assert.match(findings[0]!.message, /Dropping type "mood", which no column used\. Only SQL that names the type can break/);
  assert.match(findings[0]!.suggestion, /^If no raw SQL, function, view or trigger names the type any more, suppress/);
});

test('drop-type keeps the general finding when a column still uses the type or there is no snapshot pair', async () => {
  for (const options of [{ prevSnapshot: MOOD_USED, snapshot: MOOD_USED }, { prevSnapshot: MOOD_USED }, {}]) {
    const findings = await run(dropType, 'DROP TYPE "mood";', options);
    assert.equal(findings.length, 1);
    assert.match(findings[0]!.message, /^Dropping type "mood" breaks still-deployed code or SQL that still references it\.$/);
  }
});

test('drop-type always reports CASCADE and the enum rebuild, whatever the snapshots say', async () => {
  const gone = { prevSnapshot: MOOD_USED, snapshot: MOOD_GONE };
  const cascade = await run(dropType, 'DROP TYPE "mood" CASCADE;', gone);
  assert.equal(cascade.length, 1);
  assert.match(cascade[0]!.message, /with CASCADE also drops every column and object that uses it, with their data/);
  const rebuild = await run(dropType, `DROP TYPE "mood";--> statement-breakpoint\nCREATE TYPE "mood" AS ENUM('a');`, gone);
  assert.equal(rebuild.length, 1);
  assert.match(rebuild[0]!.message, /enum rebuild/);
});

// ---------- unbounded UPDATE/DELETE on mysql and sqlite ----------

for (const dialect of ['mysql', 'sqlite'] as const) {
  test(`update-without-where and delete-without-where read ${dialect} statement text`, () => {
    const sql = [
      'UPDATE `users` SET `active` = 1;',
      'UPDATE users SET active = 0 WHERE id = 3;',
      'DELETE FROM "logs";',
      "DELETE FROM logs WHERE note = 'x; WHERE';",
    ].join('--> statement-breakpoint\n');
    const ctx = textContext(dialect, sql);
    const updates = updateWithoutWhere.check(ctx);
    assert.deepEqual(updates.map((f) => [f.line, f.table]), [[1, 'users']]);
    assert.match(updates[0]!.message, dialect === 'sqlite' ? /holding the database's write lock/ : /holding a lock on each row/);
    assert.deepEqual(deleteWithoutWhere.check(ctx).map((f) => [f.line, f.table]), [[3, 'logs']]);
  });

  test(`unbounded DML on ${dialect} exempts a new table`, () => {
    const ctx = textContext(dialect, 'UPDATE users SET a = 1;--> statement-breakpoint\nDELETE FROM users;', { newTables: ['users'] });
    assert.equal(updateWithoutWhere.check(ctx).length + deleteWithoutWhere.check(ctx).length, 0);
  });
}

test('only a top-level WHERE bounds a text statement', () => {
  const flagged = (sql: string) => textDmlStatements({ text: sql, line: 1 }).map((dml) => dml.hasWhere);
  assert.deepEqual(flagged('UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)'), [false], 'a WHERE in a subquery does not count');
  assert.deepEqual(flagged("UPDATE t SET a = 'WHERE'"), [false], 'nor in a string');
  assert.deepEqual(flagged("UPDATE t SET a = 'it''s' -- WHERE\n"), [false], 'nor in a line comment');
  assert.deepEqual(flagged('UPDATE t SET a = 1 # WHERE'), [false], 'nor in a mysql hash comment');
  assert.deepEqual(flagged('UPDATE t SET a = 1 /* WHERE */'), [false], 'nor in a block comment');
  assert.deepEqual(flagged('UPDATE t SET `where` = 1'), [false], 'nor as a quoted identifier');
  assert.deepEqual(flagged("UPDATE t SET a = 'x\\' WHERE'"), [false], 'a backslash escapes a quote in a mysql string');
  assert.deepEqual(flagged('UPDATE t SET a = 1 WHERE b = 2'), [true]);
  assert.deepEqual(flagged("UPDATE t SET a = 'it''s' WHERE b = 2"), [true], 'a doubled quote does not end the string');
  assert.deepEqual(flagged('update t set a = 1 where b = 2'), [true], 'keywords are case-insensitive');
});

test('text DML reads the target through modifiers, schemas, quoting and CTEs', () => {
  const targets = (sql: string) => textDmlStatements({ text: sql, line: 1 }).map((dml) => [dml.kind, dml.table]);
  assert.deepEqual(targets('UPDATE LOW_PRIORITY IGNORE `app`.`users` SET a = 1'), [['UPDATE', 'app.users']]);
  assert.deepEqual(targets('UPDATE OR REPLACE [users] SET a = 1'), [['UPDATE', 'users']]);
  assert.deepEqual(targets('UPDATE "we""ird" SET a = 1'), [['UPDATE', parseTableRef('"we""ird"')]], 'a doubled quote stays inside the identifier');
  assert.deepEqual(targets('DELETE LOW_PRIORITY QUICK IGNORE FROM users'), [['DELETE', 'users']]);
  assert.deepEqual(targets('DELETE t1 FROM t1 JOIN t2 ON t1.id = t2.id'), [['DELETE', 't1']]);
  assert.deepEqual(targets('WITH old AS (SELECT id FROM users WHERE a = 1) DELETE FROM users'), [['DELETE', 'users']]);
  assert.deepEqual(targets('UPDATE (SELECT 1) SET a = 1'), [['UPDATE', null]], 'an unreadable target');
  assert.deepEqual(targets('SELECT 1'), []);
  assert.deepEqual(targets('WITH x AS (SELECT 1) SELECT * FROM x'), []);
  assert.deepEqual(targets(';;'), []);
});

test('several statements between two breakpoints are read one by one, each on its own line', () => {
  const found = textDmlStatements({ text: 'UPDATE a SET x = 1;\nUPDATE b SET y = 2 WHERE id = 1;\n\nDELETE FROM c', line: 10 });
  assert.deepEqual(found.map((dml) => [dml.kind, dml.table, dml.hasWhere, dml.line]), [
    ['UPDATE', 'a', false, 10],
    ['UPDATE', 'b', true, 11],
    ['DELETE', 'c', false, 13],
  ]);
});

test('an unreadable mysql target is still reported', () => {
  const findings = updateWithoutWhere.check(textContext('mysql', 'UPDATE (SELECT 1) SET a = 1;'));
  assert.equal(findings.length, 1);
  assert.match(findings[0]!.message, /UPDATE on "unknown target"/);
});

test('the tokenizer survives unterminated quotes, comments and brackets', () => {
  for (const text of ["UPDATE t SET a = 'open", 'UPDATE t SET a = 1 /* open', 'UPDATE [open', 'UPDATE "open', 'UPDATE t -- open', 'UPDATE t)) SET a = 1']) {
    assert.ok(Array.isArray(topLevelTokens(text)), text);
  }
  assert.deepEqual(topLevelTokens('a.b, c; ?').map((token) => token.kind), ['word', 'dot', 'word', 'comma', 'word', 'semicolon', 'other']);
});
