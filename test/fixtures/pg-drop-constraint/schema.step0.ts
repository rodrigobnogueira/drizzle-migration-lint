import { sql } from 'drizzle-orm';
import { check, integer, pgTable, serial, text, unique } from 'drizzle-orm/pg-core';

export const orgs = pgTable('orgs', { id: serial('id').primaryKey() });
export const parents = pgTable('parents', { id: serial('id').primaryKey() });
// kids and parents are dropped in step 1; drizzle-kit v1 drops kids' foreign key
// first, which drop-table already covers
export const kids = pgTable('kids', { id: serial('id').primaryKey(), parentId: integer('parent_id').references(() => parents.id) });
export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    handle: text('handle').notNull(),
    age: integer('age'),
    orgId: integer('org_id').references(() => orgs.id),
  },
  (t) => [unique('users_handle_uq').on(t.handle), check('users_age_ck', sql`${t.age} > 0`)],
);
