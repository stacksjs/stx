/**
 * Abstract Syntax Tree for stx Templates
 *
 * Provides a proper AST representation for parsed templates, enabling
 * better analysis, transformation, and optimization of templates.
 *
 * ## Node Types
 *
 * - **Document**: Root node containing all children
 * - **Text**: Plain text content
 * - **Expression**: `{{ expr }}` or `{!! expr !!}` interpolations
 * - **Directive**: `@directive` with optional body
 * - **Component**: `<ComponentName>` custom components
 * - **Element**: HTML elements with attributes
 * - **Comment**: HTML or stx comments
 * - **Script**: `<script>` blocks
 * - **Style**: `<style>` blocks
 *
 * ## Usage
 *
 * ```typescript
 * const parser = new TemplateParser()
 * const ast = parser.parse(template)
 *
 * // Traverse the AST
 * walkAST(ast, {
 *   enter(node, parent) {
 *     console.log(node.type)
 *   }
 * })
 *
 * // Transform back to string
 * const output = generateCode(ast)
 * ```
 *
 * @module ast
 */

import type { Position } from './source-maps'

// =============================================================================
// Location Types
// =============================================================================

/**
 * Source location in template
 */
export interface SourceLocation {
  /** Start position */
  start: Position
  /** End position */
  end: Position
  /** Source file path */
  source?: string
}

// =============================================================================
// Node Types
// =============================================================================

/**
 * Base interface for all AST nodes
 */
export interface BaseNode {
  /** Node type discriminator */
  type: string
  /** Source location */
  loc?: SourceLocation
  /** Parent node (set during traversal) */
  parent?: ASTNode
}

/**
 * Document root node
 */
export interface DocumentNode extends BaseNode {
  type: 'Document'
  /** Child nodes */
  children: ASTNode[]
}

/**
 * Plain text content
 */
export interface TextNode extends BaseNode {
  type: 'Text'
  /** Text content */
  value: string
}

/**
 * Expression interpolation: {{ expr }} or {!! expr !!}
 */
export interface ExpressionNode extends BaseNode {
  type: 'Expression'
  /** Expression code */
  expression: string
  /** Whether HTML is escaped (true for {{}}, false for {!! !!}) */
  escaped: boolean
  /** Raw source text */
  raw: string
}

/**
 * Directive: @name(params) ... @endname
 */
export interface DirectiveNode extends BaseNode {
  type: 'Directive'
  /** Directive name (without @) */
  name: string
  /** Directive parameters/arguments */
  params: string | null
  /** Body content for block directives */
  body: ASTNode[] | null
  /** Whether it's a self-closing directive */
  selfClosing: boolean
  /** Raw source text */
  raw: string
}

/**
 * Component: <ComponentName attr="value">...</ComponentName>
 */
export interface ComponentNode extends BaseNode {
  type: 'Component'
  /** Component name (PascalCase) */
  name: string
  /** Attributes/props */
  attributes: AttributeNode[]
  /** Child nodes */
  children: ASTNode[]
  /** Whether it's self-closing */
  selfClosing: boolean
}

/**
 * HTML Element: <tag attr="value">...</tag>
 */
export interface ElementNode extends BaseNode {
  type: 'Element'
  /** Tag name */
  tag: string
  /** Attributes */
  attributes: AttributeNode[]
  /** Child nodes */
  children: ASTNode[]
  /** Whether it's self-closing */
  selfClosing: boolean
  /** Whether it's a void element (br, hr, etc.) */
  void: boolean
}

/**
 * Attribute on element or component
 */
export interface AttributeNode extends BaseNode {
  type: 'Attribute'
  /** Attribute name */
  name: string
  /** Attribute value (null for boolean attributes) */
  value: string | ExpressionNode | null
  /** Whether value contains dynamic expression */
  dynamic: boolean
}

/**
 * Comment: <!-- comment --> or {{-- comment --}}
 */
export interface CommentNode extends BaseNode {
  type: 'Comment'
  /** Comment content */
  value: string
  /** Comment style: html or stx */
  style: 'html' | 'stx'
}

/**
 * Script block: <script>...</script>
 */
export interface ScriptNode extends BaseNode {
  type: 'Script'
  /** Script content */
  content: string
  /** Attributes on script tag */
  attributes: AttributeNode[]
}

/**
 * Style block: <style>...</style>
 */
export interface StyleNode extends BaseNode {
  type: 'Style'
  /** Style content */
  content: string
  /** Attributes on style tag */
  attributes: AttributeNode[]
  /** Whether it's scoped */
  scoped: boolean
}

/**
 * Union of all AST node types
 */
export type ASTNode =
  | DocumentNode
  | TextNode
  | ExpressionNode
  | DirectiveNode
  | ComponentNode
  | ElementNode
  | AttributeNode
  | CommentNode
  | ScriptNode
  | StyleNode

// =============================================================================
// Node Guards
// =============================================================================

export function isDocumentNode(node: ASTNode): node is DocumentNode {
  return node.type === 'Document'
}

export function isTextNode(node: ASTNode): node is TextNode {
  return node.type === 'Text'
}

export function isExpressionNode(node: ASTNode): node is ExpressionNode {
  return node.type === 'Expression'
}

export function isDirectiveNode(node: ASTNode): node is DirectiveNode {
  return node.type === 'Directive'
}

export function isComponentNode(node: ASTNode): node is ComponentNode {
  return node.type === 'Component'
}

export function isElementNode(node: ASTNode): node is ElementNode {
  return node.type === 'Element'
}

export function isAttributeNode(node: ASTNode): node is AttributeNode {
  return node.type === 'Attribute'
}

export function isCommentNode(node: ASTNode): node is CommentNode {
  return node.type === 'Comment'
}

export function isScriptNode(node: ASTNode): node is ScriptNode {
  return node.type === 'Script'
}

export function isStyleNode(node: ASTNode): node is StyleNode {
  return node.type === 'Style'
}

// =============================================================================
// Node Creation Helpers
// =============================================================================

/**
 * Create a document node
 */
export function createDocument(children: ASTNode[] = [], loc?: SourceLocation): DocumentNode {
  return { type: 'Document', children, loc }
}

/**
 * Create a text node
 */
export function createText(value: string, loc?: SourceLocation): TextNode {
  return { type: 'Text', value, loc }
}

/**
 * Create an expression node
 */
export function createExpression(
  expression: string,
  escaped: boolean = true,
  loc?: SourceLocation,
): ExpressionNode {
  const raw = escaped ? `{{ ${expression} }}` : `{!! ${expression} !!}`
  return { type: 'Expression', expression, escaped, raw, loc }
}

/**
 * Create a directive node
 */
export function createDirective(
  name: string,
  params: string | null = null,
  body: ASTNode[] | null = null,
  loc?: SourceLocation,
): DirectiveNode {
  const selfClosing = body === null
  let raw = `@${name}`
  if (params) {
    raw += `(${params})`
  }
  return { type: 'Directive', name, params, body, selfClosing, raw, loc }
}

/**
 * Create a component node
 */
export function createComponent(
  name: string,
  attributes: AttributeNode[] = [],
  children: ASTNode[] = [],
  selfClosing: boolean = false,
  loc?: SourceLocation,
): ComponentNode {
  return { type: 'Component', name, attributes, children, selfClosing, loc }
}

/**
 * Create an element node
 */
export function createElement(
  tag: string,
  attributes: AttributeNode[] = [],
  children: ASTNode[] = [],
  loc?: SourceLocation,
): ElementNode {
  const voidElements = new Set([
    'area',
    'base',
    'br',
    'col',
    'embed',
    'hr',
    'img',
    'input',
    'link',
    'meta',
    'param',
    'source',
    'track',
    'wbr',
  ])
  const isVoid = voidElements.has(tag.toLowerCase())
  return {
    type: 'Element',
    tag,
    attributes,
    children: isVoid ? [] : children,
    selfClosing: isVoid || (children.length === 0),
    void: isVoid,
    loc,
  }
}

/**
 * Create an attribute node
 */
export function createAttribute(
  name: string,
  value: string | ExpressionNode | null = null,
  loc?: SourceLocation,
): AttributeNode {
  const dynamic = value !== null && typeof value !== 'string'
  return { type: 'Attribute', name, value, dynamic, loc }
}

/**
 * Create a comment node
 */
export function createComment(
  value: string,
  style: 'html' | 'stx' = 'html',
  loc?: SourceLocation,
): CommentNode {
  return { type: 'Comment', value, style, loc }
}

/**
 * Create a script node
 */
export function createScript(
  content: string,
  attributes: AttributeNode[] = [],
  loc?: SourceLocation,
): ScriptNode {
  return { type: 'Script', content, attributes, loc }
}

/**
 * Create a style node
 */
export function createStyle(
  content: string,
  attributes: AttributeNode[] = [],
  scoped: boolean = false,
  loc?: SourceLocation,
): StyleNode {
  return { type: 'Style', content, attributes, scoped, loc }
}

// =============================================================================
// AST Traversal
// =============================================================================

/**
 * Visitor callbacks for AST traversal
 */
export interface ASTVisitor {
  /** Called when entering a node */
  enter?: (node: ASTNode, parent: ASTNode | null) => void | false
  /** Called when leaving a node */
  leave?: (node: ASTNode, parent: ASTNode | null) => void
  /** Type-specific visitors */
  Document?: { enter?: (node: DocumentNode) => void | false, leave?: (node: DocumentNode) => void }
  Text?: { enter?: (node: TextNode) => void | false, leave?: (node: TextNode) => void }
  Expression?: { enter?: (node: ExpressionNode) => void | false, leave?: (node: ExpressionNode) => void }
  Directive?: { enter?: (node: DirectiveNode) => void | false, leave?: (node: DirectiveNode) => void }
  Component?: { enter?: (node: ComponentNode) => void | false, leave?: (node: ComponentNode) => void }
  Element?: { enter?: (node: ElementNode) => void | false, leave?: (node: ElementNode) => void }
  Attribute?: { enter?: (node: AttributeNode) => void | false, leave?: (node: AttributeNode) => void }
  Comment?: { enter?: (node: CommentNode) => void | false, leave?: (node: CommentNode) => void }
  Script?: { enter?: (node: ScriptNode) => void | false, leave?: (node: ScriptNode) => void }
  Style?: { enter?: (node: StyleNode) => void | false, leave?: (node: StyleNode) => void }
}

/**
 * Walk the AST and call visitor callbacks
 */
export function walkAST(node: ASTNode, visitor: ASTVisitor, parent: ASTNode | null = null): void {
  // Set parent reference
  node.parent = parent ?? undefined

  // Call generic enter
  if (visitor.enter) {
    const result = visitor.enter(node, parent)
    if (result === false) {
      return
    }
  }

  // Call type-specific enter
  const typeVisitor = visitor[node.type as keyof ASTVisitor]
  if (typeVisitor && typeof typeVisitor === 'object' && 'enter' in typeVisitor) {
    // eslint-disable-next-line pickier/no-unused-vars
    const enterFn = typeVisitor.enter as (n: ASTNode) => void | false
    const result = enterFn(node)
    if (result === false) {
      return
    }
  }

  // Visit children
  const children = getChildren(node)
  for (const child of children) {
    walkAST(child, visitor, node)
  }

  // Call type-specific leave
  if (typeVisitor && typeof typeVisitor === 'object' && 'leave' in typeVisitor) {
    // eslint-disable-next-line pickier/no-unused-vars
    const leaveFn = typeVisitor.leave as (n: ASTNode) => void
    leaveFn(node)
  }

  // Call generic leave
  if (visitor.leave) {
    visitor.leave(node, parent)
  }
}

/**
 * Get child nodes of a node
 */
export function getChildren(node: ASTNode): ASTNode[] {
  switch (node.type) {
    case 'Document':
      return node.children
    case 'Directive':
      return node.body || []
    case 'Component':
      return [...node.attributes, ...node.children]
    case 'Element':
      return [...node.attributes, ...node.children]
    case 'Script':
    case 'Style':
      return node.attributes
    default:
      return []
  }
}

// =============================================================================
// AST Transformation
// =============================================================================

/**
 * Clone an AST node deeply
 */
export function cloneNode<T extends ASTNode>(node: T): T {
  const clone = { ...node }

  // Clone children arrays
  if ('children' in clone && Array.isArray(clone.children)) {
    clone.children = clone.children.map(child => cloneNode(child))
  }
  if ('body' in clone && Array.isArray(clone.body)) {
    clone.body = clone.body.map(child => cloneNode(child))
  }
  if ('attributes' in clone && Array.isArray(clone.attributes)) {
    clone.attributes = clone.attributes.map(attr => cloneNode(attr))
  }

  // Remove parent reference in clone
  delete clone.parent

  return clone as T
}

/**
 * Replace a node in the AST
 */
export function replaceNode(
  root: DocumentNode,
  target: ASTNode,
  replacement: ASTNode | ASTNode[],
): void {
  walkAST(root, {
    enter(node) {
      const children = getChildrenArray(node)
      if (children) {
        const index = children.indexOf(target)
        if (index !== -1) {
          const replacements = Array.isArray(replacement) ? replacement : [replacement]
          children.splice(index, 1, ...replacements)
        }
      }
    },
  })
}

/**
 * Remove a node from the AST
 */
export function removeNode(root: DocumentNode, target: ASTNode): void {
  walkAST(root, {
    enter(node) {
      const children = getChildrenArray(node)
      if (children) {
        const index = children.indexOf(target)
        if (index !== -1) {
          children.splice(index, 1)
        }
      }
    },
  })
}

/**
 * Get mutable children array from a node
 */
function getChildrenArray(node: ASTNode): ASTNode[] | null {
  if ('children' in node && Array.isArray(node.children)) {
    return node.children
  }
  if ('body' in node && Array.isArray(node.body)) {
    return node.body
  }
  return null
}

// =============================================================================
// AST Analysis
// =============================================================================

/**
 * Find all nodes matching a predicate
 */
export function findNodes(root: ASTNode, predicate: (node: ASTNode) => boolean): ASTNode[] {
  const results: ASTNode[] = []
  walkAST(root, {
    enter(node) {
      if (predicate(node)) {
        results.push(node)
      }
    },
  })
  return results
}

/**
 * Find all nodes of a specific type
 */
export function findNodesByType<T extends ASTNode['type']>(
  root: ASTNode,
  type: T,
): Extract<ASTNode, { type: T }>[] {
  return findNodes(root, node => node.type === type) as Extract<ASTNode, { type: T }>[]
}

/**
 * Find all directives by name
 */
export function findDirectives(root: ASTNode, name: string): DirectiveNode[] {
  return findNodes(root, node =>
    isDirectiveNode(node) && node.name === name) as DirectiveNode[]
}

/**
 * Find all components by name
 */
export function findComponents(root: ASTNode, name: string): ComponentNode[] {
  return findNodes(root, node =>
    isComponentNode(node) && node.name === name) as ComponentNode[]
}

/**
 * Find all elements by tag name
 */
export function findElements(root: ASTNode, tag: string): ElementNode[] {
  return findNodes(root, node =>
    isElementNode(node) && node.tag.toLowerCase() === tag.toLowerCase()) as ElementNode[]
}

/**
 * Get all expression nodes in the AST
 */
export function getExpressions(root: ASTNode): ExpressionNode[] {
  return findNodesByType(root, 'Expression')
}

/**
 * Get all directive names used in the template
 */
export function getDirectiveNames(root: ASTNode): Set<string> {
  const names = new Set<string>()
  walkAST(root, {
    Directive: {
      enter(node) {
        names.add(node.name)
      },
    },
  })
  return names
}

/**
 * Get all component names used in the template
 */
export function getComponentNames(root: ASTNode): Set<string> {
  const names = new Set<string>()
  walkAST(root, {
    Component: {
      enter(node) {
        names.add(node.name)
      },
    },
  })
  return names
}

// =============================================================================
// Code Generation
// =============================================================================

/**
 * Generate code from AST
 */
export function generateCode(node: ASTNode): string {
  switch (node.type) {
    case 'Document':
      return node.children.map(child => generateCode(child)).join('')

    case 'Text':
      return node.value

    case 'Expression':
      return node.raw

    case 'Directive':
      if (node.selfClosing) {
        return node.raw
      }
      else {
        const bodyCode = node.body?.map(child => generateCode(child)).join('') || ''
        return `${node.raw}${bodyCode}@end${node.name}`
      }

    case 'Component': {
      const attrs = node.attributes.map(attr => generateCode(attr)).join(' ')
      const attrStr = attrs ? ` ${attrs}` : ''
      if (node.selfClosing) {
        return `<${node.name}${attrStr} />`
      }
      else {
        const childrenCode = node.children.map(child => generateCode(child)).join('')
        return `<${node.name}${attrStr}>${childrenCode}</${node.name}>`
      }
    }

    case 'Element': {
      const attrs = node.attributes.map(attr => generateCode(attr)).join(' ')
      const attrStr = attrs ? ` ${attrs}` : ''
      if (node.void) {
        return `<${node.tag}${attrStr}>`
      }
      else if (node.selfClosing && node.children.length === 0) {
        return `<${node.tag}${attrStr} />`
      }
      else {
        const childrenCode = node.children.map(child => generateCode(child)).join('')
        return `<${node.tag}${attrStr}>${childrenCode}</${node.tag}>`
      }
    }

    case 'Attribute':
      if (node.value === null) {
        return node.name
      }
      else if (typeof node.value === 'string') {
        return `${node.name}="${node.value}"`
      }
      else {
        return `${node.name}="${generateCode(node.value)}"`
      }

    case 'Comment':
      if (node.style === 'stx') {
        return `{{-- ${node.value} --}}`
      }
      else {
        return `<!-- ${node.value} -->`
      }

    case 'Script': {
      const attrs = node.attributes.map(attr => generateCode(attr)).join(' ')
      const attrStr = attrs ? ` ${attrs}` : ''
      return `<script${attrStr}>${node.content}</script>`
    }

    case 'Style': {
      const attrs = node.attributes.map(attr => generateCode(attr)).join(' ')
      const attrStr = attrs ? ` ${attrs}` : ''
      const scopedAttr = node.scoped && !attrStr.includes('scoped') ? ' scoped' : ''
      return `<style${attrStr}${scopedAttr}>${node.content}</style>`
    }

    default:
      return ''
  }
}

// =============================================================================
// Simple Parser (Lexer-based)
// =============================================================================

/**
 * Token types for lexer (reserved for future tokenizer implementation)
 */
type _TokenType =
  | 'TEXT'
  | 'EXPRESSION_ESCAPED'
  | 'EXPRESSION_UNESCAPED'
  | 'DIRECTIVE_START'
  | 'DIRECTIVE_END'
  | 'COMMENT_HTML'
  | 'COMMENT_STX'
  | 'TAG_OPEN'
  | 'TAG_CLOSE'
  | 'TAG_SELF_CLOSE'
  | 'EOF'

interface _Token {
  type: _TokenType
  value: string
  loc: SourceLocation
}

const BLOCK_DIRECTIVES = new Set([
  'if',
  'unless',
  'isset',
  'empty',
  'auth',
  'guest',
  'env',
  'foreach',
  'for',
  'forelse',
  'while',
  'switch',
  'section',
  'push',
  'prepend',
  'once',
  'component',
  'slot',
  'verbatim',
  'php',
  'js',
  'ts',
])

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

const SCRIPT_OPEN_RE = /<script/iy
const STYLE_OPEN_RE = /<style/iy
const SCRIPT_CLOSE_RE = /<\/script>/gi
const STYLE_CLOSE_RE = /<\/style>/gi

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isTagNameChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45 // '-'
}

function isAttrNameChar(code: number): boolean {
  return isTagNameChar(code) || code === 58 || code === 64 || code === 46 // ':' | '@' | '.'
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11
}

/**
 * Simple template parser
 */
export class TemplateParser {
  private source: string = ''
  private pos: number = 0
  private line: number = 1
  private column: number = 0
  private filePath?: string

  /**
   * Parse a template string into an AST
   */
  parse(template: string, filePath?: string): DocumentNode {
    this.source = template
    this.pos = 0
    this.line = 1
    this.column = 0
    this.filePath = filePath

    const children = this.parseChildren()

    return createDocument(children, {
      start: { line: 1, column: 0 },
      end: { line: this.line, column: this.column },
      source: this.filePath,
    })
  }

  private parseChildren(stopAt?: RegExp): ASTNode[] {
    const children: ASTNode[] = []

    while (this.pos < this.source.length) {
      // Check stop condition without slicing the tail of the template
      if (stopAt) {
        if (stopAt.sticky) {
          stopAt.lastIndex = this.pos
          if (stopAt.test(this.source)) {
            break
          }
        }
        else if (stopAt.test(this.source.slice(this.pos))) {
          break
        }
      }

      const node = this.parseNext()
      if (node) {
        children.push(node)
      }
      else {
        break
      }
    }

    return children
  }

  private parseNext(): ASTNode | null {
    const len = this.source.length
    if (this.pos >= len) {
      return null
    }

    const ch = this.source.charCodeAt(this.pos)

    if (ch === 123) { // '{'
      // STX Comment: {{-- ... --}}
      if (this.source.startsWith('{{--', this.pos)) {
        return this.parseStxComment()
      }
      // Expression escaped: {{ ... }}
      if (this.pos + 1 < len && this.source.charCodeAt(this.pos + 1) === 123) {
        return this.parseExpression(true)
      }
      // Expression unescaped: {!! ... !!}
      if (this.source.startsWith('{!!', this.pos)) {
        return this.parseExpression(false)
      }
    }
    else if (ch === 64) { // '@'
      // Directive: @name
      if (this.pos + 1 < len && isAsciiLetter(this.source.charCodeAt(this.pos + 1))) {
        return this.parseDirective()
      }
    }
    else if (ch === 60) { // '<'
      // HTML Comment: <!-- ... -->
      if (this.source.startsWith('<!--', this.pos)) {
        return this.parseHtmlComment()
      }
      // Script tag
      SCRIPT_OPEN_RE.lastIndex = this.pos
      if (SCRIPT_OPEN_RE.test(this.source)) {
        return this.parseScript()
      }
      // Style tag
      STYLE_OPEN_RE.lastIndex = this.pos
      if (STYLE_OPEN_RE.test(this.source)) {
        return this.parseStyle()
      }
      // HTML tag or component (not closing tag '</')
      if (this.pos + 1 >= len || this.source.charCodeAt(this.pos + 1) !== 47) {
        return this.parseTag()
      }
    }

    // Text
    return this.parseText()
  }

  private parseText(): TextNode | null {
    const start = this.getPosition()
    const startPos = this.pos
    const len = this.source.length

    while (this.pos < len) {
      const ch = this.source.charCodeAt(this.pos)
      // Stop at special sequences: '{{', '{!!', '@[a-z]', '<'
      if (ch === 60) { // '<'
        break
      }
      if (ch === 123 && this.pos + 1 < len) { // '{'
        const next = this.source.charCodeAt(this.pos + 1)
        if (next === 123 || (next === 33 && this.pos + 2 < len && this.source.charCodeAt(this.pos + 2) === 33)) {
          break
        }
      }
      if (ch === 64 && this.pos + 1 < len && isAsciiLetter(this.source.charCodeAt(this.pos + 1))) { // '@'
        break
      }

      if (ch === 10) { // '\n'
        this.line++
        this.column = 0
      }
      else {
        this.column++
      }
      this.pos++
    }

    if (this.pos === startPos) {
      return null
    }

    return createText(this.source.slice(startPos, this.pos), {
      start,
      end: this.getPosition(),
      source: this.filePath,
    })
  }

  private parseExpression(escaped: boolean): ExpressionNode {
    const start = this.getPosition()
    const startDelimLen = escaped ? 2 : 3
    const endDelim = escaped ? '}}' : '!!}'

    // Skip start delimiter
    this.advance(startDelimLen)

    // Find end delimiter with indexOf
    const exprStart = this.pos
    const closeIdx = this.source.indexOf(endDelim, exprStart)
    const exprEnd = closeIdx === -1 ? this.source.length : closeIdx
    this.advanceTo(exprEnd)

    // Skip end delimiter
    this.advance(endDelim.length)

    return createExpression(this.source.slice(exprStart, exprEnd).trim(), escaped, {
      start,
      end: this.getPosition(),
      source: this.filePath,
    })
  }

  private parseDirective(): DirectiveNode {
    const start = this.getPosition()

    // Skip @
    this.advance()

    // Parse directive name
    const nameStart = this.pos
    while (this.pos < this.source.length && isAsciiLetter(this.source.charCodeAt(this.pos))) {
      this.column++
      this.pos++
    }
    const name = this.source.slice(nameStart, this.pos)

    // Parse parameters
    let params: string | null = null
    if (this.pos < this.source.length && this.source.charCodeAt(this.pos) === 40) { // '('
      params = this.parseParenthesized()
    }

    // Check for block directive
    let body: ASTNode[] | null = null
    if (BLOCK_DIRECTIVES.has(name)) {
      const endPattern = new RegExp(`@end${name}\\b`, 'y')
      body = this.parseChildren(endPattern)

      // Skip end directive
      endPattern.lastIndex = this.pos
      const endMatch = endPattern.exec(this.source)
      if (endMatch) {
        this.advance(endMatch[0].length)
      }
    }

    return createDirective(name, params, body, {
      start,
      end: this.getPosition(),
      source: this.filePath,
    })
  }

  private parseParenthesized(): string {
    let depth = 0
    let innerStart = -1
    let innerEnd = -1

    while (this.pos < this.source.length) {
      const ch = this.source.charCodeAt(this.pos)

      if (ch === 40) { // '('
        depth++
        if (depth === 1) {
          innerStart = this.pos + 1
        }
      }
      else if (ch === 41) { // ')'
        depth--
        if (depth === 0) {
          innerEnd = this.pos
          this.advance()
          break
        }
      }
      this.advance()
    }

    if (innerStart === -1) {
      return ''
    }
    return this.source.slice(innerStart, innerEnd === -1 ? this.pos : innerEnd)
  }

  private parseStxComment(): CommentNode {
    const start = this.getPosition()

    // Skip {{--
    this.advance(4)

    // Find --}}
    const contentStart = this.pos
    const closeIdx = this.source.indexOf('--}}', contentStart)
    const contentEnd = closeIdx === -1 ? this.source.length : closeIdx
    this.advanceTo(contentEnd)

    // Skip --}}
    this.advance(4)

    return createComment(this.source.slice(contentStart, contentEnd).trim(), 'stx', {
      start,
      end: this.getPosition(),
      source: this.filePath,
    })
  }

  private parseHtmlComment(): CommentNode {
    const start = this.getPosition()

    // Skip <!--
    this.advance(4)

    // Find -->
    const contentStart = this.pos
    const closeIdx = this.source.indexOf('-->', contentStart)
    const contentEnd = closeIdx === -1 ? this.source.length : closeIdx
    this.advanceTo(contentEnd)

    // Skip -->
    this.advance(3)

    return createComment(this.source.slice(contentStart, contentEnd).trim(), 'html', {
      start,
      end: this.getPosition(),
      source: this.filePath,
    })
  }

  private parseTag(): ElementNode | ComponentNode {
    const start = this.getPosition()

    // Skip <
    this.advance()

    // Parse tag name
    const tagStart = this.pos
    while (this.pos < this.source.length && isTagNameChar(this.source.charCodeAt(this.pos))) {
      this.column++
      this.pos++
    }
    const tagName = this.source.slice(tagStart, this.pos)

    // Parse attributes
    const attributes = this.parseAttributes()

    // Check for self-closing
    this.skipWhitespace()
    const selfClosing = this.source.startsWith('/>', this.pos)
    if (selfClosing) {
      this.advance(2)
    }
    else {
      // Skip >
      this.advance()
    }

    // Determine if it's a component (PascalCase)
    const firstCode = tagName.charCodeAt(0)
    const isComponent = firstCode >= 65 && firstCode <= 90

    // Check for void elements
    const isVoid = VOID_ELEMENTS.has(tagName.toLowerCase())

    let children: ASTNode[] = []
    if (!selfClosing && !isVoid) {
      // Parse children until closing tag
      const closePattern = new RegExp(`</${tagName}>`, 'iy')
      children = this.parseChildren(closePattern)

      // Skip closing tag
      closePattern.lastIndex = this.pos
      const closeMatch = closePattern.exec(this.source)
      if (closeMatch) {
        this.advance(closeMatch[0].length)
      }
    }

    const loc = {
      start,
      end: this.getPosition(),
      source: this.filePath,
    }

    if (isComponent) {
      return createComponent(tagName, attributes, children, selfClosing, loc)
    }
    else {
      const element = createElement(tagName, attributes, children, loc)
      element.selfClosing = selfClosing || isVoid
      return element
    }
  }

  private parseAttributes(): AttributeNode[] {
    const attributes: AttributeNode[] = []

    while (this.pos < this.source.length) {
      this.skipWhitespace()

      // Check for end of attributes
      if (this.pos >= this.source.length || this.source.charCodeAt(this.pos) === 62 || this.source.startsWith('/>', this.pos)) {
        break
      }

      const attr = this.parseAttribute()
      if (attr) {
        attributes.push(attr)
      }
      else {
        break
      }
    }

    return attributes
  }

  private parseAttribute(): AttributeNode | null {
    const start = this.getPosition()

    // Parse name
    const nameStart = this.pos
    while (this.pos < this.source.length && isAttrNameChar(this.source.charCodeAt(this.pos))) {
      this.column++
      this.pos++
    }
    const name = this.source.slice(nameStart, this.pos)

    if (!name) {
      return null
    }

    // Check for value
    let value: string | ExpressionNode | null = null
    this.skipWhitespace()

    if (this.pos < this.source.length && this.source.charCodeAt(this.pos) === 61) { // '='
      this.advance()
      this.skipWhitespace()

      const quoteCode = this.source.charCodeAt(this.pos)
      if (quoteCode === 34 || quoteCode === 39) { // '"' | '\''
        const quote = this.source[this.pos]
        this.advance()
        const valStart = this.pos
        const closeQuote = this.source.indexOf(quote, valStart)
        const valEnd = closeQuote === -1 ? this.source.length : closeQuote
        this.advanceTo(valEnd)
        this.advance() // Skip closing quote
        value = this.source.slice(valStart, valEnd)
      }
    }

    return createAttribute(name, value, {
      start,
      end: this.getPosition(),
      source: this.filePath,
    })
  }

  private parseScript(): ScriptNode {
    const start = this.getPosition()

    // Skip <script
    this.advance(7)

    // Parse attributes
    const attributes = this.parseAttributes()

    // Skip >
    this.skipWhitespace()
    this.advance()

    // Find </script>
    const contentStart = this.pos
    SCRIPT_CLOSE_RE.lastIndex = contentStart
    const closeMatch = SCRIPT_CLOSE_RE.exec(this.source)
    const contentEnd = closeMatch ? closeMatch.index : this.source.length
    this.advanceTo(contentEnd)

    // Skip </script>
    this.advance(9)

    return createScript(this.source.slice(contentStart, contentEnd), attributes, {
      start,
      end: this.getPosition(),
      source: this.filePath,
    })
  }

  private parseStyle(): StyleNode {
    const start = this.getPosition()

    // Skip <style
    this.advance(6)

    // Parse attributes
    const attributes = this.parseAttributes()

    // Check for scoped
    const scoped = attributes.some(attr => attr.name === 'scoped')

    // Skip >
    this.skipWhitespace()
    this.advance()

    // Find </style>
    const contentStart = this.pos
    STYLE_CLOSE_RE.lastIndex = contentStart
    const closeMatch = STYLE_CLOSE_RE.exec(this.source)
    const contentEnd = closeMatch ? closeMatch.index : this.source.length
    this.advanceTo(contentEnd)

    // Skip </style>
    this.advance(8)

    return createStyle(this.source.slice(contentStart, contentEnd), attributes, scoped, {
      start,
      end: this.getPosition(),
      source: this.filePath,
    })
  }

  private advanceTo(targetPos: number): void {
    const target = targetPos > this.source.length ? this.source.length : targetPos
    if (target <= this.pos) {
      return
    }
    let nl = this.source.indexOf('\n', this.pos)
    if (nl === -1 || nl >= target) {
      this.column += target - this.pos
      this.pos = target
      return
    }
    let lastNl = nl
    while (nl !== -1 && nl < target) {
      this.line++
      lastNl = nl
      nl = this.source.indexOf('\n', nl + 1)
    }
    this.column = target - lastNl - 1
    this.pos = target
  }

  private advance(count: number = 1): void {
    this.advanceTo(this.pos + count)
  }

  private skipWhitespace(): void {
    const len = this.source.length
    while (this.pos < len) {
      const ch = this.source.charCodeAt(this.pos)
      if (!isAsciiWhitespace(ch) && !(ch > 127 && /\s/.test(this.source[this.pos]))) {
        break
      }
      if (ch === 10) {
        this.line++
        this.column = 0
      }
      else {
        this.column++
      }
      this.pos++
    }
  }

  private getPosition(): Position {
    return { line: this.line, column: this.column }
  }
}
