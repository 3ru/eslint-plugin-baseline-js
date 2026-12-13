# Baseline JS documentation site

This is the documentation site for `eslint-plugin-baseline-js`. It uses Next.js and Fumadocs and is published at https://baselinejs.vercel.app/.

## Quick start

From the repository root, install the site's dependencies and start the local server:

```bash
cd docs/website
pnpm install --frozen-lockfile
pnpm dev
```

Open http://localhost:3000 to preview the docs.

Build and start a production preview from `docs/website`:

```bash
pnpm typecheck
pnpm build
pnpm start
```

The site has its own `package.json` and lockfile. The repository root's `build` and `dev` commands build the plugin, not this site.

## Test the playground

Install the dependencies in the repository root and in `docs/website`. From the repository root, run these commands to test the local plugin in the browser worker.

```bash
pnpm build
pnpm test:website
```

The tests pack the local build and simulate npm responses. They run the same JavaScript worker and TypeScript adapter that the site serves.

## Playground

The editor checks JavaScript and TypeScript in sandboxed Web Workers. The browser fetches the checker from `GET /api/playground-worker`. Source text stays in the browser.

When you open `cart.ts`, the browser also loads `/playground-typescript.js`. The parser uses the code in that tab and the bundled TypeScript libraries to resolve types. ESLint reports syntax errors and browser support issues. The playground does not load project dependencies or run a full type check.

The route resolves the npm `latest` tag, verifies the package tarball, and bundles the published rule with the site's pinned ESLint version. It rechecks the tag after 60 seconds when the playground is used. A release with an unsupported package layout or dependency range requires an update to the browser adapter. No repository-root build is required.

The site uses pnpm's hoisted layout. With the isolated layout, the Next.js file list for the deployed route omits links that ESLint needs to find its dependencies. The browser adapter uses a single copy of the TypeScript compiler from `playground-typescript`.

The illustrated examples use the site's pinned `web-features` data. The editor shows the ESLint and plugin versions for each result.

The setup examples in `app/(home)/integrations.ts` cover ESLint, Oxlint, Vite+, and Bun. The Bun example runs ESLint with `bunx --bun eslint .`. The live editor runs ESLint for all visitors.

The `baseline-*.svg` files in `public/logos` are unmodified [Baseline assets from WebDX](https://web-platform-dx.github.io/name-and-logo-usage-guidelines/), licensed by Google under [CC BY-ND 4.0](https://creativecommons.org/licenses/by-nd/4.0/).

See the [logo credits](public/logos/credits.txt) for browser and tool marks. The [Oxc logo policy](https://github.com/oxc-project/oxc-assets/blob/main/LICENSE) requires permission for promotional use.

Production metadata uses `https://baselinejs.vercel.app` by default. Set `NEXT_PUBLIC_SITE_URL` to an absolute URL when hosting the site elsewhere.

## Project layout

- `app/docs` — Documentation shell (layout + pages)
  - `app/docs/[[...slug]]/page.tsx` — MDX renderer (uses Fumadocs UI)
  - `app/docs/raw/[[...slug]]/route.ts` — Serves the raw MDX used by the “Copy Markdown” button
- `components/` — Site‑level UI components
  - `copy-markdown-button.tsx` — “Copy Markdown” client component
- `content/` — MDX content (via Fumadocs source)
- `lib/`
  - `source.ts` — Fumadocs source adapter
  - `layout.shared.tsx` — Shared layout options (TOC, sidebar)
  - `ui.ts` — Sidebar/TOC settings
- `mdx-components.tsx` — MDX component registry (Tabs, Steps, Files, TypeTable, etc.)
- `source.config.ts` — Fumadocs MDX config, code annotations, and the last-modified plugin

## Authoring content

- Add or edit docs under `content/docs/**`. Navigation order is controlled by `content/docs/meta.json`.
- Use standard MDX plus Fumadocs components (Tabs, Steps, Files, TypeTable, Callout, Cards, Accordions).
- Use code-fence metadata such as `title="eslint.config.js"`, `tab="JavaScript"`, and `lineNumbers`. Use `noCopy` for diagnostic previews that should not be pasted into a project.
- Add `// [!code ++]`, `// [!code --]`, `// [!code highlight]`, `// [!code focus]`, or `// [!code error]` to mark important code. Use `// [!code word:available]` to highlight a word.
- Add `tab-group="package-manager"` to the first code fence in each package-manager tab group to keep the reader's choice across pages. For explicit `<Tabs>`, use `groupId="package-manager" persist`.

The source loader imports the generated `collections/server` entry. The Markdown route uses `page.data.getText("processed")` with `includeProcessedMarkdown` enabled, so Copy Markdown works without source files on the deployed server.

## Coverage page

The repository script `scripts/coverage/generate-coverage.mjs` produces:

- `docs/coverage.md` — raw Markdown coverage report
- `docs/website/content/docs/meta/coverage.mdx` — Fumadocs page with frontmatter and an autogenerated notice

Run this command from the repository root after installing the root dependencies:

```bash
pnpm gen:coverage
```

Edit the generator or source data to change this page. Do not edit the generated report by hand.

## Troubleshooting

- Missing styles/components in MDX? Register components in `mdx-components.tsx`.
- Sidebar or TOC behavior: see `lib/ui.ts`.
- Search API lives at `app/api/search/route.ts` (provided by Fumadocs template).

## Learn more

- Next.js — https://nextjs.org/docs
- Fumadocs — https://fumadocs.dev/docs
