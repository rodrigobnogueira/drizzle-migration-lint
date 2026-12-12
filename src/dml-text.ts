import { parseTableRef } from './identifiers';
import type { SqlStatement } from './types';

/** A top-level `UPDATE` or `DELETE` found in statement text, for the dialects
 * without a real parser (mysql, sqlite). */
export interface TextDml {
  kind: 'UPDATE' | 'DELETE';
  /** Identity of the target table, or null when the target could not be read. */
  table: string | null;
  /** Whether the statement has a `WHERE` clause of its own. */
  hasWhere: boolean;
  /** 1-based line in the migration file. */
  line: number;
}

interface Token {
  /** Upper-cased for words; the raw text (quotes kept) for quoted identifiers. */
  text: string;
  kind: 'word' | 'quoted' | 'dot' | 'comma' | 'semicolon' | 'other';
  offset: number;
}

const WORD_START = /[A-Za-z_]/;
const WORD_PART = /[A-Za-z0-9_$]/;

/** Skips a quoted run starting at `start` (the opening quote). A doubled quote
 * escapes itself in every dialect; mysql also accepts a backslash escape inside
 * string literals. Returns the index just past the closing quote. */
function skipQuoted(text: string, start: number, close: string, backslash: boolean): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (backslash && ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === close) {
      if (text[i + 1] === close) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return text.length;
}

/** One lexical step: where it ends, the token it produced (if any), and how it
 * changes the parenthesis depth. */
interface Step {
  end: number;
  token?: Omit<Token, 'offset'>;
  depth?: 1 | -1;
}

const PUNCTUATION: Record<string, Token['kind']> = { '.': 'dot', ',': 'comma', ';': 'semicolon' };

function endOfLine(text: string, from: number): number {
  const end = text.indexOf('\n', from);
  return end === -1 ? text.length : end + 1;
}

function blockCommentEnd(text: string, from: number): number {
  const end = text.indexOf('*/', from + 2);
  return end === -1 ? text.length : end + 2;
}

/** `"ident"`, `` `ident` `` (mysql) and `[ident]` (sqlite). */
function quotedIdentifier(text: string, from: number): Step {
  const open = text[from] as string;
  const end = open === '[' ? bracketEnd(text, from) : skipQuoted(text, from, open, false);
  return { end, token: { text: text.slice(from, end), kind: 'quoted' } };
}

function bracketEnd(text: string, from: number): number {
  const close = text.indexOf(']', from);
  return close === -1 ? text.length : close + 1;
}

function word(text: string, from: number): Step {
  let end = from + 1;
  while (end < text.length && WORD_PART.test(text[end] as string)) {
    end += 1;
  }
  return { end, token: { text: text.slice(from, end).toUpperCase(), kind: 'word' } };
}

function comment(text: string, from: number): number | null {
  const ch = text[from];
  const next = text[from + 1];
  if ((ch === '-' && next === '-') || ch === '#') {
    return endOfLine(text, from);
  }
  return ch === '/' && next === '*' ? blockCommentEnd(text, from) : null;
}

function step(text: string, from: number): Step {
  const ch = text[from] as string;
  const commentEnd = comment(text, from);
  if (commentEnd !== null) {
    return { end: commentEnd };
  }
  if (ch === "'") {
    return { end: skipQuoted(text, from, "'", true) };
  }
  if (ch === '"' || ch === '`' || ch === '[') {
    return quotedIdentifier(text, from);
  }
  if (ch === '(' || ch === ')') {
    return { end: from + 1, depth: ch === '(' ? 1 : -1 };
  }
  if (WORD_START.test(ch)) {
    return word(text, from);
  }
  if (/\s/.test(ch)) {
    return { end: from + 1 };
  }
  return { end: from + 1, token: { text: ch, kind: PUNCTUATION[ch] ?? 'other' } };
}

/** Tokens at parenthesis depth 0. String literals, comments and everything
 * inside parentheses (subqueries, function arguments, CTE bodies) are skipped,
 * so a `WHERE` there does not count as the statement's own. */
export function topLevelTokens(text: string): Token[] {
  const tokens: Token[] = [];
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const { end, token, depth: change } = step(text, i);
    if (token !== undefined && depth === 0) {
      tokens.push({ ...token, offset: i });
    }
    depth = Math.max(0, depth + (change ?? 0));
    i = end;
  }
  return tokens;
}

/** mysql `UPDATE LOW_PRIORITY IGNORE t`, `DELETE QUICK FROM t`; sqlite
 * `UPDATE OR REPLACE t`. */
const MODIFIERS = new Set(['LOW_PRIORITY', 'IGNORE', 'QUICK', 'OR', 'ROLLBACK', 'ABORT', 'REPLACE', 'FAIL']);

/** Words that start the clause after the target, never a table name. */
const CLAUSE_WORDS = new Set(['SET', 'WHERE', 'FROM', 'JOIN', 'USING', 'LIMIT', 'ORDER', 'RETURNING']);

/** Reads a possibly qualified table name starting at `start`; returns its
 * identity, or null when the tokens there are not a name. */
function tableAt(tokens: readonly Token[], start: number): string | null {
  const parts: string[] = [];
  let i = start;
  while (i < tokens.length) {
    const token = tokens[i] as Token;
    if (token.kind === 'other' || token.kind === 'dot' || token.kind === 'comma' || CLAUSE_WORDS.has(token.text)) {
      break; // `UPDATE (SELECT ...) SET`: the parenthesised target is skipped, so SET comes next
    }
    parts.push(token.kind === 'word' ? token.text.toLowerCase() : token.text);
    if (tokens[i + 1]?.kind !== 'dot') {
      break;
    }
    i += 2;
  }
  return parts.length === 0 ? null : parseTableRef(parts.join('.'));
}

function readDml(tokens: readonly Token[]): Omit<TextDml, 'line'> | null {
  // `WITH cte AS (...) UPDATE ...`: the CTE bodies are parenthesised, so the
  // first top-level UPDATE/DELETE word is the statement's own.
  const startIndex = tokens[0]?.text === 'WITH' ? tokens.findIndex((token) => token.text === 'UPDATE' || token.text === 'DELETE') : 0;
  const head = tokens[startIndex];
  if (head === undefined || head.kind !== 'word' || (head.text !== 'UPDATE' && head.text !== 'DELETE')) {
    return null;
  }
  let i = startIndex + 1;
  while (tokens[i]?.kind === 'word' && MODIFIERS.has(tokens[i]?.text as string)) {
    i += 1;
  }
  if (head.text === 'DELETE' && tokens[i]?.text === 'FROM') {
    i += 1;
  }
  // mysql multi-table `DELETE t1 FROM t1 JOIN ...` names the target before FROM.
  const table = tableAt(tokens, i);
  const hasWhere = tokens.slice(i).some((token) => token.kind === 'word' && token.text === 'WHERE');
  return { kind: head.text, table, hasWhere };
}

/** Every top-level UPDATE/DELETE in a statement's text, split on top-level
 * semicolons, because a custom migration may hold several statements between
 * two breakpoints. */
export function textDmlStatements(statement: SqlStatement): TextDml[] {
  const found: TextDml[] = [];
  let current: Token[] = [];
  const flush = (): void => {
    const first = current[0];
    const dml = first === undefined ? null : readDml(current);
    if (dml !== null && first !== undefined) {
      const line = statement.line + (statement.text.slice(0, first.offset).match(/\n/g)?.length ?? 0);
      found.push({ ...dml, line });
    }
    current = [];
  };
  for (const token of topLevelTokens(statement.text)) {
    if (token.kind === 'semicolon') {
      flush();
    } else {
      current.push(token);
    }
  }
  flush();
  return found;
}
