import type { Rule, SourceCode } from "eslint";
import type { Node, Property } from "estree";
import type ts from "typescript";
import type { ReceiverDescriptor } from "../../baseline/types";
import {
  GLOBAL_OBJECT_NAMES,
  type GlobalPath,
  getCalleeName,
  getGlobalPath,
  getStaticMemberName,
  getStaticPropertyName,
  getValueSource,
  unwrap,
} from "../../util/ast";
import type { TypedParserServices } from "../../util/typed-parser-services";
import { getPatternSource } from "./detectors/safe-core";
import type { MemberResolver } from "./typed-members";

/**
 * The receiver of `el.onscroll` is `el`, also when a pattern reads it. The receiver of a bare name is
 * the running scope.
 */
export interface PlatformReceivers {
  /** Whether the browser provides the receiver as one of the globals that the descriptor lists. */
  isListedGlobal(reference: Node, descriptor: ReceiverDescriptor): boolean;
  /**
   * Whether a type that names the descriptor's interface is right about the receiver. The DOM library
   * types `self` as a window, but the file can run in a worker with a member or event of that name.
   */
  trustsType(reference: Node, descriptor: ReceiverDescriptor): boolean;
  /**
   * The browser interfaces that the receiver's type names, nearest first. Each type the receiver can
   * have gives one list. A type that the program declares gives none, because its objects can behave
   * differently from the browser interface that they extend. A custom element that the program looks
   * up by name gives none for the same reason.
   */
  interfacesOf(reference: Node): readonly (readonly string[])[];
}

function receiverOf(reference: Node): Node | undefined {
  if (reference.type === "MemberExpression") return reference.object;
  if (reference.type !== "Property") return;
  return getPatternSource((reference as Property & Rule.NodeParentExtension).parent);
}

/** The name that descriptors list a global by. The `self` of a window is that window. */
function listedName({ names, reads }: GlobalPath, sourceCode: SourceCode): string {
  const name = names.join(".");
  if (!GLOBAL_OBJECT_NAMES.has(name)) return name;
  return reads.some((read) => getCalleeName(read, sourceCode) === "window") ? "window" : "self";
}

export function globalNameOf(node: Node, sourceCode: SourceCode): string | undefined {
  const path = getGlobalPath(node, sourceCode);
  return path ? listedName(path, sourceCode) : undefined;
}

export function createPlatformReceivers(
  sourceCode: SourceCode,
  members: MemberResolver,
  services: TypedParserServices | undefined,
): PlatformReceivers {
  const types = services && createReceiverTypes(services, sourceCode);

  return {
    isListedGlobal(reference, { globals }) {
      if (!globals) return false;
      const isBare = reference.type === "Identifier";
      const receiver = isBare ? reference : receiverOf(reference);
      const path = receiver && getGlobalPath(receiver, sourceCode);
      if (!path || !globals.includes(isBare ? "self" : listedName(path, sourceCode))) return false;
      return !members.isReplaced(path.reads) && (!types || types.isPlatformGlobal(receiver));
    },
    trustsType(reference, { iface, globals }) {
      const receiver = receiverOf(reference);
      if (iface !== "Window" || !receiver || globals?.includes("self")) return true;
      return globalNameOf(getValueSource(receiver, sourceCode), sourceCode) !== "self";
    },
    interfacesOf(reference) {
      if (
        !types ||
        reference.type !== "MemberExpression" ||
        isCustomElementRequest(reference.object, sourceCode) ||
        members.isReplaced([reference])
      )
        return [];
      return types.lineagesOf(reference.object);
    },
  };
}

const TAG_NAME_ARGUMENTS: ReadonlyMap<string, number> = new Map([
  ["createElement", 0],
  ["createElementNS", 1],
  ["querySelector", 0],
  ["closest", 0],
]);

// https://html.spec.whatwg.org/multipage/custom-elements.html#valid-custom-element-name
const CUSTOM_ELEMENT_SUBJECT = /(?:^|[\s>+~])[a-z][^\s>+~.#:]*-[^\s>+~]*$/i;

function isCustomElementRequest(node: Node, sourceCode: SourceCode): boolean {
  const call = getValueSource(node, sourceCode);
  if (call.type !== "CallExpression") return false;
  const index = TAG_NAME_ARGUMENTS.get(getStaticMemberName(call.callee, sourceCode) ?? "");
  const argument = index === undefined ? undefined : call.arguments[index];
  const selector = argument && getStaticPropertyName(argument, true, sourceCode);
  if (!selector) return false;
  return selector
    .replace(/\[[^\]]*\]|\([^)]*\)/g, "")
    .split(",")
    .every((alternative) => CUSTOM_ELEMENT_SUBJECT.test(alternative.trim()));
}

function createReceiverTypes(
  { program, esTreeNodeToTSNodeMap }: TypedParserServices,
  sourceCode: SourceCode,
) {
  const checker = program.getTypeChecker();
  const lineages = new Map<ts.Type, readonly string[]>();

  function isLibrarySymbol(symbol: ts.Symbol | undefined): boolean {
    return !!symbol
      ?.getDeclarations()
      ?.some((declaration) => program.isSourceFileDefaultLibrary(declaration.getSourceFile()));
  }

  function isProgramSymbol(symbol: ts.Symbol | undefined): boolean {
    return !!symbol?.getDeclarations()?.length && !isLibrarySymbol(symbol);
  }

  function typeOf(node: Node): ts.Type | undefined {
    const tsNode = esTreeNodeToTSNodeMap.get(node);
    return tsNode && checker.getNonNullableType(checker.getTypeAtLocation(tsNode));
  }

  function propertyOf(node: Node, name: string): ts.Symbol | undefined {
    const type = typeOf(node);
    return type && checker.getPropertyOfType(type, name);
  }

  function isPlatformGlobal(node: Node): boolean {
    const expression = unwrap(node);
    if (expression.type === "MemberExpression") {
      const name = getStaticMemberName(expression, sourceCode);
      return (
        name !== null &&
        !isProgramSymbol(propertyOf(expression.object, name)) &&
        isPlatformGlobal(expression.object)
      );
    }
    // `globalThis` has no declaration of its own.
    if (expression.type === "Identifier" && expression.name === "globalThis")
      return isLibrarySymbol(propertyOf(expression, "self"));
    const tsNode = esTreeNodeToTSNodeMap.get(expression);
    return !!tsNode && isLibrarySymbol(checker.getSymbolAtLocation(tsNode));
  }

  function possibleTypes(type: ts.Type): readonly ts.Type[] {
    const constraint = checker.getNonNullableType(checker.getBaseConstraintOfType(type) ?? type);
    return constraint.isUnion() ? constraint.types : [constraint];
  }

  function lineageOf(type: ts.Type): readonly string[] {
    const known = lineages.get(type);
    if (known) return known;
    const parts = type.isIntersection() ? type.types : [type];
    const isProgramType = parts.some((part) => isProgramSymbol(part.getSymbol()));
    const types = isProgramType ? [] : [...parts];
    for (const current of types) types.push(...(current.getBaseTypes() ?? []));
    const lineage = types.flatMap((current) => current.getSymbol()?.getName() ?? []);
    lineages.set(type, lineage);
    return lineage;
  }

  return {
    isPlatformGlobal,
    lineagesOf(node: Node): readonly (readonly string[])[] {
      const type = typeOf(node);
      return type ? possibleTypes(type).map(lineageOf) : [];
    },
  };
}
