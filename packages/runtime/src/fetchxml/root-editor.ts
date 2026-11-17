/**
 * A deliberately narrow reader and editor for authored FetchXML (planning/36 section 8.4, 26). It is not an XML framework and builds no tree: it
 * scans tags once, rejects everything the Dataverse FetchXML grammar never needs (DOCTYPE and every other declaration, processing instructions
 * other than one leading XML declaration, entity references beyond the five predefined and numeric character references), checks balance and
 * bounds, and reports the few facts the runtime owns: the root attributes, the base entity and the aggregate/count/top switches. The runtime
 * edits only the root start tag (`page`, `paging-cookie`, `count`); the rest of the caller's XML is returned byte for byte. Nothing here
 * resolves a URL, reads a file or echoes document content into an error.
 */
import { queryError } from '../read/errors.js';

export const FETCH_XML_LIMITS = Object.freeze({ maxChars: 262_144, maxDepth: 64, maxElements: 20_000, maxAttributes: 64, maxAttributeChars: 65_536, maxPageSize: 5_000 });

export type ScanFailure = 'invalid' | 'forbidden' | 'large';
export interface RawAttribute { readonly name: string; /** Entity-decoded value. */ readonly value: string; /** The attribute exactly as written (`name="value"`). */ readonly raw: string }
export interface RootTag { readonly name: string; readonly attributes: readonly RawAttribute[]; readonly selfClosing: boolean; readonly start: number; readonly end: number }
export interface ScanResult { readonly root: RootTag; /** The `name` of every direct child element called `entity` of the root. */ readonly entities: readonly string[] }

const NAME = /[A-Za-z_][A-Za-z0-9_.:-]*/y;
const SPACE = /[ \t\r\n]/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/;
const PREDEFINED: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const validCodePoint = (point: number): boolean => point === 0x9 || point === 0xa || point === 0xd || (point >= 0x20 && point <= 0xd7ff) || (point >= 0xe000 && point <= 0xfffd) || (point >= 0x10000 && point <= 0x10ffff);

/** Validates every `&...;` in `text` (predefined entities and numeric references only) and returns the decoded text. */
function decode(text: string, reject: (kind: ScanFailure) => never): string {
  if (!text.includes('&')) return text;
  return text.replace(/&([^;&\s<]{1,12});|&/g, (match: string, body: string | undefined) => {
    if (body === undefined) return reject('forbidden');
    if (Object.hasOwn(PREDEFINED, body)) return PREDEFINED[body] as string;
    const numeric = /^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/.exec(body);
    if (numeric === null) return reject('forbidden');
    const point = numeric[1] === undefined ? Number(numeric[2]) : parseInt(numeric[1], 16);
    return validCodePoint(point) ? String.fromCodePoint(point) : reject('invalid');
  });
}

function parseStartTag(text: string, at: number, reject: (kind: ScanFailure) => never): RootTag {
  NAME.lastIndex = at + 1;
  const named = NAME.exec(text);
  if (named === null) return reject('invalid');
  let index = NAME.lastIndex;
  const attributes: RawAttribute[] = [];
  for (;;) {
    const gap = index;
    while (index < text.length && SPACE.test(text[index] as string)) index += 1;
    if (index >= text.length) return reject('invalid');
    if (text[index] === '>') return { name: named[0], attributes, selfClosing: false, start: at, end: index + 1 };
    if (text[index] === '/') {
      if (text[index + 1] !== '>') return reject('invalid');
      return { name: named[0], attributes, selfClosing: true, start: at, end: index + 2 };
    }
    if (index === gap) return reject('invalid');
    if (attributes.length >= FETCH_XML_LIMITS.maxAttributes) return reject('large');
    NAME.lastIndex = index;
    const attribute = NAME.exec(text);
    if (attribute === null) return reject('invalid');
    index = NAME.lastIndex;
    while (SPACE.test(text[index] ?? '')) index += 1;
    if (text[index] !== '=') return reject('invalid');
    index += 1;
    while (SPACE.test(text[index] ?? '')) index += 1;
    const quote = text[index];
    if (quote !== '"' && quote !== "'") return reject('invalid');
    const close = text.indexOf(quote, index + 1);
    if (close === -1) return reject('invalid');
    const raw = text.slice(index + 1, close);
    if (raw.length > FETCH_XML_LIMITS.maxAttributeChars || raw.includes('<') || CONTROL.test(raw)) return reject(raw.length > FETCH_XML_LIMITS.maxAttributeChars ? 'large' : 'invalid');
    if (attributes.some((existing) => existing.name === attribute[0])) return reject('invalid');
    attributes.push({ name: attribute[0], value: decode(raw, reject), raw: text.slice(attribute.index, close + 1) });
    index = close + 1;
  }
}

/** Scans one document. `reject` maps the failure class to the caller's error (an authored-XML query error, or a cookie mapping error). */
export function scanXml(text: string, reject: (kind: ScanFailure) => never): ScanResult {
  if (text.length === 0 || text.length > FETCH_XML_LIMITS.maxChars) return reject(text.length === 0 ? 'invalid' : 'large');
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  if (text.startsWith('<?xml', index) && /[\s?]/.test(text[index + 5] ?? '')) {
    const end = text.indexOf('?>', index);
    if (end === -1) return reject('invalid');
    index = end + 2;
  }
  const stack: string[] = [];
  const entities: string[] = [];
  let root: RootTag | undefined;
  let elements = 0;
  while (index < text.length) {
    const next = text.indexOf('<', index);
    const characters = text.slice(index, next === -1 ? text.length : next);
    if (CONTROL.test(characters) || characters.includes(']]>')) return reject('invalid');
    if (stack.length === 0 && /[^ \t\r\n]/.test(characters)) return reject('invalid');
    decode(characters, reject);
    if (next === -1) break;
    index = next;
    if (text.startsWith('<!--', index)) {
      const end = text.indexOf('-->', index + 4);
      if (end === -1 || text.slice(index + 4, end).includes('--')) return reject('invalid');
      index = end + 3;
    } else if (text.startsWith('<![CDATA[', index)) {
      const end = text.indexOf(']]>', index + 9);
      if (stack.length === 0 || end === -1 || CONTROL.test(text.slice(index + 9, end))) return reject('invalid');
      index = end + 3;
    } else if (text.startsWith('<!', index) || text.startsWith('<?', index)) return reject('forbidden');
    else if (text.startsWith('</', index)) {
      NAME.lastIndex = index + 2;
      const name = NAME.exec(text);
      if (name === null) return reject('invalid');
      let close = NAME.lastIndex;
      while (SPACE.test(text[close] ?? '')) close += 1;
      if (text[close] !== '>' || stack.pop() !== name[0]) return reject('invalid');
      index = close + 1;
    } else {
      const tag = parseStartTag(text, index, reject);
      elements += 1;
      if (elements > FETCH_XML_LIMITS.maxElements || stack.length >= FETCH_XML_LIMITS.maxDepth) return reject('large');
      if (stack.length === 0) {
        if (root !== undefined) return reject('invalid');
        root = tag;
      } else if (stack.length === 1 && tag.name === 'entity') entities.push(tag.attributes.find((attribute) => attribute.name === 'name')?.value ?? '');
      if (!tag.selfClosing) stack.push(tag.name);
      index = tag.end;
    }
  }
  if (root === undefined || stack.length !== 0) return reject('invalid');
  return { root, entities };
}

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
/** XML attribute-value escaping (the documented `&quot;` / `&lt;` spelling); tab and line breaks are kept as character references so normalization cannot change them. */
export const escapeAttribute = (value: string): string => value.replace(/[&<>"'\t\n\r]/g, (character) => ESCAPES[character] ?? `&#${character.charCodeAt(0)};`);

/** What the runtime needs to know about authored XML. */
export interface FetchXmlShape {
  readonly xml: string;
  readonly root: RootTag;
  readonly entity: string;
  readonly aggregate: boolean;
  readonly returnTotal: boolean;
  /** The authored `count` (page size), when present. */
  readonly count?: number;
  readonly top?: number;
}

const rejectAuthored = (kind: ScanFailure): never => {
  if (kind === 'forbidden') throw queryError('FETCHXML_XML_FORBIDDEN', 'The FetchXML contains a construct that is not accepted (a declaration, a processing instruction or an entity reference).', ['xml'], 'fetchxml');
  if (kind === 'large') throw queryError('FETCHXML_XML_TOO_LARGE', 'The FetchXML exceeds a supported size or depth bound.', ['xml'], 'fetchxml');
  throw queryError('FETCHXML_XML_INVALID', 'The FetchXML is not well-formed.', ['xml'], 'fetchxml');
};

const positive = (value: string | undefined, code: string, name: string, ceiling: number): number | undefined => {
  if (value === undefined) return undefined;
  const parsed = /^[1-9][0-9]{0,8}$/.test(value) ? Number(value) : 0;
  if (parsed < 1 || parsed > ceiling) throw queryError(code, `The FetchXML ${name} attribute must be a positive integer within the supported bound.`, ['xml'], 'fetchxml');
  return parsed;
};
const flag = (value: string | undefined, name: string): boolean => {
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw queryError('FETCHXML_XML_INVALID', `The FetchXML ${name} attribute must be true or false.`, ['xml'], 'fetchxml');
};

/** Validates authored XML and extracts its shape. The root must be `fetch` with exactly one direct `entity`; the runtime owns `page` and `paging-cookie`. */
export function analyzeFetchXml(xml: unknown): FetchXmlShape {
  if (typeof xml !== 'string') throw queryError('FETCHXML_XML_REQUIRED', 'xml must be the authored FetchXML text.', ['xml'], 'fetchxml');
  const { root, entities } = scanXml(xml, rejectAuthored);
  if (root.name !== 'fetch' || root.selfClosing) throw queryError('FETCHXML_ROOT_INVALID', 'The FetchXML root element must be a fetch element with content.', ['xml'], 'fetchxml');
  if (entities.length !== 1) throw queryError('FETCHXML_ENTITY_INVALID', 'The fetch element must contain exactly one entity element.', ['xml'], 'fetchxml');
  const attribute = (name: string): string | undefined => root.attributes.find((candidate) => candidate.name === name)?.value;
  if (attribute('page') !== undefined || attribute('paging-cookie') !== undefined) throw queryError('FETCHXML_PAGING_OWNED', 'The runtime owns the page and paging-cookie attributes; remove them from the authored FetchXML.', ['xml'], 'fetchxml');
  const count = positive(attribute('count'), 'FETCHXML_COUNT_INVALID', 'count', FETCH_XML_LIMITS.maxPageSize);
  const top = positive(attribute('top'), 'FETCHXML_TOP_INVALID', 'top', 2_147_483_647);
  if (count !== undefined && top !== undefined) throw queryError('FETCHXML_TOP_WITH_PAGING', 'A FetchXML query cannot combine top with count paging.', ['xml'], 'fetchxml');
  return { xml, root, entity: entities[0] as string, aggregate: flag(attribute('aggregate'), 'aggregate'), returnTotal: flag(attribute('returntotalrecordcount'), 'returntotalrecordcount'), ...(count === undefined ? {} : { count }), ...(top === undefined ? {} : { top }) };
}

export interface RootEdits { readonly page?: number; readonly pagingCookie?: string; readonly count?: number }

/** Rewrites only the root start tag: the named attributes are replaced (or added), every other byte of the authored XML is kept. */
export function editRoot(shape: FetchXmlShape, edits: RootEdits): string {
  const replaced = new Set<string>([...(edits.page === undefined ? [] : ['page']), ...(edits.pagingCookie === undefined ? [] : ['paging-cookie']), ...(edits.count === undefined ? [] : ['count'])]);
  const kept = shape.root.attributes.filter((attribute) => !replaced.has(attribute.name)).map((attribute) => attribute.raw);
  const added = [
    ...(edits.count === undefined ? [] : [`count="${edits.count}"`]),
    ...(edits.page === undefined ? [] : [`page="${edits.page}"`]),
    ...(edits.pagingCookie === undefined ? [] : [`paging-cookie="${escapeAttribute(edits.pagingCookie)}"`]),
  ];
  return `${shape.xml.slice(0, shape.root.start)}<fetch ${[...kept, ...added].join(' ')}>${shape.xml.slice(shape.root.end)}`.replace('<fetch >', '<fetch>');
}
