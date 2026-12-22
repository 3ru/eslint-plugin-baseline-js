import type { MemberExpression } from "estree";
import type ts from "typescript";
import type { TypedParserServices } from "../../util/typed-parser-services";
import type { TypedMemberResolver } from "./typed-members";

export interface PlatformReceivers {
  /**
   * The browser interfaces of the object that `member` is read from, nearest first. Each type the
   * object can have gives one list. A type that the program declares gives none, because its objects
   * can behave differently from the browser interface that they extend.
   */
  interfacesOf(member: MemberExpression): readonly (readonly string[])[];
}

export function createPlatformReceivers(
  { program, esTreeNodeToTSNodeMap }: TypedParserServices,
  typedMembers: TypedMemberResolver,
): PlatformReceivers {
  const checker = program.getTypeChecker();
  const lineages = new Map<ts.Type, readonly string[]>();

  function possibleTypes(input: ts.Type): readonly ts.Type[] {
    const type = checker.getNonNullableType(input);
    const constraint = checker.getNonNullableType(checker.getBaseConstraintOfType(type) ?? type);
    return constraint.isUnion() ? constraint.types : [constraint];
  }

  function isProgramType(type: ts.Type): boolean {
    const declarations = type.getSymbol()?.getDeclarations() ?? [];
    return (
      declarations.length > 0 &&
      !declarations.some((declaration) =>
        program.isSourceFileDefaultLibrary(declaration.getSourceFile()),
      )
    );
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
    interfacesOf(member) {
      const node = esTreeNodeToTSNodeMap.get(member.object);
      if (!node || !typedMembers.selectInstanceDescriptors(member).length) return [];
      return possibleTypes(checker.getTypeAtLocation(node)).map(lineageOf);
    },
  };
}
