export { default as Combobox } from './Combobox.stx'
export { default as ComboboxButton } from './ComboboxButton.stx'
export { default as ComboboxInput } from './ComboboxInput.stx'
export { default as ComboboxOption } from './ComboboxOption.stx'
export { default as ComboboxOptions } from './ComboboxOptions.stx'

/** A remote suggestion: a string, or an object whose `label` is shown and whose `value` (or the object itself) is selected. */
export type ComboboxSourceOption = string | { label?: string, value?: any, description?: string, disabled?: boolean, [key: string]: any }

export type ComboboxSource = (query: string, context: { signal: AbortSignal }) => Promise<ComboboxSourceOption[] | null | undefined> | ComboboxSourceOption[] | null | undefined

export interface ComboboxProps {
  value?: any
  onChange?: (value: any) => void
  className?: string
  as?: string
  /** Fetch suggestions as the user types. Bind a client function: `:source="search"`. */
  source?: ComboboxSource
  /** Quiet time after the last keystroke before `source` is asked, in ms. Default 150. */
  debounce?: number
  /** Fewest characters (trimmed) that ask `source`. Default 1. */
  minLength?: number
  /** Keep at most this many suggestions. Default: all. */
  limit?: number
}

export interface ComboboxInputProps {
  displayValue?: any
  onChange?: (value: string) => void
  className?: string
  placeholder?: string
  disabled?: boolean
  /** The field's accessible name, as `aria-label`. */
  label?: string
  /** The id of visible text that names the field. Preferred over `label` when there is some. */
  'aria-labelledby'?: string
}

export interface ComboboxButtonProps {
  className?: string
  as?: string
}

export interface ComboboxOptionsProps {
  className?: string
  as?: string
  static?: boolean
}

export interface ComboboxOptionProps {
  value: any
  disabled?: boolean
  className?: string
  as?: string
  currentValue?: any
  onChange?: (value: any) => void
}
