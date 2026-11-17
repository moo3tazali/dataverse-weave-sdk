import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { GENERATOR_VERSION, MINIMUM_RUNTIME_VERSION } from '../src/version.js';

const read = async (relative: string) => JSON.parse(await readFile(new URL(relative, import.meta.url), 'utf8')) as { version: string; dependencies?: Record<string, string>; peerDependencies?: Record<string, string> };

describe('versions', () => {
  it('keeps the emitted generator version equal to package.json', async () => {
    expect(GENERATOR_VERSION).toBe((await read('../package.json')).version);
  });
  it('pins the minimum runtime to the runtime that implements schema ABI 1', async () => {
    expect(MINIMUM_RUNTIME_VERSION).toBe((await read('../../runtime/package.json')).version);
  });
});
