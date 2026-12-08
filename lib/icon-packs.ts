/**
 * 可选图标包：完整图标集随 Release 发布，不进 app bundle；用户在设置里
 * 下载到应用数据目录后，加载器自动改用完整包。新增一套图标只要：
 *   1. 在 scripts/icon-pack-core.mjs 里加内置常用名单；
 *   2. 在 ICON_PACKS 里加一条描述符 + 两个下载地址；
 *   3. 打包流程把 icon-packs/<id>.json(.br) 上传到 GitHub / CNB Release。
 */
import { computed, signal } from 'nsh'
import { exists, mkdir, readFile, rename, stat, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { brotliDecompressSync } from 'zlib'

import { t } from 'nsh/i18n'

import * as native from './native'
import { preferences } from './preferences'
import { showError, status, toast } from './state'
import { errorText } from './errors'

export interface BagItem {
  name: string
  svg: string
}

export type IconPackSource = 'github' | 'cnb'

const GH_BASE = 'https://github.com/buzzyaaa/Mend/releases/latest/download/'
const CNB_BASE = 'https://cnb.cool/smybxg/Mend/-/releases/latest/download/'

export const ICON_PACKS = [
  {
    id: 'category-icons-soft3d',
    labelKey: 'iconPack.category',
    downloadKeys: { github: 'iconPack.categoryGithub', cnb: 'iconPack.categoryCnb' },
    file: 'category-icons-soft3d.json.br',
    urls: {
      github: `${GH_BASE}category-icons-soft3d.json.br`,
      cnb: `${CNB_BASE}category-icons-soft3d.json.br`,
    },
  },
  {
    id: 'site-icons-logos',
    labelKey: 'iconPack.sites',
    downloadKeys: { github: 'iconPack.sitesGithub', cnb: 'iconPack.sitesCnb' },
    file: 'site-icons-logos.json.br',
    urls: {
      github: `${GH_BASE}site-icons-logos.json.br`,
      cnb: `${CNB_BASE}site-icons-logos.json.br`,
    },
  },
] as const

export type IconPackId = (typeof ICON_PACKS)[number]['id']

export interface IconPackStatus {
  installed: boolean
  count: number
  size: number
  busy: boolean
  /** 下载进度 0–100；-1 表示总量未知（服务器没给 Content-Length），走不确定进度条。 */
  progress: number
  error: string
}

const emptyStatus = (): IconPackStatus => ({
  installed: false,
  count: 0,
  size: 0,
  busy: false,
  progress: -1,
  error: '',
})

const statuses = signal<Record<IconPackId, IconPackStatus>>({
  'category-icons-soft3d': emptyStatus(),
  'site-icons-logos': emptyStatus(),
})

/** 读它会建立依赖：下载完成后设置卡自动刷新状态。 */
export function iconPackStatus(id: IconPackId): IconPackStatus {
  return statuses()[id] ?? emptyStatus()
}

function patchStatus(id: IconPackId, patch: Partial<IconPackStatus>): void {
  const all = statuses()
  statuses.set({ ...all, [id]: { ...(all[id] ?? emptyStatus()), ...patch } })
}

/** 顶部全局进度条用：聚合当前所有正在下载的图标包；无下载时返回 null。
 *  progress 取各包平均值；任一包总量未知（-1）时整体也报 -1，走不确定进度条。 */
export const iconPackDownloadProgress = computed(() => {
  const busy = ICON_PACKS.filter((pack) => statuses()[pack.id]?.busy)
  if (busy.length === 0) return null
  const values = busy.map((pack) => statuses()[pack.id].progress)
  return {
    count: busy.length,
    labelKeys: busy.map((pack) => pack.labelKey),
    progress: values.some((value) => value < 0)
      ? -1
      : Math.round(values.reduce((sum, value) => sum + value, 0) / values.length),
  }
})

function dataDir(): string {
  // 原生 status() 给的是实际数据目录：便携模式下是应用旁的 data/，而宿主的
  // process.dataDir 仍指向 %APPDATA%\mend。优先采信原生，图标包才会跟着库走。
  // 启动早期 status() 可能还没就绪，回退到宿主目录 / UI 状态。
  try {
    const fromNative = native.status().dataDir
    if (fromNative) return fromNative
  } catch {
    // boot 之前原生尚未初始化，走下面的回退。
  }
  if (typeof process !== 'undefined' && process.dataDir) return process.dataDir
  return status().dataDir
}

function localPath(pack: (typeof ICON_PACKS)[number]): string {
  return join(dataDir(), 'icon-packs', pack.file)
}

const refreshers = new Map<IconPackId, () => void>()

/** 加载器注册重建索引的回调；下载成功后无需重启即可看到新图标。 */
export function registerPackRefresher(id: IconPackId, refresh: () => void): void {
  refreshers.set(id, refresh)
}

function parseBag(bytes: Uint8Array): BagItem[] {
  const text = new TextDecoder().decode(brotliDecompressSync(bytes))
  const bag: unknown = JSON.parse(text)
  if (
    !Array.isArray(bag) ||
    bag.length === 0 ||
    !bag.every((item) => item && typeof item.name === 'string' && typeof item.svg === 'string')
  ) {
    throw new Error('not an icon bag')
  }
  return bag as BagItem[]
}

/** 读用户下载的完整包；未下载或损坏时返回 null，调用方回退到内置 core。 */
export async function loadIconPack(id: IconPackId): Promise<BagItem[] | null> {
  const pack = ICON_PACKS.find((item) => item.id === id)
  if (!pack) return null
  try {
    const file = localPath(pack)
    if (!(await exists(file))) return null
    return parseBag(await readFile(file))
  } catch {
    return null
  }
}

/** 启动时/打开设置时刷新本地包状态。 */
export async function refreshIconPackStatuses(): Promise<void> {
  for (const pack of ICON_PACKS) {
    try {
      const info = await stat(localPath(pack))
      const bag = info.isFile() ? await loadIconPack(pack.id) : null
      patchStatus(pack.id, {
        installed: !!bag,
        count: bag?.length ?? 0,
        size: info.size,
        error: '',
      })
    } catch {
      patchStatus(pack.id, { installed: false, count: 0, size: 0 })
    }
  }
}

/** 逐字节对比两份包内容，用于判断远端包是否有更新。 */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/** 流式读取响应体并回报进度。服务器没给 Content-Length 时回报 -1。 */
async function readWithProgress(
  response: Response,
  onProgress: (percent: number) => void,
): Promise<Uint8Array> {
  const total = Number(response.headers.get('content-length')) || 0
  if (!response.body || total <= 0) {
    onProgress(-1)
    return new Uint8Array(await response.arrayBuffer())
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  let last = -1
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    received += value.length
    // 只在整数百分比变化时写 signal，避免每个 chunk 都触发重渲染。
    const percent = Math.min(100, Math.round((received / total) * 100))
    if (percent !== last) {
      last = percent
      onProgress(percent)
    }
  }
  const bytes = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

/** 从指定源下载完整包到数据目录。
 *
 *  每次点击都真正联网下载：此前「文件存在就短路」会让发布在 Release 里的
 *  新包永远拿不到（用户不会想到先去文件夹删旧文件）。现在下载后按内容对比，
 *  相同则保留原文件、提示已是最新；不同则覆盖写入，实现无感更新。
 *  失败保留原有包（先写临时文件再 rename）。 */
export async function downloadIconPack(id: IconPackId, source: IconPackSource): Promise<void> {
  const pack = ICON_PACKS.find((item) => item.id === id)
  if (!pack) return
  if (preferences().offline) {
    toast(t('iconPack.offline'), 'info')
    return
  }
  patchStatus(id, { busy: true, error: '', progress: 0 })
  try {
    const response = await fetch(pack.urls[source])
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const bytes = await readWithProgress(response, (progress) => patchStatus(id, { progress }))
    const bag = parseBag(bytes) // 先验包，避免把坏文件写进数据目录
    const dir = join(dataDir(), 'icon-packs')
    const target = join(dir, pack.file)

    // 内容一致就不动磁盘：既省一次写入，也让「已是最新」有确定依据。
    let current: Uint8Array | null = null
    try {
      current = await readFile(target)
    } catch {
      // 没下载过，下面会新建。
    }
    if (current && sameBytes(current, bytes)) {
      patchStatus(id, {
        installed: true,
        count: bag.length,
        size: bytes.length,
        progress: 100,
      })
      toast(t('iconPack.upToDate', { name: t(pack.labelKey) }), 'info')
      return
    }

    await mkdir(dir, { recursive: true })
    const temp = `${target}.tmp`
    await writeFile(temp, bytes)
    // Windows 上 rename 到已存在文件不一定覆盖；先删旧包再原子改名。
    if (await exists(target)) await unlink(target)
    await rename(temp, target)
    patchStatus(id, {
      installed: true,
      count: bag.length,
      size: bytes.length,
      progress: 100,
    })
    refreshers.get(id)?.()
    toast(
      current
        ? t('iconPack.updated', { name: t(pack.labelKey), n: bag.length })
        : t('iconPack.downloaded', { name: t(pack.labelKey), n: bag.length }),
    )
  } catch (err) {
    const message = errorText(err)
    patchStatus(id, { error: message })
    showError(err)
  } finally {
    patchStatus(id, { busy: false, progress: -1 })
  }
}
