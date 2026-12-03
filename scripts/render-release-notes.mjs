// Render release notes for GitHub and CNB with a concrete version.
// GitHub: brief update highlights in English then Chinese + shared template.
// CNB:    the same highlights in Chinese only + shared template.
// Used by release.yml. Highlights live in release-highlights.{en,zh}.md.
// Usage: node scripts/render-release-notes.mjs <version-tag> <github-output> [cnb-output]
import { readFileSync, writeFileSync } from 'node:fs'

const [version, githubOutput, cnbOutput] = process.argv.slice(2)
if (!version || !githubOutput) {
  console.error(
    'Usage: node scripts/render-release-notes.mjs <version-tag> <github-output> [cnb-output]',
  )
  process.exit(1)
}

const template = readFileSync(new URL('./release-notes.md', import.meta.url), 'utf8')
const highlightsEn = readFileSync(new URL('./release-highlights.en.md', import.meta.url), 'utf8')
const highlightsZh = readFileSync(new URL('./release-highlights.zh.md', import.meta.url), 'utf8')

const render = (highlights) =>
  template.replaceAll('%{version}', version).replaceAll('%{highlights}', highlights.trim())

writeFileSync(githubOutput, render(`${highlightsEn.trimEnd()}\n\n${highlightsZh.trim()}`))
if (cnbOutput) writeFileSync(cnbOutput, render(highlightsZh.trim()))
