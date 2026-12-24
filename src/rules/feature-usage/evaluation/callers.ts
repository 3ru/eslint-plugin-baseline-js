import type { Class, Node, VariableDeclaration } from "estree";
import { GLOBAL_OBJECT_NAMES, getGlobalPath, isTypeSyntax, unwrap } from "../../../util/ast";
import { isLanguageObject, membersNamed } from "../member-tables";
import { memoize } from "../memoize";
import type { PlatformTypes } from "../platform-types";
import { type Child, type SourceIndex, wrapped } from "../source-index";
import { type Aliases, webMethods } from "./aliases";
import { builtins, namedWrites } from "./builtins";
import { flows } from "./flows";
import { type Call, find, Group } from "./groups";
import { enclosingFunction, type FunctionNode, isAmbient, isFunction } from "./syntax";

/**
 * When code that is not visible can call a function of the file.
 * - `never`: every call is visible, or a built-in function makes it before it returns.
 * - `later`: the file publishes the function or gives it to a Web API. Other code calls it once the
 *   file has run or waits.
 * - `anytime`: code that is not visible has it, or nothing shows where the file puts it.
 */
export type Caller = "never" | "later" | "anytime";

/** Whose code a call runs, if the file does not have it. */
export type Owner = "language" | "web" | "unseen";

/** Where a use passes a value on: to other groups, or out of sight. */
type Destination = Caller | readonly Group[];

/** What stands around an expression that gives its value to nobody. */
const harmless: ReadonlySet<string> = new Set([
  ...["DoWhileStatement", "ExpressionStatement", "ForInStatement", "ForOfStatement"],
  ...["ForStatement", "IfStatement", "SwitchCase", "SwitchStatement", "WhileStatement"],
  ...["AwaitExpression", "BinaryExpression", "ConditionalExpression", "LogicalExpression"],
  ...["SequenceExpression", "UnaryExpression", "UpdateExpression"],
  ...["ArrayPattern", "AssignmentPattern", "BlockStatement", "Program"],
]);

/** The places that define a member or take one out of an object. */
const definitions: ReadonlySet<string> = new Set([
  ...["MethodDefinition", "ObjectPattern", "Property", "PropertyDefinition"],
]);

/** The traps of a proxy that an evaluation runs where the object is used. */
const traps: ReadonlySet<string> = new Set([
  ...["get", "set", "has", "deleteProperty", "ownKeys", "apply", "construct"],
]);

/** The objects whose members other files get. */
const publishing: ReadonlySet<string> = new Set([...GLOBAL_OBJECT_NAMES, "exports", "module"]);

/** The built-in functions that call a function that they get, and give it to nobody. */
const callingBack: ReadonlySet<string> = new Set([
  ...[...flows].flatMap(([name, { passes }]) => (passes ? [name] : [])),
  ...["from", "fromAsync", "groupBy", "parse", "replace", "replaceAll", "stringify"],
  ...["then", "catch", "finally", "queueMicrotask", "Promise"],
]);

/** Follows the functions of the file to the places where code that is not visible gets them. */
export class Callers {
  private readonly known = new Map<Group, { readonly size: number; readonly caller: Caller }>();
  private readonly active = new Set<Group>();

  constructor(
    private readonly aliases: Aliases,
    private readonly index: SourceIndex,
    private readonly types: PlatformTypes,
  ) {}

  /** When code that is not visible can call a function, or make an object of a class. */
  of(node: FunctionNode | Class): Caller {
    const { parent } = wrapped(node as Child);
    const isArgument = /^(?:Call|New)Expression$/.test(parent.type) && isFunction(node);
    if (isArgument && this.isCalledBack(parent as Child & Call, node)) return "never";
    return this.ofGroup(this.aliases.at(node));
  }

  /** When code that is not visible can ask for a value of what a generator function makes. */
  ofGenerators(node: FunctionNode): Caller {
    return this.ofGroup(this.aliases.generatorsOf(node));
  }

  /** Whether a call puts a function under a name that only a run can tell. */
  private hidesKey(call: Call, operation: string): boolean {
    const key = call.arguments[namedWrites.get(operation) ?? -1];
    return key !== undefined && this.aliases.valueAt(key).strings.size === 0;
  }

  /** Whether a built-in function puts what a function returns into a list that nothing follows. */
  private isCollected(owner: FunctionNode & Child): boolean {
    const { parent } = wrapped(owner);
    if (parent.type !== "CallExpression" || !this.isCalledBack(parent, owner)) return false;
    return /^(?:map|flatMap|reduce|reduceRight)$/.test(
      this.index.keyOf(unwrap(parent.callee)) ?? "",
    );
  }

  /** Whether a built-in function gets a function only to call it. */
  private isCalledBack(call: Child & Call, argument: Node): boolean {
    const callee = unwrap(call.callee);
    if (!isFunction(unwrap(argument)) || callee === unwrap(argument)) return false;
    const name = callee.type === "Identifier" ? callee.name : this.index.keyOf(callee);
    const isBuiltin = this.aliases.operationOf(call) !== undefined;
    return name !== null && callingBack.has(name) && (isBuiltin || this.ownerOf(call) !== "unseen");
  }

  /** Whose code a call runs, if the file does not have it. */
  readonly ownerOf = memoize((call: Call): Owner => {
    const { index, types } = this;
    const callee = unwrap(call.callee);
    const isPlatform =
      call.type === "NewExpression" ? this.isPlatformClass(callee) : this.isPlatform(callee);
    if (!isPlatform) return "unseen";
    const names = getGlobalPath(callee, index.sourceCode)?.names;
    const receiver = callee.type === "MemberExpression" ? types.typeAt(callee.object) : undefined;
    const owners = [
      ...types.branches(receiver).flatMap((branch) => types.interfacesOf(branch)),
      ...(names ?? []),
    ];
    return owners.some((name) => isLanguageObject(name)) ? "language" : "web";
  });

  /** Whether the platform has a function. Without a type, only the name of a global tells. */
  isPlatform(node: Node): boolean {
    const type = this.types.typeAt(node);
    if (type) return this.types.isPlatformFunction(type);
    const names = getGlobalPath(node, this.index.sourceCode)?.names ?? [];
    return builtins.has(names.join(".")) || (names.length === 1 && isPlatformName(names[0]));
  }

  /** Whether some code may run code that is not visible. */
  leavesFile(code: Node): boolean {
    return this.reaches(code, "leaving", () => false);
  }

  /** Whether some code may fire an event. Making an object of the platform fires none. */
  mayFire(code: Node): boolean {
    return this.reaches(
      code,
      "firing",
      (call) => call.type === "CallExpression" && this.ownerOf(call) === "web",
    );
  }

  private readonly reached = {
    firing: new Map<Node, boolean>(),
    leaving: new Map<Node, boolean>(),
  };

  /** Whether some code has a call that ends a search, or one that is not visible. */
  private reaches(
    code: Node,
    search: keyof Callers["reached"],
    isEnd: (call: Call) => boolean,
  ): boolean {
    const found = this.reached[search];
    const known = found.get(code);
    if (known !== undefined) return known;
    found.set(code, false);
    const isFound = this.callsIn(code).some((call) => {
      if (isEnd(call)) return true;
      if (this.ownerOf(call) !== "unseen") return false;
      const target = this.index.definitionOf(call.callee);
      return !target || this.reaches(target, search, isEnd);
    });
    found.set(code, isFound);
    return isFound;
  }

  /** The calls that run with some code. A function runs with it that a call gets. */
  private callsIn(code: Node): readonly Call[] {
    const [start, end] = code.range ?? [0, 0];
    const runsWith = (node: Child): boolean => {
      const owner = enclosingFunction(node);
      const [from, to] = owner?.range ?? [0, 0];
      if (!owner || owner === code || from < start || to > end) return true;
      return /^(?:Call|New)Expression$/.test(wrapped(owner).parent.type) && runsWith(owner);
    };
    return this.index
      .nodesWithin(code, "(")
      .filter(
        (node): node is Child & Call =>
          /^(?:Call|New)Expression$/.test(node.type) && runsWith(node),
      );
  }

  private ofGroup(group: Group): Caller {
    const root = find(group);
    const size = root.uses.size;
    const known = this.known.get(root);
    if (known?.size === size) return known.caller;
    if (root.isCrowded) return "anytime";
    if (this.active.has(root)) return "never";
    this.active.add(root);
    const isOutermost = this.active.size === 1;
    const caller = this.follow(root);
    this.active.delete(root);
    // Inside a cycle the answer depends on where the search began.
    if (isOutermost || caller === "anytime") this.known.set(find(root), { size, caller });
    return caller;
  }

  private follow(group: Group): Caller {
    const { classes, copies, functions, uses } = group;
    if ([...classes].some((node) => this.isDecorated(node))) return "anytime";
    const isPublished = [...functions, ...classes].some((node) => this.isPublished(node as Child));
    const isList = [...uses].some((use) => unwrap(use).type === "ArrayExpression");
    let latest: Caller = isPublished ? "later" : "never";
    for (const place of [...copies, ...uses]) {
      const destination = place instanceof Group ? [place] : this.destinationOf(place, isList);
      const callers =
        typeof destination === "string"
          ? [destination]
          : destination.map((next) => this.ofGroup(this.aliases.settle(next)));
      for (const caller of callers) {
        if (caller === "anytime") return caller;
        if (caller === "later") latest = caller;
      }
    }
    return latest;
  }

  private destinationOf(use: Child, isList: boolean): Destination {
    const { aliases } = this;
    const { parent } = use;
    if (definitions.has(use.type) || isTypeSyntax(parent)) return "never";
    if (isExport(parent)) return "later";
    switch (parent.type) {
      case "VariableDeclarator":
        // The end of a block disposes of an object, on every way out.
        if (/using/.test((parent.parent as VariableDeclaration).kind)) return "anytime";
        return this.isPublished(parent.parent) ? "later" : "never";
      case "CallExpression":
      case "NewExpression":
        return parent.callee === use ? "never" : this.throughCall(parent as Child & Call, use);
      case "SpreadElement":
        return parent.parent.type === "CallExpression" || parent.parent.type === "NewExpression"
          ? this.throughCall(parent.parent as Child & Call, use)
          : [aliases.at(parent.parent)];
      case "Property":
        if (parent.parent.type === "ObjectPattern" || parent.key === use) return "never";
        return this.isUnknownTrap(parent) ? "anytime" : [aliases.at(parent.parent)];
      case "ArrayExpression":
        return [aliases.at(parent)];
      case "PropertyDefinition":
      case "MethodDefinition": {
        if (parent.key === use) return "never";
        const { parent: body } = parent;
        const owner = body.parent as Class & Child;
        if (this.isDecorated(parent)) return "anytime";
        if (parent.static) return [aliases.at(owner)];
        return this.isDriven(owner) ? "anytime" : [aliases.at(body), aliases.at(owner)];
      }
      case "ClassDeclaration":
      case "ClassExpression":
        return [aliases.at(parent), aliases.at(parent.body)];
      case "AssignmentExpression":
        return parent.right === use ? this.throughAssignment(parent.left as Node) : "never";
      case "ReturnStatement":
      case "ArrowFunctionExpression": {
        const owner = enclosingFunction(use);
        if (!owner) return "never";
        return this.isCollected(owner) ? "anytime" : [aliases.at(owner)];
      }
      case "YieldExpression": {
        const owner = enclosingFunction(use);
        return owner ? [aliases.generatorsOf(owner)] : "never";
      }
      case "MemberExpression":
        return parent.object === use ? this.throughMember(parent, isList) : "never";
      case "TaggedTemplateExpression":
        return "never";
      case "TemplateLiteral":
        return parent.parent.type === "TaggedTemplateExpression" ? "anytime" : "never";
      default:
        return harmless.has(parent.type) ? "never" : "anytime";
    }
  }

  /** A member that has a name is a use of that member. A method of a list can give an element. */
  private throughMember(member: Child, isList: boolean): Destination {
    if (this.index.keyOf(member) === null) return "anytime";
    const { parent } = wrapped(member);
    const isCall = parent.type === "CallExpression" && unwrap(parent.callee) === member;
    if (!isCall || !isList) return "never";
    return this.aliases.operationOf(parent) === undefined ? "anytime" : "never";
  }

  /** Whether a function is a trap of a proxy that no operation of the evaluator runs. */
  private isUnknownTrap(property: Child): boolean {
    const { parent } = wrapped(property.parent);
    if (parent.type !== "NewExpression" || this.aliases.operationOf(parent) !== "Proxy")
      return false;
    return !traps.has(this.index.keyOf(property) ?? "");
  }

  /** Whether other files get what a statement declares: an export, or a global of a script. */
  private isPublished(declaration: Child | null): boolean {
    if (!declaration?.parent) return false;
    const { scopeManager } = this.index.sourceCode;
    return (
      isExport(declaration.parent) ||
      scopeManager
        .getDeclaredVariables(declaration)
        .some(({ scope }) => scope.type === "global" && declaration.parent.type === "Program")
    );
  }

  /** Whether a decorator that is not visible gets a class or a member of one. */
  private isDecorated(node: Node): boolean {
    const { decorators = [] } = node as { decorators?: readonly { expression: Node }[] };
    return decorators.some(({ expression }) => {
      const value = unwrap(expression);
      return !this.index.definitionOf(value.type === "CallExpression" ? value.callee : value);
    });
  }

  /** Whether a class extends one that is not visible, whose code can call every method. */
  private isDriven(node: Class, below: readonly Class[] = []): boolean {
    const { superClass } = node;
    if (isAmbient(node)) return true;
    if (!superClass || this.isPlatformClass(superClass)) return false;
    const { classes, functions } = this.aliases.valueAt(superClass);
    const parents = [...classes].filter((parent) => parent !== node && !below.includes(parent));
    if (!parents.length) return !functions.size;
    return parents.every((parent) => this.isDriven(parent, [...below, node]));
  }

  private isPlatformClass(callee: Node): boolean {
    const type = this.types.typeAt(callee);
    if (type) return this.types.isPlatformFunction(type);
    return getGlobalPath(callee, this.index.sourceCode)?.names.length === 1;
  }

  private throughAssignment(target: Node): Destination {
    const node = unwrap(target);
    if (node.type === "Identifier") {
      const variable = this.index.variableOf(node);
      return variable?.defs.some(({ parent }) => !this.isPublished(parent as Child))
        ? "never"
        : "later";
    }
    if (node.type !== "MemberExpression") return "never";
    const object = this.aliases.valueAt(node.object);
    if (object.isMade) return [object];
    return this.isPlatformObject(node.object) ? "later" : "anytime";
  }

  /** Whether an object belongs to the platform, or has what a module or a script publishes. */
  private isPlatformObject(node: Node): boolean {
    const { index, types } = this;
    const branches = types.branches(types.typeAt(node));
    if (branches.length && branches.every((type) => types.interfacesOf(type).length)) return true;
    const names = getGlobalPath(node, index.sourceCode)?.names;
    return names?.length === 1 && (publishing.has(names[0]) || isPlatformName(names[0]));
  }

  private throughCall(call: Child & Call, argument: Node): Destination {
    const { aliases } = this;
    const owner = this.ownerOf(call);
    const operation = aliases.operationOf(call);
    // The evaluator knows the operations of the DOM by the type of their object.
    const isRun =
      operation !== undefined &&
      (owner !== "unseen" || !webMethods.has(operation)) &&
      !this.hidesKey(call, operation);
    if (isRun && operation !== "addEventListener") return "never";
    if (owner === "web") return "later";
    if (owner === "language") return this.isCalledBack(call, argument) ? "never" : "anytime";
    const { classes, functions } = aliases.calleesOf(call);
    return functions.size || classes.size ? "never" : "anytime";
  }
}

/** Whether the platform has a global with a name. */
function isPlatformName(name: string): boolean {
  return isLanguageObject(name) || (membersNamed(name)?.has("Window") ?? false);
}

function isExport({ type }: Node): boolean {
  return /^(?:TS)?Export/.test(type);
}
