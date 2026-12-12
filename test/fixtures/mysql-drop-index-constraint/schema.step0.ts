import { sql } from 'drizzle-orm';
import { check, index, int, mysqlTable, unique, varchar } from 'drizzle-orm/mysql-core';

export const orgs = mysqlTable('orgs', { id: int('id').autoincrement().primaryKey() });
export const users = mysqlTable(
  'users',
  {
    id: int('id').autoincrement().primaryKey(),
    email: varchar('email', { length: 255 }).notNull(),
    handle: varchar('handle', { length: 255 }).notNull(),
    age: int('age'),
    orgId: int('org_id').references(() => orgs.id),
  },
  (t) => [index('users_email_idx').on(t.email), unique('users_handle_uq').on(t.handle), check('users_age_ck', sql`${t.age} > 0`)],
);
