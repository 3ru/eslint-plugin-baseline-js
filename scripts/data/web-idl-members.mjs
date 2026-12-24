import { readFileSync } from "node:fs";
import { parseAll } from "@webref/idl";
import { parse } from "webidl2";

/**
 * The definitions of the current specifications, then the reviewed ones of the members that
 * browser-compat-data lists and no current specification defines.
 */
export async function loadWebIdl() {
  const supplement = readFileSync(new URL("./supplement.idl", import.meta.url), "utf8");
  return { ...(await parseAll()), supplement: parse(supplement) };
}

/** @typedef {Omit<import("webidl2").IterableDeclarationMemberType, "type"> & {type: "async_iterable"}} AsyncIterableMember */
/** @typedef {import("../../src/baseline/types").WriteEffect} WriteEffect */
/** @typedef {import("../../src/baseline/types").PropertyTraits} PropertyTraits */

/**
 * `fixed` tells whether no program can delete or redefine the member.
 * @typedef {{ isOperation: boolean, write: WriteEffect, fixed?: true }} Member
 */

/** @type {Member} */
const operation = { isOperation: true, write: "replaces" };
/** @type {Member} */
const readOnly = { isOperation: false, write: "keeps" };

/** @param {string[]} names @returns {[name: string, member: Member][]} */
function operations(...names) {
  return names.map((name) => [name, operation]);
}

const iterationMembers = operations("@@iterator", "entries", "keys", "values", "forEach");

/**
 * The members that one declaration gives to an interface or to a namespace.
 *
 * @param {import("webidl2").IDLInterfaceMemberType | AsyncIterableMember} member
 * @returns {Iterable<[name: string, member: Member]>}
 */
function* membersIn(member) {
  switch (member.type) {
    case "const":
      yield [member.name, { ...readOnly, fixed: true }];
      break;
    case "attribute":
      yield [member.name, { isOperation: false, write: writeTo(member) }];
      if (member.special === "stringifier") yield* operations("toString");
      break;
    case "operation":
      if (member.name) yield* operations(member.name);
      if (member.special === "stringifier") yield* operations("toString");
      if (member.special === "getter" && member.arguments[0]?.idlType.idlType === "unsigned long")
        yield* operations("@@iterator");
      break;
    case "iterable":
    case "async_iterable":
      if (member.type === "iterable" && !member.async) {
        yield* iterationMembers;
      } else {
        yield* operations("@@asyncIterator", "values");
        if (member.idlType.length === 2) yield* operations("entries", "keys");
      }
      break;
    case "maplike":
    case "setlike":
      yield* iterationMembers;
      yield* [...operations("has"), ["size", readOnly]];
      if (member.type === "maplike") yield* operations("get");
      if (!member.readonly)
        yield* operations(member.type === "maplike" ? "set" : "add", "delete", "clear");
      break;
  }
}

/**
 * What an assignment to an attribute does. `[Replaceable]` defines a property on the object. The setter
 * of `[LegacyLenientSetter]` does nothing, also in strict code. Any other read-only attribute has none.
 * https://webidl.spec.whatwg.org/#dfn-attribute-setter
 *
 * @param {import("webidl2").AttributeMemberType} attribute
 * @returns {WriteEffect}
 */
function writeTo({ readonly, extAttrs }) {
  const names = extAttrs.map(({ name }) => name);
  if (!readonly || names.includes("PutForwards") || names.includes("LegacyLenientSetter"))
    return "sets";
  return names.includes("Replaceable") ? "replaces" : "keeps";
}

/**
 * `[LegacyUnforgeable]` makes an operation read-only, and no program can delete or redefine a member
 * that has it.
 * https://webidl.spec.whatwg.org/#LegacyUnforgeable
 *
 * @param {Member} member
 * @returns {Member}
 */
function unforgeable(member) {
  return { ...member, write: member.isOperation ? "keeps" : member.write, fixed: true };
}

/**
 * `own` tells whether objects have the member themselves instead of inheriting it.
 * @typedef {Member & { own: boolean }} InstanceMember
 */

/** @param {Member} member @returns {PropertyTraits} */
export function propertyTraits({ write, fixed }) {
  return { ...(write !== "replaces" && { write }), ...(fixed && { fixed }) };
}

/** @param {InstanceMember} member @returns {PropertyTraits & { ownProperty?: true }} */
export function instanceTraits(member) {
  return { ...propertyTraits(member), ...(member.own && { ownProperty: true }) };
}

/**
 * Partial definitions of one name are merged. `parents` holds the inherited interface and the mixins.
 * `statics` holds the members of the interface object or of the namespace. `attributes` holds the
 * named type of each attribute, or null for a union or a generic type.
 * @typedef {{
 *   kind: "interface" | "interface mixin" | "namespace" | null,
 *   members: Map<string, InstanceMember>,
 *   statics: Map<string, Member>,
 *   attributes: Map<string, string | null>,
 *   parents: Set<string>,
 *   global: boolean,
 * }} Definition
 */

/**
 * @param {Record<string, import("webidl2").IDLRootType[]>} specs
 * @returns {ReadonlyMap<string, Definition>}
 */
export function readDefinitions(specs) {
  /** @type {Map<string, Definition>} */
  const definitions = new Map();

  /** @param {string} name */
  function definitionFor(name) {
    let definition = definitions.get(name);
    if (!definition) {
      definition = {
        kind: null,
        members: new Map(),
        statics: new Map(),
        attributes: new Map(),
        parents: new Set(),
        global: false,
      };
      definitions.set(name, definition);
    }
    return definition;
  }

  for (const definition of Object.values(specs).flat()) {
    if (definition.type === "includes") {
      definitionFor(definition.target).parents.add(definition.includes);
      continue;
    }
    if (
      definition.type !== "interface" &&
      definition.type !== "interface mixin" &&
      definition.type !== "namespace"
    )
      continue;
    const entry = definitionFor(definition.name);
    entry.kind = definition.type;
    entry.global ||= definition.extAttrs.some((attr) => attr.name === "Global");
    if (definition.type === "interface" && definition.inheritance)
      entry.parents.add(definition.inheritance);
    for (const declaration of definition.members) {
      const isStatic =
        definition.type === "namespace" ||
        ("special" in declaration && declaration.special === "static");
      const own = declaration.extAttrs.some((attr) => attr.name === "LegacyUnforgeable");
      for (const [name, member] of membersIn(declaration)) {
        if (isStatic) entry.statics.set(name, member);
        else if (own) entry.members.set(name, { ...unforgeable(member), own });
        else if (!entry.members.has(name)) entry.members.set(name, { ...member, own });
      }
      if (declaration.type === "attribute" && !isStatic) {
        const { idlType } = declaration.idlType;
        entry.attributes.set(declaration.name, typeof idlType === "string" ? idlType : null);
      }
    }
  }
  return definitions;
}

/**
 * @param {ReadonlyMap<string, Definition>} definitions
 * @param {string} iface
 * @returns {string[]} The interface, then what it includes and inherits, nearest first.
 */
export function lineageOf(definitions, iface) {
  const names = new Set([iface]);
  for (const name of names) {
    for (const parent of definitions.get(name)?.parents ?? []) names.add(parent);
  }
  return [...names];
}

/**
 * @param {ReadonlyMap<string, Definition>} definitions
 * @returns {Map<string, ReadonlyMap<string, InstanceMember>>}
 */
export function buildWebIdlInstanceMembers(definitions) {
  /** @type {Map<string, ReadonlyMap<string, InstanceMember>>} */
  const instanceMembers = new Map();
  for (const [iface, { kind }] of definitions) {
    if (kind !== "interface") continue;
    /** @type {Map<string, InstanceMember>} */
    const members = new Map();
    /** @type {Set<string>} */
    const seen = new Set();

    /** @param {string} name */
    function collectMembers(name, globalMixin = false) {
      if (seen.has(name)) return;
      seen.add(name);
      const definition = definitions.get(name);
      if (!definition) return;
      for (const [name, member] of definition.members) {
        const own = globalMixin || definition.global || member.own;
        if (own || !members.has(name)) members.set(name, { ...member, own });
      }
      for (const parent of definition.parents)
        collectMembers(parent, definition.global && definitions.get(parent)?.kind !== "interface");
    }

    collectMembers(iface);
    instanceMembers.set(iface, members);
  }
  return instanceMembers;
}
