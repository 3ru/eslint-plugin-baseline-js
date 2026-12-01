import type { MemberExpression } from "estree";
import type ts from "typescript";
import { getIncludedDescriptors } from "../../baseline/loader";
import type { InstanceMemberDescriptor } from "../../baseline/types";
import { getStaticMemberName } from "../../util/ast";
import type { TypedParserServices } from "../../util/typed-parser-services";

const instanceDescriptors = new Map<string, Map<string, InstanceMemberDescriptor[]>>();
for (const descriptor of getIncludedDescriptors({ webApis: true, jsBuiltins: true })) {
  if (descriptor.kind !== "instanceMember") continue;
  let owners = instanceDescriptors.get(descriptor.prop);
  if (!owners) {
    owners = new Map();
    instanceDescriptors.set(descriptor.prop, owners);
  }
  const descriptors = owners.get(descriptor.iface);
  if (descriptors) descriptors.push(descriptor);
  else owners.set(descriptor.iface, [descriptor]);
}

export interface TypedMemberResolver {
  selectInstanceDescriptors(member: MemberExpression): readonly InstanceMemberDescriptor[];
  provesOwner(member: MemberExpression, iface: string): boolean;
}

type MemberKey =
  | { kind: "string"; prop: string }
  | { kind: "symbol"; prop: string; escapedName: ts.__String };

export function createTypedMemberResolver(services: TypedParserServices): TypedMemberResolver {
  const { program, esTreeNodeToTSNodeMap } = services;
  const checker = program.getTypeChecker();

  function isLibrarySymbol(symbol: ts.Symbol): boolean {
    return !!symbol
      .getDeclarations()
      ?.some((declaration) => program.isSourceFileDefaultLibrary(declaration.getSourceFile()));
  }

  function memberKey(member: MemberExpression): MemberKey | undefined {
    const prop = getStaticMemberName(member);
    if (prop !== null) {
      return prop.startsWith("@@") ? undefined : { kind: "string", prop };
    }
    if (!member.computed) return;
    const node = esTreeNodeToTSNodeMap.get(member.property);
    if (!node) return;
    const type = checker.getTypeAtLocation(node);
    if (!isUniqueSymbolType(type)) return;
    const symbol = type.symbol;
    const isWellKnown = symbol
      .getDeclarations()
      ?.some(
        (declaration) =>
          program.isSourceFileDefaultLibrary(declaration.getSourceFile()) &&
          checker.getTypeAtLocation(declaration.parent).getSymbol()?.getName() ===
            "SymbolConstructor",
      );
    if (!isWellKnown) return;
    return { kind: "symbol", prop: `@@${symbol.getName()}`, escapedName: type.escapedName };
  }

  function receiverBranches(member: MemberExpression): readonly ts.Type[] {
    const node = esTreeNodeToTSNodeMap.get(member.object);
    if (!node) return [];
    let type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    const seen = new Set<ts.Type>();
    while (!seen.has(type)) {
      seen.add(type);
      const constraint = checker.getBaseConstraintOfType(type);
      if (!constraint || constraint === type) break;
      type = checker.getNonNullableType(constraint);
    }
    return type.isUnion() ? type.types : [type];
  }

  function memberRoot(type: ts.Type, key: MemberKey): ts.Symbol | undefined {
    const symbol =
      key.kind === "string"
        ? checker.getPropertyOfType(type, key.prop)
        : checker
            .getPropertiesOfType(type)
            .find((symbol) => symbol.escapedName === key.escapedName);
    if (!symbol) return;
    const roots = checker.getRootSymbols(symbol);
    return roots.length === 1 ? roots[0] : undefined;
  }

  function hasLibraryMember(type: ts.Type, key: MemberKey): boolean {
    const root = memberRoot(type, key);
    return !!root && isLibrarySymbol(root);
  }

  function constructsOwnType(symbol: ts.Symbol): boolean {
    const declaration = symbol.valueDeclaration;
    return (
      !!declaration &&
      checker
        .getTypeOfSymbolAtLocation(symbol, declaration)
        .getConstructSignatures()
        .some((signature) => signature.getReturnType().getSymbol() === symbol)
    );
  }

  function* ownerLevels(type: ts.Type): Generator<ReadonlyMap<string, ts.Type>> {
    const seen = new Set<ts.Type>();
    let level = [type];
    while (level.length) {
      const owners = new Map<string, ts.Type>();
      const bases: ts.Type[] = [];
      for (const current of level) {
        if (seen.has(current)) continue;
        seen.add(current);
        if (current.isIntersection()) level.push(...current.types);
        const apparent = checker.getApparentType(current);
        if (apparent !== current) level.push(apparent);
        const constraint = checker.getBaseConstraintOfType(current);
        if (constraint && constraint !== current) level.push(constraint);
        if (isTypeReference(current) && current.target !== current) level.push(current.target);

        const symbol = current.getSymbol();
        if (symbol && isLibrarySymbol(symbol)) {
          owners.set(symbol.getName(), current);
        }
        bases.push(...(current.getBaseTypes() ?? []));
      }
      yield owners;
      level = bases;
    }
  }

  function declaredOwners(root: ts.Symbol): ReadonlySet<ts.Symbol> | undefined {
    const declarations = root.getDeclarations();
    if (!declarations?.length) return;
    let common: Set<ts.Symbol> | undefined;
    for (const declaration of declarations) {
      const container = declaration.parent;
      if (!hasMembers(container)) return;
      const type = checker.getTypeAtLocation(container);
      const symbol = type.getSymbol();
      if (
        !symbol ||
        symbol.valueDeclaration === container ||
        (!isLibrarySymbol(symbol) && constructsOwnType(symbol))
      )
        return;
      let declaringType = type;
      for (let node: ts.Node = container; ; node = node.parent) {
        const parent = node.parent;
        if ("types" in parent) {
          const intersection = checker.getTypeAtLocation(parent);
          if (intersection !== declaringType && !intersection.isIntersection()) break;
          declaringType = intersection;
        } else if (
          !(
            "type" in parent &&
            parent.type === node &&
            checker.getTypeAtLocation(parent) === declaringType
          )
        ) {
          break;
        }
      }
      const reachable = new Set<ts.Symbol>();
      for (const owners of ownerLevels(declaringType)) {
        for (const owner of owners.values()) {
          const ownerSymbol = owner.getSymbol();
          if (ownerSymbol) reachable.add(ownerSymbol);
        }
      }
      if (!common) common = reachable;
      else for (const owner of common) if (!reachable.has(owner)) common.delete(owner);
      if (!common.size) return;
    }
    return common;
  }

  return {
    selectInstanceDescriptors(member) {
      const key = memberKey(member);
      if (!key) return [];
      const candidates = instanceDescriptors.get(key.prop);
      if (!candidates) return [];
      const selected = new Set<InstanceMemberDescriptor>();
      for (const branch of receiverBranches(member)) {
        const root = memberRoot(branch, key);
        if (!root) continue;
        const origin = isLibrarySymbol(root) ? "library" : declaredOwners(root);
        if (!origin) continue;
        for (const owners of ownerLevels(branch)) {
          const matches = [...owners].filter(([name]) => candidates.has(name));
          if (!matches.length) continue;
          if (matches.length !== 1) break;
          const [name, owner] = matches[0];
          if (origin === "library") {
            if (owner !== branch && memberRoot(owner, key) !== root) {
              const symbol = owner.getSymbol();
              if (!symbol || !declaredOwners(root)?.has(symbol)) break;
            }
          } else {
            if (
              name === "Iterator" &&
              ![...origin].some((declaringOwner) => declaringOwner.getName() === "IteratorObject")
            )
              break;
            const symbol = owner.getSymbol();
            if (!symbol || !origin.has(symbol) || hasLibraryMember(owner, key)) break;
          }
          for (const descriptor of candidates.get(name) ?? []) {
            if (origin === "library" || !descriptor.requiresLibraryDeclaration)
              selected.add(descriptor);
          }
          break;
        }
      }
      return [...selected];
    },
    provesOwner(member, iface) {
      const key = memberKey(member);
      if (!key) return false;
      const branches = receiverBranches(member);
      return (
        branches.length > 0 &&
        branches.every((branch) => {
          if (!hasLibraryMember(branch, key)) return false;
          for (const owners of ownerLevels(branch)) {
            const owner = owners.get(iface);
            if (owner && hasLibraryMember(owner, key)) return true;
          }
          return false;
        })
      );
    },
  };
}

function isTypeReference(type: ts.Type): type is ts.TypeReference {
  return "target" in type;
}

function isUniqueSymbolType(type: ts.Type): type is ts.UniqueESSymbolType {
  return "escapedName" in type;
}

function hasMembers(node: ts.Node): boolean {
  return "members" in node;
}
