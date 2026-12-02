# API Reference

Render a navigable API reference from an OpenAPI 3.0 or 3.1 document, entirely on the server.

```stx
<ApiReference spec="./storage/openapi.json" />
```

`spec` is a path to a JSON or YAML file, a URL, or the parsed document; it is read when the page is built. The reference has:

- a table of contents (`<nav aria-label="API reference">`) linking every section;
- **Authentication**: each security scheme (`Header X-Api-Key`, `Bearer token (JWT)`, OAuth 2 flows);
- one section per **tag**, in the document's order, with each **operation**: method and path, summary, description, a deprecation badge, which schemes it requires (or "No authentication."), path, query, header and cookie parameters, the request body and every response with its fields;
- request examples in **curl, JavaScript and Python**, generated from the operation with its required parameters and auth header, in a `CodeGroup` so the reader's language follows every example on the site;
- every named **schema**, with `$ref` resolved, `allOf` merged, `oneOf`/`anyOf` listed as options, and a field whose type is a named schema linking to it instead of expanding it again (so recursive schemas are safe).

Every operation, schema, tag and scheme has a stable anchor: `op-<operationId>`, `schema-<name>`, `tag-<name>`, `security-<name>`. The root carries `data-search-index`, a JSON list of `{ title, anchor, text, kind }` for a docs site's search.

## Props

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `spec` | `string \| object` | - | Path, URL or document |
| `baseUrl` | `string` | the first `servers` URL | Base URL used in examples |
| `syncKey` | `string` | `'code-language'` | CodeGroup key for the examples' tabs |
| `toc` | `boolean` | `true` | Show the table of contents |
| `className` | `string` | `''` | Additional classes |

`<ApiOperation :operation>` and `<ApiSchema :schema>` (or `:rows`) render one operation or one schema from the model, for a page laid out by hand.

## Invalid documents

`loadOpenApi` validates the document and throws an `OpenApiError` naming the offending path (`Invalid OpenAPI document at paths./keys.get.responses: an operation needs at least one response`). `<ApiReference>` shows that message in an alert in place of the reference and logs it; a build that must stop on an invalid spec calls `loadOpenApi` in its build step.

## The model

`buildApiReference(doc)` returns the JSON-safe model the components render: `tags[].operations[]`, `schemas[]`, `securitySchemes[]`, `toc` and `search`. Use it to feed another renderer, such as a docs site's sidebar.

Only local `$ref`s (`#/components/...`) are resolved.
