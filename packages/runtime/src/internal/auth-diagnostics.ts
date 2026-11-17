import type { AuthProvider, TokenRequestContext } from '../index.js';
import type { SafeDiagnosticEvent } from './diagnostics.js';

export type AuthDiagnosticEvent = Extract<SafeDiagnosticEvent, { readonly type: 'auth' }>;
export type AuthDiagnosticSink = (event: AuthDiagnosticEvent) => void;
type ObservedAuthAcquirer = (context: TokenRequestContext, sink: AuthDiagnosticSink) => Promise<string | null>;
const observedProviders = new WeakMap<object, ObservedAuthAcquirer>();

export function registerAuthDiagnosticSource(provider: AuthProvider, acquirer: ObservedAuthAcquirer): void {
  observedProviders.set(provider, acquirer);
}

// Synchronous provider throws must enter the same acquisition rejection boundary as asynchronous failures.
export async function getTokenWithDiagnostics(provider: AuthProvider, context: TokenRequestContext, sink: AuthDiagnosticSink): Promise<string | null> {
  const observedAcquire = observedProviders.get(provider);
  return observedAcquire ? observedAcquire(context, sink) : provider.kind === 'bearer' ? provider.getToken(context) : Promise.resolve(null);
}
