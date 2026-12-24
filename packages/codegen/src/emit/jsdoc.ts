import type { AttributeIr, ChoiceMemberIr, EntityIr } from '../ir/schema.js';
import type { ReverseLinks, Scopes, Selections } from './scopes.js';

/**
 * Opt-in JSDoc for generated members. Off by default: with the option unset, no comment is emitted and the
 * output stays byte-identical. Every value written into a comment comes from metadata, so it passes through `docText` first.
 */

/** Options of the single desired-state calculation that affect emitted text. */
export interface EmitOptions {
  /** Emit JSDoc on generated entity descriptors, columns and option members. Absent or false emits none. */
  readonly jsdoc?: boolean;
  /** The members to emit per table; absent emits every member. */
  readonly selections?: Selections | undefined;
  /** Which one-to-many relationships to emit besides those a selection lists; absent emits every one. */
  readonly reverseLinks?: ReverseLinks | undefined;
  readonly scopes?: Scopes | undefined;
}

/** Longest metadata text written into one comment, in code points (surrogate pairs count once). */
export const JSDOC_TEXT_LIMIT = 200;

/** A surrogate that is not part of a valid pair. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/** C0 and C1 controls, the line and paragraph separators that some parsers treat as line ends, and the byte-order mark. */
const CONTROL_OR_SEPARATOR = new RegExp('[\u0000-\u001F\u007F-\u009F\u2028\u2029\uFEFF]', 'g');

/**
 * Metadata text as one safe comment line, or undefined when nothing printable remains.
 * Comment terminators are escaped, `@` is replaced by the full-width form so no JSDoc tag can start, line separators and controls become spaces,
 * whitespace is collapsed, and text longer than the limit is cut on a code-point boundary with a trailing ellipsis.
 */
export function docText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value
    .normalize('NFC')
    .replace(LONE_SURROGATE, '�')
    .replace(CONTROL_OR_SEPARATOR, ' ')
    .replace(/\*\//g, '*\\/')
    .replace(/@/g, '＠')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length === 0) return undefined;
  const points = Array.from(clean);
  if (points.length <= JSDOC_TEXT_LIMIT) return clean;
  return `${points.slice(0, JSDOC_TEXT_LIMIT - 3).join('').trimEnd()}...`;
}

/** A JSDoc block with the given lines at `indent`, or an empty string when no line survives sanitizing. */
export function commentBlock(lines: readonly (string | undefined)[], indent: string): string {
  const kept = lines.filter((line): line is string => line !== undefined && line.length > 0);
  if (kept.length === 0) return '';
  return `${indent}/**\n${kept.map((line) => `${indent} * ${line}\n`).join('')}${indent} */\n`;
}

/**
 * A labelled line from metadata text: the value is sanitized by `docText` and the fixed prefix is ours. Absent when the IR holds no usable label,
 * so a missing label is omitted rather than replaced with invented text.
 */
function labelLine(prefix: string, value: string | undefined): string | undefined {
  const text = docText(value);
  return text === undefined ? undefined : `${prefix}: ${text}`;
}

/**
 * Comment content. Every comment states facts the IR holds: the logical name, the entity set, the column kind and flags, and the
 * display name and description when the config enabled labels (taken from the requested language only). A missing label is omitted.
 * Choice options fall back to the English label and numeric value. The rule depends on the IR alone, never on the caller.
 */
export function entityLines(entity: EntityIr): (string | undefined)[] {
  const primaryName = entity.primaryNameAttribute === undefined ? undefined : ` Primary name column ${entity.primaryNameAttribute}.`;
  return [
    docText(`Dataverse table ${entity.logicalName}, entity set ${entity.entitySetName}.${primaryName ?? ''}`),
    labelLine('Display name', entity.displayName),
    labelLine('Description', entity.description),
  ];
}

export function primaryKeyLines(entity: EntityIr): (string | undefined)[] {
  return [docText(`Primary key column ${entity.primaryIdAttribute} of table ${entity.logicalName}.`)];
}

export function attributeLines(attribute: AttributeIr): (string | undefined)[] {
  const targets = attribute.targets === undefined || attribute.targets.length === 0 ? '' : ` Lookup to ${attribute.targets.map((target) => target.entity).join(', ')}.`;
  return [
    docText(`Column ${attribute.logicalName} (${attribute.kind}).${attribute.required ? ' Required.' : ''}${targets}`),
    labelLine('Display name', attribute.displayName),
    labelLine('Description', attribute.description),
  ];
}

/** An option's requested-language display name when labels are on, else its English label; the numeric value is always stated. */
export function memberLines(member: ChoiceMemberIr): (string | undefined)[] {
  const label = docText(member.displayName ?? member.label);
  return [docText(label === undefined ? `Option ${member.value}.` : `Option ${label} (${member.value}).`)];
}
