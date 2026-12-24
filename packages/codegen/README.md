# dataverse-weave-codegen

The command line generator for `dataverse-weave`. It reads table, column, relationship, choice, operation and form
metadata from your Dataverse environment (or from a committed snapshot) and writes typed source files that your application imports. It runs at development or
build time and is never imported by application code.

**Public Beta:** `dataverse-weave-codegen@0.1.0-beta.6` is available under the npm dist-tag `next`. See the root `README.md` for live Dataverse Web API, XRM browser, and local Windows certification scope.

## Install and use

```sh
npm install --save-dev dataverse-weave-codegen@next
npx dvwe init --config dataverse.config.json
npx dvwe generate --config dataverse.config.json
npx dvwe check --config dataverse.config.json --offline
```

`--config <file>` is optional; when omitted, `dvwe` reads `./dataverse.config.json` from the current working directory (parent directories are never searched). Supported commands and options: `dvwe init [--config <file>]`, `dvwe generate [--config <file>] [--output <path>] [--state-directory <path>] [--offline] [--dry-run] [--entity <logicalName>]`, `dvwe check [--config <file>] [--output <path>] [--state-directory <path>] [--offline]`, and `dvwe diff [--config <file>] [--output <path>] [--state-directory <path>] [--offline]`.

Commands: `init` (write a config template, never overwrites), `generate` (write owned files including portable `client.ts`/`index.ts` and Node.js `server.ts`; `--dry-run` reports only; `--offline` regenerates from the committed `./.dataverse/schema.snapshot.json` with no Dataverse connection or credentials required; `--entity <logicalName>` regenerates one configured table from the live environment), `check` (CI drift check; exits `1` on drift and `2` on error) and `diff` (semantic schema and file changes). Names follow `naming.publisherPrefix` (`strip` by default; see the codegen guide). Selected tables, forms and operations are reviewed configuration. There is no `--force` and no way to adopt files the generator does not own. Model-driven form definitions can be derived from an exported FormXML file; see the codegen and FormXML guides in the repository `docs/` folder (`docs/guides/codegen.md`, `docs/xrm/formxml.md`).

The config can narrow the output: `columns` and `relationships` per table, `reverseLinks`, and `scopes`, which are separate small clients for single features. Without
these options the generator writes complete tables. See `docs/guides/feature-scopes.md` in the repository.

The generator parses metadata XML and FormXML with a bounded, hardened parser (no DTD, no entity expansion, size and depth limits) and never contacts anything other
than the Dataverse environment you configure. Requires Node.js 22.14 or later and installs no scripts.

## License

Copyright 2026 Moataz Ali. Licensed under Apache-2.0; see `LICENSE`.

Dataverse Weave is an independent open-source project and is not affiliated with or endorsed by Microsoft.
