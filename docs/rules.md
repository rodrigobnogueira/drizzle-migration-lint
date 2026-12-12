# Rules

Every rule message links back to its section here. Anchors are stable API — do not rename headings.

Severity defaults: `error` fails the run (exit 1) under the default `--fail-on error`; `warn` is reported but only fails under `--fail-on warn`. Both can be overridden per rule in `.drizzle-migration-lint.json` (`"rules": { "<id>": "off" | "warn" | "error" }`).

**The new-table exemption applies to every rule:** operations on a table that is *created in the same migration* are always safe (nobody can be reading it yet) and never flagged. This is what reading drizzle-kit's snapshots buys over linting raw SQL. Types created in the same migration are exempt the same way.

## Expand and contract

During a rolling deploy, the previous application version keeps serving traffic after the migration has applied. Every migration must therefore work with both the old code and the new code. Changes that remove or rename something cannot, so they are split across releases:

1. **Expand.** Migrate additively: add the new column, table, type value, index or constraint (`NOT VALID` first, validated later). Old code ignores it.
2. **Deploy code** that writes both the old and the new shape and reads the new shape with a fallback to the old one.
3. **Backfill** existing rows, in batches, from a script or job, not from inside the migration (see [update-without-where](#update-without-where)).
4. **Deploy code** that reads and writes only the new shape. Wait until no instance of the old version is running.
5. **Contract.** In a later migration, drop or rename the old column, table, type, index or constraint.

The warn-level rules ([drop-column](#drop-column), [drop-table](#drop-table), [rename-column](#rename-column), [rename-table](#rename-table), [drop-index](#drop-index), [drop-constraint](#drop-constraint), [drop-type](#drop-type), [rename-type](#rename-type), [rename-enum-value](#rename-enum-value)) flag step 5 operations. When a migration is a reviewed contract step, suppress the finding with a reason that records why it is safe now:

```sql
-- drizzle-migration-lint:disable-next-statement drop-index unused since the v2.3 release
DROP INDEX "users_legacy_name_idx";
```

Set `requireSuppressionReason` to make the reason mandatory (see [suppression-missing-reason](#suppression-missing-reason)).

These rules are `warn` because a contract step is sometimes exactly what the migration is for. A team that deploys with rolling updates and wants each contract step reviewed can make them fail the run:

```json
{
  "requireSuppressionReason": true,
  "rules": {
    "drop-column": "error",
    "drop-table": "error",
    "rename-column": "error",
    "rename-table": "error",
    "drop-index": "error",
    "drop-constraint": "error",
    "drop-type": "error",
    "rename-type": "error",
    "rename-enum-value": "error"
  }
}
```

A reviewed contract step then passes with a suppression comment that says why it is safe.

---

## create-index-non-concurrently

**Flags:** `CREATE [UNIQUE] INDEX` without `CONCURRENTLY` on a pre-existing table (postgres, error).

**Why:** a plain `CREATE INDEX` takes a `SHARE` lock — every `INSERT`/`UPDATE`/`DELETE` on the table blocks for the entire index build. On a large table that is minutes of write downtime.

**Safe alternative — two halves, both required:**

1. Use `.concurrently()` in your Drizzle schema (or `CREATE INDEX CONCURRENTLY` in custom SQL).
2. Move it to **its own migration applied outside a transaction**. Drizzle's migrator wraps each migration in a transaction, and `CREATE INDEX CONCURRENTLY` cannot run inside one — it fails with `25001`. Recipe: create a separate migration with `drizzle-kit generate --custom`, and apply it with a runner step that disables the wrapping transaction.

**Does not fire when:** the table is new in this migration, or the index is already `CONCURRENTLY`.

## add-column-not-null-no-default

**Flags:** `ADD COLUMN ... NOT NULL` without a `DEFAULT` on a pre-existing table (postgres, error).

**Why:** every existing row violates the constraint the instant it lands — the statement fails on any non-empty table, usually mid-deploy.

**Safe alternative:** add the column nullable → backfill in batches → then apply [set-not-null](#set-not-null)'s three-step. Or, if a constant default is acceptable, `ADD COLUMN ... NOT NULL DEFAULT <constant>` is safe and rewrite-free on PG 11+.

## set-not-null

**Flags:** `ALTER COLUMN ... SET NOT NULL` on a pre-existing table (postgres, error).

**Why:** it takes `ACCESS EXCLUSIVE` and scans the whole table to verify no NULLs while everything else waits.

**Safe alternative (PG 12+):**

1. `ALTER TABLE t ADD CONSTRAINT t_col_nn CHECK (col IS NOT NULL) NOT VALID;` — instant.
2. `ALTER TABLE t VALIDATE CONSTRAINT t_col_nn;` — takes only a `SHARE UPDATE EXCLUSIVE` lock; writes continue.
3. `ALTER TABLE t ALTER COLUMN col SET NOT NULL;` — PG sees the validated constraint and **skips the scan**.
4. Optionally drop the now-redundant check constraint.

## alter-column-type

**Flags:** `ALTER COLUMN ... TYPE` on a pre-existing table, unless the change is on the safe-widening whitelist (postgres, error).

**Why:** most type changes rewrite the entire table under `ACCESS EXCLUSIVE` — reads *and* writes block for the duration.

**Whitelisted as safe (metadata-only):** `varchar(n) → varchar(m≥n)`, `varchar(n) → text`, `numeric(p,s) → numeric(p2≥p,s)` or unqualified `numeric`, precision widenings of `time`/`timetz`/`timestamp`/`timestamptz`, `bit varying(n) → bit varying(m≥n)`.

**Traps called out in messages:** `int4 → int8` rewrites the table; `text → varchar(n)` scans; `timestamp → timestamptz` rewrites unless the server timezone is UTC (PG 12+). A `USING` clause forces whole-table evaluation.

**Safe alternative for rewriting changes:** new column → dual-write → backfill → switch reads → drop old column (see [drop-column](#drop-column)).

## add-fk-without-not-valid

**Flags:** `ADD CONSTRAINT ... FOREIGN KEY` without `NOT VALID` when the table pre-exists (postgres, error).

**Why:** validation scans both tables while holding locks on both.

**Safe alternative:** `ADD CONSTRAINT ... FOREIGN KEY ... NOT VALID` now (instant, enforced for new writes) → `VALIDATE CONSTRAINT` in a later migration (`SHARE UPDATE EXCLUSIVE` only). The `VALIDATE CONSTRAINT` step itself never flags.

## add-check-without-not-valid

**Flags:** `ADD CONSTRAINT ... CHECK` without `NOT VALID` on a pre-existing table (postgres, error).

**Why / safe alternative:** same shape as [add-fk-without-not-valid](#add-fk-without-not-valid) — add `NOT VALID`, validate later.

## add-primary-key-on-existing-table

**Flags:** `ADD CONSTRAINT ... PRIMARY KEY` on a pre-existing table, unless it attaches via `USING INDEX` (postgres, error).

**Why:** building the underlying unique index inline holds `ACCESS EXCLUSIVE` for the whole build.

**Safe alternative:** `CREATE UNIQUE INDEX CONCURRENTLY` in its own out-of-transaction migration (see [create-index-non-concurrently](#create-index-non-concurrently)), then `ADD CONSTRAINT ... PRIMARY KEY USING INDEX <idx>` — instant.

## add-unique-constraint

**Flags:** `ADD CONSTRAINT ... UNIQUE (...)` on a pre-existing table, unless it attaches via `USING INDEX` (postgres, error).

**Why:** the constraint builds its backing unique index inline, holding `ACCESS EXCLUSIVE` for the whole build — every read and write to the table blocks.

**Safe alternative:** `CREATE UNIQUE INDEX CONCURRENTLY` in its own out-of-transaction migration (see [create-index-non-concurrently](#create-index-non-concurrently)), then `ADD CONSTRAINT ... UNIQUE USING INDEX <idx>` — which attaches instantly.

## volatile-default-on-add-column

**Flags:** `ADD COLUMN ... DEFAULT <volatile-function>()` on a pre-existing table (postgres, error).

**Why:** PG 11+ stores constant *and stable* defaults without touching existing rows — but a **volatile** default (`gen_random_uuid`, `uuid_generate_v4`, `random`, `clock_timestamp`, `timeofday`, `nextval`, `gen_random_bytes`, ...) must be evaluated per row: full-table rewrite under `ACCESS EXCLUSIVE`.

**Deliberate stance:** `now()` / `CURRENT_TIMESTAMP` are **STABLE, not volatile — they do not flag.** The folk rule that says otherwise predates PG 11. Unknown function names flag with a softened "cannot verify volatility" message.

**Safe alternative:** add the column with no default (or a constant), set the volatile default afterwards (applies to new rows only), backfill existing rows in batches.

## add-enum-value

**Flags:** `ALTER TYPE ... ADD VALUE` (postgres, warn).

**Why:** drizzle wraps each migration in a transaction, and `ADD VALUE` is restricted there — on PostgreSQL < 12 it cannot run inside a transaction at all (the migration fails), and on 12+ the newly added value cannot be used until the transaction commits, so any statement in the *same* migration that references the new value fails. drizzle-kit emits `ADD VALUE` only against a pre-existing enum. (This is a `warn`: a standalone `ADD VALUE` on PG 12+ is fine — the risk is version- and usage-dependent.)

**Safe alternative:** put the `ADD VALUE` in its own migration, and don't use the new value (as a default, in an `UPDATE`, etc.) until a later one.

> `RENAME VALUE` is covered by [rename-enum-value](#rename-enum-value). Removing an enum value is a different operation: drizzle rebuilds the type, which surfaces as [alter-column-type](#alter-column-type) and [drop-type](#drop-type).

## drop-column

**Flags:** dropping a column from a pre-existing table (all dialects, warn).

**Why:** any still-deployed application version that selects the column starts failing the moment the migration applies — classic rolling-deploy breakage. On sqlite it also forces a table rebuild.

**Safe sequence:** stop reading the column in code → deploy everywhere → then drop in a later migration.

## drop-table

**Flags:** dropping a pre-existing table (all dialects, warn).

**Why / safe sequence:** same rolling-deploy hazard as [drop-column](#drop-column), table-sized.

## rename-column

**Flags:** renaming a column on a pre-existing table (all dialects, warn).

**Why:** old code reads the old name, new code the new one — there is no deploy order that works with a bare rename.

**Safe sequence (strong_migrations-style):** add new column → dual-write → backfill → switch reads → drop old column later.

## rename-table

**Flags:** renaming a pre-existing table (all dialects, warn).

**Safe sequence:** as [rename-column](#rename-column); a temporary updatable view with the old name can bridge the transition.

## recreate-cascade-data-loss

**Flags:** a SQLite table recreate (drizzle-kit's `CREATE __new_X` → `DROP TABLE X` → `RENAME` dance) whose parent has a child table referencing it with `ON DELETE CASCADE` / `SET NULL` / `SET DEFAULT` (sqlite, warn).

**Why:** SQLite can't `ALTER` many things in place, so a change to a *parent* table rebuilds it — and `DROP TABLE` does an implicit row `DELETE` that fires the child's `ON DELETE` action, silently changing or deleting child rows (drizzle-team/drizzle-orm#4938). drizzle-kit wraps the rebuild in `PRAGMA foreign_keys=OFF; … =ON;`, which protects standard SQLite and libsql/Turso — **but Cloudflare D1 ignores `PRAGMA foreign_keys`**, so the cascade still fires there. This is primarily a D1 hazard; it has silently wiped data for many (e.g. better-auth upgrades). If the migration was hand-edited without the `PRAGMA` guard, the loss happens on *all* SQLite.

**Safe alternative:** on Cloudflare D1, back up the affected child tables before applying (the `PRAGMA` workaround does not work there — see the issue). On standard SQLite/libsql the generated guard already protects the data, so if you never deploy to D1 you can turn this rule `off` in `.drizzle-migration-lint.json`.

## truncate-in-migration

**Flags:** any `TRUNCATE` statement in a migration (postgres + mysql, warn).

**Why:** `TRUNCATE` takes `ACCESS EXCLUSIVE` (postgres) and destroys data as a side effect of schema deployment; on mysql it commits implicitly. Data destruction hiding inside a migrations directory is almost never intended to run against production.

**Safe alternative:** if the truncate is deliberate, move it to an explicit operational script or data task — or suppress with a reason: `-- drizzle-migration-lint:disable-next-statement truncate-in-migration <why>`.

## drop-index

**Flags:** `DROP INDEX` (postgres, mysql, sqlite, warn), including mysql's `ALTER TABLE ... DROP INDEX` for a unique constraint.

**Why:** still-deployed code may rely on the index. A unique index enforces uniqueness the application expects, and `INSERT ... ON CONFLICT (cols)` fails outright once no unique index matches. A non-unique index may be what keeps a frequent query fast; without it the plan can fall back to a sequential scan. On postgres, a plain `DROP INDEX` also takes an `ACCESS EXCLUSIVE` lock on the table: it is brief, but it waits behind any long-running query, and every read and write queues behind it.

**Safe sequence:** deploy code that no longer needs the index everywhere first, then drop it in a later migration. On postgres use `DROP INDEX CONCURRENTLY`, which cannot run inside a transaction: apply it like `CREATE INDEX CONCURRENTLY` (see [create-index-non-concurrently](#create-index-non-concurrently)). `CONCURRENTLY` removes the lock concern, not the rolling-deploy one, so it still warns.

**Does not fire when:** the index's table is new in this migration or dropped by it (when the statement names the table), or on mysql for the index backing a foreign key dropped in the same migration ([drop-constraint](#drop-constraint) reports that one).

## drop-constraint

**Flags:** `ALTER TABLE ... DROP CONSTRAINT` on a pre-existing table (postgres, mysql, warn); on mysql also `DROP FOREIGN KEY`, `DROP CHECK` and `DROP PRIMARY KEY`.

**Why:** a constraint is a guarantee still-deployed code may rely on. Dropping a unique or primary-key constraint lets duplicates in and breaks `ON CONFLICT` targets; dropping a foreign key stops its `ON DELETE` action, leaving orphaned rows the old code does not expect; dropping a `CHECK` lets values in that the old code cannot handle.

**Safe sequence:** deploy code that no longer relies on the constraint everywhere first, then drop it in a later migration. To replace a constraint, add the new one first (`NOT VALID`, then `VALIDATE CONSTRAINT`; see [add-fk-without-not-valid](#add-fk-without-not-valid)) and drop the old one afterwards.

**Does not fire when:** the table is new in this migration, or the migration drops the table itself (drizzle-kit drops a table's foreign keys before the table; [drop-table](#drop-table) reports the table).

## drop-type

**Flags:** `DROP TYPE` of a type not created earlier in the same migration (postgres, warn).

**Why:** still-deployed code or SQL that references the type (casts such as `'x'::status`, functions, raw queries) fails. `DROP TYPE ... CASCADE` also drops every column that uses the type, with its data. drizzle-kit also emits `DROP TYPE` followed by `CREATE TYPE` with the same name to remove an enum value; the message calls that case out, because still-deployed code that writes a removed value fails from then on.

**How the previous schema used the type** decides what a plain `DROP TYPE` reports, when the migration has a snapshot pair:

- The columns that used it are dropped or retyped in this migration: **nothing**. Postgres refuses a plain `DROP TYPE` while a column still uses it, so those column changes are the breaking part, and [drop-column](#drop-column), [drop-table](#drop-table) or [alter-column-type](#alter-column-type) already report them.
- No column used it: the finding says so. Only SQL that names the type can break, so if none does, suppress with that as the reason.
- A column still uses it, or there is no snapshot pair: the general finding.

`CASCADE` and the enum rebuild are always reported.

**Safe sequence:** stop using the type, or the removed value, in code and deploy everywhere first, then drop or rebuild it in a later migration.

## rename-type

**Flags:** `ALTER TYPE ... RENAME TO` and `ALTER TYPE ... SET SCHEMA` (postgres, warn).

**Why:** still-deployed SQL that names the type by its old name (casts, functions, views, triggers, raw queries) fails. There is no deploy order that works with a bare rename. Drizzle's queries do not name a type, except through the AWS Data API driver, which casts each written value to its column type by name; an app that uses another driver and no SQL of its own is unaffected.

**Safe sequence:** if no raw SQL, function, view or trigger names the old type, suppress with that as the reason. Otherwise keep the old name, or create the new type, move each column to it with the [expand and contract](#expand-and-contract) steps, and drop the old type in a later migration.

## rename-enum-value

**Flags:** `ALTER TYPE ... RENAME VALUE` (postgres, warn).

**Why:** old code writes the old value and new code the new one. After the rename, still-deployed code that writes the old value fails with `invalid input value for enum`, and code that reads the column receives a value it does not know.

**Safe sequence:** add the new value in its own migration (see [add-enum-value](#add-enum-value)), deploy code that writes the new value and accepts both, migrate existing rows in batches, then stop accepting the old value. Leave the old value in the enum, or remove it later once no deployed code uses it.

## update-without-where

**Flags:** a top-level `UPDATE` with no `WHERE` clause on a pre-existing table (postgres, mysql, sqlite, warn). A `WHERE` inside a subquery does not count; data changes inside a `WITH` clause are not inspected. On mysql and sqlite the statement text is read with comments, string literals and parenthesised groups skipped, since there is no parser for them; a target that cannot be read is reported as `unknown target`. On sqlite the statement holds the database's write lock, not row locks.

**Why:** drizzle runs each migration in a transaction, so a whole-table `UPDATE` rewrites every row and holds a lock on each of them until the migration commits; concurrent writes to those rows wait, and the deploy waits on the backfill. On a large table it also generates a burst of WAL and dead tuples.

**Safe alternative:** keep the migration to the schema change and backfill from a script or job, in batches (for example by primary-key range), between the expand and contract steps. If the table is small and the update is intended, suppress with a reason. With opt-in [table-size awareness](../README.md#table-size-awareness-opt-in), findings on tables at or below the size threshold are suppressed. `UPDATE ... WHERE` is not flagged.

## delete-without-where

**Flags:** a top-level `DELETE` with no `WHERE` clause on a pre-existing table (postgres, mysql, sqlite, warn). mysql and sqlite are read from the statement text, as for [update-without-where](#update-without-where).

**Why:** it removes every row as a side effect of schema deployment, and holds a lock on each row until the migration commits. Like [truncate-in-migration](#truncate-in-migration), data destruction inside a migrations directory is rarely meant to run against production.

**Safe alternative:** add the `WHERE` clause you meant, or move deliberate data removal to an explicit operational script that deletes in batches. If it is intended, suppress with a reason. Size never exempts this rule.

## suppression-missing-reason

**Flags:** a `disable-next-statement` or `disable-file` comment with no reason, when `requireSuppressionReason` is on (all dialects, error). Off by default.

**Why:** a suppression is a reviewed exception. The reason records why the flagged operation is safe in this migration, for example that a contract step follows a release that stopped using the column. With the option on, a reasonless comment is **not applied**: the findings it would have suppressed are reported as usual, and this finding points at the comment.

**Fix:** put the reason after the rule ids:

```sql
-- drizzle-migration-lint:disable-next-statement drop-column the v2.3 release stopped reading it
ALTER TABLE "users" DROP COLUMN "legacy_name";
```

Any text after the rule ids is the reason. A comment without rule ids suppresses every rule, and all of its text is the reason. Enable the option with `"requireSuppressionReason": true` in `.drizzle-migration-lint.json` or with `--require-suppression-reason`. This finding cannot itself be suppressed by a comment. Its severity can be changed in `rules` like any other; setting it to `off` hides the finding, but reasonless comments are still not applied while the option is on.
