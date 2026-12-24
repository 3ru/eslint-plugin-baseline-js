import { beforeAll, describe, expect, it } from "vitest";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedPrograms } from "./utils/typed-fixture";

/**
 * When the effect in a program takes place: on every path to a later call, on none, or on some.
 * `EFFECT` marks its place. It is an install of a local method in one run, and the undoing of an
 * earlier install in another. `CALL` marks the call if it is not at the end.
 */
const programs: Record<string, readonly (readonly ["always" | "never" | "maybe", string])[]> = {
  "a condition on values that the file shows": [
    ["always", "let cache: string | undefined; if (cache == null) { EFFECT }"],
    ["never", "let cache: string | undefined; if (cache != null) { EFFECT }"],
    ["never", 'const cache = "" as string | null; if (cache == null) { EFFECT }'],
    ["always", 'const mode: unknown = "1"; if (mode == 1) { EFFECT }'],
    ["never", 'const mode: unknown = "1"; if (mode === 1) { EFFECT }'],
    ["always", "const box = {} as object | null; if (box !== null && box != null) { EFFECT }"],
    ["never", "const box: object = {}; if (box === ({} as object)) { EFFECT }"],
    ["maybe", 'const box: unknown = { valueOf: () => "a" }; if (box == "a") { EFFECT }'],
    ["always", "const size = NaN; if (size !== size && Infinity > 1) { EFFECT }"],
    ["always", 'const act = () => {}; if (typeof act === "function") { EFFECT }'],
    ["never", 'const box: unknown = null; if (typeof box !== "object") { EFFECT }'],
    ["always", "let n = 1; n++; n += 2; if (n === 4 && -n < 0 && n-- === 4 && n === 3) { EFFECT }"],
    ["maybe", 'declare const n: number; if (n == null || typeof n === "number") { EFFECT }'],
    ["maybe", "const n = 1n; if (n * 2n === 2n && n / 0n) { EFFECT }"],
    [
      "maybe",
      `let n = 0; export function act() { n++; if (n === 9) { EFFECT } }
      export function read() { CALL }`,
    ],
  ],
  "a condition that the file tests again": [
    ["always", "export function act(flag: boolean) { if (flag) { EFFECT } if (flag) { CALL } }"],
    ["never", "declare const flag: boolean; if (flag) { EFFECT } if (!flag) { CALL }"],
    ["maybe", "export function act(flag: boolean) { if (flag) { EFFECT } if (!flag) { CALL } }"],
    [
      "always",
      `export function act(flag: boolean, other: boolean) {
        if (flag) { EFFECT } if (other || !flag) return; CALL }`,
    ],
    [
      "maybe",
      `export function act(flag: boolean, other: boolean) {
        if (flag) { EFFECT } if (flag || other) { CALL } }`,
    ],
    [
      "always",
      `declare const name: string | undefined;
      const found = name ? (() => { EFFECT return 1; })() : 0; if (name) { CALL } void found;`,
    ],
    [
      "maybe",
      `declare let flag: boolean; declare function check(): boolean;
      if (flag) { EFFECT } flag = check(); if (flag) { CALL }`,
    ],
    [
      "maybe",
      `declare const flag: boolean, other: boolean; const on = () => { EFFECT }, off = () => {};
      let act = flag ? on : off; act = other ? on : off; if (flag) act();`,
    ],
    [
      "maybe",
      `declare const flag: boolean, other: boolean; const on = () => { EFFECT }, off = () => {};
      let act = off; if (flag) act = on; if (flag && other) act = off; if (flag) act();`,
    ],
    [
      "always",
      `declare const flag: boolean; let act: (() => void) | undefined;
      if (flag) act = () => { EFFECT }; else act = undefined; if (flag) act?.(); if (flag) { CALL }`,
    ],
    [
      "always",
      "declare const list: string[]; for (const id of list) { if (id) { EFFECT } if (id) { CALL } }",
    ],
  ],
  "an initializer that runs before later statements": [
    [
      "maybe",
      `declare const size: number; let n = size; const count = n; n = 0;
      while (n < count) { n++; EFFECT }`,
    ],
    [
      "maybe",
      `declare const flag: boolean; const box = { element, isOn: flag }; const { isOn } = box;
      box.isOn = false; if (isOn) { box.element.id = ""; EFFECT }`,
    ],
    [
      "maybe",
      `declare const flag: boolean; const act = flag ? () => { EFFECT } : undefined;
      if (flag) { try { act?.(); } catch {} Reflect.deleteProperty(element, "getHTML"); }
      act?.();`,
    ],
  ],
  "a function that has several declarations": [
    [
      "always",
      `function act(_name: string): void; function act(_size: number): void;
      function act(_value: unknown) { EFFECT } act("a");`,
    ],
    [
      "always",
      `class Task { run(_name: string): void; run(_size: number): void; run(_value: unknown) { EFFECT } }
      new Task().run(1);`,
    ],
    [
      "never",
      `// @ts-expect-error The next function replaces this one.
      function act() { EFFECT }
      // @ts-expect-error The name stands for this function from the start.
      function act() {} act();`,
    ],
    ["always", "interface Task { id: string } class Task { constructor() { EFFECT } } new Task();"],
    ["maybe", "declare function act(run: () => void): void; act(() => { EFFECT });"],
  ],
  "code that an exception skips": [
    ["never", 'function fail() { throw new Error("no"); } try { fail(); EFFECT } catch {}'],
    ["always", 'function fail() { throw new Error("no"); } try { fail(); } catch { EFFECT }'],
    ["always", 'function fail() { throw new Error("no"); } try { EFFECT fail(); } catch {}'],
    [
      "never",
      `function assert(ok: boolean) { if (!ok) throw new Error("no"); }
      try { assert(false); EFFECT } catch {}`,
    ],
    [
      "always",
      `function assert(ok: boolean) { if (!ok) throw new Error("no"); }
      try { assert(true); EFFECT } catch {}`,
    ],
    [
      "maybe",
      `declare const ok: boolean;
      function check() { if (!ok) throw new Error("no"); }
      try { check(); EFFECT } catch {}`,
    ],
    [
      "never",
      `const fail = (): string => { throw new Error("no"); };
      try { [fail(), (() => { EFFECT })()]; } catch {}`,
    ],
    ["always", 'try { EFFECT JSON.parse("{}"); element.id = "a"; JSON.parse("{}"); } finally {}'],
    ["always", 'async function act() { EFFECT throw new Error("no"); } void act();'],
    [
      "maybe",
      'export function act() { EFFECT throw new Error("no"); } export function read() { CALL }',
    ],
    [
      "always",
      `declare const ok: boolean; if (!ok) throw new Error("no");
      EFFECT export function read() { CALL }`,
    ],
  ],
  "a loop whose passes the file shows": [
    ["always", "for (let i = 0; i < 1; i++) { EFFECT }"],
    ["never", "for (let i = 0; i < 0; i++) { EFFECT }"],
    ["always", "for (let i = 0; i < 2; i++) { if (i === 1) { EFFECT } }"],
    ["never", "for (let i = 0; i < 2; i++) { if (i === 2) { EFFECT } }"],
    ["always", "for (;;) { EFFECT break; }"],
    ["always", "for (let i = 0; ; i++) { if (i < 40) continue; EFFECT break; }"],
    ["maybe", "declare const flag: boolean; while (true) { if (flag) { EFFECT } break; }"],
    ["always", "declare const flag: boolean; while (true) { EFFECT if (flag) break; }"],
    ["always", "let n = 2; while (n > 0) { n--; if (n === 1) continue; EFFECT }"],
    ["always", "let n = 0; do { n++; if (n === 2) { EFFECT } } while (n < 3);"],
    ["maybe", "declare const size: number; for (let i = 0; i < size; i++) { EFFECT }"],
    ["always", "for (const key in { id: 1 }) { void key; EFFECT }"],
    ["never", 'for (const key in { id: 1 }) if (key === "name") { EFFECT }'],
    ["maybe", "declare const box: { id?: number }; for (const key in box) { void key; EFFECT }"],
    ["always", 'for (const letter of "ab") if (letter === "b") { EFFECT }'],
  ],
  "a callback of a built-in function": [
    ["never", "[1, 2].some((n) => { if (n === 2) { EFFECT } return true; });"],
    ["always", "[1, 2].some((n) => { if (n === 2) { EFFECT } return false; });"],
    ["never", "[1, 2].every((n) => { if (n === 2) { EFFECT } return false; });"],
    ["never", "[1, 2].findLast((n) => { if (n === 1) { EFFECT } return true; });"],
    [
      "maybe",
      `declare const flag: boolean;
      [1, 2].find((n) => { if (n === 2) { EFFECT } return flag; });`,
    ],
    ["always", "[1, 2].forEach((n) => { if (n === 2) { EFFECT } return true; });"],
    ["always", "[1, 2].reduce((sum, n) => { if (sum === 1) { EFFECT } return sum + n; });"],
    ["always", "[1].reduceRight((sum, n) => { if (sum === 3) { EFFECT } return sum + n; }, 3);"],
    ["never", "[1].reduce((sum, n) => { EFFECT return sum + n; });"],
    ["always", "[2, 1].sort((a, b) => { EFFECT return a - b; });"],
    ["never", "[2].sort((a, b) => { EFFECT return a - b; });"],
    ["always", 'JSON.parse("1", (_key, value) => { EFFECT return value; });'],
    ["always", 'JSON.stringify("a", (_key, value) => { EFFECT return value; });'],
    ["always", "new Uint8Array(1).forEach(() => { EFFECT });"],
    ["maybe", "declare const list: number[]; list.forEach(() => { EFFECT });"],
  ],
  "a listener": [
    [
      "never",
      `const act = () => { EFFECT };
      element.addEventListener("a", act); element.removeEventListener("a", act);
      element.dispatchEvent(new Event("a"));`,
    ],
    [
      "always",
      `const act = () => { EFFECT };
      element.addEventListener("a", act); element.removeEventListener("a", () => {});
      element.dispatchEvent(new Event("a"));`,
    ],
    [
      "always",
      `const act = () => { EFFECT };
      element.addEventListener("a", act); element.removeEventListener("a", act);
      element.addEventListener("a", act); element.dispatchEvent(new Event("a"));`,
    ],
    [
      "maybe",
      `declare const type: string; const act = () => { EFFECT };
      element.addEventListener("a", act); element.removeEventListener(type, act);
      element.dispatchEvent(new Event("a"));`,
    ],
    [
      "never",
      `const control = new AbortController();
      element.addEventListener("a", () => { EFFECT }, { signal: control.signal });
      control.abort(); element.dispatchEvent(new Event("a"));`,
    ],
    [
      "always",
      `const control = new AbortController();
      element.addEventListener("a", () => { EFFECT }, { capture: true });
      control.abort(); element.dispatchEvent(new Event("a"));`,
    ],
    [
      "never",
      `let isLater = false;
      element.addEventListener("a", () => { if (isLater) { EFFECT } }, { once: true });
      element.dispatchEvent(new Event("a")); isLater = true;
      element.dispatchEvent(new Event("a"));`,
    ],
    [
      "always",
      `element.addEventListener("a", () => { throw new Error("no"); });
      element.addEventListener("a", () => { EFFECT });
      element.dispatchEvent(new Event("a"));`,
    ],
    [
      "always",
      `const act = () => { EFFECT };
      element.addEventListener("a", act, true); element.removeEventListener("a", act);
      element.dispatchEvent(new Event("a"));`,
    ],
    [
      "maybe",
      `export function listen(signal: AbortSignal) {
        element.addEventListener("a", () => { EFFECT }, { signal });
        element.dispatchEvent(new Event("a")); CALL }`,
    ],
  ],
  "an `await`": [
    ["never", "async function act() { if (true) { await 0; EFFECT } } void act();"],
    ["never", "async function act() { for (const n of [1, 2]) { await n; EFFECT } } void act();"],
    ["never", "async function act() { try { await 0; EFFECT } catch {} } void act();"],
    ["never", "async function act() { await 0, (() => { EFFECT })(); } void act();"],
    ["never", "async function act() { for await (const _ of [1]) { EFFECT } } void act();"],
    ["always", "async function act() { [(() => { EFFECT })(), await 0]; } void act();"],
    ["always", "void (async () => { if (true) { await 0; EFFECT } CALL })();"],
    ["always", "void (async () => { for (const n of [1]) { await n; EFFECT } CALL })();"],
    [
      "always",
      "void (async () => { for (let i = 0; i < 2; i++) { await i; if (i) { EFFECT } } CALL })();",
    ],
    ["always", "void (async () => { let n = 0; do { n++; EFFECT } while (await n < 2); CALL })();"],
    ["always", "void (async () => { try { await 0; } finally { EFFECT } CALL })();"],
    [
      "always",
      "void (async () => { switch (await 1) { case 1: await 0; default: EFFECT } CALL })();",
    ],
    ["always", "void (async () => { here: { await 0; if (true) break here; } EFFECT CALL })();"],
    ["never", "void (async () => { here: { await 0; break here; EFFECT } CALL })();"],
    ["always", "void (async () => { try { await Promise.reject(1); } catch { EFFECT } CALL })();"],
    ["never", "void (async () => { try { await Promise.reject(1); EFFECT } catch {} CALL })();"],
    ["always", "void (async () => { try { await Promise.resolve(1); EFFECT } catch {} CALL })();"],
    [
      "never",
      `async function fail() { await 0; throw new Error("no"); }
      void (async () => { try { await fail(); EFFECT } catch {} CALL })();`,
    ],
    [
      "maybe",
      `async function load() { await fetch("a"); }
      void (async () => { try { await load(); EFFECT } catch {} CALL })();`,
    ],
    [
      "always",
      `async function act() { if (true) { await 0; await 1; EFFECT } return 1; }
      void (async () => { await act(); CALL })();`,
    ],
    [
      "maybe",
      `declare const flag: boolean;
      async function act() { if (flag) return; await 0; EFFECT }
      void (async () => { await act(); CALL })();`,
    ],
    ["always", "export async function act() { for (const n of [1]) { await n; EFFECT } CALL }"],
    [
      "maybe",
      "declare const list: number[]; void (async () => { for (const n of list) { await n; EFFECT } CALL })();",
    ],
    ["always", "if (true) { await 0; EFFECT }"],
    [
      "never",
      `async function act() { try { return 1; } finally { await 0; } EFFECT }
      void (async () => { await act(); CALL })();`,
    ],
    [
      "always",
      `async function act() { try { return 1; } finally { await 0; EFFECT } }
      void (async () => { await act(); CALL })();`,
    ],
    [
      "never",
      `void (async () => {
        try { try { throw new Error("no"); } finally { await 0; } EFFECT } catch {} CALL
      })();`,
    ],
    [
      "always",
      `void (async () => {
        for (const n of [1, 2]) { try { if (n === 1) continue; EFFECT } finally { await n; } } CALL
      })();`,
    ],
  ],
  "a promise": [
    ["never", "void Promise.resolve(1).catch(() => { EFFECT }).then(() => { CALL });"],
    ["always", "void Promise.reject(1).catch(() => { EFFECT }).then(() => { CALL });"],
    [
      "always",
      "void Promise.reject(1).then(() => {}).catch(() => { EFFECT }).then(() => { CALL });",
    ],
    ["always", "void Promise.resolve(1).finally(() => { EFFECT }).then(() => { CALL });"],
    ["maybe", 'void fetch("a").catch(() => { EFFECT }).then(() => { CALL });'],
    [
      "always",
      `void new Promise(() => { throw new Error("no"); }).catch(() => { EFFECT }).then(() => { CALL });`,
    ],
    [
      "never",
      `void new Promise<void>((resolve) => { resolve(); }).catch(() => { EFFECT }).then(() => { CALL });`,
    ],
  ],
  "jobs in the order of the queue": [
    [
      "always",
      `const act = async () => { await 0; EFFECT };
      void (async () => { void act(); await 0; await 0; CALL })();`,
    ],
    [
      "never",
      `void Promise.resolve(1).finally(() => {}).then(() => { EFFECT });
      void (async () => { await 0; await 0; CALL })();`,
    ],
    [
      "never",
      `void Promise.resolve(1).then(() => Promise.resolve(1)).then(() => { EFFECT });
      void (async () => { await 0; await 0; CALL })();`,
    ],
    [
      "always",
      `void Promise.resolve(1).then(() => 1).then(() => { EFFECT });
      void (async () => { await 0; await 0; CALL })();`,
    ],
    [
      "always",
      `const inner = async () => { await 0; EFFECT }; const outer = async () => inner();
      void (async () => { await outer(); CALL })();`,
    ],
  ],
  "a loop that waits for each value": [
    [
      "never",
      `void (async () => { await 0; await 0; await 0; EFFECT })();
      void (async () => { for await (const _ of []) break; CALL })();`,
    ],
    [
      "always",
      `void (async () => { await 0; await 0; EFFECT })();
      void (async () => { for await (const _ of [1]) { void 0; } CALL })();`,
    ],
  ],
  "an `await` on one of several paths": [
    ["always", "declare const flag: boolean; if (flag) await 0; EFFECT"],
    [
      "always",
      `declare const flag: boolean, other: boolean; if (flag) await 0; EFFECT
      if (!other) await (async () => { await 0; })();`,
    ],
    [
      "always",
      `export async function act(flags: boolean[]) {
        if (flags[0]) return; await 0; EFFECT if (flags[1]) return; await 0; CALL }`,
    ],
    ["maybe", "declare const flag: boolean; if (flag) { await 0; EFFECT }"],
    [
      "never",
      `declare const flag: boolean; const act = async () => { if (flag) await 0; else return; EFFECT };
      void act(); CALL`,
    ],
  ],
  "a `var` that one of several paths declares": [
    [
      "maybe",
      "declare const flag: boolean; if (flag) { var late: number | undefined = 1; } if (late) { EFFECT }",
    ],
    [
      "never",
      "declare const flag: boolean; if (flag) { var late: number | undefined = 0; } if (late) { EFFECT }",
    ],
  ],
  "a part of an optional chain": [
    [
      "never",
      `const log = null as { write(text: string): void } | null;
      log?.write((() => { EFFECT return "a"; })());`,
    ],
    [
      "never",
      `const log = undefined as { file: { write(text: string): void } } | undefined;
      log?.file.write((() => { EFFECT return "a"; })());`,
    ],
    [
      "never",
      `const box = null as Record<string, number> | null;
      box?.[(() => { EFFECT return "a"; })()];`,
    ],
    [
      "never",
      "const act = undefined as ((_: unknown) => void) | undefined; act?.((() => { EFFECT })());",
    ],
    ["always", "const act = (_: unknown) => {}; act?.((() => { EFFECT })());"],
    [
      "always",
      `const box = {} as { act?(_: unknown): number };
      box.act?.(1); [box.act?.((() => 1)()), (() => { EFFECT })()];`,
    ],
    ["always", "const box = { act() { EFFECT } } as { act(): void } | null; (box?.act)!();"],
    [
      "maybe",
      `declare const flag: boolean; const box = flag ? { act: (_: unknown) => {} } : null;
      box?.act((() => { EFFECT })());`,
    ],
    ["maybe", 'document.querySelector("a")?.setAttribute("id", (() => { EFFECT return "a"; })());'],
    [
      "never",
      "const box = null as { id?: 1 } | null; delete box?.[(() => { EFFECT return 'id' as const; })()];",
    ],
  ],
  "a case of a switch": [
    ["maybe", "declare const n: number; switch (n) { case 1: break; default: EFFECT }"],
    ["never", "switch (1 as number) { case 1: break; case 2: EFFECT }"],
    ["always", "switch (1 as number) { case 1: { if (true) break; } case 2: break; } EFFECT"],
    ["always", "for (const n of [1, 2]) { switch (n) { case 1: continue; case 2: EFFECT } }"],
    ["always", "switch (1 as number) { case 1: void 0; case 2: EFFECT }"],
  ],
  "a statement of a `try` block that can throw": [
    ["maybe", "declare const config: any; try { config.view.mode; EFFECT } catch {}"],
    ["maybe", "declare const config: { mode: string }; try { void config.mode; EFFECT } catch {}"],
    ["maybe", "declare const ready: Promise<void>; try { await ready; EFFECT } catch {}"],
    ["maybe", "declare const Check: new () => object; try { new Check; EFFECT } catch {}"],
    ["maybe", "declare function sql(_: unknown): void; try { sql`a`; EFFECT } catch {}"],
    [
      "maybe",
      "declare const list: number[]; try { const [first] = list; void first; EFFECT } catch {}",
    ],
    ["maybe", "declare const list: number[]; try { void [...list]; EFFECT } catch {}"],
    ["maybe", "declare const list: any; try { for (const _ of list); EFFECT } catch {}"],
    ["maybe", 'declare const box: any; try { "id" in box; EFFECT } catch {}'],
    ["maybe", "declare const box: any; let id; try { ({ id } = box); EFFECT } catch {} void id;"],
    ["maybe", "declare const box: any; try { box.id = 1; EFFECT } catch {}"],
    [
      "always",
      `let size = 0; try { size = 1; const add = () => 1, names = ["a", { size }]; void [add, names];
      if (!size) size = 1; EFFECT } catch {}`,
    ],
    ["always", 'try { element.id = "a"; void element.id; EFFECT } catch {}'],
    ["always", "const box = { on: true }; try { box.on = false; EFFECT } catch {}"],
    ["always", "const list: number[] = []; try { list.push(1); EFFECT } catch {}"],
    [
      "maybe",
      `declare function check(): void; let act = () => { EFFECT };
      const undo = act; try { act = () => {}; check(); act = undo; check(); act = () => {}; } catch {} act();`,
    ],
    [
      "always",
      `declare function check(): void;
      const act = () => { try { check(); EFFECT return true; } catch { EFFECT return false; } }; act();`,
    ],
  ],
  "a default value": [
    [
      "maybe",
      "declare const box: { act?: () => void }; const { act = () => { EFFECT } } = box; act();",
    ],
    [
      "maybe",
      "declare const box: { id?: number }; const { id = (() => { EFFECT return 1; })() } = box; void id;",
    ],
    ["always", "const { id = (() => { EFFECT return 1; })() }: { id?: number } = {}; void id;"],
    [
      "never",
      "const { id = (() => { EFFECT return 1; })() }: { id?: number } = { id: 0 }; void id;",
    ],
    ["never", "const act = (id = (() => { EFFECT return 1; })()) => id; act(1);"],
    ["maybe", "export function act(id = (() => { EFFECT return 1; })()) { void id; CALL }"],
    [
      "never",
      "const { id = (() => { EFFECT return 1; })() }: { id: number | null } = { id: null }; void id;",
    ],
  ],
  "the target of an assignment": [
    [
      "always",
      `const first: { act: () => void } = { act: () => {} }; let box = first;
      box.act = ((box = { act: () => {} }), () => { EFFECT }); first.act();`,
    ],
  ],
  "a `finally` block": [
    ["always", "function act() { try { return 1; } finally { EFFECT } } act();"],
    [
      "always",
      `declare const flag: boolean;
      function act() { try { if (flag) return 1; return 2; } finally { EFFECT } } act();`,
    ],
    ["always", "for (const _ of [1]) { try { continue; } finally { EFFECT } }"],
    ["always", 'try { try { throw new Error("no"); } finally { EFFECT } } catch {}'],
    [
      "always",
      'try { try { throw new Error("no"); } catch { throw new Error("no"); } finally { EFFECT } } catch {}',
    ],
    [
      "never",
      `function act() { for (;;) { try { return; } finally { break; } EFFECT } }
      act();`,
    ],
    [
      "always",
      `function act() { for (;;) { try { return; } finally { break; } } EFFECT }
      act();`,
    ],
    ["never", "outer: { try { break outer; } finally { void 0; } EFFECT }"],
  ],
};

const call = "element.getHTML();";
const element = 'const element: Element = document.createElement("div");';
const install = 'element.getHTML = () => "local";';
const restore = 'Reflect.deleteProperty(element, "getHTML");';

const cases = Object.entries(programs).flatMap(([topic, rows]) =>
  rows.map(([runs, program]) => ({ topic, runs, program })),
);
/** Whether the call can reach the method of the platform, for each program that ran. */
let isNative: boolean[];

beforeAll(async () => {
  const sources = cases.flatMap(({ program }) => {
    const text = program.includes("CALL")
      ? program.replace("CALL", `\n${call}\n`)
      : `${program}\n${call}`;
    return [
      [element, text.replaceAll("EFFECT", install)].join("\n"),
      [element, install, text.replaceAll("EFFECT", restore)].join("\n"),
    ];
  });
  const found = await lintTypedPrograms(sources, {
    available: reportingPolicyFor("gethtml"),
    includeWebApis: { preset: "type-aware", only: ["gethtml"] },
    includeJsBuiltins: false,
  });
  isNative = found.map((messages, index) => {
    const at = sources[index].split("\n").indexOf(call) + 1;
    return messages.some(({ line, message }) => line === at && message.includes("gethtml"));
  });
});

describe.each(Object.keys(programs))("an effect behind %s", (topic) => {
  it.each(cases.filter((it) => it.topic === topic))("$runs: $program", (item) => {
    const index = cases.indexOf(item) * 2;
    expect({ install: isNative[index], undo: isNative[index + 1] }).toEqual({
      install: item.runs !== "always",
      undo: item.runs !== "never",
    });
  });
});
