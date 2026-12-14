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
 * @param {Record<string, import("webidl2").IDLRootType[]>} specs
 * @returns {Map<string, ReadonlySet<string>>}
 */
export function buildWebIdlInstanceMembers(specs) {
  /** @type {Set<string>} */
  const interfaces = new Set();
  /** @type {Map<string, { members: Set<string>, parents: Set<string> }>} */
  const definitions = new Map();

  /** @param {string} name */
  function definitionFor(name) {
    let definition = definitions.get(name);
    if (!definition) {
      definition = { members: new Set(), parents: new Set() };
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
      if (definition.type === "interface") interfaces.add(definition.name);
      const entry = definitionFor(definition.name);
      if (definition.inheritance) entry.parents.add(definition.inheritance);
      for (const member of definition.members) {
        for (const name of instanceMemberNames(member)) entry.members.add(name);
      }
    }
  }

  /** @type {Map<string, ReadonlySet<string>>} */
  const instanceMembers = new Map();
  for (const iface of interfaces) {
    /** @type {Set<string>} */
    const members = new Set();
    /** @type {Set<string>} */
    const seen = new Set();

    /** @param {string} name */
    function collectMembers(name) {
      if (seen.has(name)) return;
      seen.add(name);
      const definition = definitions.get(name);
      if (!definition) return;
      for (const member of definition.members) members.add(member);
      for (const parent of definition.parents) collectMembers(parent);
    }

    collectMembers(iface);
    instanceMembers.set(iface, members);
  }
  return instanceMembers;
}
