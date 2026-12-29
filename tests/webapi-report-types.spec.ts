import { describe, expect, it } from "vitest";
import type { CommonRuleOptions } from "../src/config";
import { lintWithBaseline } from "./helpers";
import {
  compatReportedUnder,
  compatStatusOf,
  compatYearPolicyMessage,
  reportingPolicyForCompat,
} from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

const types = [
  ["connection-allowlists", "connection-allowlist"],
  ["reporting-coep-violations", "coep"],
  ["reporting-csp-violations", "csp-violation"],
  ["reporting-deprecation", "deprecation"],
  ["reporting-integrity-violations", "integrity-violation"],
  ["reporting-interventions", "intervention"],
  ["reporting-permissions-policy-violations", "permissions-policy-violation"],
] as const;
const key = (type: string) =>
  `api.ReportingObserver.ReportingObserver.options_parameter.types_property.${type}`;
const available = Math.min(...types.map(([id, type]) => reportingPolicyForCompat(id, key(type))));
const options = {
  available,
  includeWebApis: { preset: "safe", only: types.map(([id]) => id) },
} satisfies CommonRuleOptions;
const message = (id: string, type: string, target = available) =>
  compatYearPolicyMessage(
    id,
    key(type),
    target,
    `new ReportingObserver(..., { types: ["${type}"] })`,
  );

function lint(code: string, overrides: CommonRuleOptions = {}) {
  return lintWithBaseline(code, available, { sourceType: "module" }, { ...options, ...overrides });
}

describe("ReportingObserver report types", () => {
  it.each(types)("checks [%s] on its own Baseline date", async (id, type) => {
    const target = reportingPolicyForCompat(id, key(type));
    const call = `new ReportingObserver(report, { types: ["${type}"] });`;
    expect(await lint(call, { available: target })).toEqual([message(id, type, target)]);
    expect(await lint(call, { available: target + 1 })).toHaveLength(
      compatReportedUnder(id, key(type), target + 1) ? 1 : 0,
    );
    expect(await lint(call, { ignoreFeatures: [key(type)] })).toEqual([]);
    expect(await lint(call, { ignoreFeatures: [id] })).toEqual([]);
  });

  it("reports each requested report type once, independently of the constructor", async () => {
    const values = types.flatMap(([, type]) => [type, type]);
    const code = `new ReportingObserver(report, { types: ${JSON.stringify(values)} });`;
    const expected = types.map(([id, type]) => message(id, type));
    const reports = await lint(code);
    expect(reports).toHaveLength(types.length);
    expect(reports).toEqual(expect.arrayContaining(expected));
    const [first, second] = types;
    expect(await lint(code, { ignoreFeatures: [first[0], key(second[1])] })).toHaveLength(
      types.length - 2,
    );
    expect(await lint(code, { ignoreNodeTypes: ["Identifier"] })).toEqual([]);
    expect(await lint(code, { includeWebApis: false })).toEqual([]);
    const baseKey = "api.ReportingObserver.ReportingObserver";
    const target = Math.min(available, reportingPolicyForCompat("reporting", baseKey));
    const all = await lint(code, { available: target, includeWebApis: true });
    expect(all).toHaveLength(types.length + 1);
    expect(all).toContain(
      compatYearPolicyMessage("reporting", baseKey, target, "'ReportingObserver'"),
    );
  });

  it.each(["newly", "widely"] as const)(
    "checks mixed report types independently under %s",
    async (target) => {
      const code =
        'new ReportingObserver(report, { types: ["integrity-violation", "coep", "coep", "deprecation"] });';
      const requested = types.filter(([, type]) =>
        ["integrity-violation", "coep", "deprecation"].includes(type),
      );
      const expected = requested
        .filter(([id, type]) => {
          const status = compatStatusOf(id, key(type))?.baseline;
          return target === "newly" ? status === false : status !== "high";
        })
        .map(([id]) => expect.stringContaining(`Feature ID: ${id}.`));
      const reports = await lint(code, { available: target });
      expect(reports).toHaveLength(expected.length);
      expect(reports).toEqual(expect.arrayContaining(expected));
    },
  );

  it("keeps a known element across array spreads and reads only the final types property", async () => {
    const expected = message("reporting-coep-violations", "coep");
    for (const code of [
      'new globalThis.ReportingObserver(report, { ...init, ["types"]: [...more, "coep", ...extra] });',
      'new ReportingObserver(report, { types: ["csp-violation"], ...{ types: [...[`coep`]] } });',
      'new self.ReportingObserver(...[report], { types: ["coep"], ...{ buffered: true } });',
      'const key = "types", type = `coep`; new ReportingObserver(report, { [key]: [type] });',
      'const Observer = ReportingObserver; window.ReportingObserver = fake; new Observer(report, { types: ["coep"] });',
    ])
      expect(await lint(code), code).toEqual([expected]);
  });

  it("skips unknown or overwritten arrays and unrelated identifiers", async () => {
    for (const code of [
      "new ReportingObserver(report);",
      'new ReportingObserver({ types: ["coep"] });',
      'new ReportingObserver(report, { types: "coep" });',
      'new ReportingObserver(report, { types: ["COEP", "other", type, ...unknown] });',
      'new ReportingObserver(report, { get types() { return ["coep"]; } });',
      'new ReportingObserver(report, { types: ["coep"], ...other });',
      'new ReportingObserver(report, { types: ["coep"], [name]: [] });',
      'new ReportingObserver(report, { types: ["coep"], ...{ types: [] } });',
      'new ReportingObserver(report, { types: ["coep"], types: undefined });',
      'new ReportingObserver(report, { types: ["coep"].filter(enabled) });',
      'const types = ["coep"]; types.pop(); new ReportingObserver(report, { types });',
      'let type = "coep"; new ReportingObserver(report, { types: [type] });',
      'const options = { types: ["coep"] }; options.types.pop(); new ReportingObserver(report, options);',
      'new other.ReportingObserver(report, { types: ["coep"] });',
      'function log(ReportingObserver) { new ReportingObserver(report, { types: ["coep"] }); }',
      'self.ReportingObserver = Fake; new ReportingObserver(report, { types: ["coep"] });',
    ])
      expect(await lint(code), code).toEqual([]);
  });

  it("reads literal elements through type syntax and reports at the constructor", async () => {
    const reports = await lintTypedSource(
      [
        "const { ReportingObserver: Observer } = window;",
        'new Observer(() => {}, { types: [...(["coep"] as const), "other"] } satisfies ReportingObserverOptions);',
        "declare const type: string;",
        'new Observer(() => {}, { types: [type as "coep"] });',
      ].join("\n"),
      options,
    );
    expect(reports).toMatchObject([
      {
        line: 2,
        column: 5,
        endLine: 2,
        endColumn: 13,
        message: message("reporting-coep-violations", "coep"),
      },
    ]);
  });
});
