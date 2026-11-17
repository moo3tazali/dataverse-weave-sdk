/**
 * A deliberately narrow reader for the CSDL and FormXML documents codegen consumes. It is not a general XML framework: it accepts the subset a Dataverse `$metadata`
 * or form definition needs (elements, attributes, text, comments, CDATA, namespace prefixes) and rejects everything else, so a hostile or
 * malformed document fails closed instead of being interpreted.
 *
 * Rejected on purpose: DOCTYPE and any DTD, ENTITY declarations and every entity reference beyond the five predefined ones and numeric
 * character references (no expansion, so no billion-laughs or external-entity risk), processing instructions other than a single leading
 * XML declaration, non-UTF-8 declarations, unbound prefixes and anything beyond the size, depth, element and attribute bounds. Nothing
 * here resolves a URL, reads a file or touches the network. The scanner is linear and iterative (no recursion), so depth cannot exhaust the stack.
 */
import { fail } from '../errors.js';

export const XML_LIMITS = Object.freeze({
  /** Characters of source text (the caller bounds bytes before decoding). */
  maxChars: 96 * 1024 * 1024,
  maxDepth: 64,
  maxElements: 4_000_000,
  maxAttributesPerElement: 64,
  maxNameChars: 256,
  maxAttributeChars: 16 * 1024,
});

/** Per-document-kind policy: how failures are named and how large a document may be. The scanner itself is shared and identical. */
export interface XmlProfile {
  /** Human label used in messages ("CSDL", "FormXML"). */
  readonly label: string;
  /** Stable error-code prefix; codes are `<prefix>_MALFORMED`, `_DOCTYPE_REJECTED`, `_ENTITY_REJECTED` and `_TOO_LARGE`. */
  readonly prefix: string;
  readonly area: 'metadata' | 'configuration';
  readonly maxChars: number;
  readonly maxElements: number;
  /** Keep the decoded character data of each element (trimmed, CDATA included). Off for CSDL, where it is never read. */
  readonly captureText: boolean;
}

export const CSDL_PROFILE: XmlProfile = Object.freeze({ label: 'CSDL', prefix: 'CODEGEN_CSDL', area: 'metadata', maxChars: XML_LIMITS.maxChars, maxElements: XML_LIMITS.maxElements, captureText: false });
/** A FormXML export is a few hundred KiB at most in practice; the bounds are far below the CSDL ones. */
export const FORMXML_PROFILE: XmlProfile = Object.freeze({ label: 'FormXML', prefix: 'CODEGEN_FORMXML', area: 'configuration', maxChars: 8 * 1024 * 1024, maxElements: 200_000, captureText: true });

export interface XmlElement {
  /** Resolved namespace URI of the element ('' when it has none). */
  readonly ns: string;
  /** Local name without prefix. */
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  /** Trimmed character data when the profile captures text; otherwise ''. */
  readonly text: string;
  /** 1-based source position of the start tag, for diagnostics. */
  readonly line: number;
  readonly column: number;
}

const NAME_START = /[A-Za-z_]/;
const NAME_CHAR = /[A-Za-z0-9_.-]/;
const PREDEFINED: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const XML_NS = 'http://www.w3.org/XML/1998/namespace';

const bad = (profile: XmlProfile, code: string, text: string, offset: number, reason: string) => {
  let line = 1;
  let column = 1;
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) { line += 1; column = 1; } else column += 1;
  }
  return fail(profile.area, code, `The ${profile.label} document is not acceptable at line ${line}, column ${column}: ${reason}.`);
};

function isXmlChar(point: number): boolean {
  return point === 0x9 || point === 0xa || point === 0xd || (point >= 0x20 && point <= 0xd7ff) || (point >= 0xe000 && point <= 0xfffd) || (point >= 0x10000 && point <= 0x10ffff);
}

/** Validates entity references in character data / attribute values and returns the decoded text. */
function decodeText(profile: XmlProfile, source: string, base: number, containing: string): string {
  if (!containing.includes('&')) return containing;
  let result = '';
  let cursor = 0;
  for (;;) {
    const amp = containing.indexOf('&', cursor);
    if (amp === -1) return result + containing.slice(cursor);
    result += containing.slice(cursor, amp);
    const semi = containing.indexOf(';', amp);
    if (semi === -1 || semi - amp > 12) throw bad(profile, `${profile.prefix}_ENTITY_REJECTED`, source, base + amp, 'an entity reference is not terminated');
    const reference = containing.slice(amp + 1, semi);
    if (Object.hasOwn(PREDEFINED, reference)) result += PREDEFINED[reference];
    else if (/^#[0-9]{1,7}$/.test(reference) || /^#x[0-9A-Fa-f]{1,6}$/.test(reference)) {
      const point = reference.startsWith('#x') ? Number.parseInt(reference.slice(2), 16) : Number.parseInt(reference.slice(1), 10);
      if (!isXmlChar(point)) throw bad(profile, `${profile.prefix}_ENTITY_REJECTED`, source, base + amp, 'a character reference is outside the XML character range');
      result += String.fromCodePoint(point);
    } else throw bad(profile, `${profile.prefix}_ENTITY_REJECTED`, source, base + amp, 'only the predefined and numeric character references are supported; entity declarations and references are rejected');
    cursor = semi + 1;
  }
}

interface Open {
  readonly prefix: string;
  readonly local: string;
  readonly ns: string;
  readonly declarations: ReadonlyMap<string, string>;
  readonly attributes: Record<string, string>;
  readonly children: XmlElement[];
  text: string;
  readonly line: number;
  readonly column: number;
}

function isWhitespace(code: number): boolean { return code === 0x20 || code === 0x9 || code === 0xa || code === 0xd; }

/** Parses a bounded CSDL or FormXML document into an element tree. Throws a `CodegenError` (area `metadata`) with a source-local position. */
export function readXml(input: string, profile: XmlProfile = CSDL_PROFILE): XmlElement {
  if (input.length > profile.maxChars) throw fail(profile.area, `${profile.prefix}_TOO_LARGE`, `The ${profile.label} document exceeds the supported size.`);
  const source = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const length = source.length;
  let pos = 0;
  let elements = 0;
  let cursorOffset = 0;
  let cursorLine = 1;
  let cursorLineStart = 0;
  let root: XmlElement | undefined;
  const stack: Open[] = [];

  const skipWhitespace = (): void => { while (pos < length && isWhitespace(source.charCodeAt(pos))) pos += 1; };
  const readName = (limit: string): string => {
    const start = pos;
    if (pos >= length || !(NAME_START.test(source[pos] as string))) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, `${limit} name expected`);
    pos += 1;
    while (pos < length && (NAME_CHAR.test(source[pos] as string) || source[pos] === ':')) {
      pos += 1;
      if (pos - start > XML_LIMITS.maxNameChars) throw bad(profile, `${profile.prefix}_MALFORMED`, source, start, 'a name is too long');
    }
    return source.slice(start, pos);
  };
  const skipComment = (): void => {
    const end = source.indexOf('-->', pos + 4);
    if (end === -1) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'a comment is not terminated');
    const body = source.slice(pos + 4, end);
    if (body.includes('--')) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'a comment contains a double hyphen');
    pos = end + 3;
  };

  // Optional XML declaration, only at the very start.
  if (source.startsWith('<?xml') && (isWhitespace(source.charCodeAt(5)) || source.startsWith('?>', 5))) {
    const end = source.indexOf('?>', 5);
    if (end === -1) throw bad(profile, `${profile.prefix}_MALFORMED`, source, 0, 'the XML declaration is not terminated');
    const declaration = source.slice(5, end);
    const encoding = /\bencoding\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(declaration);
    const label = (encoding?.[1] ?? encoding?.[2])?.toLowerCase();
    if (label !== undefined && label !== 'utf-8') throw bad(profile, `${profile.prefix}_MALFORMED`, source, 0, 'only UTF-8 is supported');
    pos = end + 2;
  }

  while (pos < length) {
    const lt = source.indexOf('<', pos);
    const textEnd = lt === -1 ? length : lt;
    if (textEnd > pos) {
      const text = source.slice(pos, textEnd);
      if (stack.length === 0) {
        if (/\S/.test(text)) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'text outside the root element');
      } else {
        if (text.includes(']]>')) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'a CDATA terminator appears in character data');
        const decoded = decodeText(profile, source, pos, text);
        if (profile.captureText) (stack[stack.length - 1] as Open).text += decoded;
        for (let index = 0; index < text.length; index += 1) {
          const code = text.charCodeAt(index);
          if (code < 0x20 && !isWhitespace(code)) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos + index, 'a control character appears in character data');
        }
      }
    }
    if (lt === -1) break;
    pos = lt;
    if (source.startsWith('<!--', pos)) { skipComment(); continue; }
    if (source.startsWith('<![CDATA[', pos)) {
      if (stack.length === 0) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'CDATA outside the root element');
      const end = source.indexOf(']]>', pos + 9);
      if (end === -1) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'a CDATA section is not terminated');
      if (profile.captureText) (stack[stack.length - 1] as Open).text += source.slice(pos + 9, end);
      pos = end + 3;
      continue;
    }
    if (source.startsWith('<!DOCTYPE', pos) || source.startsWith('<!doctype', pos)) throw bad(profile, `${profile.prefix}_DOCTYPE_REJECTED`, source, pos, 'a DOCTYPE or DTD is not allowed');
    if (source.startsWith('<!', pos)) throw bad(profile, `${profile.prefix}_DOCTYPE_REJECTED`, source, pos, 'a declaration (DTD or entity) is not allowed');
    if (source.startsWith('<?', pos)) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'processing instructions are not allowed');

    if (source.charCodeAt(pos + 1) === 0x2f) {
      // End tag.
      pos += 2;
      const name = readName('end tag');
      skipWhitespace();
      if (source.charCodeAt(pos) !== 0x3e) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'an end tag is not closed');
      pos += 1;
      const open = stack.pop();
      if (!open || `${open.prefix === '' ? '' : `${open.prefix}:`}${open.local}` !== name) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'an end tag does not match its start tag');
      const element: XmlElement = Object.freeze({ ns: open.ns, name: open.local, attributes: Object.freeze(open.attributes), children: Object.freeze(open.children), text: open.text.trim(), line: open.line, column: open.column });
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(element); else root = element;
      continue;
    }

    // Start tag.
    const tagStart = pos;
    pos += 1;
    if (stack.length === 0 && root !== undefined) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'a second root element');
    const qualified = readName('element');
    elements += 1;
    if (elements > profile.maxElements) throw fail(profile.area, `${profile.prefix}_TOO_LARGE`, `The ${profile.label} document has too many elements.`);
    if (stack.length >= XML_LIMITS.maxDepth) throw bad(profile, `${profile.prefix}_TOO_LARGE`, source, tagStart, 'the element nesting is too deep');
    const attributes: Record<string, string> = Object.create(null) as Record<string, string>;
    const declarations = new Map<string, string>();
    let count = 0;
    let selfClosing = false;
    for (;;) {
      const before = pos;
      skipWhitespace();
      const code = source.charCodeAt(pos);
      if (code === 0x3e) { pos += 1; break; }
      if (code === 0x2f && source.charCodeAt(pos + 1) === 0x3e) { pos += 2; selfClosing = true; break; }
      if (pos === before) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'attributes must be separated by whitespace');
      if (pos >= length) throw bad(profile, `${profile.prefix}_MALFORMED`, source, tagStart, 'a start tag is not closed');
      const name = readName('attribute');
      skipWhitespace();
      if (source.charCodeAt(pos) !== 0x3d) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'an attribute needs a value');
      pos += 1;
      skipWhitespace();
      const quote = source.charCodeAt(pos);
      if (quote !== 0x22 && quote !== 0x27) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'an attribute value must be quoted');
      const end = source.indexOf(String.fromCharCode(quote), pos + 1);
      if (end === -1) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'an attribute value is not terminated');
      if (end - pos > XML_LIMITS.maxAttributeChars) throw bad(profile, `${profile.prefix}_TOO_LARGE`, source, pos, 'an attribute value is too long');
      const raw = source.slice(pos + 1, end);
      if (raw.includes('<')) throw bad(profile, `${profile.prefix}_MALFORMED`, source, pos, 'an attribute value contains a less-than sign');
      const value = decodeText(profile, source, pos + 1, raw);
      pos = end + 1;
      count += 1;
      if (count > XML_LIMITS.maxAttributesPerElement) throw bad(profile, `${profile.prefix}_TOO_LARGE`, source, tagStart, 'an element has too many attributes');
      if (name === 'xmlns') declarations.set('', value);
      else if (name.startsWith('xmlns:')) declarations.set(name.slice(6), value);
      if (Object.hasOwn(attributes, name)) throw bad(profile, `${profile.prefix}_MALFORMED`, source, tagStart, 'an attribute is repeated');
      attributes[name] = value;
    }
    const colon = qualified.indexOf(':');
    const prefix = colon === -1 ? '' : qualified.slice(0, colon);
    const local = colon === -1 ? qualified : qualified.slice(colon + 1);
    if (local === '' || local.includes(':')) throw bad(profile, `${profile.prefix}_MALFORMED`, source, tagStart, 'an element name is not well formed');
    let ns = '';
    if (prefix === 'xml') ns = XML_NS;
    else {
      let resolved: string | undefined = declarations.get(prefix);
      for (let level = stack.length - 1; resolved === undefined && level >= 0; level -= 1) resolved = (stack[level] as Open).declarations.get(prefix);
      if (resolved === undefined) {
        if (prefix !== '') throw bad(profile, `${profile.prefix}_MALFORMED`, source, tagStart, 'an element uses an undeclared namespace prefix');
        resolved = '';
      }
      ns = resolved;
    }
    // Offsets only grow, so the line counter advances incrementally and the whole parse stays linear.
    for (; cursorOffset < tagStart; cursorOffset += 1) if (source.charCodeAt(cursorOffset) === 10) { cursorLine += 1; cursorLineStart = cursorOffset + 1; }
    const line = cursorLine;
    const column = tagStart - cursorLineStart + 1;
    const open: Open = { prefix, local, ns, declarations, attributes, children: [], text: '', line, column };
    if (selfClosing) {
      const element: XmlElement = Object.freeze({ ns, name: local, attributes: Object.freeze(attributes), children: Object.freeze([]), text: '', line, column });
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(element);
      else if (root === undefined) root = element;
      else throw bad(profile, `${profile.prefix}_MALFORMED`, source, tagStart, 'a second root element');
    } else stack.push(open);
  }
  if (stack.length > 0) throw bad(profile, `${profile.prefix}_MALFORMED`, source, length, 'the document ends inside an element');
  if (root === undefined) throw bad(profile, `${profile.prefix}_MALFORMED`, source, 0, 'the document has no root element');
  return root;
}
