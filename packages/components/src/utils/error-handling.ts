/**
 * Error handling utilities for @stacksjs/components
 *
 * Provides clear, actionable error messages with links to documentation
 *
 * @example
 * ```ts
 * import { ComponentError, handleError } from '@stacksjs/components'
 *
 * throw new ComponentError('Button', 'Invalid variant provided', {
 *   received: 'invalid',
 *   expected: ['primary', 'secondary', 'outline']
 * })
 * ```
 */

/**
 * Base URL for documentation
 */
const DOCS_BASE_URL = 'https://stacksjs.com/components'

/**
 * Error context information
 */
export interface ErrorContext {
  /** The component name where the error occurred */
  component?: string
  /** The prop name that caused the error */
  prop?: string
  /** The value that was received */
  received?: any
  /** The expected value(s) */
  expected?: any
  /** Additional details about the error */
  details?: string
  /** Link to relevant documentation */
  docsUrl?: string
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value)
  }
  catch {
    return String(value)
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Custom error class for component errors
 */
export class ComponentError extends Error {
  component: string
  context: ErrorContext

  constructor(component: string, message: string, context: ErrorContext = {}) {
    const fullMessage = ComponentError.formatMessage(component, message, context)
    super(fullMessage)

    this.name = 'ComponentError'
    this.component = component
    this.context = { component, ...context }

    // Maintains proper stack trace for where error was thrown (only available on V8)
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, ComponentError)
    }
  }

  /**
   * Format error message with context
   */
  static formatMessage(component: string, message: string, context: ErrorContext): string {
    let formatted = `[${component}] ${message}`

    if (context.prop) {
      formatted += `\n  Prop: "${context.prop}"`
    }

    if (context.received !== undefined) {
      formatted += `\n  Received: ${safeStringify(context.received)}`
    }

    if (context.expected !== undefined) {
      const expected = Array.isArray(context.expected)
        ? context.expected.map(safeStringify).join(', ')
        : safeStringify(context.expected)
      formatted += `\n  Expected: ${expected}`
    }

    if (context.details) {
      formatted += `\n  Details: ${context.details}`
    }

    if (context.docsUrl) {
      formatted += `\n  Documentation: ${context.docsUrl}`
    }
    else if (component) {
      formatted += `\n  Documentation: ${DOCS_BASE_URL}/${component.toLowerCase()}`
    }

    return formatted
  }

  /**
   * Get error as plain object
   */
  toJSON(): { name: string, message: string, component: string, context: ErrorContext | undefined, stack: string | undefined } {
    return {
      name: this.name,
      message: this.message,
      component: this.component,
      context: this.context,
      stack: this.stack,
    }
  }
}

/**
 * Error types for common scenarios
 */
export const ErrorTypes = {
  /**
   * Invalid prop value error
   */
  invalidProp(component: string, prop: string, received: any, expected: any): ComponentError {
    return new ComponentError(
      component,
      `Invalid prop value for "${prop}"`,
      {
        prop,
        received,
        expected,
        details: Array.isArray(expected)
          ? `The "${prop}" prop must be one of the allowed values`
          : `The "${prop}" prop does not match the expected type`,
      },
    )
  },

  /**
   * Required prop missing error
   */
  requiredProp(component: string, prop: string): ComponentError {
    return new ComponentError(
      component,
      `Required prop "${prop}" is missing`,
      {
        prop,
        details: `The "${prop}" prop is required for ${component} to function correctly`,
      },
    )
  },

  /**
   * Invalid prop type error
   */
  invalidType(component: string, prop: string, received: any, expected: string): ComponentError {
    return new ComponentError(
      component,
      `Invalid type for prop "${prop}"`,
      {
        prop,
        received: typeof received,
        expected,
        details: `Expected "${prop}" to be of type ${expected}, but received ${typeof received}`,
      },
    )
  },

  /**
   * Component not found error
   */
  componentNotFound(componentName: string): ComponentError {
    return new ComponentError(
      'ComponentLoader',
      `Component "${componentName}" not found`,
      {
        component: componentName,
        details: 'Make sure the component is properly imported and registered',
      },
    )
  },

  /**
   * Invalid children error
   */
  invalidChildren(component: string, received: any, expected: string): ComponentError {
    return new ComponentError(
      component,
      'Invalid children',
      {
        received: typeof received,
        expected,
        details: `${component} expects ${expected} as children`,
      },
    )
  },

  /**
   * State update error
   */
  stateUpdate(component: string, stateName: string, error: unknown): ComponentError {
    return new ComponentError(
      component,
      `Failed to update state "${stateName}"`,
      {
        details: getErrorMessage(error),
      },
    )
  },

  /**
   * Event handler error
   */
  eventHandler(component: string, eventName: string, error: unknown): ComponentError {
    return new ComponentError(
      component,
      `Error in "${eventName}" event handler`,
      {
        details: getErrorMessage(error),
      },
    )
  },

  /**
   * Render error
   */
  render(component: string, error: unknown): ComponentError {
    return new ComponentError(
      component,
      'Failed to render component',
      {
        details: getErrorMessage(error),
      },
    )
  },
}

/**
 * Global error handler
 */
let errorHandler: ((_error: Error) => void) | null = null

/**
 * Set global error handler
 *
 * @param handler - Error handler function
 *
 * @example
 * ```ts
 * setErrorHandler((error) => {
 *   console.error('Component error:', error)
 *   // Send to error tracking service
 * })
 * ```
 */
export function setErrorHandler(handler: (error: Error) => void): void {
  errorHandler = handler
}

/**
 * Clear the global error handler (useful for testing)
 */
export function clearErrorHandler(): void {
  errorHandler = null
}

/**
 * Handle an error
 *
 * @param error - Error to handle
 * @param options - Handling options
 * @param options.throwError - Whether to re-throw the error after handling
 * @param options.logError - Whether to log the error to console
 *
 * @example
 * ```ts
 * try {
 *   // Component code
 * }
catch (error) {
 *   handleError(error, { throwError: false })
 * }
 * ```
 */
export function handleError(
  error: Error,
  options: {
    /** Whether to re-throw the error after handling */
    throwError?: boolean
    /** Whether to log the error to console */
    logError?: boolean
  } = {},
): void {
  const { throwError = true, logError = true } = options

  // Log to console in development
  if (logError && process.env.NODE_ENV !== 'production') {
    console.error('Component Error:', error)

    if (error instanceof ComponentError) {
      console.group('Error Details')
      // eslint-disable-next-line no-console
      console.log('Component:', error.component)
      // eslint-disable-next-line no-console
      console.log('Context:', error.context)
      console.groupEnd()
    }
  }

  // Call global error handler if set
  if (errorHandler) {
    try {
      errorHandler(error)
    }
    catch (handlerError) {
      console.error('Error in error handler:', handlerError)
    }
  }

  // Re-throw if requested
  if (throwError) {
    throw error
  }
}

/**
 * Create a wrapped function that catches and handles errors
 *
 * @param fn - Function to wrap
 * @param component - Component name for error context
 * @param eventName - Event name for error context
 * @returns Wrapped function
 *
 * @example
 * ```ts
 * const safeHandler = wrapErrorHandler(
 *   () => { /* ... * / },
 *   'Button',
 *   'onClick'
 * )
 * ```
 */
export function wrapErrorHandler<T extends (...args: any[]) => any>(
  fn: T,
  component: string,
  eventName: string,
): T {
  return ((...args: any[]) => {
    try {
      const result = fn(...args)

      // Handle async functions and thenables
      if (result != null && typeof result.then === 'function') {
        return result.catch((error: unknown) => {
          const wrappedError = ErrorTypes.eventHandler(component, eventName, error)
          handleError(wrappedError, { throwError: false })
          throw wrappedError
        })
      }

      return result
    }
    catch (error) {
      const wrappedError = ErrorTypes.eventHandler(component, eventName, error)
      handleError(wrappedError, { throwError: false })
      throw wrappedError
    }
  }) as T
}

/**
 * Assert a condition with a custom error
 *
 * @param condition - Condition to check
 * @param error - Error to throw if condition is false
 *
 * @example
 * ```ts
 * assert(
 *   props.variant !== undefined,
 *   ErrorTypes.requiredProp('Button', 'variant')
 * )
 * ```
 */
export function assert(condition: any, error: Error): asserts condition {
  if (!condition) {
    throw error
  }
}

/**
 * Warning message handler
 */
export function warn(component: string, message: string, context: Partial<ErrorContext> = {}): void {
  if (process.env.NODE_ENV === 'production') {
    return
  }

  const fullMessage = ComponentError.formatMessage(component, message, context as ErrorContext)

  console.warn(`⚠️  ${fullMessage}`)
}

/**
 * Development-only assertion
 */
export function devAssert(condition: any, error: Error): asserts condition {
  if (process.env.NODE_ENV === 'production') {
    return
  }

  assert(condition, error)
}

/**
 * Create a debug logger for a component
 *
 * @param component - Component name
 * @returns Debug logger functions
 *
 * @example
 * ```ts
 * const debug = createDebugger('Button')
 * debug.log('Button rendered')
 * debug.error('Invalid prop')
 * ```
 */
export function createDebugger(component: string): {
  log: (...args: any[]) => void
  warn: (message: string, context?: Partial<ErrorContext>) => void
  error: (message: string, context?: ErrorContext) => void
} {
  const isDebug = typeof process !== 'undefined' && process.env.DEBUG === 'true'

  return {
    log(...args: any[]): void {
      if (isDebug) {
        console.log(`[${component}]`, ...args)
      }
    },
    warn(message: string, context?: Partial<ErrorContext>): void {
      warn(component, message, context)
    },
    error(message: string, context?: ErrorContext): void {
      const error = new ComponentError(component, message, context)
      handleError(error, { throwError: false })
    },
  }
}

/**
 * Error boundary helper for catching render errors
 *
 * @param component - Component name
 * @param renderFn - Render function
 * @param fallback - Fallback content on error
 * @returns Rendered content or fallback
 *
 * @example
 * ```ts
 * const content = errorBoundary(
 *   'MyComponent',
 *   () => renderComponent(),
 *   '<div>Error loading component</div>'
 * )
 * ```
 */
export function errorBoundary<T>(
  component: string,
  renderFn: () => T,
  fallback: T,
): T {
  try {
    return renderFn()
  }
  catch (error) {
    const wrappedError = ErrorTypes.render(component, error as Error)
    handleError(wrappedError, { throwError: false })
    return fallback
  }
}
