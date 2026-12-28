'use client'

import { useState } from 'react'
import { LoaderIcon, UserPlus } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { createTreeNode, createUnion, deleteTreeNode } from '@/server/actions'

import { Button, Input } from '@/ui'

import { MAX_MARRIAGES } from '@/utils'

import { TreeNode, Union } from '@/types'

interface NodeAddSpouseProps {
  node: TreeNode
  unions: Union[]
}

export function NodeAddSpouse({ node, unions }: NodeAddSpouseProps) {
  const t_common = useTranslations('common')
  const t_trees = useTranslations('trees')
  const t_toasts = useTranslations('toasts')
  const t_errors = useTranslations('errors')
  const router = useRouter()

  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [loading, setLoading] = useState(false)

  const close = () => {
    setOpen(false)
    setName('')
  }

  const submit = async () => {
    const fullName = name.trim()
    if (!fullName || loading) return
    setLoading(true)
    try {
      const spouse = await createTreeNode({ treeId: node.treeId, fullName })
      if (spouse.error || !spouse.nodeId) {
        toast.error(t_errors(spouse.message || 'error'))
        return
      }
      const union = await createUnion({
        treeId: node.treeId,
        spouseAId: node.id,
        spouseBId: spouse.nodeId,
      })
      if (union.error) {
        // don't leave the new member behind without the marriage
        await deleteTreeNode(spouse.nodeId, node.treeId)
        toast.error(t_errors(union.message || 'error'))
        return
      }
      toast.success(t_toasts('node-created'))
      close()
      router.refresh()
    } finally {
      setLoading(false)
    }
  }

  // single-parent unions are not marriages, as on the server
  const marriages = unions.filter(
    (u) => u.spouseBId && (u.spouseAId === node.id || u.spouseBId === node.id)
  ).length
  if (marriages >= MAX_MARRIAGES) return null

  if (!open)
    return (
      <Button type="button" variant="ghost" onClick={() => setOpen(true)} className="mb-5">
        <UserPlus size={16} className="me-2" />
        <span className="text-sm font-bold">{t_trees('node-spouse-add')}</span>
      </Button>
    )

  return (
    <div className="border-ocean-200/50 shadow-center-sm bg-pale-ocean mb-5 rounded-xl border-2 px-3 py-3 text-start">
      <p className="mb-2 text-sm font-bold">{t_trees('node-spouse-add-title')}</p>
      <p className="mb-2 text-xs opacity-75">
        {t_trees('node-spouse-add-description', { name: node.fullName })}
      </p>
      <Input
        value={name}
        autoComplete="off"
        placeholder={t_trees('node-spouse-name')}
        disabled={loading}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            void submit()
          }
        }}
      />
      <div className="mt-3 flex gap-2">
        <Button type="button" variant="ghost" onClick={close} disabled={loading}>
          <span className="text-sm font-bold">{t_common('cancel')}</span>
        </Button>
        <Button type="button" onClick={submit} disabled={loading || !name.trim()}>
          <div className="flex items-center space-x-3">
            {loading && <LoaderIcon size={16} className="animate-spin" />}
            <span className="text-sm font-bold">
              {loading ? t_common('creating') : t_common('create')}
            </span>
          </div>
        </Button>
      </div>
    </div>
  )
}
