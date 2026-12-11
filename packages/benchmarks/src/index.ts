/**
 * @stacksjs/benchmarks
 *
 * Performance benchmarks comparing @stacksjs/stx and @stacksjs/sanitizer
 * against popular competitors in the ecosystem.
 *
 * Usage:
 *   bun run bench              - Run all benchmarks
 *   bun run bench:templating   - Run templating engine benchmarks
 *   bun run bench:sanitizer    - Run HTML sanitization benchmarks
 *   bun run bench:regression   - Run regression threshold suite
 *   bun run bench:budgets      - Run CI performance budgets
 */

export {
  DEFAULT_THRESHOLDS,
  formatConsoleReport,
  formatMarkdownReport,
  runRegressionTests,
} from './regression'
export type {
  BenchmarkDefinition,
  BenchmarkResult,
  PerformanceThreshold,
  RegressionReport,
  RegressionResult,
  RegressionTestConfig,
} from './regression'
