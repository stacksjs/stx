# API Reference

`<ApiReference>` turns an OpenAPI 3.0 or 3.1 document into a complete, linkable API reference, rendered on the server so it reads without JavaScript.

```stx
<!-- pages/docs/api.stx -->
<ApiReference spec="./storage/framework/api/openapi.json" />
```

Point it at the spec Stacks generates (`buddy generate:openapi-spec`) and the reference cannot drift from the API: the same document your tests validate is the one your readers see.

## What it renders

- A table of contents, then **Authentication** (every security scheme), one section per **tag** with its operations, and every named **schema**.
- For each operation: method, path, summary, description, deprecation, the schemes it requires, its parameters by location, the request body, and each response with its fields.
- Request examples in curl, JavaScript and Python, generated from the operation with its required parameters and auth header, as a [code group](./code-groups.md): the reader picks a language once and every example follows.
- `$ref`s resolved, `allOf` merged, `oneOf` and `anyOf` listed as options; a field of a named schema links to that schema's section, so recursive schemas are safe.

## Anchors and search

Anchors are stable and derived from the document: `#op-<operationId>`, `#schema-<name>`, `#tag-<name>`, `#security-<name>`. The reference's root element carries `data-search-index`, a JSON list of `{ title, anchor, text, kind }` entries a docs site's search can index.

## Invalid documents

The document is validated as it is read. An error names the offending path, for example `Invalid OpenAPI document at paths./keys.get.responses: an operation needs at least one response`, and fails the build: it is thrown as a declared build failure, which a static build reports like any failed server script. In development it is logged and a notice renders in place of the reference.

Any server script can do the same: an error thrown with `stxBuildFailure: true` is reported to `onServerScriptError` as kind `build`, from a page or a component.

## Split documents and webhooks

`$ref`s to other files are inlined when the spec is loaded from a path or URL. 3.1 `webhooks` appear under **Webhooks**. Responses show their headers, and the request body and responses carry example payloads.

## Building your own layout

`buildApiReference(doc)` returns the model the component renders. `<ApiOperation :operation>` and `<ApiSchema :schema>` render one operation or schema from it, for a page laid out by hand. See the [README](https://github.com/stacksjs/stx/tree/main/packages/components/src/ui/api-reference/README.md).
