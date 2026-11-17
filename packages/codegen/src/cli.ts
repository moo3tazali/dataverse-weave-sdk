#!/usr/bin/env node
import { run } from './cli/main.js';

run(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  stdout: (text) => { process.stdout.write(text); },
  stderr: (text) => { process.stderr.write(text); },
}).then((code) => { process.exitCode = code; }, () => { process.exitCode = 2; });
