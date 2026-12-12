import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core';

export const orgs = mysqlTable('orgs', { id: int('id').autoincrement().primaryKey() });
export const users = mysqlTable('users', {
  id: int('id').autoincrement().primaryKey(),
  email: varchar('email', { length: 255 }).notNull(),
  handle: varchar('handle', { length: 255 }).notNull(),
  age: int('age'),
  orgId: int('org_id'),
});
