import type { Scope } from "eslint";
import type { Class, MemberExpression, Node } from "estree";
import { getGlobalPath, unwrap } from "../../../util/ast";
import { entryOf, memoize } from "../memoize";
import { type Child, contains, isTarget, type SourceIndex, wrapped } from "../source-index";
import { builtinMethods, builtins, namedWrites, openWrites } from "./builtins";
import { addAll, type Call, find, Group, Groups, isBusy, type Send } from "./groups";
import { maxUses } from "./limits";
import {
  enclosingFunction,
  type FunctionNode,
  homeOf,
  isClass,
  isFunction,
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

  constructor(private readonly index: SourceIndex) {
    super();
  }

  /** The group of an expression, with every place that its value reaches. */
  groupAt(expression: Node): Group {
    const group = this.valueOf(expression);
    this.follow(wrapped(expression as Child), group);
    return this.settle(group);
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
    if (/^Export/.test(parent.type)) return true;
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
        if (key === null || isIndex(key)) return this.elementOf(this.valueOf(node.object));
        const maker = key === "prototype" && this.makerOf(unwrap(node.object));
        return this.groupOf(maker || key);
      }
      case "ThisExpression": {
        const home = homeOf(node);
        return home ? this.groupOf(home) : new Group();
      }
      case "ConditionalExpression":
        return this.either(node.consequent, node.alternate);
      case "LogicalExpression":
        return this.either(node.left, node.right);
      case "AssignmentExpression":
        if (node.operator === "=") return this.valueOf(node.right);
        return this.either(node.left as Node, node.right);
      case "SequenceExpression":
        return this.valueOf(node.expressions[node.expressions.length - 1]);
      case "AwaitExpression":
      case "SpreadElement":
        return this.valueOf(node.argument);
      case "Literal":
      case "TemplateLiteral":
      case "ObjectExpression":
      case "ArrayExpression":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "ClassExpression":
      case "NewExpression":
      case "CallExpression":
      case "ObjectPattern":
        return this.groupOf(node);
      default:
        return new Group();
    }
  }

  /** What stands for the instances of a class or a function of the file, and their prototype. */
  private makerOf(node: Node): Node | undefined {
    const variable = node.type === "Identifier" ? this.index.variableOf(node) : undefined;
    const [definition] = variable?.defs ?? [];
    if (definition?.type === "ClassName") return definition.node.body;
    if (definition?.type === "FunctionName") return definition.node.body ?? undefined;
  }

  private elementOf(array: Group): Group {
    return this.partOf(array, "element");
  }

  private either(left: Node, right: Node): Group {
    const group = this.valueOf(left);
    this.merge(group, this.valueOf(right));
    return find(group);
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
    find(target).isMade = true;
    find(target).isDerived = true;
    this.need(target, source);
  }

  /** Joins the two sides of the assignment, the declaration or the loop around a node. */
  private joinWrite(node: Child): void {
    let write = node;
    while (write.parent && !/^(Assignment|VariableDecl|ForOf|ForIn)/.test(write.type))
      write = write.parent;
    if (write.type === "AssignmentPattern") {
      this.joinWrite(write.parent);
      return;
    }
    if (!this.isNew(write)) return;
    if (write.type === "AssignmentExpression")
      this.assign(write.left as Node, this.valueOf(write.right));
    else if (write.type === "ForOfStatement") {
      const { left } = write;
      const target = left.type === "VariableDeclaration" ? left.declarations[0].id : left;
      this.assign(target, this.elementOf(this.valueOf(write.right)));
    } else if (write.type === "VariableDeclarator") {
      if (write.init) this.assign(write.id, this.valueOf(write.init));
      else this.joinWrite(write.parent.parent);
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
    if (node.type !== "ArrowFunctionExpression")
      this.merge(this.partOf(group, "self"), this.groupOf(homeOf(node.body as Child) ?? node.body));
    if (!node.body) return;
    const result = this.partOf(group, "result");
    if (node.body.type !== "BlockStatement") this.merge(result, this.valueOf(node.body));
    else
      for (const statement of this.index.nodesOwnedBy(node, "return"))
        if (statement.type === "ReturnStatement" && statement.argument)
          this.merge(result, this.valueOf(statement.argument));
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
    const [start] = (callee as Node).range ?? [0];
    let owner: Class | undefined;
    for (const node of this.index.classes()) if (contains(node, start)) owner = node;
    return owner?.superClass ? this.valueOf(owner.superClass) : new Group();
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
  private operationOf(call: Call): string | undefined {
    const callee = unwrap(call.callee);
    const key = callee.type === "MemberExpression" ? this.index.keyOf(callee) : null;
    const path = key === null || staticOperations.has(key) ? this.operationAt(callee) : undefined;
    if (path !== undefined || key === null || !builtinMethods.has(key)) return path;
    return webMethods.has(key) && !this.hasWebOperations() ? undefined : key;
  }

  private operationAt(node: Node): string | undefined {
    const path = getGlobalPath(node, this.index.sourceCode)?.names.join(".");
    return path !== undefined && builtins.has(path) ? path : undefined;
  }

  /** The effects of the web operations show only if the file defines an element or an event. */
  private hasWebOperations(): boolean {
    return ["define", "dispatchEvent"].some((name) => this.index.sitesOf(name).length > 0);
  }

  /** An operation can pass each value on to every other one, and to the functions that it gets. */
  private joinOperation(call: Call, operation: string): void {
    const callee = unwrap(call.callee);
    if (callee.type === "MemberExpression" && builtins.has(`Array.prototype.${operation}`)) {
      const element = this.elementOf(this.valueOf(callee.object));
      for (const argument of call.arguments) {
        const given = this.valueOf(argument);
        this.merge(element, operation === "push" ? given : this.partOf(given, 0));
      }
      return;
    }
    const [first = call, ...others] = call.arguments;
    const isList = /^Object\.(?:entries|values|keys|getOwnPropertyNames)$|\.(?:ownKeys|from|of)$/;
    const result = this.groupOf(call);
    const value = isList.test(operation) ? this.elementOf(result) : result;
    if (operation.endsWith(".getPrototypeOf")) {
      this.merge(value, this.groupOf("prototype"));
      this.needOwner(value, unwrap(first));
      return;
    }
    // The arguments of an operation have other positions if a spread or `call` passes them.
    let isMoved = call.arguments.some(({ type }) => type === "SpreadElement");
    if (callee.type === "MemberExpression" && /^(?:call|apply|bind)$/.test(operation)) {
      this.joinPassedOn(call, operation, this.valueOf(callee.object));
      isMoved ||= this.operationAt(unwrap(callee.object)) !== undefined;
    }
    if (operation === "createElement") this.joinDefinitions(value);
    if (operation === "Object.create") {
      this.copy(this.valueOf(first), value);
      return;
    }
    const key = namedWrites.get(operation);
    if (key !== undefined && call.arguments.length > key + 1)
      this.joinNamed(call.arguments[key], call.arguments[key + 1], operation);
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
    if (value !== result) find(value).isListed = true;
    if (operation.endsWith("Attribute")) this.need(value, this.groupOf("observedAttributes"));
    if (operation === "Object.assign")
      for (const source of others) this.changeFrom(source, find(value));
    if (openWrites.has(operation) || others.length > maxArguments || isMoved)
      find(value).isOpen = true;
  }

  /** Gives the member that an argument names the value of the next argument, or of its descriptor. */
  private joinNamed(key: Node, given: Node, operation: string): void {
    const name = key.type === "Literal" ? String(key.value) : undefined;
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
      if (/^(Call|Assign|Variable|Array|Property)/.test(wrapped(text).parent.type))
        this.need(group, this.groupOf(text));
    } else if (site.type === "MemberExpression" || site.type === "Identifier") {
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
    } else if (site.type === "Property" && site.parent.type === "ObjectPattern")
      this.join(site, group);
    else this.exploreDefinition(site, group);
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
    if (!("value" in site) || !site.value) return;
    const value = this.valueOf(site.value as unknown as Node);
    const kind = "kind" in site ? site.kind : "init";
    if (kind === "get") this.merge(group, this.partOf(value, "result"));
    else if (kind === "set") this.merge(group, this.partOf(value, 0));
    else if (kind !== "constructor") this.merge(group, value);
  }

  private exploreVariable(variable: Scope.Variable): void {
    const group = this.groupOf(variable);
    for (const { type, node, name } of variable.defs) {
      if (type === "Variable") this.joinWrite(name as Child);
      else if (type === "Parameter") {
        this.need(group, this.groupOf(node));
        this.joinFunction(node);
        if (/^TSParameterProperty/.test((name as Child).parent.type))
          this.merge(group, this.groupOf(name.name));
      } else if (type === "FunctionName" || type === "ClassName")
        this.merge(group, this.groupOf(node));
    }
    if (variable.references.length > maxUses) this.crowd(group);
    if (group.isCrowded) return;
    for (const reference of variable.references) {
      const identifier = reference.identifier as Child;
      if (reference.isWrite()) this.join(identifier, group);
      if (reference.isRead()) this.follow(wrapped(identifier), group);
    }
  }

  private exploreNode(node: Child): void {
    const group = this.groupOf(node);
    if (isFunction(node) || isClass(node)) {
      find(group).unjoined.push(node);
      if (isFunction(node)) find(group).functions.add(node);
      else {
        find(group).classes.add(node);
        const initializer = node.body.body.find(
          (member) => member.type === "MethodDefinition" && member.kind === "constructor",
        );
        if (initializer?.type === "MethodDefinition")
          this.merge(group, this.groupOf(initializer.value));
        else if (node.superClass) this.merge(group, this.valueOf(node.superClass));
      }
      for (const variable of this.index.namesOf(node)) this.merge(group, this.groupOf(variable));
      if (/Expression$/.test(node.type)) this.follow(wrapped(node), group);
      if (isClass(node)) this.followSelf(node, group);
      this.joinDecorators(node);
      return;
    }
    switch (node.type) {
      case "ObjectPattern": {
        const owner = enclosingFunction(node);
        find(group).uses.add(node);
        this.joinWrite(node);
        if (owner) this.need(group, this.groupOf(owner));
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
        return;
      case "BlockStatement":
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
      case "TemplateLiteral":
        if (node.expressions.length) return;
        find(group).strings.add(node.quasis[0].value.cooked ?? "");
        break;
      case "CallExpression":
      case "NewExpression":
        this.followCall(node as Call);
        break;
      default:
        return;
    }
    this.follow(wrapped(node), group);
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
    switch (parent?.type) {
      case "ConditionalExpression":
        if (parent.test === node) return;
        break;
      case "SequenceExpression":
        if (parent.expressions[parent.expressions.length - 1] !== node) return;
        break;
      case "LogicalExpression":
      case "AwaitExpression":
        break;
      case "AssignmentExpression":
        if (parent.right !== node) return;
        this.joinWrite(node);
        break;
      case "VariableDeclarator":
        // Both names of `const alias = name` are uses that do nothing with the object.
        if (node.type === "Identifier" && parent.id.type === "Identifier") find(group).aliases += 2;
        this.joinWrite(node);
        return;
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
        if (parent.parent.type === "ObjectExpression")
          find(group).copies.add(this.groupOf(parent.parent));
        else if (parent.parent.type === "ArrayExpression")
          this.merge(this.elementOf(group), this.elementOf(this.groupOf(parent.parent)));
        else this.followCall(parent.parent as Call);
        return;
      case "ReturnStatement": {
        const owner = enclosingFunction(parent);
        if (owner) this.merge(group, this.partOf(this.groupOf(owner), "result"));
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
        this.followCall(parent as Call);
        return;
      default:
        if (/^Decorator/.test(parent?.type ?? "")) this.followDecorator(parent.parent, group);
        return;
    }
    this.merge(group, this.valueOf(parent));
    this.follow(wrapped(parent), group);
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
    const { parent } = wrapped(member.parent);
    if (parent.type === "CallExpression" && namedWrites.has(this.operationOf(parent) ?? "")) {
      // A descriptor gives its functions and its value to the member that the call names.
      this.followCall(parent);
      return;
    }
    const key = this.index.keyOf(member);
    const kind = "kind" in member ? member.kind : "init";
    // Reading or copying the object runs its accessors.
    if (kind === "get" || kind === "set" || this.hasListing())
      this.need(group, this.groupOf(member.parent));
    if ((kind === "get" || kind === "set") && key !== null) this.need(group, this.groupOf(key));
    if (kind === "constructor") this.merge(group, this.groupOf(member.parent.parent));
    else if (key === null) this.merge(group, this.groupOf(member.parent));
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
      if (key === null) this.changeUnder(group, member.property);
      else find(group).changed.add(key);
      this.revisit(group);
      if (key === "__proto__") find(group).isOpen = true;
    }
    if (find(group).parts.has("element") && (key === null || isIndex(key)))
      if (isTarget(member)) this.join(outer, this.elementOf(group));
      else this.follow(outer, this.elementOf(group));
    if (parent.type === "CallExpression" && parent.callee === outer)
      if (this.operationOf(parent as Call) || this.mayUseSelf(key)) this.followCall(parent as Call);
  }

  /** Whether the file gives a member of the name a function that uses the object that has it. */
  private readonly mayUseSelf = memoize(
    (name: string | null) =>
      name === null ||
      this.index.changesOf(name).some((site) => {
        const { parent } = wrapped(site);
        const value =
          parent.type === "AssignmentExpression" ? parent.right : "value" in site && site.value;
        if (!value || typeof value !== "object" || !("type" in value)) return false;
        return isFunction(value) ? this.usesSelf(value) : value.type !== "Literal";
      }),
  );

  private readonly usesSelf = memoize(
    (node: FunctionNode) =>
      node.type !== "ArrowFunctionExpression" && this.index.countTokens(node.range, "this") > 0,
  );
}

/** The last names of the operations that are not methods of an object, such as `assign`. */
const staticOperations: ReadonlySet<string> = new Set(
  [...builtins.keys()].flatMap((path) =>
    path.includes(".prototype.") ? [] : path.slice(path.lastIndexOf(".") + 1),
  ),
);
const webMethods: ReadonlySet<string> = new Set(
  Object.keys(webBuiltins).map((path) => path.slice(path.lastIndexOf(".") + 1)),
);

/** No operation of the file gives more values to a function. */
const maxArguments = 8;

function isIndex(key: string): boolean {
  return /^\d+$/.test(key);
}
