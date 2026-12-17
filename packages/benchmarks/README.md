# @stacksjs/benchmarks

Performance benchmarks comparing STX framework components against popular ecosystem alternatives, plus regression threshold tracking.

## Overview

This package measures the performance of STX's Bun-powered implementations against established libraries:

### STX Framework Performance
- **JS Framework Benchmark** - Industry-standard benchmark comparing STX against Vue, React, Svelte, Solid, and vanilla JavaScript
- STX achieved `0.57ms` geometric mean (VanillaJS: `1.02ms`) — `44.1%` faster than VanillaJS overall and faster in 8 of 9 operations
- See `js-framework-benchmark/OPTIMIZATION_HISTORY.md` for the full optimization history

### Template Engine Performance
- **@stacksjs/stx** (Blade-like directives + security & reactivity pipeline on Bun)
- EJS, Pug, Handlebars, Nunjucks, Liquid, and Laravel Blade (when PHP CLI is installed)

### STX Regression Suite
- Tracks throughput and latency thresholds across five core `@stacksjs/stx` workloads: expression-only interpolation, conditionals, simple templates, complex templates, and 100-item `@foreach` loops

### HTML Sanitization
- **@stacksjs/sanitizer** vs `xss`, `sanitize-html`, and `DOMPurify`

## Usage

```bash
cd packages/benchmarks

# Run all benchmarks (templating + sanitizer)
bun run bench

# Run individual suites
bun run bench:templating    # Template engine comparison (Mitata)
bun run bench:sanitizer     # HTML sanitization (TinyBench)
bun run bench:regression    # STX regression thresholds
bun run bench:js-framework  # JS framework benchmark
```

## Client `:for` list benchmark (real browser)

`src/for-list/` times the client runtime's keyed list rendering in a real browser, with `performance.now()` around the synchronous work (the preview pane's `requestAnimationFrame` is throttled to 1 Hz, so never time frames).

```bash
bun run packages/benchmarks/src/for-list/serve.ts 3911   # serves the page, rebuilt from source per request
# open http://127.0.0.1:3911/?row=todo&scope=300 and, in its console:
JSON.stringify(window.bench.run(60))     # create, swap, partial, unchanged, replaceAll, removeOne, clear
JSON.stringify(window.bench.run(1000, 3))
window.bench.mutations(60)               # DOM mutation records per scenario
# ?prof=1 wraps the runtime's hot functions with exclusive timers:
window.bench.profile(60)
```

`?row=simple` is ten elements and six bindings per row; `?row=todo` is the row of a real app (a `<template :for>` of two conditional `<li>`s, five listeners, function-call bindings over shared signals, a nested `:for`). `?scope=N` adds N names to the page scope, which is what a real page's components declare and what made every row cost more. Numbers are milliseconds, the median of several runs; `script` is the time `signal.set()` takes to return, `total` adds a forced layout.

## Latest Results Summary (Bun v1.4.3, Apple M2 Pro)

See [RESULTS.md](./RESULTS.md) for the complete breakdown.

### STX Regression Suite (`bun run bench:regression`)

| Benchmark | Avg Time | Throughput | Threshold |
|-----------|----------|------------|-----------|
| `stx-conditional-rendering` | `0.005 ms` | 221,436 ops/sec | ≥ 25,000 ops/sec |
| `stx-simple-template` | `0.006 ms` | 177,612 ops/sec | ≥ 15,000 ops/sec |
| `stx-expression-only` | `0.009 ms` | 114,126 ops/sec | ≥ 50,000 ops/sec |
| `stx-loop-rendering` (100 items) | `0.031 ms` | 32,497 ops/sec | ≥ 8,000 ops/sec |
| `stx-complex-template` | `0.042 ms` | 23,841 ops/sec | ≥ 5,000 ops/sec |

### HTML Sanitization (`bun run bench:sanitizer`)

| Scenario | @stacksjs/sanitizer | xss | sanitize-html | DOMPurify |
|----------|---------------------|-----|---------------|-----------|
| Safe HTML | **201,166 ops/sec** | 109,272 ops/sec | 72,463 ops/sec | 7,084 ops/sec |
| Dangerous HTML | **163,426 ops/sec** | 80,649 ops/sec | 65,375 ops/sec | 4,726 ops/sec |
| Large HTML (~15 KB) | **2,077 ops/sec** | 1,042 ops/sec | 804 ops/sec | 78 ops/sec |

## Contributing

To add a new benchmark:

1. Add any fixture under `fixtures/`
2. Add the benchmark script under `src/`
3. Wire it in `package.json` and `src/all-bench.ts`
4. Run `bun run bench` and update `RESULTS.md`
