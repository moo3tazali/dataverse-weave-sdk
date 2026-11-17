/** Kept in sync with package.json by test/version.test.ts. */
export const GENERATOR_VERSION = '0.1.0-beta.1';
/** Descriptor ABI emitted into schema.ts and negotiated by createSchema. */
export const SCHEMA_ABI_VERSION = 1;
/** Oldest runtime release that implements schema ABI 1. */
export const MINIMUM_RUNTIME_VERSION = '0.1.0-beta.1';
export const RUNTIME_PACKAGE = 'dataverse-weave';
/** 4: attribute SchemaName and IsCustomAttribute (generated property keys) and the primary id's SchemaName. 3: naming section and entity SchemaName (publisher prefix policy). 2: table profile, numeric bounds, status-to-state pairs, image capability and email facet. A version-1 snapshot is refused (regenerate from live metadata). */
export const IR_VERSION = 4;
export const SNAPSHOT_VERSION = 4;
export const GENERATION_VERSION = 1;
export const MANIFEST_VERSION = 1;
/** Bump when emitted source shape changes; part of the generation fingerprint. */
export const EMITTER_VERSION = 8;
