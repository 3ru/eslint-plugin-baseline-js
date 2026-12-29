import type { Rule } from "eslint";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import apiDescriptors from "../src/baseline/data/descriptors.api";
import builtinDescriptors from "../src/baseline/data/descriptors.jsbi";
import type { GeneratedDescriptor } from "../src/baseline/types";
import { buildListeners, indexDescriptors } from "../src/rules/feature-usage/builder";

type SafeDescriptor = Exclude<
  GeneratedDescriptor,
  { kind: "instanceMember" | "awaitedMember" | "callMemberWithArgs" | "event" }
>;
const roots = ["window", "globalThis", "self"];

function argumentsFor(descriptor: SafeDescriptor, computed = false, symbol = "Symbol()"): string {
  if (descriptor.kind === "newIdent") {
    switch (descriptor.weakSymbol) {
      case "entries":
        return `[[${symbol}, 1]]`;
      case "values":
        return `[${symbol}]`;
      case "target":
        return symbol;
    }
  }
  const args: string[] = [];
  if ("objectArg" in descriptor && descriptor.objectArg) {
    const options = descriptor.objectArg;
    const entries = [
      ...(options.hasKeys ?? []).map((key) => [key, "true"]),
      ...(options.knownDefinedKeys ?? []).map((key) => [key, "16"]),
      ...(options.arrayIncludes
        ? [[options.arrayIncludes.key, JSON.stringify([options.arrayIncludes.value])]]
        : []),
      ...(options.keyValues ?? []).map(({ key, values }) => [
        key,
        JSON.stringify(values?.[0] ?? true),
      ]),
    ];
    const properties = entries.map(
      ([key, value]) => `${computed ? `[${JSON.stringify(key)}]` : key}: ${value}`,
    );
    if (options.clipboardType) {
      const key = JSON.stringify(
        options.clipboardType === "web" ? "web text/csv" : options.clipboardType,
      );
      properties.push(`${computed ? `[${key}]` : key}: ""`);
    }
    args[options.index] = `{ ${properties.join(", ")} }`;
  }
  return Array.from({ length: args.length }, (_, index) => args[index] ?? "null").join(", ");
}

/** Reads a path such as `Intl.NumberFormat` from a global object, with computed names on request. */
function qualify(root: string, path: string, computed = false): string {
  return path
    .split(".")
    .reduce((base, name) => base + (computed ? `[${JSON.stringify(name)}]` : `.${name}`), root);
}

function casesFor(d: SafeDescriptor): { code: string; report: boolean }[] {
  const positive: string[] = [];
  const negative: string[] = [];
  const args = argumentsFor(d);
  if ("name" in d) {
    const invoke = (callee: string, options = args) =>
      `${d.kind === "callGlobal" ? "" : "new "}${callee}(${options});`;
    positive.push(invoke(d.name));
    if (d.kind === "newIdent" && d.weakSymbol) {
      negative.push(
        invoke(d.name, ""),
        invoke(d.name, argumentsFor(d, false, "{}")),
        invoke(d.name, argumentsFor(d, false, 'Symbol.for("registered")')),
        `function shadow(Symbol) { ${invoke(d.name)} }`,
      );
    }
    for (const root of roots) {
      positive.push(
        invoke(qualify(root, d.name)),
        invoke(qualify(root, d.name, true), argumentsFor(d, true)),
        invoke(qualify(`${root}.window`, d.name, true)),
      );
      negative.push(`function shadow(${root}) { ${invoke(`${root}.${d.name}`)} }`);
    }
    positive.push(
      d.kind === "callGlobal"
        ? `${d.name}?.(${args});`
        : invoke(`(${qualify("window?.", d.name, true)})`),
    );
    negative.push(
      `function shadow(${d.name.split(".")[0]}) { ${invoke(d.name)} }`,
      invoke(`window[${d.name}]`),
      invoke(`object.${d.name}`),
    );
  } else {
    const invoke = (receiver: string, computed = false) => {
      const member = `${receiver}${computed || /\W/.test(d.prop) ? `[${JSON.stringify(d.prop)}]` : `.${d.prop}`}`;
      return `${d.kind === "newMember" ? "new " : ""}${member}${
        d.kind === "callStatic" || d.kind === "newMember" ? "()" : ""
      };`;
    };
    positive.push(invoke(d.base), invoke(d.base, true));
    for (const root of roots) {
      const receiver = d.base === "window" ? root : `${root}.${d.base}`;
      const computedReceiver = d.base === "window" ? root : qualify(root, d.base, true);
      positive.push(invoke(receiver), invoke(computedReceiver, true));
      negative.push(`function shadow(${root}) { ${invoke(receiver)} }`);
    }
    positive.push(
      d.kind === "newMember"
        ? `new (${d.base}?.[${JSON.stringify(d.prop)}])();`
        : `${d.base}?.[${JSON.stringify(d.prop)}]${d.kind === "callStatic" ? "?.()" : ""};`,
    );
    negative.push(
      `function shadow(${d.base.split(".")[0]}) { ${invoke(d.base)} }`,
      `${d.kind === "newMember" ? "new " : ""}${d.base}[dynamicKey]${
        d.kind === "callStatic" || d.kind === "newMember" ? "()" : ""
      };`,
      invoke(`object.${d.base}`),
    );
  }
  return [
    ...Array.from(new Set(positive), (code) => ({ code, report: true })),
    ...Array.from(new Set(negative), (code) => ({ code, report: false })),
  ];
}

// This corpus checks each bundled descriptor's AST shapes, not whether its
// source mapping is semantically correct or an API exists in a browser runtime.
// API mapping regressions and typed instance members have separate suites.
describe("safe descriptor AST corpus", () => {
  it.each([
    ["Web APIs", apiDescriptors],
    ["JavaScript builtins", builtinDescriptors],
  ] as const)("covers global access and shadowing for %s", (_name, descriptors) => {
    const linter = new Linter();
    const safe = descriptors.filter(
      (d): d is SafeDescriptor =>
        d.kind !== "instanceMember" &&
        d.kind !== "awaitedMember" &&
        d.kind !== "callMemberWithArgs" &&
        d.kind !== "event" &&
        !("typedOnly" in d && d.typedOnly),
    );
    expect(safe.length).toBeGreaterThan(0);
    for (const descriptor of safe) {
      const cases = casesFor(descriptor);
      const rule: Rule.RuleModule = {
        meta: { schema: [] },
        create(context) {
          return buildListeners(context, {
            descriptors: indexDescriptors([descriptor], () => false),
            onMatch({ node, descriptor }) {
              context.report({ node, message: descriptor.featureId });
            },
          });
        },
      };
      const messages = linter.verify(cases.map(({ code }) => `{ ${code} }`).join("\n"), {
        languageOptions: { ecmaVersion: 2022, sourceType: "module" },
        plugins: { corpus: { rules: { detector: rule } } },
        rules: { "corpus/detector": "error" },
      });
      const expected = cases.flatMap(({ report }, index) =>
        report ? [{ line: index + 1, message: descriptor.featureId }] : [],
      );
      expect(
        messages.map(({ line, message }) => ({ line, message })),
        JSON.stringify(descriptor),
      ).toEqual(expected);
    }
  });
});
