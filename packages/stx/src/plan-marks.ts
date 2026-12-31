/**
 * The marks a page plan leaves in a page while the pipeline renders it.
 *
 * A mark is one plain word, so it is text between tags, an attribute inside
 * one, and an identifier inside an expression, and no pass takes it for syntax.
 *
 * @module plan-marks
 */

const PREFIX = 'stxzqmark'

export function planMark(id: number): string {
  return `${PREFIX}${id}z`
}

/** Every mark, with its number as the first group. A new expression each time: `g` keeps a position. */
export function planMarkPattern(): RegExp {
  return new RegExp(`${PREFIX}(\\d+)z`, 'g')
}

export function hasPlanMark(text: string): boolean {
  return text.includes(PREFIX)
}
