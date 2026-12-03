// Render release notes for GitHub and CNB with a concrete version.
// GitHub: brief highlights in two separate blocks — all English, then all Chinese —
//         followed by the shared template. CNB: Chinese block only.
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

// GitHub: 两段各自成块，英文整段在前、中文整段在后，用标题明确分隔，不逐条混排。
const githubHighlights = `## English\n\n${highlightsEn.trim()}\n\n## 中文\n\n${highlightsZh.trim()}`
writeFileSync(githubOutput, render(githubHighlights))
// CNB: 只有中文一段，保持原来的简洁样式。
if (cnbOutput) writeFileSync(cnbOutput, render(highlightsZh.trim()))
