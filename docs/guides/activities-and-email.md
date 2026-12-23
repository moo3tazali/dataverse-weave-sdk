# Activities and email

Use `client.activities.email` to create, attach to and send an email activity. Email is the only activity workflow in V1. The other activity tables (appointments, phone calls, tasks and so on) remain reachable through ordinary entity access if you generate them, but they have no workflow facade and there is no generic activity API.

Why a dedicated module: an email's recipients are not ordinary lookups. They are activity party rows, each with a role, and attachments are separate `activitymimeattachment` rows. The module hides that record construction. You pass typed parties, optional attachments and a send call, and the SDK builds the documented requests.

<!-- snippet: examples/writes/email.ts#imports -->
```ts
import { guid, isDataverseError, ref, type DataverseClient, type Guid } from 'dataverse-weave';
import { Contact, type Schema } from '../../dataverse.generated/index.js';
```

## Create a draft, attach and send

<!-- snippet: examples/writes/email.ts#email-draft-send -->
```ts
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
```

`create` persists a draft in one request (the email and its parties together) and returns an `EmailHandle` with the email's `id` and `recordRef`. `attach` adds an attachment to that draft. `send` runs the bound `SendEmail` action and returns a `SendEmailReceipt`.

`priority` is optional and becomes the email's importance (`prioritycode`). Without it the request carries no priority at all, and any other value is `ACTIVITY_INPUT_INVALID` before anything is sent. `sendFromTemplate` takes no priority. `create(input, { id })` gives the draft an [identifier you chose](writing-data.md#choose-the-identifier-yourself), so a draft whose create answer was lost can be found again with that id.

A party list is an array of references such as `ref(Contact, contactId)`. A bare `Guid` is not a recipient, and neither is an email address. The sender (`from`) is the one exception: it holds **exactly one** entry (an empty list and two senders are both rejected before anything is sent, `ACTIVITY_PARTY_INVALID`; the type is a one-element tuple, so write `from: [sender]` or `as const`), and that entry may be a **plain systemuser id**: any GUID string, or an id already branded `Guid<'systemuser'>`. A plain id is read as a systemuser in this role only, and only when the generated email facet lists `systemuser` for the sender role (`ACTIVITY_PARTY_TARGET_UNSUPPORTED` otherwise); an id branded for another table (`Guid<'contact'>`) does not compile. Its syntax is checked before sending (`ACTIVITY_REFERENCE_INVALID`), which does not prove that the record exists or is a systemuser; the platform answers that. A queue sender is explicit, `from: [ref('queue', queueId)]`, and is legal only where the metadata lists queue for the sender role. Everywhere else a bare string is never read as a systemuser; `to`, `cc` and `bcc` may be empty, because the platform, not the SDK, decides at send time whether a draft is sendable. **Which tables may take each role is not a built-in list.** It is the email facet of your generated schema (`schema.facets.activities.email`), produced from the environment's metadata: the editor lists exactly those tables, the runtime checks again, and the bind navigation for every party and for `regarding` is the one the metadata names. In a standard environment the sender is a user (plain id) or a queue (explicit reference) and recipients are accounts, contacts, equipment, leads, queues or users; a team is never an ActivityParty target. A schema generated without the email table has no facet, and the module then refuses with `SCHEMA_FACT_MISSING` (`not-submitted`, before authentication) instead of guessing "any table". `regarding` is an `{ entity, id }` pair of a table the facet lists (`ACTIVITY_REGARDING_INELIGIBLE` otherwise, `ACTIVITY_REGARDING_UNKNOWN` for a table the schema does not register); no `ref()` is required.

<!-- snippet: examples/writes/email-negative.ts#email-rejected -->
```ts
export function emailRejected(client: DataverseClient<Schema>, userId: Guid<'systemuser'>, contactId: Guid<'contact'>) {
  void client.activities.email.create({
    subject: 'Welcome',
    body: 'Hello',
    // @ts-expect-error a contact cannot be the sender; the sender is a user or a queue.
    from: [ref(Contact, contactId)],
    // @ts-expect-error a party is a reference such as ref(Contact, id), never a bare Guid or an address.
    to: [contactId],
  });
  void userId;
}
```

The `body` becomes the email's `description`. Plain text and HTML both pass through untouched, and sanitizing content or applying branding is the application's job. The module owns the direction of the email (outbound), so there is no direction option. A client bound with `withCaller` applies that caller to every request, but it does not change the sender party.

Limits are SDK policy, not server-verified numbers: a subject of up to 4,096 characters, a body of up to 4 MiB of characters, up to 250 parties per role, and attachments buffered in memory up to 32 MiB each (larger content belongs in a File column; see [files and images](files-and-images.md)). An empty attachment is rejected. Attachment `data` is a `BinarySource`, the same type an upload takes.

## What "accepted" means

`SendEmailReceipt.status` is `accepted` when Dataverse answered the send action with 200 or 204. It means Dataverse processed the request. It does not mean SMTP delivery, receipt by a recipient or mailbox processing, and the Web API does not tell you any of that. Any other 2xx status is reported as `unknown`: the request was received, but processing is not proven.

## Send from a template

<!-- snippet: examples/writes/email.ts#email-template -->
```ts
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
```

`sendFromTemplate` wraps the `SendEmailFromTemplate` action, which Microsoft documents as an unbound action with exactly three parameters: `TemplateId` (the identifier of an email template, a `Guid<'template'>` here), `Regarding` (an entity object: the record the template renders against and the email's regarding, sent with its `@odata.type` and primary key) and `Target` (an entity object: the unsaved email with its parties). The SDK builds that body and makes no lookup of its own. Subject and body are optional in `target` because the template can supply them. Whether a template fits a record is decided by Dataverse at runtime. This is not template authoring.

## Failure and recovery

Email calls are never retried or replayed, and there is no retry, formatting or replay option. Errors carry `feature: 'activity'` and `details.operation` names the step: `email.create`, `email.attach`, `email.send` or `email.sendFromTemplate`.

The steps are separate requests, so a later failure leaves earlier work in place. If `attach` or `send` fails, the draft already exists in Dataverse. `details.outcome` says whether the failing step may have happened: `failed` means Dataverse rejected it, `unknown` means the response was lost and the step may have run. Calling `send` again is a new, explicit request, so after an `unknown` send, check the email's state in Dataverse before sending again.

<!-- snippet: examples/writes/email.ts#email-recovery -->
```ts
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
```

Known draft recovery also covers send preflight: invalid execution options or signals retain `failedStep: 'send'` and the known identity without submitting a request. Later authentication, transport or processing failures preserve the same identity with their actual outcome.

**When you did not keep the handle.** In a composed chain such as `(await email.create(input)).attach(file)` the failed step's error cannot name the draft, because safe error details never carry record identities. `client.activities.email.draftEvidence(error)` is the explicit recovery accessor: for a failed `attach` or `send` it returns `{ draft: 'known', email, failedStep, outcome }`; for a failed `create` or `sendFromTemplate` it returns `{ draft: 'unknown', failedStep, outcome }`, because no identity exists to report (and none is invented, even after a lost response, when a draft may exist). `client.activities.email.draft(ref)` rebuilds a handle for an existing draft without a request, so attaching and sending stay independent operations. The evidence is not a property of the error: it lives in a registry keyed by the error object, so `toJSON`, `Object.keys`, `Reflect.ownKeys`, `util.inspect` (even `showHidden`), structured loggers and APM error walkers cannot see it. It does reveal a record id when you ask for it, so keep it out of your own logs. The evidence belongs to that exact error object and lives as long as it does: a copy, a wrapper (`new Error(..., { cause })`) or a serialized form carries none, so read it where you catch the error. Evidence only gets stronger for one error (a known draft is never replaced by `unknown`). Nothing is cleaned up or replayed for you, an accepted send is still not delivery, and the SDK cannot protect an application that asks for the evidence and logs it. These methods and the sender and regarding shapes above are the V1 email workflow.

<!-- snippet: examples/writes/email.ts#email-evidence -->
```ts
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
```

The attachment receipt's `kind` is `'created'` (earlier prerelease builds returned `'attached'`; the public contract says `'created'`). An attachment source is read with the same cancellation rules as a file upload: a pending read is abandoned when your `signal` aborts, an already-aborted signal never touches the source, and cleanup of the source is bounded.

A create or attach response that cannot be mapped (for example one without an identifier) is a `mapping` error with `outcome: 'succeeded'`: the row exists. Input problems such as a missing sender, a duplicate party, a bad attachment name or an oversize attachment are rejected before anything is sent. See [errors](errors.md).

## Verification status

Creating a draft with `from` and `to` parties, with each `priority` value and with a chosen `id`, was checked against a live non-production Dataverse environment for `0.1.0-beta.5`. No email was sent. Attachment creation, the bound `SendEmail` action and `SendEmailFromTemplate` follow Microsoft's documentation and are verified against synthetic protocol tests only.

## Platform references

- [Email table reference](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/email)
- [ActivityParty table reference](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/activityparty)
- [SendEmail action](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/sendemail?view=dataverse-latest)
- [SendEmailFromTemplate action](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/sendemailfromtemplate?view=dataverse-latest)

## Related guides

[Files and images](files-and-images.md), [operations](operations.md), [errors](errors.md), [security](security.md).
