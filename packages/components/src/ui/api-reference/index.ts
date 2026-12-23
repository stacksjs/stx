export { default as ApiOperation } from './ApiOperation.stx'
export { default as ApiReference } from './ApiReference.stx'
export { default as ApiSchema } from './ApiSchema.stx'
export {
  type ApiBody,
  type ApiOperation as ApiOperationModel,
  type ApiParameter,
  type ApiReferenceModel,
  type ApiResponse,
  type ApiSchema as ApiSchemaModel,
  type ApiSecurityScheme,
  type ApiTag,
  buildApiReference,
  exampleFor,
  loadOpenApi,
  OpenApiError,
  parseOpenApiText,
  requestExamples,
  resolveRef,
  type SchemaRow,
  schemaRows,
  validateOpenApi,
} from './openapi'

export interface ApiReferenceProps {
  /** A path to a JSON or YAML document, a URL, or the parsed document. Read at build time. */
  spec: string | Record<string, unknown>
  /** Overrides the document's first server URL in examples. */
  baseUrl?: string
  /** The CodeGroup sync key for the examples' language tabs. Default `code-language`. */
  syncKey?: string
  /** Show the table of contents. Default true. */
  toc?: boolean
  className?: string
  /** The title's heading level: 1 (default), or 2 on a page that has a title of its own. */
  headingLevel?: 1 | 2 | '1' | '2'
}
