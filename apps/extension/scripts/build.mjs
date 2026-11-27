/**
 * The extension, bundled.
 *
 * Five scripts — the background worker, the popup and the options page as
 * modules, and the content script and its page-world helper as classic scripts
 * — each one file with everything it imports inside it. An extension loads no
 * code from anywhere but its own folder (Manifest V3 forbids remote code), and
 * there is nothing at run time to resolve a package from. esbuild, which the
 * service worker and the desktop shell already use.
 *
 * The stylesheets are their own entry points rather than imports from the
 * scripts: TypeScript checks what a side-effect import resolves to, and a `.css`
 * file is not something it can.
 *
 * The manifest is copied with the package's version written into it, so the
 * version lives in one place.
 *
 * The look is the app's: `theme.mjs` writes the tokens from packages/client
 * into `src/ui/theme.css` and `fonts.css` before anything is bundled, and
 * copies the two faces into `dist/fonts/`.
 */
import { build } from 'esbuild'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeTheme } from './theme.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const repoRoot = join(root, '..', '..')
const out = join(root, 'dist')

for (const pkg of ['shared', 'replica', 'client']) {
  if (!existsSync(join(repoRoot, 'packages', pkg, 'dist', 'index.js'))) {
    console.error(
      `\nNo build of packages/${pkg}.\n` +
        'Run: npm run build:extension (it builds the packages first)\n',
    )
    process.exit(1)
  }
}

rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'icons'), { recursive: true })
await writeTheme(join(out, 'fonts'))

await build({
  entryPoints: {
    background: join(root, 'src', 'background', 'index.ts'),
    popup: join(root, 'src', 'popup', 'main.tsx'),
    options: join(root, 'src', 'options', 'main.tsx'),
  },
  outdir: out,
  bundle: true,
  platform: 'browser',
  format: 'esm',
  // The manifest's minimum_chrome_version.
  target: 'chrome120',
  jsx: 'automatic',
  // React's production build: its development one checks every render twice.
  define: { 'process.env.NODE_ENV': '"production"' },
  sourcemap: true,
  logLevel: 'info',
})

/*
 * The content script is its own build, as a classic script: a declared content
 * script is not a module, so `import` at its top level would be a syntax error
 * in the page. It carries no zod — what it sends is checked by the worker,
 * which is the side that has anything to protect — so it stays small enough to
 * put into every YouTube page.
 */
await build({
  entryPoints: [join(root, 'src', 'content', 'youtube.ts')],
  outfile: join(out, 'content.js'),
  bundle: true,
  platform: 'browser',
  format: 'iife',
  // The tokens, as text for the pill's shadow root (src/ui/css.d.ts).
  loader: { '.css': 'text' },
  target: 'chrome120',
  sourcemap: true,
  logLevel: 'info',
})

/*
 * And the one script in the YouTube sites' own world, which writes what only
 * that world can read where the content script can: whether the video is live
 * (src/content/live.ts) and each Up next row's video (src/content/videoIds.ts).
 * Classic for the same reason, and smaller still: it imports nothing.
 */
await build({
  entryPoints: [join(root, 'src', 'content', 'pageWorld.ts')],
  outfile: join(out, 'page-world.js'),
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'chrome120',
  sourcemap: true,
  logLevel: 'info',
})

await build({
  entryPoints: {
    popup: join(root, 'src', 'popup', 'popup.css'),
    options: join(root, 'src', 'options', 'options.css'),
  },
  outdir: out,
  bundle: true,
  // The faces are copied beside the pages, not inlined: served from the
  // extension's own folder, as `fonts.css` names them.
  external: ['/fonts/*'],
  logLevel: 'info',
})

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
writeFileSync(join(out, 'manifest.json'), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`)

// The header rule the manifest names (packages/shared's ytProxy.ts says why).
mkdirSync(join(out, 'rules'), { recursive: true })
copyFileSync(join(root, 'rules', 'youtube-origin.json'), join(out, 'rules', 'youtube-origin.json'))
copyFileSync(join(root, 'src', 'popup', 'popup.html'), join(out, 'popup.html'))
copyFileSync(join(root, 'src', 'options', 'options.html'), join(out, 'options.html'))
// The manifest names the icon; this only puts the app's copy of that file
// where the manifest has already promised it will be. The app's `public/icons`
// is the icons' one home, reached through `@selfmp3/app`, which this package
// declares, rather than by a path out of its own folder.
const appRoot = dirname(createRequire(import.meta.url).resolve('@selfmp3/app/package.json'))
const icon = manifest.icons['192']
copyFileSync(join(appRoot, 'public', icon), join(out, icon))

console.log(`\nThe extension is in ${out}. Load it unpacked from chrome://extensions.\n`)
