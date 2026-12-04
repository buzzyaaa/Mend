// Delete stale GitHub Actions caches so build artifacts stay within the 10 GB
// repo quota. Keeps the newest N caches per namespace/OS/arch group; older
// entries only slow down restores (and eventually cause eviction of useful ones).
//
// Usage (inside Actions):
//   GH_TOKEN=${{ secrets.GITHUB_TOKEN }} node scripts/prune-action-caches.mjs
// Local dry run: DRY_RUN=1 node scripts/prune-action-caches.mjs
const { GITHUB_REPOSITORY = 'buzzyaaa/Mend', GITHUB_TOKEN = '' } = process.env
const DRY_RUN = process.env.DRY_RUN === '1' || !GITHUB_TOKEN
const KEEP_CARGO = Number(process.env.KEEP_CARGO ?? 2)
const KEEP_NSH = Number(process.env.KEEP_NSH ?? 1)

const api = 'https://api.github.com'
const headers = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'mend-cache-prune',
  ...(GITHUB_TOKEN ? { Authorization: `Bearer ${GITHUB_TOKEN}` } : {}),
}

async function listCaches() {
  const all = []
  let url = `${api}/repos/${GITHUB_REPOSITORY}/actions/caches?per_page=100`
  while (url) {
    const res = await fetch(url, { headers })
    if (!res.ok) throw new Error(`list caches: ${res.status} ${await res.text()}`)
    all.push(...(await res.json()).actions_caches)
    const link = res.headers.get('link') ?? ''
    url = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? ''
  }
  return all
}

/** Group key: mend-cargo-<ns>-<os>-<arch>-..., nsh-<version>-<os>-<arch>.
 *  Two cargo key formats exist: the old actions/cache one uses runner labels
 *  (Windows/Linux/macOS + X64/ARM64), Swatinem/rust-cache uses Node's os.type()
 *  (Windows_NT/Darwin/Linux + x64/arm64). Both are grouped so old entries get
 *  pruned too; namespaces keep CI (dev) and Release (optimized) artifacts apart. */
function groupOf(key) {
  const cargo =
    /^mend-cargo-(.+?)-(Windows_NT|Windows|Linux|Darwin|macOS)-(X64|ARM64|x64|arm64)-/.exec(key)
  if (cargo) return `mend-cargo-${cargo[1]}-${cargo[2]}-${cargo[3]}`
  if (key.startsWith('mend-cargo-')) return key.split('-').slice(0, 4).join('-')
  const nsh = /^nsh-(.+?)-(Windows|Linux|macOS)-(X64|ARM64)$/.exec(key)
  if (nsh) return `nsh-${nsh[1]}-${nsh[2]}-${nsh[3]}`
  return null
}

const caches = await listCaches()
const groups = new Map()
for (const cache of caches) {
  const group = groupOf(cache.key)
  if (!group) continue
  if (!groups.has(group)) groups.set(group, [])
  groups.get(group).push(cache)
}

let deleted = 0
let freed = 0
for (const [group, entries] of groups) {
  entries.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  const keep = group.startsWith('mend-cargo-') ? KEEP_CARGO : KEEP_NSH
  for (const cache of entries.slice(keep)) {
    freed += cache.size_in_bytes
    if (DRY_RUN) {
      console.log(
        `[dry-run] delete ${cache.key} (${(cache.size_in_bytes / 1048576).toFixed(0)} MB)`,
      )
      continue
    }
    const res = await fetch(`${api}/repos/${GITHUB_REPOSITORY}/actions/caches/${cache.id}`, {
      method: 'DELETE',
      headers,
    })
    if (!res.ok) throw new Error(`delete ${cache.key}: ${res.status} ${await res.text()}`)
    deleted++
    console.log(`deleted ${cache.key} (${(cache.size_in_bytes / 1048576).toFixed(0)} MB)`)
  }
}
console.log(
  `${DRY_RUN ? 'dry run' : 'done'}: ${caches.length} caches in ${groups.size} groups, ${deleted} deleted, ${(freed / 1048576).toFixed(0)} MB freed`,
)
