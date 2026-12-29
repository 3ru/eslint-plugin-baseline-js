import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import parser from "@typescript-eslint/parser";
import { ESLint } from "eslint";

const ts7 = "7.1.2";
const backend = process.env.BASELINE_TEST_BACKEND ?? "classic";
const project = await mkdtemp(join(tmpdir(), "baseline-packed-"));
const manifest = join(project, "package.json");

async function install() {
  const [pack] = JSON.parse(
    execFileSync("npm", ["pack", "--pack-destination", project, "--ignore-scripts", "--json"], {
      cwd: new URL("../../", import.meta.url),
      encoding: "utf8",
    }),
  );
  await writeFile(manifest, JSON.stringify({ private: true }));
  execFileSync(
    "npm",
    [
      "install",
      "--no-save",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      `eslint@${ESLint.version}`,
      `typescript@${ts7}`,
      `./${pack.filename}`,
    ],
    { cwd: project, stdio: "inherit" },
  );

  // An @typescript/native alias does not exercise the package named "typescript"
  // that the type tracer loads relative to its own entry point.
  const entry = createRequire(manifest).resolve(pack.name);
  const esx = createRequire(entry).resolve("eslint-plugin-es-x");
  const tracer = createRequire(esx).resolve("eslint-type-tracer");
  assert.equal(createRequire(tracer)("typescript").version, ts7);
  return (await import(pathToFileURL(entry).href)).default;
}

const uses = [
  ["s.link", "html-wrapper-methods"],
  ["d.getYear", "date-get-year-set-year"],
  ["d.toGMTString", "date-to-gmt-string"],
  ["b.transfer", "transferable-arraybuffer"],
  ["b.detached", "transferable-arraybuffer"],
];
const code = [
  ...uses.map(([ref]) => `void ${ref};`),
  "export {};",
  "declare global { interface Date { getYear(): number; toGMTString(): string; } }",
  "declare const s: string, d: Date, b: ArrayBuffer;",
  "declare const item: { link: string; getYear(): number; toGMTString(): string; detached: boolean };",
  "const { link } = item;",
  "item.link; item.getYear(); item.toGMTString(); item.detached;",
].join("\n");

const modules = ["common.cts", "module.mts"];
const moduleCode = [
  "Atomics.pause();",
  "const stream = new ReadableStream<number>();",
  "declare const key: typeof Symbol.asyncIterator;",
  "Object.assign(stream, { '@@asyncIterator': () => 0 });",
  "stream[key]();",
  "Object.assign(stream, { [key]: () => 0 });",
  "stream[Symbol.asyncIterator]();",
  "const map = new Map<string, number>();",
  "declare const op: 'getOrInsert';",
  "map[op]('id', 1);",
  "Reflect.set(map, op, () => 0);",
  "map.getOrInsert('id', 1);",
].join("\n");

/**
 * @param {import("eslint").ESLint.Plugin} plugin
 * @param {import("eslint").Linter.Config[]} configs
 * @param {string[]} files
 * @param {[line: number, column: number, endColumn: number, feature: string][]} expected
 */
async function lint(plugin, configs, files, expected) {
  // The parser uses its supported compiler from this checkout. Only the packed
  // plugin and its dependencies resolve TypeScript by name from the consumer.
  const eslint = new ESLint({
    cwd: project,
    overrideConfigFile: true,
    overrideConfig: [
      {
        languageOptions: {
          parser,
          parserOptions: {
            projectService: backend === "tsgo" ? { EXPERIMENTAL_backend: "tsgo" } : true,
            disallowAutomaticSingleRunInference: true,
            tsconfigRootDir: project,
          },
        },
        plugins: { "baseline-js": plugin },
      },
      ...configs,
    ],
  });
  const results = await eslint.lintFiles(files);
  assert.deepEqual(results.map(({ filePath }) => basename(filePath)).sort(), [...files].sort());
  for (const result of results) {
    assert.equal(result.fatalErrorCount, 0, JSON.stringify(result.messages));
    assert.deepEqual(
      result.messages.map(({ ruleId, severity, line, column, endLine, endColumn, message }) => [
        ruleId,
        severity,
        line,
        column,
        endLine,
        endColumn,
        /Feature ID: (.+)\.$/.exec(message)?.[1],
      ]),
      expected.map(([line, column, endColumn, id]) => [
        "baseline-js/use-baseline",
        2,
        line,
        column,
        line,
        endColumn,
        id,
      ]),
      result.filePath,
    );
  }
}

try {
  const plugin = await install();
  await writeFile(join(project, "sample.ts"), code);
  for (const file of modules) await writeFile(join(project, file), moduleCode);
  await writeFile(
    join(project, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { target: "ESNext", strict: true, types: [], noEmit: true },
      files: ["sample.ts", ...modules],
    }),
  );
  for (const useTypes of ["off", "require"]) {
    const options = { available: 2023, includeJsBuiltins: { useTypes } };
    await lint(
      plugin,
      [{ files: ["*.ts"], rules: { "baseline-js/use-baseline": ["error", options] } }],
      ["sample.ts"],
      uses.map(([ref, id], i) => [i + 1, useTypes === "off" ? 6 : 8, 6 + ref.length, id]),
    );
  }

  // Leave file matching to each packed preset.
  await lint(plugin, plugin.configs.baseline({ available: 2023 }), modules, [
    [1, 9, 14, "atomics-pause"],
  ]);
  await lint(plugin, [plugin.configs["recommended-ts"]({ available: 2023 })], modules, [
    [1, 9, 14, "atomics-pause"],
    [5, 8, 11, "async-iterable-streams"],
    [10, 5, 7, "getorinsert"],
  ]);
  console.log(
    `Packed plugin passed with ESLint ${ESLint.version}, ${backend} parser, typescript@${ts7}.`,
  );
} finally {
  await rm(project, { recursive: true, force: true });
}
