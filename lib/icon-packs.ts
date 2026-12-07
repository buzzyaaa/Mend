/**
 * 可选图标包：完整图标集随 Release 发布，不进 app bundle；用户在设置里
 * 下载到应用数据目录后，加载器自动改用完整包。新增一套图标只要：
 *   1. 在 scripts/icon-pack-core.mjs 里加内置常用名单；
 *   2. 在 ICON_PACKS 里加一条描述符 + 两个下载地址；
 *   3. 打包流程把 icon-packs/<id>.json(.br) 上传到 GitHub / CNB Release。
 */
import { signal } from 'nsh'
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
  error: string
}

const emptyStatus = (): IconPackStatus => ({
  installed: false,
  count: 0,
  size: 0,
  busy: false,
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

/** 从指定源下载完整包到数据目录。失败保留原有包（先写临时文件再 rename）。 */
export async function downloadIconPack(id: IconPackId, source: IconPackSource): Promise<void> {
  const pack = ICON_PACKS.find((item) => item.id === id)
  if (!pack) return
  if (preferences().offline) {
    toast(t('iconPack.offline'), 'info')
    return
  }
  // 已经装过就不再联网、不再覆盖文件：两个下载按钮指向同一份包，重复点击
  // 只是浪费流量。直接以磁盘文件为准（状态可能还没刷新）。需要更新时可在
  // 「打开图标文件夹」里删掉旧包再下载。
  if (await exists(localPath(pack))) {
    toast(t('iconPack.alreadyInstalled'), 'info')
    return
  }
  patchStatus(id, { busy: true, error: '' })
  try {
    const response = await fetch(pack.urls[source])
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    const bag = parseBag(bytes) // 先验包，避免把坏文件写进数据目录
    const dir = join(dataDir(), 'icon-packs')
    await mkdir(dir, { recursive: true })
    const target = join(dir, pack.file)
    const temp = `${target}.tmp`
    await writeFile(temp, bytes)
    // Windows 上 rename 到已存在文件不一定覆盖；先删旧包再原子改名。
    if (await exists(target)) await unlink(target)
    await rename(temp, target)
    patchStatus(id, { installed: true, count: bag.length, size: bytes.length })
    refreshers.get(id)?.()
    toast(t('iconPack.downloaded', { name: t(pack.labelKey), n: bag.length }))
  } catch (err) {
    const message = errorText(err)
    patchStatus(id, { error: message })
    showError(err)
  } finally {
    patchStatus(id, { busy: false })
  }
}
