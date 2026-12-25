# Sanitizer API Reference

`@stacksjs/sanitizer` is a high-performance HTML sanitizer for Bun, providing XSS protection with DOMPurify-like features.

## Overview

`@stacksjs/sanitizer` provides fast, secure HTML sanitization with:

- **Fastest Performance**: 1.7-77x faster than competitors
- **XSS Protection**: Comprehensive security against XSS attacks
- **Configurable**: Multiple security presets and custom configurations
- **Reads HTML like a browser**: malformed markup is tokenized by the HTML standard's rules, never passed through
- **Bun Optimized**: Built specifically for Bun runtime

### Performance Highlights

- **77.93x faster** than DOMPurify
- **1.70x faster** than xss library
- **1.81x faster** than sanitize-html
- Fastest in all benchmark categories (safe HTML, dangerous HTML, large HTML)

See [Benchmark Results](/guide/benchmarks#html-sanitization-performance) for detailed performance comparisons.

---

## Installation

```bash
bun add @stacksjs/sanitizer
```


---

## Basic Usage

### sanitize()

Sanitize HTML with default security settings.

**Name a preset or `allowedTags` for untrusted HTML.** Without either (or with an empty `allowedTags`), every tag is kept except the dangerous ones, and every attribute except `aria-*` is removed.

```typescript
import { sanitize } from '@stacksjs/sanitizer'

const dirty = '<script>alert("XSS")</script><p>Hello</p>'
const clean = sanitize(dirty)
// Output: alert("XSS")<p>Hello</p>
// The tag is gone. Its text stays, and is only text.

// With custom options
const clean = sanitize(dirty, {
  allowedTags: ['p', 'a', 'strong', 'em'],
  allowedAttributes: {
    'a': ['href', 'title']
  }
})
```

---

## Security Presets

### Available Presets

The sanitizer includes 4 built-in security presets:

#### 1. Strict Preset

Maximum security - only basic text formatting.

```typescript
import { sanitize, strict } from '@stacksjs/sanitizer'

const html = sanitize(dirtyHTML, strict)
```

**Allowed Tags**: `p`, `br`, `strong`, `em`, `u`, `span`, `h1`-`h6`, `ul`, `ol`, `li`, `code`, `pre`

**Allowed Attributes**: `class`, `id` and `aria-*` on all elements

**Use When**:
- User-generated content from untrusted sources
- Maximum security is required
- No rich content needed

#### 2. Basic Preset

Basic HTML with links and images.

```typescript
import { sanitize, basic } from '@stacksjs/sanitizer'

const html = sanitize(dirtyHTML, basic)
```

**Allowed Tags**: all strict tags, plus `div`, `a`, `img`, `blockquote`, `table`, `thead`, `tbody`, `tr`, `th`, `td`

**Allowed Attributes**: all strict attributes, plus:
- `href`, `title`, `target`, `rel` on `<a>`
- `src`, `alt`, `title`, `width`, `height` on `<img>`
- `colspan`, `rowspan`, `align` on table cells, and `scope` on `<th>`

**Allowed Schemes**: `http`, `https`, `mailto`, `tel`

**Use When**:
- Blog comments
- Forum posts
- Simple rich text content

#### 3. Markdown Preset

For markdown-generated HTML.

```typescript
import { sanitize, markdown } from '@stacksjs/sanitizer'

const html = sanitize(markdownHTML, markdown)
```

**Allowed Tags**: `p`, `br`, `strong`, `em`, `span`, `h1`-`h6`, `ul`, `ol`, `li`, `a`, `img`, `code`, `pre`, `blockquote`, `table`, `thead`, `tbody`, `tr`, `th`, `td`, `del`, `ins`, `hr`, `input` (task lists)

**Allowed Attributes**: `class` and `id` on all elements, plus:
- `href`, `title` on `<a>`
- `src`, `alt`, `title` on `<img>`
- `align` on table cells, and `scope` on `<th>`
- `type`, `checked`, `disabled` on `<input>`

**Use When**:
- Rendering markdown content
- Documentation
- Technical content with code and tables

#### 4. Relaxed Preset

More permissive - includes media and more structure.

```typescript
import { sanitize, relaxed } from '@stacksjs/sanitizer'

const html = sanitize(trustedHTML, relaxed)
```

**Allowed Tags**: all basic tags, plus:
- Media: `figure`, `figcaption`, `video`, `audio`, `source`, `track`
- Structure: `section`, `article`, `aside`, `dl`, `dt`, `dd`, `tfoot`, `caption`, `hr`, `address`, `time`
- Text: `kbd`, `samp`, `var`, `q`, `cite`, `del`, `ins`, `sub`, `sup`, `abbr`

**Allowed Attributes**: all basic attributes, plus `title` and `data-*` on all elements, `srcset` and `loading` on `<img>`, and `src`, `controls`, `preload`, `poster`, `type`, `kind`, `srclang`, `label` on the media elements that use them

**Allowed Schemes**: all basic schemes, plus `data`. A `data:` URL that holds a document is still refused, and an SVG one is accepted only where it is drawn as an image.

No preset allows `style`, forms or `iframe`.

**Use When**:
- CMS content from trusted editors
- Internal admin interfaces
- Pre-vetted content

### Using Presets

```typescript
import { sanitize, strict, basic, markdown, relaxed } from '@stacksjs/sanitizer'

// Use preset directly
const cleanStrict = sanitize(html, strict)
const cleanBasic = sanitize(html, basic)
const cleanMarkdown = sanitize(html, markdown)
const cleanRelaxed = sanitize(html, relaxed)

// Get preset by name
import { getPreset } from '@stacksjs/sanitizer'

const preset = getPreset('strict')
const clean = sanitize(html, preset)
```

---

## Custom Configuration

### Allowed Tags

Specify which HTML tags are allowed.

```typescript
import { sanitize } from '@stacksjs/sanitizer'

const clean = sanitize(html, {
  allowedTags: [
    'h1', 'h2', 'h3',
    'p', 'a', 'ul', 'ol', 'li',
    'strong', 'em', 'code'
  ]
})
```

### Allowed Attributes

Specify which attributes are allowed on which tags.

```typescript
const clean = sanitize(html, {
  allowedTags: ['p', 'a', 'img'],
  allowedAttributes: {
    'a': ['href', 'title', 'target'],
    'img': ['src', 'alt', 'width', 'height'],
    '*': ['class', 'id'] // All tags
  }
})
```

### Allowed Schemes

Specify allowed URL schemes for `href`, `src`, `srcset` and every other attribute that holds a URL.

```typescript
const clean = sanitize(html, {
  allowedSchemes: ['http', 'https', 'mailto', 'tel'] // add 'data' for data: images
})
```

`javascript:`, `vbscript:`, `file:` and `data:` documents are refused whatever the options say.

### Global Attributes

Allow specific attributes on all tags.

```typescript
const clean = sanitize(html, {
  allowedTags: ['p', 'div', 'span'],
  allowedAttributes: {
    '*': ['class', 'id'] // Allowed on all tags
  },
  allowDataAttributes: true, // data-* (default: false)
  allowAriaAttributes: true  // aria-* (default: true)
})
```

---

## Advanced Usage

### sanitizeWithInfo()

Get detailed information about sanitization.

```typescript
import { sanitizeWithInfo } from '@stacksjs/sanitizer'

const result = sanitizeWithInfo(dirtyHTML)

console.log(result.html)              // Sanitized HTML
console.log(result.modified)          // Whether the output differs from the input
console.log(result.removedTags)       // Names of removed tags, or undefined
console.log(result.removedAttributes) // Names of removed attributes, or undefined
```

**Example Output**:
```typescript
{
  html: '<p>Hello</p>',
  modified: true,
  removedTags: ['iframe'],
  removedAttributes: ['onclick']
}
```

### isSafe()

Check whether sanitizing would change the HTML. Pass the same options you would pass to `sanitize()`.

```typescript
import { isSafe } from '@stacksjs/sanitizer'

const safe = isSafe('<p>Hello</p>')
// Output: true

const unsafe = isSafe('<script>alert("XSS")</script>')
// Output: false
```

### escape()

Escape HTML entities.

```typescript
import { escape } from '@stacksjs/sanitizer'

const escaped = escape('<script>alert("XSS")</script>')
// Output: &lt;script&gt;alert(&quot;XSS&quot;)&lt;/script&gt;
```

### stripTags()

Remove all HTML tags and comments, keeping only text content.

```typescript
import { stripTags } from '@stacksjs/sanitizer'

const text = stripTags('<p>Hello <strong>World</strong>!</p>')
// Output: Hello World!
```

The result never holds a `<` that could open a tag. One left over from an unclosed tag gets a space after it: `a <b` becomes `a < b`.

---

## Common XSS Patterns

The sanitizer protects against common XSS attacks:

### Script Injection

```typescript
// Script tags
sanitize('<script>alert("XSS")</script>', 'basic')
// Output: 'alert("XSS")' (text)

// Event handlers
sanitize('<img src="x" onerror="alert(1)">', 'basic')
// Output: '<img src="x">'

// JavaScript URLs, however they are spelled
sanitize('<a href="java&Tab;script&colon;alert(1)">Click</a>', 'basic')
// Output: '<a>Click</a>'
```

### Malformed Markup

Browsers run broken HTML too, so it is read the way they read it. What cannot be a complete tag is escaped.

```typescript
sanitize('<img src=x onerror=alert(1) ">', 'basic')
// Output: '<img src="x">'

sanitize('<img src=x onerror=alert(1)', 'basic')
// Output: '&lt;img src=x onerror=alert(1)'

sanitize('1 < 2', 'basic')
// Output: '1 < 2'
```

### Breaking Out of the Page Layout

```typescript
// A closing tag with nothing to close is dropped
sanitize('</div></div><p>Hi</p>', 'basic')
// Output: '<p>Hi</p>'
```

### CSS Injection

`style` is removed unless you allow it. Always list `allowedStyles` when you do: without it, the attribute is kept as written.

```typescript
sanitize('<p style="color: red; position: fixed">Text</p>', {
  allowedTags: ['p'],
  allowedAttributes: { p: ['style'] },
  allowedStyles: ['color']
})
// Output: '<p style="color: red">Text</p>'
```

### Not Covered: DOM Clobbering

The presets allow `id`, so untrusted HTML can add an element that `window.someName` or `document.getElementById()` finds. Leave `id` out of `allowedAttributes` if your scripts look elements up that way.

---

## STX Template Integration

Use the sanitizer in STX templates with the `{!! !!}` expression:

```stx
@component('UserComment')
  @ts
  interface Props {
    comment: string
    author: string
  }
  @endts

  <div class="comment">
    <strong>{{ author }}</strong>
    <div class="content">
      {!! sanitize(comment, basic) !!}
    </div>
  </div>
@endcomponent
```

Or use it in template processing:

```stx
@ts
import { sanitize, markdown } from '@stacksjs/sanitizer'

const userContent = `
  <h2>My Post</h2>
  <p>Hello <strong>World</strong>!</p>
  <script>alert("XSS")</script>
`

const cleanContent = sanitize(userContent, markdown)
@endts

<article>
  {!! cleanContent !!}
</article>
```

---

## Configuration Options

### SanitizerOptions

```typescript
interface SanitizerOptions {
  // Allowed HTML tags. Empty or omitted: every tag except the dangerous ones
  allowedTags?: string[]

  // Allowed attributes: per tag ('*' for all tags), or one list for all tags
  allowedAttributes?: Record<string, string[]> | string[]

  // Allowed URL schemes
  allowedSchemes?: string[]

  // Allowed CSS properties in style attributes
  allowedStyles?: string[]

  // Allow data-* (default: false) and aria-* (default: true)
  allowDataAttributes?: boolean
  allowAriaAttributes?: boolean

  // Decides on each URL in place of allowedSchemes
  urlValidator?: (url: string) => boolean

  // Remove disallowed tags (default), or show them as text when false
  stripTags?: boolean

  // Keep HTML comments (default: false)
  allowComments?: boolean

  // Rename a tag, change its attributes, or return null to remove it
  transformTag?: (tagName: string, attributes: Record<string, string>) =>
    { tagName: string, attributes: Record<string, string> } | null
}
```

`script`, `style`, `iframe`, `object`, `embed`, `base`, `link`, `meta` and similar tags are removed even when `allowedTags` lists them.

### Example: URL Validator

The validator gets the URL the browser would request, with character references decoded. It is not asked about script URLs, which are always refused.

```typescript
const clean = sanitize(html, {
  allowedTags: ['a', 'img'],
  allowedAttributes: { a: ['href'], img: ['src'] },
  urlValidator: url => url.startsWith('/') || url.startsWith('https://cdn.example.com/')
})
```

### Example: Transform Tags

Names arrive in lower case and values as they were written, so `&amp;` is still `&amp;`. A result can add attributes the options do not list, but not event handlers or script URLs.

```typescript
const clean = sanitize(html, {
  ...basic,
  transformTag: (tagName, attributes) => tagName === 'a'
    ? { tagName, attributes: { ...attributes, rel: 'noopener nofollow' } }
    : { tagName, attributes }
})
```

---

## Best Practices

### 1. Choose the Right Preset

```typescript
// User-generated content → strict
const comment = sanitize(userComment, strict)

// Blog posts → basic
const post = sanitize(blogPost, basic)

// Markdown content → markdown
const doc = sanitize(markdownHTML, markdown)

// Trusted editors → relaxed
const cms = sanitize(cmsContent, relaxed)
```

### 2. Validate Before Sanitizing

```typescript
// Check if safe first
if (isSafe(html, basic)) {
  // Use as-is
  return html
} else {
  // Sanitize
  return sanitize(html, basic)
}
```

### 3. Log Removed Content

```typescript
const { html: clean, removedTags, removedAttributes } = sanitizeWithInfo(html, basic)

if (removedTags || removedAttributes) {
  console.warn('Removed from user content:', removedTags, removedAttributes)
}

return clean
```

### 4. Combine with Content Security Policy

```stx
<!DOCTYPE html>
<html>
<head>
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'self'; script-src 'none'">
</head>
<body>
  {!! sanitize(userContent, strict) !!}
</body>
</html>
```

---

## Security Considerations

### Defense in Depth

Always combine sanitization with other security measures:

1. **Content Security Policy (CSP)**: Limit script execution
2. **Input Validation**: Validate data before storage
3. **Output Encoding**: Encode data for context (HTML, JSON, etc.)
4. **HTTPS**: Prevent man-in-the-middle attacks

### Regular Updates

Keep the sanitizer updated to protect against new XSS vectors:

```bash
bun update @stacksjs/sanitizer
```

### Test Your Configuration

Always test your sanitization rules:

```typescript
const testCases = [
  '<script>alert("XSS")</script>',
  '<img src="x" onerror="alert(\'XSS\')">',
  '<a href="javascript:alert(\'XSS\')">Click</a>',
  // Add more test cases
]

testCases.forEach(test => {
  const clean = sanitize(test, yourConfig)
  console.assert(isSafe(clean, yourConfig), 'Not stable when sanitized again')
  console.assert(!/<[^>]*(?:\son|javascript:)/i.test(clean), 'Script detected!')
})
```

---

## API Summary

| Function | Purpose | Returns |
|----------|---------|---------|
| `sanitize(html, options?)` | Sanitize HTML | `string` |
| `sanitizeWithInfo(html, options?)` | Sanitize with details | `SanitizeResult` |
| `isSafe(html, options?)` | Check if HTML is safe | `boolean` |
| `escape(html)` | Escape HTML entities | `string` |
| `stripTags(html)` | Remove HTML tags | `string` |
| `getPreset(name)` | Get security preset | `SanitizerOptions` |

## Next Steps

- Review [Benchmark Results](/guide/benchmarks#html-sanitization-performance)
- Learn about [Security Best Practices](/guide/security)
- Explore [Template Expressions](/api/template-syntax#expressions)
- Understand [XSS Protection](/guide/security#xss-protection)
