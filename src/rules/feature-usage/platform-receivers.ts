import type { Rule, SourceCode } from "eslint";
import type { Node, Property } from "estree";
import type ts from "typescript";
import type { ReceiverDescriptor, TypedDescriptor } from "../../baseline/types";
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
import { isLibraryDeclaration, type TypedParserServices } from "../../util/typed-parser-services";
import { getPatternSource } from "./detectors/safe-core";
import type { MemberResolver } from "./typed-members";

/**
 * The receiver of `el.onscroll` is `el`, also when a pattern reads it. The receiver of a bare name is
 * the running scope.
 */
export interface PlatformReceivers {
  /**
   * Whether the browser provides the member that the reference names, on one of the globals that the
   * descriptor lists.
   */
  isListedGlobal(reference: Node, descriptor: ReceiverDescriptor): boolean;
  /**
   * Whether a type that names the descriptor's interface is right about the receiver. It is not for a
   * global that the file replaces. The DOM library also types `self` as a window, but the file can run
   * in a worker with a member or event of that name.
   */
  trustsType(reference: Node, descriptor: TypedDescriptor | ReceiverDescriptor): boolean;
  /**
   * The browser interfaces of the receivers on which the reference can read the browser's member, as
   * `interfacesOf` of the member resolver gives them. A custom element that the program looks up by
   * name gives none, because it can behave differently from the interface that its type names.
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

/** The places that read the global at the start of a path, after the global object in front of it. */
function readsOfGlobal({ names, reads }: GlobalPath): readonly Node[] {
  return reads.slice(0, reads.length - names.length + 1);
}

export function createPlatformReceivers(
  sourceCode: SourceCode,
  members: MemberResolver,
  services: TypedParserServices | undefined,
): PlatformReceivers {
  const isPlatformGlobal = services && createGlobalCheck(services, sourceCode);

  return {
    isListedGlobal(reference, { globals }) {
      if (!globals) return false;
      const isBare = reference.type === "Identifier";
      const receiver = isBare ? reference : receiverOf(reference);
      const path = receiver && getGlobalPath(receiver, sourceCode);
      if (!path || !globals.includes(isBare ? "self" : listedName(path, sourceCode))) return false;
      if (members.isReplaced([...readsOfGlobal(path), reference])) return false;
      return !isPlatformGlobal || isPlatformGlobal(receiver);
    },
    trustsType(reference, descriptor) {
      const receiver = receiverOf(reference);
      const path = receiver && getGlobalPath(getValueSource(receiver, sourceCode), sourceCode);
      if (!path) return true;
      if (members.isReplaced(readsOfGlobal(path))) return false;
      if (!("iface" in descriptor) || descriptor.iface !== "Window") return true;
      return descriptor.globals?.includes("self") || listedName(path, sourceCode) !== "self";
    },
    interfacesOf(reference) {
      if (!services || reference.type !== "MemberExpression") return [];
      if (isCustomElementRequest(reference.object, sourceCode)) return [];
      return members.interfacesOf(reference);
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

/** With types, the DOM library must declare a global, and the program must not declare a part of it. */
function createGlobalCheck(
  { program, esTreeNodeToTSNodeMap }: TypedParserServices,
  sourceCode: SourceCode,
) {
  const checker = program.getTypeChecker();

  function isLibrarySymbol(symbol: ts.Symbol | undefined): boolean {
    return !!symbol
      ?.getDeclarations()
      ?.some((declaration) => isLibraryDeclaration(program, declaration));
  }

  function isProgramSymbol(symbol: ts.Symbol | undefined): boolean {
    return !!symbol?.getDeclarations()?.length && !isLibrarySymbol(symbol);
  }

  function propertyOf(node: Node, name: string): ts.Symbol | undefined {
    const tsNode = esTreeNodeToTSNodeMap.get(node);
    const type = tsNode && checker.getNonNullableType(checker.getTypeAtLocation(tsNode));
    return type && checker.getPropertyOfType(type, name);
  }

  return function isPlatformGlobal(node: Node): boolean {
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
  };
}
