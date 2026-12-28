'use client'

import { JSX } from 'react'
import { useTranslations } from 'next-intl'

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  Button,
} from '@/ui'

import { getUnionChildIds } from '@/utils/child-of-union'

import { TreeEdge, TreeNode, Union } from '@/types'

export interface EdgeDeleteOptions {
  deleteChildren?: boolean
}

interface EdgeDeleteModalProps {
  open: boolean
  edgeId: string | null
  edges: TreeEdge[]
  unions: Union[]
  nodes: TreeNode[]
  loading: boolean
  onConfirm: (edgeId: string, opts: EdgeDeleteOptions) => void
  onCancel: () => void
}

export function EdgeDeleteModal({
  open,
  edgeId,
  edges,
  unions,
  nodes,
  loading,
  onConfirm,
  onCancel,
}: EdgeDeleteModalProps): JSX.Element {
  const t_common = useTranslations('common')
  const t_toasts = useTranslations('toasts')

  if (!edgeId) {
    return (
      <Dialog open={open} onOpenChange={onCancel}>
        <DialogContent className="text-ocean-400" />
      </Dialog>
    )
  }

  const isCoupleLeg = edgeId.startsWith('ue:')
  const parts = edgeId.split(':')
  const dbEdge = edges.find((e) => e.id === edgeId)

  const isUnion =
    (isCoupleLeg && (parts[2] === 'a' || parts[2] === 'b' || parts[2] === 's')) ||
    dbEdge?.type === 'SPOUSE'
  const isChildLink =
    (isCoupleLeg && parts[2] === 'c') || dbEdge?.type === 'PARENT' || dbEdge?.type === 'CHILD'

  const unionId = isCoupleLeg
    ? parts[1]
    : isUnion && dbEdge
      ? unions.find(
          (u) =>
            (u.spouseAId === dbEdge.fromNodeId && u.spouseBId === dbEdge.toNodeId) ||
            (u.spouseAId === dbEdge.toNodeId && u.spouseBId === dbEdge.fromNodeId)
        )?.id
      : undefined

  const childrenCount = isChildLink
    ? 1
    : unionId
      ? getUnionChildIds(unionId, nodes, edges, unions).length
      : 0
  const hasChoice = childrenCount > 0 && (isUnion || isChildLink)

  return (
    <Dialog open={open} onOpenChange={onCancel}>
      <DialogContent className="text-ocean-400">
        <DialogHeader>
          <DialogTitle>
            {isUnion ? t_toasts('union-delete-title') : t_toasts('child-detach-title')}
          </DialogTitle>
          <DialogDescription className="my-2">
            {isUnion ? t_toasts('union-delete-description') : t_toasts('child-detach-description')}
          </DialogDescription>
          {isUnion && hasChoice && (
            <DialogDescription className="my-2">
              {t_toasts('union-delete-children-choice', { count: childrenCount })}
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel} disabled={loading}>
            {t_common('cancel')}
          </Button>
          {hasChoice ? (
            <>
              <Button
                variant="ghost"
                className="font-bold"
                onClick={() => onConfirm(edgeId, { deleteChildren: true })}
                disabled={loading}
              >
                {isChildLink
                  ? t_toasts('child-delete-too')
                  : t_toasts('union-delete-with-children')}
              </Button>
              <Button
                variant="default"
                className="font-bold"
                onClick={() => onConfirm(edgeId, { deleteChildren: false })}
                disabled={loading}
              >
                {loading
                  ? t_common('deleting')
                  : isChildLink
                    ? t_toasts('child-detach-title')
                    : t_toasts('union-delete-detach-children')}
              </Button>
            </>
          ) : (
            <Button
              variant="default"
              className="font-bold"
              onClick={() => onConfirm(edgeId, {})}
              disabled={loading}
            >
              {loading ? t_common('deleting') : t_common('confirm')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
