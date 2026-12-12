import { tableIdentity } from '../../identifiers';
import type {
  AlterTableCmd,
  AlterTableStmt,
  CompositeTypeStmt,
  Constraint,
  CreateEnumStmt,
  RangeVar,
  StringNode,
} from '../../pg/nodes';
import type { Finding, RuleContext, RuleId, Severity } from '../../types';
import { docsUrlFor } from '../docs-url';

export function pgTableIdentity(relation: RangeVar | undefined): string {
  return tableIdentity(relation?.schemaname ?? null, relation?.relname ?? '');
}

/** Normalized identity of a `[schema?, name]` list of string nodes (enum and
 * type names, DROP INDEX targets) — `public` is dropped, like tables. */
export function qualifiedNameIdentity(segments: readonly StringNode[] | undefined): string {
  const names = (segments ?? [])
    .map((segment) => segment.String?.sval)
    .filter((value): value is string => value !== undefined);
  const name = names.at(-1) ?? '';
  const schema = names.length >= 2 ? (names.at(-2) as string) : null;
  return tableIdentity(schema, name);
}

/** Builds a finding on the current statement's line. Defaults to `error` (the
 * lock/rewrite rules); pass `severity: 'warn'` for advisory rules. `table` is
 * the affected table's identity, so size-exemption can match it to a live size. */
export function pgFinding(
  ctx: RuleContext,
  id: RuleId,
  line: number,
  message: string,
  suggestion: string,
  opts: { severity?: Severity; table?: string } = {},
): Finding {
  return {
    rule: id,
    severity: opts.severity ?? 'error',
    message,
    suggestion,
    file: ctx.migration.sqlPath,
    line,
    migration: ctx.migration.id,
    suppressed: false,
    table: opts.table,
    docsUrl: docsUrlFor(id),
  };
}

export interface AlterCmdContext {
  line: number;
  /** normalized identity of the altered table */
  table: string;
  cmd: AlterTableCmd;
}

/** Flattens every `ALTER TABLE` command across the migration's statements,
 * carrying the table identity and source line. The new-table exemption is a
 * caller concern — check `ctx.newTables.has(table)`. */
export function* alterTableCommands(ctx: RuleContext): Generator<AlterCmdContext> {
  for (const statement of ctx.pgStatements) {
    if (statement.kind !== 'AlterTableStmt') {
      continue;
    }
    const alter = statement.node as unknown as AlterTableStmt;
    const table = pgTableIdentity(alter.relation);
    for (const wrap of alter.cmds ?? []) {
      if (wrap.AlterTableCmd) {
        yield { line: statement.line, table, cmd: wrap.AlterTableCmd };
      }
    }
  }
}

export interface ConstraintContext {
  line: number;
  table: string;
  constraint: Constraint;
}

/** Only `ADD CONSTRAINT` commands (subtype AT_AddConstraint). AT_ValidateConstraint
 * is deliberately excluded, so the safe second step of a NOT VALID sequence
 * never flags. */
export function* addConstraintCommands(ctx: RuleContext): Generator<ConstraintContext> {
  for (const { line, table, cmd } of alterTableCommands(ctx)) {
    if (cmd.subtype === 'AT_AddConstraint' && cmd.def?.Constraint) {
      yield { line, table, constraint: cmd.def.Constraint };
    }
  }
}

/** Types (enums, composites) created by this migration, by identity, mapped to
 * the index of the creating statement — so a later DROP or RENAME of a type
 * that nobody can be using yet stays exempt, like a new table. */
export function typesCreatedIn(ctx: RuleContext): Map<string, number> {
  const created = new Map<string, number>();
  for (const [index, statement] of ctx.pgStatements.entries()) {
    if (statement.kind === 'CreateEnumStmt') {
      created.set(qualifiedNameIdentity((statement.node as CreateEnumStmt).typeName), index);
    } else if (statement.kind === 'CompositeTypeStmt') {
      created.set(pgTableIdentity((statement.node as CompositeTypeStmt).typevar), index);
    }
  }
  return created;
}

/** True when `type` was created by a statement before `statementIndex`. */
export function createdEarlier(created: Map<string, number>, type: string, statementIndex: number): boolean {
  const at = created.get(type);
  return at !== undefined && at < statementIndex;
}
