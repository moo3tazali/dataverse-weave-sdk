import type { ChoiceDomainIr } from '../ir/schema.js';
import { RUNTIME_PACKAGE } from '../version.js';
import { BANNER, inline, propertyKey, stringLiteral } from './literals.js';
import type { ChoiceNames } from './names.js';
import { commentBlock, memberLines, type EmitOptions } from './jsdoc.js';

/** Plain runtime value of a domain, shared by validation and source emission. */
export function domainValue(choice: ChoiceDomainIr): { readonly id: string; readonly scope: string; readonly values: readonly number[]; readonly states?: Readonly<Record<number, number>> } {
  const paired = choice.members.filter((member) => member.state !== undefined);
  return {
    id: choice.id, scope: choice.scope, values: choice.members.map((member) => member.value),
    ...(paired.length > 0 ? { states: Object.fromEntries(paired.map((member) => [member.value, member.state as number])) } : {}),
  };
}

export function emitChoice(choice: ChoiceDomainIr, names: ChoiceNames, options: EmitOptions = {}): string {
  const union = choice.members.length === 0 ? 'never' : choice.members.map((member) => String(member.value)).join(' | ');
  let text = BANNER;
  text += `import type { ChoiceDomain, ChoiceValue } from '${RUNTIME_PACKAGE}';\n\n`;
  text += `export type ${names.domain} = ${stringLiteral(choice.id)};\n`;
  text += `export const ${names.domain} = ${inline(domainValue(choice))} as const satisfies ChoiceDomain<${names.domain}, ${union}>;\n\n`;
  if (choice.members.length === 0) text += `export const ${names.constant} = {} as const;\n`;
  else {
    text += `export const ${names.constant} = {\n`;
    for (const member of choice.members) {
      if (options.jsdoc === true) text += commentBlock(memberLines(member), '  ');
      text += `  ${propertyKey(names.members.get(member.value) as string)}: ${member.value} as ChoiceValue<${names.domain}, ${member.value}>,\n`;
    }
    text += '} as const;\n';
  }
  text += `export type ${names.constant} = (typeof ${names.constant})[keyof typeof ${names.constant}];\n`;
  return text;
}
