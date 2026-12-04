/**
 * 玻璃面板的统一尺寸令牌（px）。
 *
 * 左侧胶囊导航（NavRail）与密码列表的分类管理面板（Sidebar）共用这组值，
 * 想调整留白 / 按钮间距 / 圆角只改这里即可，两处会同步生效。
 */
export const PANEL_METRICS = {
  /** 面板到窗口（或父容器）四边的留白。 */
  inset: 20,
  /** 圆形按钮到胶囊四边的间距，上下左右统一，保证首尾按钮到圆角边缘与左右相等。 */
  buttonGap: 10,
  /** 圆形按钮直径，导航宽度由它与留白、间距自动算出。 */
  buttonSize: 50,
  /** 圆角值：导航胶囊短边一半 = buttonSize/2 + buttonGap = 35，分类面板取同值统一弧度。 */
  radius: 35,
} as const

/** 桌面竖栏总宽度：左右留白 + 按钮 + 按钮到胶囊两侧的间距。 */
export const NAV_RAIL_WIDTH =
  PANEL_METRICS.inset * 2 + PANEL_METRICS.buttonSize + PANEL_METRICS.buttonGap * 2
