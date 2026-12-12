import { pgEnum, pgTable, serial } from 'drizzle-orm/pg-core';

export const mood = pgEnum('mood', ['happy', 'sad']);
export const users = pgTable('users', { id: serial('id').primaryKey(), mood: mood('mood') });
