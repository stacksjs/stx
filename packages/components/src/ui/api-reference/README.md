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
- each response's **headers**, and an **example payload** for the request body and each response;
- an **error response** (4xx, 5xx, `default`) whose schema is named as a link to that schema, not its fields again, with an example only when the document has one;
- 3.1 **webhooks**, as operations the API sends;
- every named **schema**, with `$ref` resolved, `allOf` merged, `oneOf`/`anyOf` listed as options, and a field whose type is a named schema linking to it instead of expanding it again (so recursive schemas are safe).

Every operation, schema, tag and scheme has a stable anchor: `op-<operationId>`, `schema-<name>`, `tag-<name>`, `security-<name>`. The root carries `data-search-index`, a JSON list of `{ title, anchor, text, kind }` for a docs site's search.

## Props

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `spec` | `string \| object` | - | Path, URL or document |
| `baseUrl` | `string` | the first `servers` URL | Base URL used in examples |
| `syncKey` | `string` | `'code-language'` | CodeGroup key for the examples' tabs |
| `toc` | `boolean` | `true` | Show the table of contents |
| `headingLevel` | `1 \| 2` | `1` | The title's heading level. Use `2` on a page that has its own `<h1>` |
| `className` | `string` | `''` | Additional classes |

`<ApiOperation :operation>` and `<ApiSchema :schema>` (or `:rows`) render one operation or one schema from the model, for a page laid out by hand.

## Invalid documents

`loadOpenApi` validates the document and throws an `OpenApiError` naming the offending path (`Invalid OpenAPI document at paths./keys.get.responses: an operation needs at least one response`). The error is a declared build failure (`stxBuildFailure: true`), so a static build or `build-views` stops with that message rather than writing the page without its reference. In development the message is logged and the component renders a notice in its place.

## Split documents and webhooks

A `$ref` to another file (`./schemas.yaml#/Key`) is inlined when the document is loaded from a path or URL, resolved relative to the file that holds it, as are `#/...` refs inside that file. 3.1 `webhooks` are listed under **Webhooks** (`webhook-<operationId>`), marked as sent by the API, without request examples. Responses show their headers, and the request body and each response have an example payload (the document's own example, else one built from the schema).

## The model

`buildApiReference(doc)` returns the JSON-safe model the components render: `tags[].operations[]`, `schemas[]`, `securitySchemes[]`, `toc` and `search`. Use it to feed another renderer, such as a docs site's sidebar.

