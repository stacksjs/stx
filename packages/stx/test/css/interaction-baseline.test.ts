/**
 * Tests for the opt-in shared interaction baseline, link shortcuts,
 * visual transition-freeze helper, and interaction snapshot auditor (#2389).
 */
import { WebView } from 'bun'
import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateCss, minifyCssText, resetCssCache } from '../../src/dev-server/ts-css'
import {
  auditInteractionSnapshot,
  CSS_EASE_IN_OUT,
  FREEZE_TRANSITIONS_CSS,
  freezeTransitionsCss,
  INTERACTION_LAYER_NAME,
  INTERACTION_SHORTCUTS,
  INTERACTIVE_CONTROL_SELECTOR,
  INTERACTIVE_TRANSITION_PROPERTIES,
  interactionBaselineCSS,
  interactionShortcuts,
  interactionsPreset,
  REDUCED_MOTION_TRANSITION_PROPERTIES,
  TAILWIND_EASE_IN_OUT,
} from '../../src/interactions'
import { mergeCssConfig } from '../../src/ts-css-config'
import { createBrowserFixture, isolatedBrowserBackend } from '../../test-utils/browser-fixture'

const tempDirs: string[] = []

afterEach(() => {
  resetCssCache()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('interaction baseline CSS generation (#2389)', () => {
  it('stays completely opt-in when omitted or false', () => {
    expect(interactionBaselineCSS()).toBe('')
    expect(interactionBaselineCSS(false)).toBe('')
    expect(interactionBaselineCSS({ enabled: false })).toBe('')
    expect(interactionShortcuts()).toEqual({})
    expect(interactionShortcuts(false)).toEqual({})
    expect(interactionShortcuts({ enabled: true, shortcuts: false })).toEqual({})

    const merged = mergeCssConfig({}, {})
    expect(merged.interactionsCSS).toBe('')
    expect(merged.tokenCSS).not.toContain('--t-interactive')
    expect(merged.tokenCSS).not.toContain(INTERACTION_LAYER_NAME)
    expect(merged.shortcuts['link-underline']).toBeUndefined()
    expect(merged.shortcuts['link-quiet']).toBeUndefined()
    expect(merged.shortcuts['link-fade']).toBeUndefined()
  })

  it('emits the token, :where() layer, focus ring, disabled guard, reduced motion, and link shortcuts when enabled', () => {
    const css = interactionBaselineCSS(true)
    expect(css).toContain(`@layer tc-base, ${INTERACTION_LAYER_NAME};`)
    expect(css).toContain(`@layer ${INTERACTION_LAYER_NAME} {`)
    expect(css).toContain('--t-interactive: 150ms ease-in-out;')
    expect(css).toContain(INTERACTIVE_CONTROL_SELECTOR)

    for (const prop of INTERACTIVE_TRANSITION_PROPERTIES)
      expect(css).toContain(`${prop} var(--t-interactive)`)

    // Never transitions layout geometry properties.
    expect(css).not.toContain('width var(--t-interactive)')
    expect(css).not.toContain('height var(--t-interactive)')

    expect(css).toContain(`${INTERACTIVE_CONTROL_SELECTOR}:focus-visible`)
    expect(css).toContain('outline: 2px solid var(--stx-accent, currentColor);')
    expect(css).toContain('outline-offset: 2px;')

    expect(css).toContain(':where(:disabled, [aria-disabled="true"])')
    expect(css).toContain('cursor: default;')
    expect(css).toContain('translate: none;')
    expect(css).toContain('scale: none;')
    expect(css).toContain('box-shadow: none;')

    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    const reducedBlock = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    for (const prop of REDUCED_MOTION_TRANSITION_PROPERTIES)
      expect(reducedBlock).toContain(`${prop} var(--t-interactive)`)
    expect(reducedBlock).not.toContain('translate var(--t-interactive)')
    expect(reducedBlock).not.toContain('scale var(--t-interactive)')

    // Minifying preserves layer order, custom property, :where(), and media query syntax.
    const minified = minifyCssText(css)
    expect(minified).toContain('@layer tc-base,stx-interactions;')
    expect(minified).toContain('@layer stx-interactions{')
    expect(minified).toContain('--t-interactive:150ms ease-in-out')
    expect(minified).toContain('@media (prefers-reduced-motion:reduce)')
  })

  it('supports custom easing curves, tokens, preset helper, and user shortcut overrides', () => {
    const preset = interactionsPreset({
      duration: '120ms',
      easing: TAILWIND_EASE_IN_OUT,
      focusRingColor: '#2563eb',
      focusRingOffset: '3px',
    })
    const merged = mergeCssConfig({}, {
      ...preset,
      shortcuts: {
        'link-fade': 'hover:opacity-75',
      },
    })

    expect(CSS_EASE_IN_OUT).toBe('ease-in-out')
    expect(TAILWIND_EASE_IN_OUT).toBe('cubic-bezier(0.4, 0, 0.2, 1)')
    expect(merged.interactionsCSS).toContain('--t-interactive: 120ms cubic-bezier(0.4, 0, 0.2, 1);')
    expect(merged.interactionsCSS).toContain('outline: 2px solid #2563eb;')
    expect(merged.interactionsCSS).toContain('outline-offset: 3px;')
    expect(merged.tokenCSS).toContain(merged.interactionsCSS)
    // Built-in shortcuts are registered, while explicit user overrides win.
    expect(merged.shortcuts['link-underline']).toBe(INTERACTION_SHORTCUTS['link-underline'])
    expect(merged.shortcuts['link-quiet']).toBe(INTERACTION_SHORTCUTS['link-quiet'])
    expect(merged.shortcuts['link-fade']).toBe('hover:opacity-75')
    // `interactions` is stx-owned and stays out of the ts-css generator config.
    expect(merged.config.interactions).toBeUndefined()
  })

  it('compiles built-in link shortcuts and layered baseline through generateCss and keeps cascade order in browser', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stx-interactions-')))
    tempDirs.push(tmp)
    fs.writeFileSync(
      path.join(tmp, 'stx.config.ts'),
      `export default { css: { interactions: true, minify: false } }\n`,
    )

    const origCwd = process.cwd()
    let generatedCss = ''
    try {
      process.chdir(tmp)
      resetCssCache()
      const html = `
        <a id="plain-link" href="/docs">Docs</a>
        <a id="underline-link" href="/u" class="link-underline">Underline</a>
        <a id="quiet-link" href="/q" class="link-quiet">Quiet</a>
        <a id="fade-link" href="/f" class="link-fade">Fade</a>
        <button id="override-btn" class="transition-none">No transition</button>
        <button id="disabled-btn" disabled>Disabled</button>
      `
      generatedCss = (await generateCss(html, tmp)) || ''
    }
    finally {
      process.chdir(origCwd)
    }

    expect(generatedCss).toContain('@layer tc-base, stx-interactions;')
    expect(generatedCss).toContain('@layer stx-interactions')
    expect(generatedCss).toContain('--t-interactive: 150ms ease-in-out;')
    expect(generatedCss).toContain('.link-underline')
    expect(generatedCss).toContain('text-underline-offset: 4px')
    expect(generatedCss).toContain('.link-quiet')
    expect(generatedCss).toContain('.link-fade:hover')
    expect(generatedCss).toContain('opacity: 0.85')

    const pageHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>${generatedCss}</style>
</head>
<body>
  <a id="plain-link" href="/docs">Docs</a>
  <a id="underline-link" href="/u" class="link-underline">Underline</a>
  <button id="override-btn" class="transition-none">No transition</button>
  <button id="disabled-btn" disabled>Disabled</button>
</body>
</html>`

    const fixture = createBrowserFixture({
      overallTimeoutMs: 20_000,
      assertionTimeoutMs: 5000,
      createServer: () => Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch() {
          return new Response(pageHtml, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
        },
      }),
      createView: () => new WebView({ headless: true, backend: isolatedBrowserBackend(process.platform, 'chrome') }),
    })

    try {
      await fixture.view.navigate(`${fixture.url}`)
      expect(await fixture.waitFor('Boolean(document.getElementById("plain-link"))', Boolean)).toBe(true)

      const styles = await fixture.view.evaluate(`(() => {
        const htmlCs = getComputedStyle(document.documentElement);
        const linkCs = getComputedStyle(document.getElementById("plain-link"));
        const underlineCs = getComputedStyle(document.getElementById("underline-link"));
        const overrideCs = getComputedStyle(document.getElementById("override-btn"));
        const disabledCs = getComputedStyle(document.getElementById("disabled-btn"));
        return {
          token: htmlCs.getPropertyValue("--t-interactive").trim(),
          linkTransitionProp: linkCs.transitionProperty,
          linkTransitionDur: linkCs.transitionDuration,
          underlineOffset: underlineCs.textUnderlineOffset,
          overrideTransitionProp: overrideCs.transitionProperty,
          disabledCursor: disabledCs.cursor,
        };
      })()`)

      expect(styles.token).toBe('150ms ease-in-out')
      expect(styles.linkTransitionProp).toContain('color')
      expect(styles.linkTransitionProp).toContain('background-color')
      expect(styles.linkTransitionProp).not.toContain('width')
      expect(styles.linkTransitionProp).not.toContain('height')
      expect(styles.linkTransitionDur).toContain('0.15s')
      expect(styles.underlineOffset).toBe('4px')
      // Unlayered utility beats @layer stx-interactions without !important.
      expect(styles.overrideTransitionProp).toBe('none')
      // @layer stx-interactions beats @layer tc-base preflight.
      expect(styles.disabledCursor).toBe('default')

      // Visual validator helper freezes transitions immediately.
      const frozenProp = await fixture.view.evaluate(`(() => {
        const style = document.createElement("style");
        style.textContent = ${JSON.stringify(FREEZE_TRANSITIONS_CSS)};
        document.head.appendChild(style);
        return getComputedStyle(document.getElementById("plain-link")).transitionProperty;
      })()`)
      expect(frozenProp).toBe('none')
    }
    finally {
      fixture.close()
    }
  }, 25_000)
})

describe('visual transition-freeze helper and interaction audit (#2389)', () => {
  it('returns raw CSS and style tag forms for freezeTransitionsCss', () => {
    expect(freezeTransitionsCss()).toBe(FREEZE_TRANSITIONS_CSS)
    expect(freezeTransitionsCss({ asStyleTag: true })).toBe(
      `<style data-stx-freeze-transitions>${FREEZE_TRANSITIONS_CSS}</style>`,
    )
    expect(freezeTransitionsCss({ asStyleTag: true, id: 'freeze' })).toBe(
      `<style id="freeze">${FREEZE_TRANSITIONS_CSS}</style>`,
    )
  })

  it('passes valid controls and flags broken hover, layout transitions, missing focus rings, and disabled hover effects', () => {
    const rest = {
      color: 'rgb(17, 24, 39)',
      backgroundColor: 'rgb(255, 255, 255)',
      borderColor: 'rgb(229, 231, 235)',
      boxShadow: 'none',
      transitionProperty: 'color, background-color, border-color, opacity',
      transitionDuration: '0.15s, 0.15s, 0.15s, 0.15s',
      outlineStyle: 'none',
      outlineWidth: '0px',
    }
    const goodHover = { ...rest, backgroundColor: 'rgb(243, 244, 246)' }
    const goodFocus = { ...rest, outlineStyle: 'solid', outlineWidth: '2px', outlineColor: 'rgb(37, 99, 235)' }

    expect(auditInteractionSnapshot(rest, goodHover, goodFocus)).toEqual({ ok: true, issues: [] })

    expect(auditInteractionSnapshot(rest, rest, goodFocus).issues).toContain('no-hover-change')
    expect(auditInteractionSnapshot(rest, { ...rest, borderColor: 'rgb(59, 130, 246)' }, goodFocus).issues)
      .toContain('border-only-hover')
    expect(auditInteractionSnapshot({ ...rest, transitionProperty: 'width, color' }, goodHover, goodFocus).issues)
      .toContain('transitions-layout')
    expect(auditInteractionSnapshot({ ...rest, transitionDuration: '0s' }, goodHover, goodFocus).issues)
      .toContain('missing-transition')
    expect(auditInteractionSnapshot(rest, goodHover, rest).issues)
      .toContain('missing-focus-ring')
    expect(auditInteractionSnapshot(
      { ...rest, disabled: true, cursor: 'default' },
      { ...rest, disabled: true, backgroundColor: 'rgb(200, 200, 200)', cursor: 'pointer' },
    ).issues).toContain('disabled-hover-effect')
  })
})
