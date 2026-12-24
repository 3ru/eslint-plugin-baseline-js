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

const libraryStates = [
  ["before the standard library declares them", ""],
  [
    "after the standard library declares them",
    "readonly activationStart: number; readonly notRestoredReasons: unknown;",
  ],
] as const;

it.each(libraryStates)(
  "reports described platform members and skips program-defined ones %s",
  async (_state, libraryMembers) => {
    const declarations = `
    import "metrics";
    declare const timing: PerformanceNavigationTiming;
    declare const optional: PerformanceNavigationTiming | undefined;
    type Reasons = { readonly notRestoredReasons: unknown };
    const customReasons: Reasons = { notRestoredReasons: "custom" };
    class Brand { marker = true; }
    interface NamedReasons { readonly notRestoredReasons: unknown; }
    declare const named: NamedReasons;
    type With<Target, Members> = Target & Members;
    type Nested = PerformanceNavigationTiming & ({ marker: true } & ({ readonly notRestoredReasons: unknown }));
    type Simplified = PerformanceNavigationTiming & ({} & { readonly notRestoredReasons: unknown });
    interface Extended extends PerformanceNavigationTiming { readonly notRestoredReasons: unknown; }
    declare const extended: Extended;
    interface Companion extends PerformanceNavigationTiming { readonly notRestoredReasons: unknown; }
    declare const Companion: { from(entry: PerformanceNavigationTiming): Companion };
    declare const companion: Companion;
    interface Entry extends PerformanceNavigationTiming {}
    declare const entry: Entry;
    class Inherited extends PerformanceNavigationTiming {}
    class Custom extends PerformanceNavigationTiming { notRestoredReasons = "custom"; }
    declare const picked: PerformanceNavigationTiming & Pick<Custom, "notRestoredReasons">;
    class Merged extends PerformanceNavigationTiming {}
    interface Merged { readonly notRestoredReasons: unknown; }
    interface HTMLCustomTiming extends PerformanceNavigationTiming { notRestoredReasons: string; }
    declare var HTMLCustomTiming: { new(): HTMLCustomTiming; prototype: HTMLCustomTiming };
    interface HTMLGeneratedTiming extends NamedReasons, PerformanceNavigationTiming {}
    declare var HTMLGeneratedTiming: { new(): HTMLGeneratedTiming; prototype: HTMLGeneratedTiming };
    class Announced extends PerformanceNavigationTiming {}
    interface Announced extends NamedReasons {}
    class GenericAnnounced<T> extends PerformanceNavigationTiming { declare marker: T; }
    interface GenericAnnounced<T> extends NamedReasons {}
    type Constructor<T> = new (...args: any[]) => T;
    function Reasoned<T extends Constructor<PerformanceNavigationTiming>>(Base: T) {
      class ReasonedTiming extends Base {
        notRestoredReasons = "custom";
        read() { return this.notRestoredReasons; }
      }
      return ReasonedTiming;
    }
    function ReasonedInline<T extends Constructor<PerformanceNavigationTiming>>(Base: T) {
      return class extends Base {
        notRestoredReasons = "custom";
        read() { return this.notRestoredReasons; }
      };
    }
    interface GeneratedProps { readonly notRestoredReasons: unknown; focus(): void; }
    interface HTMLOmittedTiming extends Omit<GeneratedProps, "focus">, PerformanceNavigationTiming {}
    declare var HTMLOmittedTiming: { new(): HTMLOmittedTiming; prototype: HTMLOmittedTiming };
    type WithProperties<Properties> = { [Name in keyof Properties]: Properties[Name] };
    interface EntryReasons extends PerformanceEntry { readonly notRestoredReasons: unknown; }
    interface OpenReasons extends Record<string, unknown> { readonly notRestoredReasons: unknown; }
    enum Flags { activationStart, notRestoredReasons }
    declare const flagged: PerformanceNavigationTiming & typeof Flags;
    function selfAssigned() {}
    selfAssigned.notRestoredReasons = selfAssigned;
    function castAssigned() {}
    castAssigned.notRestoredReasons = castAssigned as typeof castAssigned & { readonly tag: true };
    namespace Outer.notRestoredReasons { export const marker = true; }
    declare const lookalike: { activationStart: number; notRestoredReasons: unknown };
    declare const event: Event;
  `;
    const activationStart = ["activationStart", "speculation-rules"] as const;
    const notRestoredReasons = ["notRestoredReasons", "bfcache-blocking-reasons"] as const;
    const cases = [
      ["timing.activationStart", ...activationStart],
      ["optional?.activationStart", ...activationStart],
      ["entry.activationStart", ...activationStart],
      ["new Inherited().activationStart", ...activationStart],
      [
        "(timing as PerformanceNavigationTiming & { readonly activationStart: number }).activationStart",
        ...activationStart,
      ],
      [
        "(timing as PerformanceNavigationTiming & { readonly notRestoredReasons: unknown }).notRestoredReasons",
        ...notRestoredReasons,
      ],
      [
        "(timing as PerformanceNavigationTiming & Reasons).notRestoredReasons",
        ...notRestoredReasons,
      ],
      [
        "(timing as PerformanceNavigationTiming & NamedReasons).notRestoredReasons",
        ...notRestoredReasons,
      ],
      [
        "(timing as With<PerformanceNavigationTiming, Reasons>).notRestoredReasons",
        ...notRestoredReasons,
      ],
      ["(timing as Nested).notRestoredReasons", ...notRestoredReasons],
      ["(timing as Simplified).notRestoredReasons", ...notRestoredReasons],
      ["extended['notRestoredReasons']", ...notRestoredReasons],
      ["companion.notRestoredReasons", ...notRestoredReasons],
      [
        "'notRestoredReasons' in timing ? timing.notRestoredReasons : undefined",
        ...notRestoredReasons,
      ],
      ["Object.assign(timing, { marker: true }).activationStart", ...activationStart],
      [
        '(timing as PerformanceNavigationTiming & import("./described.js").Tagged).notRestoredReasons',
        ...notRestoredReasons,
      ],
      [
        '(timing as PerformanceNavigationTiming & Parameters<typeof import("./described.js").configure>[0]).notRestoredReasons',
        ...notRestoredReasons,
      ],
      [
        '(timing as PerformanceNavigationTiming & Parameters<typeof import("./described.js").each>[0][number]).notRestoredReasons',
        ...notRestoredReasons,
      ],
      [
        "(timing as PerformanceNavigationTiming & EntryReasons).notRestoredReasons",
        ...notRestoredReasons,
      ],
      [
        "(timing as PerformanceNavigationTiming & OpenReasons).notRestoredReasons",
        ...notRestoredReasons,
      ],
      [
        "(new Inherited() as Inherited & Partial<PerformanceNavigationTiming>).activationStart",
        ...activationStart,
      ],
      ["named.notRestoredReasons"],
      ["lookalike.activationStart"],
      ["new Custom().notRestoredReasons"],
      ["picked.notRestoredReasons"],
      ["(new Inherited() as Inherited & Reasons).notRestoredReasons", ...notRestoredReasons],
      ["(new Inherited() as Reasons & Inherited).notRestoredReasons", ...notRestoredReasons],
      ["new Merged().notRestoredReasons", ...notRestoredReasons],
      ["new HTMLCustomTiming().notRestoredReasons"],
      ["new HTMLGeneratedTiming().notRestoredReasons"],
      ["new Announced().notRestoredReasons", ...notRestoredReasons],
      ["new GenericAnnounced<string>().notRestoredReasons", ...notRestoredReasons],
      ["new (Reasoned(PerformanceNavigationTiming))().notRestoredReasons"],
      ["new (ReasonedInline(PerformanceNavigationTiming))().notRestoredReasons"],
      ["new HTMLOmittedTiming().notRestoredReasons"],
      [
        "(new Inherited() as Inherited & Partial<NamedReasons>).notRestoredReasons",
        ...notRestoredReasons,
      ],
      [
        "(new Inherited() as Inherited & WithProperties<{ notRestoredReasons: string }>).notRestoredReasons",
        ...notRestoredReasons,
      ],
      [
        "(new Inherited() as Inherited & Record<'notRestoredReasons', unknown>).notRestoredReasons",
        ...notRestoredReasons,
      ],
      ["flagged.notRestoredReasons"],
      ["(timing as PerformanceNavigationTiming & typeof selfAssigned).notRestoredReasons"],
      ["(timing as PerformanceNavigationTiming & typeof castAssigned).notRestoredReasons"],
      ["(timing as PerformanceNavigationTiming & typeof Outer).notRestoredReasons"],
      [
        '(timing as PerformanceNavigationTiming & typeof import("./described.js").Redeclared).notRestoredReasons',
      ],
      [
        "(timing as PerformanceNavigationTiming & Reasons & Brand).notRestoredReasons",
        ...notRestoredReasons,
      ],
      ["Object.assign(timing, named).notRestoredReasons"],
      ["Object.assign(timing, customReasons).notRestoredReasons"],
      ["Object.assign(timing, { notRestoredReasons: 'custom' }).notRestoredReasons"],
      ["(event as Event & { activationStart: number }).activationStart"],
    ] as const;
    const fixture = await createTypedFixture(
      [declarations, ...cases.map(([expression]) => `void (${expression});`)].join("\n"),
      {
        lib: ["ES2022", "DOM"],
        libReplacement: true,
        allowJs: true,
        files: {
          "described.js": `
          /**
           * @typedef {Object} Tagged
           * @property {unknown} notRestoredReasons
           */
          /**
           * @param {Object} options
           * @param {unknown} options.notRestoredReasons
           */
          export function configure(options) {}
          /**
           * @param {Object[]} entries
           * @param {unknown} entries[].notRestoredReasons
           */
          export function each(entries) {}
          var Redeclared = {};
          var Redeclared = Object.defineProperty(Redeclared, "notRestoredReasons", {
            value: 1,
            enumerable: true,
          });
          export { Redeclared };
        `,
          ...domLibrary(`
          interface Event {}
          interface PerformanceEntry {}
          interface PerformanceNavigationTiming extends PerformanceEntry { ${libraryMembers} }
          declare var PerformanceNavigationTiming: {
            prototype: PerformanceNavigationTiming;
            new (): PerformanceNavigationTiming;
          };
        `),
          "node_modules/metrics/index.d.ts": `
          declare global { interface PerformanceNavigationTiming { readonly activationStart: number; } }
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
      const available = Math.min(
        ...[activationStart, notRestoredReasons].map(([member, feature]) =>
          reportingPolicyForCompat(feature, `api.PerformanceNavigationTiming.${member}`),
        ),
      );
      const messages = await lintTypedFixture(fixture, {
        available,
        includeWebApis: { preset: "type-aware", only: features },
        includeJsBuiltins: false,
      });
      const firstLine = declarations.split("\n").length + 1;
      expect(
        messages.map(({ line, message }) => [cases[line - firstLine]?.[0] ?? line, message]),
      ).toEqual(
        cases.flatMap((row) => {
          if (row.length === 1) return [];
          const [expression, member, feature] = row;
          return [
            [
              expression,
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
  },
);

const alphaStatements: ReadonlyArray<readonly [string, ("described" | "declared")?]> = [
  ["declare const element: HTMLInputElement;"],
  ["declare const settings: CanvasRenderingContext2DSettings;"],
  ["declare const mixed: HTMLInputElement & CanvasRenderingContext2DSettings;"],
  ["mixed.alpha;", "declared"],
  // The native setter takes the copied value.
  ["Object.assign(element, settings).alpha;", "described"],
  ["(element as HTMLInputElement & { alpha: boolean }).alpha;", "described"],
  ["declare global { interface ImageBitmapOptions { alpha?: boolean; } }"],
  ["declare const augmented: HTMLInputElement & ImageBitmapOptions;"],
  ["augmented.alpha;", "declared"],
  ["declare const indexed: HTMLInputElement & Record<string, unknown>;"],
  ["indexed.alpha;", "declared"],
  ["interface TargetedEvent extends Event, EventTarget { alpha: boolean; }"],
  ["declare const targeted: HTMLInputElement & TargetedEvent;"],
  ["targeted.alpha;", "declared"],
  ["interface OwnEvent extends Event {}"],
  ["interface IndirectEvent extends OwnEvent, EventTarget { alpha: boolean; }"],
  ["declare const indirect: HTMLInputElement & IndirectEvent;"],
  ["indirect.alpha;", "declared"],
  [
    "declare const withLiteral: HTMLInputElement & CanvasRenderingContext2DSettings & { alpha: boolean };",
  ],
  ["withLiteral.alpha;", "declared"],
  ["interface Crossed extends TargetedEvent, HTMLInputElement {}"],
  ["declare const crossed: Crossed;"],
  ["crossed.alpha;", "declared"],
  ["type AliasedEvent = Event & { alpha: boolean };"],
  ["declare const aliased: HTMLInputElement & AliasedEvent;"],
  ["aliased.alpha;", "described"],
  [
    "interface Restated extends HTMLInputElement, CanvasRenderingContext2DSettings { alpha: boolean; }",
  ],
  ["declare const restated: Restated;"],
  ["restated.alpha;", "described"],
  ["class Opener extends Event { alpha = true; }"],
  ["declare const picked: HTMLInputElement & Pick<Opener, 'alpha'>;"],
  ["picked.alpha;"],
  ["const defaults = { alpha: true };"],
  ["type Defaults = typeof defaults;"],
  ["interface Widget extends HTMLInputElement, Defaults {}"],
  ["declare var Widget: { new (): Widget };"],
  ["new Widget().alpha;"],
  ['import "input-types";'],
];

it.each([
  ["before the native interface declares the member", "", "", false],
  ["after a dependency declares the member", "", "alpha: boolean;", true],
  ["after the standard library declares the member", "alpha: boolean;", "", true],
] as const)(
  "distinguishes a platform member from an undeclared name and from a property of an unrelated library type %s",
  async (_state, libraryMembers, dependencyMembers, declared) => {
    const fixture = await createTypedFixture(
      alphaStatements.map(([statement]) => statement).join("\n"),
      {
        lib: ["ES2022", "DOM"],
        libReplacement: true,
        files: {
          ...domLibrary(`
            interface Event {}
            declare var Event: { prototype: Event; new (): Event };
            interface EventTarget {}
            interface HTMLInputElement extends EventTarget { ${libraryMembers} }
            interface CanvasRenderingContext2DSettings { alpha?: boolean; }
            interface ImageBitmapOptions {}
          `),
          "node_modules/input-types/index.d.ts": `
            declare global { interface HTMLInputElement { ${dependencyMembers} } }
            export {};
          `,
        },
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
      const message = compatYearPolicyMessage(
        feature,
        key,
        available,
        "The 'alpha' member of HTMLInputElement instances",
      );
      expect(
        messages.map(({ line, message }) => [alphaStatements[line - 1]?.[0], message]),
      ).toEqual(
        alphaStatements.flatMap(([statement, reports]) =>
          reports === "described" || (reports === "declared" && declared)
            ? [[statement, message]]
            : [],
        ),
      );
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true });
    }
  },
);

it("does not report compatibility labels as Web API properties", async () => {
  const fixture = await createTypedFixture(`
    declare global {
      interface AbortSignal { abort_event: boolean; }
      interface ImageData { worker_support: boolean; }
      interface DOMTokenList { remove_duplicates: boolean; }
      interface ReadableStream<R> { transferable: boolean; }
      interface PerformancePaintTiming { "first-paint": number; }
    }
    declare var signal: AbortSignal, pixels: ImageData, tokens: DOMTokenList, stream: ReadableStream;
    declare var paint: PerformancePaintTiming;
    signal.abort_event;
    pixels.worker_support;
    tokens.remove_duplicates;
    stream.transferable;
    paint["first-paint"];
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

it("abstains when two unrelated standard-library interfaces own the member", async () => {
  const statements = [
    "declare global {",
    "  interface Collection { entries(): IterableIterator<unknown>; }",
    "  interface FormData extends Collection {}",
    "  interface Headers extends Collection {}",
    "}",
    "declare var form: FormData, headers: Headers;",
    "form.entries();",
    "headers.entries();",
    "form.keys();",
    "declare var both: FormData & Headers;",
    "both.entries();",
    "both.keys();",
    "interface OwnHeaders extends Headers {}",
    "declare var deeper: FormData & OwnHeaders;",
    "deeper.entries();",
    "declare var midiPort: MIDIPort, agentPort: MIDIPort & Navigator;",
    "midiPort.connection;",
    "agentPort.connection;",
  ];
  const fixture = await createTypedFixture(statements.join("\n"), {
    lib: ["ES2022", "DOM"],
    libReplacement: true,
    files: domLibrary(`
      interface FormData { keys(): IterableIterator<string>; }
      interface Headers {}
      interface MIDIPort { readonly connection: string; }
      interface Navigator {}
    `),
  });
  try {
    const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
    expect(
      ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    ).toEqual([]);
    const messages = await lintTypedFixture(fixture, {
      available: 0,
      includeWebApis: { preset: "type-aware", only: ["xhr", "fetch", "web-midi"] },
      includeJsBuiltins: false,
    });
    expect(messages.map(({ line }) => statements[line - 1])).toEqual([
      "form.entries();",
      "headers.entries();",
      "form.keys();",
      "midiPort.connection;",
    ]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it("reports a compatibility label that the standard library declares", async () => {
  const fixture = await createTypedFixture(
    "declare const stream: ReadableStream<string>;\nstream.transferable;",
    {
      lib: ["ES2022", "DOM"],
      libReplacement: true,
      files: domLibrary("interface ReadableStream<R> { readonly transferable: boolean; }"),
    },
  );
  try {
    const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
    expect(
      ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    ).toEqual([]);
    const feature = "transferable-streams";
    const key = "api.ReadableStream.transferable";
    const available = reportingPolicyForCompat(feature, key);
    const messages = await lintTypedFixture(fixture, {
      available,
      includeWebApis: { preset: "type-aware", only: [feature] },
      includeJsBuiltins: false,
    });
    expect(messages.map(({ line, message }) => [line, message])).toEqual([
      [
        2,
        compatYearPolicyMessage(
          feature,
          key,
          available,
          "The 'transferable' member of ReadableStream instances",
        ),
      ],
    ]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it.each([
  {
    shape: "a hyphenated member that Web IDL lists",
    declaration: 'interface CSSPositionTryDescriptors { "align-self": string; }',
    access: 'declare const descriptors: CSSPositionTryDescriptors;\ndescriptors["align-self"];',
    feature: "anchor-positioning",
    key: "api.CSSPositionTryDescriptors.align-self",
    subject: "The 'align-self' member of CSSPositionTryDescriptors instances",
  },
  {
    shape: "a member that a dependency adds to a mixin of the standard library",
    declaration: "interface WebGLRenderingContextBase { makeXRCompatible(): Promise<void>; }",
    access: "declare const gl: WebGLRenderingContext;\ngl.makeXRCompatible();",
    feature: "webxr-device",
    key: "api.WebGLRenderingContext.makeXRCompatible",
    subject: "The 'makeXRCompatible' member of WebGLRenderingContext instances",
  },
  {
    shape: "a member that a native interface inherits from a program interface",
    declaration:
      "interface NavigatorUA { readonly userAgentData: unknown; } interface WorkerNavigator extends NavigatorUA {}",
    access: "declare const worker: WorkerNavigator;\nworker.userAgentData;",
    feature: "ua-client-hints",
    key: "api.WorkerNavigator.userAgentData",
    subject: "The 'userAgentData' member of WorkerNavigator instances",
  },
  {
    shape: "a member that a subclass inherits from a program interface behind its native base",
    declaration:
      "interface NavigatorUA { readonly userAgentData: unknown; } interface WorkerNavigator extends NavigatorUA {}",
    access: "class Reader extends WorkerNavigator {}\nnew Reader().userAgentData;",
    feature: "ua-client-hints",
    key: "api.WorkerNavigator.userAgentData",
    subject: "The 'userAgentData' member of WorkerNavigator instances",
  },
  {
    shape: "a library member that the program also merged into a base interface",
    declaration: "interface HTMLElement { closedBy: string; }",
    access: "declare const dialog: HTMLElement & HTMLDialogElement;\ndialog.closedBy;",
    feature: "dialog-closedby",
    key: "api.HTMLDialogElement.closedBy",
    subject: "The 'closedBy' member of HTMLDialogElement instances",
  },
  {
    shape: "a member that the native interface declares over a class base from a types package",
    declaration:
      "class NodeDialog { closedBy: string; } interface HTMLDialogElement extends NodeDialog {}",
    access: "declare const dialog: HTMLDialogElement;\ndialog.closedBy;",
    feature: "dialog-closedby",
    key: "api.HTMLDialogElement.closedBy",
    subject: "The 'closedBy' member of HTMLDialogElement instances",
  },
  {
    shape: "the member of the derived interface when an intersection also names its base",
    declaration: "interface Element { className: string; }",
    access: "declare const narrowed: Element & SVGElement;\nnarrowed.className;",
    feature: "svg-discouraged",
    key: "api.SVGElement.className",
    subject: "The 'className' member of SVGElement instances",
  },
  {
    shape: "the member of a derived interface that the receiver reaches through its own interface",
    declaration:
      "interface Element { className: string; } interface IconElement extends SVGElement {}",
    access: "declare const icon: Element & IconElement;\nicon.className;",
    feature: "svg-discouraged",
    key: "api.SVGElement.className",
    subject: "The 'className' member of SVGElement instances",
  },
  {
    shape: "a member of a base interface that the program describes for a derived interface",
    declaration: "interface Popup extends HTMLDialogElement { popover: string | null; }",
    access: "declare const popup: Popup;\npopup.popover;",
    feature: "popover",
    key: "api.HTMLElement.popover",
    subject: "The 'popover' member of HTMLElement instances",
  },
  {
    shape:
      "a member of a base interface that the program merged into the native base of a subclass",
    declaration: "interface HTMLDialogElement { popover: string | null; }",
    access: "class OwnDialog extends HTMLDialogElement {}\nnew OwnDialog().popover;",
    feature: "popover",
    key: "api.HTMLElement.popover",
    subject: "The 'popover' member of HTMLElement instances",
  },
])("reports $shape", async ({ declaration, access, feature, key, subject }) => {
  const fixture = await createTypedFixture(`declare global { ${declaration} }\n${access}`, {
    lib: ["ES2022", "DOM"],
    libReplacement: true,
    files: domLibrary(`
      interface CSSPositionTryDescriptors {}
      interface WebGLRenderingContextBase {}
      interface WebGLRenderingContext extends WebGLRenderingContextBase {}
      interface WorkerNavigator {}
      declare var WorkerNavigator: { prototype: WorkerNavigator; new (): WorkerNavigator };
      interface HTMLElement {}
      interface HTMLDialogElement extends HTMLElement { closedBy: string; }
      declare var HTMLDialogElement: { prototype: HTMLDialogElement; new (): HTMLDialogElement };
      interface Element {}
      interface SVGElement extends Element {}
    `),
  });
  try {
    const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
    expect(
      ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    ).toEqual([]);
    const available = reportingPolicyForCompat(feature, key);
    const messages = await lintTypedFixture(fixture, {
      available,
      includeWebApis: { preset: "type-aware", only: [feature] },
      includeJsBuiltins: false,
    });
    expect(messages.map(({ line, message }) => [line, message])).toEqual([
      [3, compatYearPolicyMessage(feature, key, available, subject)],
    ]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it("requires a standard library method before checking its arguments", async () => {
  const fixture = await createTypedFixture(
    `declare global {
      interface HTMLCanvasElement { getContext(id: "2d", options: { alpha: boolean }): null }
      interface WebGL2RenderingContext { getExtension(name: string): object | null }
    }
    declare const canvas: HTMLCanvasElement;
    canvas.getContext("2d", { alpha: true });
    declare const gl: WebGL2RenderingContext;
    gl.getExtension("EXT_sRGB");`,
    {
      libReplacement: true,
      files: domLibrary(`
        interface HTMLCanvasElement {}
        interface WebGLRenderingContextBase { getExtension(name: string): object | null }
        interface WebGL2RenderingContext extends WebGLRenderingContextBase {}
      `),
    },
  );
  try {
    const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
    expect(ts.getPreEmitDiagnostics(program)).toEqual([]);
    const features = ["canvas-2d-alpha", "ext-srgb"];
    const messages = await lintTypedFixture(fixture, {
      available: reportingPolicyFor(...features),
      includeWebApis: { preset: "type-aware", only: features },
    });
    expect(messages).toMatchObject([
      { line: 8, message: expect.stringContaining("Feature ID: ext-srgb.") },
    ]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it("reports collection members that the program declares on a native interface", async () => {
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
    const available = Math.min(
      reportingPolicyForCompat("xhr", "api.FormData.entries"),
      reportingPolicyForCompat("async-iterable-streams", "api.ReadableStream.@@asyncIterator"),
    );
    const messages = await lintTypedFixture(fixture, {
      available,
      includeWebApis: { preset: "type-aware", only: ["xhr", "async-iterable-streams"] },
      includeJsBuiltins: false,
    });
    expect(messages.map(({ line, message }) => [line, message])).toEqual([
      [
        6,
        compatYearPolicyMessage(
          "xhr",
          "api.FormData.entries",
          available,
          "The 'entries' member of FormData instances",
        ),
      ],
      [
        7,
        compatYearPolicyMessage(
          "async-iterable-streams",
          "api.ReadableStream.@@asyncIterator",
          available,
          "The '[Symbol.asyncIterator]' member of ReadableStream instances",
        ),
      ],
    ]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it("tells a native attribute from a module export that has its name", async () => {
  const fixture = await createTypedFixture(
    [
      'import * as helpers from "./helpers.js";',
      "declare const element: HTMLInputElement;",
      "Object.assign(element, helpers).alpha;",
      'declare const classed: HTMLInputElement & typeof import("./classes.js");',
      "classed.alpha;",
      "element.alpha;",
    ].join("\n"),
    {
      lib: ["ES2022", "DOM"],
      libReplacement: true,
      files: {
        "helpers.ts": "export function alpha() {}\n",
        "classes.ts": "export class alpha {}\n",
        ...domLibrary("interface HTMLInputElement { alpha: boolean; }"),
      },
    },
  );
  try {
    const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
    expect(
      ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    ).toEqual([]);
    const feature = "input-color-alpha";
    const key = "api.HTMLInputElement.alpha";
    const available = reportingPolicyForCompat(feature, key);
    const messages = await lintTypedFixture(fixture, {
      available,
      includeWebApis: { preset: "type-aware", only: [feature] },
      includeJsBuiltins: false,
    });
    const message = compatYearPolicyMessage(
      feature,
      key,
      available,
      "The 'alpha' member of HTMLInputElement instances",
    );
    // The native setter on line 3 takes the function, and the native getter answers the read.
    expect(messages.map(({ line, message }) => [line, message])).toEqual([
      [3, message],
      [6, message],
    ]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});
