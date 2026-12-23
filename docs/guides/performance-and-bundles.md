# Performance and bundles

The package is organised so that a page pays only for what it imports. Exact-value helpers, the query builder, the client, batching and the XRM host are separate entry points, and the rarely used engines (Search, SQL, views, files, operations, FetchXML, email, relationships and writes) are separate chunks that load on first use. This guide explains how to keep a bundle small, what the measured sizes are, and what to do when a chunk fails to load.

Every number on this page is a measurement produced from the packed build of the package, bundled for the browser with code splitting and minified; they move whenever the package changes, so treat them as the shape of the cost, not a promise. Build the standalone bundles locally with `npm run build` and inspect package archives with `npm pack`; the bundle-ceiling and tree-shaking exclusion checks run against packed tarballs in the authoritative certification pipeline. Note that the bundle figures below are synthetic-build size measurements rather than canonical compiler timing certification.

## What to use, and why

Import from the narrowest entry point that has what you need. The reason is simple: an entry point that does not reach a module cannot ship it, and tree-shaking cannot remove what a root import keeps alive.

Use `dataverse-weave` for the exact-value helpers (`money`, `int64`, `decimal`, `dateOnly`, `instant`) and for the runtime client factory that the generated client wraps. In application code you call the `createClient` that the generator writes into your own generated folder, not a function exported by the runtime package. Use `dataverse-weave/query` to build and reuse a query definition without creating a client. Use `dataverse-weave/batch` only where you batch; the MIME writer and parser are not reachable from the root entry at all. Use `dataverse-weave/node` only on a server, and `dataverse-weave/testing` only in tests. Use `dataverse-weave/xrm` only inside a model-driven app. The generated client imports the schema it needs, so keep generated code out of files that do not use it.

Creating a client does not load any lazy engine. The first call to a feature imports its chunk, and an application that never calls `client.search` never downloads it.

## Success

<!-- snippet: examples/platform/performance.ts#imports -->
```ts
import { decimalCompare, isDataverseError, money } from 'dataverse-weave';
import { defineQuery } from 'dataverse-weave/query';
import { createBatch } from 'dataverse-weave/batch';
import { Account, createClient, schema } from '../../dataverse.generated/index.js';
```

Exact-value helpers alone pull in no client, no query engine and no transport:

<!-- snippet: examples/platform/performance.ts#numbers-only -->
```ts
// Importing only the exact-value helpers pulls in no client, no query engine and no transport.
export function isOverLimit(amount: string, limit: string): boolean {
  return decimalCompare(money(amount), money(limit)) === 1;
}
```

A reusable query definition compiles without a client:

<!-- snippet: examples/platform/performance.ts#query-definition -->
```ts
// A reusable query built from the /query subpath compiles without creating a client.
export const activeAccountNames = defineQuery(schema, Account, (q) => q.select('name').orderBy('name').pageSize(50));
```

Creating a client loads nothing optional; the first Search call loads the Search engine:

<!-- snippet: examples/platform/performance.ts#lazy-engines -->
```ts
export async function firstUseLoadsTheEngine() {
  // Creating the client does not load Search, SQL, views, files, operations, FetchXML or email.
  const client = createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' } });
  // Each engine is a separate chunk that the first call imports. Applications that never call client.search never download it.
  return client.search.query({ text: 'example', entities: [{ entity: Account }] });
}
```

Batching is an explicit opt-in import:

<!-- snippet: examples/platform/performance.ts#opt-in-batch -->
```ts
export async function batchIsAnOptInImport() {
  const client = createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' } });
  // The MIME writer and parser live behind dataverse-weave/batch and are not reachable from the root entry at all.
  return createBatch(client).atomic((tx) => {
    tx.create(Account, { newExternalref: 'SYN-300', name: 'Example Account' });
  });
}
```

## Measured sizes

The table lists the code that must load at startup. "All reachable" adds every lazy chunk the scenario could ever download, which is an upper bound on a session that uses every engine. Sizes are in bytes, measured on Node 24.21.0 with esbuild against the packed production build; the scenario name in parentheses is the measurement scenario identifier.

| Scenario | Startup, minified | Startup, gzip | All reachable, gzip |
| --- | --- | --- | --- |
| `money` and `int64` only (`root-numbers`) | 2,385 | 1,166 | 1,166 |
| A query definition with a generated schema (`query-definition`) | 50,758 | 14,353 | 14,353 |
| A client with a session, nothing called (`client-baseline`) | 102,601 | 31,171 | 82,317 |
| A client that reads (`client-read`) | 102,651 | 31,199 | 82,346 |
| A client with batching (`client-batch`) | 163,622 | 50,643 | 92,372 |
| Calling a model-driven form (`xrm-forms`) | 182,396 | 53,395 | 104,579 |

The lazy engines are separate chunks. Every figure on this page comes from the same bundle run.

| Engine | Minified | Gzip |
| --- | --- | --- |
| Search | 22,143 | 7,639 |
| SQL | 26,045 | 8,721 |
| Writes | 20,907 | 7,368 |
| Files and images | 19,306 | 7,070 |
| Operations | 26,860 | 8,356 |
| FetchXML | 10,282 | 4,140 |
| Email and activities | 8,827 | 3,646 |
| Views | 5,686 | 2,517 |
| Relationships | 3,279 | 1,500 |

Every gated figure is at or below its ceiling. The `/xrm` increment over a root client is 21,056 bytes gzip (22,262 for a representative generated form), against ceilings of 21,120 and 22,272 bytes gzip. The `/xrm` figure includes Navigation, App, Utility and Device on top of the form, field and grid core. The `/batch` increment over a client that already writes is 9,983 bytes gzip against a 10,240-byte ceiling. The `/query` closure is 9,299 bytes gzip against 9,472, and the root core is 28,523 against 28,672. The Search engine is 7,639 bytes gzip against 7,680, SQL 8,720 against 8,960, and Files 7,073 against 7,168. The root core has 149 bytes of gzip headroom, the `/xrm` increment 62, XRM forms 1, and Search 41. The `/query` closure (28,060 bytes minified) and the root core (87,543) exceed their observational minified targets of 24 KiB and 80 KiB. The SQL increment (26,045 against 24 KiB) and Search increment (22,143 against 20 KiB) also exceed their observational targets.

The test host for the XRM entry (`dataverse-weave/testing/xrm`) measures 206,152 bytes minified at startup in `testing-xrm`. It is meant for tests only, and the XRM scenarios in the same script fail if it becomes reachable from them.

### Type-check and generation cost

Large schemas cost build time and memory, not runtime. Memory is the number that grows with the schema, and type-check time depends on the machine and the disk; a network or mounted file system can add seconds, so measure on the machine that will run your build. Generate only the entities and columns you use; see [codegen](codegen.md).

The canonical 500-entity compiler-performance gate runs in the authoritative certification pipeline on one runner only: `windows-native-local`, a fixed local NTFS or ReFS volume on Windows, as set by `OWNER-AMENDMENT-2026-11-07-WINDOWS-CANONICAL`. Memory is checked against a same-runner baseline recorded across five fresh runs on clean source. For `0.1.0-beta.4` this gate did not pass: the median was 15,642 ms against the 15,000 ms limit, on a machine that was also running other work, while compilation, peak memory (1,212.90 MiB) and the baseline ratio (1.0026) were within limits. Whether this version type-checks more slowly than `0.1.0-beta.3` was not established.

A Linux `native-local` run is informational only. Its certification label is `NOT_APPLICABLE — SUPERSEDED BY OWNER AMENDMENT` and it never reports PASS. The rules themselves are unchanged: TypeScript 5.8.3, five consecutive valid 500-entity runs, compilation on every run, median at most 15,000 ms, peak RSS at most 1,280 MiB per run, and relative RSS at most 1.05 against the same-runner baseline.

Windows results are measurements of the Windows runner. They are not Linux measurements and are not comparable to the historical Linux measurement series.

### Editor responsiveness

Typing in an editor asks the TypeScript language service for completions after every edit, and the service rebuilds its type information each time. The cost of a completion is the amount of generated code the compiler has to *check* to answer it. The generator declares each descriptor and the `schema` constant with their exact types, spelled out from the same metadata, so completions that relate many tables resolve a declared type instead of checking every generated descriptor. The types are identical to the inferred ones (the generator's tests compare them with a strict identity check), nothing is widened, and the descriptor ABI is unchanged. Regenerate your client to get the benefit. Editor latency depends on the machine, so this page publishes no latency figures.

## Runtime cost you control

Bundle size is not request cost. Select only the columns you show, choose a page size that matches what you render, and put your own limit (`maxItems`, `maxPages`) on any iteration so one query cannot walk a million rows. Prefer one batch to many sequential calls where an error boundary allows; see [batch](batch.md). The measurement files above say nothing about request latency, so none is claimed here.

## Failure and recovery

A lazy chunk is a network request, so it can fail: a dropped connection, a deployment that replaced the chunk while a tab was open, or a content security policy that blocks it. The error is `MODULE_LOAD_FAILED`, kind `configuration`, outcome `not-submitted`. Nothing was sent to Dataverse, so repeating is safe. Whether a second attempt in the same page can succeed depends on the browser, so the dependable recovery is to ask the user to reload.

<!-- snippet: examples/platform/performance.ts#chunk-load-failure -->
```ts
export async function searchOrOfferReload(client: ReturnType<typeof createClient>): Promise<'results' | 'reload-the-page'> {
  try {
    await client.search.query({ text: 'example', entities: [{ entity: Account }] });
    return 'results';
  } catch (error) {
    // A lazy engine that could not be downloaded (a dropped connection, or a deployment that replaced the chunk) fails before anything is sent.
    if (isDataverseError(error, 'configuration') && error.details.code === 'MODULE_LOAD_FAILED') return 'reload-the-page';
    throw error;
  }
}
```

If the failure is always reproducible, the usual causes are a bundler configuration that cannot emit separate chunks, or a host that serves the chunks from a different path. Check the setup in the [browser and Vite guide](../hosts/browser-vite.md).

## Platform references

- [Page results](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/page-results) explains why a query returns pages, and why `maxItems` is yours to set.
- [Select columns](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/select-columns) explains why selecting fewer columns is the cheapest speed-up.
- [Service protection API limits](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/api-limits) describes the limits that the SDK's retry policy works within.

## Related guides

[Reading data](reading-data.md) and [paging](paging.md) cover the request side. [Batch](batch.md) covers the opt-in batch entry. [Codegen](codegen.md) explains the generated client and its size. [Security](security.md) explains why the Node-only code stays out of a browser bundle. [Troubleshooting](troubleshooting.md) maps `MODULE_LOAD_FAILED` to a fix.
