/** 分类图标存储键的命名空间。旧库里的 Material 名 / emoji 不带这个前缀。 */
export const SOFT3D_ICON_PREFIX = 'soft3d:'

/** 从存储键里取 Soft 3D 图标名；非本套图标返回 null。 */
export function soft3dIconName(icon: string | null | undefined): string | null {
  if (!icon || !icon.startsWith(SOFT3D_ICON_PREFIX)) return null
  return icon.slice(SOFT3D_ICON_PREFIX.length) || null
}
