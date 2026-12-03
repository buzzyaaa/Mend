// Render release notes for GitHub and CNB with a concrete version.
// GitHub: two separate blocks — all English (highlights + download details),
//         then all Chinese (highlights + download details). No interleaving.
// CNB:    Chinese block only (highlights + download details).
// Used by release.yml. Source snippets:
//   release-highlights.{en,zh}.md — brief "what's new" list
//   release-details.{en,zh}.md    — download / update / icon-pack instructions
// Usage: node scripts/render-release-notes.mjs <version-tag> <github-output> [cnb-output]
import { readFileSync, writeFileSync } from 'node:fs'

const [version, githubOutput, cnbOutput] = process.argv.slice(2)
if (!version || !githubOutput) {
  console.error(
    'Usage: node scripts/render-release-notes.mjs <version-tag> <github-output> [cnb-output]',
  )
  process.exit(1)
}

const base = new URL('./', import.meta.url)
const read = (name) => readFileSync(new URL(name, base), 'utf8').trim()
const template = read('release-notes.md')
const highlightsEn = read('release-highlights.en.md')
const highlightsZh = read('release-highlights.zh.md')
const detailsEn = read('release-details.en.md')
const detailsZh = read('release-details.zh.md')

const render = (highlights) => template.replaceAll('%{highlights}', highlights)

// GitHub: English block first, then Chinese block; each block = updates + download details.
const githubHighlights = [
  '## English',
  '',
  highlightsEn,
  '',
  detailsEn,
  '',
  '## 中文',
  '',
  highlightsZh,
  '',
  detailsZh,
].join('\n')
writeFileSync(githubOutput, render(githubHighlights))

// CNB: Chinese only, no section heading (single-language release body).
if (cnbOutput) writeFileSync(cnbOutput, render(`${highlightsZh}\n\n${detailsZh}`))
