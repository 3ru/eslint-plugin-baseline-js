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
 * @returns {Map<string, ReadonlyMap<string, "own" | "prototype">>}
 */
export function buildWebIdlInstanceMembers(specs) {
  /** @type {Set<string>} */
  const interfaces = new Set();
  /** @type {Map<string, { members: Map<string, "own" | "prototype">, parents: Set<string>, global: boolean }>} */
  const definitions = new Map();

  /** @param {string} name */
  function definitionFor(name) {
    let definition = definitions.get(name);
    if (!definition) {
      definition = { members: new Map(), parents: new Set(), global: false };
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
      entry.global ||= definition.extAttrs.some((attr) => attr.name === "Global");
      if (definition.inheritance) entry.parents.add(definition.inheritance);
      for (const member of definition.members) {
        const own = member.extAttrs.some((attr) => attr.name === "LegacyUnforgeable");
        for (const name of instanceMemberNames(member)) {
          if (own || !entry.members.has(name)) entry.members.set(name, own ? "own" : "prototype");
        }
      }
    }
  }

  /** @type {Map<string, ReadonlyMap<string, "own" | "prototype">>} */
  const instanceMembers = new Map();
  for (const iface of interfaces) {
    /** @type {Map<string, "own" | "prototype">} */
    const members = new Map();
    /** @type {Set<string>} */
    const seen = new Set();

    /** @param {string} name */
    function collectMembers(name, globalMixin = false) {
      if (seen.has(name)) return;
      seen.add(name);
      const definition = definitions.get(name);
      if (!definition) return;
      for (const [member, placement] of definition.members) {
        if (globalMixin || definition.global || placement === "own") members.set(member, "own");
        else if (!members.has(member)) members.set(member, "prototype");
      }
      for (const parent of definition.parents)
        collectMembers(parent, definition.global && !interfaces.has(parent));
    }

    collectMembers(iface);
    instanceMembers.set(iface, members);
  }
  return instanceMembers;
}
