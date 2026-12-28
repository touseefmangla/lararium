'use client'

import { useEffect, useState } from 'react'
import { ExternalLink, Link2, LoaderIcon } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { getLinkableTrees, linkTreeNode, searchLinkableNodes } from '@/server/actions'

import { useDebounce } from '@/hooks'

import { getTreeName } from '@/utils/tree-name'

import { Button, Input, SearchableSelect, TypographyH5 } from '@/ui'

import { TreeNode } from '@/types'

interface NodeLinkProps {
  node: TreeNode
  readonly: boolean
}

type LinkTree = { id: string; name: string; nameUr?: string | null; slug: string }
type LinkMember = { id: string; fullName: string; servingAs: string | null }

export function NodeLink({ node, readonly }: NodeLinkProps) {
  const t_trees = useTranslations('trees')
  const t_toasts = useTranslations('toasts')
  const t_errors = useTranslations('errors')
  const router = useRouter()
  const locale = useLocale()

  const [trees, setTrees] = useState<LinkTree[] | null>(null)
  const [treeId, setTreeId] = useState('')
  const [query, setQuery] = useState('')
  const [members, setMembers] = useState<LinkMember[]>([])
  const [loading, setLoading] = useState(false)
  const debouncedQuery = useDebounce(query, 300)

  const links = node.links ?? []
  const hasOwn = links.some((l) => l.own)
  // Target deleted or not accessible: nothing to show, but it can still be removed
  const unresolved = !hasOwn && !!node.linkedNodeId
  const editable = !readonly

  useEffect(() => {
    if (!editable) return
    let cancelled = false
    getLinkableTrees(node.treeId).then((res) => {
      if (!cancelled) setTrees(res.error ? [] : res.trees)
    })
    return () => {
      cancelled = true
    }
  }, [editable, node.treeId])

  useEffect(() => {
    if (!treeId) return
    let cancelled = false
    searchLinkableNodes(treeId, debouncedQuery).then((res) => {
      if (!cancelled) setMembers(res.error ? [] : res.nodes)
    })
    return () => {
      cancelled = true
    }
  }, [treeId, debouncedQuery])

  const submit = async (linkedNodeId: string | null) => {
    if (loading) return
    setLoading(true)
    try {
      const res = await linkTreeNode({ treeId: node.treeId, nodeId: node.id, linkedNodeId })
      if (res.error) {
        toast.error(t_errors(res.message || 'error'))
        return
      }
      toast.success(t_toasts(linkedNodeId ? 'node-linked' : 'node-unlinked'))
      setTreeId('')
      setQuery('')
      setMembers([])
      router.refresh()
    } finally {
      setLoading(false)
    }
  }

  if (readonly && links.length === 0) return null

  const unlinkButton = (
    <Button type="button" variant="ghost" disabled={loading} onClick={() => submit(null)}>
      <span className="text-sm font-bold">{t_trees('node-link-remove')}</span>
    </Button>
  )

  return (
    <div className="border-ocean-200/50 shadow-center-sm bg-pale-ocean mb-5 rounded-xl border-2 px-3 py-3 text-start">
      <TypographyH5>{t_trees('node-link-title')}</TypographyH5>
      {links.map((link) => (
        <div key={link.nodeId} className="mt-2 flex items-center justify-between gap-2">
          <a
            href={`/trees/view/${link.treeSlug}?focus=${link.nodeId}`}
            className="text-ocean-400 flex min-w-0 items-center gap-2 text-sm font-medium hover:underline"
          >
            <ExternalLink size={14} className="shrink-0" />
            <span dir="auto" className="truncate">
              {getTreeName({ name: link.treeName, nameUr: link.treeNameUr }, locale)}
            </span>
          </a>
          {editable && link.own && unlinkButton}
        </div>
      ))}
      {editable && !hasOwn && (
        <div className="mt-2 space-y-2">
          {unresolved && (
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs opacity-75">{t_trees('node-link-unavailable')}</p>
              {unlinkButton}
            </div>
          )}
          <p className="text-xs opacity-75">{t_trees('node-link-description')}</p>
          {trees && trees.length === 0 ? (
            <p className="text-xs opacity-75">{t_trees('node-link-no-trees')}</p>
          ) : (
            <SearchableSelect
              options={(trees ?? []).map((t) => ({ value: t.id, label: getTreeName(t, locale) }))}
              value={treeId}
              onValueChange={(v) => {
                setTreeId(v)
                setQuery('')
                setMembers([])
              }}
              placeholder={t_trees('node-link-tree-placeholder')}
              searchPlaceholder={t_trees('node-link-tree-search')}
              disabled={loading || !trees}
              className="w-full"
            />
          )}
          {treeId && (
            <>
              <Input
                value={query}
                autoComplete="off"
                placeholder={t_trees('node-link-member-search')}
                onChange={(e) => setQuery(e.target.value)}
                disabled={loading}
              />
              <ul className="max-h-40 overflow-y-auto">
                {members.length === 0 && (
                  <li className="py-2 text-xs opacity-75">{t_trees('node-link-no-results')}</li>
                )}
                {members.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => submit(m.id)}
                      className="hover:bg-ocean-50 flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm"
                    >
                      {loading ? (
                        <LoaderIcon size={14} className="animate-spin" />
                      ) : (
                        <Link2 size={14} className="shrink-0" />
                      )}
                      <span dir="auto" className="truncate">
                        {m.fullName}
                        {m.servingAs ? ` (${m.servingAs})` : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  )
}
