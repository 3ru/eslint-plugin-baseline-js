import { rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { CommonRuleOptions } from "../src/config";
import { lintWithBaseline } from "./helpers";
import { compatYearPolicyMessage, reportingPolicyForCompat } from "./utils/policy";
import { createTypedFixture, lintTypedFixture, lintTypedPrograms } from "./utils/typed-fixture";

const feature = "cookie-store-get-metadata";
const key = (prop: string) => `api.CookieStore.get.${prop}_return_property`;
const available = reportingPolicyForCompat(feature, key("domain"));
const options = {
  available,
  includeWebApis: { preset: "auto", only: [feature] },
} satisfies CommonRuleOptions;

function report(prop: string, target = available) {
  return compatYearPolicyMessage(
    feature,
    key(prop),
    target,
    `The '${prop}' property returned by cookieStore.get()`,
  );
}

describe("[cookie-store-get-metadata] properties returned by cookieStore.get()", () => {
  it("checks all five removed properties in JavaScript, including aliases and patterns", async () => {
    const code = [
      '(await cookieStore.get("id"))?.domain;',
      "const store = window.cookieStore;",
      'const pending = store["get"]?.({ name: "sid" });',
      "const cookie = await pending;",
      "const alias = cookie;",
      'alias?.["expires"];',
      "const { path, sameSite: policy } = cookie;",
      'const secureKey = "secure";',
      '(await globalThis.cookieStore.get("sid"))?.[secureKey];',
      "cookie.name; cookie.value; cookie.partitioned; cookie.maxAge;",
      "cookie.Domain; cookie.samesite; cookie[unknown];",
      "typeof cookie.domain; delete cookie.path; cookie.secure = true;",
      '(await cookieStore.getAll("id"))[0]?.domain;',
      'cookieStore.addEventListener("change", event => event.changed[0]?.path);',
      'cookieStore.get("sid").domain;',
      'cookieStore.set({ name: "sid", value: "1", path: "/" });',
    ].join("\n");
    expect(await lintWithBaseline(code, available, { sourceType: "module" }, options)).toEqual([]);
    const fixture = await createTypedFixture(code, { sample: "sample.js" });
    try {
      const lint = (overrides: CommonRuleOptions) =>
        lintTypedFixture(fixture, { ...options, ...overrides });
      const messages = await lint({});
      expect(
        messages.map(({ line, column, endColumn, message }) => [line, column, endColumn, message]),
      ).toEqual([
        [1, 32, 38, report("domain")],
        [6, 9, 18, report("expires")],
        [7, 9, 13, report("path")],
        [7, 15, 23, report("sameSite")],
        [9, 45, 54, report("secure")],
      ]);
      expect(
        (await lint({ ignoreFeatures: [key("domain")] })).map(({ message }) => message),
      ).toEqual(messages.slice(1).map(({ message }) => message));
      expect(await lint({ ignoreFeatures: [feature] })).toEqual([]);
      expect(await lint({ includeWebApis: { preset: "safe", only: [feature] } })).toEqual([]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("requires the native method, even when the declared type matches", async () => {
    const read = '(await cookieStore.get("id") as Metadata)?.domain;';
    const programs = [
      "const cookieStore = { async get(name: string) { return { name, domain: 'local' }; } };",
      "declare const cookieStore: CookieStore;",
      "declare const local: unknown; const cookieStore = local as CookieStore;",
      "const cookieStore = new Proxy(window.cookieStore, {});",
      "cookieStore.get = async () => null;",
      "const store = cookieStore; Object.assign(store, { get: async () => null });",
      "CookieStore.prototype.get = async () => null;",
      "Object.defineProperty(window, 'cookieStore', { value: { get() {} } });",
      "Object.defineProperty(cookieStore, 'get', { value: () => null });",
      "Reflect.deleteProperty(CookieStore.prototype, 'get');",
      "Reflect.set(cookieStore, 'g' + 'et', () => null);",
    ].map((before) => `${before}\n${read}`);
    programs.push(
      "declare const claim: Metadata; claim.domain;",
      "const all = await cookieStore.getAll(); (all[0] as Metadata).domain;",
      "const result = await new Map<string, Metadata>().get('id'); result?.domain;",
      "let cookie = await cookieStore.get('id') as Metadata; cookie = {}; cookie.domain;",
      "const cookie = await cookieStore.get('id') as Metadata; cookie.domain = 'local'; cookie.domain;",
      "const cookie = await cookieStore.get('id') as Metadata; Object.assign(cookie, { domain: 'local' }); cookie.domain;",
      "const cookie = await cookieStore.get('id') as Metadata; Reflect.set(cookie, 'do' + 'main', 'local'); cookie.domain;",
      "const cookie = await cookieStore.get('id') as Metadata; const alias = cookie; alias.domain = 'local'; const { domain } = cookie;",
    );
    const results = await lintTypedPrograms(
      programs.map(
        (program) => `type Metadata = CookieListItem & { domain?: string };\n${program}`,
      ),
      options,
    );
    for (const [index, messages] of results.entries())
      expect(messages, programs[index]).toEqual([]);
  });

  it("checks get when it is called and reports it separately from the metadata", async () => {
    const method = "api.CookieStore.get";
    const target = Math.min(available, reportingPolicyForCompat("cookie-store", method));
    const code = [
      "const local = { get() { return null; } };",
      'const pending = cookieStore.get("id");',
      "cookieStore.get = async () => null;",
      "const cookie = await pending as CookieListItem & { domain?: string };",
      "cookie.domain;",
      '(await cookieStore.get("sid") as typeof cookie)?.domain;',
    ].join("\n");
    const [messages] = await lintTypedPrograms([code], {
      available: target,
      ignoreFeatures: ["top-level-await"],
      includeWebApis: { preset: "type-aware", only: [feature, "cookie-store"] },
    });
    expect(messages.map(({ line, message }) => [line, message])).toEqual([
      [
        2,
        compatYearPolicyMessage(
          "cookie-store",
          method,
          target,
          "The 'get' member of CookieStore instances",
        ),
      ],
      [5, report("domain", target)],
    ]);
  });
});
