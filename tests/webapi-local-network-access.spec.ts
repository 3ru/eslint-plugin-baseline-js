import { describe, expect, it } from "vitest";
import type { CommonRuleOptions } from "../src/config";
import { lintWithBaseline } from "./helpers";
import {
  compatReportedUnder,
  compatYearPolicyMessage,
  reportingPolicyForCompat,
} from "./utils/policy";
import { lintTypedPrograms } from "./utils/typed-fixture";

const feature = "local-network-access";
const permissions = ["local-network", "local-network-access"];
const addressSpaces = ["public", "local", "loopback"];
const requests = [
  ["fetch", "api.fetch.options_parameter.targetAddressSpace"],
  ["new Request", "api.Request.Request.options_parameter.targetAddressSpace"],
] as const;
const permissionKey = (name: string) => `api.Permissions.permission_${name}`;
const keys = [...permissions.map(permissionKey), ...requests.map(([, key]) => key)];
const available = Math.min(...keys.map((key) => reportingPolicyForCompat(feature, key)));

function lint(code: string, overrides: CommonRuleOptions = {}) {
  return lintWithBaseline(
    code,
    available,
    { sourceType: "module" },
    {
      includeWebApis: { preset: "safe", only: [feature] },
      ...overrides,
    },
  );
}

describe("[local-network-access] Permissions and RequestInit", () => {
  it.each(permissions)("checks %s independently of the other permission", async (name) => {
    const key = permissionKey(name);
    const call = `query({ name: "${name}" })`;
    const code = `navigator.permissions.${call};`;
    const target = reportingPolicyForCompat(feature, key);
    expect(await lint(code, { available: target })).toEqual([
      compatYearPolicyMessage(feature, key, target, call),
    ]);
    expect(await lint(code, { available: target + 1 })).toHaveLength(
      compatReportedUnder(feature, key, target + 1) ? 1 : 0,
    );
    expect(await lint(code, { ignoreFeatures: [key] })).toEqual([]);
    expect(await lint(code, { ignoreFeatures: [feature] })).toEqual([]);
    expect(await lint(code, { ignoreNodeTypes: ["CallExpression"] })).toEqual([]);
    expect(await lint(code, { includeWebApis: false })).toEqual([]);
  });

  it.each(requests)("checks the IPAddressSpace values for %s", async (call, key) => {
    const code = addressSpaces
      .map((value) => `${call}("/", { targetAddressSpace: "${value}" });`)
      .join("\n");
    const target = reportingPolicyForCompat(feature, key);
    const label = `${call}(..., { targetAddressSpace: "public" | "local" | "loopback" })`;
    expect(await lint(code, { available: target })).toEqual(
      addressSpaces.map(() => compatYearPolicyMessage(feature, key, target, label)),
    );
    expect(await lint(code, { available: target + 1 })).toHaveLength(
      compatReportedUnder(feature, key, target + 1) ? addressSpaces.length : 0,
    );
    expect(await lint(code, { ignoreFeatures: [key] })).toEqual([]);
    expect(await lint(code, { ignoreNodeTypes: ["Identifier"] })).toEqual([]);
    expect(await lint(code, { includeWebApis: false })).toEqual([]);
  });

  it("follows aliases and uses the last literal value", async () => {
    for (const code of [
      'const { permissions: p } = self.navigator; const options = { name: "local-network" }; p.query(options);',
      'const p = navigator.permissions; Object.defineProperty(navigator, "permissions", { value: fake }); p.query({ name: "local-network" });',
      'globalThis["navigator"]?.permissions["query"]?.({ ...overrides, ["name"]: "local-network-access" });',
      'navigator.permissions.query(...[{ name: "camera", ...{ name: `local-network` } }]);',
      'const { fetch: load } = window; load("/", { ...init, targetAddressSpace: "local" });',
      'const R = self.Request; new R(...["/", { ["targetAddressSpace"]: "loopback" }]);',
    ])
      expect(await lint(code), code).toEqual([expect.stringContaining(`Feature ID: ${feature}.`)]);
  });

  it("skips lookalikes, replacements, unsupported names and uncertain arguments", async () => {
    for (const code of [
      'client.permissions.query({ name: "local-network" });',
      'function local(navigator) { navigator.permissions.query({ name: "local-network" }); }',
      'const window = app; window.navigator.permissions.query({ name: "local-network" });',
      'const { query } = navigator.permissions; query({ name: "local-network" });',
      'const p = navigator.permissions; p.query = fake; p.query({ name: "local-network" });',
      'Object.defineProperty(navigator, "permissions", { value: fake }); navigator.permissions.query({ name: "local-network" });',
      'Object.defineProperty(Object.getPrototypeOf(navigator), "permissions", { value: fake }); navigator.permissions.query({ name: "local-network" });',
      // web-features does not yet provide a compatibility key for this permission.
      'navigator.permissions.query({ name: "loopback-network" });',
      'navigator.permissions.query({ name: "LOCAL-NETWORK" });',
      'navigator.permissions.query("local-network");',
      'navigator.permissions.query({ name: "local-network", ...other });',
      'navigator.permissions.query({ name: "local-network", name: "geolocation" });',
      'navigator.permissions.query({ get name() { return "local-network"; } });',
      'const options = { name: "local-network" }; edit(options); navigator.permissions.query(options);',
      'function local(fetch, Request) { fetch("/", { targetAddressSpace: "local" }); new Request("/", { targetAddressSpace: "local" }); }',
      'window.fetch = mock; fetch("/", { targetAddressSpace: "local" });',
      'globalThis.Request = Mock; new Request("/", { targetAddressSpace: "local" });',
      'fetch({ targetAddressSpace: "local" });',
      'fetch("/", { targetAddressSpace: "private" });',
      'fetch("/", { targetAddressSpace: "local", ...init });',
      'new Request("/", { targetAddressSpace: "local", [key]: other });',
      'new Request("/", { targetAddressSpace: value });',
    ])
      expect(await lint(code), code).toEqual([]);
  });

  it("checks typed calls and requires the platform query method", async () => {
    // The DOM library's PermissionName union does not yet include these names.
    const query = 'api.query({ name: "local-network" as PermissionName });';
    const native = [
      "declare const api: Permissions;",
      "declare const app: { permissions: Permissions }; const api = app.permissions;",
      "interface Extended extends Permissions { extra: number } declare const api: Extended;",
      'const api = navigator.permissions; Object.defineProperty(navigator, "permissions", { value: {} });',
    ];
    const custom = [
      "interface Permissions { query(desc: object): void } declare const api: Permissions;",
      'Object.defineProperty(navigator, "permissions", { value: {} }); const api = navigator.permissions;',
      "declare const api: Pick<Permissions, 'query'>;",
      "declare const api: Permissions | { query(desc: object): void };",
      "const api = navigator.permissions; api.query = async () => { throw Error(); };",
      "const api: Permissions = { async query() { throw Error(); } };",
      "const api = Object.assign(navigator.permissions, { query(_desc: object) {} });",
      "declare const api: any;",
    ];
    const programs = [...native, ...custom].map((setup) => `${setup}\n${query}`);
    programs.push(
      [
        "type Options = RequestInit & { targetAddressSpace: string };",
        'const init = { method: "GET", targetAddressSpace: "local" } satisfies Options;',
        'fetch("/", init);',
        'new Request("/", { targetAddressSpace: "loopback" } as Options);',
      ].join("\n"),
    );
    const results = await lintTypedPrograms(programs, {
      available,
      includeWebApis: { preset: "type-aware", only: [feature] },
    });
    expect(results.map((messages) => messages.map(({ line }) => line))).toEqual([
      ...native.map(() => [2]),
      ...custom.map(() => []),
      [3, 4],
    ]);
  });
});
