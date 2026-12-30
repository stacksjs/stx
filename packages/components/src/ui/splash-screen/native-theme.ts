/**
 * Native Craft class lists for `<SplashScreen>` across macOS AppKit, iOS, and
 * Android. Mirrors the macOS tone palette in `../settings/native-theme.ts`.
 */
import type { SplashTone } from './core'

export const SPLASH_NATIVE_TONES: Readonly<Record<SplashTone, string>> = {
  grey: 'bg-[#8e8e93] dark:bg-[#8e8e93]',
  blue: 'bg-[#007aff] dark:bg-[#0a84ff]',
  red: 'bg-[#ff3b30] dark:bg-[#ff453a]',
  orange: 'bg-[#ff9500] dark:bg-[#ff9f0a]',
  yellow: 'bg-[#ffcc00] dark:bg-[#ffd60a]',
  green: 'bg-[#34c759] dark:bg-[#30d158]',
  indigo: 'bg-[#5856d6] dark:bg-[#5e5ce6]',
  purple: 'bg-[#af52de] dark:bg-[#bf5af2]',
  pink: 'bg-[#ff2d55] dark:bg-[#ff375f]',
  ink: 'bg-[#1d1d1f] dark:bg-[#dcdce0]',
}

export function splashNativeGlyph(tone: SplashTone): string {
  return tone === 'ink' ? 'text-[#ffffff] dark:text-[#1d1d1f]' : 'text-[#ffffff]'
}

const INK = 'text-[#000000]/85 dark:text-[#ffffff]/88'
const INK_SECONDARY = 'text-[#000000]/54 dark:text-[#ffffff]/58'
const INK_SUBTLE = 'text-[#000000]/42 dark:text-[#ffffff]/42'

export const SPLASH_NATIVE = {
  overlay: 'absolute inset-0 z-50 items-center justify-center px-[32px] bg-[#ffffff] dark:bg-[#1e1e1e] duration-200 transition-opacity',
  stack: 'flex-col gap-[18px] items-center',
  mark: 'items-center justify-center h-[88px] w-[88px] rounded-[24px] duration-200',
  markImage: 'h-[88px] w-[88px] rounded-[24px]',
  markGlyph: 'h-[42px] w-[42px]',
  markMonogram: 'font-bold text-[36px]',
  wordmark: 'flex-col gap-[6px] items-center duration-200',
  titleRow: 'flex-row gap-[8px] items-center',
  title: `font-bold text-[30px] tracking-[-0.04em] ${INK}`,
  versionPill: 'items-center justify-center px-[8px] h-[20px] rounded-full bg-[#000000]/6 dark:bg-[#ffffff]/10',
  versionText: `font-semibold text-[11px] ${INK_SECONDARY}`,
  subtitle: `text-[14px] text-center ${INK_SECONDARY}`,
  caption: `mt-[10px] text-[11px] text-center ${INK_SUBTLE}`,
  extra: 'mt-[10px] flex-col items-center',
} as const
