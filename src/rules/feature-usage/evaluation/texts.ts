import { argumentsOf } from "./objects";
import { callEach, isConstant, type Operation, undefinedValue } from "./operation";
import { unseen } from "./state";
import { isVisibleFunction } from "./web-builtins";

/** No name of a member is longer. A loop can double a text in each round. */
const maxLength = 200;

const names = [
  ...["at", "charAt", "concat", "endsWith", "includes", "indexOf", "lastIndexOf", "replace"],
  ...["replaceAll", "slice", "split", "startsWith", "substring", "toLowerCase", "toUpperCase"],
  ...["trim", "trimEnd", "trimStart"],
];
const engine = String.prototype as unknown as Record<string, () => unknown>;

/** Runs the engine's own method on texts that the file shows. */
function apply(name: string): Operation {
  return (machine, { self, args, at }) => {
    const { calls, heap } = machine;
    const isKnown = !args.open && args.values.every((it) => it.length === 1 && isConstant(it[0]));
    if (!isKnown || !self.every((text) => typeof text === "string"))
      return calls.callPlatform({ ...args, values: [self, ...args.values] }, at, "language");
    const given = args.values.map(([value]) => value);
    return self.map((text) => {
      const result: unknown = Reflect.apply(engine[name], text, given);
      if (Array.isArray(result))
        return heap.makeArray(
          at,
          result.map((part) => [part]),
          text,
        );
      if (typeof result === "string" && result.length > maxLength) return unseen;
      return result as string | number | boolean | undefined;
    });
  };
}

/** `replace` calls a function for a string that it finds. */
function replaceText(name: string): Operation {
  return (machine, invocation) => {
    const { args, at, self } = invocation;
    const [[pattern, ...others] = [], replacer = []] = args.values;
    const isKnown = !others.length && typeof pattern === "string" && self.every(isText);
    if (!isKnown || !replacer.some(isVisibleFunction)) return apply(name)(machine, invocation);
    return machine.model.collect(self.filter(isText), (text) => {
      if (!text.includes(pattern)) return [text];
      callEach(machine, replacer, undefinedValue, argumentsOf([pattern]), at);
      return [unseen];
    });
  };
}

function isText(thing: unknown): thing is string {
  return typeof thing === "string";
}

/** The methods of strings, as ECMAScript specifies them. */
export const textMethods: Readonly<Record<string, Operation>> = {
  ...Object.fromEntries(names.map((name) => [`String.prototype.${name}`, apply(name)])),
  "String.prototype.replace": replaceText("replace"),
  "String.prototype.replaceAll": replaceText("replaceAll"),
};
