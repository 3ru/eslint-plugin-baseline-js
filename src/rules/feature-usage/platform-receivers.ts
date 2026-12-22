import type { Rule } from "eslint";
import type { Node } from "estree";
import type ts from "typescript";
import type { ReceiverDescriptor } from "../../baseline/types";
import { getGlobalPath, getValueSource } from "../../util/ast";
import type { TypedParserServices } from "../../util/typed-parser-services";
import type { TypedMemberResolver } from "./typed-members";

/** The receiver of `el.onscroll` is `el`. The receiver of a bare name is the running scope. */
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
   * differently from the browser interface that they extend.
   */
  interfacesOf(reference: Node): readonly (readonly string[])[];
}

export function createPlatformReceivers(
  context: Rule.RuleContext,
  typed: { services: TypedParserServices; members: TypedMemberResolver } | undefined,
): PlatformReceivers {
  const { sourceCode } = context;
  const types = typed && createReceiverTypes(typed.services);

  return {
    isListedGlobal(reference, { globals }) {
      if (!globals) return false;
      const isMember = reference.type === "MemberExpression";
      const receiver = isMember ? reference.object : reference;
      const path = getGlobalPath(context, receiver);
      return path !== null && globals.includes(isMember ? path : "self");
    },
    trustsType(reference, { iface, globals }) {
      if (iface !== "Window" || reference.type !== "MemberExpression") return true;
      if (globals?.includes("self")) return true;
      return getGlobalPath(context, getValueSource(reference.object, sourceCode)) !== "self";
    },
    interfacesOf(reference) {
      if (
        !types ||
        reference.type !== "MemberExpression" ||
        !typed.members.selectInstanceDescriptors(reference).length
      )
        return [];
      return types.lineagesOf(reference.object);
    },
  };
}

function createReceiverTypes({ program, esTreeNodeToTSNodeMap }: TypedParserServices) {
  const checker = program.getTypeChecker();
  const lineages = new Map<ts.Type, readonly string[]>();

  function isLibrarySymbol(symbol: ts.Symbol | undefined): boolean {
    return !!symbol
      ?.getDeclarations()
      ?.some((declaration) => program.isSourceFileDefaultLibrary(declaration.getSourceFile()));
  }

  function typeOf(node: Node): ts.Type | undefined {
    const tsNode = esTreeNodeToTSNodeMap.get(node);
    return tsNode && checker.getNonNullableType(checker.getTypeAtLocation(tsNode));
  }

  function possibleTypes(type: ts.Type): readonly ts.Type[] {
    const constraint = checker.getNonNullableType(checker.getBaseConstraintOfType(type) ?? type);
    return constraint.isUnion() ? constraint.types : [constraint];
  }

  function isProgramType(type: ts.Type): boolean {
    const symbol = type.getSymbol();
    return !!symbol?.getDeclarations()?.length && !isLibrarySymbol(symbol);
  }

  function lineageOf(type: ts.Type): readonly string[] {
    const known = lineages.get(type);
    if (known) return known;
    const parts = type.isIntersection() ? type.types : [type];
    const types = parts.some(isProgramType) ? [] : [...parts];
    for (const current of types) types.push(...(current.getBaseTypes() ?? []));
    const lineage = types.flatMap((current) => current.getSymbol()?.getName() ?? []);
    lineages.set(type, lineage);
    return lineage;
  }

  return {
    lineagesOf(node: Node): readonly (readonly string[])[] {
      const type = typeOf(node);
      return type ? possibleTypes(type).map(lineageOf) : [];
    },
  };
}
