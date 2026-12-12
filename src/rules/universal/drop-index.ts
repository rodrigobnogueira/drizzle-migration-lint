import type { Dialect, Finding, Rule, RuleContext } from '../../types';
import { pgFinding } from '../pg/support';
import { constraintDrops, droppedTables, indexDrops, isExemptTable, type IndexDrop } from './drop-objects';

const SUGGESTION =
  'Deploy code that no longer needs the index (uniqueness, ON CONFLICT targets, query plans) everywhere first, ' +
  'then drop it in a later migration.';

const PG_SUGGESTION =
  `${SUGGESTION} Use DROP INDEX CONCURRENTLY there, applied outside a transaction like CREATE INDEX ` +
  'CONCURRENTLY (see the create-index-non-concurrently recipe).';

const LOCK_NOTE =
  ' A plain DROP INDEX also takes an ACCESS EXCLUSIVE lock on the table, so every read and write queues ' +
  'behind any long-running query.';

function message(drop: IndexDrop, dialect: Dialect): string {
  const on = drop.table === null ? '' : ` on "${drop.table}"`;
  const lock = dialect === 'postgresql' && !drop.concurrent ? LOCK_NOTE : '';
  return `Dropping index "${drop.name}"${on} removes uniqueness or query-plan support that still-deployed code may rely on.${lock}`;
}

function dropKey(table: string, name: string | null): string {
  return `${table}\u0000${name}`;
}

/** mysql backs every foreign key with an index of the same name, and
 * drizzle-kit drops both; the constraint drop is the one reported. */
function isBackingIndex(drop: IndexDrop, constraintKeys: Set<string>): boolean {
  return drop.table !== null && constraintKeys.has(dropKey(drop.table, drop.name));
}

export const dropIndex: Rule = {
  id: 'drop-index',
  severity: 'warn',
  dialects: ['postgresql', 'mysql', 'sqlite'],
  check(ctx: RuleContext): Finding[] {
    const dropped = droppedTables(ctx);
    const dialect = ctx.set.dialect;
    const constraintKeys = new Set(constraintDrops(ctx).map((drop) => dropKey(drop.table, drop.name)));
    const findings: Finding[] = [];
    for (const drop of indexDrops(ctx)) {
      if (isExemptTable(ctx, dropped, drop.table) || isBackingIndex(drop, constraintKeys)) {
        continue;
      }
      findings.push(
        pgFinding(ctx, this.id, drop.line, message(drop, dialect), dialect === 'postgresql' ? PG_SUGGESTION : SUGGESTION, {
          severity: 'warn',
          table: drop.table ?? undefined,
        }),
      );
    }
    return findings;
  },
};
