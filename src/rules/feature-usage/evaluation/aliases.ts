import type { Scope } from "eslint";
import type { Class, ForInStatement, ForOfStatement, MemberExpression, Node } from "estree";
import { getGlobalPath, getStaticPropertyName, isTypeSyntax, unwrap } from "../../../util/ast";
import { canNameMember } from "../member-keys";
import { entryOf, memoize } from "../memoize";
import type { PlatformTypes } from "../platform-types";
import { type Child, contains, isTarget, type SourceIndex, wrapped } from "../source-index";
import { builtinMethods, builtins, namedWrites, openWrites, typedWriteName } from "./builtins";
import { type Flow, flows } from "./flows";
import { addAll, type Call, find, Group, Groups, isBusy, type Send } from "./groups";
import { maxNames, maxUses } from "./limits";
import { isHandler } from "./listeners";
import {
  constructorOf,
  definitionOf,
  enclosingFunction,
  type FunctionNode,
  homeOf,
  isAmbient,
  isClass,
  isFunction,
  isStep,
  parametersOf,
} from "./syntax";
import { webBuiltins } from "./web-builtins";

/**
 * Finds the group of an expression on demand. Order, paths, and the object that a property belongs
 * to do not matter, so two expressions in different groups never share an object. Only the places
 * that a value flows through are visited, each of them once. The method is unification-based
 * points-to analysis (Steensgaard, POPL 1996) with one location for each property name.
 */
export class Aliases extends Groups {
  /** Assignments, functions and calls whose values are joined already. */
  private readonly joined = new Set<Node>();
  private isListing?: boolean;
  /** The instances of the custom elements that the file defines. */
  private defined?: Group;
  /** The names that computed keys have so far. */
  private readonly namedSites = new Map<Child, Set<string>>();
  /** Where the file names the prototype of each of its classes and functions. */
  private prototypeSites?: Map<Node, Child[]>;

  constructor(
    private readonly index: SourceIndex,
    private readonly types: PlatformTypes,
  ) {
    super();
  }

  /** The group of an expression, with every place that its value reaches. */
  groupAt(expression: Node): Group {
    const group = this.valueOf(expression);
    this.follow(wrapped(expression as Child), group);
    return this.settle(group);
  }

  /** The functions and classes of the file that a call can run. */
  calleesOf(call: Call): Group {
    return this.settle(this.calleeOf(call));
  }

  /** The generator objects that the calls of a function make. */
  generatorsOf(node: FunctionNode): Group {
    return this.settle(this.partOf(this.at(node), "result"));
  }

  /** Whether an object, or one that has it, goes to a place that nothing here follows. */
  isLeft(start: Group, seen = new Seen()): boolean {
    const group = this.settle(start);
    if (!seen.isNew("left", group)) return false;
    return group.isLeft || [...group.owners].some((owner) => this.isLeft(owner, seen));
  }

  /** Whether an object comes from code that nothing here follows, which can have it twice. */
  isForeign(start: Group, seen = new Seen()): boolean {
    const group = this.settle(start);
    if (!seen.isNew("foreign", group)) return false;
    if (group.isCrowded || group.isForeign) return true;
    if ([...group.receivers].some((node) => this.isReachable(this.at(node), seen))) return true;
    const owners = new Set([...find(group).owners].map(find));
    return [...find(group).givers].some(
      (giver) => !owners.has(find(giver)) || this.isGivenAway(giver) || this.isForeign(giver, seen),
    );
  }

  /** Whether code that nothing here follows can have the objects too. */
  isShared(start: Group, seen = new Seen()): boolean {
    const group = this.settle(start);
    if (!seen.isNew("shared", group)) return false;
    if (group.isCrowded || group.isLeft || group.isExported || group.isKept) return true;
    if (this.isGivenAway(group) || this.isForeign(group, seen)) return true;
    const { owners, returners } = find(group);
    return (
      [...owners].some((owner) => find(owner).isIndexed || this.isShared(owner, seen)) ||
      [...returners].some((returner) => this.isReachable(returner, seen))
    );
  }

  /** Whether code that nothing here follows can call a function. */
  private isReachable(start: Group, seen: Seen): boolean {
    const { calls, handed } = this.settle(start);
    return !calls.size || handed.size > 0 || this.isShared(start, seen);
  }

  /** Whether some call gets the objects that can keep them, or what they have. */
  private isGivenAway(group: Group): boolean {
    return [...find(group).handed].some((call) => this.mayKeep(call as Call, group));
  }

  /** What an expression can hold, wherever else the value goes. */
  valueAt(expression: Node): Group {
    return this.settle(this.valueOf(expression));
  }

  /**
   * The objects on which a statement changes a member of the name, apart from the statements that
   * only give the member a function of the file or a constant.
   */
  readonly changedAt = memoize((name: string): readonly Child[] =>
    this.index.changesOf(name).flatMap((site) => {
      if (site.type === "MemberExpression") return isInstalled(site) ? [] : [site.object as Child];
      if (site.type === "Property") {
        const { parent } = wrapped(site.parent);
        return this.changedBy(parent, 0);
      }
      if (site.type !== "Literal" && site.type !== "TemplateElement") return [];
      const text = wrapped(site.type === "Literal" ? site : site.parent);
      return [
        ...this.changedBy(text.parent, text),
        ...[...this.at(unwrap(text)).keyUses].flatMap((use) =>
          use.type === "MemberExpression" && isTarget(use) && !isInstalled(use)
            ? [use.object as Child]
            : [],
        ),
      ];
    }),
  );

  /** What a call changes, if it changes the member that an argument names. */
  private changedBy(call: Child, key: Child | 0): readonly Child[] {
    if (call.type !== "CallExpression") return [];
    const operation = this.operationOf(call);
    const position = namedWrites.get(operation ?? "");
    const isNamed =
      key === 0
        ? openWrites.has(operation ?? "") || operation === "Object.assign"
        : position !== undefined && call.arguments[position] === key;
    return isNamed && call.arguments[0] ? [call.arguments[0] as Child] : [];
  }

  /** The prototypes that the file names, whatever they belong to. */
  prototypes(): Group {
    this.merge(this.groupOf("prototype"), this.groupOf("__proto__"));
    this.at("getPrototypeOf");
    return this.at("prototype");
  }

  globalObject(): Group {
    for (const name of ["window", "self"])
      this.merge(this.groupOf("globalThis"), this.groupOf(name));
    return this.at("globalThis");
  }

  /** Whether the value of a call comes from a function of the file or a known operation. */
  isFollowed(call: Node): boolean {
    const node = call as Call;
    return this.mayBeInFile(node.callee) || this.operationOf(node) !== undefined;
  }

  /** Whether code outside the file calls a function, because it is exported or nothing else can. */
  isEntry(node: FunctionNode): boolean {
    const { parent } = node as Child;
    if (isExport(parent)) return true;
    const group = this.at(node);
    return !group.calls.size && !group.isPassed;
  }

  private isNew(node: Node): boolean {
    if (this.joined.has(node)) return false;
    this.joined.add(node);
    return true;
  }

  // Values

  private valueOf(expression: Node): Group {
    const node = unwrap(expression) as Child;
    switch (node.type) {
      case "Identifier":
        if (node.name === "undefined") return new Group();
        return this.groupOf(this.index.variableOf(node) ?? node.name);
      case "MemberExpression": {
        const key = this.index.keyOf(node);
        if (key === null) return this.anyMemberOf(node);
        if (isIndex(key)) return this.elementOf(this.valueOf(node.object));
        const maker = key === "prototype" && this.makerOf(unwrap(node.object));
        return this.groupOf(maker || key);
      }
      case "ThisExpression": {
        const home = homeOf(node);
        return home ? this.groupOf(home) : unfollowed();
      }
      case "AwaitExpression":
      case "SpreadElement":
        return this.valueOf(node.argument);
      // A chain of these is as long as the code, so each link waits for its turn to be explored.
      case "ConditionalExpression":
      case "LogicalExpression":
      case "AssignmentExpression":
      case "SequenceExpression":
      case "Literal":
      case "TemplateLiteral":
      case "BinaryExpression":
      case "ObjectExpression":
      case "ArrayExpression":
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "ClassDeclaration":
      case "ClassExpression":
      case "NewExpression":
      case "CallExpression":
      case "ObjectPattern":
      case "RestElement":
        return this.groupOf(node);
      case "UnaryExpression":
      case "UpdateExpression":
        return new Group();
      default:
        return unfollowed();
    }
  }

  /** What stands for the instances of a class or a function of the file, and their prototype. */
  private makerOf(node: Node): Node | undefined {
    const variable = node.type === "Identifier" ? this.index.variableOf(node) : undefined;
    const definition = variable && definitionOf(variable);
    if (definition?.type === "ClassName") return definition.node.body;
    if (definition?.type === "FunctionName") return definition.node.body ?? undefined;
  }

  /** A member whose name only a run can tell. It can be any one that the file gives the object. */
  private anyMemberOf({ object, property }: MemberExpression): Group {
    const group = this.valueOf(object);
    const member = this.elementOf(group);
    find(group).isIndexed = true;
    // The name can be one that the file does not give the object.
    find(member).isForeign = true;
    this.need(member, this.valueOf(property));
    this.revisit(group);
    return member;
  }

  private elementOf(array: Group): Group {
    return this.partOf(array, "element");
  }

  /** Gives a value to a binding pattern or to the target of an assignment. */
  private assign(target: Node, value: Group): void {
    const node = unwrap(target);
    switch (node.type) {
      case "Identifier":
      case "MemberExpression":
        this.merge(value, this.valueOf(node));
        break;
      case "AssignmentPattern":
        this.merge(value, this.valueOf(node.right));
        this.assign(node.left, value);
        break;
      case "RestElement":
        this.assign(node.argument, value);
        break;
      case "ArrayPattern":
        for (const element of node.elements)
          if (element)
            this.assign(element, element.type === "RestElement" ? value : this.elementOf(value));
        break;
      case "ObjectPattern":
        this.merge(value, this.groupOf(node));
        for (const property of node.properties) {
          if (property.type === "RestElement") {
            const rest = this.groupOf(property);
            this.copy(value, rest);
            this.assign(property, rest);
          } else {
            const key = this.index.keyOf(property);
            this.assign(property.value, key === null ? this.elementOf(value) : this.groupOf(key));
          }
        }
        break;
      default:
        if ("parameter" in node) this.assign(node.parameter as Node, value);
    }
  }

  private copy(source: Group, target: Group): void {
    find(source).copies.add(target);
    find(target).sources.add(source);
    find(target).isMade = true;
    find(target).isDerived = true;
    this.need(target, source);
  }

  /** Joins the two sides of the assignment, the declaration or the loop around a node. */
  private joinWrite(node: Child): void {
    let write = node;
    while (!writes.has(write.type)) {
      write = write.parent;
      // A call gives a parameter its value, and an exception the one of a `catch`.
      if (!write || isFunction(write) || (isStep(write) && !writes.has(write.type))) return;
    }
    if (!this.isNew(write)) return;
    if (write.type === "AssignmentExpression")
      this.assign(write.left as Node, this.valueOf(write.right));
    else if (write.type === "ForInStatement") {
      const names = this.valueOf(write.right);
      // The names of the members are the strings that the loop gives.
      find(names).isListed = true;
      this.assign(targetOf(write), names);
      this.revisit(names);
    } else if (write.type === "ForOfStatement")
      this.assign(targetOf(write), this.elementOf(this.valueOf(write.right)));
    else if (write.type === "VariableDeclarator") {
      if (write.init) this.assign(write.id, this.valueOf(write.init));
      else if (/^For(?:Of|In)/.test(write.parent.parent.type)) this.joinWrite(write.parent.parent);
    }
  }

  // Functions and calls

  private joinFunction(node: FunctionNode): void {
    if (!this.isNew(node)) return;
    const group = this.groupOf(node);
    parametersOf(node).forEach((parameter, index) => {
      const given = this.partOf(group, index);
      if (parameter.type !== "RestElement") {
        this.assign(parameter, given);
        return;
      }
      const rest = this.groupOf(parameter);
      this.merge(this.elementOf(rest), given);
      this.assign(parameter, rest);
    });
    // A method that never uses `this` says nothing about the objects that have it.
    const home = node.type === "ArrowFunctionExpression" ? undefined : homeOf(node.body as Child);
    if (home && (home === node.body || this.usesSelf(node)))
      this.merge(this.partOf(group, "self"), this.groupOf(home));
    if (node.type !== "ArrowFunctionExpression") this.joinArguments(node, group);
    if (!node.body) return;
    const given = this.givenBy(node);
    if (node.body.type !== "BlockStatement") this.merge(given, this.valueOf(node.body));
    else
      for (const statement of this.index.nodesOwnedBy(node, "return"))
        if (statement.type === "ReturnStatement" && statement.argument)
          this.merge(given, this.valueOf(statement.argument));
    if (!node.generator) return;
    for (const site of this.index.nodesOwnedBy(node, "yield"))
      if (site.type === "YieldExpression" && site.argument) {
        const value = this.valueOf(site.argument);
        this.merge(given, site.delegate ? this.elementOf(value) : value);
      }
  }

  /** Every argument is an element of `arguments`. */
  private joinArguments(node: FunctionNode, group: Group): void {
    if (!this.index.countTokens(node.range, "arguments")) return;
    const element = this.elementOf(this.groupOf("arguments"));
    find(element).receivers.add(node);
    // The last parameter stands for the arguments after it, and for all of them if there is none.
    const { length } = parametersOf(node);
    for (const index of length ? Array(length).keys() : [-1])
      this.merge(element, this.partOf(group, index));
  }

  /**
   * What a function gives its callers. A generator function gives an object whose elements, and the
   * `value` of its results, are what the body yields.
   */
  private givenBy(node: FunctionNode): Group {
    const result = this.partOf(this.groupOf(node), "result");
    if (!node.generator) return result;
    const element = this.elementOf(result);
    if (this.index.sitesOf("next").length) this.merge(element, this.groupOf("value"));
    return find(element);
  }

  private joinCall(call: Call, callee: Group): void {
    const lengths = [...find(callee).functions].map((node) => parametersOf(node).length);
    const last = Math.max(0, ...lengths) - 1;
    let isSpread = false;
    call.arguments.forEach((argument, index) => {
      isSpread ||= argument.type === "SpreadElement";
      const value = this.valueOf(argument);
      const given = argument.type === "SpreadElement" ? this.elementOf(value) : value;
      // A rest parameter takes every argument from its position on.
      for (let at = Math.min(index, last); at <= (isSpread ? last : Math.min(index, last)); at++)
        this.merge(this.partOf(callee, at), given);
    });
    const value = this.groupOf(call);
    if (call.type === "NewExpression") {
      find(value).isMade = true;
      this.merge(value, this.partOf(callee, "self"));
      return;
    }
    this.merge(value, this.partOf(callee, "result"));
    const target = unwrap(call.callee);
    const name = target.type === "MemberExpression" ? this.index.keyOf(target) : null;
    if (target.type !== "MemberExpression" || name === null) return;
    const object = this.valueOf(target.object);
    const send = { callee, object, name };
    for (const group of [callee, object]) {
      find(group).sends.add(send);
      this.revisit(group);
    }
  }

  /** An object runs the method that the file defines if the file makes the object or writes it. */
  private joinReceiver(group: Group, send: Send): void {
    const object = find(send.object);
    if (!object.supplied.has(send.name) && !object.changed.has(send.name)) return;
    if (![...find(send.callee).functions].some(this.usesSelf)) return;
    group.sends.delete(send);
    this.merge(this.partOf(send.callee, "self"), object);
  }

  /** Follows a call that gets one of the values, or whose result is one. */
  private followCall(call: Call): void {
    const operation = this.operationOf(call);
    if (operation && this.isNew(call)) this.joinOperation(call, operation);
    const callee = this.calleeOf(call);
    if (find(callee).calls.has(call) || !this.mayBeInFile(call.callee)) return;
    find(callee).calls.add(call);
    find(callee).unjoinedCalls.push(call);
    for (const value of [call, ...call.arguments]) this.need(this.valueOf(value), callee);
    this.revisit(callee);
  }

  private calleeOf({ callee }: Call): Group {
    if (callee.type !== "Super") return this.valueOf(callee);
    const parent = this.classAround(callee)?.superClass;
    return parent ? this.valueOf(parent) : unfollowed();
  }

  private classAround(node: Node): Class | undefined {
    const [start] = node.range ?? [0];
    let owner: Class | undefined;
    for (const candidate of this.index.classes()) if (contains(candidate, start)) owner = candidate;
    return owner;
  }

  /**
   * Whether a call surely runs a function or a class of the file. The parameters then show what
   * happens to each argument.
   */
  private readonly isInFile = memoize((callee: Node): boolean => {
    const node = unwrap(callee);
    if (node.type === "Super") {
      const owner = this.classAround(node);
      return !!owner?.superClass && this.isInFile(owner.superClass);
    }
    const variable = node.type === "Identifier" ? this.index.variableOf(node) : undefined;
    if (variable && (variable.defs.length !== 1 || this.index.changesTo(variable).length))
      return false;
    const [definition] = variable?.defs ?? [];
    const value =
      definition?.type === "Variable" ? definition.node.init : (definition?.node ?? node);
    const made = value && unwrap(value as Node);
    if (!made || isAmbient(made)) return false;
    if (isClass(made)) return !made.superClass || this.isInFile(made.superClass);
    return isFunction(made) && !!made.body && !this.index.countTokens(made.range, "arguments");
  });

  /** Whether a call gives what a collection has, so that the collection tells where it is from. */
  private isItem(call: Call): boolean {
    return (
      unwrap(call.callee).type === "MemberExpression" &&
      flows.get(this.operationOf(call) ?? "")?.gives !== undefined
    );
  }

  /** Whether the file defines something that the expression may name. */
  private mayBeInFile(callee: Node): boolean {
    const node = unwrap(callee);
    const variable = node.type === "Identifier" ? this.index.variableOf(node) : undefined;
    if (variable) return variable.defs.some(({ type }) => type !== "ImportBinding");
    const key = node.type === "Identifier" ? node.name : this.index.keyOf(node);
    return key === null || this.index.hasChange(key);
  }

  /** The name of the built-in operation that a call runs, if its effect is known. */
  operationOf(call: Call): string | undefined {
    const callee = unwrap(call.callee);
    const key = callee.type === "MemberExpression" ? this.index.keyOf(callee) : null;
    const path = key === null || staticOperations.has(key) ? this.operationAt(callee) : undefined;
    const isMethod = key !== null && builtinMethods.has(key);
    if (!isMethod || (path !== undefined && !webBuiltins[path])) return path;
    return webMethods.has(key) && !this.hasWebOperations() ? undefined : key;
  }

  /** Whether a call can keep an object that it gets, so that another expression gives it later. */
  private mayKeep(call: Call, group: Group): boolean {
    const operation = this.operationOf(call);
    // ECMAScript says where each value goes. The parameters of a method of the file show it.
    if (operation !== undefined) return webMethods.has(operation);
    return !this.isOwnMethod(call, group);
  }

  /** Whether a call names a member that the file gives to the objects. */
  isOwnMethod({ callee }: Call, group: Group): boolean {
    const member = unwrap(callee);
    const name = member.type === "MemberExpression" ? this.index.keyOf(member) : null;
    const { changed, supplied } = find(group);
    return name !== null && (supplied.has(name) || changed.has(name));
  }

  private operationAt(node: Node): string | undefined {
    const path = getGlobalPath(node, this.index.sourceCode)?.names.join(".");
    return path !== undefined && builtins.has(path) ? path : undefined;
  }

  /** The effects of the web operations show only if the file defines an element or an event. */
  private hasWebOperations(): boolean {
    return ["define", "dispatchEvent", "click"].some((name) => this.index.sitesOf(name).length > 0);
  }

  /** An operation can pass each value on to every other one, and to the functions that it gets. */
  private joinOperation(call: Call, operation: string): void {
    const callee = unwrap(call.callee);
    const flow = flows.get(operation);
    if (callee.type === "MemberExpression" && flow) {
      this.joinCollection(call, this.valueOf(callee.object), flow);
      return;
    }
    const [first = call, ...others] = call.arguments;
    const result = this.groupOf(call);
    const value = listing.has(operation) ? this.elementOf(result) : result;
    if (operation.endsWith(".getPrototypeOf")) {
      this.merge(value, this.groupOf("prototype"));
      this.needOwner(value, unwrap(first));
      return;
    }
    // The arguments of an operation have other positions if a spread or `call` passes them.
    let isMoved = call.arguments.some(({ type }) => type === "SpreadElement");
    if (callee.type === "MemberExpression" && passing.has(operation)) {
      this.joinPassedOn(call, operation, this.valueOf(callee.object));
      isMoved ||= this.operationAt(unwrap(callee.object)) !== undefined;
    }
    if (operation === "createElement") {
      if (isPlainName(call)) return;
      this.joinDefinitions(value);
    }
    if (operation === "Object.create") {
      this.copy(this.valueOf(first), value);
      return;
    }
    const key = namedWrites.get(operation);
    if (key !== undefined && call.arguments.length > key + 1) this.joinNamed(call, key, operation);
    for (const [index, argument] of call.arguments.entries()) {
      const given = this.valueOf(argument);
      find(given).isPassed = true;
      if (index === key) this.changeUnder(this.valueOf(first), argument);
      else this.merge(value, given);
      for (const role of ["element", "self", "result", 0, 1, 2] as const)
        this.merge(value, this.partOf(given, role));
      if (argument.type === "ObjectExpression")
        for (const property of argument.properties)
          if (property.type === "Property" && isFunction(property.value))
            this.merge(value, this.partOf(this.valueOf(property.value), "self"));
    }
    this.merge(value, this.elementOf(value));
    if (callee.type === "MemberExpression" && builtinMethods.has(operation))
      this.merge(value, this.valueOf(callee.object));
    if (value !== result || operation === "Object.fromEntries") find(value).isListed = true;
    if (operation.endsWith("Attribute")) this.need(value, this.groupOf("observedAttributes"));
    // A signal among the options lets `abort` remove the listener.
    if (operation === "addEventListener" && others.length > 1)
      this.need(value, this.groupOf("abort"));
    if (operation === "Object.assign")
      for (const source of others) this.changeFrom(source, find(value));
    if (openWrites.has(operation) || others.length > maxArguments || isMoved)
      find(value).isOpen = true;
  }

  /** Joins the items of a collection with what a method puts in, passes on and gives. */
  private joinCollection(
    call: Call,
    collection: Group,
    { stores, passes = [], gives }: Flow,
  ): void {
    const items = this.elementOf(collection);
    const result = this.groupOf(call);
    const [callback, ...others] = call.arguments.map((argument) =>
      argument.type === "SpreadElement"
        ? this.elementOf(this.valueOf(argument.argument))
        : this.valueOf(argument),
    );
    if (stores)
      for (const given of [callback, ...others]) {
        if (!given) continue;
        this.merge(items, given);
        this.merge(items, this.elementOf(given));
      }
    else if (callback) {
      for (const role of passes) this.merge(items, this.partOf(callback, role));
      if (passes[0] === 0)
        for (const receiver of others) this.merge(this.partOf(callback, "self"), receiver);
      if (gives === "results") this.merge(this.elementOf(result), this.partOf(callback, "result"));
      // `reduce` passes the result on from one call to the next.
      if (passes[0] === 1)
        for (const given of [this.partOf(callback, 0), this.partOf(callback, "result"), ...others])
          this.merge(result, given);
    }
    if (gives === "text") find(result).isComputed = true;
    else if (gives === "item") this.merge(result, items);
    else if (gives === "items") this.merge(this.elementOf(result), items);
    else if (gives === "itself") this.merge(result, collection);
  }

  /** Gives the member that an argument names the value of the next argument, or of its descriptor. */
  private joinNamed(call: Call, position: number, operation: string): void {
    const key = call.arguments[position];
    const given = call.arguments[position + 1];
    const name =
      key.type === "Literal" ? String(key.value) : typedWriteName(call, this.index, this.types);
    if (name === undefined) return;
    const member = this.groupOf(name);
    if (operation === "Reflect.set") {
      this.merge(member, this.valueOf(given));
      return;
    }
    const fieldOf = (field: string): Group | undefined => {
      if (given.type !== "ObjectExpression") return this.groupOf(field);
      const property = given.properties.find((entry) => this.index.keyOf(entry) === field);
      return property?.type === "Property" ? this.valueOf(property.value) : undefined;
    };
    const [value, get, set] = ["value", "get", "set"].map(fieldOf);
    if (value) this.merge(member, value);
    if (get) this.merge(member, this.partOf(get, "result"));
    if (set) this.merge(member, this.partOf(set, 0));
    for (const accessor of [get, set]) if (accessor) this.need(accessor, member);
  }

  /** `Object.assign` writes the members of a source, which only a literal shows. */
  private changeFrom(source: Node, target: Group): void {
    const properties = source.type === "ObjectExpression" ? source.properties : [source];
    for (const property of properties) {
      const key = property.type === "Property" ? this.index.keyOf(property) : null;
      if (key === null) target.isOpen = true;
      else target.changed.add(key);
    }
    this.revisit(target);
  }

  /** Joins the values that `call`, `apply` or `bind` passes on with the parts of the function. */
  private joinPassedOn(call: Call, operation: string, target: Group): void {
    const value = this.groupOf(call);
    this.need(value, target);
    this.merge(value, operation === "bind" ? target : this.partOf(target, "result"));
    const [self, ...others] = call.arguments;
    if (self) this.merge(this.partOf(target, "self"), this.valueOf(self));
    for (const [index, argument] of others.entries()) {
      const given = this.valueOf(argument);
      this.merge(this.partOf(target, index), operation === "apply" ? this.elementOf(given) : given);
    }
  }

  /** An element that a call makes can be an instance of a class that the file defines for it. */
  private joinDefinitions(element: Group): void {
    if (this.defined) {
      this.merge(element, this.defined);
      return;
    }
    this.defined = element;
    for (const site of this.index.sitesOf("define")) {
      const { parent } = wrapped(site);
      if (parent.type === "CallExpression" && parent.arguments[1])
        this.merge(element, this.partOf(this.valueOf(parent.arguments[1]), "self"));
    }
  }

  /** Notes that a member changes whose name an expression gives. */
  private changeUnder(group: Group, key: Node): void {
    const source = unwrap(key);
    if (
      (source.type === "Identifier" || source.type === "MemberExpression") &&
      canNameMember(source, this.index.sourceCode)
    )
      for (const name of this.types.literalKeys(source)) find(group).changed.add(name);
    const keys = this.valueOf(key);
    find(group).keys.add(keys);
    this.need(group, keys);
  }

  // Places

  protected explore(start: Group): void {
    for (let group = start; group.unexplored.length; group = find(group)) {
      if (isBusy(group)) this.crowd(group);
      if (group.isCrowded) return;
      const place = group.unexplored.pop();
      if (typeof place === "string") this.exploreName(place);
      else if (place && "defs" in place) this.exploreVariable(place);
      else if (place) this.exploreNode(place as Child);
    }
    this.exploreKeys(find(start));
    if (find(start).isListed)
      for (const name of [...find(start).strings]) this.merge(find(start), this.groupOf(name));
    const group = find(start);
    if (group.isIndexed && group.supplied.size <= maxNames)
      for (const name of [...group.supplied]) this.merge(this.elementOf(group), this.groupOf(name));
    for (const node of group.unjoined.splice(0))
      if (isFunction(node)) this.joinFunction(node);
      else this.merge(this.partOf(group, "self"), this.groupOf(node.body));
    const isCallable = group.functions.size + group.classes.size + group.operations.size > 0;
    for (const call of isCallable ? group.unjoinedCalls.splice(0) : []) {
      this.joinCall(call, group);
      for (const operation of group.operations) this.joinOperation(call, operation);
    }
    for (const send of group.sends) this.joinReceiver(group, send);
  }

  private exploreName(name: string): void {
    if (this.index.isCommon(name)) this.crowd(this.groupOf(name));
    else for (const site of this.index.sitesOf(name)) this.exploreSite(site, name);
  }

  private exploreSite(site: Child, name: string): void {
    const group = this.groupOf(name);
    if (site.type === "Literal" || site.type === "TemplateElement") {
      // The name of the member may come from the string.
      const text = site.type === "Literal" ? site : site.parent;
      if (!isDropped(wrapped(text))) this.need(group, this.groupOf(text));
    } else if (site.type === "MemberExpression" || site.type === "Identifier") {
      if (site.type === "Identifier") find(group).isForeign = true;
      else {
        const { givers, owners } = find(group);
        (isTarget(site) ? owners : givers).add(this.valueOf(site.object));
      }
      const isPrototype = name === "prototype" && site.type === "MemberExpression";
      if (isPrototype && this.makerOf(unwrap(site.object))) return;
      if (isPrototype) {
        const owner = unwrap(site.object);
        this.needOwner(group, owner);
        // Whatever class the expression holds, its instances have the prototype.
        if (owner.type !== "Identifier" || this.index.variableOf(owner))
          this.merge(group, this.partOf(this.valueOf(owner), "self"));
      }
      const operation = staticOperations.has(name) ? this.operationAt(site) : undefined;
      if (operation) find(group).operations.add(operation);
      if (isTarget(site)) this.join(site, group);
      else this.follow(wrapped(site), group);
      // The platform calls the handler of an event when the event reaches the object.
      if (site.type === "MemberExpression" && isHandler(name) && this.hasWebOperations())
        this.need(group, this.valueOf(site.object));
    } else if (site.type === "Property" && site.parent.type === "ObjectPattern") {
      find(group).givers.add(this.groupOf(site.parent));
      this.join(site, group);
    } else this.exploreDefinition(site, group);
  }

  /** A string that reaches a computed key names the member there. */
  private exploreKeys(group: Group): void {
    if (group.isListed)
      for (const names of [group.supplied, group.changed]) addAll(group.strings, names);
    for (const site of [...group.keyUses])
      for (const name of [...group.strings]) {
        const known = entryOf(this.namedSites, site, () => new Set<string>());
        if (known.has(name)) continue;
        known.add(name);
        if (site.type === "MemberExpression") this.merge(this.valueOf(site), this.groupOf(name));
        this.exploreSite(site, name);
      }
  }

  /** The prototype of a class or a function of the file is in the group of its instances. */
  private followPrototype(maker: Node, group: Group): void {
    if (!this.prototypeSites) {
      this.prototypeSites = new Map();
      for (const site of this.index.sitesOf("prototype")) {
        const owner = site.type === "MemberExpression" && this.makerOf(unwrap(site.object));
        if (owner) entryOf(this.prototypeSites, owner, (): Child[] => []).push(site);
      }
    }
    for (const site of this.prototypeSites.get(maker) ?? [])
      if (isTarget(site)) this.join(site, group);
      else this.follow(wrapped(site), group);
  }

  /** Whose prototype a member is depends on what its object holds. */
  private needOwner(group: Group, owner: Node): void {
    if (owner.type === "Identifier" && !this.index.variableOf(owner)) return;
    this.need(group, this.valueOf(owner));
    if (owner.type === "MemberExpression") this.need(group, this.valueOf(owner.object));
  }

  private join(target: Child, group: Group): void {
    find(group).uses.add(target);
    this.joinWrite(target);
  }

  /** A property of a literal or a member of a class. */
  private exploreDefinition(site: Child, group: Group): void {
    find(group).uses.add(site);
    find(group).owners.add(this.holderOf(site));
    if (!("value" in site) || !site.value) return;
    const value = this.valueOf(site.value as unknown as Node);
    const kind = "kind" in site ? site.kind : "init";
    if (kind === "get") this.merge(group, this.partOf(value, "result"));
    else if (kind === "set") this.merge(group, this.partOf(value, 0));
    else if (kind !== "constructor") this.merge(group, value);
  }

  /** The object that a property of a literal or a member of a class belongs to. */
  private holderOf(member: Child): Group {
    const isStatic = "static" in member && member.static;
    return this.groupOf(isStatic ? member.parent.parent : member.parent);
  }

  private exploreVariable(variable: Scope.Variable): void {
    const group = this.groupOf(variable);
    for (const definition of variable.defs) {
      const { type, node, name } = definition;
      const statement = exportOf(definition);
      if (statement) this.exportAs(variable.name, statement, group);
      if (type === "Variable") {
        this.joinWrite(name as Child);
        // Another file gives the value, or the end of the block runs a method of the object.
        if (isAmbient(definition.parent)) find(group).isForeign = true;
        if (disposing.has(definition.parent.kind)) find(group).isLeft = true;
      } else if (type === "Parameter") {
        find(group).receivers.add(node);
        this.need(group, this.groupOf(node));
        this.joinFunction(node);
        if (isStored(name as Child)) {
          find(group).uses.add(name as Child);
          this.merge(group, this.groupOf(name.name));
        }
      } else if (type === "FunctionName" || type === "ClassName")
        this.merge(group, this.groupOf(node));
      else find(group).isForeign = true;
    }
    if (variable.references.length > maxUses) this.crowd(group);
    if (group.isCrowded) return;
    for (const reference of variable.references) {
      const identifier = reference.identifier as Child;
      if (reference.isWrite()) this.join(identifier, group);
      if (reference.isRead()) this.follow(wrapped(identifier), group);
    }
  }

  /** Another file can have what the module exports. A namespace gives it as a member. */
  private exportAs(name: string, { parent }: Child, group: Group): void {
    find(group).isExported = true;
    if (parent.type === "Program") return;
    find(group).isLeft = true;
    this.merge(group, this.groupOf(name));
  }

  private exploreNode(node: Child): void {
    const group = this.groupOf(node);
    if (isFunction(node) || isClass(node)) {
      find(group).unjoined.push(node);
      if (isFunction(node)) find(group).functions.add(node);
      else {
        find(group).classes.add(node);
        const initializer = constructorOf(node);
        if (initializer) this.merge(group, this.groupOf(initializer));
        else if (node.superClass) this.merge(group, this.valueOf(node.superClass));
      }
      for (const variable of this.index.namesOf(node)) this.merge(group, this.groupOf(variable));
      if (node.type !== "FunctionDeclaration" && node.type !== "ClassDeclaration")
        this.follow(wrapped(node), group);
      if (isClass(node)) this.followSelf(node, group);
      this.joinDecorators(node);
      return;
    }
    switch (node.type) {
      case "ObjectPattern": {
        const owner = enclosingFunction(node);
        find(group).uses.add(node);
        this.joinWrite(node);
        if (owner?.params.some((parameter) => contains(parameter, startOf(node))))
          this.need(group, this.groupOf(owner));
        return;
      }
      case "ClassBody":
        find(group).isMade = true;
        this.need(group, this.groupOf(node.parent));
        for (const member of node.body) {
          const key = member.type === "StaticBlock" ? null : this.index.keyOf(member);
          if (key !== null) find(group).supplied.add(key);
        }
        this.followSelf(node, group);
        this.followPrototype(node, group);
        this.extend(node.parent as Class, group);
        this.followCreations(node.parent as Class);
        return;
      case "BlockStatement":
        find(group).isForeign = true;
        this.need(group, this.groupOf(node.parent));
        this.followSelf(node, group);
        this.followPrototype(node, group);
        return;
      case "ObjectExpression":
        find(group).isMade = true;
        for (const property of node.properties) {
          if (property.type === "SpreadElement") {
            this.copy(this.valueOf(property.argument), group);
            continue;
          }
          const key = this.index.keyOf(property);
          if (key === null) this.changeUnder(group, property.key);
          else find(group).supplied.add(key);
          if (key === "__proto__") find(group).isDerived = true;
        }
        if (node.properties.some((it) => it.type === "Property" && isFunction(it.value)))
          this.followSelf(node, group);
        break;
      case "ArrayExpression":
        for (const element of node.elements) {
          if (!element) continue;
          const value = this.valueOf(element);
          const isSpread = element.type === "SpreadElement";
          this.merge(this.elementOf(group), isSpread ? this.elementOf(value) : value);
        }
        break;
      case "Literal":
        if (typeof node.value !== "string") return;
        find(group).strings.add(node.value);
        break;
      case "BinaryExpression":
        if (node.operator !== "+") return;
        find(group).isComputed = true;
        break;
      case "TemplateLiteral":
        if (node.expressions.length) find(group).isComputed = true;
        else find(group).strings.add(node.quasis[0].value.cooked ?? "");
        break;
      case "CallExpression":
      case "NewExpression":
        this.followCall(node as Call);
        if (!this.isInFile(node.callee) && !isMaker(node, this.index) && !this.isItem(node as Call))
          find(group).isForeign = true;
        break;
      case "ConditionalExpression":
        this.merge(group, this.valueOf(node.consequent));
        this.merge(group, this.valueOf(node.alternate));
        break;
      case "LogicalExpression":
        this.merge(group, this.valueOf(node.left));
        this.merge(group, this.valueOf(node.right));
        break;
      case "AssignmentExpression":
        this.merge(group, this.valueOf(node.right));
        if (node.operator !== "=") this.merge(group, this.valueOf(node.left as Node));
        break;
      case "SequenceExpression":
        this.merge(group, this.valueOf(node.expressions[node.expressions.length - 1]));
        break;
      default:
        return;
    }
    this.follow(wrapped(node), group);
  }

  /** The platform makes an object of a class that the file defines for the name of an element. */
  private followCreations({ superClass }: Class): void {
    if (!superClass || !this.index.sitesOf("define").length) return;
    for (const site of this.index.sitesOf("createElement")) {
      const { parent } = wrapped(site);
      if (parent.type === "CallExpression" && !isPlainName(parent)) this.followCall(parent);
    }
  }

  /** An instance has what its parent class gives it. */
  private extend({ superClass }: Class, group: Group): void {
    if (!superClass) return;
    const parent = unwrap(superClass);
    const variable = parent.type === "Identifier" ? this.index.variableOf(parent) : undefined;
    const base: Node | undefined = variable?.defs.find(({ type }) => type === "ClassName")?.node;
    if (base && isClass(base)) this.merge(group, this.groupOf(base.body));
    else if (variable) this.need(group, this.groupOf(variable));
  }

  /** Every `this` that stands for the object of a class, a literal or a call. */
  private followSelf(home: Node, group: Group): void {
    if (this.index.countTokens(home.range, "this") > maxUses) this.crowd(group);
    if (find(group).isCrowded) return;
    for (const node of this.index.nodesWithin(home, "this"))
      if (node.type === "ThisExpression" && homeOf(node) === home)
        this.follow(wrapped(node), group);
  }

  /** Follows the value of an expression to where the expression stands. */
  private follow(node: Child, group: Group): void {
    find(group).uses.add(node);
    const { parent } = node;
    switch (parent.type) {
      case "ConditionalExpression":
        if (parent.test !== node) this.merge(group, this.groupOf(parent));
        return;
      case "SequenceExpression":
        if (parent.expressions[parent.expressions.length - 1] === node)
          this.merge(group, this.groupOf(parent));
        return;
      case "LogicalExpression":
        this.merge(group, this.groupOf(parent));
        return;
      case "AssignmentExpression":
        if (parent.right !== node) return;
        this.joinWrite(node);
        this.merge(group, this.groupOf(parent));
        return;
      case "AwaitExpression":
        this.follow(wrapped(parent), group);
        return;
      case "VariableDeclarator":
        // Both names of `const alias = name` are uses that do nothing with the object.
        if (node.type === "Identifier" && parent.id.type === "Identifier") find(group).aliases += 2;
        this.joinWrite(node);
        return;
      case "ForInStatement":
      case "ForOfStatement":
        this.joinWrite(node);
        return;
      case "AssignmentPattern":
        if (parent.right === node) this.assign(parent.left, group);
        return;
      case "Property":
      case "PropertyDefinition":
      case "MethodDefinition":
        this.followIntoMember(parent, node, group);
        return;
      case "ArrayExpression":
        this.merge(group, this.elementOf(this.groupOf(parent)));
        return;
      case "ClassDeclaration":
      case "ClassExpression":
        this.followExtension(parent, group);
        return;
      case "SpreadElement":
        if (parent.parent.type === "ObjectExpression") {
          find(group).copies.add(this.groupOf(parent.parent));
          this.groupOf(parent.parent).sources.add(group);
        } else if (parent.parent.type === "ArrayExpression")
          this.merge(this.elementOf(group), this.elementOf(this.groupOf(parent.parent)));
        else this.followArgument(parent.parent as Call, group);
        return;
      case "ReturnStatement":
      case "YieldExpression": {
        const owner = enclosingFunction(parent);
        const isDelegate = parent.type === "YieldExpression" && parent.delegate;
        if (owner) this.merge(isDelegate ? this.elementOf(group) : group, this.givenBy(owner));
        return;
      }
      case "ArrowFunctionExpression":
        if (parent.body === node) this.merge(group, this.partOf(this.groupOf(parent), "result"));
        return;
      case "MemberExpression":
        if (parent.object === node) this.followMember(parent as MemberExpression & Child, group);
        else this.useAsKey(parent, group);
        return;
      case "CallExpression":
      case "NewExpression":
        if (parent.callee === node) this.followCall(parent as Call);
        else this.followArgument(parent as Call, group);
        return;
      case "ExportDefaultDeclaration":
      case "ExportSpecifier":
        find(group).isExported = true;
        return;
      case "BinaryExpression":
      case "TaggedTemplateExpression":
        return;
      case "TemplateLiteral":
        find(group).isLeft ||= parent.parent.type === "TaggedTemplateExpression";
        return;
      case "ExpressionStatement":
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
      case "SwitchStatement":
      case "SwitchCase":
      case "UnaryExpression":
      case "UpdateExpression":
      case "ImportExpression":
        return;
      default:
        if (isDecorator(parent)) this.followDecorator(parent.parent, group);
        else if (!isInType(parent)) find(group).isLeft = true;
    }
  }

  /** Follows a value that a call passes. Code that is not visible can get it. */
  private followArgument(call: Call, group: Group): void {
    if (!this.isInFile(call.callee)) find(group).handed.add(call);
    this.followCall(call);
  }

  /** Whether the file reads members of an object at places that do not show their names. */
  private hasListing(): boolean {
    this.isListing ??= ["values", "entries", "getOwnPropertyDescriptors", "Proxy"].some((name) =>
      this.index.sitesOf(name).some((site) => this.operationAt(site) !== undefined),
    );
    return this.isListing;
  }

  private useAsKey(site: Child, group: Group): void {
    find(group).uses.add(site);
    find(group).keyUses.add(site);
    this.revisit(group);
  }

  private joinDecorators(node: Child): void {
    const decorated = isClass(node) ? node : node.parent;
    if (!("decorators" in decorated)) return;
    for (const { expression } of (decorated.decorators ?? []) as { expression: Node }[]) {
      const decorator = this.valueOf(expression);
      this.need(this.groupOf(node), decorator);
      this.followDecorator(decorated, decorator);
    }
  }

  /** A decorator gets the class or the method that it stands before, and can give another one. */
  private followDecorator(decorated: Child, group: Group): void {
    const value = "value" in decorated ? (decorated.value as Node | null) : decorated;
    if (!value) return;
    this.merge(this.partOf(group, 0), isClass(value) ? this.groupOf(value) : this.valueOf(value));
    if (isClass(value)) this.merge(this.partOf(group, "result"), this.groupOf(value));
  }

  /** Making an object of a class runs the constructor of the class that it extends. */
  private followExtension(derived: Class & Child, group: Group): void {
    this.need(group, this.groupOf(derived));
    for (const node of this.index.nodesWithin(derived, "super"))
      if (node.parent.type === "CallExpression") this.followCall(node.parent as Call);
  }

  private followIntoMember(member: Child, node: Child, group: Group): void {
    if (!("key" in member)) return;
    if (member.key === node) {
      this.useAsKey(member, group);
      return;
    }
    if (member.parent.type === "ObjectPattern") return;
    const holder = wrapped(member.parent);
    const { parent } = holder;
    const operation = parent.type === "CallExpression" ? this.operationOf(parent) : undefined;
    const position = operation ? namedWrites.get(operation) : undefined;
    // A Reflect.set target supplies ordinary members. An unknown key does not
    // make those members escape as if they were fields of a descriptor.
    if (
      parent.type === "CallExpression" &&
      position !== undefined &&
      !(operation === "Reflect.set" && parent.arguments[0] === holder)
    ) {
      // A descriptor gives its functions and its value to the member that the call names.
      const name = parent.arguments[position];
      const isNamed =
        !!name &&
        (getStaticPropertyName(name, true, this.index.sourceCode) !== null ||
          typedWriteName(parent, this.index, this.types) !== undefined);
      if (!isNamed) find(group).isLeft = true;
      this.followCall(parent);
      return;
    }
    const key = this.index.keyOf(member);
    const kind = "kind" in member ? member.kind : "init";
    find(group).owners.add(this.holderOf(member));
    // Listing the members of the object or converting it can run the function.
    if (isImplicit(key) || this.hasListing()) this.need(group, this.holderOf(member));
    if ((kind === "get" || kind === "set") && key !== null) this.need(group, this.groupOf(key));
    if (kind === "constructor") this.merge(group, this.groupOf(member.parent.parent));
    else if (key === null) this.merge(group, this.elementOf(this.holderOf(member)));
    else if (kind === "get") this.merge(this.partOf(group, "result"), this.groupOf(key));
    else if (kind === "set") this.merge(this.partOf(group, 0), this.groupOf(key));
    else this.merge(group, this.groupOf(key));
  }

  /** The object is the base of a member. */
  private followMember(member: MemberExpression & Child, group: Group): void {
    const key = this.index.keyOf(member);
    const outer = wrapped(member);
    const { parent } = outer;
    if (isTarget(member) || (parent.type === "UnaryExpression" && parent.operator === "delete")) {
      find(group).changes.add(member);
      if (key === null) this.changeUnder(group, member.property);
      else find(group).changed.add(key);
      this.revisit(group);
      if (key === "__proto__") find(group).isOpen = true;
    }
    if (find(group).parts.has("element") && (key === null || isIndex(key)))
      if (isTarget(member)) this.join(outer, this.elementOf(group));
      else this.follow(outer, this.elementOf(group));
    if (key === null) find(group).isIndexed = true;
    if (parent.type !== "CallExpression" || parent.callee !== outer) return;
    find(group).handed.add(parent);
    const isBorrowed = this.mayBorrowSelf(key);
    if (this.operationOf(parent as Call) || isBorrowed) this.followCall(parent as Call);
    // The functions under the name decide what happens to the object, which each gets as `this`.
    if (isBorrowed) this.need(group, this.valueOf(member));
  }

  /** Whether the file gives a member of the name a function whose `this` only a call decides. */
  private readonly mayBorrowSelf = memoize(
    (name: string | null) =>
      name === null ||
      this.index.changesOf(name).some((site) => {
        const { parent } = wrapped(site);
        const value =
          parent.type === "AssignmentExpression" ? parent.right : "value" in site && site.value;
        if (!value || typeof value !== "object" || !("type" in value)) return false;
        if (!isFunction(value)) return value.type !== "Literal";
        return this.usesSelf(value) && homeOf(value.body as Child) === value.body;
      }),
  );

  private readonly usesSelf = memoize(
    (node: FunctionNode) =>
      node.type !== "ArrowFunctionExpression" && this.index.countTokens(node.range, "this") > 0,
  );
}

/** The groups that a question about owners has met, for each kind of question. */
class Seen {
  private readonly groups = {
    ...{ foreign: new Set<Group>(), shared: new Set<Group>(), left: new Set<Group>() },
  };

  isNew(kind: "foreign" | "shared" | "left", group: Group): boolean {
    const known = this.groups[kind];
    if (known.has(group)) return false;
    known.add(group);
    return true;
  }
}

/** The group of a value that comes from a place which nothing here follows. */
function unfollowed(): Group {
  const group = new Group();
  group.isForeign = true;
  return group;
}

/** Whether TypeScript erases an expression with the syntax around it, such as `typeof list.at`. */
function isInType(node: Child): boolean {
  let syntax = node;
  while ((syntax.type as string) === "TSQualifiedName") syntax = syntax.parent;
  return isTypeSyntax(syntax);
}

function isExport({ type }: Node): boolean {
  return type === "ExportNamedDeclaration" || type === "ExportDefaultDeclaration";
}

/** Whether the code around a string only tests, compares or drops it, so that it names no member. */
function isDropped({ parent }: Child): boolean {
  return (
    parent.type === "ExpressionStatement" ||
    parent.type === "BinaryExpression" ||
    parent.type === "SwitchCase"
  );
}

function startOf({ range }: Node): number {
  return range?.[0] ?? 0;
}

function isDecorator({ type }: { readonly type: string }): boolean {
  return type === "Decorator";
}

/** The statement that exports the name of a definition. */
function exportOf({ node, parent, type }: Scope.Definition): Child | undefined {
  if (type === "Parameter") return;
  const { parent: around } = ((parent as Child | null) ?? node) as Child;
  return around && isExport(around) ? around : undefined;
}

/** The methods of nodes that give a new node, which nothing else names. */
const makers: ReadonlySet<string> = new Set([
  ...["createElement", "createElementNS", "createTextNode", "createComment", "createRange"],
  ...["createDocumentFragment", "createAttribute", "cloneNode", "importNode", "attachShadow"],
]);

/** Whether a statement gives a member a function that it shows, or a constant. */
function isInstalled(member: Child): boolean {
  const { parent } = wrapped(member);
  if (parent.type !== "AssignmentExpression" || parent.operator !== "=") return false;
  const value = unwrap(parent.right);
  return isFunction(value) || value.type === "Literal";
}

/** Whether an expression gives an object that exists only since then. */
export function isMaker(node: Node, index: SourceIndex): boolean {
  if (node.type === "NewExpression") return true;
  if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return false;
  return makers.has(index.keyOf(node.callee) ?? "");
}

const writes: ReadonlySet<string> = new Set<Node["type"]>([
  ...(["AssignmentExpression", "VariableDeclarator", "ForOfStatement", "ForInStatement"] as const),
]);

/** The operations that give a list of what an object has. */
const listing: ReadonlySet<string> = new Set([
  ...["Object.entries", "Object.values", "Object.keys"],
  ...["Object.getOwnPropertyNames", "Object.getOwnPropertySymbols"],
  ...[...builtins.keys()].filter((path) => /\.(?:ownKeys|from|of)$/.test(path)),
]);

/** The operations that pass their arguments on to the function that has them as a method. */
const passing: ReadonlySet<string> = new Set(["call", "apply", "bind"]);

/** The declarations whose block runs a method of the object at its end. */
const disposing: ReadonlySet<string> = new Set(["using", "await using"]);

/** The last names of the operations that are not methods of an object, such as `assign`. */
const staticOperations: ReadonlySet<string> = new Set(
  [...builtins.keys()].flatMap((path) =>
    path.includes(".prototype.") ? [] : path.slice(path.lastIndexOf(".") + 1),
  ),
);
export const webMethods: ReadonlySet<string> = new Set(
  Object.keys(webBuiltins).map((path) => path.slice(path.lastIndexOf(".") + 1)),
);

/** Whether a call makes an element that no class of the file can define. */
function isPlainName({ arguments: [name, ...options] }: Call): boolean {
  if (name?.type !== "Literal" || options.length) return false;
  return typeof name.value === "string" && !name.value.includes("-");
}

/** The names of the methods that the language or the platform calls. */
const implicitNames: ReadonlySet<string> = new Set([
  ...["toString", "valueOf", "toJSON", "next", "then", "handleEvent"],
  ...["connectedCallback", "disconnectedCallback", "attributeChangedCallback"],
]);

function isImplicit(key: string | null): boolean {
  return key !== null && (key.startsWith("@@") || implicitNames.has(key));
}

/** No operation of the file gives more values to a function. */
const maxArguments = 8;

/** Whether a constructor keeps a parameter as a property of its object. */
function isStored({ parent }: Child): boolean {
  const outer: { readonly type: string } =
    parent.type === "AssignmentPattern" ? parent.parent : parent;
  return outer.type === "TSParameterProperty";
}

/** What each pass of the loop assigns to. */
function targetOf({ left }: ForInStatement | ForOfStatement): Node {
  return left.type === "VariableDeclaration" ? left.declarations[0].id : left;
}

export function isIndex(key: string): boolean {
  return /^\d+$/.test(key);
}
