/**
 * Public Email / ActivityParty types (planning/36 section 9.1): `client.activities.email`. Type-level only, so importing them adds nothing to a bundle.
 *
 * ActivityParty is not a lookup: each party is an entity reference whose role (`from`, `to`, `cc`, `bcc`) becomes the activity party's
 * `participationtypemask` (1, 2, 3, 4). The targets each role accepts are listed here and enforced again at runtime before anything is sent.
 */
import type { AnyEntityRef, BinarySource, EntityRef, Guid } from '../index.js';

/** Logical names an ActivityParty `partyid` may bind to through this module. */
export type EmailPartyTarget = 'account' | 'contact' | 'equipment' | 'lead' | 'queue' | 'systemuser';
/** The sender of an outbound email is a user or a queue. */
export type EmailSenderTarget = 'queue' | 'systemuser';

/** A role's party list: entity references only (a lookup `Guid` is never a party, and neither is a raw email address). */
export type PartyList<Target extends string = EmailPartyTarget> = readonly EntityRef<Target>[];

/**
 * The text of a systemuser id as the sender of an email: any ordinary GUID string, or an id already branded `Guid<'systemuser'>`. An id branded for ANOTHER table (`Guid<'contact'>`) is rejected by the compiler;
 * the brand test is why the optional brand member is declared. Only the `from` role takes it (owner amendment 48); nowhere else is a bare id read as a systemuser.
 */
export type SystemUserIdText = string & {
  /** Type-only brand member, optional so a plain string and `Guid<'systemuser'>` qualify while an id branded for another table does not. It does not exist at runtime. */
  readonly __guidEntity?: 'systemuser';
};

/** The email facet a generated schema declares (`schema.facets.activities.email`), or `undefined` when the schema type does not carry one. */
type EmailFacetOf<Schema> = Schema extends { readonly facets: { readonly activities: { readonly email: infer Facet } } } ? Facet : undefined;
/** Tables the metadata allows an email to be about; with no facet in the type, any registered table type-checks (the runtime then refuses without the facet: `SCHEMA_FACT_MISSING`). */
export type EmailRegarding<Schema = unknown> = EmailFacetOf<Schema> extends { readonly regarding: infer Targets } ? (string extends keyof Targets ? AnyEntityRef : EntityRef<keyof Targets & string>) : AnyEntityRef;
/**
 * One sender: an `{ entity, id }` reference to a table the generated email facet lists for the sender role (`ref('queue', id)` only when the metadata lists queue), or a plain systemuser id text, which is
 * accepted only when the facet lists `systemuser` for the sender role. With no facet in the type, both forms type-check and the runtime then refuses (`SCHEMA_FACT_MISSING`).
 */
export type EmailSender<Schema = unknown> = EntityRef<EmailRoleTarget<Schema, 'from'>> | ('systemuser' extends EmailRoleTarget<Schema, 'from'> ? SystemUserIdText : never);
/** Tables the metadata allows in one party role; a role the metadata did not establish accepts none. With no facet in the type the documented role targets are listed. */
export type EmailRoleTarget<Schema, Role extends 'from' | 'to' | 'cc' | 'bcc'> = EmailFacetOf<Schema> extends { readonly parties: infer Roles }
  ? (Roles extends { readonly [Key in Role]: infer Targets } ? (string extends keyof Targets ? EmailPartyTarget : keyof Targets & string) : never)
  : (Role extends 'from' ? EmailSenderTarget : EmailPartyTarget);

/** Execution options that apply to a mutation: no retry profile, no formatted-value option and no replay option exist for email workflows. */
export interface EmailExecutionOptions {
  /**
   * Aborts the step. Before the request leaves it fails as `cancelled` with `outcome: 'not-submitted'`; after it left, the outcome is `unknown` and the step may have happened.
   */
  readonly signal?: AbortSignal;
  /**
   * Time limit of the step in milliseconds, an integer from 1 to 600,000; defaults to the client's timeout (30,000 ms unless configured).
   */
  readonly timeoutMs?: number;
  /** Largest response body accepted, in bytes (1 to 64 MiB); defaults to the client's limit (16 MiB unless configured). */
  readonly maxResponseBytes?: number;
}

/**
 * An outbound email to persist as a draft. Recipients are activity parties, not lookups: each role becomes the party's `participationtypemask` (`from` 1, `to` 2, `cc` 3, `bcc` 4).
 * Each role holds at most 250 parties, and the same party twice in one role is rejected (`ACTIVITY_PARTY_DUPLICATE`). The direction (outbound) is owned by the SDK.
 */
export interface EmailInput<Schema = unknown> {
  /** Subject line, at most 4,096 characters (`ACTIVITY_INPUT_INVALID` otherwise). */
  readonly subject: string;
  /**
   * Maps to the email `description`: plain text or caller-supplied HTML, at most 4,194,304 characters. It is sent untouched; sanitizing content and branding are the application's job.
   */
  readonly body: string;
  /**
   * Required, exactly ONE sender, written `from: [sender]` (a one-element tuple, so an empty or two-element list does not compile; a list built at run time with another length is `ACTIVITY_PARTY_INVALID`
   * before anything is sent). The sender is either a plain systemuser id (`from: [senderUserId]`, any GUID string; it is read as a systemuser ONLY here and ONLY when the generated email facet lists
   * `systemuser` for the sender role, `ACTIVITY_PARTY_TARGET_UNSUPPORTED` otherwise) or an explicit reference to another table the facet lists for the role, in practice `ref('queue', id)`.
   * GUID syntax is checked before sending (`ACTIVITY_REFERENCE_INVALID`); that does not prove the record exists or that it is a systemuser. A client bound with `withCaller` does not change the sender party.
   */
  readonly from: readonly [EmailSender<Schema>];
  /**
   * Required recipients: account, contact, equipment, lead, queue or user references. Dataverse, not the SDK, decides whether an empty list can be sent.
   */
  readonly to: PartyList<EmailRoleTarget<Schema, 'to'>>;
  /** Optional carbon-copy recipients, with the same allowed targets as `to`. */
  readonly cc?: PartyList<EmailRoleTarget<Schema, 'cc'>>;
  /** Optional blind-carbon-copy recipients, with the same allowed targets as `to`. */
  readonly bcc?: PartyList<EmailRoleTarget<Schema, 'bcc'>>;
  /**
   * The record the email is about, as an `{ entity, id }` pair (`ref(...)` builds one, and so does an object literal). The entity must be one the generated email facet lists
   * (`ACTIVITY_REGARDING_INELIGIBLE` otherwise, `ACTIVITY_REGARDING_UNKNOWN` for a table the schema does not register); the editor lists exactly those tables. It binds through the navigation the metadata names for it.
   */
  readonly regarding?: EmailRegarding<Schema>;
  /**
   * Importance of the draft, sent as the email's `prioritycode`: `low` (0), `normal` (1) or `high` (2). Omitted, the draft carries no priority and Dataverse applies its default.
   * Any other value is `ACTIVITY_INPUT_INVALID` before anything is sent. A template send takes no priority.
   */
  readonly priority?: 'low' | 'normal' | 'high';
}

/** A file to attach to a draft email. The content is buffered in memory and sent base64-encoded in one request. */
export interface AttachmentInput {
  /**
   * File name: 1 to 255 characters, no path separator, control character or surrounding whitespace (`BINARY_NAME_INVALID`). It is also used as the attachment subject.
   */
  readonly name: string;
  /** Plain `type/subtype` media type (`BINARY_CONTENT_TYPE_INVALID` otherwise); defaults to `application/octet-stream`. */
  readonly contentType?: string;
  /**
   * The content, as the same `BinarySource` an upload takes. It must not be empty (`ATTACHMENT_EMPTY`) and is limited to 32 MiB (`ATTACHMENT_TOO_LARGE`); larger content belongs in a File column.
   */
  readonly data: BinarySource;
}

/**
 * Receipt of a created attachment row (`activitymimeattachment`). It proves the attachment row exists, not that the email was sent.
 */
export interface AttachmentReceipt {
  /** Discriminant of an attachment receipt: the attachment row was created (planning/36 section 9.1). Before Phase 4 this read `'attached'`. */
  readonly kind: 'created';
  /** Identifier of the new attachment row. */
  readonly id: Guid<'activitymimeattachment'>;
  /** Reference to the new attachment row. */
  readonly recordRef: EntityRef<'activitymimeattachment'>;
  /** Reference to the draft the attachment belongs to. */
  readonly email: EntityRef<'email'>;
  /** The attachment file name as sent. */
  readonly name: string;
  /** The media type as sent, after the default `application/octet-stream` was applied. */
  readonly contentType: string;
  /** Size of the content in bytes (before base64 encoding). */
  readonly sizeBytes: number;
  /** Always `created`: Dataverse answered the create with 201 or 204. */
  readonly status: 'created';
}

/**
 * Dataverse accepted the send operation. It never means SMTP delivery, recipient receipt or mailbox processing: that is outside the Web API contract.
 * `unknown` is a success response that does not prove processing (any 2xx other than 200 or 204).
 */
export interface SendEmailReceipt {
  /** Discriminant of a send receipt: the send was requested, not completed. */
  readonly kind: 'send-requested';
  /** The email the send was requested for: the draft, or for a template send the email Dataverse created. */
  readonly email: EntityRef<'email'>;
  /**
   * `accepted` when Dataverse answered 200 or 204; `unknown` for any other 2xx, which proves only that the request was received.
   */
  readonly status: 'accepted' | 'unknown';
  /**
   * Correlation id Dataverse returned for the send request (the `req_id` response header) when it was present and well formed; useful for support, not for correlating delivery.
   */
  readonly requestId?: string;
}

/**
 * What a failed email step left behind, from `client.activities.email.draftEvidence(error)`. `draft: 'known'` carries the persisted draft (a failed `attach` or `send`); `draft: 'unknown'` means no
 * identity is available (a failed `create` or `sendFromTemplate`), and the draft may or may not exist: reconcile by your own business keys, never by guessing an id. `outcome` is the failed step's
 * outcome (`not-submitted`, `failed`, `unknown` or, for an unmappable success, `succeeded`). It is evidence, not a promise that the step can be repeated.
 */
export type EmailDraftEvidence =
  | {
    /** The persisted draft is identified: `email` names it. */
    readonly draft: 'known';
    /** Reference to the persisted draft (reveals a record id: keep it out of logs). */
    readonly email: EntityRef<'email'>;
    /** The step that failed on that draft. */
    readonly failedStep: 'attach' | 'send';
    /** The failed step's outcome: whether it may have happened. */
    readonly outcome: 'not-submitted' | 'failed' | 'unknown' | 'succeeded';
  }
  | {
    /** No draft identity is available; a draft may or may not exist. */
    readonly draft: 'unknown';
    /** The step that failed before any identity was learned. */
    readonly failedStep: 'create' | 'sendFromTemplate';
    /** The failed step's outcome: whether it may have happened. */
    readonly outcome: 'not-submitted' | 'failed' | 'unknown' | 'succeeded';
  };

/**
 * A persisted draft email, used to attach files and send it. It holds no row data. Each step is its own request, so a later failure leaves earlier work in place:
 * if `attach` or `send` fails, the draft still exists and this handle stays usable. Steps are never retried or replayed.
 */
export interface EmailHandle {
  /** Identifier of the draft email. */
  readonly id: Guid<'email'>;
  /** Reference to the draft email, for ordinary reads and for use as a record reference elsewhere. */
  readonly recordRef: EntityRef<'email'>;
  /**
   * Attaches a file to the draft as an `activitymimeattachment` row. The content is read fully into memory (up to 32 MiB) and base64-encoded. The step is never replayed: after an `unknown`
   * outcome the attachment may exist, so check the draft before attaching again. Errors carry `details.operation` of `email.attach`.
   * @param input - File name, optional media type and content.
   * @param options - `signal`, `timeoutMs` and `maxResponseBytes`; no retry, formatting or replay option exists.
   * @returns A receipt of the created attachment row.
   * @throws `DataverseError` with feature `activity`: `ATTACHMENT_EMPTY`, `ATTACHMENT_TOO_LARGE`, `BINARY_NAME_INVALID`, `BINARY_CONTENT_TYPE_INVALID`, `BINARY_UPLOAD_INVALID` or `ACTIVITY_OPTION_INVALID` before sending;
   * a `mapping` error with `outcome: 'succeeded'` (the row exists) when the response cannot be mapped, for example `RESPONSE_STATUS_UNEXPECTED`.
   */
  attach(input: AttachmentInput, options?: EmailExecutionOptions): Promise<AttachmentReceipt>;
  /**
   * Sends the draft by running the bound `SendEmail` action. `accepted` means Dataverse took the request; it never means SMTP delivery, receipt by a recipient or mailbox processing. The step is never
   * replayed: after an `unknown` outcome, check the email's state in Dataverse before sending again, because a second call is a new request. Errors carry `details.operation` of `email.send`.
   * Known draft recovery through `draftEvidence(error)` includes invalid execution options or signals and later send failures; the identity remains outside safe error serialization.
   * @param options - `signal`, `timeoutMs` and `maxResponseBytes`.
   * @returns A receipt with status `accepted` (200 or 204) or `unknown` (any other 2xx).
   * @throws `DataverseError` with feature `activity`: `ACTIVITY_OPTION_INVALID` before sending; kind `http` with `outcome: 'failed'` when Dataverse rejects it; `outcome: 'unknown'` when the response was lost.
   */
  send(options?: EmailExecutionOptions): Promise<SendEmailReceipt>;
}

/** The unsaved email of a template send: parties are required, subject and body may come from the template. */
export type EmailTemplateTarget<Schema = unknown> = Omit<EmailInput<Schema>, 'subject' | 'body' | 'regarding' | 'priority'> & Partial<Pick<EmailInput<Schema>, 'subject' | 'body'>>;

/**
 * Input of a template send: the template, the record it renders against and the unsaved email that carries the parties. Dataverse decides whether a template fits the record;
 * this is not template authoring.
 */
export interface SendFromTemplateInput<Schema = unknown> {
  /** Identifier of an email template (`ACTIVITY_TEMPLATE_INVALID` when it is not a GUID). */
  readonly template: Guid<'template'>;
  /**
   * The record the template renders against; it is also the email's regarding: an `{ entity, id }` pair of a table the generated email facet lists (`ACTIVITY_REGARDING_INELIGIBLE`,
   * `ACTIVITY_REGARDING_UNKNOWN`). It is sent as the action's `Regarding` entity parameter.
   */
  readonly regarding: EmailRegarding<Schema>;
  /**
   * The unsaved email: `from` and `to` are required; `subject` and `body` are optional because the template can supply them. It has no `regarding` of its own.
   */
  readonly target: EmailTemplateTarget<Schema>;
}

/**
 * The email workflow of `client.activities.email`: create a draft, attach files, send it, or send from a template. Nothing is retried or replayed, and errors carry `feature: 'activity'`.
 */
export interface EmailModule<Schema = unknown> {
  /**
   * Persists a draft email and its parties in one request (a deep insert) and returns a handle for attaching and sending. It does not send anything. Errors carry `details.operation` of `email.create`.
   * @param input - Subject, body, party lists, optional regarding and optional priority.
   * @param options - `signal`, `timeoutMs` and `maxResponseBytes`; `id` names the draft's identifier (a GUID, lower-cased before sending). The response must identify that draft.
   * @returns A handle with the draft's `id` and `recordRef`.
   * @throws `DataverseError` with feature `activity` and `outcome: 'not-submitted'`: `ACTIVITY_INPUT_INVALID`, `ACTIVITY_PARTY_INVALID`, `ACTIVITY_PARTY_TARGET_UNSUPPORTED`, `ACTIVITY_PARTY_DUPLICATE`, `ACTIVITY_REFERENCE_INVALID`,
   * `ACTIVITY_REGARDING_UNKNOWN`, `ACTIVITY_REGARDING_INELIGIBLE`, `ACTIVITY_OPTION_INVALID`, or `ADDRESS_INVALID` for a malformed `id`, or a `configuration` error `SCHEMA_FACT_MISSING` when the schema has no email facet; a `mapping` error with `outcome: 'succeeded'` (the draft exists) when the response has no usable identifier, or `MUTATION_IDENTITY_INVALID` when it names another record than `id`.
   * @example
   * ```ts
   * const draft = await client.activities.email.create({
   *   subject: 'Welcome',
   *   body: '<p>Hello from Example.</p>',
   *   from: [ref('systemuser', userId)],
   *   to: [ref(Contact, contactId)],
   * });
   * ```
   */
  create(input: EmailInput<Schema>, options?: EmailExecutionOptions & { readonly id?: Guid<'email'> }): Promise<EmailHandle>;
  /**
   * A handle over a draft that already exists, so attaching and sending stay independent operations (for example after `draftEvidence` reported a known draft). No request is made and the draft is not checked: the first `attach` or `send` does.
   * @param draft - A reference to the email, `{ entity: 'email', id }` (`ACTIVITY_REFERENCE_INVALID` otherwise).
   * @returns A handle with the same `attach` and `send`.
   */
  draft(draft: EntityRef<'email'>): Promise<EmailHandle>;
  /**
   * The explicit recovery accessor: what a failed email step left behind (see {@link EmailDraftEvidence}). It reads a registry keyed by the thrown error, never a property of the error, so the identity is
   * absent from `toJSON`, enumeration, `util.inspect`, diagnostics and logs; call it only where you mean to use the id. It never throws and resolves `undefined` for anything that is not an email-step error.
   * @param error - Any caught value.
   * @returns The evidence, or `undefined`.
   * @example
   * ```ts
   * try {
   *   await (await client.activities.email.create(input)).attach(file);
   * } catch (error) {
   *   const evidence = await client.activities.email.draftEvidence(error);
   *   if (evidence?.draft === 'known') {
   *     const draft = await client.activities.email.draft(evidence.email); // continue or clean up deliberately
   *   }
   * }
   * ```
   */
  draftEvidence(error: unknown): Promise<EmailDraftEvidence | undefined>;
  /**
   * Wraps the `SendEmailFromTemplate` action: Dataverse renders the template against `regarding` and creates and sends the email in one request. After an `unknown` outcome the email may have been sent, so check
   * before calling it again. Errors carry `details.operation` of `email.sendFromTemplate`.
   * @param input - The template id, the regarding record and the unsaved email target.
   * @param options - `signal`, `timeoutMs` and `maxResponseBytes`.
   * @returns A send receipt whose `email` is the email Dataverse produced; status `accepted` for 200 or 204, otherwise `unknown`.
   * @throws `DataverseError` with feature `activity`: `ACTIVITY_INPUT_INVALID`, `ACTIVITY_TEMPLATE_INVALID`, `ACTIVITY_REGARDING_UNKNOWN`, `ACTIVITY_PARTY_*` or `ACTIVITY_OPTION_INVALID` before sending; a `mapping` error `MISSING_ENTITY_ID` with
   * `outcome: 'succeeded'` when the response does not identify the email (the action ran).
   */
  sendFromTemplate(input: SendFromTemplateInput<Schema>, options?: EmailExecutionOptions): Promise<SendEmailReceipt>;
}
/** The activity workflows of a client, exposed as `client.activities`. Email is the only workflow in this release. */
export interface ActivitiesModule<Schema = unknown> {
  /** Create, attach to, send and template-send email activities. */
  readonly email: EmailModule<Schema>;
}
