/**
 * Sanitizer configuration options
 */
export interface SanitizerOptions {
  /** Allowed HTML tags. Empty or omitted keeps every tag except the dangerous ones */
  allowedTags?: string[]
  /** Allowed HTML attributes (global or per-tag) */
  allowedAttributes?: Record<string, string[]> | string[]
  /** Allowed URL schemes for links and other URL attributes */
  allowedSchemes?: string[]
  /** Allowed CSS properties. Without it, an allowed style attribute is kept as written */
  allowedStyles?: string[]
  /** Allow data attributes */
  allowDataAttributes?: boolean
  /** Allow aria attributes */
  allowAriaAttributes?: boolean
  /** Decides on each URL in place of allowedSchemes. Gets the decoded URL; script URLs are refused before it is asked */
  urlValidator?: (url: string) => boolean
  /** Remove disallowed tags instead of escaping */
  stripTags?: boolean
  /** Keep HTML comments */
  allowComments?: boolean
  /** Transform function for tags. Names are in lower case, values as written. Return null to remove the tag */
  transformTag?: (tagName: string, attributes: Record<string, string>) => { tagName: string, attributes: Record<string, string> } | null
}

/**
 * Preset configurations
 */
export type SanitizerPreset = 'strict' | 'basic' | 'relaxed' | 'markdown'

/**
 * HTML sanitization result
 */
export interface SanitizeResult {
  /** Sanitized HTML */
  html: string
  /** Whether any content was removed/modified */
  modified: boolean
  /** List of removed tags */
  removedTags?: string[]
  /** List of removed attributes */
  removedAttributes?: string[]
}
