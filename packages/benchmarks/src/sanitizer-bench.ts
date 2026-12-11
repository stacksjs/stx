/* eslint-disable no-console */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
// Our implementation
import { sanitize } from '@stacksjs/sanitizer'
// Competitors
import DOMPurify from 'isomorphic-dompurify'

import { JSDOM } from 'jsdom'

import sanitizeHtml from 'sanitize-html'
import { Bench } from 'tinybench'
import { filterXSS } from 'xss'

// Setup JSDOM for DOMPurify
// eslint-disable-next-line pickier/no-unused-vars
const { window } = new JSDOM('<!DOCTYPE html>')

// Load fixtures
const fixturesDir = join(import.meta.dir, '../fixtures')
const safeHtml = readFileSync(join(fixturesDir, 'html-safe.html'), 'utf-8')
const dangerousHtml = readFileSync(join(fixturesDir, 'html-dangerous.html'), 'utf-8')

// Create a large HTML document for stress testing
const largeHtml = `
<div class="container">
  ${Array.from({ length: 100 }, (_, i) => `
    <article class="post-${i}">
      <h2>Article ${i}</h2>
      <p>This is paragraph ${i} with <strong>bold</strong> and <em>italic</em> text.</p>
      <ul>
        <li>Item 1</li>
        <li>Item 2</li>
        <li>Item 3</li>
      </ul>
      <a href="https://example.com/article/${i}">Read more</a>
      <img src="https://example.com/image${i}.jpg" alt="Image ${i}">
    </article>
  `).join('\n')}
</div>
`

interface TaskStats {
  meanMs: number
  opsPerSec: number
  rme: number
}

function readTaskStats(result: any): TaskStats | null {
  if (!result || result.state === 'errored' || result.state === 'aborted')
    return null
  const meanMs = typeof result.latency?.mean === 'number'
    ? result.latency.mean
    : typeof result.mean === 'number'
      ? result.mean
      : Number.NaN
  if (!Number.isFinite(meanMs) || meanMs <= 0)
    return null
  const opsPerSec = typeof result.throughput?.mean === 'number'
    ? result.throughput.mean
    : 1000 / meanMs
  const rme = typeof result.latency?.rme === 'number'
    ? result.latency.rme
    : typeof result.rme === 'number'
      ? result.rme
      : 0
  return { meanMs, opsPerSec, rme }
}

function formatResult(name: string, result: any): string {
  const stats = readTaskStats(result)
  if (!stats)
    return `${name.padEnd(25)} (no result)`
  const opsPerSec = Math.round(stats.opsPerSec).toLocaleString('en-US')
  const timeUs = stats.meanMs * 1000
  const speed = timeUs < 1000 ? `${timeUs.toFixed(2)}µs` : `${stats.meanMs.toFixed(3)}ms`
  return `${name.padEnd(25)} ${opsPerSec.padStart(12)} ops/sec  ±${stats.rme.toFixed(2)}%  (${speed} avg)`
}

function fastestTask(bench: Bench) {
  return bench.tasks.reduce((a, b) => {
    const aMean = readTaskStats(a.result)?.meanMs ?? Number.POSITIVE_INFINITY
    const bMean = readTaskStats(b.result)?.meanMs ?? Number.POSITIVE_INFINITY
    return aMean < bMean ? a : b
  })
}

console.log('\n📊 HTML Sanitization Benchmarks\n')
console.log('='.repeat(70))

// Safe HTML benchmark
console.log('\n📄 Safe HTML (no XSS)\n')
const safeBench = new Bench({ time: 1000 })

safeBench
  .add('@stacksjs/sanitizer', () => {
    sanitize(safeHtml, 'basic')
  })
  .add('DOMPurify', () => {
    DOMPurify.sanitize(safeHtml)
  })
  .add('sanitize-html', () => {
    sanitizeHtml(safeHtml)
  })
  .add('xss', () => {
    filterXSS(safeHtml)
  })

// eslint-disable-next-line ts/no-top-level-await
await safeBench.run()

console.log('Library                     Operations     Speed')
console.log('-'.repeat(70))
for (const task of safeBench.tasks) {
  console.log(formatResult(task.name, task.result!))
}

const safeFastest = fastestTask(safeBench)
console.log(`\n🏆 Fastest: ${safeFastest.name}`)

// Dangerous HTML benchmark
console.log(`\n${'='.repeat(70)}`)
console.log('\n📄 Dangerous HTML (with XSS attempts)\n')
const dangerousBench = new Bench({ time: 1000 })

dangerousBench
  .add('@stacksjs/sanitizer', () => {
    sanitize(dangerousHtml, 'basic')
  })
  .add('DOMPurify', () => {
    DOMPurify.sanitize(dangerousHtml)
  })
  .add('sanitize-html', () => {
    sanitizeHtml(dangerousHtml)
  })
  .add('xss', () => {
    filterXSS(dangerousHtml)
  })

// eslint-disable-next-line ts/no-top-level-await
await dangerousBench.run()

console.log('Library                     Operations     Speed')
console.log('-'.repeat(70))
for (const task of dangerousBench.tasks) {
  console.log(formatResult(task.name, task.result!))
}

const dangerousFastest = fastestTask(dangerousBench)
console.log(`\n🏆 Fastest: ${dangerousFastest.name}`)

// Large HTML benchmark
console.log(`\n${'='.repeat(70)}`)
console.log('\n📄 Large HTML (100 articles, ~15KB)\n')
const largeBench = new Bench({ time: 1000 })

largeBench
  .add('@stacksjs/sanitizer', () => {
    sanitize(largeHtml, 'basic')
  })
  .add('DOMPurify', () => {
    DOMPurify.sanitize(largeHtml)
  })
  .add('sanitize-html', () => {
    sanitizeHtml(largeHtml)
  })
  .add('xss', () => {
    filterXSS(largeHtml)
  })

// eslint-disable-next-line ts/no-top-level-await
await largeBench.run()

console.log('Library                     Operations     Speed')
console.log('-'.repeat(70))
for (const task of largeBench.tasks) {
  console.log(formatResult(task.name, task.result!))
}

const largeFastest = fastestTask(largeBench)
console.log(`\n🏆 Fastest: ${largeFastest.name}`)

// Summary
console.log(`\n${'='.repeat(70)}`)
console.log('\n📈 Summary\n')

const allBenches = [
  { name: 'Safe HTML', bench: safeBench },
  { name: 'Dangerous HTML', bench: dangerousBench },
  { name: 'Large HTML', bench: largeBench },
]

for (const { name, bench } of allBenches) {
  const stacksjsTask = bench.tasks.find(t => t.name === '@stacksjs/sanitizer')
  const fastest = fastestTask(bench)
  const stacksjsStats = readTaskStats(stacksjsTask?.result)
  const fastestStats = readTaskStats(fastest?.result)

  if (stacksjsTask && fastest && stacksjsStats && fastestStats) {
    if (fastest.name === '@stacksjs/sanitizer') {
      const runnerUp = bench.tasks
        .filter(t => t.name !== '@stacksjs/sanitizer')
        .reduce((a, b) => ((readTaskStats(a.result)?.meanMs ?? Number.POSITIVE_INFINITY) < (readTaskStats(b.result)?.meanMs ?? Number.POSITIVE_INFINITY) ? a : b))
      const runnerUpStats = readTaskStats(runnerUp.result)
      if (runnerUpStats) {
        const ratio = runnerUpStats.meanMs / stacksjsStats.meanMs
        console.log(`${name}: @stacksjs/sanitizer is ${ratio.toFixed(2)}x faster than runner-up (${runnerUp.name})`)
      }
    }
    else {
      const ratio = stacksjsStats.meanMs / fastestStats.meanMs
      if (ratio > 1.05) {
        console.log(`${name}: @stacksjs/sanitizer is ${ratio.toFixed(2)}x slower than ${fastest.name}`)
      }
      else {
        console.log(`${name}: @stacksjs/sanitizer is comparable to ${fastest.name}`)
      }
    }
  }
}

console.log(`\n${'='.repeat(70)}\n`)
