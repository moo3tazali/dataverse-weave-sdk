import { afterEach, expect, it, vi } from 'vitest';
import { runtimeMetadataSource } from '../src/metadata/source.js';
import { ORG } from './helpers.js';
const encoder = new TextEncoder();
const link = `${ORG}/api/data/v9.2/EntityDefinitions?$skiptoken=a%2fb+z&flag`;
const prefix = encoder.encode('{"value":[{"label":"');
const suffix = encoder.encode('"}]}');
function native(chunks: readonly Uint8Array[], maxBytes = 8192) {
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url);
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } }), { status: 200 });
  });
  return { source: runtimeMetadataSource(ORG, { kind: 'bearer', async getToken() { return 'synthetic-token'; } }, undefined, maxBytes), urls };
}
afterEach(() => vi.unstubAllGlobals());
it.each([
  ['independent C3 28 repro', [0xc3, 0x28]], ['lone continuation byte', [0x80]],
  ['invalid leading byte', [0xff]], ['missing continuation before ASCII', [0xe2, 0x82]],
  ['overlong encoding', [0xc0, 0xaf]], ['encoded surrogate', [0xed, 0xa0, 0x80]],
  ['code point above U+10FFFF', [0xf4, 0x90, 0x80, 0x80]], ['invalid four-byte lead', [0xf5, 0x80, 0x80, 0x80]],
] as const)('PRF-001 rejects %s on both native routes', async (_name, bytes) => {
  const r = native([prefix, new Uint8Array(bytes), suffix]);
  await expect(r.source.getJson('EntityDefinitions')).rejects.toMatchObject({ code: 'CODEGEN_ACQUISITION_FAILED' });
  await expect(r.source.getContinuation!(link)).rejects.toMatchObject({ code: 'CODEGEN_ACQUISITION_FAILED' });
  expect(r.urls).toHaveLength(2); expect(r.urls[1]).toBe(link);
});
it('rejects an unfinished multibyte sequence at stream EOF', async () => {
  const r = native([prefix, new Uint8Array([0xf0, 0x9f, 0x90])]);
  await expect(r.source.getJson('EntityDefinitions')).rejects.toMatchObject({ code: 'CODEGEN_ACQUISITION_FAILED' });
  await expect(r.source.getContinuation!(link)).rejects.toMatchObject({ code: 'CODEGEN_ACQUISITION_FAILED' });
});
it.each(['ASCII', 'حقل é 😀', 'valid replacement character �'])('preserves valid %s split at every byte boundary', async label => {
  const body = encoder.encode(JSON.stringify({ value: [{ label }] }));
  const r = native(Array.from(body, byte => new Uint8Array([byte])));
  expect(await r.source.getJson('EntityDefinitions')).toEqual({ value: [{ label }] });
  expect(await r.source.getContinuation!(link)).toEqual({ value: [{ label }] });
  expect(r.urls[1]).toBe(link);
});
it('preserves exact numeric lexemes and UTF-8 byte limits', async () => {
  const bytes = encoder.encode('{"value":[{"label":"é","MinValue":-9223372036854775808,"MaxValue":123456789.123456789123456789}]}');
  const r = native([bytes], bytes.length);
  const expected = { value: [{ label: 'é', MinValue: { exactNumber: '-9223372036854775808' }, MaxValue: { exactNumber: '123456789.123456789123456789' } }] };
  expect(await r.source.getJson('EntityDefinitions')).toEqual(expected);
  expect(await r.source.getContinuation!(link)).toEqual(expected);
  const over = native([bytes], bytes.length - 1);
  await expect(over.source.getJson('EntityDefinitions')).rejects.toMatchObject({ code: 'CODEGEN_ACQUISITION_FAILED' });
  await expect(over.source.getContinuation!(link)).rejects.toMatchObject({ code: 'CODEGEN_ACQUISITION_FAILED' });
});
it('shared CSDL decoding rejects malformed bytes and preserves valid XML text', async () => {
  const good = '<Schema>حقل 😀</Schema>';
  expect(await native([encoder.encode(good)]).source.getCsdlText!()).toBe(good);
  const bad = native([encoder.encode('<Schema>'), new Uint8Array([0xc3, 0x28]), encoder.encode('</Schema>')]);
  await expect(bad.source.getCsdlText!()).rejects.toMatchObject({ code: 'CODEGEN_ACQUISITION_FAILED' });
});
