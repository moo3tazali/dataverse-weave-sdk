/** A plain object: created by an object literal or `Object.create(null)`, never an array, a class instance or a lossless number. Dependency-free, so every module can share it. */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
