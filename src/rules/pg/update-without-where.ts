import { makeUnboundedDmlRule } from './unbounded-dml';

export const updateWithoutWhere = makeUnboundedDmlRule('update-without-where', 'UpdateStmt', (table) => ({
  message:
    `UPDATE on "${table}" without a WHERE clause rewrites every row inside the migration's transaction, ` +
    'holding a lock on each row until it commits.',
  suggestion:
    'Backfill outside the migration, in batches (for example by primary-key range), from a script or job, ' +
    'and keep the migration to schema changes. If the table is small and this is intended, suppress with a reason.',
}));
