/**
 * Regression tests for hover states, focus-visible rings, and 150ms ease-in-out
 * transition timing across macOS Settings controls (#2397), auth controls
 * (#2398), and SegmentedControl (#2399).
 */
import { describe, expect, it } from 'bun:test'
import path from 'node:path'
import { generateCss } from '../../stx/src/dev-server/ts-css'
import { processDirectives } from '../../stx/src/process'

const ROOT = path.resolve(import.meta.dir, '..')
const UI_DIR = path.join(ROOT, 'src/ui')

async function renderMarkup(body: string, componentsDir = UI_DIR): Promise<string> {
  return processDirectives(
    body,
    {},
    path.join(ROOT, 'interaction-polish-fixture.stx'),
    { componentsDir, root: ROOT, buildMode: 'serve', cache: false } as any,
    new Set<string>(),
  )
}

function extractStyles(html: string): string {
  return [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)]
    .map(match => match[1] ?? '')
    .join('\n')
}

function extractReducedMotionBlock(css: string): string {
  return [...css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?\}\s*)\}/g)]
    .map(match => match[1] ?? '')
    .join('\n')
}

describe('macOS Settings controls hover, focus-visible, and 150ms ease-in-out timing (#2397)', () => {
  it('AppearancePicker exposes direct hover, focus-visible outline, and 150ms ease-in-out transitions', async () => {
    const html = await renderMarkup('<AppearancePicker value="auto" label="Appearance" />', path.join(UI_DIR, 'appearance-picker'))
    const css = extractStyles(html)

    expect(css).toContain('transition: background-color var(--t-interactive, 150ms ease-in-out), opacity var(--t-interactive, 150ms ease-in-out)')
    expect(css).toContain('transition: border-color var(--t-interactive, 150ms ease-in-out), box-shadow var(--t-interactive, 150ms ease-in-out)')
    expect(css).toContain('.stx-appearance-option:not(:disabled):hover { opacity: 0.92; }')
    expect(css).toContain('.stx-appearance-option:not([aria-checked="true"]):not(:disabled):hover .stx-appearance-caption')
    expect(css).toContain('.stx-appearance-option:not(:disabled):hover .stx-appearance-thumb')
    expect(css).toMatch(/\.stx-appearance-option:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus-ring, var\(--stx-mac-accent\)\)/)
    expect(css).not.toContain('150ms ease;')
    // Paint transitions stay active under reduced motion.
    expect(extractReducedMotionBlock(css)).not.toContain('.stx-appearance-frame::after')
  })

  it('NumberInput variant="mac" gives Increment and Decrement per-button hover and focus-visible outlines', async () => {
    const html = await renderMarkup('<NumberInput variant="mac" value="3" min="0" max="10" />', path.join(UI_DIR, 'input'))
    const css = extractStyles(html)

    expect(css).toContain('transition: box-shadow var(--t-interactive, 150ms ease-in-out)')
    expect(css).toContain('transition: background-color var(--t-interactive, 150ms ease-in-out), color var(--t-interactive, 150ms ease-in-out)')
    expect(css).toMatch(/\.stx-mac-stepper-button:not\(:disabled\):hover\s*\{[^}]*background:\s*var\(--stx-mac-hover\)/)
    expect(css).toMatch(/\.stx-mac-stepper-button:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus-ring, var\(--stx-mac-accent\)\)/)
    expect(css).toContain('.stx-mac-stepper-buttons:has(:focus-visible)')
    expect(css).not.toContain('150ms ease;')
  })

  it('Switch variant="mac" eases over 150ms ease-in-out, exposes hover, direct focus outline, and movement-only reduced motion', async () => {
    const html = await renderMarkup('<Switch variant="mac" checked label="Tint" />', path.join(UI_DIR, 'switch'))
    const css = extractStyles(html)
    const reduced = extractReducedMotionBlock(css)

    expect(css).toContain('transition: background-color var(--t-interactive, 150ms ease-in-out), box-shadow var(--t-interactive, 150ms ease-in-out)')
    expect(css).toContain('transition: transform var(--t-interactive, 150ms ease-in-out)')
    expect(css).toMatch(/\.stx-mac-switch:not\(:disabled\):hover\s*\{[^}]*background:/)
    expect(css).toMatch(/\.stx-mac-switch\[aria-checked='true'\]:not\(:disabled\):hover\s*\{[^}]*background:/)
    expect(css).toMatch(/\.stx-mac-switch:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus-ring, var\(--stx-mac-accent\)\)/)
    expect(css).toContain('box-shadow: var(--stx-mac-focus-ring)')
    expect(css).not.toContain('150ms ease;')
    // Knob movement stops under reduced motion; track colour fade stays active.
    expect(reduced).toContain('.stx-mac-switch-knob')
    expect(reduced).not.toMatch(/\.stx-mac-switch(?![a-z-])/)
  })

  it('SettingsRow exposes direct hover, focus-visible outline, and 150ms ease-in-out timing on navigable rows', async () => {
    const html = await renderMarkup('<SettingsRow label="About" to="about" />', path.join(UI_DIR, 'settings'))
    const css = extractStyles(html)
    const reduced = extractReducedMotionBlock(css)

    expect(css).toContain('transition: background-color var(--t-interactive, 150ms ease-in-out), color var(--t-interactive, 150ms ease-in-out)')
    expect(css).toContain('transition: background-color var(--t-interactive, 150ms ease-in-out), box-shadow var(--t-interactive, 150ms ease-in-out)')
    expect(css).toMatch(/:where\(\[data-settings-row\]\[data-navigate\]:not\(\[data-disabled\]\):not\(\[aria-disabled="true"\]\):hover\)\s*\{[^}]*background-color:\s*var\(--stx-mac-hover\)/)
    expect(css).toMatch(/:where\(\[data-settings-row\]\[data-navigate\]:focus-visible\)\s*\{[^}]*outline:\s*2px solid var\(--focus-ring, var\(--stx-mac-accent\)\)/)
    expect(css).not.toContain('150ms ease;')
    expect(reduced).toContain('animation: none')
    expect(reduced).not.toContain('transition: none')
  })

  it('SettingsSidebarItem eases over var(--t-interactive, 150ms ease-in-out) with direct focus-visible outline', async () => {
    const html = await renderMarkup('<SettingsSidebarItem id="general" label="General" />', path.join(UI_DIR, 'settings'))
    const css = extractStyles(html)

    expect(css).toContain('transition: background-color var(--t-interactive, 150ms ease-in-out), color var(--t-interactive, 150ms ease-in-out)')
    expect(css).toMatch(/\.stx-settings-item:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus-ring, var\(--stx-mac-accent\)\)/)
    expect(css).not.toContain('120ms ease')
    expect(extractReducedMotionBlock(css)).not.toContain('transition: none')
  })
})

describe('auth dashboard controls transitions, hover states, and focus-ring override (#2398)', () => {
  it('Login renders 150ms ease-in-out transitions, remember-me hover, link underline easing, disabled guards, and --focus-ring override', async () => {
    const html = await renderMarkup('<Login />', path.join(UI_DIR, 'auth'))
    const css = extractStyles(html)
    const generated = await generateCss(html)

    expect(html).toContain('data-stx-auth')
    expect(html).toContain('data-stx-auth-card')
    // Remember-me label: cursor-pointer, transition-opacity, duration-150, ease-in-out, hover:opacity-80
    expect(html).toMatch(/<label\s+for="[^"]+-remember-me"\s+class="[^"]*cursor-pointer[^"]*transition-opacity duration-150 ease-in-out hover:opacity-80[^"]*">/)
    // Auth links: transition-colors duration-150 ease-in-out + underline easing + hover:text-link-hover
    expect(html).toContain('underline decoration-transparent underline-offset-4 transition-colors duration-150 ease-in-out hover:text-link-hover hover:decoration-current')
    // Submit button: transition, hover, disabled guard, focus outline
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*class="[^"]*stx-auth-submit[^"]*transition-colors duration-150 ease-in-out hover:bg-accent-solid-hover[^"]*disabled:cursor-not-allowed[^"]*"/)
    // Shared auth stylesheet: 150ms ease-in-out, reduced-motion split, --focus-ring override
    expect(css).toContain('var(--t-interactive, 150ms ease-in-out)')
    expect(css).toContain('@media (prefers-reduced-motion: no-preference)')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).toContain(':not(:disabled):hover')
    expect(css).toContain('outline-color: var(--focus-ring, var(--stx-accent))')
    // Generated ts-css includes the transition and hover utilities.
    expect(generated).toContain('.duration-150')
    expect(generated).toContain('.hover\\:opacity-80:hover')
    expect(generated).toContain('.hover\\:decoration-current:hover')
  })

  it('Signup and TwoFactorChallenge expose matching 150ms transitions, reduced-motion guards, and --focus-ring overrides', async () => {
    for (const tag of ['<Signup />', '<TwoFactorChallenge />']) {
      const html = await renderMarkup(tag, path.join(UI_DIR, 'auth'))
      const css = extractStyles(html)

      expect(html, tag).toContain('data-stx-auth')
      expect(html, tag).toContain('data-stx-auth-card')
      expect(html, tag).toContain('stx-auth-submit')
      expect(html, tag).toContain('transition-colors duration-150 ease-in-out')
      expect(css, tag).toContain('var(--t-interactive, 150ms ease-in-out)')
      expect(css, tag).toContain('@media (prefers-reduced-motion: no-preference)')
      expect(css, tag).toContain('outline-color: var(--focus-ring, var(--stx-accent))')
    }
  })

  it('SocialSignInButton eases over 150ms ease-in-out with motion-safe press and --focus-ring support', async () => {
    const html = await renderMarkup('<SocialSignInButton provider="google" />', path.join(UI_DIR, 'auth'))
    const css = extractStyles(html)

    expect(html).toContain('duration-150 ease-in-out')
    expect(html).toContain('motion-safe:active:scale-[0.99]')
    expect(html).toContain('focus-visible:outline-accent')
    expect(css).toContain('outline-color: var(--focus-ring, var(--stx-accent))')
  })
})

describe('SegmentedControl unselected hover state and 150ms ease-in-out timing (#2399)', () => {
  it('default web variant applies 150ms ease-in-out and unselected hover styling only to enabled inactive segments', async () => {
    const html = await renderMarkup(
      `<SegmentedControl value="day" label="Range" :options="[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month', disabled: true }]" />`,
      path.join(UI_DIR, 'segmented-control'),
    )
    const serverButtons = [...html.matchAll(/<button\b[^>]*data-stx-server-segment[\s\S]*?<\/button>/g)].map(m => m[0])
    expect(serverButtons).toHaveLength(3)

    const [selected, unselected, disabledSegment] = serverButtons
    // All web segments use 150ms ease-in-out transition timing.
    for (const btn of serverButtons)
      expect(btn).toContain('transition-colors duration-150 ease-in-out')

    // Selected segment keeps raised fill without unselected hover class.
    expect(selected).toContain('bg-panel')
    expect(selected).not.toContain('hover:bg-panel/60')

    // Unselected enabled segment has hover background and text elevation.
    expect(unselected).toContain('bg-transparent hover:bg-panel/60 hover:text-fg')
    expect(unselected).toContain('group-hover:text-fg')

    // Disabled unselected segment never receives hover styling.
    expect(disabledSegment).not.toContain('hover:bg-panel/60')
    expect(disabledSegment).not.toContain('group-hover:text-fg')

    // Compiled ts-css emits the hover utility rules.
    const generated = await generateCss(html)
    expect(generated).toContain('.hover\\:bg-panel\\/60:hover')
    expect(generated).toContain('.group:hover .group-hover\\:text-fg')
  })

  it('macOS variant eases over 150ms ease-in-out, adds unselected hover, direct focus outline, and preserves paint fades under reduced motion', async () => {
    const html = await renderMarkup(
      `<SegmentedControl variant="mac" value="day" label="Range" :options="['day', 'week']" />`,
      path.join(UI_DIR, 'segmented-control'),
    )
    const css = extractStyles(html)

    expect(css).toContain('transition: background-color var(--t-interactive, 150ms ease-in-out), box-shadow var(--t-interactive, 150ms ease-in-out), color var(--t-interactive, 150ms ease-in-out)')
    expect(css).toMatch(/\.stx-mac-segment:not\(\[aria-pressed='true'\]\):not\(:disabled\):hover\s*\{[^}]*background:\s*var\(--stx-mac-hover\)/)
    expect(css).toMatch(/\.stx-mac-segment:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus-ring, var\(--stx-mac-accent\)\)/)
    expect(css).not.toContain('150ms ease,')
    expect(extractReducedMotionBlock(css)).not.toContain('.stx-mac-segment')
  })
})

describe('web Switch hover states and 150ms ease-in-out timing (#2405)', () => {
  it('renders 150ms ease-in-out timing and hover feedback on enabled label and track', async () => {
    const html = await renderMarkup('<Switch label="Dark mode" />', path.join(UI_DIR, 'switch'))
    const generated = await generateCss(html)

    expect(html).not.toContain('duration-200')
    expect(html).toContain('duration-150 ease-in-out')
    expect(html).toContain('group cursor-pointer hover:text-fg')
    expect(html).toContain('hover:ring-2 hover:ring-line-hover group-hover:ring-2 group-hover:ring-line-hover')
    expect(html).toContain('hover:bg-accent-solid-hover group-hover:bg-accent-solid-hover hover:ring-2 hover:ring-accent/30 group-hover:ring-2 group-hover:ring-accent/30')
    expect(html).toContain('motion-reduce:transition-none')
    expect(generated).toContain('.hover\\:text-fg:hover')
    expect(generated).toContain('.hover\\:ring-line-hover:hover')
    expect(generated).toContain('.group:hover .group-hover\\:ring-line-hover')
    expect(generated).toContain('.hover\\:bg-accent-solid-hover:hover')
  })

  it('omits label pointer cursor and hover styling when disabled', async () => {
    const html = await renderMarkup('<Switch disabled label="Locked" />', path.join(UI_DIR, 'switch'))
    const labelTag = html.match(/<label\b[^>]*>/)?.[0] ?? ''

    expect(labelTag).toContain('cursor-not-allowed')
    expect(labelTag).not.toContain('cursor-pointer')
    expect(labelTag).not.toContain('hover:text-fg')
    expect(labelTag).not.toContain('group')
  })
})
