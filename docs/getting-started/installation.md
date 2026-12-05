# Installation

Dataverse Weave is two npm packages released together. `dataverse-weave` is the runtime library your application imports. `dataverse-weave-codegen` provides the `dvwe` development-time command line tool that reads your environment's table definitions and writes typed source files into your project. The runtime never imports the generator, so nothing from it reaches your production bundle.

## Release status

Install the public Beta (`0.1.0-beta.1`) from npm using the `next` dist-tag.

```sh
npm install dataverse-weave@next
npm install --save-dev dataverse-weave-codegen@next
```

## Requirements

Node.js 22.14 or later is required by the code generator (`engines` in its manifest). The SDK's runtime matrix covers Node.js 22.14, 22.23, 24 and 26. The runtime relies on standard web platform APIs such as `fetch`, `URL` and `AbortSignal`, which Node.js and current browsers provide, so it adds no HTTP client of its own.

TypeScript is optional but strongly recommended, because the typed client is the main reason to use the SDK. The declarations are checked with TypeScript 5.8, 5.9, 6 and 7 and compile under `strict`, `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`. Every example in this documentation is compiled with those three options enabled.

The runtime ships ES module and CommonJS builds behind conditional `exports`, with matching `.d.ts` and `.d.cts` declarations, so `import` and `require` both work. It has one production dependency, `lossless-json`, which preserves exact numeric text while parsing. Neither package runs install scripts.

## What each entry point is for

Import the package only through its documented subpaths. Anything else, including `dist/` paths, is not public and is not importable.

| Import | Use it for |
| --- | --- |
| `dataverse-weave` | The portable core: client factory, value helpers such as `guid`, `ref`, `money`, `decimal` and `requireEtag`, and the error type. No Node.js or DOM dependency. |
| `dataverse-weave/node` | `clientCredentialsAuth` and `fromTokenCredential` for servers. Not available in browser builds. |
| `dataverse-weave/query` | Reusable query definitions (`defineQuery`, `debugQuery`). |
| `dataverse-weave/batch` | `createBatch` and `getBatchReport` for changesets and batched reads. |
| `dataverse-weave/fetchxml` | `defineFetchResult` (used by `client.fetchXml.query`) and the advanced `createFetchXmlClient` adapter. |
| `dataverse-weave/operations` | Advanced descriptor-driven operation execution. The normal path is the generated `client.operations.*` methods. |
| `dataverse-weave/testing` | `createScriptedTransport` for deterministic tests with no network. |
| `dataverse-weave/xrm` | Model-driven form and host support, including `defineForm`. |
| `dataverse-weave/testing/xrm` | A fake host (`createXrmTestHost`) for testing form code in plain Node.js. |

Search, SQL, saved views, FetchXML, operations and Email are not separate imports. They are lazy modules on the client (`client.search`, `client.sql`, `client.views`, `client.fetchXml`, `client.operations`, `client.activities.email`) and load their code only when first used.

### Generated entry points (`./dataverse.generated/*`)

When `dvwe generate` writes into `./src/dataverse.generated`, pick the entry point for your host:

| Generated file | Host / use case | Notes |
| --- | --- | --- |
| `./dataverse.generated/server.js` | Node.js and NestJS backends | Recommended server default: `createClient()` reads `DATAVERSE_CONNECTION` (or `connection.fromEnv`). Never import in browser bundles. |
| `./dataverse.generated/client.js` (`index.js`) | Browsers, Dataverse Web Resources, Vite dev proxy, or explicit `{ url, auth }` servers | Portable core: requires explicit `{ url, auth }`, has no Node.js or XRM dependency. |
| `./dataverse.generated/xrm.js` | Power Apps model-driven forms and client scripts | Browser/XRM only (`@types/xrm` required). Exclude from backend `tsconfig.json`. |

<!-- snippet: examples/start/installation.ts#install-imports -->
```ts
import { createDataverseClient, isDataverseError, money } from 'dataverse-weave';
import { clientCredentialsAuth } from 'dataverse-weave/node';
import { createBatch } from 'dataverse-weave/batch';
import { defineQuery } from 'dataverse-weave/query';
import { createFetchXmlClient } from 'dataverse-weave/fetchxml';
import { createOperations } from 'dataverse-weave/operations';
import { createScriptedTransport } from 'dataverse-weave/testing';
```

## The optional @types/xrm peer

`@types/xrm` is an optional peer dependency. npm does not install optional peers automatically, and you only need it if you import `dataverse-weave/xrm`, `dataverse-weave/testing/xrm`, or the generated `xrm.ts` and `forms/` files. Install it in the project that compiles those files, together with the DOM library.

```sh
npm install --save-dev @types/xrm
```

<!-- snippet: examples/start/dom/install-xrm.ts#install-xrm-imports -->
```ts
import { defineForm } from 'dataverse-weave/xrm';
import { createXrmTestHost } from 'dataverse-weave/testing/xrm';
import { createXrmContext } from '../../../dataverse.generated/xrm.js';
```

A backend project must not compile those files. The core runtime and the generated `index.ts`, `client.ts`, `schema.ts`, entities and choices carry no XRM or DOM types, so a Node.js service stays free of both as long as its `tsconfig.json` excludes the generated XRM output:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "exactOptionalPropertyTypes": true,
    "noUncheckedIndexedAccess": true
  },
  "include": ["src/**/*.ts"],
  "exclude": ["src/dataverse.generated/xrm.ts", "src/dataverse.generated/forms/**"]
}
```

A compilation that includes those files without `@types/xrm` and the DOM library fails on the missing `Xrm` declarations. That is deliberate, and it is how the SDK keeps host types out of backends. See [XRM host guide](../xrm/host-guide.md) for the model-driven side.

## Check the installation

Add `"operations": ["WhoAmI"]` to the [quickstart](quickstart.md) configuration and regenerate before running this smoke test. The portable `createClient` uses its generated schema and exposes the selected `whoAmI` operation. The example runs it against a scripted transport. It needs no credentials and no network, so it also works in CI.

<!-- snippet: examples/start/installation.ts#install-smoke -->
```ts
/** Proves the package, the generated code and the toolchain fit together without a network or credentials. */
export async function smokeTest(): Promise<string> {
  const whoAmI = {
    BusinessUnitId: '00000000-0000-0000-0000-000000000011',
    OrganizationId: '00000000-0000-0000-0000-000000000012',
    UserId: '00000000-0000-0000-0000-000000000013',
  };
  const client = createClient({
    url: 'https://example.crm.dynamics.com',
    auth: { kind: 'session' },
    transport: createScriptedTransport([{ status: 200, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify(whoAmI) }]),
  });
  const who = await client.operations.whoAmI();
  return who.UserId;
}
```

If this compiles and returns the scripted user id, the package, its declarations and your generated source agree.

## Next

Continue with the [quickstart](quickstart.md), choose a host ([Node.js](../hosts/node.md), [browser with Vite](../hosts/browser-vite.md), [NestJS](../hosts/nestjs.md)), or read how [authentication](../guides/authentication.md) is separated from impersonation. Platform background lives in Microsoft's [Dataverse Web API overview](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/overview), and the optional peer behavior is described in the [npm `peerDependenciesMeta` reference](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#peerdependenciesmeta).
