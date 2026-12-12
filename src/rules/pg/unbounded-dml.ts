import type { DmlStmt } from '../../pg/nodes';
import type { Finding, Rule, RuleContext, RuleId } from '../../types';
import { pgFinding, pgTableIdentity } from './support';

type Describe = (table: string) => { message: string; suggestion: string };

/** `update-without-where` and `delete-without-where` share one shape: a
 * top-level UPDATE/DELETE with no WHERE clause on a pre-existing table. A
 * WHERE inside a subquery does not bound the statement — only the AST's own
 * `whereClause` does. Data changes inside CTEs are not inspected. */
export function makeUnboundedDmlRule(id: RuleId, kind: 'UpdateStmt' | 'DeleteStmt', describe: Describe): Rule {
  return {
    id,
    severity: 'warn',
    dialects: ['postgresql'],
    check(ctx: RuleContext): Finding[] {
      const findings: Finding[] = [];
      for (const statement of ctx.pgStatements) {
        if (statement.kind !== kind) {
          continue;
        }
        const node = statement.node as unknown as DmlStmt;
        const table = pgTableIdentity(node.relation);
        if (node.whereClause !== undefined || ctx.newTables.has(table)) {
          continue;
        }
        const { message, suggestion } = describe(table);
        findings.push(pgFinding(ctx, id, statement.line, message, suggestion, { severity: 'warn', table }));
      }
      return findings;
    },
  };
}
