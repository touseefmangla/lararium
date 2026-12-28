'use client'

import { useCallback, useEffect, useState } from 'react'

export type CanvasTool = 'select' | 'pan'

const isTypingTarget = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT'
  )
}

/**
 * Canvas interaction mode: Select (box select, drag nodes) or Pan (hand tool),
 * plus an Edit toggle that gates connecting and the edge menu. Keyboard: V / H / E.
 * Touch devices always pan, since a one-finger drag has to move the canvas.
 */
export function useCanvasMode(readonly: boolean) {
  const [tool, setTool] = useState<CanvasTool>('pan')
  const [edit, setEdit] = useState(true)
  const [isTouch, setIsTouch] = useState(false)

  useEffect(() => {
    const query = window.matchMedia('(pointer: coarse)')
    const update = () => setIsTouch(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  const toggleEdit = useCallback(() => setEdit((e) => !e), [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || isTypingTarget(e.target)) return
      const key = e.key.toLowerCase()
      if (key === 'v') setTool('select')
      else if (key === 'h') setTool('pan')
      else if (key === 'e' && !readonly) setEdit((v) => !v)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [readonly])

  return {
    tool: isTouch ? 'pan' : tool,
    setTool,
    isTouch,
    editEnabled: !readonly && edit,
    toggleEdit,
  }
}
