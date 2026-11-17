/** One structured failure type: the area names who owns the fix, the code is stable for CI. */
export type FailureArea = 'configuration' | 'metadata' | 'ownership' | 'state' | 'filesystem' | 'generation' | 'auth' | 'network';

export class CodegenError extends Error {
  readonly area: FailureArea;
  readonly code: string;
  constructor(area: FailureArea, code: string, message: string) {
    super(message);
    this.name = 'CodegenError';
    this.area = area;
    this.code = code;
  }
}

export const fail = (area: FailureArea, code: string, message: string): CodegenError => new CodegenError(area, code, message);

export function isCodegenError(value: unknown): value is CodegenError {
  return value instanceof CodegenError;
}
