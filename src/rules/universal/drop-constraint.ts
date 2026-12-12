import type { Finding, Rule, RuleContext } from '../../types';
import { pgFinding } from '../pg/support';
import { constraintDrops, droppedTables, isExemptTable } from './drop-objects';

const SUGGESTION =
  'Deploy code that no longer relies on the constraint everywhere first, then drop it in a later migration. ' +
  'If it is being replaced, add the new constraint (NOT VALID, then VALIDATE) before dropping the old one.';

export const dropConstraint: Rule = {
  id: 'drop-constraint',
  severity: 'warn',
  dialects: ['postgresql', 'mysql'],
  check(ctx: RuleContext): Finding[] {
    const dropped = droppedTables(ctx);
    const findings: Finding[] = [];
    for (const drop of constraintDrops(ctx)) {
      if (isExemptTable(ctx, dropped, drop.table)) {
        continue;
      }
      const what = drop.name === null ? 'the primary key' : `constraint "${drop.name}"`;
      findings.push(
        pgFinding(
          ctx,
          this.id,
          drop.line,
          `Dropping ${what} from "${drop.table}" removes a guarantee still-deployed code may rely on — ` +
            'uniqueness (ON CONFLICT needs it), a foreign key and its ON DELETE action, or a CHECK.',
          SUGGESTION,
          { severity: 'warn', table: drop.table },
        ),
      );
    }
    return findings;
  },
};
