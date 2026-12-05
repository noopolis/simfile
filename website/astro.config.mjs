// @ts-check
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import sitemap from '@astrojs/sitemap';
import { googleAnalyticsInlineScript, googleAnalyticsScriptSrc } from './site.config.mjs';
import { remarkGlyphDiagrams } from './src/plugins/glyph-diagrams.mjs';

// The landing page runs the real engine: `simfile/browser` resolves to this
// checkout's source, the same entry the npm package exports.
const browserEntry = fileURLToPath(new URL('../src/browser/index.ts', import.meta.url));

export default defineConfig({
  site: 'https://simfile.org',
  devToolbar: { enabled: false },
  // Mermaid blocks in docs render to text diagrams at build time; no client script.
  markdown: { remarkPlugins: [remarkGlyphDiagrams] },
  vite: {
    resolve: { alias: { 'simfile/browser': browserEntry } },
    server: { fs: { allow: [fileURLToPath(new URL('..', import.meta.url))] } },
  },
  integrations: [
    sitemap(),
    starlight({
      title: 'Simfile',
      description: 'Declare a world in one file, run it the same way from a seed, and measure what happens.',
      components: {
        ThemeProvider: './src/components/ThemeProvider.astro',
        ThemeSelect: './src/components/EmptyThemeSelect.astro',
        SiteTitle: './src/components/SiteTitle.astro',
      },
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/noopolis/simfile' },
      ],
      head: [
        { tag: 'link', attrs: { rel: 'preload', href: '/fonts/geist-latin.woff2', as: 'font', type: 'font/woff2', crossorigin: true } },
        { tag: 'meta', attrs: { name: 'theme-color', content: '#08090a' } },
        { tag: 'meta', attrs: { property: 'og:image', content: 'https://simfile.org/og.png' } },
        { tag: 'meta', attrs: { property: 'og:image:width', content: '1200' } },
        { tag: 'meta', attrs: { property: 'og:image:height', content: '630' } },
        { tag: 'meta', attrs: { name: 'twitter:card', content: 'summary_large_image' } },
        { tag: 'meta', attrs: { name: 'twitter:image', content: 'https://simfile.org/og.png' } },
        { tag: 'link', attrs: { rel: 'icon', type: 'image/svg+xml', href: '/brand/simfile-mark.svg' } },
        { tag: 'link', attrs: { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/favicon.png' } },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' } },
        { tag: 'script', attrs: { async: true, src: googleAnalyticsScriptSrc() } },
        { tag: 'script', content: googleAnalyticsInlineScript() },
      ],
      customCss: ['./src/styles/custom.css'],
      expressiveCode: {
        themes: ['github-dark'],
        styleOverrides: {
          borderRadius: '10px',
          borderColor: '#2b3036',
          codeBackground: '#050607',
          codeFontFamily: '"Geist Mono", ui-monospace, monospace',
          uiFontFamily: '"Geist Mono", ui-monospace, monospace',
          frames: {
            editorTabBarBackground: '#0e1012',
            editorActiveTabBackground: '#050607',
            editorActiveTabIndicatorTopColor: '#7c5cff',
            terminalTitlebarBackground: '#0e1012',
            terminalBackground: '#050607',
            frameBoxShadowCssValue: 'none',
            inlineButtonBorder: '#2b3036',
          },
        },
      },
      sidebar: [
        {
          label: 'Getting Started',
          items: [
            { label: 'Introduction', slug: 'introduction' },
            { label: 'Quickstart', slug: 'quickstart' },
            { label: 'Concepts', slug: 'concepts' },
          ],
        },
        {
          label: 'Guides',
          items: [
            { label: 'Run-Replay Viewer', slug: 'guides/viewer' },
            { label: 'Does a secret spread?', slug: 'guides/memetics' },
            { label: 'Observe', slug: 'guides/observe' },
            { label: 'Spawnfile Integration', slug: 'guides/spawnfile-integration' },
            { label: 'Presentation Packs', slug: 'guides/skins' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'Simfile Schema', slug: 'reference/simfile' },
            { label: 'CLI', slug: 'reference/cli' },
            { label: 'Movement and Navigation', slug: 'reference/navigation' },
            { label: 'Actors and Goals', slug: 'reference/goals' },
            { label: 'Browser Runtime', slug: 'reference/browser' },
          ],
        },
      ],
    }),
  ],
});
