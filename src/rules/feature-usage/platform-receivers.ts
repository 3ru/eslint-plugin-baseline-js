import type { SourceCode } from "eslint";
import type { Identifier, Node } from "estree";
import type ts from "typescript";
import type { ReceiverDescriptor, TypedDescriptor } from "../../baseline/types";
import {
  GLOBAL_OBJECT_NAMES,
  type GlobalPath,
  getGlobalPath,
  getReadName,
  getValueSource,
} from "../../util/ast";
import { isLibraryDeclaration, type TypedParserServices } from "../../util/typed-parser-services";
import { receiverOf } from "./detectors/safe-core";
import type { MemberResolver } from "./typed-members";

/**
 * The receiver of `el.onscroll` is `el`, also when a pattern reads it. The receiver of a bare name is
 * the running scope, if the name or its `const` reads a function of the scope.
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
   * `interfacesOf` of the member resolver gives them.
   */
  interfacesOf(reference: Node): readonly (readonly string[])[];
}

/** The name that descriptors list a global by. The `self` of a window is that window. */
function listedName({ names, reads }: GlobalPath, sourceCode: SourceCode): string {
  const name = names.join(".");
  if (name && !GLOBAL_OBJECT_NAMES.has(name)) return name;
  return reads.some((read) => getReadName(read, sourceCode) === "window") ? "window" : "self";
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
    isListedGlobal(reference, { globals, kind }) {
      if (!globals) return false;
      const isBare = reference.type === "Identifier";
      const receiver = isBare ? reference : receiverOf(reference);
      const path = receiver && getGlobalPath(receiver, sourceCode);
      if (!path || (isBare && path.names.length > 1)) return false;
      const holder = isBare ? { ...path, names: [] } : path;
      if (!globals.includes(listedName(holder, sourceCode))) return false;
      if (
        members.isReplaced([...readsOfGlobal(path), reference], {
          checkMethod: kind === "awaitedMember",
        })
      )
        return false;
      return !isPlatformGlobal || isPlatformGlobal(path);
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
      return members.interfacesOf(reference);
    },
  };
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

  function isPlatformName(name: Identifier): boolean {
    // `globalThis` has no declaration of its own.
    if (name.name === "globalThis") return isLibrarySymbol(propertyOf(name, "self"));
    const tsNode = esTreeNodeToTSNodeMap.get(name);
    return !!tsNode && isLibrarySymbol(checker.getSymbolAtLocation(tsNode));
  }

  return function isPlatformGlobal({ reads }: GlobalPath): boolean {
    return reads.every((read) => {
      if (read.type === "Identifier") return isPlatformName(read);
      const object = receiverOf(read);
      const name = getReadName(read, sourceCode);
      return !!object && name !== null && !isProgramSymbol(propertyOf(object, name));
    });
  };
}
