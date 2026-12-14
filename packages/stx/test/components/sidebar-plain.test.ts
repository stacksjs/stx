import path from 'node:path'
import { describe, expect, it } from 'bun:test'
import { resolveSidebarTheme } from '../../../components/src/ui/sidebar/themes'
import { processDirectives } from '../../src/process'

/**
 * The `plain` (alias `rex`) sidebar theme — the default stx sidebar look.
 *
 * Matched to Rex's minimalist macOS chrome: bright neutral alabaster canvas
 * (`#fafafa` light, `#141416` dark), pure-white raised capsule pill (`#ffffff` /
 * `#232326`) with a crisp 1px hairline border (`ring-black/[0.06]`) and airy
 * ambient elevation shadow, muted section headers (`#8e8e93`), and neutral
 * carbon ink (`#18181b` / `#f4f4f5`).
 */

const componentsDir = path.resolve(__dirname, '../../../components/src/ui/sidebar')
const pagePath = path.resolve(__dirname, '../../../components/examples/__test__.stx')

async function render(template: string): Promise<string> {
  return processDirectives(template, {}, pagePath, { componentsDir } as any, new Set<string>())
}

const SECTIONS = `[
  { id: 'onboarding', label: 'Onboarding', items: [
    { id: 'shell', label: 'Window c46139cf', icon: 'i-f7-terminal', active: true },
    { id: 'logs', label: 'Logs', icon: 'i-f7-doc-text', count: 4 },
  ] },
]`

describe('plain (Rex) default sidebar theme', () => {
  it('is the default Sidebar theme when no theme or spaces are passed', async () => {
    const result = await render(`<body><Sidebar placement="static" :sections="${SECTIONS}" /></body>`)

    expect(result).toContain('data-sidebar-theme="plain"')
    expect(result).toContain('data-sidebar-selection="classes"')
    expect(result).toContain('bg-[#fafafa]')
    expect(result).toContain('dark:bg-[#141416]')
    expect(result).toContain('text-[#18181b]')
    expect(result).toContain('text-[#8e8e93]')
  })

  it('paints the selected row as a pure-white raised pill with crisp 1px hairline and airy shadow', async () => {
    const theme = resolveSidebarTheme()

    expect(theme).toBe(resolveSidebarTheme('plain'))
    expect(theme).toBe(resolveSidebarTheme('rex'))
    expect(theme.item.base).toContain('rounded-full')
    expect(theme.item.base).toContain('h-[34px]')
    expect(theme.item.active).toContain('bg-white')
    expect(theme.item.active).toContain('dark:bg-[#232326]')
    expect(theme.item.active).toContain('ring-1 ring-black/[0.06]')
    expect(theme.item.active).toContain('shadow-[0_2px_8px_rgba(0,0,0,0.05)')

    const result = await render(`<body><Sidebar placement="static" :sections="${SECTIONS}" /></body>`)
    expect(result).toContain('data-active="true"')
    expect(result).toContain('ring-black/[0.06]')
    expect(result).not.toContain('class="stx-sidebar-rim"')
  })
})
