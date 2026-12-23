// #region imports
import { guid, isDataverseError, ref, type DataverseClient, type Guid } from 'dataverse-weave';
import { Contact, type Schema } from '../../dataverse.generated/index.js';
// #endregion imports

// #region email-draft-send
export async function sendWelcome(
  client: DataverseClient<Schema>,
  userId: Guid<'systemuser'>,
  contactId: Guid<'contact'>,
  accountId: Guid<'account'>,
  pdf: Uint8Array,
) {
  const draft = await client.activities.email.create({
    subject: 'Welcome',
    body: '<p>Hello from Example.</p>', // plain text or HTML; the application owns content and branding
    from: [userId], // exactly one sender: a plain systemuser id (or ref('queue', id) when the metadata lists queue)
    to: [ref(Contact, contactId)],
    cc: [],
    bcc: [],
    regarding: { entity: 'account', id: accountId }, // an { entity, id } pair; ref(Account, accountId) builds the same thing
    priority: 'high', // 'low', 'normal' or 'high'; left out, Dataverse applies its default
  });
  await draft.attach({ name: 'welcome.pdf', contentType: 'application/pdf', data: pdf });
  const receipt = await draft.send();
  return { email: receipt.email, status: receipt.status }; // 'accepted' means Dataverse took the request, not that mail arrived
}
// #endregion email-draft-send

// #region email-template
export async function sendFromTemplate(
  client: DataverseClient<Schema>,
  userId: Guid<'systemuser'>,
  contactId: Guid<'contact'>,
  accountId: Guid<'account'>,
) {
  return client.activities.email.sendFromTemplate({
    template: guid<'template'>('00000000-0000-0000-0000-000000000006'),
    regarding: { entity: 'account', id: accountId }, // the record the template renders against
    target: { from: [ref('systemuser', userId)], to: [ref(Contact, contactId)] },
  });
}
// #endregion email-template

// #region email-recovery
export async function sendWithRecovery(
  client: DataverseClient<Schema>,
  userId: Guid<'systemuser'>,
  contactId: Guid<'contact'>,
  pdf: Uint8Array,
) {
  const draft = await client.activities.email.create({
    subject: 'Contract',
    body: 'Please review the attached contract.',
    from: [ref('systemuser', userId)],
    to: [ref(Contact, contactId)],
  });
  try {
    await draft.attach({ name: 'contract.pdf', contentType: 'application/pdf', data: pdf });
    const receipt = await draft.send();
    return { state: receipt.status === 'accepted' ? ('accepted' as const) : ('unconfirmed' as const), email: draft.id };
  } catch (error) {
    if (!isDataverseError(error) || error.details.feature !== 'activity') throw error;
    // The draft already exists and stays in Dataverse. details.operation names the step that failed
    // ('email.attach' or 'email.send'); details.outcome says whether that step may have happened.
    return { state: 'draft-kept' as const, email: draft.id, step: error.details.operation, outcome: error.details.outcome };
  }
}
// #endregion email-recovery

// A composed chain whose handle is never kept: when a step fails, the explicit accessor still names the persisted draft.
// #region email-evidence
export async function createAttachSend(client: DataverseClient<Schema>, userId: Guid<'systemuser'>, contactId: Guid<'contact'>, pdf: Uint8Array) {
  try {
    const draft = await client.activities.email.create({ subject: 'Contract', body: 'See attached.', from: [ref('systemuser', userId)], to: [ref(Contact, contactId)] });
    await draft.attach({ name: 'contract.pdf', contentType: 'application/pdf', data: pdf });
    return { state: 'sent' as const, receipt: await draft.send() };
  } catch (error) {
    const evidence = await client.activities.email.draftEvidence(error);
    if (evidence?.draft === 'known') {
      // The draft exists and nothing was cleaned up or replayed. Attach or send again only as a deliberate new request.
      const draft = await client.activities.email.draft(evidence.email);
      return { state: 'draft-kept' as const, draft: draft.id, step: evidence.failedStep, outcome: evidence.outcome };
    }
    if (evidence !== undefined) return { state: 'identity-unknown' as const, step: evidence.failedStep, outcome: evidence.outcome }; // reconcile by your own business keys
    throw error;
  }
}
// #endregion email-evidence
