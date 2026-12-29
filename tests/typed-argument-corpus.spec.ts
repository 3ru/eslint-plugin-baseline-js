import { describe, expect, it } from "vitest";
import apiDescriptors from "../src/baseline/data/descriptors.api";
import type { CallMemberWithArgsDescriptor } from "../src/baseline/types";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

const descriptors = apiDescriptors.filter(
  (descriptor): descriptor is CallMemberWithArgsDescriptor & { compatKey: string } =>
    descriptor.kind === "callMemberWithArgs",
);

const forms = ["dot", "computed", "optional", "parenthesized"] as const;

function callFor(
  descriptor: CallMemberWithArgsDescriptor,
  receiver: string,
  form: (typeof forms)[number],
) {
  const args: string[] = [];
  if (descriptor.stringArg) {
    args[descriptor.stringArg.index] = JSON.stringify(descriptor.stringArg.values[0]);
  }
  if (descriptor.objectArg) {
    const { arrayIncludes } = descriptor.objectArg;
    const entries = [
      ...(arrayIncludes ? [[arrayIncludes.key, [arrayIncludes.value]]] : []),
      ...(descriptor.objectArg.hasKeys ?? []).map((key) => [key, true]),
      ...(descriptor.objectArg.knownDefinedKeys ?? []).map((key) => [key, true]),
      ...(descriptor.objectArg.nameKeys ?? []).map((key) => [key, "x-y"]),
      ...(descriptor.objectArg.keyValues ?? []).map(({ key, values }) => [
        key,
        values?.[0] ?? true,
      ]),
    ];
    const pairs = entries.map(([key, value]) => {
      const name = JSON.stringify(key);
      // The DOM library's PermissionName union lags behind the Permissions API.
      const type = descriptor.iface === "Permissions" ? " as PermissionName" : "";
      return `${form === "dot" ? name : `[${name}]`}: ${JSON.stringify(value)}${type}`;
    });
    args[descriptor.objectArg.index] = `{ ${pairs.join(", ")} }`;
  }
  const member = (base: string, prop: string, nullable = false) => {
    const optional = nullable || form === "optional" || form === "parenthesized";
    const access =
      form === "dot"
        ? `${base}${optional ? "?." : "."}${prop}`
        : `${base}${optional ? "?." : ""}[${JSON.stringify(prop)}]`;
    return form === "parenthesized" ? `(${access})` : access;
  };
  const base = descriptor.viaCall
    ? `${member(receiver, descriptor.viaCall.prop)}()`
    : descriptor.viaMember
      ? member(receiver, descriptor.viaMember.prop)
      : receiver;
  const callee = member(base, descriptor.prop, !!descriptor.viaCall);
  const call = `${callee}${form === "optional" || form === "parenthesized" ? "?." : ""}(${Array.from(
    { length: args.length },
    (_, index) => args[index] ?? "null!",
  ).join(", ")})`;
  // The DOM library still declares the scroll methods as returning void.
  return descriptor.promiseResult ? `(${call} as unknown as Promise<unknown>).then();` : `${call};`;
}

describe("typed argument descriptor corpus", () => {
  it.each([true, false])(
    "checks every call pattern with a native receiver = %s",
    async (native) => {
      expect(descriptors.length).toBeGreaterThan(0);
      const lines = [
        'declare global { interface ScrollIntoViewOptions { container?: "nearest" | "all" } }',
        "declare global { interface Clipboard { read(options: { unsanitized: string[] }): Promise<ClipboardItems> } }",
        "var custom = {",
        "  focus(_options: FocusOptions) {},",
        "  query(_descriptor: object) {},",
        "  read(_options: object) {},",
        "  features: new Set<string>(),",
        "  register(..._args: unknown[]) {},",
        "  scroll() { return Promise.resolve(); },",
        "  scrollBy() { return Promise.resolve(); },",
        "  scrollTo() { return Promise.resolve(); },",
        "  scrollIntoView(_options?: ScrollIntoViewOptions) { return Promise.resolve(); },",
        "  getContext(_mode: string, _options: object) {},",
        "  getExtension(_name: string) {},",
        "  getSupportedExtensions(): string[] { return []; },",
        "  define(..._args: unknown[]) {},",
        "  createElement(..._args: unknown[]) {},",
        "  createElementNS(..._args: unknown[]) {},",
        "};",
      ];
      const expected: Array<{ line: number; featureId: string }> = [];
      for (const [index, descriptor] of descriptors.entries()) {
        const receiver = native ? `receiver${index}` : "custom";
        if (native) {
          const iface = descriptor.viaMember?.ifaces[0] ?? descriptor.iface;
          lines.push(`declare var ${receiver}: ${iface};`);
        }
        for (const form of forms) {
          lines.push(callFor(descriptor, receiver, form));
          if (native) expected.push({ line: lines.length, featureId: descriptor.featureId });
        }
      }
      const features = [...new Set(descriptors.map((descriptor) => descriptor.featureId))];
      const messages = await lintTypedSource(lines.join("\n"), {
        available: reportingPolicyFor(...features),
        includeWebApis: { preset: "type-aware", only: features },
        ignoreFeatures: ["functions", "object-object"],
      });
      expect(
        messages.map((message) => ({
          line: message.line,
          featureId: message.message.match(/Feature ID: ([\w-]+)\./)?.[1],
        })),
      ).toEqual(expected);
    },
  );
});

it("[canvas-2d-color-management] checks a local options object used only at the call", async () => {
  const source = [
    'const canvas = document.createElement("canvas");',
    "declare function edit(settings: CanvasRenderingContext2DSettings): void;",
    'const single: CanvasRenderingContext2DSettings = { colorSpace: "display-p3" };',
    'canvas.getContext("2d", single);',
    'const changed: CanvasRenderingContext2DSettings = { colorSpace: "display-p3" };',
    "delete changed.colorSpace;",
    'canvas.getContext("2d", changed);',
    'const shared: CanvasRenderingContext2DSettings = { colorSpace: "display-p3" };',
    "edit(shared);",
    'canvas.getContext("2d", shared);',
    'export const external: CanvasRenderingContext2DSettings = { colorSpace: "display-p3" };',
    'canvas.getContext("2d", external);',
    'const spread: CanvasRenderingContext2DSettings = { ...{}, colorSpace: "display-p3" };',
    'canvas.getContext("2d", spread);',
    'const dynamic: CanvasRenderingContext2DSettings = { get colorSpace() { return "display-p3" as const; } };',
    'canvas.getContext("2d", dynamic);',
    'const copied: CanvasRenderingContext2DSettings = { colorSpace: "display-p3" };',
    'Object.assign({}, canvas).getContext?.("2d", copied);',
    'canvas.getContext("2d", { ...{}, colorSpace: "display-p3" });',
  ].join("\n");
  const feature = "canvas-2d-color-management";
  const messages = await lintTypedSource(source, {
    available: reportingPolicyFor(feature),
    includeWebApis: { preset: "type-aware", only: [feature] },
  });
  expect(
    messages.map(({ line, message }) => [line, message.match(/Feature ID: ([\w-]+)\./)?.[1]]),
  ).toEqual([
    [4, feature],
    [14, feature],
    [19, feature],
  ]);
});
