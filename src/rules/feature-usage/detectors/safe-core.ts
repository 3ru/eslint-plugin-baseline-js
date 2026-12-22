import type { Rule } from "eslint";
import type { Node } from "estree";
import type { Descriptor } from "../../../baseline/types";
import { getMemberPropertyNode, isGlobalBaseNotShadowed, stripChain } from "../../../util/ast";

export interface Match {
  readonly node: Node;
  readonly reference: Node;
}

export interface DescriptorMatch extends Match {
  readonly descriptor: Descriptor;
}

export function matchGlobalReference(
  context: Rule.RuleContext,
  node: Node,
  name: string,
): Match | undefined {
  const reference = stripChain(node);
  if (!isGlobalBaseNotShadowed(context, reference, name, reference)) return;
  return { node: getMemberPropertyNode(reference) ?? reference, reference };
}

export function matchGlobalMember(
  context: Rule.RuleContext,
  node: Node,
  base: string,
): Match | undefined {
  const member = stripChain(node);
  if (member.type !== "MemberExpression") return;
  if (!isGlobalBaseNotShadowed(context, member.object, base, member)) return;
  return { node: member.property, reference: member };
}
