import type { Rule } from "eslint";
import type { Node, Property } from "estree";
import {
  GLOBAL_OBJECT_NAMES,
  getGlobalPath,
  getPatternPath,
  getValueSource,
  unwrap,
} from "../../../util/ast";
import { enclosingFunction } from "../evaluation/syntax";
import { memoize, once } from "../memoize";
import { type Child, isTarget, type SourceIndex, wrapped } from "../source-index";
import type { MemberResolver } from "../typed-members";
import { callAt, type OwnNames } from "./own-names";
import { getPatternSource } from "./safe-core";

/** What the statements of the file can do to a member. An unclear case counts. */
export interface OwnMembers {
  /** Whether the file can give an object its own method or handler of a name. */
  canSupply(name: string): boolean;
  /** Whether a statement can change a global, or a member of one such as `Math.sumPrecise`. */
  canReplace(path: string): boolean;
  /** Whether the file makes an object itself, or can change the lookup that gives it. */
  isOwnObject(expression: Node): boolean;
}

/** A statement that gives an object members with names that the file does not spell. */
interface Supply {
  /** The object. Undefined if the file passes the function on that would get it. */
  readonly target?: Node;
  /** Whether it runs a setter of the platform instead, if the object has one of that name. */
  readonly runsSetter: boolean;
  /** Whether the members can be functions. */
  readonly givesFunctions: boolean;
  gives(name: string): boolean;
}

/**
 * The functions of `Object` and `Reflect` that give members to their first argument. The second one
 * is the key, or all the others are objects that have the members.
 */
const suppliers = [
  { method: "assign", owners: ["Object"], takesKey: false, runsSetter: true },
  { method: "defineProperties", owners: ["Object"], takesKey: false, runsSetter: false },
  { method: "defineProperty", owners: ["Object", "Reflect"], takesKey: true, runsSetter: false },
  { method: "set", owners: ["Reflect"], takesKey: true, runsSetter: true },
  { method: "setPrototypeOf", owners: ["Object", "Reflect"], takesKey: false, runsSetter: false },
] as const;

/** The expression that a pattern takes apart, or can take apart as the default of a parameter. */
function sourceOf(pattern: Child): Node | undefined {
  const { parent } = pattern;
  return parent.type === "AssignmentPattern"
    ? parent.right
    : getPatternSource(pattern as Rule.Node);
}

/** The names that lead to the global object, or to the one of another window. */
const windowNames: ReadonlySet<string> = new Set([
  ...GLOBAL_OBJECT_NAMES,
  ...["defaultView", "frames", "parent", "top"],
]);

export function createOwnMembers(
  index: SourceIndex,
  { canBe, spellingsOf, usesOf }: OwnNames,
  members: Pick<MemberResolver, "mayHave">,
): OwnMembers {
  const { sourceCode } = index;

  function pathOf(node: Node): readonly string[] {
    const source = node.type === "Property" && sourceOf((node as Child).parent);
    const path = source
      ? getPatternPath(node as Property, source, sourceCode)
      : getGlobalPath(node, sourceCode);
    return path?.names ?? [];
  }

  function hasKey(property: Property, name: string): boolean {
    const key = index.keyOf(property);
    if (key !== null) return key === name;
    return pathOf(property.key)[0] !== "Symbol" && canBe(property.key, name);
  }

  /** Whether an object that another one gets its members from can have one of a name. */
  function canHold(source: Node, name: string, values?: "descriptors"): boolean {
    const object = unwrap(source);
    if (object.type === "SpreadElement") return true;
    if (object.type !== "ObjectExpression") return members.mayHave(object, name, values);
    return object.properties.some((property) =>
      property.type === "SpreadElement"
        ? canHold(property.argument, name, values)
        : hasKey(property, name),
    );
  }

  /** Whether a use of a function can be the one of `Object` or `Reflect`, whatever holds it. */
  function belongsTo(use: Child, owners: readonly string[]): boolean {
    const [owner] = pathOf(use);
    if (owner) return owners.includes(owner);
    return (
      use.type === "MemberExpression" && owners.some((global) => canBeGlobal(use.object, global))
    );
  }

  const supplies = once((): readonly Supply[] => [
    ...index.nodesWithin(sourceCode.ast, "[").flatMap(suppliesAt),
    ...suppliers.flatMap(({ method, owners, takesKey, runsSetter }) =>
      index
        .sitesOf(method)
        .flatMap(usesOf)
        .filter((use) => belongsTo(use, owners))
        .map((use): Supply => {
          const call = callAt(use);
          const [target, ...given] = call?.arguments ?? [];
          const values = method === "defineProperties" ? "descriptors" : undefined;
          return {
            ...{ target, runsSetter, givesFunctions: true },
            gives(name) {
              if (!call) return true;
              if (takesKey) return given.slice(0, 1).some((key) => canBe(key, name));
              return given.some((source) => canHold(source, name, values));
            },
          };
        }),
    ),
    ...index.changesOf("__proto__").flatMap((site): Supply | [] => {
      const { parent } = wrapped(site);
      if (site.type !== "MemberExpression" || parent.type !== "AssignmentExpression") return [];
      const { object: target } = site;
      const gives = (name: string) => canHold(parent.right, name);
      return { target, runsSetter: false, givesFunctions: true, gives };
    }),
  ]);

  /** What an assignment to a member in brackets gives, if only a run can tell the key. */
  function suppliesAt(node: Child): Supply | [] {
    if (node.type !== "MemberExpression" || index.keyOf(node) !== null || !isTarget(node))
      return [];
    const { object: target, property } = node;
    const gives = (name: string) => canBe(property, name);
    return { target, runsSetter: true, givesFunctions: getsFunction(node), gives };
  }

  /** Whether the value that an assignment gives a member can be a function. */
  function getsFunction(member: Child): boolean {
    const { parent } = wrapped(member);
    if (parent.type === "UpdateExpression") return false;
    if (parent.type !== "AssignmentExpression") return true;
    return (
      /^(?:\|\||&&|\?\?)?=$/.test(parent.operator) &&
      !/^(?:Array|Binary|Object|Unary)Expression|Literal$/.test(unwrap(parent.right).type)
    );
  }

  /** Whether an expression makes an object. */
  function isMade(object: Node): boolean {
    if (object.type !== "CallExpression")
      return /^(?:Array|Class|Object|(?:Arrow)?Function)Expression$/.test(object.type);
    const callee = pathOf(object.callee).join(".");
    if (callee === "Object.create") return true;
    const [target] = object.arguments;
    return callee === "Object.assign" && !!target && isMade(getValueSource(target, sourceCode));
  }

  /** Whether an object that gets members can be one of the platform. */
  function canTake(target: Node, name: string): boolean {
    const object = getValueSource(target, sourceCode);
    if (isMade(object)) return false;
    // Both hold strings, and no element inherits from them.
    if (object.type === "MemberExpression" && /^(?:style|dataset)$/.test(index.keyOf(object) ?? ""))
      return false;
    return members.mayHave(object, name);
  }

  /** Whether a proxy answers for a member with code of the program. */
  function isTrapped(isHandler: boolean): boolean {
    return index
      .sitesOf("Proxy")
      .flatMap(usesOf)
      .filter((use) => pathOf(use)[0] === "Proxy")
      .some(({ parent }) => {
        const handler = parent.type === "NewExpression" && parent.arguments[1];
        return !handler || canHold(handler, "get") || (isHandler && canHold(handler, "set"));
      });
  }

  /** Whether a script declares a name, which gives the window a member. */
  function isDeclared(name: string): boolean {
    const { defs = [] } = sourceCode.scopeManager.globalScope?.set.get(name) ?? {};
    return defs.some(
      (it) => it.type === "FunctionName" || (it.type === "Variable" && it.parent.kind === "var"),
    );
  }

  function isSupplied(use: Child, isHandler: boolean): boolean {
    const { parent } = use;
    if (parent.type === "MemberExpression") return !isHandler && isTarget(wrapped(parent));
    if (parent.type === "Property" && parent.key === use)
      return parent.parent.type === "ObjectExpression";
    return true;
  }

  /** Whether the file spells the name, or its last words in a longer string, to supply a member. */
  function isSpelled(name: string, isHandler: boolean): boolean {
    const words = name.split(/(?=[A-Z])/);
    return (
      index.changesOf(name).some((site) => {
        if (site.type === "Property") return site.parent.type === "ObjectExpression";
        // An assignment to a handler property registers a listener.
        if (site.type === "MemberExpression") return !isHandler;
        return site.type !== "Literal" && site.type !== "TemplateElement";
      }) ||
      words
        .flatMap((_, at) => spellingsOf(name, words.slice(at).join("")))
        .some((string) => usesOf(string).some((use) => isSupplied(use, isHandler)))
    );
  }

  /** The places of the global object, or of the global with a name. */
  function placesOf(global: string | undefined): readonly Child[] {
    if (global) return index.sitesOf(global);
    const scriptThis = index
      .nodesWithin(sourceCode.ast, "this")
      .filter((it) => !enclosingFunction(it));
    return [...[...GLOBAL_OBJECT_NAMES].flatMap(index.sitesOf), ...scriptThis];
  }

  /** Whether the file passes a global on, so that another expression can stand for it. */
  const isPassedOn = memoize((global: string | undefined) =>
    placesOf(global)
      .flatMap(usesOf)
      .some(({ parent }) => {
        const target = "id" in parent ? parent.id : "left" in parent ? parent.left : null;
        return parent.type !== "MemberExpression" && target?.type !== "ObjectPattern";
      }),
  );

  /** Whether an expression can be a global. Without a name, whether it can be the global object. */
  function canBeGlobal(expression: Node, global: string | undefined): boolean {
    const object = getValueSource(expression, sourceCode);
    if (object.type === "ThisExpression") return !global && !enclosingFunction(object as Child);
    if (isMade(object)) return false;
    const [last] = pathOf(object).slice(-1);
    if (last) return global ? last === global : windowNames.has(last);
    return isPassedOn(global);
  }

  /** Whether a statement gives an object another value under a name. The object must exist. */
  function isChanged(name: string, canBe: (target: Node) => boolean): boolean {
    return (
      index
        .changesOf(name)
        .some((site) => site.type === "MemberExpression" && isTarget(site) && canBe(site.object)) ||
      supplies().some(({ target, gives }) => (!target || canBe(target)) && gives(name))
    );
  }

  /** Whether a statement can change what a lookup such as `document.body` or `createElement` gives. */
  const isLookupChanged = memoize((lookup: string) => {
    const [name, holder] = lookup.split(".").reverse();
    return isChanged(name, (target) => {
      if (!canTake(target, name)) return false;
      const isPrototype = pathOf(target).slice(-1)[0] === "prototype";
      return isPrototype || !holder || canBeGlobal(target, holder);
    });
  });

  /** Whether the method that is called, or the member of a global, can be the program's. */
  function isOwnLookup(object: Node): boolean {
    const lookup = object.type === "CallExpression" ? unwrap(object.callee) : object;
    if (lookup.type !== "MemberExpression") return false;
    const path = pathOf(lookup).slice(-2).join(".");
    const name = path || (lookup === object ? null : index.keyOf(lookup));
    return name !== null && isLookupChanged(name);
  }

  return {
    canSupply: memoize((name) => {
      const isHandler = name.startsWith("on");
      return (
        isSpelled(name, isHandler) ||
        isDeclared(name) ||
        isTrapped(isHandler) ||
        supplies().some(
          ({ target, runsSetter, givesFunctions, gives }) =>
            givesFunctions &&
            !(runsSetter && isHandler) &&
            (!target || canTake(target, name)) &&
            gives(name),
        )
      );
    }),
    canReplace: memoize((path) => {
      const [name, member] = path.split(".");
      return (
        isDeclared(name) ||
        index.changesOf(name).some((site) => site.type === "Identifier" && isTarget(site)) ||
        isChanged(name, (target) => canBeGlobal(target, undefined)) ||
        (!!member && isChanged(member, (target) => canBeGlobal(target, name)))
      );
    }),
    isOwnObject(expression) {
      const object = getValueSource(expression, sourceCode);
      return isMade(object) || isOwnLookup(object);
    },
  };
}
