# STX Framework Benchmark Results

Performance comparison of STX framework components (`@stacksjs/stx`, `@stacksjs/sanitizer`) against popular ecosystem alternatives, plus the STX regression benchmark suite.

**Runtime:** Bun v1.4.3
**Platform:** darwin arm64 (Apple M2 Pro)
**Date:** December 2026

---

## Executive Summary

### HTML Sanitization (`@stacksjs/sanitizer`)
- **Fastest in every category** (TinyBench v6)
- **1.84x–2.03x faster** than `xss`
- **2.50x–2.78x faster** than `sanitize-html`
- **26.6x–34.6x faster** than `DOMPurify`

### STX Regression Suite (`@stacksjs/stx`)
- **5/5 benchmarks passing** above all throughput thresholds
- Expression interpolation: **36,374 ops/sec** (`0.027ms` avg)
- Conditional rendering: **24,163 ops/sec** (`0.041ms` avg)
- Simple template: **18,552 ops/sec** (`0.054ms` avg)
- Complex template: **3,632 ops/sec** (`0.275ms` avg)
- 100-item `@foreach` loop: **3,098 ops/sec** (`0.323ms` avg)

### Template Engine Comparison
- Pre-compiled string engines (**Pug**, **Handlebars**, **Nunjucks**, **EJS**) run minimal string-interpolation loops, whereas **`@stacksjs/stx`** runs a full SFC/directive/security/reactivity pipeline (`processDirectives`) per render.

### JS Framework Benchmark
- **STX**: `0.57ms` geometric mean (`44.1%` faster than VanillaJS, faster in 8 of 9 operations; see `js-framework-benchmark/OPTIMIZATION_HISTORY.md`).

---

## Detailed Results

### 1. STX Regression Benchmark Suite

**Command:** `bun run bench:regression`

| Benchmark | Avg Time | Throughput | Threshold | Status |
|-----------|----------|------------|-----------|--------|
| `stx-expression-only` | `0.027 ms` | **36,374 ops/sec** | ≥ 30,000 ops/sec | Pass |
| `stx-conditional-rendering` | `0.041 ms` | **24,163 ops/sec** | ≥ 10,000 ops/sec | Pass |
| `stx-simple-template` | `0.054 ms` | **18,552 ops/sec** | ≥ 5,000 ops/sec | Pass |
| `stx-complex-template` | `0.275 ms` | **3,632 ops/sec** | ≥ 1,000 ops/sec | Pass |
| `stx-loop-rendering` (100 items) | `0.323 ms` | **3,098 ops/sec** | ≥ 1,000 ops/sec | Pass |

---

### 2. Template Engine Comparison

**Command:** `bun run bench:templating` (Mitata)

#### Simple Template Rendering

| Engine | Avg Time/Iteration | p75 | Notes |
|--------|--------------------|-----|-------|
| **Pug** | `106.00 ns` | `99.77 ns` | Pre-compiled function |
| Nunjucks | `354.03 ns` | `333.00 ns` | Pre-compiled template |
| Handlebars | `550.29 ns` | `541.00 ns` | Pre-compiled function |
| EJS | `1.30 µs` | `1.21 µs` | Pre-compiled function |
| Liquid | `6.30 µs` | `6.13 µs` | Parsed AST |
| **@stacksjs/stx** | `58.09 µs` | `53.29 µs` | Full directive & security pipeline |

#### Complex Template Rendering (loops, conditionals, nested data)

| Engine | Avg Time/Iteration | p75 | Notes |
|--------|--------------------|-----|-------|
| **Handlebars** | `3.99 µs` | `3.50 µs` | Pre-compiled function |
| EJS | `8.48 µs` | `8.56 µs` | Pre-compiled function |
| **@stacksjs/stx** | `407.25 µs` | `388.42 µs` | Full directive & security pipeline |

**Notes:**
- Laravel Blade benchmarks are skipped automatically when PHP CLI is unavailable.
- `@stacksjs/stx` evaluates Blade-style directives, context-aware HTML escaping, security checks, and reactive/component hooks on every `processDirectives` call. For production serving, STX's built-in caching and streaming amortize render cost across requests.

---

### 3. HTML Sanitization (`@stacksjs/sanitizer`)

**Command:** `bun run bench:sanitizer` (TinyBench v6, 1000ms per suite)

#### Safe HTML (no XSS)

| Library | Throughput | Avg Latency | Relative Error | Relative Speed |
|---------|------------|-------------|----------------|----------------|
| **@stacksjs/sanitizer** | **201,166 ops/sec** | `5.86 µs` | ±1.35% | **Baseline (fastest)** |
| `xss` | 109,272 ops/sec | `10.37 µs` | ±1.57% | 1.84x slower |
| `sanitize-html` | 72,463 ops/sec | `15.57 µs` | ±1.72% | 2.78x slower |
| `DOMPurify` | 7,084 ops/sec | `156.84 µs` | ±2.12% | 28.4x slower |

#### Dangerous HTML (with XSS attempts)

| Library | Throughput | Avg Latency | Relative Error | Relative Speed |
|---------|------------|-------------|----------------|----------------|
| **@stacksjs/sanitizer** | **163,426 ops/sec** | `7.83 µs` | ±1.88% | **Baseline (fastest)** |
| `xss` | 80,649 ops/sec | `14.35 µs` | ±1.78% | 2.03x slower |
| `sanitize-html` | 65,375 ops/sec | `18.20 µs` | ±2.22% | 2.50x slower |
| `DOMPurify` | 4,726 ops/sec | `279.37 µs` | ±4.68% | 34.6x slower |

#### Large HTML (100 articles, ~15 KB)

| Library | Throughput | Avg Latency | Relative Error | Relative Speed |
|---------|------------|-------------|----------------|----------------|
| **@stacksjs/sanitizer** | **2,077 ops/sec** | `510.20 µs` | ±1.56% | **Baseline (fastest)** |
| `xss` | 1,042 ops/sec | `1.002 ms` | ±1.94% | 1.99x slower |
| `sanitize-html` | 804 ops/sec | `1.286 ms` | ±1.88% | 2.58x slower |
| `DOMPurify` | 78 ops/sec | `12.988 ms` | ±2.27% | 26.6x slower |

---

## Benchmark Methodology

- **Tools**:
  - Mitata (template engine benchmarks)
  - TinyBench v6 (HTML sanitization benchmarks)
  - Built-in regression harness (`src/regression.ts`)
- **Runtime**: Bun v1.4.3 (`arm64-darwin`)
- **CPU**: Apple M2 Pro
- **Duration**: 1000ms per TinyBench benchmark, automatic warmup for Mitata

## Running the Benchmarks

```bash
cd packages/benchmarks

# Run all benchmarks (templating + sanitizer)
bun run bench

# Individual suites
bun run bench:templating    # Template engine comparison (Mitata)
bun run bench:sanitizer     # HTML sanitization (TinyBench)
bun run bench:regression    # STX regression thresholds
bun run bench:js-framework  # JS framework benchmark
```
