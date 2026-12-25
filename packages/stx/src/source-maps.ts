/**
 * Source Maps for stx Templates
 *
 * Provides source map generation for compiled templates, enabling
 * better debugging by mapping generated output back to source templates.
 *
 * ## Features
 *
 * - V3 Source Map format compatible with browsers and tools
 * - Tracks line/column mappings from source to generated
 * - Supports multiple source files (includes, components)
 * - Base64 VLQ encoding for compact representation
 *
 * ## Usage
 *
 * ```typescript
 * const generator = new SourceMapGenerator('output.html')
 * generator.addSource('template.stx', templateContent)
 *
 * // During template processing, add mappings
 * generator.addMapping({
 *   generated: { line: 1, column: 0 },
 *   source: 'template.stx',
 *   original: { line: 1, column: 0 }
 * })
 *
 * // Get the source map
 * const sourceMap = generator.toJSON()
 * const inlineMap = generator.toInlineComment()
 * ```
 *
 * @module source-maps
 */

import { Buffer } from 'node:buffer'

// =============================================================================
// Types
// =============================================================================

/**
 * Position in source or generated code
 */
export interface Position {
  /** 1-based line number */
  line: number
  /** 0-based column number */
  column: number
}

/**
 * A single mapping from generated to original position
 */
export interface Mapping {
  /** Position in generated code */
  generated: Position
  /** Source file path (optional for unmapped sections) */
  source?: string
  /** Position in original source (required if source is provided) */
  original?: Position
  /** Name/symbol at this position (optional) */
  name?: string
}

/**
 * V3 Source Map format
 * @see https://sourcemaps.info/spec.html
 */
export interface SourceMapV3 {
  /** Source map version (always 3) */
  version: 3
  /** Generated file name */
  file?: string
  /** Root path for source files */
  sourceRoot?: string
  /** List of source file paths */
  sources: string[]
  /** Original source contents (optional) */
  sourcesContent?: (string | null)[]
  /** List of symbol names */
  names: string[]
  /** VLQ-encoded mappings */
  mappings: string
}

// =============================================================================
// VLQ Encoding
// =============================================================================

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_DECODE = new Int8Array(128).fill(-1)
for (let i = 0; i < BASE64_CHARS.length; i++) {
  BASE64_DECODE[BASE64_CHARS.charCodeAt(i)] = i
}

/**
 * Encode a number as Base64 VLQ
 */
export function encodeVLQ(value: number): string {
  let vlq = value < 0
    ? ((-value) << 1) + 1
    : value << 1

  let encoded = ''
  do {
    let digit = vlq & 0b11111
    vlq >>>= 5
    if (vlq > 0) {
      digit |= 0b100000 // continuation bit
    }
    encoded += BASE64_CHARS[digit]
  } while (vlq > 0)

  return encoded
}

/**
 * Decode Base64 VLQ to number
 */
export function decodeVLQ(encoded: string): { value: number, rest: string } {
  let value = 0
  let shift = 0
  let i = 0
  let digit: number

  do {
    const code = encoded.charCodeAt(i)
    digit = code < 128 ? BASE64_DECODE[code] : -1
    if (digit === -1) {
      throw new Error(`Invalid Base64 VLQ character: ${encoded[i]}`)
    }
    value += (digit & 0b11111) << shift
    shift += 5
    i++
  } while (i < encoded.length && (digit & 0b100000))

  // Convert from VLQ signed representation
  const isNegative = value & 1
  value >>>= 1
  if (isNegative) {
    value = -value
  }

  return { value, rest: encoded.slice(i) }
}

// =============================================================================
// Source Map Generator
// =============================================================================

/**
 * Source map generator for stx templates
 */
export class SourceMapGenerator {
  private file: string
  private sourceRoot?: string
  private sources: string[] = []
  private sourceIndexMap: Map<string, number> = new Map()
  private sourcesContent: Map<string, string> = new Map()
  private names: string[] = []
  private nameIndexMap: Map<string, number> = new Map()
  private mappings: Mapping[] = []

  constructor(file: string, sourceRoot?: string) {
    this.file = file
    this.sourceRoot = sourceRoot
  }

  /**
   * Add a source file
   */
  addSource(path: string, content?: string): number {
    let index = this.sourceIndexMap.get(path)
    if (index === undefined) {
      index = this.sources.length
      this.sources.push(path)
      this.sourceIndexMap.set(path, index)
    }
    if (content !== undefined) {
      this.sourcesContent.set(path, content)
    }
    return index
  }

  /**
   * Add a name/symbol
   */
  addName(name: string): number {
    let index = this.nameIndexMap.get(name)
    if (index === undefined) {
      index = this.names.length
      this.names.push(name)
      this.nameIndexMap.set(name, index)
    }
    return index
  }

  /**
   * Add a mapping
   */
  addMapping(mapping: Mapping): void {
    // Validate mapping
    if (mapping.source && !mapping.original) {
      throw new Error('Mapping with source must have original position')
    }

    // Ensure source is registered
    if (mapping.source) {
      this.addSource(mapping.source)
    }

    // Ensure name is registered
    if (mapping.name) {
      this.addName(mapping.name)
    }

    this.mappings.push(mapping)
  }

  /**
   * Add multiple mappings for a range of lines
   */
  addMappingRange(
    generatedStart: Position,
    source: string,
    originalStart: Position,
    lineCount: number,
  ): void {
    for (let i = 0; i < lineCount; i++) {
      this.addMapping({
        generated: { line: generatedStart.line + i, column: generatedStart.column },
        source,
        original: { line: originalStart.line + i, column: originalStart.column },
      })
    }
  }

  /**
   * Generate the VLQ-encoded mappings string
   */
  private generateMappings(): string {
    const count = this.mappings.length
    if (count === 0) {
      return ''
    }

    // Check if mappings are already sorted to avoid copying + sorting on the common path
    let isSorted = true
    for (let i = 1; i < count; i++) {
      const prev = this.mappings[i - 1].generated
      const curr = this.mappings[i].generated
      if (prev.line > curr.line || (prev.line === curr.line && prev.column > curr.column)) {
        isSorted = false
        break
      }
    }

    const sorted = isSorted
      ? this.mappings
      : [...this.mappings].sort((a, b) => {
          if (a.generated.line !== b.generated.line) {
            return a.generated.line - b.generated.line
          }
          return a.generated.column - b.generated.column
        })

    const out: string[] = []
    let prevGeneratedColumn = 0
    let prevSourceIndex = 0
    let prevOriginalLine = 0
    let prevOriginalColumn = 0
    let prevNameIndex = 0
    let currentLine = 1
    let hasSegmentOnLine = false

    for (let i = 0; i < sorted.length; i++) {
      const mapping = sorted[i]
      if (mapping.generated.line > currentLine) {
        out.push(';'.repeat(mapping.generated.line - currentLine))
        currentLine = mapping.generated.line
        prevGeneratedColumn = 0
        hasSegmentOnLine = false
      }

      if (hasSegmentOnLine) {
        out.push(',')
      }

      // Field 1: Generated column (relative to previous in same line)
      let segment = encodeVLQ(mapping.generated.column - prevGeneratedColumn)
      prevGeneratedColumn = mapping.generated.column

      if (mapping.source && mapping.original) {
        const sourceIndex = this.sourceIndexMap.get(mapping.source) ?? -1

        // Field 2: Source index (relative to previous)
        segment += encodeVLQ(sourceIndex - prevSourceIndex)
        prevSourceIndex = sourceIndex

        // Field 3: Original line (relative to previous, 0-based)
        segment += encodeVLQ((mapping.original.line - 1) - prevOriginalLine)
        prevOriginalLine = mapping.original.line - 1

        // Field 4: Original column (relative to previous)
        segment += encodeVLQ(mapping.original.column - prevOriginalColumn)
        prevOriginalColumn = mapping.original.column

        // Field 5: Name index (optional, relative to previous)
        if (mapping.name) {
          const nameIndex = this.nameIndexMap.get(mapping.name) ?? -1
          segment += encodeVLQ(nameIndex - prevNameIndex)
          prevNameIndex = nameIndex
        }
      }

      out.push(segment)
      hasSegmentOnLine = true
    }

    return out.join('')
  }

  /**
   * Generate the source map as JSON object
   */
  toJSON(): SourceMapV3 {
    const sourcesContent: (string | null)[] = this.sources.map(
      source => this.sourcesContent.get(source) ?? null,
    )

    return {
      version: 3,
      file: this.file,
      sourceRoot: this.sourceRoot,
      sources: this.sources,
      sourcesContent: sourcesContent.some(c => c !== null) ? sourcesContent : undefined,
      names: this.names,
      mappings: this.generateMappings(),
    }
  }

  /**
   * Generate the source map as JSON string
   */
  toString(): string {
    return JSON.stringify(this.toJSON())
  }

  /**
   * Generate as data URL
   */
  toDataURL(): string {
    const json = this.toString()
    const base64 = Buffer.from(json).toString('base64')
    return `data:application/json;charset=utf-8;base64,${base64}`
  }

  /**
   * Generate as inline comment for HTML
   */
  toInlineComment(): string {
    return `<!--${['#', ' sourceMappingURL='].join('')}${this.toDataURL()} -->`
  }

  /**
   * Generate as inline comment for JavaScript.
   * The `//#` marker is built piecewise so this module's own bundled output
   * doesn't ship a literal sourcemap pragma that downstream sourcemap scanners
   * would try (and fail) to decode.
   */
  toJSInlineComment(): string {
    return `${['/', '/# sourceMappingURL='].join('')}${this.toDataURL()}`
  }

  /**
   * Generate as inline comment for CSS
   */
  toCSSInlineComment(): string {
    return `/*${['#', ' sourceMappingURL='].join('')}${this.toDataURL()} */`
  }
}

// =============================================================================
// Source Map Consumer
// =============================================================================

interface DecodedMapping {
  generatedLine: number
  generatedColumn: number
  sourceIndex: number
  originalLine: number
  originalColumn: number
  nameIndex: number
}

interface IndexedLineMappings {
  mappings: DecodedMapping[]
  sorted: boolean
}

/**
 * Source map consumer for parsing and querying source maps
 */
export class SourceMapConsumer {
  private sourceMap: SourceMapV3
  private decodedMappings: DecodedMapping[] = []
  private mappingsByLine: Map<number, IndexedLineMappings> = new Map()
  private sourceIndexMap: Map<string, number> = new Map()
  private originalLineIndex: Map<number, Map<number, DecodedMapping[]>> | null = null

  constructor(sourceMap: SourceMapV3 | string) {
    this.sourceMap = typeof sourceMap === 'string'
      ? JSON.parse(sourceMap) as SourceMapV3
      : sourceMap

    for (let i = 0; i < this.sourceMap.sources.length; i++) {
      if (!this.sourceIndexMap.has(this.sourceMap.sources[i])) {
        this.sourceIndexMap.set(this.sourceMap.sources[i], i)
      }
    }

    this.decodeMappings()
  }

  /**
   * Decode a VLQ value in-place without allocating substrings
   */
  private decodeVLQField(str: string, start: number, end: number): [number, number] {
    let value = 0
    let shift = 0
    let i = start
    let digit: number

    do {
      const code = str.charCodeAt(i)
      digit = code < 128 ? BASE64_DECODE[code] : -1
      if (digit === -1) {
        throw new Error(`Invalid Base64 VLQ character: ${str[i]}`)
      }
      value += (digit & 0b11111) << shift
      shift += 5
      i++
    } while (i < end && (digit & 0b100000))

    const isNegative = value & 1
    value >>>= 1
    if (isNegative) {
      value = -value
    }

    return [value, i]
  }

  /**
   * Decode the VLQ mappings string
   */
  private decodeMappings(): void {
    const mappings = this.sourceMap.mappings
    const len = mappings.length
    if (len === 0) {
      return
    }

    let generatedLine = 1
    let generatedColumn = 0
    let sourceIndex = 0
    let originalLine = 0
    let originalColumn = 0
    let nameIndex = 0
    let lineBucket: IndexedLineMappings | null = null
    let prevLineCol = -Infinity
    let pos = 0

    while (pos < len) {
      const ch = mappings.charCodeAt(pos)
      if (ch === 59) { // ';'
        generatedLine++
        generatedColumn = 0
        lineBucket = null
        prevLineCol = -Infinity
        pos++
        continue
      }
      if (ch === 44) { // ','
        pos++
        continue
      }

      // Find end of this segment (',' or ';' or end of string)
      let segEnd = pos
      while (segEnd < len) {
        const c = mappings.charCodeAt(segEnd)
        if (c === 44 || c === 59) {
          break
        }
        segEnd++
      }

      // Field 1: Generated column
      let delta: number
      ;[delta, pos] = this.decodeVLQField(mappings, pos, segEnd)
      generatedColumn += delta

      let mappingSourceIndex = -1
      let mappingOriginalLine = -1
      let mappingOriginalColumn = -1
      let mappingNameIndex = -1

      if (pos < segEnd) {
        // Field 2: Source index
        ;[delta, pos] = this.decodeVLQField(mappings, pos, segEnd)
        sourceIndex += delta
        mappingSourceIndex = sourceIndex

        // Field 3: Original line
        ;[delta, pos] = this.decodeVLQField(mappings, pos, segEnd)
        originalLine += delta
        mappingOriginalLine = originalLine

        // Field 4: Original column
        ;[delta, pos] = this.decodeVLQField(mappings, pos, segEnd)
        originalColumn += delta
        mappingOriginalColumn = originalColumn

        // Field 5: Name index (optional)
        if (pos < segEnd) {
          ;[delta, pos] = this.decodeVLQField(mappings, pos, segEnd)
          nameIndex += delta
          mappingNameIndex = nameIndex
        }
      }

      const decoded: DecodedMapping = {
        generatedLine,
        generatedColumn,
        sourceIndex: mappingSourceIndex,
        originalLine: mappingOriginalLine,
        originalColumn: mappingOriginalColumn,
        nameIndex: mappingNameIndex,
      }
      this.decodedMappings.push(decoded)

      if (!lineBucket) {
        lineBucket = { mappings: [], sorted: true }
        this.mappingsByLine.set(generatedLine, lineBucket)
      }
      if (generatedColumn < prevLineCol) {
        lineBucket.sorted = false
      }
      prevLineCol = generatedColumn
      lineBucket.mappings.push(decoded)
    }
  }

  /**
   * Get the original position for a generated position
   */
  originalPositionFor(generated: Position): {
    source: string | null
    line: number | null
    column: number | null
    name: string | null
  } {
    const bucket = this.mappingsByLine.get(generated.line)
    if (!bucket) {
      return { source: null, line: null, column: null, name: null }
    }

    const lineMappings = bucket.mappings
    let closest: DecodedMapping | null = null

    if (bucket.sorted) {
      // Binary search for the rightmost mapping with generatedColumn <= generated.column
      let lo = 0
      let hi = lineMappings.length - 1
      let found = -1
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        if (lineMappings[mid].generatedColumn <= generated.column) {
          found = mid
          lo = mid + 1
        }
        else {
          hi = mid - 1
        }
      }
      if (found !== -1) {
        // Match first entry at the closest column (preserving strict `<` tie-breaking)
        const targetCol = lineMappings[found].generatedColumn
        while (found > 0 && lineMappings[found - 1].generatedColumn === targetCol) {
          found--
        }
        closest = lineMappings[found]
      }
    }
    else {
      let closestDist = Infinity
      for (let i = 0; i < lineMappings.length; i++) {
        const mapping = lineMappings[i]
        if (mapping.generatedColumn <= generated.column) {
          const dist = generated.column - mapping.generatedColumn
          if (dist < closestDist) {
            closest = mapping
            closestDist = dist
          }
        }
      }
    }

    if (closest && closest.sourceIndex >= 0) {
      return {
        source: this.sourceMap.sources[closest.sourceIndex] || null,
        line: closest.originalLine + 1, // Convert back to 1-based
        column: closest.originalColumn,
        name: closest.nameIndex >= 0 ? this.sourceMap.names[closest.nameIndex] : null,
      }
    }

    return { source: null, line: null, column: null, name: null }
  }

  /**
   * Get the generated position for an original position
   */
  generatedPositionFor(original: { source: string, line: number, column?: number }): {
    line: number | null
    column: number | null
  } {
    const sourceIndex = this.sourceIndexMap.get(original.source)
    if (sourceIndex === undefined) {
      return { line: null, column: null }
    }

    if (!this.originalLineIndex) {
      this.originalLineIndex = new Map()
      for (let i = 0; i < this.decodedMappings.length; i++) {
        const m = this.decodedMappings[i]
        if (m.sourceIndex < 0) {
          continue
        }
        let byLine = this.originalLineIndex.get(m.sourceIndex)
        if (!byLine) {
          byLine = new Map()
          this.originalLineIndex.set(m.sourceIndex, byLine)
        }
        let list = byLine.get(m.originalLine)
        if (!list) {
          list = []
          byLine.set(m.originalLine, list)
        }
        list.push(m)
      }
    }

    const targetLine = original.line - 1 // Convert to 0-based
    const candidates = this.originalLineIndex.get(sourceIndex)?.get(targetLine)
    if (!candidates) {
      return { line: null, column: null }
    }

    if (original.column === undefined) {
      const first = candidates[0]
      return { line: first.generatedLine, column: first.generatedColumn }
    }

    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i].originalColumn === original.column) {
        return {
          line: candidates[i].generatedLine,
          column: candidates[i].generatedColumn,
        }
      }
    }

    return { line: null, column: null }
  }

  /**
   * Get source content for a source file
   */
  sourceContentFor(source: string): string | null {
    const index = this.sourceIndexMap.get(source)
    if (index === undefined) {
      return null
    }
    return this.sourceMap.sourcesContent?.[index] ?? null
  }

  /**
   * Get all source files
   */
  get sources(): string[] {
    return [...this.sourceMap.sources]
  }

  /**
   * Get the source map
   */
  get rawSourceMap(): SourceMapV3 {
    return this.sourceMap
  }
}

// =============================================================================
// Template Tracker
// =============================================================================

/**
 * Tracks positions during template transformation for source map generation
 */
export class TemplateTracker {
  private generator: SourceMapGenerator
  private currentGeneratedLine = 1
  private currentGeneratedColumn = 0
  private sourceFile: string

  constructor(outputFile: string, sourceFile: string, sourceContent?: string) {
    this.generator = new SourceMapGenerator(outputFile)
    this.sourceFile = sourceFile
    if (sourceContent) {
      this.generator.addSource(sourceFile, sourceContent)
    }
  }

  private advancePosition(content: string): void {
    let nl = content.indexOf('\n')
    if (nl === -1) {
      this.currentGeneratedColumn += content.length
      return
    }
    let newlines = 0
    let lastNl = nl
    while (nl !== -1) {
      newlines++
      lastNl = nl
      nl = content.indexOf('\n', nl + 1)
    }
    this.currentGeneratedLine += newlines
    this.currentGeneratedColumn = content.length - lastNl - 1
  }

  /**
   * Track a simple 1:1 replacement
   */
  trackReplacement(
    originalLine: number,
    originalColumn: number,
    generatedContent: string,
  ): void {
    this.generator.addMapping({
      generated: { line: this.currentGeneratedLine, column: this.currentGeneratedColumn },
      source: this.sourceFile,
      original: { line: originalLine, column: originalColumn },
    })

    // Update position based on generated content
    this.advancePosition(generatedContent)
  }

  /**
   * Track content from a different source file (include/component)
   */
  trackInclude(
    includeFile: string,
    includeContent: string,
    generatedContent: string,
  ): void {
    this.generator.addSource(includeFile, includeContent)

    // Map each line of the included content
    const generatedLines = generatedContent.split('\n')
    for (let i = 0; i < generatedLines.length; i++) {
      this.generator.addMapping({
        generated: { line: this.currentGeneratedLine + i, column: 0 },
        source: includeFile,
        original: { line: i + 1, column: 0 },
      })
    }

    this.currentGeneratedLine += generatedLines.length - 1
    this.currentGeneratedColumn = generatedLines[generatedLines.length - 1].length
  }

  /**
   * Track unmapped generated content
   */
  trackGenerated(content: string): void {
    this.advancePosition(content)
  }

  /**
   * Add a newline
   */
  newLine(): void {
    this.currentGeneratedLine++
    this.currentGeneratedColumn = 0
  }

  /**
   * Get the current generated position
   */
  getCurrentPosition(): Position {
    return {
      line: this.currentGeneratedLine,
      column: this.currentGeneratedColumn,
    }
  }

  /**
   * Get the source map generator
   */
  getGenerator(): SourceMapGenerator {
    return this.generator
  }

  /**
   * Get the source map as JSON
   */
  toJSON(): SourceMapV3 {
    return this.generator.toJSON()
  }

  /**
   * Get the inline source map comment
   */
  toInlineComment(): string {
    return this.generator.toInlineComment()
  }
}

// =============================================================================
// Utility Functions
// =============================================================================

/**
 * Parse an inline source map comment from content
 */
export function extractInlineSourceMap(content: string): SourceMapV3 | null {
  // HTML comment format
  const htmlMatch = content.match(/<!--#\s*sourceMappingURL=data:application\/json[^,]*,([^-]+)-->/)
  if (htmlMatch) {
    try {
      const decoded = Buffer.from(htmlMatch[1], 'base64').toString('utf-8')
      return JSON.parse(decoded) as SourceMapV3
    }
    catch {
      return null
    }
  }

  // JS comment format
  const jsMatch = content.match(/\/\/#\s*sourceMappingURL=data:application\/json[^,]*,(.+)$/)
  if (jsMatch) {
    try {
      const decoded = Buffer.from(jsMatch[1], 'base64').toString('utf-8')
      return JSON.parse(decoded) as SourceMapV3
    }
    catch {
      return null
    }
  }

  return null
}

/**
 * Remove inline source map comments from content
 */
export function removeInlineSourceMap(content: string): string {
  if (!content.includes('sourceMappingURL=')) {
    return content
  }
  return content
    .replace(/<!--#\s*sourceMappingURL=[\s\S]*?-->/g, '')
    .replace(/\/\/#\s*sourceMappingURL=.+$/gm, '')
    .replace(/\/\*#\s*sourceMappingURL=[\s\S]*?\*\//g, '')
}

/**
 * Calculate line and column from an offset in content
 */
export function offsetToPosition(content: string, offset: number): Position {
  const limit = offset < 0
    ? Math.max(0, content.length + offset)
    : Math.min(offset, content.length)
  let line = 1
  let lastNewline = -1
  let pos = content.indexOf('\n')
  while (pos !== -1 && pos < limit) {
    line++
    lastNewline = pos
    pos = content.indexOf('\n', pos + 1)
  }
  return {
    line,
    column: limit - lastNewline - 1,
  }
}

/**
 * Calculate offset from line and column in content
 */
export function positionToOffset(content: string, position: Position): number {
  let line = 1
  let offset = 0

  while (line < position.line) {
    const nl = content.indexOf('\n', offset)
    if (nl === -1) {
      offset = content.length + 1
      break
    }
    offset = nl + 1
    line++
  }

  return offset + position.column
}
