import fs from 'node:fs'
import path from 'node:path'
import type { TemplateExpression } from './stx-virtual-ts'
import { componentContract, COMPONENT_CONTRACT_HELPERS } from './component-contract'
import { buildStxIndex, componentImportCandidates, resolveComponentFileSync, resolvePackageDir } from './component-resolution'
import { rendersAsElement } from './component-tags'
import {
  findNativePrimitivesModule,
  isUniversalPrimitiveAttribute,
  NATIVE_PRIMITIVE_CONTRACT_HELPERS,
  NATIVE_PRIMITIVE_CONTRACTS,
  nativePrimitiveEventProp,
  normalizeNativePrimitiveProp,
  staticNativeBagType,
} from './native-primitive-contracts'
import { stripCommentsAndLiterals } from './strip-literals'

interface ComponentAttribute {
  name: string
  value: string | true
  offset: number
  braced: boolean
}

/** Scan opening tags without treating > or } inside expressions as delimiters. */
function* componentOpenTags(source: string): Generator<{ name: string, offset: number, attributes: ComponentAttribute[] }> {
  const starts = /<([A-Za-z][\w.-]*)(?=[\s/>])/g
  let tag: RegExpExecArray | null
  while ((tag = starts.exec(source))) {
    let cursor = starts.lastIndex
    const attributes: ComponentAttribute[] = []
    while (cursor < source.length) {
      while (/\s/.test(source[cursor] || '')) cursor++
      if (source[cursor] === '>' || source.slice(cursor, cursor + 2) === '/>') {
        cursor += source[cursor] === '>' ? 1 : 2
        break
      }
      const name = /^[^\s=/>]+/.exec(source.slice(cursor))?.[0]
      if (!name) { cursor++; continue }
      const nameStart = cursor
      cursor += name.length
      while (/\s/.test(source[cursor] || '')) cursor++
      if (source[cursor] !== '=') {
        attributes.push({ name, value: true, offset: nameStart, braced: false })
        continue
      }
      cursor++
      while (/\s/.test(source[cursor] || '')) cursor++
      const delimiter = source[cursor]
      const braced = delimiter === '{'
      const quoted = delimiter === '"' || delimiter === "'"
      if (quoted || braced) cursor++
      const offset = cursor
      if (braced) {
        const masked = stripCommentsAndLiterals(source.slice(cursor))
        let depth = 1
        let i = 0
        for (; i < masked.length; i++) {
          if (masked[i] === '{') depth++
          if (masked[i] === '}' && --depth === 0) break
        }
        cursor += i
      }
      else if (quoted) {
        while (cursor < source.length && source[cursor] !== delimiter) cursor++
      }
      else {
        while (cursor < source.length && !/[\s/>]/.test(source[cursor])) cursor++
      }
      attributes.push({ name, value: source.slice(offset, cursor), offset, braced })
      if (quoted || braced) cursor++
    }
    starts.lastIndex = cursor
    yield { name: tag[1], offset: tag.index, attributes }
  }
}

export interface ContractCheck {
  expression: TemplateExpression
  statement: { text: string, prefixLength: number }
}

export interface ContractCheckOptions {
  filePath: string
  componentsDir?: string
  projectRoot?: string
  pluginComponentDirs?: readonly string[]
  readComponent?: (file: string) => string | undefined
  scriptCode: (source: string, file: string) => string
}

/** Parent call-site checks; shared unchanged by CLI and editor virtual buffers. */
export function componentContractChecks(source: string, masked: string, options: ContractCheckOptions): {
  declarations: string
  checks: ContractCheck[]
  events: Map<number, string>
  dependencies: Map<string, string>
} {
  const checks: ContractCheck[] = []
  const declarations = [COMPONENT_CONTRACT_HELPERS,
    'type __StxAssignedValue<T> = T extends { readonly _isSignal: true } | { readonly _isDerived: true } ? T extends () => infer V ? V : T : T;',
    'type __StxProp<P, K> = K extends keyof P ? P[K] : unknown;',
    // An attribute written as plain text arrives as a string, and the runtime reads "true" and "false" for a boolean prop
    // (`$bool`), so a boolean prop also takes those two spellings. Any other text for it is still an error.
    'type __StxStaticProp<P, K> = __StxProp<P, K> extends infer T ? boolean extends T ? T | "true" | "false" : T : never;',
    // Runtime event lists have unbounded argument arrays, not array payloads.
    'type __StxEvent<E, K> = K extends keyof E ? E[K] extends readonly unknown[] ? number extends E[K]["length"] ? E[K][0] : Exclude<E[K]["length"], 0 | 1> extends never ? E[K][0] : E[K] : E[K] : any;']
  const events = new Map<number, string>()
  const dependencies = new Map<string, string>()
  const imported = new Map<string, string>()
  // Explicit local component aliases, including a named import from a folder.
  const scripts = options.scriptCode(source, options.filePath)
  const maskedScripts = stripCommentsAndLiterals(scripts)
  for (const match of scripts.matchAll(/\bimport\s+(\{[^}]+\}|[\w$]+)\s+from\s*['"]([^'"]+)['"]/g)) {
    if (maskedScripts.slice(match.index, match.index! + 6) !== 'import') continue
    const specifier = match[2]
    const absolute = path.isAbsolute(specifier) || specifier.startsWith('.')
      ? path.resolve(path.dirname(options.filePath), specifier)
      : resolvePackageDir(specifier, path.dirname(options.filePath))
    if (!absolute) continue
    const singleFile = absolute.endsWith('.stx') ? absolute
      : fs.existsSync(`${absolute}.stx`) ? `${absolute}.stx` : undefined
    const index = singleFile ? null : buildStxIndex(absolute, false)
    const bindings = match[1].startsWith('{') ? match[1].slice(1, -1).split(',') : [match[1]]
    for (const binding of bindings) {
      const [name, alias = name] = binding.trim().split(/\s+as\s+/)
      const file = singleFile || index?.get(name) || index?.get(name.toLowerCase())
      if (file) {
        imported.set(alias, file)
        imported.set(alias.toLowerCase(), file)
        imported.set(alias.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase(), file)
      }
    }
  }
  for (const match of masked.matchAll(/@import\s*\(([^)]+)\)/g)) {
    for (const specifier of match[1].matchAll(/['"]([^'"]+)['"]/g)) {
      const file = componentImportCandidates(specifier[1], options.filePath, options)
        .find(candidate => fs.statSync(candidate, { throwIfNoEntry: false })?.isFile())
      if (file) imported.set(path.basename(specifier[1]).replace(/\.stx$/, ''), file)
    }
  }
  const context = { __importedComponents: imported }
  const contracts = new Map<string, ReturnType<typeof componentContract>>()
  let nativePrimitivesModule: string | null | undefined
  let nativePrimitivesImported = false
  const position = (offset: number, code: string, attribute?: string): TemplateExpression => {
    const before = source.slice(0, offset)
    return { code, offset, attribute, anchor: true, kind: 'directive', line: before.split('\n').length, column: offset - before.lastIndexOf('\n') }
  }
  const check = (expression: TemplateExpression, prefix: string, suffix: string) =>
    checks.push({ expression, statement: { text: prefix + expression.code + suffix, prefixLength: prefix.length } })

  // Quoted > characters remain within the opening tag, not its terminator.
  for (const tag of componentOpenTags(masked)) {
    if (rendersAsElement(tag.name) || tag.name === 'component') continue
    const file = resolveComponentFileSync(tag.name, options.filePath, options, context)
    if (!file) {
      const primitive = NATIVE_PRIMITIVE_CONTRACTS[tag.name]
      if (!primitive) continue
      if (nativePrimitivesModule === undefined)
        nativePrimitivesModule = findNativePrimitivesModule(options.filePath)
      if (!nativePrimitivesModule) continue
      if (!nativePrimitivesImported) {
        nativePrimitivesImported = true
        declarations.push(
          `import type * as __StxNativePrimitives from ${JSON.stringify(nativePrimitivesModule)};`,
          NATIVE_PRIMITIVE_CONTRACT_HELPERS,
        )
      }
      const baseType = `__StxNativeNormalize<__StxNativePrimitives.${primitive.propsType}>`
      const propsType = primitive.extraPropsType ? `${baseType} & ${primitive.extraPropsType}` : baseType
      const present: string[] = []
      let hasDynamicSpread = false
      for (const attribute of tag.attributes) {
        const { name, offset } = attribute
        const value = attribute.value === true ? 'true' : attribute.value
        if (name === 'v-bind' || name.startsWith('...')) {
          hasDynamicSpread = true
          continue
        }
        if (name.startsWith('@') || name.startsWith('v-on:') || name.startsWith('x-on:')) {
          const eventProp = nativePrimitiveEventProp(name)
          if (eventProp) {
            present.push(eventProp)
            if (attribute.value !== true)
              events.set(offset, `__StxNativeEvent<__StxNativePrimitives.${primitive.propsType}, ${JSON.stringify(eventProp)}>`)
          }
          continue
        }
        const model = /^(?:v|x)-model(?::([\w-]+))?(?:\.[\w-]+)*$/.exec(name)
        if (model) {
          const modelProp = normalizeNativePrimitiveProp(model[1] || 'value', primitive)
          present.push(modelProp)
          check(position(offset, value, name), `;void (({ ${JSON.stringify(modelProp)}: (`, `) }) satisfies Partial<${propsType}>);`)
          continue
        }
        if (name.startsWith('v-') && !name.startsWith('v-bind:')) continue
        if (name.startsWith('x-') && !name.startsWith('x-bind:')) continue
        if (/^:(?:if|for|show|key|else)(?:$|[.:-])/.test(name)) continue
        const rawProp = name.replace(/^:|^v-bind:|^x-bind:/, '')
        const prop = normalizeNativePrimitiveProp(rawProp, primitive)
        present.push(prop)
        const dynamic = name.startsWith(':') || name.startsWith('v-bind:') || name.startsWith('x-bind:') || attribute.braced
        const isUniversal = isUniversalPrimitiveAttribute(name, prop)
        if (isUniversal) {
          if (prop === 'class' || prop === 'className' || prop === 'style') {
            const code = dynamic ? value : attribute.value !== true ? JSON.stringify(value) : 'true'
            check(position(offset, code, name), `;void (({ ${JSON.stringify(prop)}: (`, `) }) satisfies Partial<${propsType}>);`)
          }
          continue
        }
        if (dynamic) {
          check(position(offset, value, name), `;void (({ ${JSON.stringify(prop)}: (`, `) }) satisfies Partial<${propsType}>);`)
        }
        else if (attribute.value !== true && value.includes('{{')) {
          // Interpolated static attributes still validate the prop name without rejecting the template string as a non-string type.
          check(position(offset, 'undefined as any', name), `;void (({ ${JSON.stringify(prop)}: (`, `) }) satisfies Partial<${propsType}>);`)
        }
        else {
          const code = attribute.value !== true ? JSON.stringify(value) : 'true'
          const bagType = attribute.value !== true ? staticNativeBagType(propsType, value) : `Partial<${propsType}>`
          check(position(offset, code, name), `;void (({ ${JSON.stringify(prop)}: (`, `) }) satisfies ${bagType});`)
        }
      }
      if (!hasDynamicSpread) {
        const fields = [...new Set(present)].map(name => `${JSON.stringify(name)}: undefined as any`).join(', ')
        const expression = position(tag.offset, `<${tag.name}>`)
        checks.push({ expression, statement: { text: `;void ({ ${fields} } satisfies ${propsType} & Record<string, unknown>);`, prefixLength: 0 } })
      }
      continue
    }
    let contract = contracts.get(file)
    if (!contract) {
      let child: string | undefined
      try { child = options.readComponent ? options.readComponent(file) : fs.readFileSync(file, 'utf8') }
      catch { continue }
      if (child === undefined) continue
      dependencies.set(file, child)
      contract = componentContract(options.scriptCode(child, file), `__StxComponent${contracts.size}`)
      contracts.set(file, contract)
      declarations.push(contract.declarations)
    }
    const present: string[] = []
    for (const attribute of tag.attributes) {
      const { name, offset } = attribute
      const value = attribute.value === true ? 'true' : attribute.value
      if (name.startsWith('@') || name.startsWith('v-on:')) {
        if (contract.events && attribute.value !== true)
          events.set(offset, `__StxEvent<${contract.events}, ${JSON.stringify(name.replace(/^@|^v-on:/, '').split('.')[0])}>`)
        continue
      }
      const model = /^v-model(?::([\w-]+))?(?:\.[\w-]+)*$/.exec(name)
      if (name.startsWith('v-') && !name.startsWith('v-bind:') && !model) continue
      if (/^(?:x-|:)(?:if|for|show|key|else)(?:$|[.:-])/.test(name)) continue
      const prop = (model ? model[1] || 'modelValue' : name.replace(/^:|^v-bind:/, '')).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
      present.push(prop)
      if (!contract.props) continue
      const dynamic = name.startsWith(':') || name.startsWith('v-bind:') || !!model || attribute.braced
      const code = dynamic ? value : attribute.value !== true ? JSON.stringify(value) : 'true'
      const staticBoolean = !dynamic && attribute.value !== true && (value === 'true' || value === 'false')
      check(position(offset, code, name), ';void ((', `) satisfies ${staticBoolean ? '__StxStaticProp' : '__StxProp'}<${contract.props}, ${JSON.stringify(prop)}>);`)
    }
    if (contract.props) {
      // Values are checked individually above so errors map to their attribute.
      // This separate shape check reports omitted required props on the tag.
      const fields = [...new Set(present)].map(name => `${JSON.stringify(name)}: undefined as any`).join(', ')
      const expression = position(tag.offset, `<${tag.name}>`)
      checks.push({ expression, statement: { text: `;void ({ ${fields} } satisfies ${contract.props} & Record<string, unknown>);`, prefixLength: 0 } })
    }
  }
  return { declarations: (contracts.size || nativePrimitivesImported) ? declarations.join('\n') : '', checks, events, dependencies }
}
