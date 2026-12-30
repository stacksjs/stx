/**
 * Ranking names against a few typed letters. No DOM and no imports outside
 * this folder, so a host can run it in a worker or on a server.
 *
 * The letters have to be in the name, in order, and not necessarily together:
 * `ordit` finds `order_items`. Of all the ways they fit, the best one counts:
 * letters that start a word (after a separator, or at a capital: `oI` in
 * `orderItems`) and letters that follow each other are worth more than letters
 * picked out of the middle.
 */
import type { MatchRange } from '../text'
import { foldCase } from '../text'

export interface TextRank {
  /** Higher is better. Comparable between names ranked against the same query. */
  score: number
  /** Where the letters are, for highlighting. */
  matches: MatchRange[]
}

export interface Ranked<T> extends TextRank {
  item: T
}

export interface RankOptions<T> {
  /** What to rank an item by. Default: its `label`, or the item itself when it is text. */
  text?: (item: T) => string
  /** Keep the best so many. Default: all that match. */
  limit?: number
}

const LETTER = 16
const WORD_START = 10
const NAME_START = 14
const FOLLOWS = 12
const SAME_CASE = 1
const GAP_OPEN = 4
const GAP_NEXT = 1
const WHOLE_NAME = 30
const NO = Number.NEGATIVE_INFINITY

/** Past this a name is text, and ranking a page of it letter by letter is not worth the time. */
const LONGEST = 512

const isLower = (code: number): boolean => code >= 97 && code <= 122
const isUpper = (code: number): boolean => code >= 65 && code <= 90
const isDigit = (code: number): boolean => code >= 48 && code <= 57
// Anything outside ASCII counts as a letter: a word in Greek has no separators in it.
const isWord = (code: number): boolean => isLower(code) || isUpper(code) || isDigit(code) || code > 127

/** What a letter is worth for where it stands. */
function placeBonus(text: string, at: number): number {
  if (at === 0)
    return NAME_START
  const before = text.charCodeAt(at - 1)
  const here = text.charCodeAt(at)
  if (!isWord(here))
    return 0
  if (!isWord(before))
    return WORD_START
  if (isUpper(here) && (isLower(before) || isDigit(before)))
    return WORD_START
  // The last capital of a run starts the next word: the P of `HTTPServer` does not, the S does.
  if (isUpper(here) && isUpper(before) && at + 1 < text.length && isLower(text.charCodeAt(at + 1)))
    return WORD_START
  if (isDigit(here) && !isDigit(before))
    return WORD_START / 2
  return 0
}

/**
 * How well a query fits a name, or null when its letters are not all there.
 * Spaces in the query are left out, so `order items` finds `order_items`. An
 * empty query fits everything, equally.
 */
export function rankText(query: string, text: string): TextRank | null {
  const typed = query.replace(/\s+/g, '')
  if (typed === '')
    return { score: 0, matches: [] }
  const name = text.length > LONGEST ? text.slice(0, LONGEST) : text
  const letters = foldCase(typed)
  const folded = foldCase(name)
  const rows = letters.length
  const columns = folded.length
  if (rows > columns)
    return null

  // Most names of a long list are not a match, and this says so quickly.
  let at = -1
  for (let row = 0; row < rows; row++) {
    at = folded.indexOf(letters.charAt(row), at + 1)
    if (at < 0)
      return null
  }

  // `ends[row][column]`: the best score with this letter of the query exactly
  // here. `from` remembers where the letter before it was.
  const ends = new Float64Array(rows * columns).fill(NO)
  const from = new Int16Array(rows * columns).fill(-1)
  for (let row = 0; row < rows; row++) {
    const letter = letters.charCodeAt(row)
    // The best place for the letter before, with the gap since then taken off.
    let reach = NO
    let reachFrom = -1
    for (let column = row; column < columns; column++) {
      if (row > 0 && column >= 2) {
        const candidate = ends[(row - 1) * columns + column - 2] - GAP_OPEN
        reach -= GAP_NEXT
        if (candidate >= reach) {
          reach = candidate
          reachFrom = column - 2
        }
      }
      if (folded.charCodeAt(column) !== letter)
        continue
      const own = LETTER + placeBonus(name, column) + (name.charCodeAt(column) === typed.charCodeAt(row) ? SAME_CASE : 0)
      const cell = row * columns + column
      if (row === 0) {
        // Letters skipped at the front cost a little, up to a point.
        ends[cell] = own - Math.min(column, 6) * GAP_NEXT
        continue
      }
      const together = column > 0 ? ends[cell - columns - 1] + FOLLOWS : NO
      if (together >= reach) {
        ends[cell] = together + own
        from[cell] = column - 1
      }
      else {
        ends[cell] = reach + own
        from[cell] = reachFrom
      }
    }
  }

  let end = -1
  let best = NO
  for (let column = rows - 1; column < columns; column++) {
    const score = ends[(rows - 1) * columns + column]
    if (score > best) {
      best = score
      end = column
    }
  }
  if (end < 0)
    return null

  const matches: MatchRange[] = []
  for (let row = rows - 1, column = end; row >= 0; row--) {
    const first = matches[0]
    if (first && first[0] === column + 1)
      first[0] = column
    else
      matches.unshift([column, column + 1])
    column = from[row * columns + column]
  }
  return { score: folded === letters ? best + WHOLE_NAME : best, matches }
}

/**
 * The items that match, best first. Equal scores go to the shorter name, and
 * then stay in the order they came in. An empty query returns them all as they
 * are, up to the limit.
 */
export function rankItems<T>(query: string, items: readonly T[], options: RankOptions<T> = {}): Ranked<T>[] {
  const textOf = options.text ?? ((item: T): string => typeof item === 'string' ? item : String((item as { label?: unknown })?.label ?? ''))
  const limit = options.limit != null && options.limit >= 0 ? options.limit : Number.POSITIVE_INFINITY
  if (query.trim() === '')
    return (limit < items.length ? items.slice(0, limit) : items).map(item => ({ item, score: 0, matches: [] }))

  const found: Array<Ranked<T> & { length: number }> = []
  for (const item of items) {
    const text = textOf(item)
    const rank = rankText(query, text)
    if (rank)
      found.push({ item, score: rank.score, matches: rank.matches, length: text.length })
  }
  found.sort((a, b) => b.score - a.score || a.length - b.length)
  return found.slice(0, limit).map(({ item, score, matches }) => ({ item, score, matches }))
}
