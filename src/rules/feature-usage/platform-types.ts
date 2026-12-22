import type { Class, Node } from "estree";
import type ts from "typescript";
import { getIncludedDescriptors } from "../../baseline/loader";
import type { TypedDescriptor } from "../../baseline/types";
import { isAnnotated } from "../../util/ast";
import {
  isLibraryDeclaration as isDeclaredByLibrary,
  type TypedParserServices,
} from "../../util/typed-parser-services";

type DescriptorsByOwner = ReadonlyMap<string, readonly TypedDescriptor[]>;

const typedDescriptors = new Map<string, Map<string, TypedDescriptor[]>>();
const namesByOwner = new Map<string, Set<string>>();
/** The built-in objects of ECMAScript. Everything else on the platform is a Web API. */
export const languageObjects = new Set(["Function", "JSON", "Object", "Reflect"]);
for (const descriptor of getIncludedDescriptors({ webApis: true, jsBuiltins: true })) {
  const [area, , name] = descriptor.compatKey?.split(".") ?? [];
  if (area === "javascript" && name) languageObjects.add(name);
  if (descriptor.kind !== "instanceMember" && descriptor.kind !== "member") continue;
  const owner = ownerOf(descriptor);
  const names = namesByOwner.get(owner);
  if (names) names.add(descriptor.prop);
  else namesByOwner.set(owner, new Set([descriptor.prop]));
  let owners = typedDescriptors.get(descriptor.prop);
  if (!owners) {
    owners = new Map();
    typedDescriptors.set(descriptor.prop, owners);
  }
  const descriptors = owners.get(owner);
  if (descriptors) descriptors.push(descriptor);
  else owners.set(owner, [descriptor]);
}

/** The interface that a compatibility key such as `api.Navigator.gpu` names. */
export function ownerOf(descriptor: TypedDescriptor): string {
  if (descriptor.kind === "instanceMember") return descriptor.iface;
  return descriptor.compatKey?.split(".")[1] ?? "";
}

/** A string key, or a well-known symbol that the data spells `@@name`. */
export interface MemberKey {
  readonly prop: string;
  readonly escapedName?: ts.__String;
}

/** Where a value of a type has a member. `sometimes` means that only some of its types own it. */
type Placement = "own" | "sometimes" | "inherited" | undefined;

/** What declared types say about platform members. Nothing here looks at values. */
export interface PlatformTypes {
  typeAt(node: Node): ts.Type | undefined;
  isAny(type: ts.Type | undefined): boolean;
  /** The key that a computed property of a well-known symbol type names. */
  symbolKey(property: Node): MemberKey | undefined;
  /** The keys that a computed property of a literal type names. */
  literalKeys(property: Node): readonly string[];
  tupleLength(type: ts.Type | undefined): number | undefined;
  /** The types that a value may have, without `null` and `undefined`. */
  branches(type: ts.Type | undefined): readonly ts.Type[];
  /** The platform members that one branch gives. */
  membersOf(branch: ts.Type, key: MemberKey): readonly TypedDescriptor[];
  /** The platform members that a library declaration on the branch names, whoever implements them. */
  namesOf(branch: ts.Type, key: MemberKey): readonly TypedDescriptor[];
  /** The names of the members that a value of a type can have. A type parameter does not tell. */
  namesIn(type: ts.Type | undefined): readonly string[] | undefined;
  /** Whether code of the program or of a dependency supplies the member that the type describes. */
  isImplemented(type: ts.Type, key: MemberKey): boolean;
  /** Whether a branch has the member of one interface exactly as the standard library declares it. */
  provesOwner(branch: ts.Type, key: MemberKey, iface: string): boolean;
  /** Whether the library declares a method, or an attribute with or without a setter. */
  kindOf(type: ts.Type, prop: string): "method" | "writable" | "readonly" | undefined;
  /** What `Object.assign` copies from a value of the type. An optional member counts as missing. */
  placementOf(type: ts.Type, prop: string): Placement;
  /** The type of the instances that a constructor type makes. */
  instanceOf(constructor: ts.Type | undefined): ts.Type | undefined;
  /** Whether a function type belongs to the platform. */
  isPlatformFunction(type: ts.Type | undefined): boolean;
  /** Whether a type names instances of a class in the linted file, or of a class that extends it. */
  isInstance(branch: ts.Type, node: Class): boolean;
  /** The library interfaces of one branch on the prototype chain, nearest first. */
  prototypeChain(branch: ts.Type): readonly ts.Type[];
  /** The names of all library interfaces of one branch, nearest first. None if the program declares a part. */
  interfacesOf(branch: ts.Type): readonly string[];
}

interface NativeMember {
  readonly owner: ts.Type;
  readonly libraryDeclared: boolean;
  readonly describedElsewhere: boolean;
}

type LibraryAncestry = ReadonlyMap<ts.Symbol, ts.Type>;

// TypeScript's `Iterator` is the protocol any object may implement. The built-in helpers that the
// data lists under `Iterator` exist only on an `IteratorObject`.
const nativeInstanceTypes: ReadonlyMap<string, string> = new Map([["Iterator", "IteratorObject"]]);

// TypeScript's read-only views describe objects of these interfaces. HTML makes `HTMLDocument` an
// alias of `Document`.
const runtimeInterfaces: ReadonlyMap<string, string> = new Map([
  ["HTMLDocument", "Document"],
  ["ReadonlyArray", "Array"],
  ["ReadonlySet", "Set"],
  ["ReadonlyMap", "Map"],
]);

// `ts.TypeFlags.Any`, `ts.SymbolFlags.Method` and `ts.SymbolFlags.Optional`. The plugin has no
// TypeScript to import at run time.
const any = 1;
const method = 1 << 13;
const optional = 1 << 24;

/** The answers for a file that is linted without type information. */
export const noTypes: PlatformTypes = {
  typeAt: () => undefined,
  isAny: () => false,
  symbolKey: () => undefined,
  literalKeys: () => [],
  tupleLength: () => undefined,
  branches: () => [],
  membersOf: () => [],
  namesOf: () => [],
  namesIn: () => undefined,
  isImplemented: () => false,
  provesOwner: () => false,
  kindOf: () => undefined,
  placementOf: () => undefined,
  instanceOf: () => undefined,
  isPlatformFunction: () => false,
  isInstance: () => false,
  prototypeChain: () => [],
  interfacesOf: () => [],
};

export function interfaceName(type: ts.Type): string {
  const name = type.symbol.getName();
  return runtimeInterfaces.get(name) ?? name;
}

export function createPlatformTypes(services: TypedParserServices, ast: Node): PlatformTypes {
  const { program, esTreeNodeToTSNodeMap } = services;
  const checker = program.getTypeChecker();
  const fileName = esTreeNodeToTSNodeMap.get(ast)?.getSourceFile().fileName;

  function memoize<Key extends object, Result>(compute: (key: Key) => Result) {
    const known = new Map<Key, { result: Result }>();
    return (key: Key): Result => {
      let entry = known.get(key);
      if (!entry) {
        entry = { result: compute(key) };
        known.set(key, entry);
      }
      return entry.result;
    };
  }

  function memoizeByName<Result>(compute: (type: ts.Type, prop: string) => Result) {
    const answersOf = memoize((_type: ts.Type) => new Map<string, { result: Result }>());
    return (type: ts.Type, prop: string): Result => {
      const answers = answersOf(type);
      let entry = answers.get(prop);
      if (!entry) {
        entry = { result: compute(type, prop) };
        answers.set(prop, entry);
      }
      return entry.result;
    };
  }

  const isLibraryDeclaration = (declaration: ts.Declaration) =>
    isDeclaredByLibrary(program, declaration);

  // Mapped aliases such as `Partial<T>` have an unnamed backing type.
  const isLibraryType = memoize(
    (symbol: ts.Symbol): boolean =>
      !!symbol
        .getDeclarations()
        ?.some((declaration) => isNamed(declaration) && isLibraryDeclaration(declaration)),
  );

  function askType(expression: Node): ts.Type | undefined {
    const node = esTreeNodeToTSNodeMap.get(expression);
    return node && checker.getTypeAtLocation(node);
  }

  const isAny = (type: ts.Type | undefined) => ((type?.flags ?? 0) & any) !== 0;

  const typeAt = memoize((expression: Node): ts.Type | undefined => {
    // TypeScript resolves a call again for every query. It keeps the type of a variable, which is
    // `any` if the variable is part of a cycle.
    const { parent } = expression as Node & { parent?: Node };
    const isNamed =
      parent?.type === "VariableDeclarator" &&
      parent.init === expression &&
      parent.id.type === "Identifier" &&
      !isAnnotated(parent.id);
    const named = isNamed ? askType(parent.id) : undefined;
    return named && !isAny(named) ? named : askType(expression);
  });

  const branches = memoize((input: ts.Type): readonly ts.Type[] => {
    let type = checker.getNonNullableType(input);
    const seen = new Set<ts.Type>();
    while (!seen.has(type)) {
      seen.add(type);
      const constraint = checker.getBaseConstraintOfType(type);
      if (!constraint || constraint === type) break;
      type = checker.getNonNullableType(constraint);
    }
    return type.isUnion() ? type.types : [type];
  });

  function memberSymbol(type: ts.Type, key: MemberKey): ts.Symbol | undefined {
    return key.escapedName === undefined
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

  function requiresMember(type: ts.Type, key: MemberKey): boolean {
    const symbol = memberSymbol(type, key);
    return !!symbol && (symbol.flags & optional) === 0;
  }

  const constructsOwnType = memoize((symbol: ts.Symbol): boolean => {
    const declaration = symbol.valueDeclaration;
    if (!declaration) return false;
    return checker
      .getTypeOfSymbolAtLocation(symbol, declaration)
      .getConstructSignatures()
      .some((signature) => {
        // A class that extends a type parameter, as a mixin does, constructs `Class & Base`.
        const instance = signature.getReturnType();
        return (instance.isIntersection() ? instance.types : [instance]).some(
          (type) => type.getSymbol() === symbol,
        );
      });
  });

  function underlyingTypes(type: ts.Type): ts.Type[] {
    const types = type.isIntersection() ? [...type.types] : [];
    // A primitive such as `string` has its members on the library interface `String`.
    const apparent = checker.getApparentType(type);
    if (apparent !== type) types.push(apparent);
    // `Readonly<Set<string>>` is a mapped type. A value of it is a `Set`.
    const { aliasSymbol, aliasTypeArguments } = type;
    if (aliasSymbol?.getName() === "Readonly" && isLibraryType(aliasSymbol))
      types.push(...(aliasTypeArguments ?? []));
    // An instantiation such as `ArrayIterator<string>` has its base types on the generic type.
    const generic = genericTarget(type);
    if (generic && generic !== type) types.push(generic);
    // A tuple names no base type. Its members come from `Array` or `ReadonlyArray`.
    if (generic && !type.getSymbol() && checker.isTupleType(type)) {
      const [declaration] = memberDeclarations(type, { prop: "concat" }) ?? [];
      if (declaration) types.push(checker.getTypeAtLocation(declaration.parent));
    }
    return types;
  }

  function baseTypes(type: ts.Type): readonly ts.Type[] {
    return type.getBaseTypes() ?? [];
  }

  const libraryAncestry = memoize((type: ts.Type): LibraryAncestry => {
    const ancestry = new Map<ts.Symbol, ts.Type>();
    const pending = new Set([type]);
    for (const current of pending) {
      const symbol = current.getSymbol();
      if (symbol && isLibraryType(symbol)) ancestry.set(symbol, current);
      for (const next of [...underlyingTypes(current), ...baseTypes(current)]) pending.add(next);
    }
    return ancestry;
  });

  const programParts = memoize((type: ts.Type): readonly ts.Type[] => {
    const parts: ts.Type[] = [];
    const pending = new Set([type]);
    for (const current of pending) {
      const symbol = current.getSymbol();
      if (symbol && isLibraryType(symbol)) continue;
      if (symbol) parts.push(current);
      for (const next of [...underlyingTypes(current), ...baseTypes(current)]) pending.add(next);
    }
    return parts;
  });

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

  /**
   * An interface in the linted file adds no member at run time, and neither does one merged onto a
   * class in program source. Elsewhere, a declaration stands for code that is not visible.
   */
  function implementsMember(owner: ts.Type, declaration: ts.Declaration): boolean {
    const { valueDeclaration } = owner.symbol;
    if (!valueDeclaration) return declaration.getSourceFile().fileName !== fileName;
    return (
      declaration.parent === valueDeclaration ||
      !(genericTarget(owner) ?? owner).isClass() ||
      !!valueDeclaration?.getSourceFile().isDeclarationFile
    );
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
        memberDeclarations(part, key)?.every((declaration) => {
          if (exposedByOwner.has(declaration) || isLibraryDeclaration(declaration)) return false;
          const declaring = declaringType(declaration, key);
          return (
            (!declaring || !isLibraryType(declaring.symbol)) && implementsMember(part, declaration)
          );
        }),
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
      if (
        !libraryType &&
        constructsOwnType(declaring.symbol) &&
        implementsMember(declaring, declaration)
      )
        return;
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
    // JavaScript can use a member that the loaded library is too old to declare.
    if (!declarations && branch.getStringIndexType()) return;
    const ancestry = libraryAncestry(branch);
    const possibleOwners = new Map<string, ts.Type>();
    for (const type of ancestry.values()) {
      const name = interfaceName(type);
      if (canOwn(name) && !possibleOwners.has(name)) possibleOwners.set(name, type);
    }
    const owners = [...possibleOwners.values()].filter(
      (type, _index, all) =>
        !all.some((other) => other !== type && extendsLibraryType(other, type)),
    );
    if (owners.length !== 1) return;
    const [owner] = owners;
    const exposedByOwner = new Set(memberDeclarations(owner, key));
    if (programSupplies(branch, key, owner, exposedByOwner)) return;
    const origin = memberOrigin(owner, key, declarations ?? [], exposedByOwner.size > 0);
    if (!origin) return;
    const instanceType = nativeInstanceTypes.get(interfaceName(owner));
    const isNativeInstance =
      !instanceType || [...ancestry.keys()].some((symbol) => symbol.getName() === instanceType);
    if (!origin.libraryDeclared && !isNativeInstance) return;
    return { owner, ...origin };
  }

  function selectDescriptors(
    branch: ts.Type,
    key: MemberKey,
    byOwner: DescriptorsByOwner,
  ): readonly TypedDescriptor[] {
    const native = nativeMember(branch, key, (name) => byOwner.has(name));
    if (!native) return [];
    return (byOwner.get(interfaceName(native.owner)) ?? []).filter(
      (descriptor) => native.libraryDeclared || !descriptor.requiresLibraryDeclaration,
    );
  }

  const stringMembers = memoizeByName((branch, prop) => {
    const byOwner = typedDescriptors.get(prop);
    return byOwner ? selectDescriptors(branch, { prop }, byOwner) : [];
  });

  function membersOf(branch: ts.Type, key: MemberKey): readonly TypedDescriptor[] {
    if (key.escapedName === undefined) return stringMembers(branch, key.prop);
    const byOwner = typedDescriptors.get(key.prop);
    return byOwner ? selectDescriptors(branch, key, byOwner) : [];
  }

  function placementIn(branch: ts.Type, prop: string): Exclude<Placement, "sometimes"> {
    // Members of a constructed type stay on its prototype. Dictionary types only describe data.
    const isInherited = [...libraryAncestry(branch).values(), ...programParts(branch)].some(
      (type) => {
        if (!constructsOwnType(type.symbol)) return false;
        const member = checker.getPropertyOfType(type, prop);
        return !!member && (isLibraryType(type.symbol) || (member.flags & method) !== 0);
      },
    );
    if (isInherited) return "inherited";
    return requiresMember(branch, { prop }) ? "own" : undefined;
  }

  const prototypeChain = memoize((branch: ts.Type): readonly ts.Type[] => {
    const chain: ts.Type[] = [];
    const [first] = libraryAncestry(branch).values();
    for (let type: ts.Type | undefined = first; type; ) {
      chain.push(type);
      const bases: readonly ts.Type[] = baseTypes(genericTarget(type) ?? type);
      type = bases.find((base) => base.getSymbol() && isLibraryType(base.symbol));
    }
    return chain;
  });

  return {
    typeAt,
    isAny,
    branches: (type) => (type ? branches(type) : []),
    membersOf,
    symbolKey(property) {
      const type = typeAt(property);
      if (!type || !isUniqueSymbolType(type)) return;
      const { symbol, escapedName } = type;
      const isWellKnown = symbol
        .getDeclarations()
        ?.some(
          (declaration) =>
            isLibraryDeclaration(declaration) &&
            checker.getTypeAtLocation(declaration.parent).getSymbol()?.getName() ===
              "SymbolConstructor",
        );
      return isWellKnown ? { prop: `@@${symbol.getName()}`, escapedName } : undefined;
    },
    namesOf(branch, key) {
      const byOwner = typedDescriptors.get(key.prop);
      const declarations = byOwner ? (memberDeclarations(branch, key) ?? []) : [];
      return declarations.filter(isLibraryDeclaration).flatMap(({ parent }) => {
        const name = (parent as ts.InterfaceDeclaration | undefined)?.name?.text ?? "";
        return byOwner?.get(runtimeInterfaces.get(name) ?? name) ?? [];
      });
    },
    namesIn(type) {
      const parts = type?.isUnionOrIntersection() ? type.types : type ? [type] : [];
      if (!parts.length || parts.some((part) => part.isTypeParameter())) return;
      return branches(type as ts.Type).flatMap((branch) => [
        ...checker.getPropertiesOfType(branch).map((symbol) => symbol.getName()),
        // The loaded library may be too old to declare every member.
        ...[...libraryAncestry(branch).values()].flatMap((ancestor) => [
          ...(namesByOwner.get(interfaceName(ancestor)) ?? []),
        ]),
      ]);
    },
    isImplemented: (type, key) =>
      (memberDeclarations(type, key) ?? []).some((declaration) => {
        if (isLibraryDeclaration(declaration)) return false;
        const declaring = declaringType(declaration, key);
        return !declaring || implementsMember(declaring, declaration);
      }),
    literalKeys(property) {
      const type = typeAt(property);
      const parts = type?.isUnion() ? type.types : type ? [type] : [];
      const isClosed = parts.length > 0 && parts.every((part) => part.isStringLiteral());
      return isClosed ? parts.map((part) => (part as ts.StringLiteralType).value) : [];
    },
    tupleLength(type) {
      if (!type || !checker.isTupleType(type)) return;
      const length = checker.getPropertyOfType(type, "length");
      const declaration = memberDeclarations(type, { prop: "concat" })?.[0];
      const lengthType =
        length && declaration && checker.getTypeOfSymbolAtLocation(length, declaration);
      return lengthType?.isNumberLiteral() ? lengthType.value : undefined;
    },
    provesOwner(branch, key, iface) {
      const native = nativeMember(branch, key, (name) => name === iface);
      if (!native || native.describedElsewhere) return false;
      // A mapped type such as Pick can reuse a native declaration for a custom method.
      const mayReplace = programParts(branch).some(
        (part) => !extendsLibraryType(part, native.owner) && requiresMember(part, key),
      );
      if (mayReplace) return false;
      if (native.libraryDeclared) return true;
      // An overload on WebGL2RenderingContext can hide the method on WebGLRenderingContextBase.
      return [...libraryAncestry(native.owner).values()].some((type) =>
        memberDeclarations(type, key)?.some(isLibraryDeclaration),
      );
    },
    kindOf: memoizeByName((type, prop) => {
      for (const ancestor of libraryAncestry(type).values()) {
        const member = checker.getPropertyOfType(ancestor, prop);
        if (!member) continue;
        if (member.flags & method) return "method";
        return member.getDeclarations()?.every(isReadonly) ? "readonly" : "writable";
      }
    }),
    placementOf: memoizeByName((type, prop) => {
      const placements = new Set(branches(type).map((branch) => placementIn(branch, prop)));
      const isNullable = checker.getNonNullableType(type) !== type;
      if (placements.size === 1 && !(isNullable && placements.has("own")))
        return [...placements][0];
      return placements.has("own") ? "sometimes" : "inherited";
    }),
    instanceOf(constructor) {
      const prototype = constructor && checker.getPropertyOfType(constructor, "prototype");
      const declaration = prototype?.getDeclarations()?.[0];
      return declaration && checker.getTypeOfSymbolAtLocation(prototype, declaration);
    },
    isPlatformFunction: (type) =>
      !!type?.getSymbol()?.getDeclarations()?.every(isLibraryDeclaration),
    isInstance(branch, node) {
      const declaration: ts.Node | undefined = esTreeNodeToTSNodeMap.get(node);
      return programParts(branch).some(({ symbol }) => symbol.valueDeclaration === declaration);
    },
    prototypeChain,
    interfacesOf(branch) {
      // `typeof globalThis` has no declaration.
      const isProgramType = programParts(branch).some(
        (part) => part.symbol.getDeclarations()?.length,
      );
      return isProgramType ? [] : [...libraryAncestry(branch).values()].map(interfaceName);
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

// `readonly` is the only modifier that an interface member can have.
function isReadonly(node: ts.Node): boolean {
  return !!(node as ts.PropertySignature).modifiers?.length;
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
