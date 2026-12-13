import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createV1Reconstructor, isV1DiffSnapshot, type Reconstruction } from '../../src/snapshot-deltas';

// Shapes copied from snapshots drizzle-kit 1.0.0-rc.6 generated (format 10):
// a `type: "base"` snapshot carries the full `ddl`; a `type: "diff"` one only
// `deltas`, keyed by "<entityType>\u0000<JSON identity>".

const ZERO = '00000000-0000-0000-0000-000000000000';

type Row = Record<string, unknown>;

const schema = (name: string): Row => ({ name, entityType: 'schemas' });
const table = (name: string, schemaName = 'public'): Row => ({
  isRlsEnabled: false,
  name,
  entityType: 'tables',
  schema: schemaName,
});
const column = (tableName: string, name: string, extra: Row = {}, schemaName = 'public'): Row => ({
  type: 'text',
  typeSchema: null,
  notNull: false,
  dimensions: 0,
  default: null,
  generated: null,
  identity: null,
  name,
  entityType: 'columns',
  schema: schemaName,
  table: tableName,
  ...extra,
});
const fk = (tableName: string, name: string, tableTo: string, columns: string[], columnsTo: string[]): Row => ({
  nameExplicit: false,
  columns,
  schemaTo: 'public',
  tableTo,
  columnsTo,
  onUpdate: 'NO ACTION',
  onDelete: 'CASCADE',
  name,
  entityType: 'fks',
  schema: 'public',
  table: tableName,
});
const enumRow = (name: string, values: string[]): Row => ({ name, values, entityType: 'enums', schema: 'public' });
const index = (tableName: string, name: string): Row => ({
  name,
  table: tableName,
  columns: [{ value: 'id', isExpression: false }],
  isUnique: false,
  entityType: 'indexes',
  schema: 'public',
});

const key = (entityType: string, ...parts: string[]): string => `${entityType}\u0000${JSON.stringify(parts)}`;

const base = (id: string, ddl: unknown[]): Row => ({
  type: 'base',
  version: '10',
  dialect: 'postgres',
  id,
  prevIds: [ZERO],
  footprints: [],
  ddl,
});
const diff = (id: string, prevIds: string[], deltas: unknown[]): Row => ({
  type: 'diff',
  version: '10',
  dialect: 'postgres',
  id,
  prevIds,
  footprints: [],
  deltas,
});

function reconstructorOf(...snapshots: Row[]): (id: string) => Reconstruction {
  return createV1Reconstructor(new Map(snapshots.map((s) => [s.id as string, s])));
}

function ok(result: Reconstruction): Extract<Reconstruction, { ok: true }> {
  assert.ok(result.ok, `expected a reconstruction, got ${JSON.stringify(result)}`);
  return result;
}

function fail(result: Reconstruction): Extract<Reconstruction, { ok: false }> {
  assert.ok(!result.ok, 'expected a failure');
  return result;
}

/** `type schema.table.name` for every rebuilt row, in state order. */
function names(result: Reconstruction): string[] {
  return ok(result).ddl.map((row) => [row.entityType, [row.schema, row.table, row.name].filter(Boolean).join('.')].join(' '));
}

const users = [table('users'), column('users', 'id', { notNull: true }), column('users', 'email')];

test('isV1DiffSnapshot needs type "diff" and a string id', () => {
  assert.equal(isV1DiffSnapshot(diff('d', ['b'], [])), true);
  assert.equal(isV1DiffSnapshot(base('b', [])), false);
  assert.equal(isV1DiffSnapshot({ type: 'diff' }), false);
  assert.equal(isV1DiffSnapshot(null), false);
});

test('a base snapshot rebuilds to its own ddl, minus the entity types never read', () => {
  const result = reconstructorOf(base('b', [...users, index('users', 'users_idx'), 'garbage', { entityType: 7 }]))('b');
  assert.deepEqual(names(result), ['tables public.users', 'columns public.users.id', 'columns public.users.email']);
  assert.deepEqual(ok(result).renames, { tables: [], columns: [] });
});

test('create / drop / alter deltas apply in order on top of the parent', () => {
  const result = reconstructorOf(
    base('b', users),
    diff('d', ['b'], [
      { op: 'create', row: column('users', 'note') },
      { op: 'drop', key: key('columns', 'public', 'users', 'email') },
      { op: 'alter', key: key('columns', 'public', 'users', 'note'), set: { notNull: true, type: 'varchar' } },
    ]),
  )('d');
  assert.deepEqual(names(result), ['tables public.users', 'columns public.users.id', 'columns public.users.note']);
  const note = ok(result).ddl[2]!;
  assert.equal(note.notNull, true);
  assert.equal(note.type, 'varchar');
  // only `rename` deltas are rename hints; an alter never is
  assert.deepEqual(ok(result).renames, { tables: [], columns: [] });
});

test('a chain of diffs applies each snapshot once, oldest first', () => {
  const reconstruct = reconstructorOf(
    base('b', users),
    diff('d1', ['b'], [{ op: 'create', row: table('posts') }]),
    diff('d2', ['d1'], [{ op: 'drop', key: key('tables', 'public', 'posts') }]),
  );
  assert.deepEqual(names(reconstruct('d2')), names(reconstruct('b')));
  assert.ok(names(reconstruct('d1')).includes('tables public.posts'));
  // a second request is served from the memo, unchanged
  assert.deepEqual(names(reconstruct('d2')), names(reconstruct('b')));
});

test('a drop or alter of an absent row is a no-op, as in kit', () => {
  const result = reconstructorOf(
    base('b', users),
    diff('d', ['b'], [
      { op: 'drop', key: key('columns', 'public', 'users', 'ghost') },
      { op: 'alter', key: key('columns', 'public', 'users', 'ghost'), set: { notNull: true } },
      { op: 'rename', key: key('tables', 'public', 'ghost'), set: { name: 'ghost2' } },
    ]),
  )('d');
  assert.deepEqual(names(result), ['tables public.users', 'columns public.users.id', 'columns public.users.email']);
  assert.deepEqual(ok(result).renames, { tables: [], columns: [] });
});

test('deltas on entity types that are never read are skipped, renames included', () => {
  const result = reconstructorOf(
    base('b', [...users, index('users', 'users_idx')]),
    diff('d', ['b'], [
      { op: 'create', row: index('users', 'users_email_idx') },
      { op: 'rename', key: key('indexes', 'public', 'users_idx'), set: { name: 'users_id_idx' } },
      { op: 'drop', key: key('pks', 'public', 'users', 'users_pkey') },
    ]),
  )('d');
  assert.deepEqual(names(result), ['tables public.users', 'columns public.users.id', 'columns public.users.email']);
});

test('v10 renames: the real rc.6 table + column rename moves columns and both ends of FKs', () => {
  // Deltas exactly as drizzle-kit rc.6 wrote them for
  // ALTER TABLE "users" RENAME TO "accounts"; ... RENAME COLUMN "full_name" TO "display_name";
  const result = reconstructorOf(
    base('b', [
      table('users'),
      column('users', 'id'),
      column('users', 'full_name'),
      column('users', 'manager_id'),
      table('posts'),
      column('posts', 'author_id'),
      fk('posts', 'posts_author_id_users_id_fkey', 'users', ['author_id'], ['id']),
      fk('users', 'users_manager_id_users_id_fkey', 'users', ['manager_id'], ['id']),
    ]),
    diff('d', ['b'], [
      { op: 'rename', key: key('tables', 'public', 'users'), set: { name: 'accounts' } },
      { op: 'rename', key: key('columns', 'public', 'accounts', 'full_name'), set: { name: 'display_name' } },
    ]),
  )('d');
  assert.deepEqual(names(result), [
    'tables public.accounts',
    'columns public.accounts.id',
    'columns public.accounts.display_name',
    'columns public.accounts.manager_id',
    'tables public.posts',
    'columns public.posts.author_id',
    'fks public.posts.posts_author_id_users_id_fkey',
    'fks public.accounts.users_manager_id_users_id_fkey',
  ]);
  const ddl = ok(result).ddl;
  assert.equal(ddl[6]!.tableTo, 'accounts');
  assert.equal(ddl[7]!.tableTo, 'accounts'); // self-reference: both ends moved
  assert.deepEqual(ok(result).renames, {
    tables: [{ from: 'users', to: 'accounts' }],
    columns: [{ table: 'accounts', from: 'full_name', to: 'display_name' }],
  });
});

test('a column rename moves the FK column lists that name it, on either end', () => {
  const result = reconstructorOf(
    base('b', [
      table('users'),
      column('users', 'id'),
      table('posts'),
      column('posts', 'author_id'),
      column('posts', 'other'),
      fk('posts', 'posts_author_fk', 'users', ['author_id', 'other'], ['id']),
      fk('posts', 'posts_other_fk', 'users', 'not-a-list' as unknown as string[], ['id']),
    ]),
    diff('d', ['b'], [
      { op: 'rename', key: key('columns', 'public', 'users', 'id'), set: { name: 'user_id' } },
      { op: 'rename', key: key('columns', 'public', 'posts', 'author_id'), set: { name: 'writer_id' } },
    ]),
  )('d');
  const [authorFk, otherFk] = ok(result).ddl.filter((row) => row.entityType === 'fks');
  assert.deepEqual(authorFk!.columns, ['writer_id', 'other']); // composite: only the renamed element moves
  assert.deepEqual(authorFk!.columnsTo, ['user_id']);
  assert.equal(otherFk!.columns, 'not-a-list');
  assert.deepEqual(otherFk!.columnsTo, ['user_id']);
});

test('a schema rename moves its tables and their columns, transitively, without a table hint', () => {
  const result = reconstructorOf(
    base('b', [schema('auth'), table('sessions', 'auth'), column('sessions', 'token', {}, 'auth'), ...users]),
    diff('d', ['b'], [{ op: 'rename', key: key('schemas', 'auth'), set: { name: 'identity' } }]),
  )('d');
  assert.deepEqual(names(result).slice(0, 3), [
    'schemas identity',
    'tables identity.sessions',
    'columns identity.sessions.token',
  ]);
  assert.deepEqual(ok(result).renames, { tables: [], columns: [] });
});

test('an enum rename moves the type of user-schema enum columns only', () => {
  const result = reconstructorOf(
    base('b', [
      enumRow('mood', ['ok']),
      table('users'),
      column('users', 'mood', { type: 'mood', typeSchema: 'public' }),
      column('users', 'builtin', { type: 'mood', typeSchema: 'pg_catalog' }),
      column('users', 'plain', { type: 'mood' }),
    ]),
    diff('d', ['b'], [{ op: 'rename', key: key('enums', 'public', 'mood'), set: { name: 'feeling' } }]),
  )('d');
  const types = ok(result).ddl.filter((row) => row.entityType === 'columns').map((row) => row.type);
  assert.deepEqual(types, ['feeling', 'mood', 'mood']);
});

test('a column typed by a pg_catalog type never follows a rename of a like-named type', () => {
  const result = reconstructorOf(
    base('b', [
      { ...enumRow('mood', ['ok']), schema: 'pg_catalog' },
      table('users'),
      column('users', 'builtin', { type: 'mood', typeSchema: 'pg_catalog' }),
    ]),
    diff('d', ['b'], [{ op: 'rename', key: key('enums', 'pg_catalog', 'mood'), set: { name: 'feeling' } }]),
  )('d');
  assert.equal(ok(result).ddl[2]!.type, 'mood');
});

test('rows without a schema field (non-pg shapes) still get a stable key', () => {
  const result = reconstructorOf(
    base('b', [{ entityType: 'tables', name: 'users' }]),
    diff('d', ['b'], [{ op: 'drop', key: 'tables\u0000[null,"users"]' }]),
  )('d');
  assert.deepEqual(ok(result).ddl, []);
});

test('an identical create of an existing row is accepted; a different one is a collision', () => {
  const same = reconstructorOf(base('b', users), diff('d', ['b'], [{ op: 'create', row: users[1] }]))('d');
  assert.equal(ok(same).ddl.length, 3);
  const other = fail(
    reconstructorOf(
      base('b', users),
      diff('d', ['b'], [{ op: 'create', row: column('users', 'id', { notNull: false }) }]),
    )('d'),
  );
  assert.equal(other.code, 'snapshot-chain-broken');
  assert.match(other.reason, /delta #0 .*already exists with other values/);
});

test('a rename onto a key another row holds is a collision', () => {
  const result = fail(
    reconstructorOf(
      base('b', [...users, table('accounts')]),
      diff('d', ['b'], [{ op: 'rename', key: key('tables', 'public', 'users'), set: { name: 'accounts' } }]),
    )('d'),
  );
  assert.equal(result.code, 'snapshot-chain-broken');
  assert.match(result.reason, /two tables entities the key \["public","accounts"\]/);
});

test('unknown ops and malformed deltas → unknown-snapshot-version, naming the delta', () => {
  const malformed: unknown[] = [
    { op: 'truncate', key: key('tables', 'public', 'users') },
    'not-a-delta',
    { op: 'create' },
    { op: 'create', row: { name: 'x' } },
    { op: 'drop', key: 'tables-without-separator' },
    { op: 'drop' },
    { op: 'alter', key: key('tables', 'public', 'users') },
    { op: 'rename', key: key('tables', 'public', 'users'), set: 'accounts' },
  ];
  for (const delta of malformed) {
    const result = fail(reconstructorOf(base('b', users), diff('d', ['b'], [{ op: 'drop', key: 'x\u0000[]' }, delta]))('d'));
    assert.equal(result.code, 'unknown-snapshot-version', JSON.stringify(delta));
    assert.match(result.reason, /delta #1 has an unrecognized op or shape/);
  }
});

test('a diff without a deltas or prevIds list → unknown-snapshot-version', () => {
  const noDeltas = { ...diff('d', ['b'], []), deltas: undefined };
  assert.equal(fail(reconstructorOf(base('b', users), noDeltas)('d')).code, 'unknown-snapshot-version');
  const badPrev = diff('d', ['b', 7 as unknown as string], []);
  assert.equal(fail(reconstructorOf(base('b', users), badPrev)('d')).code, 'unknown-snapshot-version');
});

test('a parent with neither ddl nor deltas → unknown-snapshot-version', () => {
  const result = fail(reconstructorOf({ id: 'b', prevIds: [ZERO] }, diff('d', ['b'], []))('d'));
  assert.equal(result.code, 'unknown-snapshot-version');
  assert.match(result.reason, /parent b cannot be reconstructed \(snapshot b has neither a ddl list nor deltas\)/);
});

test('a missing or unreadable parent → snapshot-chain-broken naming it', () => {
  const missing = fail(reconstructorOf(diff('d', ['GHOST'], []))('d'));
  assert.equal(missing.code, 'snapshot-chain-broken');
  assert.match(missing.reason, /parent GHOST cannot be reconstructed \(snapshot GHOST is not in this directory/);
  const unreadable = createV1Reconstructor(new Map<string, unknown>([['b', 'garbage'], ['d', diff('d', ['b'], [])]]));
  assert.equal(fail(unreadable('d')).code, 'snapshot-chain-broken');
  assert.equal(fail(unreadable('nope')).code, 'snapshot-chain-broken');
});

test('a failure propagates to every descendant', () => {
  const reconstruct = reconstructorOf(
    base('b', users),
    diff('d1', ['b'], [{ op: 'nope' }]),
    diff('d2', ['d1'], []),
  );
  assert.equal(fail(reconstruct('d1')).code, 'unknown-snapshot-version');
  const child = fail(reconstruct('d2'));
  assert.equal(child.code, 'unknown-snapshot-version');
  assert.match(child.reason, /parent d1 cannot be reconstructed \(delta #0/);
});

test('a diff whose only parent is the zero sentinel never reaches a base', () => {
  const result = fail(reconstructorOf(diff('d', [ZERO], []))('d'));
  assert.equal(result.code, 'snapshot-chain-broken');
  assert.match(result.reason, /no parent/);
});

test('a parent cycle is reported, not followed forever', () => {
  const result = fail(reconstructorOf(diff('x', ['y'], []), diff('y', ['x'], []))('x'));
  assert.equal(result.code, 'snapshot-chain-broken');
  assert.match(result.reason, /own ancestor/);
});

test('a merge starts from the first parent and replays what only the other branch did', () => {
  // b → a1 → a2 (adds a, then b2col on branch A); b → c1 (adds c); merge m [a2, c1]
  const reconstruct = reconstructorOf(
    base('b', users),
    diff('a1', ['b'], [{ op: 'create', row: column('users', 'a') }]),
    diff('c1', ['b'], [{ op: 'create', row: column('users', 'c') }]),
    diff('a2', ['a1'], [{ op: 'drop', key: key('columns', 'public', 'users', 'email') }]),
    diff('m', ['a2', 'c1'], [{ op: 'create', row: column('users', 'merged') }]),
  );
  assert.deepEqual(names(reconstruct('m')), [
    'tables public.users',
    'columns public.users.id',
    'columns public.users.a',
    'columns public.users.c',
    'columns public.users.merged',
  ]);
});

test('a merge never replays the history both parents share', () => {
  // the shared ancestor d0 creates `x` as text; branch A re-creates it as
  // integer. Replaying d0 on top of the merge's start would collide.
  const result = reconstructorOf(
    base('b', users),
    diff('d0', ['b'], [{ op: 'create', row: column('users', 'x', { type: 'text' }) }]),
    diff('a1', ['d0'], [{ op: 'drop', key: key('columns', 'public', 'users', 'x') }]),
    diff('a2', ['a1'], [{ op: 'create', row: column('users', 'x', { type: 'integer' }) }]),
    diff('c1', ['d0'], [{ op: 'create', row: column('users', 'c') }]),
    diff('m', ['a2', 'c1'], []),
  )('m');
  assert.deepEqual(
    ok(result).ddl.filter((row) => row.entityType === 'columns').map((row) => `${row.name as string}:${row.type as string}`),
    ['id:text', 'email:text', 'x:integer', 'c:text'],
  );
});

test('a merge where both branches made the same change applies it once', () => {
  const same = { op: 'create', row: column('users', 'shared') };
  const result = reconstructorOf(
    base('b', users),
    diff('a1', ['b'], [same]),
    diff('c1', ['b'], [same, { op: 'drop', key: key('columns', 'public', 'users', 'email') }]),
    diff('m', ['a1', 'c1'], []),
  )('m');
  assert.deepEqual(names(result), ['tables public.users', 'columns public.users.id', 'columns public.users.shared']);
});

test('a merge whose other branch conflicts with the first → snapshot-chain-broken', () => {
  const result = fail(
    reconstructorOf(
      base('b', users),
      diff('a1', ['b'], [{ op: 'create', row: column('users', 'x', { type: 'integer' }) }]),
      diff('c1', ['b'], [{ op: 'create', row: column('users', 'x', { type: 'text' }) }]),
      diff('m', ['a1', 'c1'], []),
    )('m'),
  );
  assert.equal(result.code, 'snapshot-chain-broken');
});

test('a merge whose other branch is missing or malformed fails clearly', () => {
  const missing = fail(reconstructorOf(base('b', users), diff('a1', ['b'], []), diff('m', ['a1', 'GHOST'], []))('m'));
  assert.equal(missing.code, 'snapshot-chain-broken');
  assert.match(missing.reason, /snapshot GHOST is not in this directory/);
  const malformed = fail(
    reconstructorOf(base('b', users), diff('a1', ['b'], []), { ...diff('c1', ['b'], []), deltas: 'x' }, diff('m', ['a1', 'c1'], []))('m'),
  );
  assert.equal(malformed.code, 'unknown-snapshot-version');
});

test('a merge first parent whose history has a gap past a full snapshot fails clearly', () => {
  // v8-era full snapshot `v` (ddl + prevIds) whose own parent is gone: its
  // state is self-contained, but the merge's history walk still needs it.
  const result = fail(
    reconstructorOf(
      { version: '8', dialect: 'postgres', id: 'v', prevIds: ['GHOST'], ddl: users, renames: [] },
      diff('c1', ['v'], []),
      diff('m', ['v', 'c1'], []),
    )('m'),
  );
  assert.equal(result.code, 'snapshot-chain-broken');
});

test('a merge of two independent roots skips the other root, which has no deltas', () => {
  const result = reconstructorOf(
    base('b1', users),
    { ...base('b2', [table('posts')]), prevIds: 'not-a-list' },
    diff('m', ['b1', 'b2'], []),
  )('m');
  assert.deepEqual(names(result), ['tables public.users', 'columns public.users.id', 'columns public.users.email']);
});

test('only the snapshot\'s own rename deltas become hints, not its parents\' or merged branches\'', () => {
  const rename = (from: string, to: string) => ({ op: 'rename', key: key('tables', 'public', from), set: { name: to } });
  const reconstruct = reconstructorOf(
    base('b', [table('t1'), table('t2'), table('t3')]),
    diff('a1', ['b'], [rename('t1', 'u1')]),
    diff('c1', ['b'], [rename('t2', 'u2')]),
    diff('m', ['a1', 'c1'], [rename('t3', 'u3')]),
  );
  assert.deepEqual(ok(reconstruct('m')).renames.tables, [{ from: 't3', to: 'u3' }]);
  assert.deepEqual(ok(reconstruct('a1')).renames.tables, [{ from: 't1', to: 'u1' }]);
});
