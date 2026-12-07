// UI 图标来源表 —— 换图标只需要改这一个常量。
//
// 规则（详见 docs/09-env-setup.md「UI 图标来源与按需打包」）：
//   1. key 是应用内的语义图标名（<Icon name="..."> 传的值），不要随手改名，
//      改 key 会影响所有调用点；换图形只改右侧 pack / name。
//   2. pack 只能是 icon-packs/ 里已下载的 Iconify 集合，对应
//      https://icones.js.org/collection/<pack>；name 是集合里的图标名或别名。
//   3. 改完跑 `node scripts/gen-ui-icons.mjs` 重新抽取 assets/common.icon.json 即可。
//      图标统一用带 currentColor 的单份 SVG + tintColor 着色，不需要预生成多份副本。
//      两个大包只留在仓库里，不进发布包；只有 common.icon.json 会被打包。
//   4. 用户自定义的分组图标（soft3d / emoji）和网站图标不走这里。
//
// 每条上面的注释说明它在界面上的位置，便于评估换图标后的视觉影响。
export interface UIIconSource {
  /** Iconify 集合 id；必须是 icon-packs/<pack>.json 已存在的集合。 */
  pack: 'lucide' | 'lucide-extended'
  /** Iconify 图标名，允许用集合里的别名（脚本会递归解析 parent）。 */
  name: string
}

export const UI_ICON_SOURCES = {
  // 警告提示：ToastHost 错误条、WarningBanner、危险确认弹窗
  'alert-triangle': { pack: 'lucide', name: 'triangle-alert' },
  // 归档：条目行操作、列表工具栏、侧栏「归档」、设置里的归档说明
  archive: { pack: 'lucide', name: 'archive' },
  // 下移：预设行「下移」按钮、条目行排序菜单
  'arrow-down': { pack: 'lucide', name: 'arrow-down' },
  // 上移：预设行「上移」按钮、条目行排序菜单
  'arrow-up': { pack: 'lucide', name: 'arrow-up' },
  // 勾选：全选框、保存/完成按钮、Toast 成功提示、图标选择器选中态
  check: { pack: 'lucide', name: 'check' },
  // 下箭头：下拉选择器、解锁页语言/库选择
  'chevron-down': { pack: 'lucide', name: 'chevron-down' },
  // 左箭头：图标选择器分页上一页
  'chevron-left': { pack: 'lucide', name: 'chevron-left' },
  // 右箭头：图标选择器分页下一页
  'chevron-right': { pack: 'lucide', name: 'chevron-right' },
  // 剪贴板列表：预设值页标题、左侧导航「预设值」
  'clipboard-list': { pack: 'lucide', name: 'clipboard-list' },
  // 关闭：各弹窗右上角 X、搜索框清除按钮、分类弹窗标题栏
  close: { pack: 'lucide', name: 'x' },
  // CNB 源：设置页「更新来源」里的 CNB 条目（品牌图标不在 lucide，用分支代替）
  cnb: { pack: 'lucide', name: 'git-branch' },
  // 复制：条目行复制按钮、列表工具栏、设置页复制诊断信息
  copy: { pack: 'lucide', name: 'copy' },
  // 数据库：左侧导航「设置」、设置页数据库卡片、解锁页库位置
  database: { pack: 'lucide', name: 'database' },
  // 下载：图标包下载、更新弹窗下载、更新进度条
  download: { pack: 'lucide', name: 'download' },
  // 编辑：条目行编辑按钮、条目编辑器标题
  edit: { pack: 'lucide', name: 'pencil' },
  // 显示密码：条目行/工具栏、设置页显示密码开关
  eye: { pack: 'lucide', name: 'eye' },
  // 隐藏密码：条目行/工具栏
  'eye-off': { pack: 'lucide', name: 'eye-off' },
  // 筛选：列表筛选入口（保留给未来筛选菜单）
  filter: { pack: 'lucide', name: 'filter' },
  // 文件夹：侧栏「全部」、左侧导航「密码列表」、设置页文件夹选择
  folder: { pack: 'lucide', name: 'folder' },
  // GitHub：设置页「更新来源」里的 GitHub 条目
  github: { pack: 'lucide', name: 'github' },
  // 地球：设置页语言项、解锁页网络提示
  globe: { pack: 'lucide', name: 'globe' },
  // 网格：列表工具栏「卡片视图」切换、设置页图标网格
  grid: { pack: 'lucide', name: 'layout-grid' },
  // 信息：Toast 信息条、更新弹窗说明
  info: { pack: 'lucide', name: 'info' },
  // 钥匙：条目工具栏「生成密码」入口
  key: { pack: 'lucide', name: 'key' },
  // 列表：列表视图切换、左侧导航「密码列表」、预设页返回
  list: { pack: 'lucide', name: 'list' },
  // 锁：左侧导航「锁定」、设置页安全卡片
  lock: { pack: 'lucide', name: 'lock' },
  // 退出：侧栏/账户菜单「退出登录」（保留入口）
  'log-out': { pack: 'lucide', name: 'log-out' },
  // 邮件：邮箱字段图标（保留入口）
  mail: { pack: 'lucide', name: 'mail' },
  // 菜单：窄屏顶栏打开分类弹窗
  menu: { pack: 'lucide', name: 'menu' },
  // 月亮：左侧导航「夜间模式」
  moon: { pack: 'lucide', name: 'moon' },
  // 更多：侧栏分组行悬停后的 ··· 菜单
  'more-horizontal': { pack: 'lucide', name: 'ellipsis' },
  // 调色板：设置页「外观」卡片
  palette: { pack: 'lucide', name: 'palette' },
  // 电话：条目字段、条目编辑器、预设值类型、窄屏分类弹窗
  phone: { pack: 'lucide', name: 'phone' },
  // 加号：新建条目/分组/预设、左侧导航新增
  plus: { pack: 'lucide', name: 'plus' },
  // 刷新：生成器「重新生成」、设置页重新检查更新
  refresh: { pack: 'lucide', name: 'refresh-cw' },
  // 恢复：条目行「恢复」、左侧导航恢复、设置页恢复默认
  restore: { pack: 'lucide', name: 'rotate-ccw' },
  // 搜索：条目列表搜索框
  search: { pack: 'lucide', name: 'search' },
  // 设置：左侧导航「设置」、列配置菜单
  settings: { pack: 'lucide', name: 'settings' },
  // 盾牌：解锁页安全说明、设置页安全卡片、启动错误提示
  shield: { pack: 'lucide', name: 'shield' },
  // 排序：列表排序入口（保留入口）
  sort: { pack: 'lucide', name: 'arrow-down-up' },
  // 星芒：条目编辑器「生成」提示
  sparkles: { pack: 'lucide', name: 'sparkles' },
  // 空心星：条目行收藏、侧栏「星标」
  star: { pack: 'lucide', name: 'star' },
  // 实心星：已收藏的条目行、侧栏「星标」选中态
  'star-filled': { pack: 'lucide-extended', name: 'star-filled' },
  // 太阳：左侧导航「日间模式」、设置页外观
  sun: { pack: 'lucide', name: 'sun' },
  // 垃圾桶：条目行/分组行/预设行删除
  trash: { pack: 'lucide', name: 'trash' },
  // 解锁：解锁页、启动提示
  unlock: { pack: 'lucide', name: 'lock-open' },
  // 上传：设置页备份/导出（保留入口）
  upload: { pack: 'lucide', name: 'upload' },
  // 用户：用户名/账号字段（保留入口）
  user: { pack: 'lucide', name: 'user' },
  // 断网：左侧导航「离线」提示
  'wifi-off': { pack: 'lucide', name: 'wifi-off' },
} as const satisfies Record<string, UIIconSource>

/** 应用内所有语义图标名；新增图标必须先在上面登记。 */
export type IconName = keyof typeof UI_ICON_SOURCES
