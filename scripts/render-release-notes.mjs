// Render the shared release notes template with a concrete version.
// Used by release.yml so GitHub and CNB publish byte-identical descriptions.
// Usage: node scripts/render-release-notes.mjs <version-tag> <output-file>
import { readFileSync, writeFileSync } from 'node:fs'

const [version, output] = process.argv.slice(2)
if (!version || !output) {
  console.error('Usage: node scripts/render-release-notes.mjs <version-tag> <output-file>')
  process.exit(1)
}

const template = readFileSync(new URL('./release-notes.md', import.meta.url), 'utf8')
writeFileSync(output, template.replaceAll('%{version}', version))
