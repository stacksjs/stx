# Benchmarks

stx packages are built for performance on Bun. This page documents reproducible benchmark results from the `/packages/benchmarks` workspace.

## Overview

The benchmark suite covers:

- **@stacksjs/stx** — Template directive processing, loop rendering, and regression thresholds
- **@stacksjs/sanitizer** — HTML sanitization vs `xss`, `sanitize-html`, and `DOMPurify`
- **JS Framework Benchmark** — Keyed DOM operations vs VanillaJS and major UI frameworks

All benchmarks run on **Bun v1.4.3** (`arm64-darwin`, Apple M2 Pro) using [mitata](https://github.com/evanwashere/mitata) for templating and [tinybench](https://github.com/tinylibs/tinybench) v6 for sanitization.

## STX Template Regression Benchmarks

The regression suite (`bun run bench:regression`) tracks five core `processDirectives` workloads against throughput and latency thresholds:

| Benchmark | Avg Latency | Throughput | Threshold | Status |
|-----------|-------------|------------|-----------|--------|
| `stx-expression-only` | `0.027 ms` | **36,374 ops/sec** | ≥ 30,000 ops/sec | Pass |
| `stx-conditional-rendering` | `0.041 ms` | **24,163 ops/sec** | ≥ 10,000 ops/sec | Pass |
| `stx-simple-template` | `0.054 ms` | **18,552 ops/sec** | ≥ 5,000 ops/sec | Pass |
| `stx-complex-template` | `0.275 ms` | **3,632 ops/sec** | ≥ 1,000 ops/sec | Pass |
| `stx-loop-rendering` (100 items) | `0.323 ms` | **3,098 ops/sec** | ≥ 1,000 ops/sec | Pass |

## Template Engine Comparison

**Command:** `bun run bench:templating` (Mitata)

### Simple Template Rendering

| Engine | Avg Time/Iteration | p75 | Notes |
|--------|--------------------|-----|-------|
| **Pug** | `106.00 ns` | `99.77 ns` | Pre-compiled function |
| Nunjucks | `354.03 ns` | `333.00 ns` | Pre-compiled template |
| Handlebars | `550.29 ns` | `541.00 ns` | Pre-compiled function |
| EJS | `1.30 µs` | `1.21 µs` | Pre-compiled function |
| Liquid | `6.30 µs` | `6.13 µs` | Parsed AST |
| **@stacksjs/stx** | `58.09 µs` | `53.29 µs` | Full directive & security pipeline |

### Complex Template Rendering

| Engine | Avg Time/Iteration | p75 | Notes |
|--------|--------------------|-----|-------|
| **Handlebars** | `3.99 µs` | `3.50 µs` | Pre-compiled function |
| EJS | `8.48 µs` | `8.56 µs` | Pre-compiled function |
| **@stacksjs/stx** | `407.25 µs` | `388.42 µs` | Full directive & security pipeline |

Pre-compiled engines run minimal string-concatenation functions, whereas `@stacksjs/stx` executes full Blade-style directive resolution, context-aware HTML escaping, security checks, and reactive/component hooks on each `processDirectives` call. Production deployments benefit further from template/component memoization and streaming SSR.

## HTML Sanitizer Benchmarks

### Sanitizer Test Methodology

The sanitizer is tested against three scenarios using TinyBench v6 (1000ms per suite):

- **Safe HTML**: Clean HTML with no XSS attempts
- **Dangerous HTML**: HTML containing XSS attack vectors
- **Large HTML**: ~15 KB document with 100 articles

### Sanitizer Competitors

- [DOMPurify](https://github.com/cure53/DOMPurify) — DOM-based XSS sanitizer
- [sanitize-html](https://github.com/apostrophecms/sanitize-html) — Configurable HTML sanitizer
- [xss](https://github.com/leizongmin/js-xss) — Allowlist-based HTML sanitizer

### Sanitizer Results

#### Safe HTML (No XSS)

| Library | Throughput | Avg Latency | Relative Speed |
|---------|------------|-------------|----------------|
| **@stacksjs/sanitizer** | **201,166 ops/sec** | `5.86 µs` | **Baseline (fastest)** |
| `xss` | 109,272 ops/sec | `10.37 µs` | 1.84x slower |
| `sanitize-html` | 72,463 ops/sec | `15.57 µs` | 2.78x slower |
| `DOMPurify` | 7,084 ops/sec | `156.84 µs` | 28.4x slower |

#### Dangerous HTML (With XSS)

| Library | Throughput | Avg Latency | Relative Speed |
|---------|------------|-------------|----------------|
| **@stacksjs/sanitizer** | **163,426 ops/sec** | `7.83 µs` | **Baseline (fastest)** |
| `xss` | 80,649 ops/sec | `14.35 µs` | 2.03x slower |
| `sanitize-html` | 65,375 ops/sec | `18.20 µs` | 2.50x slower |
| `DOMPurify` | 4,726 ops/sec | `279.37 µs` | 34.6x slower |

#### Large HTML (~15 KB)

| Library | Throughput | Avg Latency | Relative Speed |
|---------|------------|-------------|----------------|
| **@stacksjs/sanitizer** | **2,077 ops/sec** | `510.20 µs` | **Baseline (fastest)** |
| `xss` | 1,042 ops/sec | `1.002 ms` | 1.99x slower |
| `sanitize-html` | 804 ops/sec | `1.286 ms` | 2.58x slower |
| `DOMPurify` | 78 ops/sec | `12.988 ms` | 26.6x slower |

### Sanitizer Performance Summary

`@stacksjs/sanitizer` leads all three scenarios:

- **1.84x–28.4x faster** on safe HTML
- **2.03x–34.6x faster** on dangerous HTML
- **1.99x–26.6x faster** on large HTML (~15 KB)

## Running Benchmarks

You can reproduce all results locally:

```bash
git clone https://github.com/stacksjs/stx
cd stx
bun install

cd packages/benchmarks

# Run all benchmarks (templating + sanitizer)
bun run bench

# Or run specific suites
bun run bench:templating
bun run bench:sanitizer
bun run bench:regression
bun run bench:js-framework
```

## Benchmark Environment

- **Runtime**: Bun v1.4.3 (`arm64-darwin`)
- **CPU**: Apple M2 Pro
- **Duration**: 1000ms per TinyBench suite, automatic warmup in Mitata

Results vary by hardware, while relative rankings remain consistent.

## Architecture Highlights

### Template Engine (`@stacksjs/stx`)

- **Zero-allocation simple-path evaluation**: Plain identifiers and dotted property paths (`item.name`, `user.profile.title`) resolve directly against context without compiling functions or allocating key/value arrays
- **Hoisted loop invariants**: Loop bodies inspect directive/binding presence once per loop rather than per iteration
- **Single-pass pipeline guards**: Unused directive, script, and CSS passes are skipped without async microtask overhead

### HTML Sanitizer (`@stacksjs/sanitizer`)

- **Character-by-character scanning**: Avoids regex overhead for common cases
- **Allowlist-based filtering**: Only permits known-safe tags and attributes
- **Minimal allocations**: Optimized string building on Bun

## Related Resources

- [Performance Guide](/features/performance) — Performance optimization guide
- [Sanitizer Package](https://github.com/stacksjs/stx/tree/main/packages/sanitizer) — HTML sanitizer source
- [Benchmark Source Code](https://github.com/stacksjs/stx/tree/main/packages/benchmarks) — Benchmark scripts and full results
