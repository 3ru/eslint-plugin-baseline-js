import type { Rule } from "eslint";
import type { CallExpression, MemberExpression, Node } from "estree";
import type ts from "typescript";
import { getIncludedDescriptors } from "../../baseline/loader";
import type { InstanceMemberDescriptor } from "../../baseline/types";
import { getStaticMemberName } from "../../util/ast";
import type { TypedParserServices } from "../../util/typed-parser-services";
import { createMemberProjection } from "./local-values";

const instanceDescriptors = new Map<string, Map<string, InstanceMemberDescriptor[]>>();
const globalObjectMemberKeys = new Set<string>();
for (const descriptor of getIncludedDescriptors({ webApis: true, jsBuiltins: true })) {
  if (descriptor.kind === "member" && descriptor.compatKey) {
    globalObjectMemberKeys.add(descriptor.compatKey);
  }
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

interface NativeMember {
  readonly owner: ts.Type;
  readonly libraryDeclared: boolean;
  readonly describedElsewhere: boolean;
}

type LibraryAncestry = ReadonlyMap<ts.Symbol, ts.Type>;

// TypeScript's `Iterator` is the protocol any object may implement. The built-in helpers that the
// data lists under `Iterator` exist only on an `IteratorObject`.
const nativeInstanceTypes: ReadonlyMap<string, string> = new Map([["Iterator", "IteratorObject"]]);

export function createTypedMemberResolver(
  services: TypedParserServices,
  context: Rule.RuleContext,
): TypedMemberResolver {
  const { program, esTreeNodeToTSNodeMap } = services;
  const checker = program.getTypeChecker();
  const libraryAncestries = new Map<ts.Type, LibraryAncestry>();
  const programPartLists = new Map<ts.Type, readonly ts.Type[]>();
  const libraryTypeSymbols = new Map<ts.Symbol, boolean>();
  const constructedSymbols = new Map<ts.Symbol, boolean>();
  const selections = new Map<ts.Type, Map<string, readonly InstanceMemberDescriptor[]>>();

  function isLibraryDeclaration(declaration: ts.Declaration): boolean {
    return program.isSourceFileDefaultLibrary(declaration.getSourceFile());
  }

  // Mapped aliases such as `Partial<T>` have an unnamed backing type.
  function isLibraryType(symbol: ts.Symbol): boolean {
    let library = libraryTypeSymbols.get(symbol);
    if (library === undefined) {
      library = !!symbol
        .getDeclarations()
        ?.some((declaration) => isNamed(declaration) && isLibraryDeclaration(declaration));
      libraryTypeSymbols.set(symbol, library);
    }
    return library;
  }

  function isLibraryMemberOf(symbol: ts.Symbol, owner: string): boolean {
    return !!symbol
      .getDeclarations()
      ?.some(
        (declaration) =>
          isLibraryDeclaration(declaration) &&
          checker.getTypeAtLocation(declaration.parent).getSymbol()?.getName() === owner,
      );
  }

  function memberKey(member: MemberExpression): MemberKey | undefined {
    const prop = getStaticMemberName(member, context.sourceCode);
    if (prop !== null) {
      return prop.startsWith("@@") ? undefined : { kind: "string", prop };
    }
    if (!member.computed) return;
    const node = esTreeNodeToTSNodeMap.get(member.property);
    if (!node) return;
    const type = checker.getTypeAtLocation(node);
    if (!isUniqueSymbolType(type)) return;
    const symbol = type.symbol;
    if (!isLibraryMemberOf(symbol, "SymbolConstructor")) return;
    return { kind: "symbol", prop: `@@${symbol.getName()}`, escapedName: type.escapedName };
  }

  function sourceSupplies(type: ts.Type, branch: ts.IntersectionType, key: MemberKey): boolean {
    const parts = type.isIntersection() ? type.types : [type];
    if (!parts.every((part) => branch.types.includes(part)) || !memberDeclarations(type, key))
      return false;
    // Object.assign leaves prototype methods behind. Dictionary types only describe data.
    for (const ancestor of libraryAncestry(type).values()) {
      if (constructsOwnType(ancestor.symbol) && memberDeclarations(ancestor, key)) return false;
    }
    return true;
  }

  function typeAt(expression: Node) {
    const node = esTreeNodeToTSNodeMap.get(expression);
    return node && checker.getTypeAtLocation(node);
  }

  const projectMember = createMemberProjection(context, {
    hasMember: (key) => instanceDescriptors.has(key),
    hasPrototype(instance, owner) {
      const type = typeAt(instance);
      if (!type) return false;
      for (const symbol of libraryAncestry(type).keys())
        if (symbol.getName() === owner) return true;
      return false;
    },
    prototypeOwner(instance) {
      const type = typeAt(instance);
      const owner = type?.getSymbol();
      if (!owner) return;
      if (isLibraryType(owner)) return owner.getName();
      if (
        instance.type === "ClassDeclaration" ||
        instance.type === "ClassExpression" ||
        getStaticMemberName(instance, context.sourceCode) === "prototype"
      ) {
        const parent = checker.getDeclaredTypeOfSymbol(owner).getBaseTypes()?.[0]?.getSymbol();
        if (parent && isLibraryType(parent)) return parent.getName();
      }
    },
    isLibraryMethod(node, owner, name) {
      const method = typeAt(node)?.getSymbol();
      return !!method && method.getName() === name && isLibraryMemberOf(method, owner);
    },
    prototypeMethod(node, prop, mayChange) {
      const type = typeAt(node);
      const owners = instanceDescriptors.get(prop);
      if (!type || !owners || !type.getSymbol() || !isLibraryType(type.symbol)) return;
      const key = { kind: "string", prop } as const;
      if (
        node.type === "NewExpression" &&
        (node.callee.type !== "Identifier" || type.symbol.getName() !== node.callee.name)
      )
        return;
      const descriptors = selectForBranch(type, key, owners);
      if (
        !descriptors.length ||
        !descriptors.every(
          (descriptor) =>
            !descriptor.ownProperty &&
            !descriptor.requiresLibraryDeclaration &&
            (node.type !== "NewExpression" ||
              descriptor.compatKey?.startsWith("javascript.builtins.")),
        ) ||
        !memberDeclarations(type, key)?.some(
          (declaration) =>
            isLibraryDeclaration(declaration) &&
            "parameters" in declaration &&
            declaration.parameters != null,
        )
      )
        return;
      for (const symbol of libraryAncestry(type).keys()) {
        if (mayChange(symbol.getName(), prop)) return "modified";
      }
      return "native";
    },
  });

  function libraryMemberOrigin(
    type: ts.Type,
    key: MemberKey,
  ): "library" | "augmentation" | undefined {
    let augmented = false;
    for (const ancestor of libraryAncestry(type).values()) {
      const declarations = memberDeclarations(ancestor, key);
      if (!declarations?.length) continue;
      if (declarations.some(isLibraryDeclaration)) return "library";
      augmented = true;
    }
    return augmented ? "augmentation" : undefined;
  }

  function copiedMember(source: Node, branch: ts.Type, key: MemberKey): boolean {
    const type = typeAt(source);
    if (!type) return false;
    if (libraryMemberOrigin(type, key) === "augmentation") {
      const symbol = memberSymbol(branch, key);
      if (!symbol?.getDeclarations()?.some(isLibraryDeclaration)) return true;
      const bases = programParts(branch).flatMap((part) => part.getBaseTypes() ?? []);
      return [branch, ...bases].some(
        (type) =>
          type.isIntersection() &&
          memberSymbol(type, key) === symbol &&
          type.types.every((part) => memberSymbol(part, key) !== symbol),
      );
    }
    if (!branch.isIntersection() || !branch.types.includes(type)) return false;
    return typeBranches(type).every(
      (part) =>
        libraryAncestry(part).size === 0 &&
        !(part.symbol && constructsOwnType(part.symbol)) &&
        memberDeclarations(part, key)?.every(
          (declaration) =>
            !isLibraryDeclaration(declaration) &&
            !(declaration as ts.PropertySignature).questionToken &&
            declaringType(declaration, key) === part,
        ),
    );
  }

  function assignedMember(call: CallExpression, branch: ts.Type, key: MemberKey): boolean {
    if (!branch.isIntersection()) return false;
    const node = esTreeNodeToTSNodeMap.get(call);
    if (!node) return false;
    const signature = checker.getResolvedSignature(node as ts.CallExpression);
    if (!signature) return false;
    for (const source of signature.getParameters().slice(1)) {
      const types = typeBranches(checker.getTypeOfSymbolAtLocation(source, node));
      if (types.some((type) => sourceSupplies(type, branch, key))) return true;
    }
    return false;
  }

  function receiverBranches(
    member: MemberExpression,
    key: MemberKey,
  ): readonly (ts.Type | undefined)[] {
    const type = typeAt(member.object);
    if (!type) return [];
    const branches = typeBranches(type);
    const value = projectMember(member.object, key.kind === "string" ? key.prop : undefined);
    if (value === "local") return [];
    if (value === "unknown") return branches;
    if (value.kind === "native" || value.kind === "modified") {
      const origin = typeAt(value.receiver);
      return origin && branches.length === 1 && memberDeclarations(branches[0], key)
        ? typeBranches(origin)
        : branches;
    }
    const owners = instanceDescriptors.get(key.prop);
    return branches.map((branch) => {
      if (value.assign && assignedMember(value.assign, branch, key)) return undefined;
      if (
        value.source &&
        owners &&
        selectForBranch(branch, key, owners).some(
          (descriptor) =>
            descriptor.compatKey?.startsWith("api.") &&
            !descriptor.requiresLibraryDeclaration &&
            !descriptor.ownProperty,
        ) &&
        copiedMember(value.source, branch, key)
      )
        return undefined;
      return branch;
    });
  }

  function typeBranches(input: ts.Type): readonly ts.Type[] {
    let type = checker.getNonNullableType(input);
    const seen = new Set<ts.Type>();
    while (!seen.has(type)) {
      seen.add(type);
      const constraint = checker.getBaseConstraintOfType(type);
      if (!constraint || constraint === type) break;
      type = checker.getNonNullableType(constraint);
    }
    return type.isUnion() ? type.types : [type];
  }

  function memberSymbol(type: ts.Type, key: MemberKey): ts.Symbol | undefined {
    return key.kind === "string"
      ? checker.getPropertyOfType(type, key.prop)
      : checker.getPropertiesOfType(type).find((symbol) => symbol.escapedName === key.escapedName);
  }

  function memberDeclarations(
    type: ts.Type,
    key: MemberKey,
  ): readonly ts.Declaration[] | undefined {
    const symbol = memberSymbol(type, key);
    return symbol && (symbol.getDeclarations() ?? []);
  }

  function constructsOwnType(symbol: ts.Symbol): boolean {
    let constructed = constructedSymbols.get(symbol);
    if (constructed === undefined) {
      const declaration = symbol.valueDeclaration;
      constructed =
        !!declaration &&
        checker
          .getTypeOfSymbolAtLocation(symbol, declaration)
          .getConstructSignatures()
          .some((signature) => {
            // A class that extends a type parameter, as a mixin does, constructs `Class & Base`.
            const instance = signature.getReturnType();
            return (instance.isIntersection() ? instance.types : [instance]).some(
              (type) => type.getSymbol() === symbol,
            );
          });
      constructedSymbols.set(symbol, constructed);
    }
    return constructed;
  }

  function underlyingTypes(type: ts.Type): ts.Type[] {
    const types = type.isIntersection() ? [...type.types] : [];
    // A primitive such as `string` has its members on the library interface `String`.
    const apparent = checker.getApparentType(type);
    if (apparent !== type) types.push(apparent);
    // An instantiation such as `ArrayIterator<string>` has its base types on the generic type.
    const generic = genericTarget(type);
    if (generic && generic !== type) types.push(generic);
    return types;
  }

  function libraryAncestry(type: ts.Type): LibraryAncestry {
    const known = libraryAncestries.get(type);
    if (known) return known;
    const ancestry = new Map<ts.Symbol, ts.Type>();
    const seen = new Set<ts.Type>();
    const pending = [type];
    for (const current of pending) {
      if (seen.has(current)) continue;
      seen.add(current);
      const symbol = current.getSymbol();
      if (symbol && isLibraryType(symbol)) ancestry.set(symbol, current);
      pending.push(...underlyingTypes(current), ...(current.getBaseTypes() ?? []));
    }
    libraryAncestries.set(type, ancestry);
    return ancestry;
  }

  function programParts(type: ts.Type): readonly ts.Type[] {
    const known = programPartLists.get(type);
    if (known) return known;
    const parts: ts.Type[] = [];
    const seen = new Set<ts.Type>();
    const pending = [type];
    for (const current of pending) {
      if (seen.has(current)) continue;
      seen.add(current);
      const symbol = current.getSymbol();
      if (symbol && isLibraryType(symbol)) continue;
      if (symbol) parts.push(current);
      pending.push(...underlyingTypes(current), ...(current.getBaseTypes() ?? []));
    }
    programPartLists.set(type, parts);
    return parts;
  }

  function declaringType(declaration: ts.Declaration, key: MemberKey): ts.Type | undefined {
    const container: ts.Node | undefined = declaration.parent;
    // `module.exports` can resolve to a source file that has no parent.
    if (!container || container === declaration.getSourceFile() || holdsValue(container)) return;
    const type = isJSDocPropertyList(container)
      ? jsDocListType(container)
      : checker.getTypeAtLocation(container);
    const typeDeclarations: readonly ts.Node[] | undefined = type.getSymbol()?.getDeclarations();
    if (!typeDeclarations?.includes(container)) return;
    return memberDeclarations(type, key)?.includes(declaration) ? type : undefined;
  }

  // JSDoc property lists resolve through their type node. `Object[]` puts members on the element type.
  function jsDocListType(list: ts.JSDocTypeLiteral): ts.Type {
    const type = checker.getTypeFromTypeNode(list);
    return (list.isArrayType && checker.getTypeArguments(type as ts.TypeReference)[0]) || type;
  }

  function isProgramDeclaration(declaration: ts.Declaration, key: MemberKey): boolean {
    if (isLibraryDeclaration(declaration)) return false;
    const declaring = declaringType(declaration, key);
    return !declaring || !isLibraryType(declaring.symbol);
  }

  function programSupplies(
    branch: ts.Type,
    key: MemberKey,
    owner: ts.Type,
    exposedByOwner: ReadonlySet<ts.Declaration>,
  ): boolean {
    const parts = programParts(branch);
    return (
      parts.some((part) => constructsOwnType(part.symbol) && extendsLibraryType(part, owner)) &&
      parts.some((part) =>
        memberDeclarations(part, key)?.every(
          (declaration) =>
            !exposedByOwner.has(declaration) && isProgramDeclaration(declaration, key),
        ),
      )
    );
  }

  function extendsLibraryType(type: ts.Type, ancestor: ts.Type): boolean {
    return libraryAncestry(type).has(ancestor.symbol);
  }

  function describesAnotherLibraryType(declaring: ts.Type, owner: ts.Type): boolean {
    const ownerAncestry = libraryAncestry(owner);
    return (
      !extendsLibraryType(declaring, owner) &&
      [...libraryAncestry(declaring).keys()].some((symbol) => !ownerAncestry.has(symbol))
    );
  }

  function memberOrigin(
    owner: ts.Type,
    key: MemberKey,
    declarations: readonly ts.Declaration[],
    ownerDeclares: boolean,
  ): Pick<NativeMember, "libraryDeclared" | "describedElsewhere"> | undefined {
    let libraryDeclared = false;
    let programDescribed = false;
    let foreign = false;
    for (const declaration of declarations) {
      const library = isLibraryDeclaration(declaration);
      const declaring = declaringType(declaration, key);
      if (!declaring) {
        if (library) continue;
        return;
      }
      const libraryType = isLibraryType(declaring.symbol);
      if (!libraryType && constructsOwnType(declaring.symbol)) return;
      if (describesAnotherLibraryType(declaring, owner)) {
        foreign = true;
        continue;
      }
      libraryDeclared ||= library;
      programDescribed ||= !library && !libraryType;
    }
    if (foreign && !ownerDeclares) return;
    return { libraryDeclared, describedElsewhere: programDescribed || foreign };
  }

  function nativeMember(
    branch: ts.Type,
    key: MemberKey,
    canOwn: (name: string) => boolean,
  ): NativeMember | undefined {
    const declarations = memberDeclarations(branch, key);
    if (!declarations) return;
    const ancestry = libraryAncestry(branch);
    const possibleOwners = [...ancestry.values()].filter((type) => canOwn(type.symbol.getName()));
    const owners = possibleOwners.filter(
      (type) => !possibleOwners.some((other) => other !== type && extendsLibraryType(other, type)),
    );
    if (owners.length !== 1) return;
    const [ownerType] = owners;
    const owner = ownerType.symbol.getName();
    const exposedByOwner = new Set(memberDeclarations(ownerType, key));
    if (programSupplies(branch, key, ownerType, exposedByOwner)) return;
    const origin = memberOrigin(ownerType, key, declarations, exposedByOwner.size > 0);
    if (!origin) return;
    const instanceType = nativeInstanceTypes.get(owner);
    const isNativeInstance =
      !instanceType || [...ancestry.keys()].some((symbol) => symbol.getName() === instanceType);
    if (!origin.libraryDeclared && !isNativeInstance) return;
    return { owner: ownerType, ...origin };
  }

  function selectForBranch(
    branch: ts.Type,
    key: MemberKey,
    descriptorsByOwner: ReadonlyMap<string, readonly InstanceMemberDescriptor[]>,
  ): readonly InstanceMemberDescriptor[] {
    let known = selections.get(branch);
    if (!known) {
      known = new Map();
      selections.set(branch, known);
    }
    let selected = known.get(key.prop);
    if (!selected) {
      const native = nativeMember(
        branch,
        key,
        (name) =>
          descriptorsByOwner.has(name) || globalObjectMemberKeys.has(`api.${name}.${key.prop}`),
      );
      selected = native
        ? (descriptorsByOwner.get(native.owner.symbol.getName()) ?? []).filter(
            (descriptor) => native.libraryDeclared || !descriptor.requiresLibraryDeclaration,
          )
        : [];
      known.set(key.prop, selected);
    }
    return selected;
  }

  return {
    selectInstanceDescriptors(member) {
      const key = memberKey(member);
      if (!key) return [];
      const descriptorsByOwner = instanceDescriptors.get(key.prop);
      if (!descriptorsByOwner) return [];
      const selected = new Set<InstanceMemberDescriptor>();
      for (const branch of receiverBranches(member, key)) {
        if (!branch) continue;
        for (const descriptor of selectForBranch(branch, key, descriptorsByOwner))
          selected.add(descriptor);
      }
      if (selected.size < 2) return [...selected];
      // TypeScript's union order depends on which files it checked earlier.
      return [...descriptorsByOwner.values()]
        .flat()
        .filter((descriptor) => selected.has(descriptor));
    },
    provesOwner(member, iface) {
      const key = memberKey(member);
      if (!key) return false;
      const branches = receiverBranches(member, key);
      return (
        branches.length > 0 &&
        branches.every((branch) => {
          if (!branch) return false;
          const native = nativeMember(branch, key, (name) => name === iface);
          if (!native || native.describedElsewhere) return false;
          // A mapped type such as Pick can reuse a native declaration for a custom method.
          for (const part of programParts(branch)) {
            if (!extendsLibraryType(part, native.owner) && memberDeclarations(part, key))
              return false;
          }
          if (native.libraryDeclared) return true;
          // An overload on WebGL2RenderingContext can hide the method on WebGLRenderingContextBase.
          return libraryMemberOrigin(native.owner, key) === "library";
        })
      );
    },
  };
}

// Parser services can expose absent fields as null, so these guards check the field values.
function genericTarget(type: ts.Type): ts.Type | undefined {
  return (type as ts.TypeReference).target ?? undefined;
}

function isUniqueSymbolType(type: ts.Type): type is ts.UniqueESSymbolType {
  return (type as ts.UniqueESSymbolType).escapedName != null;
}

function isNamed(node: ts.Node): boolean {
  return (node as ts.NamedDeclaration).name != null;
}

function holdsValue(node: ts.Node): boolean {
  return (
    (node as ts.ObjectLiteralExpression).properties != null ||
    (node as ts.ModuleDeclaration).body != null ||
    (node as ts.VariableDeclaration).initializer != null
  );
}

function isJSDocPropertyList(node: ts.Node): node is ts.JSDocTypeLiteral {
  return (node as ts.JSDocTypeLiteral).jsDocPropertyTags != null;
}
