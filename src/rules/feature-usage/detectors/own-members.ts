import type { Node, Property } from "estree";
import { getGlobalPath, getValueSource, unwrap } from "../../../util/ast";
import { memoize, once } from "../memoize";
import { type Child, isTarget, type SourceIndex, wrapped } from "../source-index";
import type { MemberResolver } from "../typed-members";
import { callAt, type OwnNames } from "./own-names";

/** Whether the file can give an object its own member of a name. An unclear case counts. */
export type OwnMembers = (name: string) => boolean;

/** A statement that gives an object members with names that the file does not spell. */
interface Supply {
  /** The object. Undefined if the file passes the function on that would get it. */
  readonly target?: Node;
  /** Whether it runs a setter of the platform instead, if the object has one of that name. */
  readonly runsSetter: boolean;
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
            ...{ target, runsSetter },
            gives: (name) =>
              !call || given.slice(0, takesKey ? 1 : undefined).some((it) => gives(it, name)),
          };
        }),
    ),
    ...index.changesOf("__proto__").flatMap((site): Supply | [] => {
      const { parent } = wrapped(site);
      if (site.type !== "MemberExpression" || parent.type !== "AssignmentExpression") return [];
      const { object: target } = site;
      return { target, runsSetter: false, gives: (name) => canHold(parent.right, name) };
    }),
  ]);

  /** What an assignment to a member in brackets gives, if only a run can tell the key. */
  function suppliesAt(node: Child): Supply | [] {
    if (node.type !== "MemberExpression" || index.keyOf(node) !== null) return [];
    if (!isTarget(node) || !getsFunction(node)) return [];
    const { object: target, property } = node;
    return { target, runsSetter: true, gives: (name) => canBe(property, name) };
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

  /** Whether an object that gets members can be one of the platform. */
  function canTake(target: Node, name: string): boolean {
    const object = getValueSource(target, sourceCode);
    if (/^(?:Array|Class|Object|(?:Arrow)?Function)Expression$/.test(object.type)) return false;
    // Both hold strings, and no element inherits from them.
    if (object.type === "MemberExpression" && /^(?:style|dataset)$/.test(index.keyOf(object) ?? ""))
      return false;
    if (object.type === "CallExpression" && pathOf(object.callee).join(".") === "Object.create")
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

  return memoize((name) => {
    const isHandler = name.startsWith("on");
    return (
      isSpelled(name, isHandler) ||
      isDeclared(name) ||
      isTrapped(isHandler) ||
      supplies().some(
        ({ target, runsSetter, gives }) =>
          !(runsSetter && isHandler) && (!target || canTake(target, name)) && gives(name),
      )
    );
  });
}
