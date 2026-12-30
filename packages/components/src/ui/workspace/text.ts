/**
 * Finding text in a label, and cutting a label at what was found. No DOM.
 */

/** Where a match is in a text: from this character, up to but not including that one. */
export type MatchRange = [from: number, to: number]

export interface TextPiece {
  text: string
  match: boolean
}

/**
 * Lower case, with every character still where it was. `'İ'.toLowerCase()` is
 * two characters long, and a position found in it would point one place too
 * far into the text it came from.
 */
export function foldCase(text: string): string {
  const lower = text.toLowerCase()
  if (lower.length === text.length)
    return lower

  let folded = ''
  for (const character of text) {
    const next = character.toLowerCase()
    folded += next.length === character.length ? next : character
  }
  return folded
}

/** Every place `needle` is in `text`, left to right and never overlapping. The needle is already folded. */
export function findRanges(text: string, needle: string): MatchRange[] {
  if (needle === '')
    return []
  const folded = foldCase(text)
  const ranges: MatchRange[] = []
  for (let at = folded.indexOf(needle); at >= 0; at = folded.indexOf(needle, at + needle.length))
    ranges.push([at, at + needle.length])
  return ranges
}

/** Ranges as they can be drawn: whole numbers inside the text, in order, joined where they touch. */
export function cleanRanges(ranges: readonly (readonly number[])[] | null | undefined, length: number): MatchRange[] {
  if (!Array.isArray(ranges))
    return []
  const inside = ranges
    .filter(range => Array.isArray(range) && Number.isFinite(range[0]) && Number.isFinite(range[1]))
    .map((range): MatchRange => [Math.max(0, Math.floor(range[0])), Math.min(length, Math.floor(range[1]))])
    .filter(range => range[1] > range[0])
    .sort((a, b) => a[0] - b[0])

  const joined: MatchRange[] = []
  for (const range of inside) {
    const last = joined[joined.length - 1]
    if (last && range[0] <= last[1])
      last[1] = Math.max(last[1], range[1])
    else
      joined.push(range)
  }
  return joined
}

/** The text in pieces, the matched ones marked. Put together again they are the text. */
export function cutText(text: string, ranges: readonly (readonly number[])[] | null | undefined): TextPiece[] {
  const pieces: TextPiece[] = []
  let at = 0
  for (const [from, to] of cleanRanges(ranges, text.length)) {
    if (from > at)
      pieces.push({ text: text.slice(at, from), match: false })
    pieces.push({ text: text.slice(from, to), match: true })
    at = to
  }
  if (at < text.length)
    pieces.push({ text: text.slice(at), match: false })
  return pieces
}
