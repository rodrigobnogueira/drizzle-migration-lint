import type { AlterObjectSchemaStmt, PgStatement, RenameStmt } from '../../pg/nodes';
import type { Finding, Rule, RuleContext } from '../../types';
import { createdEarlier, pgFinding, qualifiedNameIdentity, typesCreatedIn } from './support';

const SUGGESTION =
  'If no raw SQL, function, view or trigger names the old type, suppress with that as the reason. ' +
  'Otherwise keep the old name, or create the new type, move each column to it with the expand/contract steps ' +
  '(new column, dual-write, backfill, switch reads), and drop the old type in a later migration.';

interface TypeMove {
  from: string;
  to: string;
}

/** ALTER TYPE ... RENAME TO and ALTER TYPE ... SET SCHEMA both change the name
 * code must use for the type; anything else is not a type move. */
function typeMove(statement: PgStatement): TypeMove | null {
  if (statement.kind === 'RenameStmt') {
    const node = statement.node as unknown as RenameStmt;
    if (node.renameType === 'OBJECT_TYPE') {
      return { from: qualifiedNameIdentity(node.object?.List?.items), to: node.newname ?? '' };
    }
  }
  if (statement.kind === 'AlterObjectSchemaStmt') {
    const node = statement.node as unknown as AlterObjectSchemaStmt;
    if (node.objectType === 'OBJECT_TYPE') {
      const from = qualifiedNameIdentity(node.object?.List?.items);
      const name = from.split('.').at(-1) as string;
      return { from, to: `${node.newschema ?? ''}.${name}` };
    }
  }
  return null;
}

export const renameType: Rule = {
  id: 'rename-type',
  severity: 'warn',
  dialects: ['postgresql'],
  check(ctx: RuleContext): Finding[] {
    const created = typesCreatedIn(ctx);
    const findings: Finding[] = [];
    for (const [index, statement] of ctx.pgStatements.entries()) {
      const move = typeMove(statement);
      if (move === null || createdEarlier(created, move.from, index)) {
        continue;
      }
      findings.push(
        pgFinding(
          ctx,
          this.id,
          statement.line,
          `Renaming type "${move.from}" to "${move.to}" breaks still-deployed SQL that names the old type ` +
            `(casts such as '...'::${move.from}, functions, views, triggers, raw queries). ` +
            "Drizzle's queries do not name a type, except through the AWS Data API driver, which casts each written " +
            'value to its column type by name.',
          SUGGESTION,
          { severity: 'warn' },
        ),
      );
    }
    return findings;
  },
};
