export { default as FileUpload } from './FileUpload.stx'

export interface FileUploadProps {
  /** Form field name submitted in `multipart/form-data` (e.g. `photo`, `documents[]`). */
  name?: string
  /** Accepted MIME types or extensions (e.g. `image/*`, `.geojson,.kml`). */
  accept?: string
  /** Allow choosing or dropping multiple files. */
  multiple?: boolean
  required?: boolean
  disabled?: boolean
  /** Optional client-side maximum file size in bytes. */
  maxSize?: number
  label?: string
  activeLabel?: string
  hint?: string
  chooseLabel?: string
  removeLabel?: string
  sizeErrorLabel?: string
  describedBy?: string
  testId?: string
}
