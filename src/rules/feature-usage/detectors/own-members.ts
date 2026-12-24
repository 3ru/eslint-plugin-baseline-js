import type { Node, Property } from "estree";
import { GLOBAL_OBJECT_NAMES, getGlobalPath, getValueSource, unwrap } from "../../../util/ast";
import { enclosingFunction } from "../evaluation/syntax";
import { memoize, once } from "../memoize";
import { type Child, isTarget, type SourceIndex, wrapped } from "../source-index";
import type { MemberResolver } from "../typed-members";
import { callAt, type OwnNames } from "./own-names";

/** What the statements of the file can do to a member. An unclear case counts. */
export interface OwnMembers {
  /** Whether the file can give an object its own method or handler of a name. */
  canSupply(name: string): boolean;
  /** Whether a statement can change a global such as `Temporal`, or a member of one. */
  canReplace(path: readonly string[]): boolean;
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
  { method: "assign", takesKey: false, runsSetter: true },
  { method: "defineProperties", takesKey: false, runsSetter: false },
  { method: "defineProperty", takesKey: true, runsSetter: false },
  { method: "set", takesKey: true, runsSetter: true },
  { method: "setPrototypeOf", takesKey: false, runsSetter: false },
] as const;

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
  const pathOf = (node: Node) => getGlobalPath(node, sourceCode)?.names ?? [];

  function hasKey(property: Property, name: string): boolean {
    const key = index.keyOf(property);
    if (key !== null) return key === name;
    return pathOf(property.key)[0] !== "Symbol" && canBe(property.key, name);
  }

  /** Whether an object that another one gets its members from can have one of a name. */
  function canHold(source: Node, name: string): boolean {
    const object = unwrap(source);
    if (object.type === "SpreadElement") return true;
    if (object.type !== "ObjectExpression") return members.mayHave(object, name);
    return object.properties.some((property) =>
      property.type === "SpreadElement" ? canHold(property.argument, name) : hasKey(property, name),
    );
  }

  const supplies = once((): readonly Supply[] => [
    ...index.nodesWithin(sourceCode.ast, "[").flatMap(suppliesAt),
    ...suppliers.flatMap(({ method, takesKey, runsSetter }) =>
      index
        .sitesOf(method)
        .flatMap(usesOf)
        .filter((use) => /^(?:Object|Reflect)$/.test(pathOf(use)[0]))
        .map((use): Supply => {
          const call = callAt(use);
          const [target, ...given] = call?.arguments ?? [];
          const gives = takesKey ? canBe : canHold;
          return {
            ...{ target, runsSetter, givesFunctions: true },
            gives: (name) =>
              !call || given.slice(0, takesKey ? 1 : undefined).some((it) => gives(it, name)),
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
    return (
      /^(?:Array|Class|Object|(?:Arrow)?Function)Expression$/.test(object.type) ||
      (object.type === "CallExpression" && pathOf(object.callee).join(".") === "Object.create")
    );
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

  /** Whether a statement can change what a global has under a name. */
  function isChanged(global: string | undefined, name: string): boolean {
    return (
      index.changesOf(name).some((site) => {
        if (site.type === "MemberExpression")
          return isTarget(site) && canBeGlobal(site.object, global);
        return !global && site.type === "Identifier" && isTarget(site);
      }) ||
      supplies().some(
        ({ target, gives }) => (!target || canBeGlobal(target, global)) && gives(name),
      )
    );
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
    canReplace: ([name, member]) =>
      isDeclared(name) || isChanged(undefined, name) || (!!member && isChanged(name, member)),
  };
}
