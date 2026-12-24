import type { Node } from "estree";
import { getStaticPropertyName, unwrap } from "../../../util/ast";
import { type Child, contains, isTarget, type SourceIndex, wrapped } from "../source-index";
import type { Aliases } from "./aliases";
import { namedWrites } from "./builtins";
import type { Callers } from "./callers";
import type { Call } from "./groups";
import { type FunctionNode, isClass, isFunction } from "./syntax";

/** What a part of a region does if it runs, for a part that an evaluation leaves out. */
export interface Effects {
  /** The part itself, and the functions of the file that it may call. */
  readonly code: readonly Node[];
  /** The members that it may give back to the platform. */
  readonly restored: ReadonlySet<string> | "any";
  /** Whether it may run code that is not visible. */
  readonly leavesFile: boolean;
}

interface Scene {
  readonly aliases: Aliases;
  readonly callers: Callers;
  readonly index: SourceIndex;
  /** The functions and classes that touch the objects, and the expressions that do. */
  readonly involved: ReadonlySet<Node>;
  readonly touched: ReadonlySet<Child>;
}

export function effectsOf(part: Node, scene: Scene): Effects {
  const { callers } = scene;
  const code = codeOf(part, scene);
  const names = [...scene.touched].flatMap((use) =>
    isIn(code, use) ? restoredBy(use, scene) : [],
  );
  return {
    code,
    restored: names.includes(null) ? "any" : new Set(names as string[]),
    leavesFile: code.some((node) => callers.leavesFile(node)),
  };
}

function codeOf(part: Node, { aliases, involved }: Scene): readonly Node[] {
  const code = [part];
  const others = new Map(
    [...involved].map((node) => [node, [...aliases.at(node as FunctionNode).uses]]),
  );
  for (let size = 0; size !== code.length; ) {
    size = code.length;
    for (const [node, uses] of others)
      if (uses.some((use) => use !== node && isIn(code, use))) {
        code.push(node);
        others.delete(node);
      }
  }
  return code;
}

export function isIn(code: readonly Node[], { range }: Node): boolean {
  return range !== undefined && code.some((node) => contains(node, range[0]));
}

/**
 * The members that a use may give back to the platform. The program's own values do not. Null stands
 * for any member.
 */
function restoredBy(use: Child, { aliases, callers, index }: Scene): readonly (string | null)[] {
  const { parent } = use;
  if (isFunction(use)) return [];
  switch (parent.type) {
    case "MemberExpression": {
      if (parent.object !== use) return [];
      const member = wrapped(parent);
      const { parent: change } = member;
      const isDeleted = change.type === "UnaryExpression" && change.operator === "delete";
      if (!isTarget(member) && !isDeleted) return [];
      return change.type === "AssignmentExpression" && isMade(change.right)
        ? []
        : [memberName(index.keyOf(parent))];
    }
    case "CallExpression":
    case "NewExpression": {
      const call = parent as Child & Call;
      if (call.callee === use) return [];
      const operation = aliases.operationOf(call);
      if (operation !== undefined) return restoredByOperation(call, operation, index);
      return callers.leavesFile(call as Node) ? [null] : [];
    }
    case "Property":
      return parent.parent.type === "ObjectPattern" ? [] : [null];
    default:
      return [];
  }
}

function restoredByOperation(
  { arguments: [, ...others] }: Call,
  operation: string,
  index: SourceIndex,
): readonly (string | null)[] {
  if (operation === "Object.assign")
    return others.flatMap((source) =>
      source.type !== "ObjectExpression"
        ? [null]
        : source.properties.flatMap((property) =>
            property.type === "Property" && isMade(property.value)
              ? []
              : [property.type === "Property" ? memberName(index.keyOf(property)) : null],
          ),
    );
  const [key] = namedWrites.has(operation) ? others : [];
  return [key ? memberName(getStaticPropertyName(key, true, index.sourceCode)) : null];
}

/** An index and `__proto__` stand for more than one member. */
function memberName(key: string | null): string | null {
  return key === null || /^\d+$/.test(key) || key === "__proto__" ? null : key;
}

/** Whether the program makes the value of an expression. */
function isMade(expression: Node): boolean {
  const node = unwrap(expression);
  return isFunction(node) || isClass(node) || node.type === "ObjectExpression";
}
