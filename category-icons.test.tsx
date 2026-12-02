import { expect, test } from 'nsh/test'

import { categoryEmoji, categoryIconLabel } from './lib/category-icons'
import { soft3dIconName } from './lib/category-icon-key'
import { ensureSoft3dIcons, soft3dIconId, soft3dIconUrl, soft3dIcons } from './lib/soft3d-icons'

test('soft3d icon ids round-trip, legacy icons keep their emoji', async () => {
  await ensureSoft3dIcons()
  const id = soft3dIconId('credit-card')
  expect(id).toBe('soft3d:credit-card')
  expect(soft3dIconName(id)).toBe('credit-card')
  expect(soft3dIconUrl(id)).not.toBe(null)

  // 旧库里的 Material 名不带前缀，必须回退到原来的 emoji，不能显示空图标。
  expect(soft3dIconName('work')).toBe(null)
  expect(soft3dIconUrl('work')).toBe(null)
  expect(categoryEmoji('work')).toBe('💼')
  expect(categoryIconLabel('work')).toBe('💼')
  expect(categoryEmoji(null)).toBe('📁')

  // 标题只能用文字的场合显示可读名称，不显示 📁。
  expect(categoryIconLabel(id)).toBe('credit card')
})

test('all bundled soft3d icons are unique and resolvable', async () => {
  await ensureSoft3dIcons()
  const icons = soft3dIcons()
  // 默认只打包常用 30 枚，完整 1000 枚由用户在设置里下载后自动扩展。
  expect(icons.length).toBe(30)
  expect(new Set(icons.map((icon) => icon.name)).size).toBe(30)
  expect(icons.every((icon) => soft3dIconUrl(soft3dIconId(icon.name)) === icon.url)).toBe(true)
})
