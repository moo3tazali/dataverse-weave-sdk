import { build } from 'esbuild';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageRoot = path.join(root, 'packages/codegen');
const output = path.join(packageRoot, 'dist');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
// One bundled ESM CLI. The runtime package stays external: codegen imports only its public root entry.
await build({
  entryPoints: [path.join(packageRoot, 'src/cli.ts')],
  outfile: path.join(output, 'cli.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  external: ['dataverse-weave', 'dataverse-weave/node'],
  sourcemap: false,
  legalComments: 'none',
  banner: { js: '#!/usr/bin/env node' },
});
const text = await readFile(path.join(output, 'cli.js'), 'utf8');
// esbuild keeps the source shebang once; drop a duplicate if both are present.
await writeFile(path.join(output, 'cli.js'), text.replace(/^(#!.*\n)\1/, '$1'));
await chmod(path.join(output, 'cli.js'), 0o755);
