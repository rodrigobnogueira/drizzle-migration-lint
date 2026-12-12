import { textDmlStatements } from '../../dml-text';
import type { DmlStmt } from '../../pg/nodes';
import type { Dialect, Finding, Rule, RuleContext, RuleId } from '../../types';
import { pgFinding, pgTableIdentity } from './support';

type Describe = (table: string, dialect: Dialect) => { message: string; suggestion: string };

interface UnboundedDml {
  table: string;
  line: number;
}

/** Postgres: the AST's own `whereClause`. A WHERE inside a subquery does not
 * bound the statement. Data changes inside CTEs are not inspected. */
function pgUnbounded(ctx: RuleContext, kind: 'UpdateStmt' | 'DeleteStmt'): UnboundedDml[] {
  return ctx.pgStatements
    .filter((statement) => statement.kind === kind && (statement.node as unknown as DmlStmt).whereClause === undefined)
    .map((statement) => ({ table: pgTableIdentity((statement.node as unknown as DmlStmt).relation), line: statement.line }));
}

/** mysql and sqlite have no parser here, so the statement text is read with
 * comments, string literals and parenthesised groups skipped (`dml-text.ts`):
 * only a top-level WHERE bounds the statement, as on Postgres. A target that
 * cannot be read stays flagged, as `unknown target`. */
function textUnbounded(ctx: RuleContext, keyword: 'UPDATE' | 'DELETE'): UnboundedDml[] {
  return ctx.migration.statements
    .flatMap(textDmlStatements)
    .filter((dml) => dml.kind === keyword && !dml.hasWhere)
    .map((dml) => ({ table: dml.table ?? 'unknown target', line: dml.line }));
}

/** `update-without-where` and `delete-without-where` share one shape: a
 * top-level UPDATE/DELETE with no WHERE clause on a pre-existing table. */
export function makeUnboundedDmlRule(id: RuleId, kind: 'UpdateStmt' | 'DeleteStmt', describe: Describe): Rule {
  return {
    id,
    severity: 'warn',
    dialects: ['postgresql', 'mysql', 'sqlite'],
    check(ctx: RuleContext): Finding[] {
      const dialect = ctx.set.dialect;
      const keyword = kind === 'UpdateStmt' ? 'UPDATE' : 'DELETE';
      const found = dialect === 'postgresql' ? pgUnbounded(ctx, kind) : textUnbounded(ctx, keyword);
      return found
        .filter(({ table }) => !ctx.newTables.has(table))
        .map(({ table, line }) => {
          const { message, suggestion } = describe(table, dialect);
          return pgFinding(ctx, id, line, message, suggestion, { severity: 'warn', table });
        });
    },
  };
}
