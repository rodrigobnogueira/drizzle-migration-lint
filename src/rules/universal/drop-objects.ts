import { parseTableRef, unquoteIdentifier } from '../../identifiers';
import type { DropStmt } from '../../pg/nodes';
import type { RuleContext, SqlStatement } from '../../types';
import { alterTableCommands, qualifiedNameIdentity } from '../pg/support';

/** Index and constraint drops, read from the Postgres AST on postgresql and
 * from drizzle-kit's generated statement shapes on mysql/sqlite:
 *
 *   DROP INDEX `i` ON `t`;                      (mysql)
 *   DROP INDEX [IF EXISTS] `i`;                 (sqlite)
 *   ALTER TABLE `t` DROP INDEX|KEY `i`;         (mysql, unique constraints)
 *   ALTER TABLE `t` DROP CONSTRAINT|FOREIGN KEY|CHECK `c`;
 *   ALTER TABLE `t` DROP PRIMARY KEY;           (mysql) */

export interface IndexDrop {
  line: number;
  name: string;
  /** null when the statement does not name the table (postgres, sqlite) */
  table: string | null;
  /** DROP INDEX CONCURRENTLY (postgres) */
  concurrent: boolean;
}

export interface ConstraintDrop {
  line: number;
  table: string;
  /** null for mysql's `DROP PRIMARY KEY`, which names no constraint */
  name: string | null;
}

const DROP_INDEX = /^DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?([^\s;]+)(?:\s+ON\s+([^\s;]+))?/i;
const ALTER_DROP_INDEX = /^ALTER\s+TABLE\s+([^\s;]+)\s+DROP\s+(?:INDEX|KEY)\s+([^\s;,]+)/i;
const ALTER_DROP_CONSTRAINT =
  /^ALTER\s+TABLE\s+([^\s;]+)\s+DROP\s+(?:(?:CONSTRAINT|FOREIGN\s+KEY|CHECK)\s+([^\s;,]+)|PRIMARY\s+KEY)/i;

function pgIndexDrops(ctx: RuleContext): IndexDrop[] {
  const drops: IndexDrop[] = [];
  for (const statement of ctx.pgStatements) {
    const node = statement.node as unknown as DropStmt;
    if (statement.kind !== 'DropStmt' || node.removeType !== 'OBJECT_INDEX') {
      continue;
    }
    for (const object of node.objects ?? []) {
      drops.push({
        line: statement.line,
        name: qualifiedNameIdentity(object.List?.items),
        table: null,
        concurrent: node.concurrent === true,
      });
    }
  }
  return drops;
}

function textIndexDrop(statement: SqlStatement): IndexDrop | null {
  const drop = DROP_INDEX.exec(statement.text);
  if (drop) {
    const on = drop[2];
    return {
      line: statement.line,
      name: parseTableRef(drop[1] as string),
      table: on === undefined ? null : parseTableRef(on),
      concurrent: false,
    };
  }
  const alter = ALTER_DROP_INDEX.exec(statement.text);
  if (alter) {
    return {
      line: statement.line,
      name: unquoteIdentifier(alter[2] as string),
      table: parseTableRef(alter[1] as string),
      concurrent: false,
    };
  }
  return null;
}

export function indexDrops(ctx: RuleContext): IndexDrop[] {
  if (ctx.set.dialect === 'postgresql') {
    return pgIndexDrops(ctx);
  }
  return ctx.migration.statements
    .map(textIndexDrop)
    .filter((drop): drop is IndexDrop => drop !== null);
}

function pgConstraintDrops(ctx: RuleContext): ConstraintDrop[] {
  const drops: ConstraintDrop[] = [];
  for (const { line, table, cmd } of alterTableCommands(ctx)) {
    if (cmd.subtype === 'AT_DropConstraint') {
      drops.push({ line, table, name: cmd.name ?? '' });
    }
  }
  return drops;
}

function textConstraintDrop(statement: SqlStatement): ConstraintDrop | null {
  const match = ALTER_DROP_CONSTRAINT.exec(statement.text);
  if (!match) {
    return null;
  }
  const name = match[2];
  return {
    line: statement.line,
    table: parseTableRef(match[1] as string),
    name: name === undefined ? null : unquoteIdentifier(name),
  };
}

export function constraintDrops(ctx: RuleContext): ConstraintDrop[] {
  if (ctx.set.dialect === 'postgresql') {
    return pgConstraintDrops(ctx);
  }
  return ctx.migration.statements
    .map(textConstraintDrop)
    .filter((drop): drop is ConstraintDrop => drop !== null);
}

/** Tables this migration drops (structural diff). drizzle-kit drops a table's
 * foreign keys before the table itself; drop-table already reports the table,
 * so its own constraints and indexes are not reported again. */
export function droppedTables(ctx: RuleContext): Set<string> {
  const dropped = new Set<string>();
  for (const op of ctx.diffOps) {
    if (op.kind === 'drop-table') {
      dropped.add(op.table);
    }
  }
  return dropped;
}

/** True when an operation on `table` is exempt: the table is new in this
 * migration, or this migration drops it. */
export function isExemptTable(ctx: RuleContext, dropped: Set<string>, table: string | null): boolean {
  return table !== null && (ctx.newTables.has(table) || dropped.has(table));
}
