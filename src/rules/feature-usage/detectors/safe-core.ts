import type { Rule } from "eslint";
import type { CallExpression, MemberExpression, NewExpression, Node } from "estree";
import type { Descriptor } from "../../../baseline/types";
import { getMemberPropertyNode, isGlobalBaseNotShadowed, stripChain } from "../../../util/ast";

export interface Match {
  readonly node: Node;
  readonly reference: Node;
}

export interface DescriptorMatch extends Match {
  readonly descriptor: Descriptor;
}

export function matchGlobalCallee(
  context: Rule.RuleContext,
  node: CallExpression | NewExpression,
  name: string,
): Match | undefined {
  const callee = stripChain(node.callee);
  if (!isGlobalBaseNotShadowed(context, callee, name, node)) return;
  return { node: getMemberPropertyNode(callee) ?? callee, reference: callee };
}

export function matchMemberCallee(
  context: Rule.RuleContext,
  node: CallExpression | NewExpression,
  base: string,
): Match | undefined {
  const callee = stripChain(node.callee);
  if (callee.type === "MemberExpression") return matchGlobalMember(context, callee, base);
}

export function matchGlobalMember(
  context: Rule.RuleContext,
  node: MemberExpression,
  base: string,
): Match | undefined {
  if (!isGlobalBaseNotShadowed(context, node.object, base, node)) return;
  return { node: node.property, reference: node };
}
