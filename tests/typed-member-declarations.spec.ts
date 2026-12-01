import { promises as fs } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import {
  compatYearPolicyMessage,
  reportingPolicyFor,
  reportingPolicyForCompat,
} from "./utils/policy";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

function domLibrary(declarations: string) {
  return {
    "node_modules/@typescript/lib-dom/package.json":
      '{"name":"@typescript/lib-dom","types":"index.d.ts"}',
    "node_modules/@typescript/lib-dom/index.d.ts": declarations,
  };
}

it("reports platform members declared in a dependency, a derived interface or an intersection", async () => {
  const declarations = `
    import "metrics";
    declare const timing: PerformanceNavigationTiming;
    declare const optional: PerformanceNavigationTiming | undefined;
    type WithReasons = PerformanceNavigationTiming & { notRestoredReasons?: unknown };
    type Nested = PerformanceNavigationTiming & ({ marker: true } & ({ notRestoredReasons?: unknown }));
    type Simplified = PerformanceNavigationTiming & ({} & { notRestoredReasons?: unknown });
    interface Extended extends PerformanceNavigationTiming { notRestoredReasons?: unknown; }
    declare const extended: Extended;
    interface Extra { notRestoredReasons?: unknown; }
    declare const extra: Extra;
    declare const annotatedPatch: { notRestoredReasons: string };
    class Custom extends PerformanceNavigationTiming { notRestoredReasons = "custom"; }
    class Merged extends PerformanceNavigationTiming {}
    interface Merged { notRestoredReasons?: unknown; }
    class Inherited extends PerformanceNavigationTiming {}
    interface HTMLCustomTiming extends PerformanceNavigationTiming { notRestoredReasons: string; }
    declare var HTMLCustomTiming: { new(): HTMLCustomTiming; prototype: HTMLCustomTiming };
    declare const lookalike: { activationStart: number; notRestoredReasons?: unknown };
    declare const event: Event;
  `;
  const cases = [
    ["timing.activationStart", "activationStart", "speculation-rules"],
    ["optional?.activationStart", "activationStart", "speculation-rules"],
    ["new Inherited().activationStart", "activationStart", "speculation-rules"],
    [
      "(timing as WithReasons).notRestoredReasons",
      "notRestoredReasons",
      "bfcache-blocking-reasons",
    ],
    ["(timing as Nested).notRestoredReasons", "notRestoredReasons", "bfcache-blocking-reasons"],
    ["(timing as Simplified).notRestoredReasons", "notRestoredReasons", "bfcache-blocking-reasons"],
    ["extended['notRestoredReasons']", "notRestoredReasons", "bfcache-blocking-reasons"],
    ["extra.notRestoredReasons"],
    ["lookalike.activationStart"],
    ["new Custom().notRestoredReasons"],
    ["new Merged().notRestoredReasons"],
    ["new HTMLCustomTiming().notRestoredReasons"],
    ["Object.assign(timing, { notRestoredReasons: 'custom' }).notRestoredReasons"],
    ["Object.assign(timing, annotatedPatch).notRestoredReasons"],
    ["Object.assign(timing, extra).notRestoredReasons"],
    ["(event as Event & { activationStart: number }).activationStart"],
  ] as const;
  const fixture = await createTypedFixture(
    [declarations, ...cases.map(([expression]) => `void (${expression});`)].join("\n"),
    {
      lib: ["ES2022", "DOM"],
      libReplacement: true,
      files: {
        ...domLibrary(`
          interface Event {}
          interface PerformanceNavigationTiming {}
          declare var PerformanceNavigationTiming: {
            prototype: PerformanceNavigationTiming;
            new (): PerformanceNavigationTiming;
          };
        `),
        "node_modules/metrics/index.d.ts": `
          declare global { interface PerformanceNavigationTiming { activationStart?: number; } }
          export {};
        `,
      },
    },
  );
  try {
    const program = ts.createProgram([fixture.samplePath], {
      ...fixture.compilerOptions,
      skipLibCheck: false,
      skipDefaultLibCheck: true,
    });
    expect(
      ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    ).toEqual([]);
    const features = ["speculation-rules", "bfcache-blocking-reasons"];
    const available = reportingPolicyFor(...features);
    const messages = await lintTypedFixture(fixture, {
      available,
      includeWebApis: { preset: "type-aware", only: features },
      includeJsBuiltins: false,
    });
    const firstLine = declarations.split("\n").length + 1;
    expect(messages.map(({ line, message }) => [line, message])).toEqual(
      cases.flatMap((row, index) => {
        if (row.length === 1) return [];
        const [, member, feature] = row;
        return [
          [
            firstLine + index,
            compatYearPolicyMessage(
              feature,
              `api.PerformanceNavigationTiming.${member}`,
              available,
              `The '${member}' member of PerformanceNavigationTiming instances`,
            ),
          ],
        ];
      }),
    );
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it("distinguishes a platform member from a property supplied by an unrelated library type", async () => {
  const fixture = await createTypedFixture(
    [
      "declare const element: HTMLInputElement;",
      "declare const settings: CanvasRenderingContext2DSettings;",
      "declare const mixed: HTMLInputElement & CanvasRenderingContext2DSettings;",
      "mixed.alpha;",
      "Object.assign(element, settings).alpha;",
      "(element as HTMLInputElement & { alpha: boolean }).alpha;",
    ].join("\n"),
    {
      lib: ["ES2022", "DOM"],
      libReplacement: true,
      files: domLibrary(`
        interface HTMLInputElement {}
        interface CanvasRenderingContext2DSettings { alpha?: boolean; }
      `),
    },
  );
  try {
    const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
    expect(ts.getPreEmitDiagnostics(program)).toEqual([]);
    const feature = "input-color-alpha";
    const key = "api.HTMLInputElement.alpha";
    const available = reportingPolicyForCompat(feature, key);
    const messages = await lintTypedFixture(fixture, {
      available,
      includeWebApis: { preset: "type-aware", only: [feature] },
      includeJsBuiltins: false,
    });
    expect(messages.map(({ line, message }) => [line, message])).toEqual([
      [
        6,
        compatYearPolicyMessage(
          feature,
          key,
          available,
          "The 'alpha' member of HTMLInputElement instances",
        ),
      ],
    ]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it("does not report compatibility labels as Web API properties", async () => {
  const fixture = await createTypedFixture(`
    declare global {
      interface AbortSignal { abort_event: boolean; }
      interface ImageData { worker_support: boolean; }
      interface DOMTokenList { remove_duplicates: boolean; }
      interface ReadableStream<R> { transferable: boolean; }
    }
    declare var signal: AbortSignal, pixels: ImageData, tokens: DOMTokenList, stream: ReadableStream;
    signal.abort_event;
    pixels.worker_support;
    tokens.remove_duplicates;
    stream.transferable;
  `);
  try {
    const program = ts.createProgram([fixture.samplePath], {
      ...fixture.compilerOptions,
      skipLibCheck: false,
      skipDefaultLibCheck: true,
    });
    expect(
      ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    ).toEqual([]);
    expect(
      await lintTypedFixture(fixture, {
        available: 0,
        includeWebApis: { preset: "type-aware" },
        includeJsBuiltins: false,
      }),
    ).toEqual([]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it("reports Web IDL collection members supplied by the program", async () => {
  const fixture = await createTypedFixture(
    [
      "declare global {",
      "  interface FormData { entries(): IterableIterator<unknown>; }",
      "  interface ReadableStream<R> { [Symbol.asyncIterator](): AsyncIterator<R>; }",
      "}",
      "declare const form: FormData, stream: ReadableStream<string>;",
      "form.entries();",
      "stream[Symbol.asyncIterator]();",
      'declare const label: ReadableStream<string> & { "@@asyncIterator"(): void };',
      'label["@@asyncIterator"]();',
      "declare const localKey: unique symbol;",
      "declare const custom: ReadableStream<string> & { [localKey](): void };",
      "custom[localKey]();",
    ].join("\n"),
    {
      lib: ["ES2022", "DOM"],
      libReplacement: true,
      files: domLibrary("interface FormData {}\ninterface ReadableStream<R> {}"),
    },
  );
  try {
    const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
    expect(ts.getPreEmitDiagnostics(program)).toEqual([]);
    const messages = await lintTypedFixture(fixture, {
      available: 2017,
      includeWebApis: { preset: "type-aware", only: ["xhr", "async-iterable-streams"] },
      includeJsBuiltins: false,
    });
    expect(messages.map(({ line, message }) => [line, message])).toEqual([
      [
        6,
        compatYearPolicyMessage(
          "xhr",
          "api.FormData.entries",
          2017,
          "The 'entries' member of FormData instances",
        ),
      ],
      [
        7,
        compatYearPolicyMessage(
          "async-iterable-streams",
          "api.ReadableStream.@@asyncIterator",
          2017,
          "The '[Symbol.asyncIterator]' member of ReadableStream instances",
        ),
      ],
    ]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it.each([
  ["before", ""],
  ["after", "readonly activationStart: number;"],
])("keeps a merged declaration visible %s the standard library adds it", async (_when, member) => {
  const fixture = await createTypedFixture(
    [
      "declare global { interface PerformanceNavigationTiming { readonly activationStart: number; } }",
      "interface NavigationEntry extends PerformanceNavigationTiming {}",
      "declare const entry: NavigationEntry;",
      "entry.activationStart;",
    ].join("\n"),
    {
      lib: ["ES2022", "DOM"],
      libReplacement: true,
      files: domLibrary(`interface PerformanceNavigationTiming { ${member} }`),
    },
  );
  try {
    const program = ts.createProgram([fixture.samplePath], {
      ...fixture.compilerOptions,
      skipLibCheck: false,
    });
    expect(ts.getPreEmitDiagnostics(program)).toEqual([]);
    const feature = "speculation-rules";
    const key = "api.PerformanceNavigationTiming.activationStart";
    const available = reportingPolicyForCompat(feature, key);
    const messages = await lintTypedFixture(fixture, {
      available,
      includeWebApis: { preset: "type-aware", only: [feature] },
      includeJsBuiltins: false,
    });
    expect(messages.map(({ line, message }) => [line, message])).toEqual([
      [
        4,
        compatYearPolicyMessage(
          feature,
          key,
          available,
          "The 'activationStart' member of PerformanceNavigationTiming instances",
        ),
      ],
    ]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});
