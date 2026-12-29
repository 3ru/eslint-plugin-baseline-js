import { rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { CommonRuleOptions } from "../src/config";
import { lintWithBaseline } from "./helpers";
import { compatYearPolicyMessage, reportingPolicyForCompat } from "./utils/policy";
import {
  createTypedFixture,
  lintTypedFixture,
  lintTypedPrograms,
  lintTypedSource,
} from "./utils/typed-fixture";

const feature = "webgpu-subgroups";
const key = "api.GPUSupportedFeatures.feature_subgroups";
const available = reportingPolicyForCompat(feature, key);
const options = {
  available,
  includeWebApis: { preset: "auto", only: [feature] },
} satisfies CommonRuleOptions;
const subject = 'features.has("subgroups")';
const report = compatYearPolicyMessage(feature, key, available, subject);

describe("[webgpu-subgroups] WebGPU feature queries", () => {
  it("checks the literal feature name on an adapter or device and follows aliases", async () => {
    const code = [
      "const adapter = await navigator.gpu.requestAdapter();",
      'adapter?.features.has("subgroups");',
      "const device = await adapter!.requestDevice();",
      'device["features"]["has"]?.(`subgroups`);',
      "const supported = device.features;",
      "const alias = supported;",
      'if (alias.has("subgroups")) {}',
      "declare const gpu: GPUAdapter | GPUDevice;",
      'gpu.features.has("subgroups");',
      'gpu.features.has("subgroup-size-control");',
      'gpu.features.has("Subgroups");',
      "declare const name: string;",
      "gpu.features.has(name);",
      'navigator.gpu.wgslLanguageFeatures.has("subgroups");',
      'adapter!.requestDevice({ requiredFeatures: ["subgroups"] });',
      'const feature = "subgroups" as const;',
      "gpu.features.has(feature!);",
      'let changing = "subgroups"; gpu.features.has(changing);',
      'const cast = "other" as "subgroups"; gpu.features.has(cast);',
    ].join("\n");
    const messages = await lintTypedSource(code, options);
    expect(
      messages.map(({ line, column, endLine, endColumn, message }) => [
        line,
        column,
        endLine,
        endColumn,
        message,
      ]),
    ).toEqual([
      [2, 1, 2, 35, report],
      [4, 1, 4, 41, report],
      [7, 5, 7, 27, report],
      [9, 1, 9, 30, report],
      [17, 1, 17, 27, report],
    ]);
  });

  it("requires both the platform property and its unmodified has method", async () => {
    const programs = [
      "const local = new Set<string>();",
      "const local = new Map<string, boolean>();",
      "const local: GPUSupportedFeatures = new Set(adapter.features);",
      "declare const local: GPUSupportedFeatures;",
      "const local = { ...adapter.features };",
      "const local = Object.assign({}, adapter.features);",
      "const copy: GPUAdapter = { ...adapter, features: new Set<string>() }; const local = copy.features;",
      "declare const other: Pick<GPUAdapter, 'features'>; const local = other.features;",
      "declare const other: GPUDevice | { features: GPUSupportedFeatures }; const local = other.features;",
      "class Custom extends GPUAdapter { override features = new Set<string>(); } const gpu: GPUAdapter = new Custom(); const local = gpu.features;",
      "Object.defineProperty(adapter, 'features', { value: new Set<string>() }); const local = adapter.features;",
      "const local = adapter.features; adapter.features.has = () => false;",
      "const local = adapter.features; Object.assign(local, { has: () => false });",
      "const local = adapter.features; GPUSupportedFeatures.prototype.has = () => false;",
      "let local = adapter.features; local = new Set<string>();",
    ].map((setup) => `declare const adapter: GPUAdapter;\n${setup}\nlocal.has("subgroups");`);
    expect((await lintTypedPrograms(programs, options)).flat()).toEqual([]);
  });

  it("distinguishes the query from the two WebGPU members for each native owner", async () => {
    const owners = ["GPUAdapter", "GPUDevice"];
    const method = "api.GPUSupportedFeatures.has";
    const target = Math.min(
      available,
      reportingPolicyForCompat("webgpu", method),
      ...owners.map((owner) => reportingPolicyForCompat("webgpu", `api.${owner}.features`)),
    );
    const programs = owners.flatMap((owner) => {
      const call = `declare const gpu: ${owner};\ngpu.features.has("subgroups");`;
      return [call, `interface ${owner} { features: Set<string> }\n${call}`];
    });
    const results = await lintTypedPrograms(programs, {
      available: target,
      includeWebApis: { preset: "type-aware", only: [feature, "webgpu"] },
    });
    expect(
      results.map((messages) =>
        messages.map(({ line, column, endColumn, message }) => [line, column, endColumn, message]),
      ),
    ).toEqual(
      owners.flatMap((owner) => [
        [
          [2, 1, 30, compatYearPolicyMessage(feature, key, target, subject)],
          [
            2,
            5,
            13,
            compatYearPolicyMessage(
              "webgpu",
              `api.${owner}.features`,
              target,
              `The 'features' member of ${owner} instances`,
            ),
          ],
          [
            2,
            14,
            17,
            compatYearPolicyMessage(
              "webgpu",
              method,
              target,
              "The 'has' member of GPUSupportedFeatures instances",
            ),
          ],
        ],
        [],
      ]),
    );
  });

  it("requires typed Web API checks and respects feature, key and node ignores", async () => {
    const source =
      'const adapter = await navigator.gpu.requestAdapter();\nadapter?.features.has("subgroups");';
    expect(await lintWithBaseline(source, available, { sourceType: "module" }, options)).toEqual(
      [],
    );
    const fixture = await createTypedFixture(source, { sample: "sample.js" });
    try {
      const lint = (overrides: CommonRuleOptions) =>
        lintTypedFixture(fixture, { ...options, ...overrides });
      expect((await lint({})).map(({ message }) => message)).toEqual([report]);
      expect(await lint({ ignoreFeatures: [feature] })).toEqual([]);
      expect(await lint({ ignoreFeatures: [key] })).toEqual([]);
      expect(await lint({ ignoreNodeTypes: ["CallExpression"] })).toEqual([]);
      expect(await lint({ includeWebApis: { preset: "safe", only: [feature] } })).toEqual([]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});
