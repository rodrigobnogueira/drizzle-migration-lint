import type { DropStmt } from '../../pg/nodes';
import type { Finding, Rule, RuleContext, Snapshot } from '../../types';
import { pgFinding, qualifiedNameIdentity, typesCreatedIn } from './support';

const DROP_SUGGESTION =
  'Stop using the type in code and deploy everywhere first, then drop it in a later migration, ' +
  'after every column that uses it is gone.';

const REBUILD_SUGGESTION =
  'Stop writing the removed value(s) in code and deploy everywhere first, then rebuild the enum in a ' +
  'later migration. Until then, keep the value in the enum.';

const UNUSED_SUGGESTION =
  'If no raw SQL, function, view or trigger names the type any more, suppress with that as the reason.';

/** How the previous schema used a type: `unknown` without a snapshot pair. */
type Usage = 'unknown' | 'unused' | 'columns-gone' | 'columns-remain';

/** A snapshot column type names a type by its bare name (`mood`, or `mood[]`
 * for an array); the dropped type may be schema-qualified. */
function columnsUsing(snapshot: Snapshot, type: string): string[] {
  const bare = type.split('.').at(-1) as string;
  const users: string[] = [];
  for (const table of snapshot.tables.values()) {
    for (const column of table.columns.values()) {
      if (column.type?.replace(/(\[\d*\])+$/, '').replaceAll('"', '') === bare) {
        users.push(`${table.identity}.${column.name}`);
      }
    }
  }
  return users;
}

function usageOf(ctx: RuleContext, type: string): Usage {
  const { prevSnapshot, snapshot } = ctx.migration;
  if (prevSnapshot === null || snapshot === null) {
    return 'unknown';
  }
  if (columnsUsing(prevSnapshot, type).length === 0) {
    return 'unused';
  }
  return columnsUsing(snapshot, type).length === 0 ? 'columns-gone' : 'columns-remain';
}

function describe(type: string, rebuild: boolean, cascade: boolean, usage: Usage): { message: string; suggestion: string } {
  if (rebuild) {
    return {
      message:
        `Dropping and re-creating type "${type}" (drizzle-kit's enum rebuild, used to remove a value) ` +
        'breaks still-deployed code that writes a removed value.',
      suggestion: REBUILD_SUGGESTION,
    };
  }
  if (cascade) {
    return {
      message: `Dropping type "${type}" with CASCADE also drops every column and object that uses it, with their data.`,
      suggestion: DROP_SUGGESTION,
    };
  }
  if (usage === 'unused') {
    return {
      message:
        `Dropping type "${type}", which no column used. Only SQL that names the type can break: casts such as ` +
        `'...'::${type}, functions, views, triggers, raw queries.`,
      suggestion: UNUSED_SUGGESTION,
    };
  }
  return {
    message: `Dropping type "${type}" breaks still-deployed code or SQL that still references it.`,
    suggestion: DROP_SUGGESTION,
  };
}

export const dropType: Rule = {
  id: 'drop-type',
  severity: 'warn',
  dialects: ['postgresql'],
  check(ctx: RuleContext): Finding[] {
    const created = typesCreatedIn(ctx);
    const findings: Finding[] = [];
    for (const [index, statement] of ctx.pgStatements.entries()) {
      const node = statement.node as unknown as DropStmt;
      if (statement.kind !== 'DropStmt' || node.removeType !== 'OBJECT_TYPE') {
        continue;
      }
      for (const object of node.objects ?? []) {
        const type = qualifiedNameIdentity(object.TypeName?.names);
        const createdAt = created.get(type);
        if (createdAt !== undefined && createdAt < index) {
          continue; // created earlier in this migration — nothing can be using it yet
        }
        // re-created later in the same migration ⇒ drizzle-kit's enum rebuild
        const rebuild = createdAt !== undefined;
        const cascade = node.behavior === 'DROP_CASCADE';
        const usage = usageOf(ctx, type);
        if (!rebuild && !cascade && usage === 'columns-gone') {
          continue; // the columns that used it are dropped or retyped here, and their own rules report that
        }
        const { message, suggestion } = describe(type, rebuild, cascade, usage);
        findings.push(pgFinding(ctx, this.id, statement.line, message, suggestion, { severity: 'warn' }));
      }
    }
    return findings;
  },
};
