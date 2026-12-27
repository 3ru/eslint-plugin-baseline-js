import { getPropertyName } from "@eslint-community/eslint-utils";
import type { Rule, SourceCode } from "eslint";
// The guard helper is internal to es-x 9.7.0. Keep the dependency and the playground in sync.
import {
  createPropertyGuardsContext,
  type PropertyTypeMap,
} from "eslint-plugin-es-x/dist/util/type-checker/property-guards.js";
import type { Expression, MemberExpression, Node, Property } from "estree";
import type ts from "typescript";
import builtInDescriptors from "../baseline/data/descriptors.jsbi";
import type { Delegate } from "../baseline/mapping/types";
import type { InstanceMemberDescriptor } from "../baseline/types";
import { receiverOf } from "../rules/feature-usage/detectors/safe-core";
import { once } from "../rules/feature-usage/memoize";
import { programTypesOf } from "../rules/feature-usage/program-types";
import type { MemberResolver } from "../rules/feature-usage/typed-members";
import { isMemberUse } from "../util/ast";
import type { TypedParserServices } from "../util/typed-parser-services";

type Read = MemberExpression | Property;
type Report = (featureId: string, delegate: Delegate, report: Rule.ReportDescriptor) => void;

// The compiler checks the values, as in platform-types.ts. TypeScript is a type-only import.
const anonymous: ts.ObjectFlags.Anonymous = 16;
const unknown: ts.TypeFlags.Unknown = 2;

/**
 * The type tracer in es-x loads a second copy of TypeScript for its compiler
 * enums. The TypeScript 7 entry point has no such enums. Use the program that
 * owns the parser's nodes, including when the optional detectors are off.
 */
function createMatcher(
  sourceCode: SourceCode,
  services: TypedParserServices,
  { types, holdersAt }: MemberResolver,
) {
  const { checker, propertyOf, declaringType, isLibraryType } = programTypesOf(services.program);

  function declaredOnPrototype(symbol: ts.Symbol | undefined, member: InstanceMemberDescriptor) {
    if (!symbol) return false;
    for (const declaration of symbol.getDeclarations() ?? []) {
      const owner = declaringType(declaration, member);
      if (
        !owner ||
        !isLibraryType(owner.symbol) ||
        !types.membersOf(owner, member).includes(member)
      )
        continue;
      // A mapped type may reuse a declaration but change the value, e.g.
      // { [K in keyof String]: boolean }. Only follow the original member.
      const original = propertyOf(owner, member.prop);
      if (!original) continue;
      if (original === symbol) return true;
      const valueType = (s: ts.Symbol) =>
        checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(s, declaration));
      if (valueType(symbol) === valueType(original)) return true;
    }
    return false;
  }

  function belongsTo(branch: ts.Type, member: InstanceMemberDescriptor, site: Read) {
    if (types.membersOf(branch, member).includes(member)) return true;
    // An isolated program, e.g. a fix pass, can lack even the String interface.
    if (
      member.iface === "String" &&
      (branch.isStringLiteral() || branch === checker.getStringType())
    )
      return true;
    // Pick and Partial can retain a library member's declaration, including
    // augmentations such as a project adding getYear to the Date interface.
    // A destructuring binding names a new local, not the original property.
    return (
      site.type === "MemberExpression" &&
      declaredOnPrototype(propertyOf(branch, member.prop), member)
    );
  }

  function isUnknownReceiver(type: ts.Type): boolean {
    if (types.isAny(type) || (type.flags & unknown) !== 0) return true;
    if (type.isUnionOrIntersection()) return type.types.some(isUnknownReceiver);
    const incomplete = sourceCode.parserServices?.hasFullTypeInformation === false;
    if (type.isTypeParameter()) {
      const constraint = checker.getBaseConstraintOfType(type);
      return constraint && constraint !== type ? isUnknownReceiver(constraint) : incomplete;
    }
    return incomplete && ((type as ts.ObjectType).objectFlags & anonymous) !== 0;
  }

  return (site: Read, object: Node, member: InstanceMemberDescriptor, aggressive: boolean) => {
    const type = types.typeAt(object);
    if (!type) {
      const literal = literalOwner(object, member.iface);
      if (literal !== undefined) return literal;
      // A parser may map the key of a computed read but omit the receiver.
      const key = services.esTreeNodeToTSNodeMap.get(
        site.type === "MemberExpression" ? site.property : site,
      );
      const symbol = key && checker.getSymbolAtLocation(key);
      return aggressive || declaredOnPrototype(symbol, member);
    }
    if (types.isAny(type)) return aggressive;
    if (aggressive && isUnknownReceiver(type)) return true;
    const branches = types.branches(type);
    const owns = (branch: ts.Type) => belongsTo(branch, member, site);
    if (!branches.some(owns)) return false;
    const remaining = holdersAt(site, object, branches, member);
    return remaining === branches || remaining.some(owns);
  };
}

/** Even a parser that discarded its node maps can tell us these types. */
function literalOwner(node: Node, iface: string): boolean | undefined {
  if (node.type === "TemplateLiteral") return iface === "String";
  if (node.type === "Literal") return typeof node.value === "string" && iface === "String";
  if (node.type === "ArrayExpression" || node.type === "UpdateExpression") return false;
}

/** Plan one visitor for all the enabled prototype checks. */
export function planPrototypeChecks(delegates: ReadonlyMap<string, Delegate>) {
  if (!delegates.size) return;
  const members = new Map<string, InstanceMemberDescriptor>();
  const propertyTypeMap: PropertyTypeMap = {};
  for (const d of builtInDescriptors) {
    if (d.kind !== "instanceMember" || !delegates.has(d.featureId)) continue;
    members.set(d.prop, d);
    propertyTypeMap[d.iface] ??= {};
    propertyTypeMap[d.iface][d.prop] = d.prop === "detached" ? "boolean" : "function";
  }
  function create(
    context: Rule.RuleContext,
    services: TypedParserServices,
    resolver: () => MemberResolver,
    report: Report,
  ): Rule.RuleListener {
    const { sourceCode } = context;
    const settings = context.settings?.["es-x"] as { aggressive?: boolean } | undefined;
    const aggressive = settings?.aggressive === true;
    const guards = createPropertyGuardsContext({ context, propertyTypeMap });
    const match = once(() => createMatcher(sourceCode, services, resolver()));

    function emit(node: Read, propertyName: string) {
      const member = members.get(propertyName);
      const delegate = member && delegates.get(member.featureId);
      if (!member || !delegate) return;
      const name = `${member.iface}.prototype.${propertyName}`;
      report(member.featureId, delegate, { node, message: name, data: { name } });
    }

    function check(node: Read, object: Node) {
      const propertyName = getPropertyName(
        node,
        node.computed ? sourceCode.getScope(node) : undefined,
      );
      if (typeof propertyName !== "string") return;
      const member = members.get(propertyName);
      if (!member) return;
      if (!match()(node, object, member, aggressive)) return;
      // es-x also visits `super` here, although the helper types it as an expression.
      const read = {
        node,
        className: member.iface,
        propertyName,
        objectNode: object as Expression,
      };
      if (guards.processGuard(read) || guards.isAvailableLocation(read)) return;
      if (isMemberUse(node, () => false)) emit(node, propertyName);
    }

    return {
      MemberExpression(node) {
        check(node, node.object);
      },
      Property(node) {
        if (node.parent.type !== "ObjectPattern") return;
        const assignment = node.parent.parent;
        const receiver =
          assignment.type === "AssignmentPattern" ? assignment.right : receiverOf(node);
        if (receiver) check(node, receiver);
      },
      "Program:exit"() {
        for (const { node, propertyName } of guards.iterateUnusedGuards()) emit(node, propertyName);
      },
    };
  }
  return { names: [...members.keys()], create };
}
