import type ts from "typescript";
import { isLibraryDeclaration as isDeclaredByLibrary } from "../../util/typed-parser-services";
import { memoize } from "./memoize";

/** A string key, or a well-known symbol that the data spells `@@name`. */
export interface MemberKey {
  readonly prop: string;
  readonly escapedName?: ts.__String;
}

/** Where a value of a type has a member. `sometimes` means that the value may lack an own one. */
export type Placement = "own" | "sometimes" | "inherited" | undefined;

type LibraryAncestry = ReadonlyMap<ts.Symbol, ts.Type>;

// TypeScript's read-only views describe objects of these interfaces. HTML makes `HTMLDocument` an
// alias of `Document`.
const runtimeInterfaces: ReadonlyMap<string, string> = new Map([
  ["HTMLDocument", "Document"],
  ["ReadonlyArray", "Array"],
  ["ReadonlySet", "Set"],
  ["ReadonlyMap", "Map"],
]);

// `ts.SymbolFlags.Method` and `ts.SymbolFlags.Optional`. The plugin has no
// TypeScript to import at run time.
const method = 1 << 13;
const optional = 1 << 24;

/** The interface that a value has at run time, for the name of a declared one. */
export function runtimeName(name: string): string {
  return runtimeInterfaces.get(name) ?? name;
}

export function interfaceName(type: ts.Type): string {
  return runtimeName(type.symbol.getName());
}

/** The answers that do not depend on the linted file, kept as long as the program lives. */
const programs = new WeakMap<ts.Program, ProgramTypes>();

export type ProgramTypes = ReturnType<typeof createProgramTypes>;

export function programTypesOf(program: ts.Program): ProgramTypes {
  let types = programs.get(program);
  if (!types) {
    types = createProgramTypes(program);
    programs.set(program, types);
  }
  return types;
}

function createProgramTypes(program: ts.Program) {
  const checker = program.getTypeChecker();

  const isLibraryDeclaration = (declaration: ts.Declaration) =>
    isDeclaredByLibrary(program, declaration);

  // Mapped aliases such as `Partial<T>` have an unnamed backing type.
  const isLibraryType = memoize(
    (symbol: ts.Symbol): boolean =>
      !!symbol
        .getDeclarations()
        ?.some((declaration) => isNamed(declaration) && isLibraryDeclaration(declaration)),
  );

  const branches = memoize((input: ts.Type): readonly ts.Type[] => {
    // A plain object type is neither nullable nor a type parameter.
    const isPlain = !input.isUnionOrIntersection() && (input as ts.ObjectType).objectFlags;
    if (isPlain) return [input];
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

  const propertyOf = memoizeByName((type, prop) => checker.getPropertyOfType(type, prop));

  function memberSymbol(type: ts.Type, key: MemberKey): ts.Symbol | undefined {
    return key.escapedName === undefined
      ? propertyOf(type, key.prop)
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

  /** The types one step above a type, asked once for each type of a class chain. */
  const typesAbove = memoize((type: ts.Type): readonly ts.Type[] => [
    ...underlyingTypes(type),
    ...baseTypes(type),
  ]);

  const libraryAncestry = memoize((type: ts.Type): LibraryAncestry => {
    const ancestry = new Map<ts.Symbol, ts.Type>();
    const pending = new Set([type]);
    for (const current of pending) {
      const symbol = current.getSymbol();
      if (symbol && isLibraryType(symbol)) ancestry.set(symbol, current);
      for (const next of typesAbove(current)) pending.add(next);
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
      for (const next of typesAbove(current)) pending.add(next);
    }
    return parts;
  });

  /** The program parts that no other one inherits from. */
  const programHeads = memoize((type: ts.Type): readonly ts.Type[] => {
    const parts = programParts(type);
    const inherited = new Set(parts.flatMap(typesAbove));
    return parts.filter((part) => !inherited.has(part));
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

  function placementIn(branch: ts.Type, prop: string): Placement {
    if (!propertyOf(branch, prop)) return;
    // Members of a constructed type stay on its prototype. Dictionary types only describe data.
    const isInherited = [...libraryAncestry(branch).values(), ...programParts(branch)].some(
      (type) => {
        if (!constructsOwnType(type.symbol)) return false;
        const member = propertyOf(type, prop);
        return !!member && (isLibraryType(type.symbol) || (member.flags & method) !== 0);
      },
    );
    if (isInherited) return "inherited";
    if (requiresMember(branch, { prop })) return "own";
    // `Partial<HTMLElement>` describes the members of an element, which stay on its prototype.
    const isMapped = memberDeclarations(branch, { prop })?.some((declaration) => {
      const declaring = declaringType(declaration, { prop });
      return !!declaring && constructsOwnType(declaring.symbol);
    });
    return isMapped ? undefined : "sometimes";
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

  const kindOf = memoizeByName((type, prop): "method" | "writable" | "readonly" | undefined => {
    for (const ancestor of libraryAncestry(type).values()) {
      const member = propertyOf(ancestor, prop);
      if (!member) continue;
      if (member.flags & method) return "method";
      return member.getDeclarations()?.every(isReadonly) ? "readonly" : "writable";
    }
  });

  const isNullable = memoize((type: ts.Type) => checker.getNonNullableType(type) !== type);

  const placementOf = memoizeByName((type, prop): Placement => {
    const placements = new Set(branches(type).map((branch) => placementIn(branch, prop)));
    if (placements.size === 1 && !(placements.has("own") && isNullable(type)))
      return [...placements][0];
    return placements.has("own") || placements.has("sometimes") ? "sometimes" : "inherited";
  });

  return {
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
    kindOf,
    isNullable,
    placementOf,
  };
}

export function memoizeByName<Result>(compute: (type: ts.Type, prop: string) => Result) {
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

// Parser services can expose absent fields as null, so these guards check the field values.
export function genericTarget(type: ts.Type): ts.Type | undefined {
  return (type as ts.TypeReference).target ?? undefined;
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
