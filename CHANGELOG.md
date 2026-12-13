# Changelog

## 0.6.1 — 2026-12-13

### Fixed

- Structural analysis on drizzle-kit rc.5+ Postgres diff snapshots.
  drizzle-kit 1.0.0-rc.5 (snapshot format 9) and rc.6 (format 10) write only
  the first migration's snapshot in full (`type: "base"`); every later one is
  a `type: "diff"` snapshot carrying `deltas` against its parents. These were
  reported as `unknown-snapshot-version` and every Postgres migration after
  the first lost its snapshot-diff rules (`drop-column`, `drop-table`, the
  renames, ...) and the new-table exemption. Diff snapshots are now rebuilt
  from their parents the way drizzle-kit rebuilds them, merges and renames
  included; a diff that cannot be rebuilt (missing parent, unknown delta,
  conflicting history) gets a `snapshot-chain-broken` or
  `unknown-snapshot-version` diagnostic naming the cause. Format 8 snapshots
  (rc.4 and earlier) are read as before.
- Fixtures are now generated with drizzle-kit 1.0.0-rc.6 / drizzle-orm
  1.0.0-rc.6 (v1 layout) and drizzle-kit 0.31.11 / drizzle-orm 0.45.4 (legacy
  layout, no output change).

## 0.6.0 — 2026-12-12

- New warn-level rules for rolling deploys, where the previous application
  version still runs after the migration has applied:
  - **`drop-index`** (postgres, mysql, sqlite): old code may rely on the index
    for uniqueness, `ON CONFLICT` targets or query plans. On postgres the
    message also notes the `ACCESS EXCLUSIVE` lock of a plain `DROP INDEX`;
    `DROP INDEX CONCURRENTLY` still warns. On mysql, the index backing a
    foreign key dropped in the same migration is not reported twice.
  - **`drop-constraint`** (postgres, mysql): old code may rely on the
    uniqueness, foreign-key or `CHECK` guarantee. Constraints of a table the
    same migration drops are not reported (`drop-table` covers them).
  - **`drop-type`**, **`rename-type`** and **`rename-enum-value`** (postgres).
    `drop-type` names drizzle-kit's enum rebuild (drop and re-create, used to
    remove a value) and `DROP TYPE ... CASCADE`. Types created earlier in the
    same migration are exempt.
  - **`update-without-where`** and **`delete-without-where`** (postgres, mysql,
    sqlite): a top-level `UPDATE`/`DELETE` with no `WHERE` clause on a
    pre-existing table. On mysql and sqlite the statement text is read with
    comments, strings and parenthesised groups skipped. `update-without-where`
    is eligible for table-size exemption.
  - `drop-type` stays quiet on a plain `DROP TYPE` when the columns that used
    the type are dropped or retyped in the same migration, since their own
    rules report them, and says so when no column used the type at all.
  - `rename-type` and `drop-type` say which SQL can break: drizzle's queries
    do not name a type except through the AWS Data API driver.
- New option **`requireSuppressionReason`** (config) /
  **`--require-suppression-reason`** (CLI) / `require-suppression-reason`
  (Action): a suppression comment without a reason is not applied, and a
  `suppression-missing-reason` error at the comment shows the syntax to fix it.
  Off by default.
- `docs/rules.md` has a new section on the expand/contract sequence, with a
  config that makes the contract-step rules fail the run.
- `scripts/fixtures-regen.mjs` orders v1 migration folders by fixture step, so
  two steps generated within the same second no longer swap order.

## 0.5.0 — 2026-10-25

- Node 20 is no longer supported: it reached end-of-life on 2026-04-30 and did
  not receive the 2026-10-21 Node.js security releases. `engines.node` is now
  `>=22`; CI tests Node 22 and 24.
- Releases are published through npm trusted publishing, with provenance as
  before. The repository no longer holds an npm token.

## 0.4.0 — 2026-07-07

- New rule **`recreate-cascade-data-loss`** (sqlite, warn): a SQLite table
  recreate (drizzle-kit's `__new_` rebuild, triggered by an in-place-impossible
  change like a column type change) whose parent has a child referencing it
  `ON DELETE CASCADE` / `SET NULL` / `SET DEFAULT` silently loses child data on
  **Cloudflare D1**, which ignores the `PRAGMA foreign_keys=OFF` guard drizzle-kit
  emits around the rebuild (drizzle-team/drizzle-orm#4938). Standard SQLite and
  libsql/Turso are protected by the guard — turn the rule `off` if you never
  deploy to D1.
- The normalized snapshot now captures foreign keys (referenced table +
  `onDelete`, case-normalized) for both the legacy and v1 artifact formats.

## 0.3.0 — 2026-07-07

- Opt-in live **table-size awareness**: `--db-url` reads on-disk table sizes
  from a live Postgres (read-only, one query) and suppresses the eight
  lock/rewrite rules on tables at or below `--size-threshold` (default `16MB`) —
  the lock is too brief to matter. Off by default; requires `pg` (an optional
  peer, `npm i pg`). Data-loss and rolling-deploy findings (drops, renames,
  truncate, `NOT NULL` without default) are never size-exempted. Configure via
  `introspect` in the config file. Suppressed findings stay visible with the
  table size noted.
- Findings now carry the affected `table` (surfaced in `json`/`sarif` output).

## 0.2.0 — 2026-07-06

- New Postgres rules: `add-unique-constraint` (a `UNIQUE` constraint builds its
  index under `ACCESS EXCLUSIVE` — error; use `CREATE UNIQUE INDEX CONCURRENTLY`
  + `ADD CONSTRAINT ... USING INDEX`) and `add-enum-value` (`ALTER TYPE ... ADD
  VALUE` is restricted inside drizzle's per-migration transaction — warn).
- `--format sarif`: SARIF 2.1.0 output for GitHub code scanning
  (`github/codeql-action/upload-sarif`).
- `explain <rule-id>` command: prints a rule's rationale and safe alternative.
- A reusable GitHub composite Action —
  `uses: rodrigobnogueira/drizzle-migration-lint@v0.2.0`.

## 0.1.1 — 2026-07-06

- Emit a `pg-statements-unparsed` diagnostic (scoped to the migration) when the
  Postgres parser cannot read a migration's SQL, instead of silently skipping
  its statement-level rules. A partly-unchecked migration no longer reads as
  clean. Structural rules still run.
- Add `docs/post-release-validation.md`: a real-database runbook to validate
  each published version (the process that surfaced the fix above).

## 0.1.0 — 2026-07-06

First release.

- Dual-format reader for drizzle-kit artifacts: the v1 per-migration folder
  layout (v8 flat-DDL snapshots, `prevIds` DAG) and the legacy journal layout
  (pg v7 / sqlite v6 / mysql v5 snapshots).
- Snapshot-diff engine with a new-table exemption: operations on tables
  created in the same migration never flag.
- Structural rules (all dialects): `drop-column`, `drop-table`,
  `rename-column`, `rename-table`; SQL-scan `truncate-in-migration`.
- Postgres statement layer via `libpg-query` (the only runtime dependency,
  lazy-loaded): `create-index-non-concurrently`,
  `add-column-not-null-no-default`, `set-not-null`, `alter-column-type` (with
  a safe-widening whitelist), `add-fk-without-not-valid`,
  `add-check-without-not-valid`, `add-primary-key-on-existing-table`,
  `volatile-default-on-add-column`. Falls back to a regex-degraded mode if the
  parser can't load.
- Suppression comments (`disable-next-statement` / `disable-file`).
- Scoping: `--since <git-ref>`, `--all`, and a config `baseline` (+ `baseline`
  command). Squashed/rewritten history fails safe.
- Config file `.drizzle-migration-lint.json` with per-rule severity overrides.
- Reporters: `pretty`, `json`, and `github` (annotations + job summary;
  default under `$GITHUB_ACTIONS`).
