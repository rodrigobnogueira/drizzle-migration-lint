import type { Dialect } from '../../types';
import { makeUnboundedDmlRule } from './unbounded-dml';

/** What an unbounded UPDATE holds while it runs: row locks on postgres and
 * mysql (InnoDB), the whole database's write lock on sqlite. */
function lockNote(dialect: Dialect): string {
  return dialect === 'sqlite' ? "holding the database's write lock until it commits" : 'holding a lock on each row until it commits';
}

export const updateWithoutWhere = makeUnboundedDmlRule('update-without-where', 'UpdateStmt', (table, dialect) => ({
  message: `UPDATE on "${table}" without a WHERE clause rewrites every row inside the migration, ${lockNote(dialect)}.`,
  suggestion:
    'Backfill outside the migration, in batches (for example by primary-key range), from a script or job, ' +
    'and keep the migration to schema changes. If the table is small and this is intended, suppress with a reason.',
}));
