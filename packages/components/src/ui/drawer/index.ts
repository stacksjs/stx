export { default as Drawer } from './Drawer.stx'

export interface DrawerProps {
  /** Native sheet resting sizes; the website retains its existing layout. */
  sheetDetents?: Array<'fit' | 'medium' | 'large'>
  selectedDetent?: 'fit' | 'medium' | 'large'
  open?: boolean
  onClose?: () => void
  position?: 'right' | 'left' | 'top' | 'bottom'
  title?: string
  className?: string
}
