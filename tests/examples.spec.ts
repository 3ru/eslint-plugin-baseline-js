import { promises as fs, readdirSync } from "node:fs";
import os from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { expect, it, onTestFinished } from "vitest";

const repository = fileURLToPath(new URL("..", import.meta.url));

// Both APIs are discouraged, so they keep Limited availability and every target reports them.
const untyped = "new Date().getYear()";
const typed = 'document.execCommand("copy" satisfies string)';
const sources = {
  "script.js": untyped,
  "module.mjs": untyped,
  "common.cjs": untyped,
  "component.jsx": `<a>{${untyped}}</a>`,
  "source.ts": typed,
  "view.tsx": `<a>{${typed}}</a>`,
  "module.mts": typed,
  "common.cts": typed,
};

const javascript = ["script.js", "module.mjs", "common.cjs"];
const checkedFiles: Record<string, string[]> = {
  "flat-basic.eslint.config.mjs": javascript,
  "flat-full-baseline.eslint.config.mjs": [...javascript, "component.jsx"],
  "flat-recommended.eslint.config.mjs": [...javascript, "component.jsx"],
  "flat-recommended-ts.eslint.config.mjs": ["source.ts", "view.tsx", "module.mts", "common.cts"],
  "flat-year-2020.eslint.config.mjs": javascript,
};

// The repository does not install these imports of the full example. Empty plugins load its
// JavaScript block, and no source above selects the CSS and HTML blocks.
const packages = {
  "@eslint/css": "{}",
  "@html-eslint/eslint-plugin": "{}",
  globals: "{ browser: {} }",
};

async function createProject(example: string) {
  const root = await fs.mkdtemp(join(os.tmpdir(), "baseline-js-examples-"));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  async function write(path: string, contents: string) {
    await fs.mkdir(dirname(join(root, path)), { recursive: true });
    await fs.writeFile(join(root, path), contents);
  }
  for (const [name, code] of Object.entries(sources)) await write(`src/${name}`, code);
  for (const [name, value] of Object.entries(packages)) {
    await write(`node_modules/${name}/index.js`, `module.exports = ${value};`);
  }
  await write("tsconfig.json", '{ "compilerOptions": { "jsx": "preserve", "types": [] } }');
  await fs.copyFile(join(repository, "examples", example), join(root, "eslint.config.mjs"));
  for (const [name, target] of [
    ["eslint-plugin-baseline-js", "."],
    ["@typescript-eslint", "node_modules/@typescript-eslint"],
  ]) {
    await fs.symlink(join(repository, target), join(root, "node_modules", name), "junction");
  }
  return root;
}

const examples = readdirSync(join(repository, "examples")).filter((name) => name.endsWith(".mjs"));

it.each(examples)("%s reports each file once", async (example) => {
  const eslint = new ESLint({ cwd: await createProject(example) });
  const reports = (await eslint.lintFiles(["src"])).flatMap(({ filePath, messages }) =>
    messages.map(({ message }) => [basename(filePath), message]),
  );
  const report = expect.stringMatching(/ Feature ID: (date-get-year-set-year|execcommand)\.$/);
  expect(reports.sort()).toEqual([...checkedFiles[example]].sort().map((file) => [file, report]));
});
