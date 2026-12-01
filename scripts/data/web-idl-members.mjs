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
        if (member.type === "const") {
          entry.members.add(member.name);
        } else if (
          (member.type === "attribute" || member.type === "operation") &&
          member.special !== "static" &&
          member.name
        ) {
          entry.members.add(member.name);
        }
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
