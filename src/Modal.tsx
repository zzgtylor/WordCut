import { useRef, useLayoutEffect, useId, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { tr } from './i18n'
export function Modal({
  title,
  close,
  children,
  footer,
  className,
}: {
  title: string
  close: () => void
  children: ReactNode
  footer?: ReactNode
  className?: string
}) {
  const titleId = useId()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    const field = el.querySelector<HTMLInputElement>('.name-field')
    if (field) {
      field.focus()
      field.select()
    }
    // Close before React detaches the node so native focus restoration can run.
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="dialog-inside">
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button className="icon" onClick={close} aria-label={tr('关闭', 'Close')}>
            <X />
          </button>
        </div>
        {footer ? (
          <>
            <div className="dialog-body">{children}</div>
            <div className="dialog-footer">{footer}</div>
          </>
        ) : (
          children
        )}
      </div>
    </dialog>
  )
}
