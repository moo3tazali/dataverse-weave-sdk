/** Form descriptor types. Descriptors carry only statically known membership; every runtime value (current value, visibility, loaded state) stays dynamic. */
import type { AnyEntityDescriptorShape, EntityOf, FieldsOf } from '../schema/types.js';

/** Field kinds a host form can expose. Int64, Guid, File and Image columns have no form attribute. */
export type HostFieldKind = 'string' | 'memo' | 'boolean' | 'integer' | 'double' | 'decimal' | 'money' | 'datetime' | 'choice' | 'multichoice' | 'lookup';
/**
 * The field names of an entity descriptor whose kind a host form can expose (see {@link HostFieldKind}). A form can declare attributes only from these.
 *
 * @typeParam Entity - The entity descriptor type.
 */
export type HostFieldKeys<Entity> = { [Key in keyof FieldsOf<Entity>]-?: FieldsOf<Entity>[Key] extends { readonly kind: HostFieldKind } ? Key : never }[keyof FieldsOf<Entity>] & string;

/** `true` binds the entity field of that name; `{ settable: false }` records the host fact that the attribute rejects setValue (for example `statecode`). */
export type AttributeSpec = true | { readonly settable?: false };
/** A PartyList attribute is not an entity field: the form declares it with its permitted target descriptors. */
export interface PartyListSpec {
  /** Entity descriptors of the tables the party list may reference; `defineForm` requires at least one. */
  readonly targets: readonly AnyEntityDescriptorShape[];
}
/**
 * A control declared on the form.
 *
 * @typeParam Attribute - The attribute and party list names the control may bind to.
 */
export interface ControlSpec<Attribute extends string = string> {
  /** The declared attribute or party list this control shows. Omit it for a control with no attribute. */
  readonly attribute?: Attribute;
}
/**
 * A section declared in a tab.
 *
 * @typeParam Control - The control names the section may list.
 */
export interface SectionSpec<Control extends string = string> {
  /** Names of declared controls in this section; `defineForm` rejects a name that is not declared. Omitted means none. */
  readonly controls?: readonly Control[];
}
/**
 * A tab declared on the form.
 *
 * @typeParam Control - The control names its sections may list.
 */
export interface TabSpec<Control extends string = string> {
  /** The tab's sections by name. */
  readonly sections?: { readonly [name: string]: SectionSpec<Control> };
}
/** Quick view: the related entity and the attributes of it the form shows. Control names equal the attribute logical names. */
export interface QuickViewSpec {
  /** Entity descriptor of the related table the quick view shows. */
  readonly entity: AnyEntityDescriptorShape;
  /** Logical names of the related entity's fields the quick view shows; each must be a field a host form can expose. */
  readonly fields: readonly string[];
}
/** A subgrid declared on the form. */
export interface SubgridSpec {
  /** Entity descriptor of the rows the subgrid shows. When given, the subgrid handle is typed to it and selected rows are checked against it; when omitted the handle is untyped. */
  readonly target?: AnyEntityDescriptorShape;
}

type Names<Value> = Extract<keyof Value, string>;
type NoExtra<Value, Allowed> = { readonly [Key in Exclude<keyof Value, Allowed>]: never };
/** The checked shape of a quick view map: each entry's `fields` may name only host-exposable fields of that entry's entity. */
export type QuickViewsFor<Views> = { readonly [Name in keyof Views]: { readonly entity: AnyEntityDescriptorShape; readonly fields: readonly HostFieldKeys<Views[Name] extends { readonly entity: infer Entity } ? Entity : never>[] } };

/** The member maps of a form descriptor, keyed by member name. Their precise types come from the definition passed to `defineForm`. */
export interface FormMembers {
  /** Attributes bound to entity fields, by field name. */
  readonly attributes: object;
  /** Party list attributes, by name. */
  readonly partyLists: object;
  /** Controls, by name. */
  readonly controls: object;
  /** Tabs with their sections, by name. */
  readonly tabs: object;
  /** Quick views, by name. */
  readonly quickViews: object;
  /** Subgrids, by name. */
  readonly subgrids: object;
}

/** The checked, frozen descriptor `defineForm` returns (and generated form files export). */
export interface FormDescriptor<Entity extends AnyEntityDescriptorShape = AnyEntityDescriptorShape, Members extends FormMembers = FormMembers> {
  /** Marks the object as a form descriptor. */
  readonly kind: 'form';
  /** The entity descriptor of the table this form belongs to. */
  readonly entity: Entity;
  /** The form identity checked against the host form when the host exposes it. Belongs to the consumer's artifact, never to examples. */
  readonly id?: string;
  /** Declared attributes by field name: `true`, or `{ settable: false }` when the host rejects `setValue`. */
  readonly attributes: Members['attributes'];
  /** Declared party list attributes by name, each with its permitted target descriptors. */
  readonly partyLists: Members['partyLists'];
  /** Declared controls by name, each optionally bound to an attribute. */
  readonly controls: Members['controls'];
  /** Declared tabs by name, each with its sections and the controls in them. */
  readonly tabs: Members['tabs'];
  /** Declared quick views by name. Whether one is loaded stays a runtime fact. */
  readonly quickViews: Members['quickViews'];
  /** Declared subgrids by name. */
  readonly subgrids: Members['subgrids'];
}
/** A form descriptor with its entity and members widened, for code that accepts any descriptor (such as the fake host's `form` option). */
export type AnyFormDescriptor = FormDescriptor<AnyEntityDescriptorShape, FormMembers>;

/**
 * The input to `defineForm`: the entity descriptor, an optional form id and the members the form is expected to hold. `defineForm` checks the members
 * against the entity and against each other and rejects anything a host form cannot hold (Int64, Guid, File and Image columns).
 *
 * @typeParam Entity - The entity descriptor type.
 * @typeParam Attributes - The attribute map type.
 * @typeParam PartyLists - The party list map type.
 * @typeParam Controls - The control map type.
 * @typeParam Tabs - The tab map type.
 * @typeParam Quick - The quick view map type.
 * @typeParam Subgrids - The subgrid map type.
 */
export interface FormDefinition<
  Entity extends AnyEntityDescriptorShape,
  Attributes extends object,
  PartyLists extends object,
  Controls extends object,
  Tabs extends object,
  Quick extends object,
  Subgrids extends object,
> {
  /** The entity descriptor of the table the form belongs to. */
  readonly entity: Entity;
  /** The form's GUID, checked against the host form when the host exposes it. Optional. */
  readonly id?: string;
  /** Attributes by field name; only fields of `entity` whose kind a host form can expose are allowed, and any other key is a type error. */
  readonly attributes: Attributes & NoExtra<Attributes, HostFieldKeys<Entity>>;
  /** Party list attributes by name, each with the descriptors of the tables it may reference. Names must not collide with attributes or entity fields. */
  readonly partyLists?: PartyLists;
  /** Controls by name; `attribute` must name a declared attribute or party list. */
  readonly controls?: Controls;
  /** Tabs by name, each with sections that list declared controls. */
  readonly tabs?: Tabs;
  /** Quick views by name. */
  readonly quickViews?: Quick;
  /** Subgrids by name. */
  readonly subgrids?: Subgrids;
}

/** The form descriptor `defineForm` returns for one form definition: the entity, attributes, party lists, controls, tabs, quick views and subgrids it declares. */
export type DefinedForm<Entity extends AnyEntityDescriptorShape, Attributes extends object, PartyLists extends object, Controls extends object, Tabs extends object, Quick extends object, Subgrids extends object> =
  FormDescriptor<Entity, { attributes: Attributes; partyLists: PartyLists; controls: Controls; tabs: Tabs; quickViews: Quick; subgrids: Subgrids }>;

/** The type of `defineForm`: checks a form definition against the schema's entity and field names and returns it as a typed form descriptor. */
export interface DefineForm {
  <
    const Entity extends AnyEntityDescriptorShape,
    const Attributes extends { readonly [Key in HostFieldKeys<Entity>]?: AttributeSpec },
    const PartyLists extends { readonly [Name: string]: PartyListSpec } = {},
    const Controls extends { readonly [Name: string]: ControlSpec<Names<Attributes> | Names<PartyLists>> } = {},
    const Tabs extends { readonly [Name: string]: TabSpec<Names<Controls>> } = {},
    const Quick extends QuickViewsFor<Quick> = {},
    const Subgrids extends { readonly [Name: string]: SubgridSpec } = {},
  >(definition: FormDefinition<Entity, Attributes, PartyLists, Controls, Tabs, Quick, Subgrids>): DefinedForm<Entity, Attributes, PartyLists, Controls, Tabs, Quick, Subgrids>;
}
export type { EntityOf };
