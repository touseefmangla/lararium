import { EdgeLabelRenderer, EdgeProps } from 'reactflow'
import { Plus } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'

import { useEdgeMenu } from './edge-menu-context'
import { cn } from '@/utils'

/** Spouses share one card, so a marriage is a label between them and a menu button. */
export function SpouseEdge({ id, sourceX, sourceY, data }: EdgeProps) {
  const openEdgeMenu = useEdgeMenu()
  const t_trees = useTranslations('trees')
  const isUrdu = useLocale() === 'ur'

  const name: string | undefined = data?.spouseName
  const label = data?.divorced
    ? name
      ? t_trees('node-former-spouse-of-name', { name })
      : t_trees('node-former-spouse-of')
    : name
      ? t_trees('node-spouse-of-name', { name })
      : t_trees('node-spouse-of')

  const buttonX = sourceX + (data?.buttonDx ?? 0)
  // handles sit halfway down the cell; this is just past its bottom edge
  const buttonY = sourceY + 44

  return (
    <EdgeLabelRenderer>
      <span
        dir={isUrdu ? 'rtl' : 'ltr'}
        className={cn(
          'text-ocean-300 pointer-events-none absolute line-clamp-3 w-16 text-center text-[11px] font-medium',
          isUrdu ? 'leading-[1.8]' : 'leading-[1.2]'
        )}
        style={{
          transform: `translate(-50%, -50%) translate(${sourceX + (data?.labelDx ?? 0)}px, ${sourceY}px)`,
          zIndex: 1000,
        }}
      >
        {label}
      </span>
      {openEdgeMenu && (
        <div
          className="absolute"
          style={{
            transform: `translate(-50%, -50%) translate(${buttonX}px, ${buttonY}px)`,
            pointerEvents: 'auto',
            zIndex: 1000,
            willChange: 'transform',
          }}
        >
          <button
            type="button"
            data-edge-menu-trigger="true"
            onClick={(e) => {
              e.stopPropagation()
              e.preventDefault()
              openEdgeMenu(id, e.clientX, e.clientY)
            }}
            onContextMenu={(e) => {
              e.stopPropagation()
              e.preventDefault()
              openEdgeMenu(id, e.clientX, e.clientY)
            }}
            aria-label="Open marriage menu"
            className={cn(
              'flex cursor-pointer items-center justify-center',
              'h-5 w-5 rounded-full',
              'text-ocean-300 border-ocean-200/60 bg-pale-ocean shadow-center-sm border-2',
              'transition-[transform,scale] duration-200 hover:scale-110'
            )}
          >
            <Plus size={14} strokeWidth={2.5} />
          </button>
        </div>
      )}
    </EdgeLabelRenderer>
  )
}
