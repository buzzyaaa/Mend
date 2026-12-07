import { expect, test } from 'nsh/test'

import { ensureUIIcons, uiIconUrl } from './lib/ui-icon-assets'
import { UI_ICON_SOURCES } from './lib/ui-icons'

test('every mapped UI icon resolves to a themeable SVG data URI', async () => {
  await ensureUIIcons()
  const names = Object.keys(UI_ICON_SOURCES) as (keyof typeof UI_ICON_SOURCES)[]
  for (const name of names) {
    const url = uiIconUrl(name)
    expect(url).not.toBe(null)
    expect(url?.startsWith('data:image/svg+xml,')).toBe(true)
    // 必须保留 currentColor，才能被 tintColor 或预着色变体按主题染色。
    expect(url).toContain('currentColor')
  }
})

test('UI icons only come from the two bundled Iconify collections', () => {
  for (const source of Object.values(UI_ICON_SOURCES)) {
    expect(source.pack === 'lucide' || source.pack === 'lucide-extended').toBe(true)
  }
})
