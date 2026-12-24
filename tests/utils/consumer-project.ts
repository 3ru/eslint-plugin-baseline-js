import { promises as fs } from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { onTestFinished } from "vitest";

export const repository = fileURLToPath(new URL("../..", import.meta.url));

// The repository does not install these imports of the examples with CSS and HTML. Empty plugins
// load the JavaScript blocks of such a config, as long as the project has no CSS and HTML files.
const emptyPackages = {
  "@eslint/css": "{}",
  "@html-eslint/eslint-plugin": "{}",
  globals: "{ browser: {} }",
};

const linkedPackages = {
  eslint: "node_modules/eslint",
  "eslint-plugin-baseline-js": ".",
  "@typescript-eslint": "node_modules/@typescript-eslint",
};

/** A project of a user, with the built plugin installed. */
export async function createConsumerProject(files: Readonly<Record<string, string>>) {
  const root = await fs.mkdtemp(join(os.tmpdir(), "baseline-js-consumer-"));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  async function write(path: string, contents: string) {
    await fs.mkdir(dirname(join(root, path)), { recursive: true });
    await fs.writeFile(join(root, path), contents);
  }
  for (const [name, contents] of Object.entries(files)) await write(name, contents);
  for (const [name, value] of Object.entries(emptyPackages)) {
    await write(`node_modules/${name}/index.js`, `module.exports = ${value};`);
  }
  for (const [name, target] of Object.entries(linkedPackages)) {
    await fs.symlink(join(repository, target), join(root, "node_modules", name), "junction");
  }
  return root;
}
