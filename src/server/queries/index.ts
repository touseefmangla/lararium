import { cache } from 'react'

import { db } from '@/server/db'
import { assertAuthenticated } from '@/server/utils/auth'

import { NodeLinkRef, PictureMetadata } from '@/types'

/**
 * Resolve cross-tree links for the given nodes, in both directions: links stored
 * on a node (`own`) and members of other trees that link to it, in two batched
 * queries. Trees the user cannot access are never included.
 */
async function resolveNodeLinks(
  userId: string,
  nodes: { id: string; linkedNodeId?: string | null }[]
): Promise<Map<string, NodeLinkRef[]>> {
  const resolved = new Map<string, NodeLinkRef[]>()
  if (nodes.length === 0) return resolved

  const tree = { accesses: { some: { userId } } }
  const select = {
    id: true,
    linkedNodeId: true,
    tree: { select: { name: true, nameUr: true, slug: true } },
  }
  const linkedIds = Array.from(
    new Set(nodes.map((n) => n.linkedNodeId).filter((id): id is string => !!id))
  )
  const [targets, referrers] = await Promise.all([
    linkedIds.length
      ? db.treeNode.findMany({ where: { id: { in: linkedIds }, tree }, select })
      : [],
    db.treeNode.findMany({ where: { linkedNodeId: { in: nodes.map((n) => n.id) }, tree }, select }),
  ])

  const add = (nodeId: string, other: (typeof referrers)[number], own: boolean) => {
    const links = resolved.get(nodeId) ?? []
    // Two members linking to each other is one link; own ones are added first
    if (links.some((l) => l.nodeId === other.id)) return
    links.push({
      treeName: other.tree.name,
      treeNameUr: other.tree.nameUr,
      treeSlug: other.tree.slug,
      nodeId: other.id,
      own,
    })
    resolved.set(nodeId, links)
  }

  const byId = new Map(targets.map((t) => [t.id, t]))
  for (const node of nodes) {
    const target = node.linkedNodeId ? byId.get(node.linkedNodeId) : undefined
    if (target) add(node.id, target, true)
  }
  for (const referrer of referrers) add(referrer.linkedNodeId!, referrer, false)

  return resolved
}

/**
 * Get trees that a user has access to.
 * Auth required.
 * @param userId optional, if not provided uses current user
 * @returns Promise<{ trees: Tree[] } | null>
 */
export const getTrees = cache(async () => {
  try {
    const userId = await assertAuthenticated()

    const trees = await db.tree.findMany({
      where: { accesses: { some: { userId: userId } } },
      include: {
        accesses: true,
        deletionRequest: true,
        _count: { select: { nodes: true } },
      },
    })
    return { trees: trees }
  } catch (error) {
    throw error
  }
})

/**
 * Get the tree the current user most recently interacted with.
 * Uses the latest ActivityLog created by this user on any tree they have access to.
 * Falls back to `null` when the user has no activity logs.
 * Auth required.
 */
export const getLastActiveTree = cache(async () => {
  try {
    const userId = await assertAuthenticated()

    const log = await db.activityLog.findFirst({
      where: {
        createdBy: userId,
        tree: { accesses: { some: { userId } } },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        tree: {
          include: { _count: { select: { nodes: true } } },
        },
      },
    })

    if (!log?.tree) return null
    return { tree: log.tree, lastActivityAt: log.createdAt }
  } catch (error) {
    throw error
  }
})

/**
 * Get a tree by slug that the current user has access to.
 * Auth required.
 * @param slug Tree slug
 * @returns Promise<Tree | null>
 */
export const getTree = cache(async (slug: string) => {
  try {
    const userId = await assertAuthenticated()

    const tree = await db.tree.findFirst({
      where: { slug, accesses: { some: { userId } } },
      include: {
        accesses: {
          include: { user: { select: { id: true, name: true, email: true, image: true } } },
        },
        deletionRequest: {
          include: {
            requestedBy: { select: { id: true, name: true, email: true, image: true } },
            approvedBy: { select: { id: true, name: true, email: true, image: true } },
          },
        },
        _count: { select: { nodes: true } },
      },
    })

    return tree
  } catch (error) {
    throw error
  }
})

/**
 * Get a tree tree by its slug.
 * Auth required.
 * @param slug Tree slug
 * @returns Promise<{ tree: Tree; nodes: TreeNode[]; edges: TreeEdge[]; unions: Union[] } | { error: true; message: string }>
 */
export const getTreeRoots = cache(async (slug: string) => {
  try {
    const userId = await assertAuthenticated()

    const tree = await db.tree.findFirst({
      where: { slug, accesses: { some: { userId } } },
      include: {
        accesses: {
          include: { user: { select: { id: true, name: true, email: true, image: true } } },
        },
        deletionRequest: true,
      },
    })

    if (!tree) return { error: true, message: 'error-tree-not-found' }

    const nodes = await db.treeNode.findMany({
      where: { treeId: tree.id },
      include: { taggedIn: { where: { isProfile: true }, include: { picture: true } } },
      orderBy: [{ birthDate: 'asc' }, { createdAt: 'asc' }],
    })

    const links = await resolveNodeLinks(userId, nodes)

    const typedNodes = nodes.map((node) => ({
      ...node,
      links: links.get(node.id) ?? [],
      taggedIn: node.taggedIn.map((tag) => ({
        ...tag,
        picture: {
          ...tag.picture,
          metadata: tag.picture.metadata as unknown as PictureMetadata,
        },
      })),
    }))
    const [edges, unions] = await Promise.all([
      db.treeEdge.findMany({ where: { treeId: tree.id } }),
      db.union.findMany({ where: { treeId: tree.id } }),
    ])

    return { tree, nodes: typedNodes, edges, unions }
  } catch (error) {
    throw error
  }
})

/**
 * Get the latest activity logs for the specified tree
 * Auth required.
 * @param slug Tree slug
 * @returns Promise<{ logs: ActivityLog[], pagination: { page: number, pageSize: number, total: number, totalPages: number }}>
 */
export const getTreeActivityLogs = cache(async (slug: string, page = 1, pageSize = 20) => {
  try {
    const userId = await assertAuthenticated()
    const requestedPageSize = Number.isFinite(pageSize) ? Math.floor(pageSize) : 20
    const safePageSize = Math.max(1, requestedPageSize)
    const requestedPage = Number.isFinite(page) ? Math.floor(page) : 1
    const where = { tree: { slug, accesses: { some: { userId } } } }

    const total = await db.activityLog.count({ where })
    const totalPages = Math.max(1, Math.ceil(total / safePageSize))
    const currentPage = Math.min(Math.max(1, requestedPage), totalPages)

    const logs = await db.activityLog.findMany({
      where,
      include: {
        tree: true,
        user: { select: { id: true, name: true, image: true } },
      },
      orderBy: { createdAt: 'desc' },
      skip: (currentPage - 1) * safePageSize,
      take: safePageSize,
    })
    return {
      logs,
      pagination: {
        page: currentPage,
        pageSize: safePageSize,
        total,
        totalPages,
      },
    }
  } catch (error) {
    throw error
  }
})
