import { fail } from '../errors.js';
import { IR_LIMITS, type ChoiceDomainIr, type ChoiceMemberIr } from '../ir/schema.js';
import type { RawOption, RawOptionSet } from '../metadata/wire.js';
import { canonicalCompact, compareCodeUnits } from '../util/json.js';

const SET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** English (en-US), the only label language that may name a generated choice member. Never caller- or user-dependent. */
export const NAMING_LANGUAGE = 1033;

/**
 * The English label of an option, trimmed; absent when there is none or it is blank. Reads LocalizedLabels only,
 * so the result cannot vary with the calling user's language, and does not depend on label order.
 */
function englishLabel(option: RawOption): string | undefined {
  const candidates = option.labels.filter((label) => label.languageCode === NAMING_LANGUAGE).map((label) => label.label.trim()).filter((text) => text.length > 0).sort(compareCodeUnits);
  return candidates[0];
}

/**
 * The option's label in the requested language, trimmed; absent when labels were not requested or there is no usable label. It is a separate field from the English
 * label, so symbol naming (which reads the English label only) cannot change when labels are on.
 */
function displayLabel(option: RawOption, languageCode: number | undefined): string | undefined {
  if (languageCode === undefined) return undefined;
  const candidates = option.labels.filter((label) => label.languageCode === languageCode).map((label) => label.label.trim()).filter((text) => text.length > 0 && text.length <= IR_LIMITS.maxDisplayLength).sort(compareCodeUnits);
  return candidates[0];
}

/** Builds one choice domain. Global sets are identified by name, local sets by entity and attribute. `labelLanguage` is passed only when labels were requested. */
export function choiceDomainFor(entity: string, attribute: string, set: RawOptionSet, status = false, labelLanguage?: number): ChoiceDomainIr {
  let id: string;
  let scope: 'global' | 'local';
  if (set.isGlobal) {
    if (set.name === undefined || !SET_NAME.test(set.name)) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `A global choice used by ${entity}.${attribute} has no valid name.`);
    id = `global:${set.name.toLowerCase()}`;
    scope = 'global';
  } else {
    id = `local:${entity}.${attribute}`;
    scope = 'local';
  }
  const seen = new Set<number>();
  const members: ChoiceMemberIr[] = [];
  for (const option of set.options) {
    if (seen.has(option.value)) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `Choice ${id} repeats value ${option.value}.`);
    seen.add(option.value);
    const label = englishLabel(option);
    const display = displayLabel(option, labelLanguage);
    members.push({ value: option.value, ...(status && option.state !== undefined ? { state: option.state } : {}), ...(label ? { label } : {}), ...(display === undefined ? {} : { displayName: display }) });
  }
  members.sort((left, right) => left.value - right.value);
  return { id, scope, ...(set.isGlobal && set.isCustom ? { custom: true as const } : {}), members };
}

/** Registers a domain; a shared global set must agree everywhere it is used. */
export function registerDomain(domains: Map<string, ChoiceDomainIr>, domain: ChoiceDomainIr): void {
  const existing = domains.get(domain.id);
  if (existing === undefined) { domains.set(domain.id, domain); return; }
  if (canonicalCompact(existing) !== canonicalCompact(domain)) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `Choice ${domain.id} has conflicting definitions across attributes.`);
}
