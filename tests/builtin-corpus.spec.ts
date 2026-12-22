import { promises as fs } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { manualJsbi } from "../scripts/data/manual-descriptors.mjs";
import descriptors from "../src/baseline/data/descriptors.jsbi";
import type { InstanceMemberDescriptor } from "../src/baseline/types";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

type InstanceMember = Omit<InstanceMemberDescriptor, "compatKey"> & { compatKey: string };

const instanceMembers = descriptors.filter(
  (descriptor): descriptor is InstanceMember => descriptor.kind === "instanceMember",
);

const typeArguments: Record<string, string> = {
  Array: "<any>",
  FinalizationRegistry: "<any>",
  Map: "<any, any>",
  Promise: "<any>",
  Set: "<any>",
  WeakMap: "<any, any>",
  WeakRef: "<any>",
  WeakSet: "<any>",
};

/** The TypeScript type of an instance, such as `Intl.Locale` for the interface `Locale`. */
function instanceType({ compatKey, iface }: InstanceMember): string {
  if (iface === "Iterator") return "IteratorObject<any>";
  const [, , namespace] = compatKey.split(".");
  const name = namespace === "Intl" || namespace === "Temporal" ? `${namespace}.${iface}` : iface;
  return name + (typeArguments[iface] ?? "");
}

/** The members that the TypeScript library of either backend may lack. */
const undeclared = [
  "interface Date { getYear(): number; setYear(year: number): number; toGMTString(): string; }",
  "interface IteratorObject<T, TReturn, TNext> { includes(value: T): boolean; join(): string; }",
  "namespace Intl { interface PluralRules { selectRange(start: number, end: number): string; } }",
].join(" ");

describe("built-in instance members", () => {
  const properties = [...new Set(instanceMembers.map(({ prop }) => prop))];
  const lines: { code: string; reports?: string }[] = [
    { code: `declare global { ${undeclared} }` },
    ...instanceMembers.map((member, index) => ({
      code: `declare const native${index}: ${instanceType(member)}; native${index}.${member.prop};`,
      reports: `The '${member.prop}' member of ${member.iface} instances: ${member.featureId}`,
    })),
    ...properties.map((prop, index) => ({
      code: `declare const other${index}: { ${prop}: string }; other${index}.${prop};`,
    })),
    ...properties.map((prop, index) => ({
      code: `class Local${index} { ${prop}() {} } new Local${index}().${prop}();`,
    })),
  ];
  const reported = new Map<number, string[]>();

  beforeAll(async () => {
    const fixture = await createTypedFixture(lines.map(({ code }) => code).join("\n"), {
      target: "ESNext",
    });
    try {
      const messages = await lintTypedFixture(fixture, {
        available: 1900,
        includeJsBuiltins: { preset: "type-aware" },
      });
      for (const { line, message } of messages) {
        const match = /^(The .* instances) does not meet .* Feature ID: ([\w-]+)\.$/.exec(message);
        if (match) reported.set(line, [...(reported.get(line) ?? []), `${match[1]}: ${match[2]}`]);
      }
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("reports each member once on its own interface, and no other object", () => {
    const actual = lines.map(({ code }, index) => [code, reported.get(index + 1)?.join()]);
    expect(actual).toEqual(lines.map(({ code, reports }) => [code, reports]));
  });

  it("declares every member that TypeScript may lack", () => {
    const manual = manualJsbi.flatMap((row) => (row.kind === "instanceMember" ? row.prop : []));
    expect(manual.filter((prop) => !undeclared.includes(`${prop}(`))).toEqual([]);
  });
});
