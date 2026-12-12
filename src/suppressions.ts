import { RULE_IDS } from './rules';
import { docsUrlFor } from './rules/docs-url';
import type { Finding, Migration, SqlStatement } from './types';

/** In-SQL suppression directives:
 *
 *   -- drizzle-migration-lint:disable-next-statement <rule-id>[,<id>...] [reason]
 *   -- drizzle-migration-lint:disable-file          <rule-id>[,<id>...] [reason]
 *
 * With no rule ids, every rule is suppressed for the scope. Suppressed
 * findings are marked, not removed — they stay visible in summary counts.
 * With `requireReason`, a directive without a reason is not applied and is
 * reported as `suppression-missing-reason` instead. */
const DIRECTIVE = /--\s*drizzle-migration-lint:(disable-next-statement|disable-file)\b[ \t]*([^\n]*)/i;

export interface Directive {
  kind: 'disable-next-statement' | 'disable-file';
  /** null = all rules. */
  rules: Set<string> | null;
  /** The free text after the rule ids, trimmed; '' when there is none. */
  reason: string;
  line: number;
}

function parseDirectiveBody(rest: string): Pick<Directive, 'rules' | 'reason'> {
  const trimmed = rest.trim();
  // the leading token is a rule-id list only when every comma-part is a known
  // rule id; otherwise it is prose (a reason) and the directive means "all
  // rules". This is how `disable-file drop-table` is told apart from
  // `disable-file because it is intentional`.
  const first = trimmed.split(/\s+/)[0] as string;
  const ids = first.split(',');
  if (first.length > 0 && ids.every((id) => RULE_IDS.has(id))) {
    return { rules: new Set(ids), reason: trimmed.slice(first.length).trim() };
  }
  return { rules: null, reason: trimmed };
}

export function parseDirectives(sql: string): Directive[] {
  const directives: Directive[] = [];
  const lines = sql.split('\n');
  for (const [index, text] of lines.entries()) {
    const match = DIRECTIVE.exec(text);
    if (match) {
      directives.push({
        kind: match[1] as Directive['kind'],
        ...parseDirectiveBody(match[2] as string),
        line: index + 1,
      });
    }
  }
  return directives;
}

function suppresses(rules: Set<string> | null, rule: string): boolean {
  return rules === null || rules.has(rule);
}

/** Start line of the statement that follows `afterLine`, or Infinity if none. */
function nextStatementLine(statements: readonly SqlStatement[], afterLine: number): number {
  let best = Infinity;
  for (const statement of statements) {
    if (statement.line > afterLine && statement.line < best) {
      best = statement.line;
    }
  }
  return best;
}

export interface SuppressionOptions {
  /** Skip (and return) directives that carry no reason. */
  requireReason?: boolean;
}

/** Marks findings suppressed in place per the directives found in the SQL.
 * Returns the directives that were NOT applied because `requireReason` is on
 * and they carry no reason — empty otherwise. */
export function applySuppressions(
  findings: Finding[],
  sql: string,
  statements: readonly SqlStatement[],
  options: SuppressionOptions = {},
): Directive[] {
  const rejected: Directive[] = [];
  for (const directive of parseDirectives(sql)) {
    if (options.requireReason === true && directive.reason.length === 0) {
      rejected.push(directive);
    } else if (directive.kind === 'disable-file') {
      suppressFile(findings, directive.rules);
    } else {
      suppressNextStatement(findings, directive, statements);
    }
  }
  return rejected;
}

/** The finding reported for a directive rejected for lacking a reason. It is
 * never itself suppressible, and it spells out the syntax to fix it. */
export function missingReasonFinding(migration: Migration, directive: Directive): Finding {
  const ids = directive.rules === null ? '<rule-id>[,<rule-id>...]' : [...directive.rules].join(',');
  return {
    rule: 'suppression-missing-reason',
    severity: 'error',
    message:
      `This ${directive.kind} comment gives no reason, and requireSuppressionReason is on, ` +
      'so it was not applied.',
    suggestion: `Add the reason after the rule ids: -- drizzle-migration-lint:${directive.kind} ${ids} <reason>`,
    file: migration.sqlPath,
    line: directive.line,
    migration: migration.id,
    suppressed: false,
    docsUrl: docsUrlFor('suppression-missing-reason'),
  };
}

function suppressFile(findings: Finding[], rules: Set<string> | null): void {
  for (const finding of findings) {
    if (suppresses(rules, finding.rule)) {
      finding.suppressed = true;
    }
  }
}

function suppressNextStatement(
  findings: Finding[],
  directive: Directive,
  statements: readonly SqlStatement[],
): void {
  const start = nextStatementLine(statements, directive.line);
  if (start === Infinity) {
    return;
  }
  const end = nextStatementLine(statements, start);
  for (const finding of findings) {
    if (finding.line >= start && finding.line < end && suppresses(directive.rules, finding.rule)) {
      finding.suppressed = true;
    }
  }
}
