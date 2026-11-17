/**
 * Bounded parser for `sql.raw`: the constrained read-only subset only. The text is tokenized, parsed against the
 * registered descriptors and re-rendered from tokens, so the statement that is sent is exactly the one that was
 * validated. Comments, statement separators, quoted identifiers, variables, `*`, subqueries and any function other
 * than the five aggregates are rejected. Errors carry positions only, never SQL text or literal values.
 */
import { registryOf, type DescriptorView } from '../read/descriptor.js';
import { queryError, SAFE_IDENTIFIER } from '../read/errors.js';
import { MAX_SQL_CHARS, RESERVED } from './builder.js';

const MAX_TOKENS = 4_000;
const MAX_DEPTH = 16;
const MAX_LIST = 1_000;
const MAX_STRING = 4_000;
const MAX_SOURCES = 16;
const MAX_SELECT = 100;
const ALIAS = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const AGGREGATES = new Set(['count', 'sum', 'avg', 'min', 'max']);
const COMPARISONS = new Set(['=', '<>', '!=', '<', '<=', '>', '>=']);

interface Token { readonly type: 'word' | 'string' | 'number' | 'symbol'; readonly value: string; readonly at: number }
export interface RawSqlPlan {
  /** Normalized statement text (keywords upper-cased, whitespace collapsed). */
  readonly text: string;
  readonly aliases: readonly string[];
}

function reject(code: string, message: string, at?: number): never {
  throw queryError(code, message, at === undefined ? [] : [`position ${at}`], 'sql');
}

function tokenize(text: string): readonly Token[] {
  if (typeof text !== 'string' || text.length === 0) return reject('SQL_RAW_INVALID', 'The SQL text must be a non-empty string.');
  if (text.length > MAX_SQL_CHARS) return reject('SQL_TOO_LARGE', 'The SQL text is too large.');
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') { index += 1; continue; }
    if (tokens.length >= MAX_TOKENS) return reject('SQL_TOO_LARGE', 'The SQL text has too many tokens.', index);
    if (char === "'") {
      let value = '';
      let cursor = index + 1;
      for (;;) {
        if (cursor >= text.length) return reject('SQL_RAW_REJECTED', 'A string literal is not terminated.', index);
        const current = text.charAt(cursor);
        if (current === "'") {
          if (text.charAt(cursor + 1) === "'") { value += "'"; cursor += 2; continue; }
          cursor += 1;
          break;
        }
        if (current.charCodeAt(0) < 0x20 || current === '\u007f') return reject('SQL_RAW_REJECTED', 'A string literal contains a control character.', cursor);
        value += current;
        cursor += 1;
        if (value.length > MAX_STRING) return reject('SQL_RAW_REJECTED', 'A string literal is too long.', index);
      }
      tokens.push({ type: 'string', value, at: index });
      index = cursor;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(index, index + 80));
    if (word) { tokens.push({ type: 'word', value: word[0], at: index }); index += word[0].length; continue; }
    const number = /^\d+(?:\.\d+)?/.exec(text.slice(index, index + 80));
    if (number) {
      if (number[0].replace('.', '').length > 38) return reject('SQL_RAW_REJECTED', 'A numeric literal is too long.', index);
      tokens.push({ type: 'number', value: number[0], at: index });
      index += number[0].length;
      continue;
    }
    const pair = text.slice(index, index + 2);
    if (pair === '<=' || pair === '>=' || pair === '<>' || pair === '!=') { tokens.push({ type: 'symbol', value: pair, at: index }); index += 2; continue; }
    if ('(),.=<>*-'.includes(char)) {
      if (char === '-' && text.charAt(index + 1) === '-') return reject('SQL_RAW_REJECTED', 'Comments are not accepted.', index);
      tokens.push({ type: 'symbol', value: char, at: index });
      index += 1;
      continue;
    }
    return reject('SQL_RAW_REJECTED', 'The SQL text has an unsupported character.', index);
  }
  return tokens;
}

interface Source { readonly alias: string; readonly descriptor: DescriptorView }

/** The value category of a column for join equality: identifiers (guid and lookup) compare with each other, numbers with numbers, everything else only with its own kind. */
function kindOf(source: Source, column: string): string {
  if (column === source.descriptor.header.primaryIdField) return 'id';
  const kind = Object.hasOwn(source.descriptor.fields, column) ? (source.descriptor.fields[column] as { readonly kind: string }).kind : 'unknown';
  return kind === 'guid' || kind === 'lookup' ? 'id' : kind === 'integer' || kind === 'bigint' || kind === 'decimal' || kind === 'money' || kind === 'double' ? 'number' : kind;
}
const comparable = (left: string, right: string): boolean => left === right && left !== 'unknown';
/** DATEADD parts; the documentation shows only `day`, the others are bounded here and validated by the service. */
const DATE_PARTS = new Set(['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second']);
const MAX_DATE_NESTING = 4;

class Parser {
  private cursor = 0;
  private depth = 0;
  private nodes = 0;
  private readonly sources: Source[] = [];
  private readonly out: string[] = [];
  private readonly aliases: string[] = [];
  private readonly registry: ReturnType<typeof registryOf>;
  constructor(private readonly tokens: readonly Token[], entities: Readonly<Record<string, unknown>>, private readonly root: string) {
    this.registry = registryOf(entities);
  }

  private peek(offset = 0): Token | undefined { return this.tokens[this.cursor + offset]; }
  private at(): number { return this.peek()?.at ?? 0; }
  private isWord(word: string, offset = 0): boolean { const token = this.peek(offset); return token?.type === 'word' && token.value.toLowerCase() === word; }
  private isSymbol(symbol: string): boolean { const token = this.peek(); return token?.type === 'symbol' && token.value === symbol; }
  private take(): Token { const token = this.peek(); if (!token) return reject('SQL_RAW_REJECTED', 'The SQL text ends unexpectedly.'); this.cursor += 1; return token; }
  private word(word: string): void { if (!this.isWord(word)) reject('SQL_RAW_REJECTED', `Expected ${word.toUpperCase()}.`, this.at()); this.cursor += 1; this.out.push(word.toUpperCase()); }
  private symbol(symbol: string): void { if (!this.isSymbol(symbol)) reject('SQL_RAW_REJECTED', `Expected ${symbol}.`, this.at()); this.cursor += 1; }
  private node(): void { this.nodes += 1; if (this.nodes > 500) reject('SQL_TOO_LARGE', 'The SQL condition is too large.', this.at()); }
  private identifier(): Token {
    const token = this.take();
    if (token.type !== 'word' || !SAFE_IDENTIFIER.test(token.value)) return reject('SQL_RAW_REJECTED', 'An identifier was expected.', token.at);
    return token;
  }
  private newAlias(): string {
    const token = this.identifier();
    if (!ALIAS.test(token.value) || RESERVED.has(token.value.toLowerCase())) return reject('SQL_RAW_REJECTED', 'The alias is not acceptable.', token.at);
    return token.value;
  }
  private entity(token: Token): DescriptorView {
    const descriptor = this.registry.descriptor(token.value);
    if (!descriptor) return reject('SQL_RAW_ENTITY_UNKNOWN', 'The entity is not in the registered schema.', token.at);
    return descriptor;
  }

  parse(): RawSqlPlan {
    this.word('select');
    if (this.isWord('distinct')) this.word('distinct');
    this.selectList();
    this.word('from');
    const rootToken = this.identifier();
    if (rootToken.value !== this.root) reject('SQL_RAW_ROOT_MISMATCH', 'The FROM entity must be the entity option.', rootToken.at);
    this.out.push(rootToken.value);
    this.source(rootToken);
    while (this.isWord('inner') || this.isWord('left')) this.join();
    // The select list precedes FROM, so its references resolve once every source is known.
    for (const resolve of this.deferred) resolve();
    this.deferred.length = 0;
    if (this.isWord('where')) { this.word('where'); this.predicate(); }
    if (this.isWord('group')) {
      this.word('group'); this.word('by');
      this.commaList(() => this.out.push(this.reference(false)));
    }
    if (this.isWord('order')) {
      this.word('order'); this.word('by');
      this.commaList(() => {
        this.out.push(this.reference(false));
        if (this.isWord('asc')) this.word('asc'); else if (this.isWord('desc')) this.word('desc');
      });
    }
    if (this.cursor !== this.tokens.length) reject('SQL_RAW_REJECTED', 'Unexpected text after the statement.', this.at());
    return Object.freeze({ text: this.render(), aliases: Object.freeze([...this.aliases]) });
  }

  private render(): string {
    let text = '';
    for (const part of this.out) {
      const glue = text === '' || part === ',' || part === ')' || part === '.' || text.endsWith('(') || text.endsWith('.') ? '' : ' ';
      text += glue + part;
    }
    return text;
  }

  private commaList(item: () => void): void {
    let count = 0;
    for (;;) {
      item();
      count += 1;
      if (count > MAX_LIST) reject('SQL_TOO_LARGE', 'A list is too long.', this.at());
      if (!this.isSymbol(',')) return;
      this.cursor += 1;
      this.out.push(',');
    }
  }

  /** The select list is parsed before the sources exist, so references are checked once FROM and JOIN are known. */
  private readonly deferred: (() => void)[] = [];
  /** While an additional JOIN ... ON filter is parsed, only columns of the joined table may be referenced. */
  private onlySource: Source | undefined;
  private selectList(): void {
    let count = 0;
    this.commaList(() => {
      count += 1;
      if (count > MAX_SELECT) reject('SQL_TOO_LARGE', 'The select list is too long.', this.at());
      const token = this.peek();
      if (token?.type === 'symbol' && token.value === '*') reject('SQL_RAW_REJECTED', 'Select explicit columns; * is not accepted.', token.at);
      if (token?.type === 'word' && AGGREGATES.has(token.value.toLowerCase()) && this.peek(1)?.value === '(') {
        this.cursor += 2;
        const name = token.value.toUpperCase();
        if (this.isSymbol('*')) {
          if (name !== 'COUNT') reject('SQL_RAW_REJECTED', 'Only COUNT accepts *.', this.at());
          this.cursor += 1;
          this.out.push('COUNT(*)');
        } else {
          const reference = this.referenceDeferred();
          const index = this.out.length;
          this.out.push('');
          this.deferred.push(() => { this.out[index] = `${name}(${reference()})`; });
        }
        this.symbol(')');
      } else {
        const reference = this.referenceDeferred();
        const index = this.out.length;
        this.out.push('');
        this.deferred.push(() => { this.out[index] = reference(); });
      }
      if (this.isWord('as')) {
        this.word('as');
        const alias = this.newAlias();
        if (this.aliases.includes(alias)) reject('SQL_RAW_REJECTED', 'A result name is repeated.', this.at());
        this.aliases.push(alias);
        this.out.push(alias);
      } else {
        reject('SQL_RAW_REJECTED', 'Every selected expression needs AS <name>.', this.at());
      }
    });
  }

  private source(token: Token): void {
    if (this.sources.length >= MAX_SOURCES) reject('SQL_TOO_LARGE', 'Too many joined sources.', token.at);
    this.word('as');
    const alias = this.newAlias();
    if (this.sources.some((source) => source.alias === alias)) reject('SQL_RAW_REJECTED', 'A source alias is repeated.', this.at());
    this.out.push(alias);
    this.sources.push({ alias, descriptor: this.entity(token) });
  }

  private join(): void {
    const left = this.isWord('left');
    this.word(left ? 'left' : 'inner');
    if (left && this.isWord('outer')) this.cursor += 1;
    this.word('join');
    const token = this.identifier();
    this.out.push(token.value);
    this.source(token);
    const target = this.sources[this.sources.length - 1] as Source;
    this.word('on');
    const first = this.joinSide(target);
    this.symbol('=');
    const second = this.joinSide(target);
    this.out.push(`${first.text} = ${second.text}`);
    // Microsoft: the ON clause equates one column of each table; any related columns qualify, not only a lookup of the generated schema (a manual equijoin).
    if (first.source === second.source || (first.source !== target && second.source !== target)) reject('SQL_RAW_JOIN_INVALID', 'A join must equate a joined column with a column of an earlier source.', this.at());
    if (!comparable(first.kind, second.kind)) reject('SQL_RAW_JOIN_INVALID', 'The joined columns are not of comparable kinds.', this.at());
    // Additional ON filters: AND-combined with the equality and on the joined table only (a parenthesized OR group is one filter).
    this.onlySource = target;
    while (this.isWord('and')) { this.word('and'); this.negation(); }
    this.onlySource = undefined;
  }

  private joinSide(target: Source): { readonly text: string; readonly source: Source; readonly name: string; readonly kind: string } {
    const first = this.identifier();
    if (!this.isSymbol('.')) return reject('SQL_RAW_REJECTED', 'Join conditions need alias.column.', first.at);
    this.cursor += 1;
    const column = this.identifier();
    const source = this.sources.find((candidate) => candidate.alias === first.value);
    if (!source) return reject('SQL_RAW_REJECTED', 'A join condition names an unknown alias.', first.at);
    void target;
    return { text: this.resolve(first, column), source, name: column.value, kind: kindOf(source, column.value) };
  }

  private referenceDeferred(): () => string {
    const first = this.identifier();
    let qualifier: Token | undefined;
    let column = first;
    if (this.isSymbol('.')) { this.cursor += 1; qualifier = first; column = this.identifier(); }
    return () => this.resolve(qualifier, column);
  }

  private reference(_deferred: boolean): string { return this.referenceDeferred()(); }

  private resolve(qualifier: Token | undefined, column: Token): string {
    const source = qualifier ? this.sources.find((candidate) => candidate.alias === qualifier.value) : (this.sources.length === 1 ? this.sources[0] : undefined);
    if (!source) return reject('SQL_RAW_REJECTED', 'A column reference needs a known alias.', (qualifier ?? column).at);
    if (this.onlySource !== undefined && source !== this.onlySource) return reject('SQL_RAW_JOIN_INVALID', 'An ON filter must apply to the joined table.', (qualifier ?? column).at);
    const { descriptor } = source;
    const field = Object.hasOwn(descriptor.fields, column.value) ? descriptor.fields[column.value] : undefined;
    const usable = column.value === descriptor.header.primaryIdField || (field !== undefined && field.read === true && field.kind !== 'multichoice');
    if (!usable) return reject('SQL_RAW_COLUMN_UNKNOWN', 'The column is not a readable column of the entity.', column.at);
    return `${source.alias}.${column.value}`;
  }

  /* ---------- predicates ---------- */
  private predicate(): void {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) reject('SQL_TOO_LARGE', 'The SQL condition is nested too deeply.', this.at());
    for (;;) {
      this.conjunction();
      if (!this.isWord('or')) break;
      this.word('or');
    }
    this.depth -= 1;
  }

  private conjunction(): void {
    for (;;) {
      this.negation();
      if (!this.isWord('and')) return;
      this.word('and');
    }
  }

  private negation(): void {
    this.node();
    if (this.isWord('not')) {
      this.word('not');
      this.depth += 1;
      if (this.depth > MAX_DEPTH) reject('SQL_TOO_LARGE', 'The SQL condition is nested too deeply.', this.at());
      this.negation();
      this.depth -= 1;
      return;
    }
    if (this.isSymbol('(')) {
      this.cursor += 1;
      this.out.push('(');
      this.predicate();
      this.symbol(')');
      this.out.push(')');
      return;
    }
    this.out.push(this.reference(false));
    const token = this.take();
    if (token.type === 'symbol' && COMPARISONS.has(token.value)) {
      this.out.push(token.value);
      this.literal();
    } else if (token.type === 'word' && (token.value.toLowerCase() === 'like' || (token.value.toLowerCase() === 'not' && this.isWord('like')))) {
      if (token.value.toLowerCase() === 'not') { this.cursor += 1; this.out.push('NOT LIKE'); } else this.out.push('LIKE');
      if (this.peek()?.type !== 'string') reject('SQL_RAW_REJECTED', 'LIKE needs a string pattern.', this.at());
      this.literal();
    } else if (token.type === 'word' && token.value.toLowerCase() === 'between') {
      this.out.push('BETWEEN');
      this.literal();
      this.word('and');
      this.literal();
    } else if (token.type === 'word' && (token.value.toLowerCase() === 'in' || (token.value.toLowerCase() === 'not' && this.isWord('in')))) {
      if (token.value.toLowerCase() === 'not') { this.cursor += 1; this.out.push('NOT IN'); } else this.out.push('IN');
      this.symbol('(');
      this.out.push('(');
      this.commaList(() => this.literal());
      this.symbol(')');
      this.out.push(')');
    } else if (token.type === 'word' && token.value.toLowerCase() === 'is') {
      this.out.push('IS');
      if (this.isWord('not')) this.word('not');
      this.word('null');
    } else {
      reject('SQL_RAW_REJECTED', 'Expected a comparison, LIKE, IN, BETWEEN or IS [NOT] NULL.', token.at);
    }
  }

  /** `DATEADD(part, integer, <string literal | GETUTCDATE() | DATEADD(...)>)` or `GETUTCDATE()`: the only functions, valid as values only, never on a column. */
  private dateExpression(nesting = 0): string {
    if (nesting >= MAX_DATE_NESTING) return reject('SQL_RAW_REJECTED', 'Date functions are nested too deeply.', this.at());
    const name = this.identifier();
    if (name.value.toLowerCase() === 'getutcdate') { this.symbol('('); this.symbol(')'); return 'GETUTCDATE()'; }
    this.symbol('(');
    const part = this.identifier();
    if (!DATE_PARTS.has(part.value.toLowerCase())) return reject('SQL_RAW_REJECTED', 'The DATEADD part is not supported.', part.at);
    this.symbol(',');
    const negative = this.isSymbol('-');
    if (negative) this.cursor += 1;
    const amount = this.take();
    if (amount.type !== 'number' || !/^\d{1,9}$/.test(amount.value)) return reject('SQL_RAW_REJECTED', 'DATEADD needs a whole number of at most nine digits.', amount.at);
    this.symbol(',');
    const next = this.peek();
    let operand: string;
    if (next?.type === 'string') { this.cursor += 1; operand = `'${next.value.replace(/'/g, "''")}'`; }
    else if (next?.type === 'word' && ['dateadd', 'getutcdate'].includes(next.value.toLowerCase())) operand = this.dateExpression(nesting + 1);
    else return reject('SQL_RAW_REJECTED', 'DATEADD applies to a literal or date function, not a column.', this.at());
    this.symbol(')');
    return `DATEADD(${part.value.toLowerCase()}, ${negative ? '-' : ''}${amount.value}, ${operand})`;
  }

  private literal(): void {
    const word = this.peek();
    if (word?.type === 'word' && ['dateadd', 'getutcdate'].includes(word.value.toLowerCase())) { this.out.push(this.dateExpression()); return; }
    const token = this.take();
    if (token.type === 'string') { this.out.push(`'${token.value.replace(/'/g, "''")}'`); return; }
    if (token.type === 'number') { this.out.push(token.value); return; }
    if (token.type === 'symbol' && token.value === '-' && this.peek()?.type === 'number') { this.out.push(`-${this.take().value}`); return; }
    reject('SQL_RAW_REJECTED', 'A literal was expected.', token.at);
  }
}

/** Validates `text` against the registered schema and returns the normalized statement and its result names. */
export function parseRawSql(text: string, entities: Readonly<Record<string, unknown>>, rootLogicalName: string): RawSqlPlan {
  return new Parser(tokenize(text), entities, rootLogicalName).parse();
}
