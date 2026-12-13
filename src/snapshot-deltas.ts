import { isDeepStrictEqual } from 'node:util';
import { tableIdentity } from './identifiers';
import { ZERO_SNAPSHOT_ID } from './snapshot';
import type { ColumnRenamePair, RenameHints, RenamePair } from './types';

/**
 * drizzle-kit 1.0.0-rc.5 (Postgres snapshot format 9) and rc.6+ (format 10)
 * write the first migration's snapshot as `type: "base"` (a full `ddl` entity
 * list) and every later one as `type: "diff"`: no `ddl`, only `deltas` against
 * its parents. This module rebuilds a diff snapshot's entity list the way kit
 * does (`reconstruct` / `applyDeltas` in kit's `src/dialects/postgres/reconstruct.ts`,
 * row updates and rename relocation in `src/dialects/dialect.ts`):
 *
 * - start from the first parent's state (`prevIds[0]`), recursively down to a
 *   snapshot that carries `ddl`;
 * - for a merge (several parents), first apply the deltas of every diff
 *   snapshot reachable from the other parents but not from the first one;
 * - then apply the snapshot's own deltas in order: `create` adds `row`,
 *   `drop` removes `key`, `alter` and `rename` merge `set` into the row at
 *   `key`. A key is `"<entityType>\u0000<JSON array of identity fields>"`.
 *   A rename that changes a row's identity moves the rows that point at it
 *   (a table rename moves its columns and foreign keys).
 *
 * Only the entity types the structural layer reads are kept: schemas, tables,
 * enums (a column's `type` names its enum), columns and foreign keys. Deltas
 * on every other entity type cannot change those and are skipped.
 */

type Row = Record<string, unknown>;
/** Qualified key → row. Rows are never mutated in place, so a parent's state
 * can be shared by copying the map. */
type EntityState = Map<string, Row>;

export type ReconstructionFailureCode = 'snapshot-chain-broken' | 'unknown-snapshot-version';

export type Reconstruction =
  | { ok: true; ddl: Row[]; renames: RenameHints }
  | { ok: false; code: ReconstructionFailureCode; reason: string };

type Failure = Extract<Reconstruction, { ok: false }>;

const IDENTITY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  schemas: ['name'],
  tables: ['schema', 'name'],
  enums: ['schema', 'name'],
  columns: ['schema', 'table', 'name'],
  fks: ['schema', 'table', 'name'],
};

/** A dependent row points at a target row through `fields`
 * (`[targetField, dependentField]`) and, for list edges, through one element
 * of the dependent's `list` array matching the target's `name`. */
interface Edge {
  dependent: string;
  target: string;
  fields: readonly (readonly [string, string])[];
  list?: string;
  when?: (row: Row) => boolean;
}

/** kit's Postgres ddl edges, restricted to the kept entity types. */
const EDGES: readonly Edge[] = [
  { dependent: 'tables', target: 'schemas', fields: [['name', 'schema']] },
  { dependent: 'enums', target: 'schemas', fields: [['name', 'schema']] },
  { dependent: 'columns', target: 'tables', fields: [['schema', 'schema'], ['name', 'table']] },
  {
    dependent: 'columns',
    target: 'enums',
    fields: [['schema', 'typeSchema'], ['name', 'type']],
    when: (row) => Boolean(row.typeSchema) && row.typeSchema !== 'pg_catalog',
  },
  { dependent: 'fks', target: 'tables', fields: [['schema', 'schema'], ['name', 'table']] },
  { dependent: 'fks', target: 'columns', fields: [['schema', 'schema'], ['table', 'table']], list: 'columns' },
  { dependent: 'fks', target: 'tables', fields: [['schema', 'schemaTo'], ['name', 'tableTo']] },
  { dependent: 'fks', target: 'columns', fields: [['schema', 'schemaTo'], ['table', 'tableTo']], list: 'columnsTo' },
];

function isRecord(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isKept(row: Row): boolean {
  return typeof row.entityType === 'string' && Object.hasOwn(IDENTITY_FIELDS, row.entityType);
}

function keyOf(row: Row): string {
  const type = row.entityType as string;
  const fields = IDENTITY_FIELDS[type] as readonly string[];
  return `${type}\u0000${JSON.stringify(fields.map((field) => row[field] ?? null))}`;
}

function entityTypeOfKey(key: string): string {
  return key.slice(0, key.indexOf('\u0000'));
}

function failure(code: ReconstructionFailureCode, reason: string): Failure {
  return { ok: false, code, reason };
}

// ---------- single-delta application ----------

/** The patch that moves `row` from `from` to `to` along `edge`, or null when
 * the row does not point at `from`. */
function relocation(row: Row, edge: Edge, from: Row, to: Row): Row | null {
  if (edge.when && !edge.when(row)) {
    return null;
  }
  if (!edge.fields.every(([target, source]) => isDeepStrictEqual(row[source], from[target]))) {
    return null;
  }
  const patch: Row = {};
  for (const [target, source] of edge.fields) {
    patch[source] = to[target];
  }
  if (edge.list === undefined) {
    return patch;
  }
  const elements = row[edge.list];
  if (!Array.isArray(elements) || !elements.includes(from.name)) {
    return null;
  }
  patch[edge.list] = elements.map((element: unknown) => (element === from.name ? to.name : element));
  return patch;
}

interface Move {
  from: Row;
  to: Row;
}

/** Applies `edge` for one moved row; returns the dependents whose own key
 * changed, which move their dependents in turn. */
function relocateAlong(state: EntityState, moved: Map<string, Row>, edge: Edge, move: Move): Move[] {
  const rekeyed: Move[] = [];
  for (const [key, original] of state) {
    const current = moved.get(key) ?? original;
    const patch = current.entityType === edge.dependent ? relocation(current, edge, move.from, move.to) : null;
    if (patch) {
      const next = { ...current, ...patch };
      moved.set(key, next);
      if (keyOf(next) !== keyOf(current)) {
        rekeyed.push({ from: current, to: next });
      }
    }
  }
  return rekeyed;
}

/** Moves every row that points at a re-keyed row, transitively (a schema
 * rename moves its tables, which move their columns). `moved` maps each
 * original key to the row's new version. */
function relocateDependents(state: EntityState, moved: Map<string, Row>, seed: Move): void {
  const queue: Move[] = [seed];
  const visited = new Set([keyOf(seed.from)]);
  for (let index = 0; index < queue.length; index++) {
    const move = queue[index] as Move;
    for (const edge of EDGES.filter((candidate) => candidate.target === move.from.entityType)) {
      for (const next of relocateAlong(state, moved, edge, move)) {
        const fromKey = keyOf(next.from);
        if (!visited.has(fromKey)) {
          visited.add(fromKey);
          queue.push(next);
        }
      }
    }
  }
}

/** Rewrites `state` with the moved rows, keeping every row's position. Two
 * rows ending on one key is the collision kit rejects. */
function commitMoves(state: EntityState, moved: Map<string, Row>): string | null {
  const entries: [string, Row][] = [];
  const seen = new Set<string>();
  for (const [key, original] of state) {
    const row = moved.get(key) ?? original;
    const nextKey = keyOf(row);
    if (seen.has(nextKey)) {
      return `a rename gives two ${entityTypeOfKey(nextKey)} entities the key ${nextKey.slice(nextKey.indexOf('\u0000') + 1)}`;
    }
    seen.add(nextKey);
    entries.push([nextKey, row]);
  }
  state.clear();
  for (const [key, row] of entries) {
    state.set(key, row);
  }
  return null;
}

/** `alter` / `rename`: merge `set` into the row at `key`. A missing row is a
 * no-op, as in kit (a merge may alter what the other branch dropped). */
function applyUpdate(state: EntityState, key: string, set: Row): string | null {
  const row = state.get(key);
  if (!row) {
    return null;
  }
  const next = { ...row, ...set };
  const moved = new Map([[key, next]]);
  if (keyOf(next) !== key) {
    relocateDependents(state, moved, { from: row, to: next });
  }
  return commitMoves(state, moved);
}

/** `create`: an identical row already present is fine (both branches of a
 * merge created it); a different row under the same key is a collision. */
function applyCreate(state: EntityState, row: Row): string | null {
  const key = keyOf(row);
  const stored = state.get(key);
  if (!stored) {
    state.set(key, row);
    return null;
  }
  if (Object.keys(stored).every((field) => isDeepStrictEqual(stored[field], row[field] ?? null))) {
    return null;
  }
  return `a create delta adds ${key.replace('\u0000', ' ')}, which already exists with other values`;
}

type ParsedDelta =
  | { op: 'create'; row: Row }
  | { op: 'drop'; key: string }
  | { op: 'alter' | 'rename'; key: string; set: Row };

function parseKeyedDelta(delta: Row): ParsedDelta | null {
  if (typeof delta.key !== 'string' || !delta.key.includes('\u0000')) {
    return null;
  }
  if (delta.op === 'drop') {
    return { op: 'drop', key: delta.key };
  }
  if ((delta.op === 'alter' || delta.op === 'rename') && isRecord(delta.set)) {
    return { op: delta.op, key: delta.key, set: delta.set };
  }
  return null;
}

function parseDelta(delta: unknown): ParsedDelta | null {
  if (!isRecord(delta)) {
    return null;
  }
  if (delta.op === 'create') {
    return isRecord(delta.row) && typeof delta.row.entityType === 'string' ? { op: 'create', row: delta.row } : null;
  }
  return parseKeyedDelta(delta);
}

function isKeptDelta(delta: ParsedDelta): boolean {
  const type = delta.op === 'create' ? (delta.row.entityType as string) : entityTypeOfKey(delta.key);
  return Object.hasOwn(IDENTITY_FIELDS, type);
}

/** Rename hint for a `rename` delta, read off the row before it moves. */
function collectRename(state: EntityState, delta: ParsedDelta, renames: RenameHints): void {
  if (delta.op !== 'rename') {
    return;
  }
  const row = state.get(delta.key);
  if (!row) {
    return;
  }
  const next = { ...row, ...delta.set };
  if (row.entityType === 'tables') {
    const pair: RenamePair = {
      from: tableIdentity(row.schema as string, row.name as string),
      to: tableIdentity(next.schema as string, next.name as string),
    };
    renames.tables.push(pair);
  } else if (row.entityType === 'columns') {
    const pair: ColumnRenamePair = {
      table: tableIdentity(row.schema as string, row.table as string),
      from: row.name as string,
      to: next.name as string,
    };
    renames.columns.push(pair);
  }
}

function applyDelta(state: EntityState, delta: ParsedDelta): string | null {
  if (delta.op === 'create') {
    return applyCreate(state, delta.row);
  }
  if (delta.op === 'drop') {
    state.delete(delta.key);
    return null;
  }
  return applyUpdate(state, delta.key, delta.set);
}

/** Applies a snapshot's `deltas` to `state`; returns a failure or null. */
function applyDeltas(state: EntityState, deltas: readonly unknown[], renames: RenameHints | null): Failure | null {
  for (const [index, raw] of deltas.entries()) {
    const delta = parseDelta(raw);
    if (!delta) {
      return failure('unknown-snapshot-version', `delta #${index} has an unrecognized op or shape`);
    }
    if (isKeptDelta(delta)) {
      if (renames) {
        collectRename(state, delta, renames);
      }
      const collision = applyDelta(state, delta);
      if (collision) {
        return failure('snapshot-chain-broken', `delta #${index} cannot be applied: ${collision}`);
      }
    }
  }
  return null;
}

// ---------- history ----------

interface DiffSnapshot {
  id: string;
  prevIds: string[];
  deltas: readonly unknown[];
}

function stateFromDdl(ddl: readonly unknown[]): EntityState {
  const state: EntityState = new Map();
  for (const row of ddl) {
    if (isRecord(row) && isKept(row)) {
      state.set(keyOf(row), row);
    }
  }
  return state;
}

function realIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'string')) {
    return null;
  }
  return value.filter((id: string) => id !== ZERO_SNAPSHOT_ID);
}

/** A kit diff snapshot: `type: "diff"`, a string `id`, string `prevIds`. */
export function isV1DiffSnapshot(raw: unknown): boolean {
  return isRecord(raw) && raw.type === 'diff' && typeof raw.id === 'string';
}

/**
 * Builds a reconstructor over every snapshot of one migrations directory
 * (`rawById` in folder order, as parsed JSON). Results are memoized, so each
 * snapshot's deltas are applied once per directory.
 */
export function createV1Reconstructor(rawById: ReadonlyMap<string, unknown>): (id: string) => Reconstruction {
  const states = new Map<string, EntityState | Failure>();
  const inProgress = new Set<string>();

  const lookup = (id: string): Row | undefined => {
    const raw = rawById.get(id);
    return isRecord(raw) ? raw : undefined;
  };
  const missing = (id: string): Failure =>
    failure('snapshot-chain-broken', `snapshot ${id} is not in this directory or is unreadable`);

  const asDiff = (raw: Row): DiffSnapshot | Failure => {
    const prevIds = realIds(raw.prevIds);
    if (!Array.isArray(raw.deltas) || prevIds === null) {
      return failure('unknown-snapshot-version', `snapshot ${String(raw.id)} is a diff without a deltas or prevIds list`);
    }
    if (prevIds.length === 0) {
      return failure('snapshot-chain-broken', `snapshot ${String(raw.id)} is a diff with no parent, so its history never reaches a base snapshot`);
    }
    return { id: raw.id as string, prevIds, deltas: raw.deltas };
  };

  /** Every snapshot id reachable from `ids` through any parent, minus `known`. */
  const historyOf = (ids: readonly string[], known: ReadonlySet<string>): Set<string> | Failure => {
    const found = new Set<string>();
    const stack = [...ids];
    while (stack.length > 0) {
      const id = stack.pop() as string;
      if (!found.has(id) && !known.has(id)) {
        const raw = lookup(id);
        if (!raw) {
          return missing(id);
        }
        found.add(id);
        stack.push(...(realIds(raw.prevIds) ?? []));
      }
    }
    return found;
  };

  /** kit's `applyOtherParents`: the diffs only the other parents saw, in
   * folder order. */
  const applyOtherParents = (state: EntityState, prevIds: readonly string[]): Failure | null => {
    const [first, ...others] = prevIds;
    const known = historyOf([first as string], new Set());
    const rest = known instanceof Set ? historyOf(others, known) : known;
    if (!(rest instanceof Set)) {
      return rest;
    }
    for (const [id, raw] of rawById) {
      if (rest.has(id) && isV1DiffSnapshot(raw)) {
        const diff = asDiff(raw as Row);
        const failed = 'ok' in diff ? diff : applyDeltas(state, diff.deltas, null);
        if (failed) {
          return failed;
        }
      }
    }
    return null;
  };

  const diffState = (diff: DiffSnapshot, renames: RenameHints | null): EntityState | Failure => {
    const parent = stateOf(diff.prevIds[0] as string);
    if (!(parent instanceof Map)) {
      return failure(parent.code, `parent ${diff.prevIds[0]} cannot be reconstructed (${parent.reason})`);
    }
    const state = new Map(parent);
    const merged = diff.prevIds.length > 1 ? applyOtherParents(state, diff.prevIds) : null;
    return merged ?? applyDeltas(state, diff.deltas, renames) ?? state;
  };

  const compute = (id: string, renames: RenameHints | null): EntityState | Failure => {
    const raw = lookup(id);
    if (!raw) {
      return missing(id);
    }
    if (!isV1DiffSnapshot(raw)) {
      return Array.isArray(raw.ddl)
        ? stateFromDdl(raw.ddl)
        : failure('unknown-snapshot-version', `snapshot ${id} has neither a ddl list nor deltas`);
    }
    const diff = asDiff(raw);
    return 'ok' in diff ? diff : diffState(diff, renames);
  };

  function stateOf(id: string): EntityState | Failure {
    const memo = states.get(id);
    if (memo) {
      return memo;
    }
    if (inProgress.has(id)) {
      return failure('snapshot-chain-broken', `snapshot ${id} is its own ancestor`);
    }
    inProgress.add(id);
    const result = compute(id, null);
    inProgress.delete(id);
    states.set(id, result);
    return result;
  }

  return (id: string): Reconstruction => {
    const renames: RenameHints = { tables: [], columns: [] };
    // Recompute the requested snapshot itself so its own rename deltas are
    // collected; its parents come from the memo.
    inProgress.add(id);
    const result = compute(id, renames);
    inProgress.delete(id);
    if (!(result instanceof Map)) {
      return result;
    }
    states.set(id, result);
    return { ok: true, ddl: [...result.values()], renames };
  };
}
