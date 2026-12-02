/**
 * The client half of a chart (stacksjs/stx#2318): everything the server
 * cannot do. The SVG is already on the page; this lays it out again at the
 * container's real width, and adds the crosshair, the tooltip and keyboard
 * stepping, reporting the active datum through `onHover`.
 */
import type { ChartModel } from './core'
import { describeDatum, layoutChart, nearestIndex, renderChartSvg } from './core'

export interface HoverDetail {
  index: number
  datum: unknown
  x: string
  values: Array<{ series: string, value: number | null, label: string }>
}

export interface MountOptions {
  onHover?: (detail: HoverDetail | null) => void
}

export function mountChart(root: HTMLElement, model: ChartModel, options: MountOptions = {}): () => void {
  const surface = root.querySelector<HTMLElement>('[data-stx-chart-surface]')
  const tooltip = root.querySelector<HTMLElement>('[data-stx-chart-tooltip]')
  const live = root.querySelector<HTMLElement>('[data-stx-chart-live]')
  if (!surface || !model.xs.length)
    return () => {}

  let width = Number(surface.querySelector('svg')?.getAttribute('data-chart-width')) || 0
  let active = -1

  function svg(): SVGSVGElement | null {
    return surface!.querySelector('svg')
  }

  function render(next: number): void {
    if (!next || Math.abs(next - width) < 1)
      return
    width = next
    // The model's strings are escaped by renderChartSvg; marked inert so the
    // runtime never reads a datum's braces as an expression.
    surface!.innerHTML = renderChartSvg(model, width)
    ;(surface as unknown as { __stx_inert_content?: boolean }).__stx_inert_content = true
    if (active >= 0)
      show(active, false)
  }

  function show(index: number, announce: boolean): void {
    const el = svg()
    if (!el || index < 0 || index >= model.xs.length)
      return
    active = index
    const layout = layoutChart(model, width || el.viewBox.baseVal.width || 640)
    const x = layout.x(index)
    const focus = el.querySelector('[data-chart-focus]')
    const crosshair = el.querySelector('[data-chart-crosshair]')
    if (crosshair) {
      crosshair.setAttribute('x1', String(x))
      crosshair.setAttribute('x2', String(x))
    }
    model.series.forEach((s, si) => {
      const marker = el.querySelector(`[data-chart-marker="${si}"]`)
      if (!marker)
        return
      const v = s.values[index]
      if (v === null || v === undefined || model.type === 'bar') {
        marker.setAttribute('visibility', 'hidden')
        return
      }
      marker.setAttribute('visibility', 'visible')
      marker.setAttribute('cx', String(x))
      marker.setAttribute('cy', String(layout.y(v)))
    })
    focus?.setAttribute('visibility', 'visible')

    const text = describeDatum(model, index)
    if (tooltip) {
      tooltip.textContent = ''
      const heading = document.createElement('div')
      heading.className = 'font-medium'
      heading.textContent = model.xLabels[index] ?? ''
      tooltip.appendChild(heading)
      for (const s of model.series) {
        const row = document.createElement('div')
        row.className = 'flex items-center gap-2'
        const swatch = document.createElement('span')
        swatch.setAttribute('aria-hidden', 'true')
        swatch.className = 'inline-block h-2 w-2 rounded-full'
        swatch.style.background = s.color
        row.appendChild(swatch)
        row.appendChild(document.createTextNode(`${s.label}: ${s.labels[index] ?? '—'}`))
        tooltip.appendChild(row)
      }
      ;(tooltip as unknown as { __stx_inert_content?: boolean }).__stx_inert_content = true
      tooltip.hidden = false
      // Placed in the surface's own pixels: the svg is drawn 1:1 once laid out.
      const scale = el.getBoundingClientRect().width / (width || 1) || 1
      const left = x * scale
      const flip = left > (surface!.clientWidth || width) * 0.6
      tooltip.style.left = `${Math.round(left)}px`
      tooltip.style.transform = flip ? 'translate(calc(-100% - 12px), 0)' : 'translate(12px, 0)'
    }
    if (announce && live)
      live.textContent = text

    options.onHover?.({
      index,
      datum: model.data[index],
      x: model.xLabels[index] ?? '',
      values: model.series.map(s => ({ series: s.label, value: s.values[index] ?? null, label: s.labels[index] ?? '—' })),
    })
  }

  function clear(): void {
    if (active < 0)
      return
    active = -1
    svg()?.querySelector('[data-chart-focus]')?.setAttribute('visibility', 'hidden')
    if (tooltip)
      tooltip.hidden = true
    options.onHover?.(null)
  }

  function onPointer(event: PointerEvent | MouseEvent): void {
    const el = svg()
    if (!el)
      return
    const rect = el.getBoundingClientRect()
    const scale = rect.width ? (width || rect.width) / rect.width : 1
    const layout = layoutChart(model, width || rect.width || 640)
    const index = nearestIndex(model, layout, (event.clientX - rect.left) * scale)
    if (index !== active)
      show(index, false)
  }

  function onKey(event: KeyboardEvent): void {
    const last = model.xs.length - 1
    let next = -1
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp')
      next = active < 0 ? 0 : Math.min(last, active + 1)
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown')
      next = active < 0 ? last : Math.max(0, active - 1)
    else if (event.key === 'Home')
      next = 0
    else if (event.key === 'End')
      next = last
    else if (event.key === 'Escape') {
      clear()
      return
    }
    if (next < 0)
      return
    event.preventDefault()
    show(next, true)
  }

  surface.addEventListener('pointermove', onPointer)
  surface.addEventListener('pointerleave', clear)
  root.addEventListener('keydown', onKey)
  root.addEventListener('blur', clear)

  let observer: ResizeObserver | null = null
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => render(Math.round(surface.clientWidth)))
    observer.observe(surface)
  }
  render(Math.round(surface.clientWidth))

  return () => {
    observer?.disconnect()
    surface.removeEventListener('pointermove', onPointer)
    surface.removeEventListener('pointerleave', clear)
    root.removeEventListener('keydown', onKey)
    root.removeEventListener('blur', clear)
  }
}
