import { makeUnboundedDmlRule } from './unbounded-dml';

export const deleteWithoutWhere = makeUnboundedDmlRule('delete-without-where', 'DeleteStmt', (table) => ({
  message: `DELETE on "${table}" without a WHERE clause removes every row as a side effect of schema deployment.`,
  suggestion:
    'Add the WHERE clause you meant, or move deliberate data removal to an explicit operational script that ' +
    'deletes in batches. If this is intended, suppress with a reason.',
}));
