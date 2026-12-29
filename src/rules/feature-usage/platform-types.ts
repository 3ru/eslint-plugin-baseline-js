import type { Class, Node } from "estree";
import type ts from "typescript";
import type { TypedDescriptor } from "../../baseline/types";
import { isAnnotated } from "../../util/ast";
import type { TypedParserServices } from "../../util/typed-parser-services";
import { type DescriptorsByOwner, membersNamed, namesOfOwner } from "./member-tables";
import { memoize } from "./memoize";
import {
  genericTarget,
  interfaceName,
  type MemberKey,
  memoizeByName,
  type Placement,
  programTypesOf,
  runtimeName,
} from "./program-types";

/** What declared types say about platform members. Nothing here looks at values. */
export interface PlatformTypes {
  typeAt(node: Node): ts.Type | undefined;
  isAny(type: ts.Type | undefined): boolean;
  /** Whether a value of the type can be `null` or `undefined`. */
  isNullable(type: ts.Type | undefined): boolean;
  /** The type of the elements that an array type names. */
  elementOf(type: ts.Type | undefined): ts.Type | undefined;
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
  /** Whether the type describes the member, whoever supplies it. */
  hasMember(type: ts.Type, key: MemberKey): boolean;
  /** Whether a value of one type fits another. */
  isAssignable(source: ts.Type, target: ts.Type): boolean;
  /** Whether a type is, or extends, a type that the program declares. */
  extendsProgramType(type: ts.Type, base: ts.Type): boolean;
  /** Whether code of the program or of a dependency supplies the member that the type describes. */
  isImplemented(type: ts.Type, key: MemberKey): boolean;
  /** Whether a branch has the member of one interface exactly as the standard library declares it. */
  provesOwner(branch: ts.Type, key: MemberKey, iface: string): boolean;
  /** Whether the library declares the member as a property instead of a method. */
  isAttribute(type: ts.Type, prop: string): boolean;
  /** What `Object.assign` copies from a value of the type. */
  placementOf(type: ts.Type, prop: string): Placement;
  /** The type of the instances that a constructor type makes. */
  instanceOf(constructorType: ts.Type | undefined): ts.Type | undefined;
  isCallable(type: ts.Type): boolean;
  /** Whether a function type belongs to the platform. */
  isPlatformFunction(type: ts.Type | undefined): boolean;
  /**
   * Whether the types leave open that one object has both. A literal of the file has no type of its
   * own, and it is never an instance of a library interface.
   */
  mayOverlap(type: ts.Type | undefined, other: (() => ts.Type | undefined) | undefined): boolean;
  /** The declarations of the classes in the program that a type names instances of. */
  classesOf(branch: ts.Type): readonly ts.Declaration[];
  declarationOf(node: Class): ts.Node | undefined;
  /** The library interfaces of one branch on the prototype chain, nearest first. */
  prototypeChain(branch: ts.Type): readonly ts.Type[];
  /**
   * The names of all library interfaces of one branch, nearest first. None if a part of the branch
   * that the program declares has the member. Any other part only adds members to the object.
   * Without a member, any part that the program declares counts.
   */
  interfacesOf(branch: ts.Type, prop?: string): readonly string[];
  /** Whether a value of a type can have a member. A type that names no member says nothing. */
  mayHave(type: ts.Type | undefined, prop: string): boolean;
  /** Whether a type names a member. An open type such as `any` and an index signature name none. */
  declares(type: ts.Type | undefined, prop: string): boolean;
}

type Chain = readonly (ts.Symbol | undefined)[];

interface NativeMember {
  readonly owner: ts.Type;
  readonly libraryDeclared: boolean;
  readonly describedElsewhere: boolean;
}

// TypeScript's `Iterator` is the protocol any object may implement. The built-in helpers that the
// data lists under `Iterator` exist only on an `IteratorObject`.
const nativeInstanceTypes: ReadonlyMap<string, string> = new Map([["Iterator", "IteratorObject"]]);

// The plugin has no TypeScript to import at run time. The type checks the value.
const any: ts.TypeFlags.Any = 1;

/** The answers for a file that is linted without type information. */
export const noTypes: PlatformTypes = {
  typeAt: () => undefined,
  isAny: () => false,
  symbolKey: () => undefined,
  literalKeys: () => [],
  isNullable: () => false,
  elementOf: () => undefined,
  tupleLength: () => undefined,
  branches: () => [],
  membersOf: () => [],
  namesOf: () => [],
  namesIn: () => undefined,
  hasMember: () => false,
  isAssignable: () => false,
  extendsProgramType: () => false,
  isImplemented: () => false,
  provesOwner: () => false,
  isAttribute: () => false,
  placementOf: () => undefined,
  instanceOf: () => undefined,
  isCallable: () => false,
  isPlatformFunction: () => false,
  mayOverlap: () => true,
  classesOf: () => [],
  declarationOf: () => undefined,
  prototypeChain: () => [],
  interfacesOf: () => [],
  mayHave: () => true,
  declares: () => false,
};

/** What the declared types of a file say. Answers about types are shared by the whole program. */
export function createPlatformTypes(services: TypedParserServices, ast: Node): PlatformTypes {
  const { program, esTreeNodeToTSNodeMap } = services;
  const types = programTypesOf(program);
  const {
    checker,
    isLibraryDeclaration,
    isLibraryType,
    branches,
    propertyOf,
    memberDeclarations,
    requiresMember,
    constructsOwnType,
    libraryAncestry,
    programHeads,
    programParts,
    typesAbove,
    declaringType,
    extendsLibraryType,
    describesAnotherLibraryType,
    prototypeChain,
  } = types;
  const symbols = new Map<string, MemberKey>();
  const fileName = esTreeNodeToTSNodeMap.get(ast)?.getSourceFile().fileName;

  function askType(expression: Node): ts.Type | undefined {
    const node = esTreeNodeToTSNodeMap.get(expression);
    return node && checker.getTypeAtLocation(node);
  }

  const isAny = (type: ts.Type | undefined) => ((type?.flags ?? 0) & any) !== 0;

  /** Whether a type, such as `unknown` or `object`, says nothing about the members of a value. */
  const isOpen = (type: ts.Type) =>
    !checker.getPropertiesOfType(type).length && !checker.getIndexInfosOfType(type).length;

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

  /** Whether code of the program gives the member to a type that has the methods of the owner. */
  function programSupplies(
    branch: ts.Type,
    key: MemberKey,
    owner: ts.Type,
    exposedByOwner: ReadonlySet<ts.Declaration>,
  ): boolean {
    const parts = programParts(branch);
    if (!parts.some((part) => constructsOwnType(part.symbol) && extendsLibraryType(part, owner)))
      return false;
    // A type has what it inherits, so its only parent matters if the member comes from there, or if
    // the type declares it again. Asking each class of a chain would resolve all their members.
    const pending = new Set(programHeads(branch));
    for (const part of pending) {
      const declarations = memberDeclarations(part, key) ?? [];
      if (declarations.length && declarations.every((it) => isSupplied(part, it))) return true;
      const declares = ({ symbol }: ts.Type) =>
        declarations.some(({ parent }) => symbol.getDeclarations()?.some((it) => it === parent));
      const parents = typesAbove(part);
      const isInherited = parents.length === 1 && !declares(part);
      for (const next of isInherited ? parts.filter(declares) : parents.flatMap(programHeads))
        pending.add(next);
    }
    return false;

    function isSupplied(part: ts.Type, declaration: ts.Declaration): boolean {
      if (exposedByOwner.has(declaration) || isLibraryDeclaration(declaration)) return false;
      const declaring = declaringType(declaration, key);
      return (
        (!declaring || !isLibraryType(declaring.symbol)) && implementsMember(part, declaration)
      );
    }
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
    const ancestry = libraryAncestry(branch);
    if (!ancestry.size) return;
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
    const declarations = memberDeclarations(branch, key);
    // JavaScript can use a member that the loaded library is too old to declare.
    if (!declarations && branch.getStringIndexType()) return;
    const [owner] = owners;
    const exposedByOwner = new Set(
      owner === branch ? declarations : memberDeclarations(owner, key),
    );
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
    return (native && byOwner.get(interfaceName(native.owner))) ?? [];
  }

  const stringMembers = memoizeByName((branch, prop) => {
    const byOwner = membersNamed(prop);
    return byOwner ? selectDescriptors(branch, { prop }, byOwner) : [];
  });

  function membersOf(branch: ts.Type, key: MemberKey): readonly TypedDescriptor[] {
    if (key.escapedName === undefined) return stringMembers(branch, key.prop);
    const byOwner = membersNamed(key.prop);
    return byOwner ? selectDescriptors(branch, key, byOwner) : [];
  }

  /** The library interfaces of each branch, nearest first. */
  function librarySymbolsOf(type: ts.Type | undefined): readonly Chain[] {
    return (type ? branches(type) : [])
      .map((branch) => prototypeChain(branch).map((it) => it.getSymbol()))
      .filter((chain) => chain.length > 0);
  }

  return {
    typeAt,
    isAny,
    branches: (type) => (type ? branches(type) : []),
    membersOf,
    symbolKey(property) {
      const given = typeAt(property);
      const type = given?.isTypeParameter() ? checker.getBaseConstraintOfType(given) : given;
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
      if (!isWellKnown) return;
      const key = { prop: `@@${symbol.getName()}`, escapedName };
      symbols.set(key.prop, key);
      return key;
    },
    namesOf(branch, key) {
      const byOwner = membersNamed(key.prop);
      const declarations = byOwner ? (memberDeclarations(branch, key) ?? []) : [];
      return declarations.filter(isLibraryDeclaration).flatMap(({ parent }) => {
        const name = (parent as ts.InterfaceDeclaration | undefined)?.name?.text ?? "";
        return byOwner?.get(runtimeName(name)) ?? [];
      });
    },
    namesIn(type) {
      const parts = type?.isUnionOrIntersection() ? type.types : type ? [type] : [];
      if (!parts.length || parts.some((part) => part.isTypeParameter())) return;
      return branches(type as ts.Type).flatMap((branch) => [
        ...checker.getPropertiesOfType(branch).map((symbol) => symbol.getName()),
        // The loaded library may be too old to declare every member.
        ...[...libraryAncestry(branch).values()].flatMap((ancestor) => [
          ...namesOfOwner(interfaceName(ancestor)),
        ]),
      ]);
    },
    hasMember: (type, key) =>
      memberDeclarations(type, key) !== undefined || type.getStringIndexType() !== undefined,
    isAssignable: (source, target) => checker.isTypeAssignableTo(source, target),
    extendsProgramType: (type, base) =>
      programParts(type).some((part) => part === base || part.symbol === base.getSymbol()),
    isImplemented: (type, key) =>
      (memberDeclarations(type, key) ?? []).some((declaration) => {
        if (isLibraryDeclaration(declaration)) return false;
        const declaring = declaringType(declaration, key);
        return !declaring || implementsMember(declaring, declaration);
      }),
    literalKeys(property) {
      const key = typeAt(property);
      const type = key && !key.isLiteral() ? (checker.getBaseConstraintOfType(key) ?? key) : key;
      const parts = type?.isUnion() ? type.types : type ? [type] : [];
      const isClosed = parts.length > 0 && parts.every((part) => part.isStringLiteral());
      return isClosed ? parts.map((part) => (part as ts.StringLiteralType).value) : [];
    },
    isNullable: (type) => !!type && types.isNullable(type),
    elementOf(type) {
      if (type && checker.isArrayType(type))
        return checker.getTypeArguments(type as ts.TypeReference)[0];
    },
    tupleLength(type) {
      if (!type || !checker.isTupleType(type)) return;
      const length = propertyOf(type, "length");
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
    isAttribute: types.isAttribute,
    placementOf(type, prop) {
      if (!prop.startsWith("@@")) return types.placementOf(type, prop);
      const key = symbols.get(prop);
      return key && types.placementOfSymbol(type, key);
    },
    instanceOf(constructorType) {
      const prototype = constructorType && propertyOf(constructorType, "prototype");
      const declaration = prototype?.getDeclarations()?.[0];
      return declaration && checker.getTypeOfSymbolAtLocation(prototype, declaration);
    },
    isCallable: (type) => type.getCallSignatures().length > 0,
    isPlatformFunction: (type) =>
      !!type?.getSymbol()?.getDeclarations()?.every(isLibraryDeclaration),
    mayOverlap(type, other) {
      const chains = librarySymbolsOf(type);
      if (!chains.length || !other) return !chains.length;
      const others = librarySymbolsOf(other());
      const extendsOneOf = ([own]: Chain, parents: readonly Chain[]) =>
        parents.some((chain) => chain.includes(own));
      return (
        !others.length ||
        chains.some((chain) => extendsOneOf(chain, others)) ||
        others.some((chain) => extendsOneOf(chain, chains))
      );
    },
    classesOf: (branch) =>
      programParts(branch).flatMap(({ symbol }) => symbol.valueDeclaration ?? []),
    declarationOf: (node) => esTreeNodeToTSNodeMap.get(node),
    prototypeChain,
    interfacesOf(branch, prop) {
      const isProgramType = programParts(branch).some(
        (part) =>
          (prop === undefined || propertyOf(part, prop)) &&
          // `typeof globalThis` has no declaration, and `Readonly<T>` has one in the library.
          part.symbol.getDeclarations()?.some((declaration) => !isLibraryDeclaration(declaration)),
      );
      return isProgramType ? [] : [...libraryAncestry(branch).values()].map(interfaceName);
    },
    declares: (type, prop) => !!type && branches(type).some((branch) => !!propertyOf(branch, prop)),
    mayHave: (type, prop) =>
      !type ||
      branches(type).some((branch) => {
        if (propertyOf(branch, prop) || isOpen(branch)) return true;
        const value = branch.getStringIndexType();
        return !!value && branches(value).some((it) => isOpen(it) || !!propertyOf(it, "call"));
      }),
  };
}

function isUniqueSymbolType(type: ts.Type): type is ts.UniqueESSymbolType {
  return (type as ts.UniqueESSymbolType).escapedName != null;
}
