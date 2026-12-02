import type { PropSchema, ValidationResult } from '../../utils/prop-validation'
import { createPropValidator, PropTypes } from '../../utils/prop-validation'

export { default as EmailInput } from './EmailInput.stx'
export { default as NumberInput } from './NumberInput.stx'
export { default as PasswordInput } from './PasswordInput.stx'
export { default as SearchInput } from './SearchInput.stx'
export { default as SecretField } from './SecretField.stx'
export { default as TextInput } from './TextInput.stx'

export interface BaseInputProps {
  value?: string
  onChange?: (value: string) => void
  placeholder?: string
  disabled?: boolean
  readonly?: boolean
  size?: 'sm' | 'md' | 'lg'
  error?: boolean
  label?: string
  helperText?: string
  required?: boolean
  className?: string
  inputClassName?: string
}

/** The Mac look, which TextInput, PasswordInput and NumberInput draw; `size` is not read under it. */
export interface MacFieldLookProps {
  /** `'mac'` draws the 24px Mac field (a stepper, for NumberInput) from the `--stx-mac-*` tokens. */
  variant?: 'mac'
}

/** The text-like input types `TextInput` renders; anything else is served as `text`. */
export type TextInputType = 'text' | 'date' | 'time' | 'datetime-local' | 'month' | 'week' | 'url' | 'tel' | 'color' | 'search' | 'email' | 'number' | 'password'

export interface TextInputProps extends BaseInputProps, MacFieldLookProps {
  type?: TextInputType
  leftIcon?: string
  rightIcon?: string
  clearable?: boolean
  maxLength?: number
  maxlength?: number
  minLength?: number
  minlength?: number
  showCount?: boolean
  /** date, time, datetime-local, month, week and number only. */
  min?: string | number
  /** date, time, datetime-local, month, week and number only. */
  max?: string | number
  /** date, time, datetime-local, month, week and number only; `'any'` allowed. */
  step?: string | number
  /** text, search, url, tel, email and password only. */
  pattern?: string
  /** The id of a `<datalist>`; every type but password. */
  list?: string
  /** The HTML `size` attribute (width in characters); `size` is sm / md / lg. */
  htmlSize?: number
  autofocus?: boolean
}

export interface EmailInputProps extends Omit<BaseInputProps, 'placeholder'> {
  placeholder?: string
}

export interface PasswordInputProps extends Omit<BaseInputProps, 'placeholder'>, MacFieldLookProps {
  placeholder?: string
  showStrength?: boolean
}

export interface NumberInputProps extends BaseInputProps, MacFieldLookProps {
  min?: number
  max?: number
  step?: number
  showControls?: boolean
}

export interface SearchInputProps extends Omit<BaseInputProps, 'placeholder'> {
  placeholder?: string
  onSearch?: (value: string) => void
  loading?: boolean
}

/**
 * Base input prop validation schema
 */
const baseInputPropSchema: PropSchema = {
  value: PropTypes.string,
  onChange: PropTypes.func,
  placeholder: PropTypes.string,
  disabled: PropTypes.boolean,
  readonly: PropTypes.boolean,
  size: PropTypes.oneOf(['sm', 'md', 'lg']),
  error: PropTypes.boolean,
  label: PropTypes.string,
  helperText: PropTypes.string,
  required: PropTypes.boolean,
  className: PropTypes.string,
  inputClassName: PropTypes.string,
}

/**
 * TextInput prop validation schema
 */
export const textInputPropSchema: PropSchema = {
  value: PropTypes.string,
  onChange: PropTypes.func,
  placeholder: PropTypes.string,
  disabled: PropTypes.boolean,
  readonly: PropTypes.boolean,
  size: PropTypes.oneOf(['sm', 'md', 'lg']),
  error: PropTypes.boolean,
  label: PropTypes.string,
  helperText: PropTypes.string,
  required: PropTypes.boolean,
  className: PropTypes.string,
  inputClassName: PropTypes.string,
  leftIcon: PropTypes.string,
  rightIcon: PropTypes.string,
  clearable: PropTypes.boolean,
  maxLength: PropTypes.number,
  showCount: PropTypes.boolean,
  type: PropTypes.oneOf(['text', 'date', 'time', 'datetime-local', 'month', 'week', 'url', 'tel', 'color', 'search', 'email', 'number', 'password']),
  pattern: PropTypes.string,
  list: PropTypes.string,
  minLength: PropTypes.number,
  htmlSize: PropTypes.number,
  autofocus: PropTypes.boolean,
}

/**
 * NumberInput prop validation schema
 */
export const numberInputPropSchema: PropSchema = {
  value: PropTypes.string,
  onChange: PropTypes.func,
  placeholder: PropTypes.string,
  disabled: PropTypes.boolean,
  readonly: PropTypes.boolean,
  size: PropTypes.oneOf(['sm', 'md', 'lg']),
  error: PropTypes.boolean,
  label: PropTypes.string,
  helperText: PropTypes.string,
  required: PropTypes.boolean,
  className: PropTypes.string,
  inputClassName: PropTypes.string,
  min: PropTypes.number,
  max: PropTypes.number,
  step: PropTypes.number,
  showControls: PropTypes.boolean,
}

/**
 * PasswordInput prop validation schema
 */
const passwordInputPropSchema: PropSchema = {
  value: PropTypes.string,
  onChange: PropTypes.func,
  placeholder: PropTypes.string,
  disabled: PropTypes.boolean,
  readonly: PropTypes.boolean,
  size: PropTypes.oneOf(['sm', 'md', 'lg']),
  error: PropTypes.boolean,
  label: PropTypes.string,
  helperText: PropTypes.string,
  required: PropTypes.boolean,
  className: PropTypes.string,
  inputClassName: PropTypes.string,
  showStrength: PropTypes.boolean,
}

/**
 * SearchInput prop validation schema
 */
const searchInputPropSchema: PropSchema = {
  value: PropTypes.string,
  onChange: PropTypes.func,
  placeholder: PropTypes.string,
  disabled: PropTypes.boolean,
  readonly: PropTypes.boolean,
  size: PropTypes.oneOf(['sm', 'md', 'lg']),
  error: PropTypes.boolean,
  label: PropTypes.string,
  helperText: PropTypes.string,
  required: PropTypes.boolean,
  className: PropTypes.string,
  inputClassName: PropTypes.string,
  onSearch: PropTypes.func,
  loading: PropTypes.boolean,
}

/**
 * Validate TextInput component props
 */
export const validateTextInputProps: (props: Record<string, unknown>) => ValidationResult = createPropValidator('TextInput', textInputPropSchema)

/**
 * Validate EmailInput component props
 */
export const validateEmailInputProps: (props: Record<string, unknown>) => ValidationResult = createPropValidator('EmailInput', baseInputPropSchema)

/**
 * Validate PasswordInput component props
 */
export const validatePasswordInputProps: (props: Record<string, unknown>) => ValidationResult = createPropValidator('PasswordInput', passwordInputPropSchema)

/**
 * Validate NumberInput component props
 */
export const validateNumberInputProps: (props: Record<string, unknown>) => ValidationResult = createPropValidator('NumberInput', numberInputPropSchema)

/**
 * Validate SearchInput component props
 */
export const validateSearchInputProps: (props: Record<string, unknown>) => ValidationResult = createPropValidator('SearchInput', searchInputPropSchema)

/**
 * A read-only secret such as an API key, masked to its ends (`mapshq_s…c21d`).
 * `value` never leaves the server while masked; reveal and copy fetch it
 * through `src` or `resolve`.
 */
export interface SecretFieldProps {
  /** The secret. Read on the server to draw the mask; not serialized into the page. */
  value: string
  /** Characters shown at the start. Default 8. */
  visiblePrefix?: number
  /** Characters shown at the end. Default 4. */
  visibleSuffix?: number
  /** Draw the reveal toggle. Default true; needs `src` or `resolve`. */
  revealable?: boolean
  /** Draw the copy button. Default true; needs `src` or `resolve` unless `once`. */
  copyable?: boolean
  label?: string
  /** Seconds before a revealed secret is masked again; 0 keeps it shown. Default 30. */
  revealTimeout?: number
  /** A URL answering the secret as text or `{ value }`, asked on reveal or copy. */
  src?: string
  /** A client function answering the secret, asked on reveal or copy. Bind it: `:resolve="fn"`. */
  resolve?: () => Promise<string | { value: string }> | string
  /** A newly created key: shown in full, once, with `warning`. */
  once?: boolean
  /** The `once` warning. Default "Copy this key now. It will not be shown again." */
  warning?: string
  id?: string
  className?: string
}
