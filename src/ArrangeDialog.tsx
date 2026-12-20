import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { ArrowUp, ArrowDown, GripVertical, LockKeyhole } from 'lucide-react'
import { Modal } from './Modal'
import { ErrorNote, message } from './Dialogs'
import { tr } from './i18n'
import { fmt, paragraphs, needsSpace, type Arrangement } from './edl'
import { hasProtectedPause, reorderParagraphs } from './sequence'

type Drag = {
  pointer: number
  id: number
  node: HTMLLIElement
  from: number
  start: number
  y: number
  scroll: number
  next: number
  frame: number
  update?: (now: number) => void
}
export function ArrangeDialog({
  doc,
  apply,
  close,
}: {
  doc: Arrangement
  apply: (d: Arrangement) => void
  close: () => void
}) {
  const tailLocked = useMemo(() => hasProtectedPause(doc), [doc])
  const rows = useMemo(
    () =>
      paragraphs(doc.tokens).map((row, id) => {
        const part = doc.tokens.slice(row.first, row.last + 1)
        let text = ''
        for (const t of part) {
          if (t.deleted || t.kind !== 'word') continue
          text += (needsSpace(text, t.text, t.spaceBefore) ? ' ' : '') + t.text
          if (text.length > 145) break
        }
        return {
          id,
          speaker: row.speaker,
          time: fmt(row.start, true),
          text: text || tr('保留的停顿或已删除的段落', 'Gap or removed paragraph'),
          locked: tailLocked || part.some((t) => t.protected),
        }
      }),
    [doc.tokens, tailLocked],
  )
  const [order, setOrder] = useState(() => rows.map((r) => r.id))
  const [error, setError] = useState('')
  const [announcement, announce] = useState('')
  const list = useRef<HTMLOListElement>(null)
  const drag = useRef<Drag | null>(null)
  const motion = useRef<{ id: number; rects: Map<string, number> } | null>(null)
  const marker = useRef<HTMLDivElement>(null)
  const nodes = () => Array.from(list.current!.children) as HTMLLIElement[]
  function move(from: number, to: number) {
    if (from === to || to < 0 || to >= order.length) return
    const next = order.slice()
    const [id] = next.splice(from, 1)
    if (
      rows[id].locked ||
      order.slice(Math.min(from, to), Math.max(from, to) + 1).some((idx) => rows[idx].locked)
    ) {
      setError(
        tr(
          '重叠发言或未转写的段落已锁定。请在锁定段落的同一侧移动。',
          'Move within this section. Locked speech cannot be moved or crossed.',
        ),
      )
      return
    }
    next.splice(to, 0, id)
    setError('')
    motion.current = {
      id,
      rects: new Map(nodes().map((n) => [n.dataset.item!, n.getBoundingClientRect().top])),
    }
    setOrder(next)
    announce(
      tr(
        '原第 ' + (id + 1) + ' 段已移至第 ' + (to + 1) + ' 位',
        'Paragraph ' + (id + 1) + ' moved to position ' + (to + 1),
      ),
    )
  }
  useLayoutEffect(() => {
    const prior = motion.current
    if (!prior) return
    motion.current = null
    const items = nodes(),
      item = items.find((n) => n.dataset.item === String(prior.id))!
    item.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    item.querySelector('button')?.focus({ preventScroll: true })
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const n of items) {
        const shift = prior.rects.get(n.dataset.item!)! - n.getBoundingClientRect().top
        if (shift)
          n.animate([{ translate: '0 ' + shift + 'px' }, { translate: '0 0' }], {
            duration: 180,
            easing: 'ease-out',
          })
      }
    }
  }, [order])
  function end(commit: boolean) {
    const d = drag.current
    if (!d) return
    drag.current = null
    cancelAnimationFrame(d.frame)
    d.node.removeAttribute('data-moving')
    d.node.style.removeProperty('translate')
    marker.current!.hidden = true
    if (commit) move(d.from, d.next)
    else {
      d.node.scrollIntoView({ block: 'nearest' })
      announce(tr('已取消移动', 'Move cancelled'))
    }
  }
  useLayoutEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drag.current) {
        e.preventDefault()
        e.stopPropagation()
        end(false)
      }
    }
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('keydown', escape, true)
      if (drag.current) cancelAnimationFrame(drag.current.frame)
    }
  }, [])
  function start(e: PointerEvent<HTMLButtonElement>, from: number) {
    if (!e.isPrimary || e.button !== 0 || drag.current) return
    const host = list.current!
    const node = e.currentTarget.closest('li')!
    const d: Drag = {
      node,
      from,
      id: order[from],
      pointer: e.pointerId,
      start: e.clientY,
      y: e.clientY,
      scroll: host.scrollTop,
      next: from,
      frame: 0,
    }
    drag.current = d
    e.currentTarget.setPointerCapture(e.pointerId)
    node.dataset.moving = 'true'
    let stamp = performance.now()
    function frame(now: number) {
      if (drag.current !== d) return
      const rect = host.getBoundingClientRect()
      const y = Math.min(rect.bottom, Math.max(rect.top, d.y))
      const edge = Math.min(55, rect.height / 3)
      const speed = Math.min(
        1,
        Math.max(-1, (Math.max(0, d.y - rect.bottom + edge) - Math.max(0, rect.top + edge - d.y)) / edge),
      )
      host.scrollTop += speed * Math.min(50, now - stamp) * 0.64
      stamp = now
      const local = y - rect.top + host.scrollTop - host.clientTop
      const items = nodes()
      let at = items.findIndex((n) => local < n.offsetTop + n.offsetHeight / 2)
      if (at < 0) at = items.length
      d.next = at > from ? at - 1 : at
      const line = marker.current!
      line.hidden = d.next === from
      if (!line.hidden) {
        const gap = items[at]?.offsetTop ?? items.at(-1)!.offsetTop + items.at(-1)!.offsetHeight + 8
        line.style.top = Math.min(rect.height - 3, Math.max(2, gap - 4 - host.scrollTop)) + 'px'
      }
      node.style.translate = '0 ' + (y - d.start + host.scrollTop - d.scroll) + 'px'
    }
    const tick = (now: number) => {
      frame(now)
      if (drag.current === d) d.frame = requestAnimationFrame(tick)
    }
    d.update = frame
    d.frame = requestAnimationFrame(tick)
  }
  return (
    <Modal title={tr('重排段落', 'Arrange paragraphs')} close={close} className="arrange-dialog">
      <p className="studio-hint">
        {tailLocked
          ? tr(
              '请先完成受保护尾段的转写，再重排段落。',
              'Finish transcribing the protected tail before rearranging paragraphs.',
            )
          : tr(
              '拖动手柄或使用上下箭头。应用后，音频、画面和字幕会一起移动。',
              'Drag a handle or use the arrows. Audio, video and captions move together.',
            )}
      </p>
      <div className="arrange-wrap">
        <ol className="arrange-list" ref={list}>
          {order.map((id, i) => {
            const row = rows[id]
            return (
              <li key={id} data-item={id}>
                <button
                  className="drag-handle"
                  disabled={row.locked}
                  aria-label={tr('拖动第 ' + (i + 1) + ' 段', 'Reorder paragraph ' + (i + 1))}
                  title={tr('拖动或按 Alt + ↑ / ↓', 'Drag or press Alt + ↑ / ↓')}
                  onPointerDown={(e) => start(e, i)}
                  onPointerMove={(e) => {
                    if (drag.current?.pointer === e.pointerId) drag.current.y = e.clientY
                  }}
                  onPointerUp={(e) => {
                    const d = drag.current
                    if (d?.pointer === e.pointerId) {
                      // The last pointer event can precede the first animation frame.
                      d.y = e.clientY
                      d.update?.(performance.now())
                      end(true)
                    }
                  }}
                  onPointerCancel={(e) => {
                    if (drag.current?.pointer === e.pointerId) end(false)
                  }}
                  onLostPointerCapture={(e) => {
                    if (drag.current?.pointer === e.pointerId) end(false)
                  }}
                  onKeyDown={(e) => {
                    if (e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                      e.preventDefault()
                      move(i, i + (e.key === 'ArrowUp' ? -1 : 1))
                    }
                  }}
                >
                  {row.locked ? <LockKeyhole size={17} /> : <GripVertical size={19} />}
                </button>
                <div>
                  <small>
                    {i + 1} · {row.speaker} · {row.time}
                  </small>
                  <p>{row.text}</p>
                </div>
                <button
                  className="icon"
                  disabled={!i || row.locked}
                  aria-label={tr('上移第 ' + (i + 1) + ' 段', 'Move paragraph ' + (i + 1) + ' up')}
                  onClick={() => move(i, i - 1)}
                >
                  <ArrowUp size={16} />
                </button>
                <button
                  className="icon"
                  disabled={i === order.length - 1 || row.locked}
                  aria-label={tr('下移第 ' + (i + 1) + ' 段', 'Move paragraph ' + (i + 1) + ' down')}
                  onClick={() => move(i, i + 1)}
                >
                  <ArrowDown size={16} />
                </button>
              </li>
            )
          })}
        </ol>
        <div ref={marker} hidden className="insert-mark" />
      </div>
      <div role="status" className="visually-hidden">
        {announcement}
      </div>
      <ErrorNote error={error} />
      <div className="actions">
        <button className="btn" onClick={close}>
          {tr('取消', 'Cancel')}
        </button>
        <button
          className="btn primary"
          disabled={order.every((n, i) => n === i)}
          onClick={() => {
            try {
              apply(reorderParagraphs(doc, order))
            } catch (e) {
              setError(message(e))
            }
          }}
        >
          {tr('应用顺序', 'Apply order')}
        </button>
      </div>
    </Modal>
  )
}
