import type { AlterEnumStmt } from '../../pg/nodes';
import type { Finding, Rule, RuleContext } from '../../types';
import { createdEarlier, pgFinding, qualifiedNameIdentity, typesCreatedIn } from './support';

const SUGGESTION =
  'Add the new value in its own migration, deploy code that writes the new value and accepts both, ' +
  'migrate existing rows in batches, and only then stop accepting the old value. Leave the old value ' +
  'in the enum, or remove it later once no deployed code uses it.';

export const renameEnumValue: Rule = {
  id: 'rename-enum-value',
  severity: 'warn',
  dialects: ['postgresql'],
  check(ctx: RuleContext): Finding[] {
    const created = typesCreatedIn(ctx);
    const findings: Finding[] = [];
    for (const [index, statement] of ctx.pgStatements.entries()) {
      if (statement.kind !== 'AlterEnumStmt') {
        continue;
      }
      const node = statement.node as unknown as AlterEnumStmt;
      // RENAME VALUE carries both oldVal and newVal; ADD VALUE only newVal.
      if (node.oldVal === undefined || node.newVal === undefined) {
        continue;
      }
      const type = qualifiedNameIdentity(node.typeName);
      if (createdEarlier(created, type, index)) {
        continue;
      }
      findings.push(
        pgFinding(
          ctx,
          this.id,
          statement.line,
          `Renaming value '${node.oldVal}' to '${node.newVal}' in enum "${type}" has no safe rolling-deploy order — ` +
            `still-deployed code that writes '${node.oldVal}' fails, and code that reads the column gets a value it does not know.`,
          SUGGESTION,
          { severity: 'warn' },
        ),
      );
    }
    return findings;
  },
};
