import { pgEnum, pgTable, serial } from 'drizzle-orm/pg-core';

export const status = pgEnum('status', ['active', 'banned', 'gone']);
export const users = pgTable('users', { id: serial('id').primaryKey(), status: status('status') });
