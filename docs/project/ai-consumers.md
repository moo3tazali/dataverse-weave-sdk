# Documentation for coding agents and tools

The documentation in this repository is one canonical set that serves people and coding agents alike. There is no second, separate specification for machines. What exists for tools is a pair of small pointer files, and they are kept short on purpose so they cannot become a competing source of truth.

For Beta installation and the first generated client, start with [Installation](../getting-started/installation.md) and [Quickstart](../getting-started/quickstart.md).

## The two files

`llms.txt` at the root of the SDK is an index in the common `llms.txt` format. It lists the canonical guides by topic with one line each, names the entry points, and says where the error reference and the support matrix are. It contains no behaviour of its own: every line is a link into the guides.

[`agent-context.md`](../agent-context.md) is a one-page orientation for an agent that will write code against the package. It lists the entry points and what each is for, the few contracts that agents most often get wrong, the workflow from generation to a first query, and where each fact is documented. It points at the guides for details instead of repeating them.

If either file ever disagrees with a guide, the guide is correct and the pointer file is the bug.

## What an agent should and should not need

An agent should not need private source or raw Dataverse annotations to use the common paths. It should write against the generated client, import only through the documented subpaths, and use the examples in `docs/examples/` as the reference for correct, compiling code; each example compiles under strict settings without casts. When a type error appears, the compiler's message is the specification: the library rejects code that the contract forbids, such as comparing a choice to the wrong domain or writing a read-only field. Do not work around it with a cast.

## Guardrails worth stating to an agent

For Node.js and NestJS backends, import `createClient` from the generated `./dataverse.generated/server.js` and call `createClient()` once per process with `DATAVERSE_CONNECTION` populated by the host (Node `--env-file`, Nest `ConfigModule`, or deployment secrets—the SDK never loads `.env` files automatically). For browsers, Dataverse Web Resources, Vite dev proxies, and SPAs, import from `./dataverse.generated/client.js`, never `server.js` and never `dataverse-weave/node`, and never expose connection strings or secrets via `VITE_*` variables. Aside from `resolveServerConnection` in `dataverse-weave/node` (called only by `server.ts` when neither `url` nor `auth` is passed) and the `dvwe` CLI, the runtime never reads `process.env` and never embeds secrets in generated code.

Money, decimals and 64-bit integers are exact strings, not numbers. A write whose outcome is `unknown` must be reconciled before it is repeated, not retried. Reads can be partial and counts can be capped, and the result types say so. `.where(...)` handles normal filters; `list()` selects only id and primary name by default, and missing unrequested fields are absent rather than `null`. Do not invent methods that are not in the API reports in `api/`. When a topic is marked as not shipped in a guide, it is not available, and the guide says what to do instead.

## Machine-readable surface

The public declarations are available in two generated, always-current forms: the API reports in `api/`, which list every exported symbol per entry point, and the compiled examples under `docs/examples/`. These are generated or compiled from the shipped package, so an agent can rely on them over any prose summary. See [Public API and reference](public-api.md).
