/**
 * A chart bound to client state: `<LineChart :data="rows()" x="day" y="units" />`.
 *
 * The data is not known on the server. It arrives in the browser, from a
 * `fetch` into a `state()`, and changes there, so the chart is drawn here
 * every time it changes: the model is built again from the spec the server
 * handed over (`chartClientSpec`), and the SVG, legend, summary, data table
 * and the loading and empty states follow it. The interaction is mounted
 * again on the new model, the previous one disposed first, so no listener
 * outlives the drawing it belonged to.
 */
import type { ChartClientSpec, ChartModel } from './core'
import type { MountOptions } from './interaction'
import { buildChartModel, chartInput, chartText, rebuildsModel, renderChartSvg } from './core'
import { mountChart } from './interaction'

export interface LiveChartState {
  data?: unknown
  series?: unknown
  yDomain?: unknown
  loading?: unknown
  label?: unknown
}

export interface LiveChart {
  /** Draw the chart for the bound props' current values. */
  update: (state: LiveChartState) => void
  dispose: () => void
}

/** A bound prop as it arrives: the value itself, or the attribute's text when only that is there. */
export function parseLiveProp(name: string, raw: unknown): unknown {
  if (name === 'loading')
    return raw === true || raw === '' || raw === 'true'
  if (name === 'label')
    return raw == null ? '' : String(raw)
  if (typeof raw !== 'string')
    return raw
  try {
    return JSON.parse(raw)
  }
  catch {
    return undefined
  }
}

const inert = (el: Element | null): void => {
  if (el)
    (el as unknown as { __stx_inert_content?: boolean }).__stx_inert_content = true
}

function toggle(el: Element | null, shown: boolean): void {
  if (!el)
    return
  if (shown)
    el.removeAttribute('hidden')
  else
    el.setAttribute('hidden', '')
}

export function liveChart(root: HTMLElement, spec: ChartClientSpec, serverModel: ChartModel, options: MountOptions = {}): LiveChart {
  const q = <T extends Element = HTMLElement>(selector: string): T | null => root.querySelector<T>(selector)
  const props = spec.props
  const summaryId = root.getAttribute('aria-describedby') || q('[data-stx-chart-summary]')?.id || ''
  let dispose: (() => void) | null = null

  function setFigure(label: string, interactive: boolean): void {
    if (interactive) {
      root.setAttribute('tabindex', '0')
      root.setAttribute('role', 'group')
      root.setAttribute('aria-label', label)
      if (summaryId)
        root.setAttribute('aria-describedby', summaryId)
    }
    else {
      for (const name of ['tabindex', 'role', 'aria-label', 'aria-describedby'])
        root.removeAttribute(name)
    }
  }

  function drawLegend(model: ChartModel, legend: Array<{ label: string, color: string }>): void {
    const box = q('[data-stx-chart-legend]')
    const list = box?.querySelector('ul')
    if (!box || !list)
      return
    list.textContent = ''
    for (const item of legend) {
      const li = document.createElement('li')
      li.className = 'inline-flex gap-1.5 items-center'
      const swatch = document.createElement('span')
      swatch.className = 'inline-block h-2 w-2 rounded-full'
      swatch.style.background = item.color
      li.appendChild(swatch)
      li.appendChild(document.createTextNode(item.label))
      list.appendChild(li)
    }
    inert(list)
    toggle(box, legend.length > 0 && model.series.length > 1)
  }

  function drawTable(label: string, head: string[], rows: string[][]): void {
    const table = q('[data-stx-chart-table]')
    if (!table)
      return
    const caption = table.querySelector('caption')
    if (caption)
      caption.textContent = label
    const headRow = table.querySelector('thead tr')
    if (headRow) {
      headRow.textContent = ''
      for (const heading of head) {
        const th = document.createElement('th')
        th.setAttribute('scope', 'col')
        th.textContent = heading
        headRow.appendChild(th)
      }
    }
    const body = table.querySelector('tbody')
    if (body) {
      body.textContent = ''
      for (const row of rows) {
        const tr = document.createElement('tr')
        for (const cell of row) {
          const td = document.createElement('td')
          td.textContent = cell
          tr.appendChild(td)
        }
        body.appendChild(tr)
      }
    }
    inert(table)
  }

  function update(state: LiveChartState): void {
    const bound = spec.bound
    const label = (bound.includes('label') ? String(state.label ?? '') : String(props.label ?? '')) || 'Chart'
    const loading = bound.includes('loading') ? state.loading === true : spec.loading === true
    let model = serverModel
    if (rebuildsModel(bound)) {
      model = buildChartModel(chartInput(spec.type, {
        ...props,
        ...(bound.includes('data') && { data: state.data }),
        ...(bound.includes('series') && { series: state.series }),
        ...(bound.includes('yDomain') && { yDomain: state.yDomain }),
        label,
      }))
    }
    const empty = model.xs.length === 0
    const text = chartText(model, typeof props.xLabel === 'string' ? props.xLabel : undefined)

    toggle(q('[data-stx-chart-loading]'), loading)
    const loadingLabel = q('[data-stx-chart-loading-label]')
    if (loadingLabel)
      loadingLabel.textContent = `Loading ${label}`
    toggle(q('[data-stx-chart-empty]'), !loading && empty)
    toggle(q('[data-stx-chart-body]'), !loading && !empty)
    setFigure(label, !loading && !empty)

    // The interaction belongs to the drawing it was mounted on.
    if (dispose) {
      dispose()
      dispose = null
    }
    const tooltip = q('[data-stx-chart-tooltip]')
    if (tooltip)
      tooltip.hidden = true
    const live = q('[data-stx-chart-live]')
    if (live)
      live.textContent = ''

    drawLegend(model, text.legend)
    const summary = q('[data-stx-chart-summary]')
    if (summary) {
      summary.textContent = `${text.summary}. Use the arrow keys to step through the points.`
      inert(summary)
    }
    drawTable(label, text.tableHead, text.tableRows)

    const surface = q('[data-stx-chart-surface]')
    if (!surface)
      return
    if (empty) {
      surface.textContent = ''
      return
    }
    // Drawn at the surface's width when it has one; mountChart lays it out
    // again when the surface is first measured (a body shown just now).
    surface.innerHTML = renderChartSvg(model, Math.round(surface.clientWidth) || 640)
    inert(surface)
    dispose = mountChart(root, model, options)
  }

  return {
    update,
    dispose: () => {
      if (dispose)
        dispose()
      dispose = null
    },
  }
}
