const iterationMembers = ["@@iterator", "entries", "keys", "values", "forEach"];

/** @typedef {Omit<import("webidl2").IterableDeclarationMemberType, "type"> & {type: "async_iterable"}} AsyncIterableMember */

/** @param {import("webidl2").IDLInterfaceMemberType | AsyncIterableMember} member */
function* instanceMemberNames(member) {
  switch (member.type) {
    case "const":
      yield member.name;
      break;
    case "attribute":
    case "operation":
      if (member.special === "static") break;
      if (member.name) yield member.name;
      if (member.special === "stringifier") yield "toString";
      if (member.special === "getter" && member.arguments[0]?.idlType.idlType === "unsigned long") {
        yield "@@iterator";
      }
      break;
    case "iterable":
    case "async_iterable":
      if (member.type === "iterable" && !member.async) {
        yield* iterationMembers;
      } else {
        yield "@@asyncIterator";
        yield "values";
        if (member.idlType.length === 2) yield* ["entries", "keys"];
      }
      break;
    case "maplike":
    case "setlike":
      yield* iterationMembers;
      yield* ["size", "has"];
      if (member.type === "maplike") yield "get";
      if (!member.readonly) {
        yield member.type === "maplike" ? "set" : "add";
        yield* ["delete", "clear"];
      }
      break;
  }
}

/**
 * Whether an assignment runs a setter. An assignment to an operation or to a replaceable attribute
 * defines a property on the object, and an assignment to any other read-only attribute throws.
 * https://webidl.spec.whatwg.org/#dfn-attribute-setter
 *
 * @param {import("webidl2").IDLInterfaceMemberType | AsyncIterableMember} member
 */
function hasSetter(member) {
  return (
    member.type === "attribute" &&
    (!member.readonly || member.extAttrs.some((attr) => attr.name === "PutForwards"))
  );
}

/**
 * `own` tells whether objects have the member themselves instead of inheriting it.
 * @typedef {{ own: boolean, setter: boolean }} InstanceMember
 */

/**
 * Partial definitions of one name are merged. `parents` holds the inherited interface and the mixins.
 * `attributes` holds the named type of each attribute, or null for a union or a generic type.
 * @typedef {{
 *   kind: "interface" | "mixin" | null,
 *   members: Map<string, InstanceMember>,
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
        attributes: new Map(),
        parents: new Set(),
        global: false,
      };
      definitions.set(name, definition);
    }
    return definition;
  }

  for (const ast of Object.values(specs)) {
    for (const definition of ast) {
      if (definition.type === "includes") {
        definitionFor(definition.target).parents.add(definition.includes);
        continue;
      }
      if (definition.type !== "interface" && definition.type !== "interface mixin") continue;
      const entry = definitionFor(definition.name);
      entry.kind = definition.type === "interface" ? "interface" : "mixin";
      entry.global ||= definition.extAttrs.some((attr) => attr.name === "Global");
      if (definition.inheritance) entry.parents.add(definition.inheritance);
      for (const member of definition.members) {
        const own = member.extAttrs.some((attr) => attr.name === "LegacyUnforgeable");
        for (const name of instanceMemberNames(member)) {
          if (own || !entry.members.has(name))
            entry.members.set(name, {
              own,
              setter: hasSetter(member) && "name" in member && name === member.name,
            });
        }
        if (member.type === "attribute" && member.special !== "static") {
          const { idlType } = member.idlType;
          entry.attributes.set(member.name, typeof idlType === "string" ? idlType : null);
        }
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
