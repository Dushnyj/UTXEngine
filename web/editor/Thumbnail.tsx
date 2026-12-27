import { useEffect, useRef, useState, type RefObject } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { Edits } from '../transfer/edits.ts'
import type { Drawing } from '../transfer/protocol.ts'
import { describe, type Texture } from '../workspace.ts'
import type { Template } from '../../src/graphics/index.ts'

interface Props {
  row: Texture; edits: Edits; template: Template; spec: (row: Texture, template: Template) => Drawing
  queue: RefObject<Promise<void>>
}

// Only visible rows render. Yield to edits and scrolling, then keep at most
// one background thumbnail in the worker queue behind the main canvas.
export function Thumbnail({ row, edits, template, spec, queue }: Props) {
  const box = useRef<HTMLSpanElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    let obsolete = false, timer = 0
    const render = async () => {
      if (obsolete) return
      try {
        const { pixels } = await edits.canvas(row, spec(row, template), 'encoded', true)
        const el = canvas.current
        if (obsolete || !el) return
        const { width, height, rgba } = pixels
        el.width = width
        el.height = height
        el.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
        el.dataset.state = 'ready'
        setProblem('')
      } catch (e) {
        if (!obsolete) setProblem(describe(e))
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer)
      if (entry?.isIntersecting) timer = window.setTimeout(() => {
        observer.disconnect()
        queue.current = queue.current.then(render)
      }, 350)
    })
    observer.observe(box.current!)
    return () => { obsolete = true; clearTimeout(timer); observer.disconnect() }
  }, [row, edits, template, spec, queue])
  return <span className="art-mini" title={problem || 'После кодирования UTX'} ref={box}>
    <canvas ref={canvas} hidden={!!problem} aria-hidden="true"/>
    {problem && <AlertTriangle className="warning"/>}
  </span>
}
