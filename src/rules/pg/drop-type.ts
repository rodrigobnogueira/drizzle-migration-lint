import type { DropStmt } from '../../pg/nodes';
import type { Finding, Rule, RuleContext } from '../../types';
import { pgFinding, qualifiedNameIdentity, typesCreatedIn } from './support';

const DROP_SUGGESTION =
  'Stop using the type in code and deploy everywhere first, then drop it in a later migration, ' +
  'after every column that uses it is gone.';

const REBUILD_SUGGESTION =
  'Stop writing the removed value(s) in code and deploy everywhere first, then rebuild the enum in a ' +
  'later migration. Until then, keep the value in the enum.';

function describe(type: string, rebuild: boolean, cascade: boolean): { message: string; suggestion: string } {
  if (rebuild) {
    return {
      message:
        `Dropping and re-creating type "${type}" (drizzle-kit's enum rebuild, used to remove a value) ` +
        'breaks still-deployed code that writes a removed value.',
      suggestion: REBUILD_SUGGESTION,
    };
  }
  const cascadeNote = cascade ? ' CASCADE also drops every column and object that uses the type, with their data.' : '';
  return {
    message: `Dropping type "${type}" breaks still-deployed code or SQL that still references it.${cascadeNote}`,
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
        const { message, suggestion } = describe(type, createdAt !== undefined, node.behavior === 'DROP_CASCADE');
        findings.push(pgFinding(ctx, this.id, statement.line, message, suggestion, { severity: 'warn' }));
      }
    }
    return findings;
  },
};
