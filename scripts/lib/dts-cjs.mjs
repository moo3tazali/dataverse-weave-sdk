// Derives the CommonJS declaration graph from the ESM declarations (planning/20: "emit separate .d.ts/.d.cts entrypoint graphs").
// A byte copy of a `.d.ts` keeps `./x.js` specifiers, which a CommonJS-typed consumer resolves to the ESM `x.d.ts`: the two graphs then share declarations, so a
// branded type declared in an entry file exists twice (a different identity per copy) and `module: node16` with `skipLibCheck: false` reports TS1479/TS1541.
// Rewriting every relative specifier to `./x.cjs` makes the `.d.cts` files import only `.d.cts` files: one complete, self-contained graph per format.
const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"'\r\n]*)\2/g;

/** Rewrites every relative module specifier ending in `.js` to `.cjs`. A relative specifier that does not end in `.js` cannot be mapped faithfully and is refused. */
export function toCjsDeclaration(text, file = '<declaration>') {
  return text.replace(SPECIFIER, (whole, lead, quote, specifier) => {
    if (!specifier.endsWith('.js')) throw new Error(`${file}: relative specifier '${specifier}' does not end in .js, so it has no CommonJS declaration counterpart`);
    return `${lead}${quote}${specifier.slice(0, -3)}.cjs${quote}`;
  });
}

/** The relative specifiers of a declaration file (used to prove that a graph is closed). */
export function relativeSpecifiers(text) {
  return [...text.matchAll(SPECIFIER)].map((match) => match[3]);
}
