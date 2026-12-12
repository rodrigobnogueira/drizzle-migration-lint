import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core';

export const orgs = pgTable('orgs', { id: serial('id').primaryKey() });
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  handle: text('handle').notNull(),
  age: integer('age'),
  orgId: integer('org_id'),
});
