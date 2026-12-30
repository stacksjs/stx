/**
 * Reading the first RENDER a native screen sends.
 *
 * The first render is the hydrated tree (stacksjs/stx#2384): bound values,
 * resolved classes, handler ids and keyed rows are in it, and a subtree
 * behind a false `:if` is not. Nothing is corrected by a MUTATE straight
 * after it, so a test asks the render, not the operations that follow.
 */

export interface RenderedNode {
  id: string
  type: string
  key?: string
  props: Record<string, unknown>
  style: Record<string, unknown>
  events: Record<string, string>
  children: Array<RenderedNode | string>
}

/** The document of the first RENDER in the messages a screen sent. */
export function firstRender(messages: ReadonlyArray<{ type?: unknown, payload?: unknown }>): RenderedNode {
  const render = messages.find(message => message.type === 'RENDER')
  if (!render)
    throw new Error('the screen sent no RENDER')
  return (render.payload as { document: RenderedNode }).document
}

/** Every node of a rendered tree, the root first. */
export function renderedNodes(root: RenderedNode | string | undefined | null): RenderedNode[] {
  if (!root || typeof root === 'string')
    return []
  return [root, ...root.children.flatMap(child => renderedNodes(child))]
}

/** The first node of a rendered tree that matches. */
export function findRendered(root: RenderedNode | undefined | null, match: (node: RenderedNode) => boolean): RenderedNode | undefined {
  return renderedNodes(root).find(match)
}

/** The text a rendered node draws: its own string children, joined. */
export function renderedText(node: RenderedNode | undefined): string {
  return (node?.children ?? []).filter((child): child is string => typeof child === 'string').join('')
}
