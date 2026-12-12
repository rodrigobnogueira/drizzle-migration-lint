import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable(
  'users',
  { id: integer('id').primaryKey({ autoIncrement: true }), email: text('email').notNull() },
  (t) => [index('users_email_idx').on(t.email)],
);
