// #region imports
import { isDataverseError, type SafeDiagnosticEvent } from 'dataverse-weave';
import { Account, createClient } from '../../dataverse.generated/index.js';
// #endregion imports

// #region support-bundle
export interface SupportBundle {
  readonly events: readonly SafeDiagnosticEvent[];
  readonly failure?: { readonly kind: string; readonly code: string; readonly outcome: string; readonly status?: number; readonly requestIds?: Readonly<Record<string, string>> };
}
// Collects what is safe to share with a colleague or with Microsoft support: no tokens, URLs, bodies or record values.
export async function captureSupportBundle(): Promise<SupportBundle> {
  const events: SafeDiagnosticEvent[] = [];
  const client = createClient({
    url: 'https://example.crm.dynamics.com',
    auth: { kind: 'session' },
    diagnostics: (event) => {
      if (events.length < 100) events.push(event);
    },
  });
  try {
    await client.entity(Account).query((q) => q.select('name').pageSize(5));
    return { events };
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    const { kind, code, outcome, status, requestIds } = error.details;
    return { events, failure: { kind, code, outcome, ...(status === undefined ? {} : { status }), ...(requestIds === undefined ? {} : { requestIds }) } };
  }
}
// #endregion support-bundle

// #region read-the-code
export function whereToLook(code: string): string {
  // The code, not the message, is the stable discriminator. Families share a prefix.
  if (code.startsWith('CONFIG_') || code === 'SCHEMA_ABI_UNSUPPORTED') return 'client or schema configuration: nothing was sent';
  if (code.startsWith('AUTH_')) return 'token acquisition: nothing was sent to Dataverse';
  if (code.startsWith('MAPPING_') || code === 'MISSING_ENTITY_ID' || code === 'RESPONSE_JSON_INVALID') return 'the response did not match the generated schema: the server accepted the request';
  if (code.startsWith('BATCH_')) return 'batch protocol: read getBatchReport(error) before replaying anything';
  if (code === 'HTTP_REJECTED' || code === 'RATE_LIMITED' || code === 'PRECONDITION_FAILED') return 'Dataverse answered with an error status: see details.status and details.odataCode';
  return 'see the troubleshooting guide for this code';
}
// #endregion read-the-code
