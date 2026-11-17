# FetchXML

FetchXML is Dataverse's own XML query language. It can do things the OData builder cannot, such as aggregates with filters, link-entity joins with outer-join semantics, and the exact query a model-driven app runs. `client.fetchXml.query` runs authored FetchXML. The SDK validates it, adds paging safely, and hands each row to a decoder you write.

## What to use, and why

Use FetchXML when you already have it (copied from Advanced Find, a view, or an older codebase), or when you need a construct that has no builder equivalent. For ordinary reads prefer [`query`](query-dsl.md), because the builder is typed and FetchXML is not.

Nothing is inferred from the XML string. The attributes and aliases are authored by you, so the result rows are decoded by your function, built with `defineFetchResult` from `dataverse-weave/fetchxml`. A FetchXML result may omit an attribute whose value is null. Your decoder decides that "absent" and "null" mean the same, as the example does.

The descriptor you pass (`entity: Account`) is checked against the `entity` element of the XML. A mismatch is rejected rather than trusted.

## A first query

Numbers come back as their exact source text, so a decimal attribute is decoded with `money(...)` instead of `Number(...)`.

<!-- snippet: examples/reads/fetchxml.ts#fetchxml-query -->
```ts
import { money, type DataverseClient } from 'dataverse-weave';
import { defineFetchResult } from 'dataverse-weave/fetchxml';
import { Account, type Schema } from '../../dataverse.generated/index.js';
const activeAccounts = `
<fetch>
  <entity name="account">
    <attribute name="name" />
    <attribute name="revenue" />
    <filter><condition attribute="statecode" operator="eq" value="0" /></filter>
    <order attribute="name" />
  </entity>
</fetch>`;
// FetchXML rows are authored aliases and values, not entities: nothing is inferred from the XML string, so a decoder is required.
const decodeAccount = defineFetchResult((row) => ({
  name: typeof row.name === 'string' ? row.name : null, // FetchXML may omit a null-valued attribute: absent and null both mean "no value" here
  revenue: typeof row.revenue === 'string' ? money(row.revenue) : null, // numbers arrive as their exact source text
}));
export async function listActiveAccounts(client: DataverseClient<Schema>) {
  const page = await client.fetchXml.query({ xml: activeAccounts, entity: Account, decode: decodeAccount, pageSize: 100 });
  return page.items; // { name: string | null; revenue: DecimalString | null }[]
}
```

Authored FetchXML is checked for structure (no DTD or entity declarations, bounded size and depth) but its values are not escaped for you, so never concatenate untrusted input into it; see [Security](security.md#authored-query-text). Text with an unpaired UTF-16 surrogate is rejected with `QUERY_TEXT_INVALID` before any request.

## Paging

Dataverse pages FetchXML with a paging cookie. You do not write `page` or `paging-cookie` yourself. The SDK keeps the cookie, validates that it came from the response it belongs to, and returns a page whose `next()` continues. If you author `page` or `paging-cookie` in the XML, the SDK rejects the query, because a hand-edited cookie can skip or repeat rows. A page size is passed as an option, and combining `top` with it is refused for the same reason as in the [query builder](query-dsl.md).

<!-- snippet: examples/reads/fetchxml.ts#fetchxml-paging -->
```ts
export async function allActiveAccountNames(client: DataverseClient<Schema>) {
  const names: (string | null)[] = [];
  let page = await client.fetchXml.query({ xml: activeAccounts, entity: Account, decode: decodeAccount, pageSize: 500 });
  for (;;) {
    names.push(...page.items.map((item) => item.name));
    const next = await page.next(); // the SDK carries the validated paging cookie; you never touch page or paging-cookie
    if (next === undefined) return names;
    page = next;
  }
}
```

The usual rule of [paging](paging.md) holds: only `hasNext` being false means you have everything.

## Aggregates

An aggregate FetchXML query has `aggregate="true"` and aliases on its attributes. Its rows have no entity id and no paging. This is also the way to filter an aggregate, which the typed [aggregate builder](aggregates.md) does not offer.

<!-- snippet: examples/reads/fetchxml.ts#fetchxml-aggregate -->
```ts
const revenueTotal = `
<fetch aggregate="true">
  <entity name="account">
    <attribute name="revenue" alias="total" aggregate="sum" />
    <attribute name="accountid" alias="accounts" aggregate="count" />
  </entity>
</fetch>`;
export async function totalRevenue(client: DataverseClient<Schema>) {
  const decode = defineFetchResult((row) => ({
    total: typeof row.total === 'string' ? money(row.total) : null,
    accounts: typeof row.accounts === 'string' ? Number(row.accounts) : 0,
  }));
  const page = await client.fetchXml.query({ xml: revenueTotal, entity: Account, decode });
  return page.items[0]; // aggregate rows have no entity id and no paging
}
```

## Failure and recovery

FetchXML fails in two distinct ways.

The first is rejection before sending (`kind: 'query'`, `feature: 'fetchxml'`, `outcome: 'not-submitted'`). The XML is not well formed, it uses a construct the SDK forbids, you wrote `page` or `paging-cookie` yourself, you combined `top` with a page size, or the entity element does not match the descriptor. Fix the XML.

The second is an unusable response (`kind: 'mapping'`, `feature: 'fetchxml'`). The service answered, but the paging cookie was not acceptable or a row could not be decoded, or your decoder threw. The query ran, so repeating it returns the same thing. The SDK never repairs or invents a cookie, because a guessed cookie can silently skip rows. Fix the decoder, or use a smaller query. One paging limit is reported differently: when the service returns no paging cookie, `next()` can page only up to 50,000 records, and beyond that it throws `FETCHXML_PAGING_LIMIT_EXCEEDED` with `kind: 'query'` (not `mapping`), because the SDK will not guess a continuation. Narrow the query or add a filter that partitions the rows.

<!-- snippet: examples/reads/fetchxml.ts#failure-recovery -->
```ts
import { isDataverseError } from 'dataverse-weave';
export async function runOrExplain(client: DataverseClient<Schema>, xml: string): Promise<string> {
  try {
    const page = await client.fetchXml.query({ xml, entity: Account, decode: defineFetchResult((row) => row.name), pageSize: 50 });
    return `${page.items.length} rows, more: ${page.hasNext}`;
  } catch (error) {
    if (isDataverseError(error, 'query') && error.details.feature === 'fetchxml') {
      // Rejected before sending: not well-formed, a forbidden construct, page or paging-cookie authored by hand,
      // top combined with a page size, or an entity element that does not match the descriptor.
      return `fix the FetchXML (${error.details.code})`;
    }
    if (isDataverseError(error, 'mapping') && error.details.feature === 'fetchxml') {
      // The service answered but the paging cookie or a row was unusable, or your decoder threw. The cookie is never repaired or invented.
      return `unusable response (${error.details.code})`;
    }
    throw error;
  }
}
```

Other failures are as for any read: throttling and transport errors are retried within the read budget, and an unknown outcome on a read can be repeated ([retry](retry.md)). A FetchXML query whose URL is too long can use the [long query fallback](long-query-fallback.md).

If a column your decoder expects is no longer there, the decoder is where you choose to tolerate or reject it. See [schema drift](schema-drift.md).

## What is not confirmed

The scanner accepts only the five predefined XML entities (`&lt; &gt; &amp; &quot; &apos;`) and valid numeric character references; any other `&name;`, including a name that happens to exist on every JavaScript object such as `&constructor;`, is `FETCHXML_XML_FORBIDDEN` before anything is sent.

Real FetchXML has many constructs, including link entities, aliased attributes, date grouping and per-attribute options. The SDK validates structure and binding, not every semantic rule of Dataverse. Behavior with unusual constructs has not been checked against a real organization in this release, so verify those against your environment.

## Platform references

Microsoft Learn documents the language: [FetchXML overview](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/fetchxml/overview), [page results](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/fetchxml/page-results) and [aggregate data](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/fetchxml/aggregate-data).
