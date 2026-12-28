'use client'

import { useCallback, useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { UseFormReturn } from 'react-hook-form'
import { type z } from 'zod'
import * as Tabs from '@radix-ui/react-tabs'

import { UpdateTreeNodeSchema } from '@/server/schemas'

import { useMobileDrag } from '@/hooks'

import { NodeInfoTabGeneral, NodeRelations, ModalBackdrop } from '@/components/tree/modal'
import { Form, TypographyH4 } from '@/ui'

import { checkKeyDown, cn } from '@/utils'

import { TreeNode, Union } from '@/types'

interface NodeInfoModalProps {
  readonly: boolean
  showModal: boolean
  node: TreeNode | null
  nodes: TreeNode[]
  unions: Union[]
  form: UseFormReturn<z.infer<typeof UpdateTreeNodeSchema>>
  onUpdate: (values: z.infer<typeof UpdateTreeNodeSchema>) => Promise<void>
  onClose: () => void
  onDelete: () => void
}

export function NodeInfoModal({
  readonly,
  showModal,
  node,
  nodes,
  unions,
  form,
  onUpdate,
  onClose,
  onDelete,
}: NodeInfoModalProps) {
  const t_common = useTranslations('common')
  const t_trees = useTranslations('trees')
  const t_toasts = useTranslations('toasts')
  const locale = useLocale()
  const isRtl = locale === 'ur'
  const contentDir = isRtl ? 'rtl' : 'ltr'

  const [formLoading, setFormLoading] = useState(false)
  const [editMode, setEditMode] = useState(false)
  const [currentTab, setCurrentTab] = useState<'general' | 'relations'>('general')
  const [displayNode, setDisplayNode] = useState<TreeNode | null>(null)

  const { modalHeight, isDragging, isMobile, handleDragStart } = useMobileDrag()

  /**
   * Handle form submission
   */
  const submit = form.handleSubmit(async (values) => {
    setFormLoading(true)
    await onUpdate(values)
    setFormLoading(false)
    setEditMode(false)
  })

  const handleClose = useCallback(() => {
    setEditMode(false)
    setFormLoading(false)
    onClose()
  }, [onClose])

  if (showModal && node && node !== displayNode) {
    setDisplayNode(node)
  }

  /**
   * Effect to disable background scrolling when modal is open
   */
  useEffect(() => {
    const html = document.documentElement
    const body = document.body

    if (showModal) {
      const originalHtmlOverflow = html.style.overflow
      const originalBodyOverflow = body.style.overflow

      html.style.overflow = 'hidden'
      body.style.overflow = 'hidden'

      return () => {
        html.style.overflow = originalHtmlOverflow
        body.style.overflow = originalBodyOverflow
      }
    }
  }, [showModal])

  // clear the cached node after the close animation finishes
  useEffect(() => {
    if (showModal) return
    const timeout = setTimeout(() => setDisplayNode(null), 500)
    return () => clearTimeout(timeout)
  }, [showModal])

  return (
    <>
      <ModalBackdrop show={showModal} onClick={handleClose} />
      <Tabs.Root
        value={currentTab}
        onValueChange={(value) => setCurrentTab(value as 'general' | 'relations')}
      >
        <div
          dir={contentDir}
          className={cn(
            'text-ocean-400 fixed inset-x-0 bottom-0 z-50 transition-transform duration-300 ease-out',
            'sm:top-0 sm:h-full sm:w-2/5',
            isRtl ? 'sm:right-0 sm:left-auto' : 'sm:right-auto sm:left-0',
            isDragging && 'transition-none',
            showModal
              ? 'translate-y-0 sm:translate-x-0 sm:translate-y-0'
              : cn(
                  'translate-y-full sm:translate-y-0',
                  isRtl ? 'sm:translate-x-full' : 'sm:-translate-x-full'
                ),
            !showModal && 'sm:delay-400'
          )}
          style={{
            height: isMobile ? `${modalHeight}vh` : '100vh',
            transform: showModal
              ? !isMobile
                ? ''
                : 'translateY(0)'
              : !isMobile
                ? ''
                : 'translateY(100%)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <Form {...form}>
            <form
              onSubmit={submit}
              onKeyDown={(e) => checkKeyDown(e)}
              className="flex h-full w-full flex-col"
            >
              <div
                className={cn(
                  'bg-ocean-50 border-ocean-200 flex h-full flex-col',
                  'shadow-center-sm overflow-hidden sm:flex sm:flex-row',
                  isMobile && 'border-t-8'
                )}
              >
                <div
                  className="flex shrink-0 cursor-row-resize justify-center pt-3 pb-2 select-none sm:hidden"
                  onMouseDown={handleDragStart}
                  onTouchStart={(e) => {
                    e.stopPropagation()
                    handleDragStart(e)
                  }}
                >
                  <div
                    className={cn(
                      'bg-ocean-100 h-1.5 w-12 rounded-full transition-colors',
                      isDragging ? 'bg-ocean-200' : 'hover:bg-ocean-200'
                    )}
                  />
                </div>
                <div
                  className={cn(
                    'styled-scrollbar flex w-full flex-1 flex-col',
                    'overflow-y-auto px-6 pt-2 pb-6 text-start'
                  )}
                  style={{ WebkitOverflowScrolling: 'touch', overscrollBehavior: 'contain' }}
                >
                  <div className="my-4 flex flex-col items-start gap-x-3 gap-y-2">
                    <div className="flex w-full items-center justify-between gap-3">
                      <TypographyH4>{displayNode?.fullName}</TypographyH4>
                      {!isMobile && (
                        <button
                          type="button"
                          onClick={handleClose}
                          aria-label={t_common('close')}
                          className="hover:bg-ocean-200/15 self-start rounded p-1 transition-colors duration-300"
                        >
                          <X size={24} />
                        </button>
                      )}
                    </div>
                    <p>{t_trees('node-info-description')} </p>
                  </div>
                  <Tabs.List className="border-ocean-200/50 mb-4 flex border-b-2 sm:hidden">
                    <Tabs.Trigger
                      value="general"
                      className="border-ocean-100 text-ocean-300 px-4 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:line-through disabled:opacity-50 data-[state=active]:border-b-2 data-[state=active]:font-bold"
                    >
                      {t_trees('node-general-info')}
                    </Tabs.Trigger>
                    <Tabs.Trigger
                      value="relations"
                      className="border-ocean-100 text-ocean-300 px-4 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 data-[state=active]:border-b-2 data-[state=active]:font-bold"
                    >
                      {t_trees('node-relations')}
                    </Tabs.Trigger>
                  </Tabs.List>
                  <Tabs.Content value="general">
                    <NodeInfoTabGeneral
                      readonly={readonly}
                      node={node}
                      nodes={nodes}
                      unions={unions}
                      form={form}
                      loading={formLoading}
                      editMode={editMode}
                      isMobile={isMobile}
                      onEditModeChange={setEditMode}
                      onDelete={onDelete}
                      t_common={t_common}
                      t_trees={t_trees}
                      t_toasts={t_toasts}
                    />
                  </Tabs.Content>
                  {isMobile && (
                    <Tabs.Content value="relations">
                      <NodeRelations
                        node={node}
                        nodes={nodes}
                        unions={unions}
                        isMobile={true}
                        t_trees={t_trees}
                      />
                    </Tabs.Content>
                  )}
                </div>
                {!isMobile && <div className={cn('bg-ocean-200 h-3/5 w-2 self-center')} />}
              </div>
            </form>
          </Form>
        </div>
      </Tabs.Root>
    </>
  )
}
