'use server'

import crypto from 'node:crypto'
import { Prisma } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import * as Sentry from '@sentry/nextjs'
import { z } from 'zod'

import { db } from '@/server/db'
import { deleteFileFromS3 } from '@/lib/s3'
import {
  CreateTreeSchema,
  CreateTreeNodeSchema,
  CreateTreeEdgeSchema,
  UpdateTreeNodeSchema,
  LinkTreeNodeSchema,
  CreateUnionSchema,
  UpdateUnionSchema,
  AttachChildToUnionSchema,
} from '@/server/schemas'
import type { TreeAccessRole } from '@/server/schemas'
import { assertRole, assertAuthenticated, assertTreeWritable, getChanges } from '@/server/utils'

import {
  sendTreeDeletedEmail,
  sendTreeDeletionRequestedEmail,
  sendTreeInvitationEmail,
} from '@/lib/email'

import { languageToLocale } from '@/utils/language'
import { getTreeName } from '@/utils/tree-name'
import { MAX_MARRIAGES } from '@/utils/constants'
import { getUnionChildIds, inferChildOfUnionFromEdges } from '@/utils/child-of-union'

import { PictureMetadata, Tree, TreeEdge, TreeNode, Union } from '@/types'

interface TreeResult {
  error: boolean
  message?: string
  tree?: Tree
}

interface TreeDeletionResult extends TreeResult {
  deleted?: boolean
  availableAt?: Date
}

export type TreeExportResult =
  | { error: false; tree: Tree; nodes: TreeNode[]; edges: TreeEdge[]; unions: Union[] }
  | { error: true; message?: string }

const TREE_DELETION_GRACE_PERIOD_DAYS = 7
const MS_PER_DAY = 86_400_000
const TREE_WRITE_ERROR_MESSAGES = ['error-no-permission', 'error-tree-pending-deletion'] as const

// deleting or detaching many children can exceed Prisma's 5s default
const TRANSACTION_OPTIONS = { timeout: 30000 }

// server actions receive whatever the client sends; reject objects before they reach Prisma
const IdSchema = z.string().min(1)

const getTreeDeletionAvailableAt = (requestedAt: Date) =>
  new Date(requestedAt.getTime() + TREE_DELETION_GRACE_PERIOD_DAYS * MS_PER_DAY)

const getActionErrorMessage = (error: unknown): string | undefined =>
  error instanceof Error ? error.message : undefined

const isTreeWriteError = (error: unknown) => {
  const message = getActionErrorMessage(error)
  return !!message && TREE_WRITE_ERROR_MESSAGES.includes(message as TreeWriteErrorMessage)
}

type TreeWriteErrorMessage = (typeof TREE_WRITE_ERROR_MESSAGES)[number]

type MemberLifeDates = { birthDate?: Date | null; deathDate?: Date | null }
type UnionLifeDates = { marriedAt?: Date | null; divorcedAt?: Date | null }

function getUnionLifeDateError(
  spouses: MemberLifeDates[],
  dates: UnionLifeDates
): string | undefined {
  for (const spouse of spouses) {
    if (
      dates.marriedAt &&
      spouse.birthDate &&
      dates.marriedAt.getTime() <= spouse.birthDate.getTime()
    )
      return 'error-married-before-birth'

    if (
      dates.marriedAt &&
      spouse.deathDate &&
      dates.marriedAt.getTime() >= spouse.deathDate.getTime()
    )
      return 'error-married-after-death'

    if (
      dates.divorcedAt &&
      spouse.deathDate &&
      dates.divorcedAt.getTime() >= spouse.deathDate.getTime()
    )
      return 'error-divorced-after-death'
  }
}

type TreeAdminRecipient = {
  user: { email: string | null; name: string | null; language?: 'UR' | 'EN' | null }
}

async function sendDeletionRequestedEmails({
  admins,
  tree,
  treeSlug,
  requestedByName,
  requestedAt,
  availableAt,
}: {
  admins: TreeAdminRecipient[]
  tree: { name: string; nameUr?: string | null }
  treeSlug: string
  requestedByName: string
  requestedAt: Date
  availableAt: Date
}) {
  await Promise.all(
    admins
      .filter((access) => access.user.email)
      .map((access) => {
        const locale = access.user.language ? languageToLocale(access.user.language) : 'en'
        return sendTreeDeletionRequestedEmail({
          recipientEmail: access.user.email!,
          recipientName: access.user.name || access.user.email!,
          treeName: getTreeName(tree, locale),
          treeSlug,
          requestedByName,
          requestedAt,
          availableAt,
          locale,
        }).catch((err) =>
          Sentry.captureException(err, {
            level: 'warning',
            tags: { action: 'requestTreeDeletion', step: 'send-email' },
          })
        )
      })
  )
}

async function sendDeletedEmails({
  admins,
  tree,
}: {
  admins: TreeAdminRecipient[]
  tree: { name: string; nameUr?: string | null }
}) {
  await Promise.all(
    admins
      .filter((access) => access.user.email)
      .map((access) => {
        const locale = access.user.language ? languageToLocale(access.user.language) : 'en'
        return sendTreeDeletedEmail({
          recipientEmail: access.user.email!,
          recipientName: access.user.name || access.user.email!,
          treeName: getTreeName(tree, locale),
          locale,
        }).catch((err) =>
          Sentry.captureException(err, {
            level: 'warning',
            tags: { action: 'approveTreeDeletion', step: 'send-email' },
          })
        )
      })
  )
}

async function hardDeleteTree(treeId: string) {
  const tree = await db.tree.findUnique({
    where: { id: treeId },
    include: {
      accesses: {
        where: { role: 'ADMIN' },
        include: { user: { select: { email: true, name: true, language: true } } },
      },
      Picture: { select: { id: true, fileKey: true } },
    },
  })
  if (!tree) return null

  await db.$transaction(async (tx) => {
    await tx.treeNode.updateMany({
      where: { treeId },
      data: { childOfUnionId: null },
    })
    await tx.union.deleteMany({ where: { treeId } })
    await tx.treeEdge.deleteMany({ where: { treeId } })
    await tx.pictureTag.deleteMany({
      where: { pictureId: { in: tree.Picture.map((picture) => picture.id) } },
    })
    await tx.picture.deleteMany({ where: { treeId } })
    await tx.treeNote.deleteMany({ where: { treeId } })
    await tx.treeDeletionRequest.deleteMany({ where: { treeId } })
    await tx.activityLog.deleteMany({ where: { treeId } })
    await tx.treeAccess.deleteMany({ where: { treeId } })
    await tx.treeNode.deleteMany({ where: { treeId } })
    await tx.tree.delete({ where: { id: treeId } })
  })

  await Promise.all(
    tree.Picture.map((picture) =>
      deleteFileFromS3(picture.fileKey).catch((err) =>
        Sentry.captureException(err, {
          level: 'warning',
          tags: { action: 'hardDeleteTree', step: 's3-cleanup' },
          extra: { fileKey: picture.fileKey },
        })
      )
    )
  )

  await sendDeletedEmails({ admins: tree.accesses, tree })

  revalidatePath('/')
  revalidatePath('/trees')
  revalidatePath(`/trees/${tree.slug}`)
  revalidatePath(`/trees/view/${tree.slug}`)
  revalidatePath(`/trees/settings/${tree.slug}`)

  return tree
}

/**
 * Create new tree.
 * Auth required.
 * @param values {z.infer<typeof CreateTreeSchema>}
 * @returns Promise<TreeResult>
 */
export const createTree = async (values: z.infer<typeof CreateTreeSchema>): Promise<TreeResult> => {
  try {
    const { nameUr } = CreateTreeSchema.parse(values)
    const userId = await assertAuthenticated()

    const tree = await db.tree.create({
      data: {
        slug: crypto.randomUUID(),
        name: values.name,
        nameUr,
        accesses: { create: { userId, role: 'ADMIN' } },
      },
      include: {
        accesses: {
          include: { user: { select: { id: true, name: true, email: true, image: true } } },
        },
      },
    })

    revalidatePath('/')
    revalidatePath('/trees')

    return { error: false, tree: tree || undefined }
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2002') return { error: true, message: 'error-tree-exists' }
    }
    Sentry.captureException(e, { tags: { action: 'createTree' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Update an existing tree.
 * Auth required.
 * Only users with ADMIN or EDITOR role can update.
 * @param values {z.infer<typeof CreateTreeSchema>}
 * @returns Promise<TreeResult>
 */
export const updateTree = async (
  id: string,
  values: z.infer<typeof CreateTreeSchema>
): Promise<TreeResult> => {
  try {
    const { nameUr } = CreateTreeSchema.parse(values)
    const userId = await assertAuthenticated()
    await assertRole(id, userId)
    await assertTreeWritable(id)

    const prevTree = await db.tree.findUnique({ where: { id } })
    if (!prevTree) return { error: true, message: 'error-tree-not-found' }

    const updatedTree = await db.tree.update({
      where: { id },
      data: {
        name: values.name,
        nameUr,
      },
      include: {
        accesses: {
          include: { user: { select: { id: true, name: true, email: true, image: true } } },
        },
      },
    })

    const prevNameUr = prevTree.nameUr ?? null
    const nextNameUr = nameUr === undefined ? prevNameUr : nameUr
    const changes = getChanges(
      { ...prevTree, nameUr: prevNameUr },
      { name: values.name, nameUr: nextNameUr },
      ['name', 'nameUr']
    )

    if (changes) {
      await db.activityLog.create({
        data: {
          treeId: id,
          createdBy: userId,
          action: 'TREE_UPDATED',
          entityId: id,
          metadata: { treeName: values.name, treeNameUr: nextNameUr, changes },
        },
      })
    }

    return { error: false, tree: updatedTree || undefined }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2002') return { error: true, message: 'error-tree-exists' }
    }
    Sentry.captureException(e, { tags: { action: 'updateTree' } })
    return { error: true, message: 'error' }
  }
}

export const requestTreeDeletion = async (treeId: string): Promise<TreeDeletionResult> => {
  try {
    const userId = await assertAuthenticated()
    await assertRole(treeId, userId, ['ADMIN'])

    const tree = await db.tree.findUnique({
      where: { id: treeId },
      include: {
        deletionRequest: true,
        _count: { select: { nodes: true } },
        accesses: {
          where: { role: 'ADMIN' },
          include: { user: { select: { email: true, name: true, language: true } } },
        },
      },
    })
    if (!tree) return { error: true, message: 'error-tree-not-found' }
    if (tree.deletionRequest) return { error: true, message: 'error-tree-pending-deletion' }

    if (tree._count.nodes === 0) {
      await hardDeleteTree(treeId)
      return { error: false, deleted: true }
    }

    const requestedBy = await db.user.findUnique({
      where: { id: userId },
      select: { name: true, email: true },
    })
    const request = await db.treeDeletionRequest.create({
      data: { treeId, requestedById: userId },
      include: {
        requestedBy: { select: { id: true, name: true, email: true, image: true } },
        approvedBy: { select: { id: true, name: true, email: true, image: true } },
      },
    })
    const availableAt = getTreeDeletionAvailableAt(request.requestedAt)

    await db.activityLog.create({
      data: {
        treeId,
        createdBy: userId,
        action: 'TREE_DELETION_REQUESTED',
        entityId: request.id,
        metadata: {
          requestedAt: request.requestedAt.toISOString(),
          availableAt: availableAt.toISOString(),
        },
      },
    })

    await sendDeletionRequestedEmails({
      admins: tree.accesses,
      tree,
      treeSlug: tree.slug,
      requestedByName: requestedBy?.name || requestedBy?.email || 'Unknown',
      requestedAt: request.requestedAt,
      availableAt,
    })

    const updatedTree = await db.tree.findUnique({
      where: { id: treeId },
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

    revalidatePath('/')
    revalidatePath('/trees')
    revalidatePath(`/trees/${tree.slug}`)
    revalidatePath(`/trees/view/${tree.slug}`)
    revalidatePath(`/trees/settings/${tree.slug}`)

    return { error: false, tree: updatedTree ?? undefined, availableAt }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    Sentry.captureException(e, { tags: { action: 'requestTreeDeletion' } })
    return { error: true, message: 'error' }
  }
}

export const cancelTreeDeletion = async (treeId: string): Promise<TreeDeletionResult> => {
  try {
    const userId = await assertAuthenticated()
    await assertRole(treeId, userId, ['ADMIN'])

    const tree = await db.tree.findUnique({
      where: { id: treeId },
      include: { deletionRequest: true },
    })
    if (!tree) return { error: true, message: 'error-tree-not-found' }
    if (!tree.deletionRequest)
      return { error: true, message: 'error-tree-deletion-request-not-found' }

    await db.treeDeletionRequest.delete({ where: { treeId } })

    await db.activityLog.create({
      data: {
        treeId,
        createdBy: userId,
        action: 'TREE_DELETION_CANCELLED',
        entityId: tree.deletionRequest.id,
        metadata: { requestedAt: tree.deletionRequest.requestedAt.toISOString() },
      },
    })

    const updatedTree = await db.tree.findUnique({
      where: { id: treeId },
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

    revalidatePath('/')
    revalidatePath('/trees')
    revalidatePath(`/trees/${tree.slug}`)
    revalidatePath(`/trees/view/${tree.slug}`)
    revalidatePath(`/trees/settings/${tree.slug}`)

    return { error: false, tree: updatedTree ?? undefined }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    Sentry.captureException(e, { tags: { action: 'cancelTreeDeletion' } })
    return { error: true, message: 'error' }
  }
}

export const approveTreeDeletion = async (treeId: string): Promise<TreeDeletionResult> => {
  try {
    const userId = await assertAuthenticated()
    await assertRole(treeId, userId, ['ADMIN'])

    const tree = await db.tree.findUnique({
      where: { id: treeId },
      include: { deletionRequest: true, _count: { select: { nodes: true } } },
    })
    if (!tree) return { error: true, message: 'error-tree-not-found' }
    if (!tree.deletionRequest)
      return { error: true, message: 'error-tree-deletion-request-not-found' }

    const availableAt = getTreeDeletionAvailableAt(tree.deletionRequest.requestedAt)
    if (tree._count.nodes > 0 && availableAt.getTime() > Date.now()) {
      return { error: true, message: 'error-tree-deletion-not-ready', availableAt }
    }

    await db.treeDeletionRequest.update({
      where: { treeId },
      data: { approvedAt: new Date(), approvedById: userId },
    })

    await db.activityLog.create({
      data: {
        treeId,
        createdBy: userId,
        action: 'TREE_DELETION_APPROVED',
        entityId: tree.deletionRequest.id,
        metadata: {
          requestedAt: tree.deletionRequest.requestedAt.toISOString(),
          approvedAt: new Date().toISOString(),
        },
      },
    })

    await hardDeleteTree(treeId)

    return { error: false, deleted: true }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    Sentry.captureException(e, { tags: { action: 'approveTreeDeletion' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Invite a user to a tree.
 * Auth required.
 * Only users with ADMIN or EDITOR role can invite.
 * @param treeId {string} Tree id
 * @param email {string} User email
 * @param role {TreeAccessRole} Tree access role
 * @returns Promise<TreeResult>
 */
export const inviteMember = async (
  treeId: string,
  email: string,
  role: TreeAccessRole
): Promise<TreeResult> => {
  try {
    const inviterId = await assertAuthenticated()
    await assertRole(treeId, inviterId)
    await assertTreeWritable(treeId)

    if (role === 'ADMIN') {
      const inviterAccess = await db.treeAccess.findFirst({ where: { treeId, userId: inviterId } })
      if (inviterAccess?.role !== 'ADMIN') return { error: true, message: 'error-no-permission' }
    }

    const user = await db.user.findUnique({ where: { email } })
    if (!user) return { error: true, message: 'error-user-not-found' }

    const existing = await db.treeAccess.findFirst({ where: { treeId, userId: user.id } })
    if (existing) return { error: true, message: 'error-user-already-in-tree' }

    await db.treeAccess.create({ data: { treeId, userId: user.id, role } })

    const tree = await db.tree.findUnique({
      where: { id: treeId },
      include: {
        accesses: {
          include: { user: { select: { id: true, name: true, email: true, image: true } } },
        },
      },
    })

    const inviter = await db.user.findUnique({ where: { id: inviterId } })
    if (tree && inviter) {
      const locale = user.language ? languageToLocale(user.language) : 'en'
      await sendTreeInvitationEmail({
        recipientEmail: user.email!,
        recipientName: user.name || user.email!,
        inviterName: inviter.name || inviter.email!,
        treeName: getTreeName(tree, locale),
        treeSlug: tree.slug,
        role,
        locale,
      }).catch((err) =>
        Sentry.captureException(err, {
          level: 'warning',
          tags: { action: 'inviteMember', step: 'send-email' },
        })
      )
    }

    revalidatePath('/')
    revalidatePath('/trees')

    return { error: false, tree: tree || undefined }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    Sentry.captureException(e, { tags: { action: 'inviteMember' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Update a tree member's role.
 * @param treeId {string} Tree id
 * @param memberId {string} User id of the member
 * @param role {TreeAccessRole} New role
 * @returns Promise<TreeResult>
 */
export const updateMember = async (
  treeId: string,
  memberId: string,
  role: TreeAccessRole
): Promise<TreeResult> => {
  try {
    const userId = await assertAuthenticated()
    await assertRole(treeId, userId, ['ADMIN'])
    await assertTreeWritable(treeId)

    if (role !== 'ADMIN') {
      const remainingAdmins = await db.treeAccess.count({
        where: { treeId, role: 'ADMIN', userId: { not: memberId } },
      })
      if (remainingAdmins === 0) return { error: true, message: 'error-tree-admin-required' }
    }

    await db.treeAccess.update({
      where: { treeId_userId: { treeId, userId: memberId } },
      data: { role },
    })

    const tree = await db.tree.findUnique({
      where: { id: treeId },
      include: {
        accesses: {
          include: { user: { select: { id: true, name: true, email: true, image: true } } },
        },
      },
    })

    revalidatePath('/')
    revalidatePath('/trees')

    return { error: false, tree: tree ?? undefined }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    Sentry.captureException(e, { tags: { action: 'updateMember' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Remove a user from a tree.
 * Auth required.
 * Only users with ADMIN or EDITOR role can remove members.
 * @param treeId {string} Tree id
 * @param memberId {string} User id to remove
 * @returns Promise<TreeResult>
 */
export const removeMember = async (treeId: string, memberId: string): Promise<TreeResult> => {
  try {
    const userId = await assertAuthenticated()
    await assertRole(treeId, userId, ['ADMIN'])
    await assertTreeWritable(treeId)

    const target = await db.treeAccess.findUnique({
      where: { treeId_userId: { treeId, userId: memberId } },
      select: { role: true },
    })
    if (target?.role === 'ADMIN') {
      const remainingAdmins = await db.treeAccess.count({
        where: { treeId, role: 'ADMIN', userId: { not: memberId } },
      })
      if (remainingAdmins === 0) return { error: true, message: 'error-tree-admin-required' }
    }

    await db.treeAccess.delete({ where: { treeId_userId: { treeId, userId: memberId } } })

    const tree = await db.tree.findUnique({
      where: { id: treeId },
      include: {
        accesses: {
          include: { user: { select: { id: true, name: true, email: true, image: true } } },
        },
      },
    })

    revalidatePath('/')
    revalidatePath('/trees')

    return { error: false, tree: tree ?? undefined }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    Sentry.captureException(e, { tags: { action: 'removeMember' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Create new tree node.
 * Auth required.
 * @param values {z.infer<typeof CreateTreeNodeSchema>}
 * @returns Promise<TreeResult>
 */
export const createTreeNode = async (
  values: z.infer<typeof CreateTreeNodeSchema>
): Promise<TreeResult & { nodeId?: string }> => {
  try {
    CreateTreeNodeSchema.parse(values)
    const userId = await assertAuthenticated()
    await assertRole(values.treeId, userId)
    await assertTreeWritable(values.treeId)

    const node = await db.treeNode.create({
      data: {
        treeId: values.treeId,
        fullName: values.fullName,
        servingAs: values.servingAs,
      },
      include: { edgesFrom: true, edgesTo: true },
    })

    await db.activityLog.create({
      data: {
        treeId: values.treeId,
        createdBy: userId,
        action: 'NODE_CREATED',
        entityId: node.id,
        metadata: { nodeName: values.fullName },
      },
    })

    revalidatePath('/')
    revalidatePath('/trees')
    revalidatePath(`/trees/${values.treeId}`)

    return { error: false, nodeId: node.id }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2025') return { error: true, message: 'error-tree-not-found' }
    }
    Sentry.captureException(e, { tags: { action: 'createTreeNode' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Update an existing tree node.
 * Auth required.
 * @param values {z.infer<typeof UpdateTreeNodeSchema>}
 * @returns Promise<TreeResult>
 */
export const updateTreeNode = async (
  values: z.infer<typeof UpdateTreeNodeSchema>
): Promise<TreeResult> => {
  try {
    UpdateTreeNodeSchema.parse(values)
    const userId = await assertAuthenticated()
    await assertRole(values.treeId, userId)
    await assertTreeWritable(values.treeId)

    const prevNode = await db.treeNode.findFirst({
      where: { id: values.id, treeId: values.treeId },
    })
    if (!prevNode) return { error: true, message: 'error-node-not-found' }

    await db.treeNode.update({
      where: { id: prevNode.id },
      data: {
        fullName: values.fullName,
        servingAs: values.servingAs,
      },
      include: { edgesFrom: true, edgesTo: true },
    })

    const changes = getChanges(prevNode, values, ['fullName', 'servingAs'])

    if (changes)
      await db.activityLog.create({
        data: {
          treeId: values.treeId,
          createdBy: userId,
          action: 'NODE_UPDATED',
          entityId: values.id,
          metadata: { nodeName: values.fullName, changes },
        },
      })

    revalidatePath('/')
    revalidatePath('/trees')
    revalidatePath(`/trees/${values.treeId}`)

    return { error: false }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2025') return { error: true, message: 'error-node-not-found' }
    }
    Sentry.captureException(e, { tags: { action: 'updateTreeNode' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Link a member to a member of another tree the user can access, or unlink.
 * Editor/admin on `treeId` required.
 * @param values {z.infer<typeof LinkTreeNodeSchema>}
 * @returns Promise<TreeResult>
 */
export const linkTreeNode = async (
  values: z.infer<typeof LinkTreeNodeSchema>
): Promise<TreeResult> => {
  try {
    LinkTreeNodeSchema.parse(values)
    const userId = await assertAuthenticated()
    await assertRole(values.treeId, userId)
    await assertTreeWritable(values.treeId)

    const node = await db.treeNode.findFirst({
      where: { id: values.nodeId, treeId: values.treeId },
    })
    if (!node) return { error: true, message: 'error-node-not-found' }

    if (values.linkedNodeId) {
      const target = await db.treeNode.findFirst({
        where: { id: values.linkedNodeId },
        select: { treeId: true },
      })
      if (!target) return { error: true, message: 'error-node-not-found' }
      if (target.treeId === values.treeId) return { error: true, message: 'error-link-same-tree' }

      const access = await db.treeAccess.findFirst({
        where: { treeId: target.treeId, userId },
      })
      if (!access) return { error: true, message: 'error-no-permission' }
    }

    if ((node.linkedNodeId ?? null) === values.linkedNodeId) return { error: false }

    await db.treeNode.update({
      where: { id: node.id },
      data: { linkedNodeId: values.linkedNodeId },
    })

    await db.activityLog.create({
      data: {
        treeId: values.treeId,
        createdBy: userId,
        action: 'NODE_UPDATED',
        entityId: node.id,
        metadata: {
          nodeName: node.fullName,
          // no names: members of this tree may lack access to the linked one
          link: { linked: !!values.linkedNodeId },
        },
      },
    })

    revalidatePath(`/trees/view`)
    return { error: false }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2025') return { error: true, message: 'error-node-not-found' }
    }
    Sentry.captureException(e, { tags: { action: 'linkTreeNode' } })
    return { error: true, message: 'error' }
  }
}

/**
 * List the other trees the user can access, for the cross-tree link picker.
 * Auth required.
 * @param excludeTreeId {string} optional, tree to leave out
 */
export const getLinkableTrees = async (
  excludeTreeId?: string
): Promise<
  | { error: false; trees: { id: string; name: string; nameUr: string | null; slug: string }[] }
  | { error: true }
> => {
  try {
    const userId = await assertAuthenticated()
    z.string().optional().parse(excludeTreeId)
    const trees = await db.tree.findMany({
      where: {
        accesses: { some: { userId } },
        ...(excludeTreeId ? { id: { not: excludeTreeId } } : {}),
      },
      select: { id: true, name: true, nameUr: true, slug: true },
      orderBy: { name: 'asc' },
    })
    return { error: false, trees }
  } catch (e) {
    Sentry.captureException(e, { tags: { action: 'getLinkableTrees' } })
    return { error: true }
  }
}

/**
 * Search members of a tree the user can access (max 20), for the link picker.
 * Auth required.
 * @param treeId {string} the tree to search in
 * @param query {string} name fragment
 */
export const searchLinkableNodes = async (
  treeId: string,
  query: string
): Promise<
  | { error: false; nodes: { id: string; fullName: string; servingAs: string | null }[] }
  | { error: true }
> => {
  try {
    const userId = await assertAuthenticated()
    IdSchema.parse(treeId)
    const q = z.string().max(100).parse(query).trim()
    const access = await db.treeAccess.findFirst({ where: { treeId, userId } })
    if (!access) return { error: true }

    const nodes = await db.treeNode.findMany({
      where: {
        treeId,
        ...(q ? { fullName: { contains: q, mode: 'insensitive' } } : {}),
      },
      select: { id: true, fullName: true, servingAs: true },
      orderBy: { fullName: 'asc' },
      take: 20,
    })
    return { error: false, nodes }
  } catch (e) {
    Sentry.captureException(e, { tags: { action: 'searchLinkableNodes' } })
    return { error: true }
  }
}

/**
 * Return true when any member already has the maximum number of couple unions.
 * Single-parent unions do not count as marriages.
 */
async function hasReachedMarriageLimit(
  treeId: string,
  nodeIds: string[],
  excludeUnionId?: string
): Promise<boolean> {
  const uniqueNodeIds = Array.from(new Set(nodeIds.filter(Boolean)))
  if (uniqueNodeIds.length === 0) return false

  const existingUnions = await db.union.findMany({
    where: {
      treeId,
      OR: [{ spouseAId: { in: uniqueNodeIds } }, { spouseBId: { in: uniqueNodeIds } }],
    },
    select: { id: true, spouseAId: true, spouseBId: true },
  })

  const counts = new Map(uniqueNodeIds.map((id) => [id, 0]))
  for (const union of existingUnions) {
    if (excludeUnionId && union.id === excludeUnionId) continue
    if (!union.spouseBId) continue

    if (counts.has(union.spouseAId)) counts.set(union.spouseAId, counts.get(union.spouseAId)! + 1)
    if (counts.has(union.spouseBId)) counts.set(union.spouseBId, counts.get(union.spouseBId)! + 1)
  }

  return Array.from(counts.values()).some((count) => count >= MAX_MARRIAGES)
}

/**
 * Create new tree edge (relationship).
 * Auth required.
 * @param values {z.infer<typeof CreateTreeEdgeSchema>}
 * @returns Promise<TreeResult>
 */
export const createTreeEdge = async (
  values: z.infer<typeof CreateTreeEdgeSchema>
): Promise<TreeResult> => {
  try {
    CreateTreeEdgeSchema.parse(values)
    const userId = await assertAuthenticated()
    await assertRole(values.treeId, userId)
    await assertTreeWritable(values.treeId)

    if (values.fromNodeId === values.toNodeId)
      return { error: true, message: 'error-cannot-connect-to-self' }

    const [fromNode, toNode] = await Promise.all([
      db.treeNode.findFirst({ where: { id: values.fromNodeId, treeId: values.treeId } }),
      db.treeNode.findFirst({ where: { id: values.toNodeId, treeId: values.treeId } }),
    ])
    if (!fromNode || !toNode) return { error: true, message: 'error-nodes-not-found' }

    const existingEdge = await db.treeEdge.findFirst({
      where: {
        treeId: values.treeId,
        OR: [
          { fromNodeId: values.fromNodeId, toNodeId: values.toNodeId },
          { fromNodeId: values.toNodeId, toNodeId: values.fromNodeId },
        ],
      },
    })
    if (existingEdge) return { error: true, message: 'error-relationship-already-exists' }

    if (
      values.type === 'SPOUSE' &&
      (await hasReachedMarriageLimit(values.treeId, [values.fromNodeId, values.toNodeId]))
    )
      return { error: true, message: 'error-member-has-max-marriages' }

    const newEdge = await db.treeEdge.create({
      data: {
        treeId: values.treeId,
        fromNodeId: values.fromNodeId,
        toNodeId: values.toNodeId,
        type: values.type,
      },
    })

    await db.activityLog.create({
      data: {
        treeId: values.treeId,
        createdBy: userId,
        action: 'EDGE_CREATED',
        entityId: newEdge.id,
        metadata: {
          fromNodeId: values.fromNodeId,
          fromNodeName: fromNode.fullName,
          toNodeId: values.toNodeId,
          toNodeName: toNode.fullName,
          type: values.type,
        },
      },
    })

    revalidatePath('/')
    revalidatePath('/trees')
    revalidatePath(`/trees/${values.treeId}`)

    return { error: false }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2025') return { error: true, message: 'error-tree-not-found' }
    }
    Sentry.captureException(e, { tags: { action: 'createTreeEdge' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Delete the PARENT/CHILD links between children and parents. Left in place they
 * would draw a detached child back under a union.
 */
async function removeParentLinks(
  tx: Prisma.TransactionClient,
  treeId: string,
  childIds: string[],
  parentIds: string[]
) {
  await tx.treeEdge.deleteMany({
    where: {
      treeId,
      OR: [
        { type: 'PARENT', fromNodeId: { in: parentIds }, toNodeId: { in: childIds } },
        { type: 'CHILD', fromNodeId: { in: childIds }, toNodeId: { in: parentIds } },
      ],
    },
  })
}

/** Everything needed to work out which union each child is drawn under. */
async function getTreeRelations(tx: Prisma.TransactionClient, treeId: string) {
  const [nodes, edges, unions] = await Promise.all([
    tx.treeNode.findMany({
      where: { treeId },
      select: { id: true, fullName: true, childOfUnionId: true },
    }),
    tx.treeEdge.findMany({ where: { treeId } }),
    tx.union.findMany({ where: { treeId } }),
  ])
  return { nodes, edges, unions }
}

/**
 * Delete S3 files after their DB rows are gone. Failures are logged, never thrown.
 */
async function cleanupS3Files(fileKeys: string[], action: string) {
  for (const fileKey of fileKeys) {
    await deleteFileFromS3(fileKey).catch((err) =>
      Sentry.captureException(err, {
        level: 'warning',
        tags: { action, step: 's3-cleanup' },
      })
    )
  }
}

/**
 * Remove one node inside an open transaction: its edges, its place in any
 * union it belongs to, pictures only it appears in, and the node itself.
 * Returns the S3 keys of deleted pictures so the caller can clean them up
 * once the transaction has committed.
 */
async function removeNodeInTransaction(
  tx: Prisma.TransactionClient,
  {
    nodeId,
    treeId,
    userId,
    nodeName,
  }: { nodeId: string; treeId: string; userId: string; nodeName: string }
): Promise<string[]> {
  const connectedEdges = await tx.treeEdge.findMany({
    where: { treeId, OR: [{ fromNodeId: nodeId }, { toNodeId: nodeId }] },
  })
  if (connectedEdges.length > 0)
    await tx.treeEdge.deleteMany({
      where: { id: { in: connectedEdges.map((edge) => edge.id) } },
    })

  // spouse relations are NoAction, so unions must be repaired by hand
  const spouseUnions = await tx.union.findMany({
    where: { treeId, OR: [{ spouseAId: nodeId }, { spouseBId: nodeId }] },
  })
  for (const union of spouseUnions) {
    const hasChildren = (await tx.treeNode.count({ where: { childOfUnionId: union.id } })) > 0
    if (!hasChildren) {
      // a childless union with one partner left is a phantom; drop it
      await tx.union.delete({ where: { id: union.id } })
    } else if (union.spouseBId === nodeId) {
      await tx.union.update({ where: { id: union.id }, data: { spouseBId: null } })
    } else if (union.spouseBId) {
      await tx.union.update({
        where: { id: union.id },
        data: { spouseAId: union.spouseBId, spouseBId: null },
      })
    } else {
      await tx.treeNode.updateMany({
        where: { childOfUnionId: union.id },
        data: { childOfUnionId: null },
      })
      await tx.union.delete({ where: { id: union.id } })
    }
  }

  // Delete pictures where this node is the only tagged member
  const orphanedPictures = await tx.picture.findMany({
    where: {
      treeId,
      tags: { every: { nodeId }, some: {} },
    },
  })
  if (orphanedPictures.length > 0) {
    await tx.pictureTag.deleteMany({
      where: { pictureId: { in: orphanedPictures.map((p) => p.id) } },
    })
    await tx.picture.deleteMany({
      where: { id: { in: orphanedPictures.map((p) => p.id) } },
    })
  }

  await tx.treeNode.delete({ where: { id: nodeId } })

  await tx.activityLog.create({
    data: {
      treeId,
      createdBy: userId,
      action: 'NODE_DELETED',
      entityId: nodeId,
      metadata: {
        nodeName,
        edgeIds: connectedEdges.map((edge) => edge.id),
      },
    },
  })

  return orphanedPictures.map((p) => p.fileKey)
}

/**
 * Delete a tree node and all its associated edges.
 * Auth required.
 * @param nodeId - The id of the node to delete
 * @param treeId - The id of the tree the node belongs to
 * @returns Promise<TreeResult>
 */
export const deleteTreeNode = async (nodeId: string, treeId: string): Promise<TreeResult> => {
  try {
    const userId = await assertAuthenticated()
    await assertRole(treeId, userId)
    await assertTreeWritable(treeId)

    IdSchema.parse(nodeId)
    const nodeToDelete = await db.treeNode.findFirst({ where: { id: nodeId, treeId: treeId } })
    if (!nodeToDelete) return { error: true, message: 'error-nodes-not-found' }

    const fileKeys = await db.$transaction(
      (tx) =>
        removeNodeInTransaction(tx, { nodeId, treeId, userId, nodeName: nodeToDelete.fullName }),
      TRANSACTION_OPTIONS
    )
    await cleanupS3Files(fileKeys, 'deleteTreeNode')

    revalidatePath('/')
    revalidatePath('/trees')
    revalidatePath(`/trees/${treeId}`)

    return { error: false }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2025') return { error: true, message: 'error-nodes-not-found' }
    }
    Sentry.captureException(e, { tags: { action: 'deleteTreeNode' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Delete a tree edge (relationship).
 * Auth required.
 * @param edgeId {string} - The id of the edge to delete
 * @param treeId {string} - The tree id for permission checking
 * @returns Promise<TreeResult>
 */
export const deleteTreeEdge = async (edgeId: string, treeId: string): Promise<TreeResult> => {
  try {
    const userId = await assertAuthenticated()
    await assertRole(treeId, userId)
    await assertTreeWritable(treeId)

    IdSchema.parse(edgeId)
    const edgeToDelete = await db.treeEdge.findFirst({ where: { id: edgeId, treeId: treeId } })
    if (!edgeToDelete) return { error: true, message: 'error-edge-not-found' }

    const [fromNode, toNode] = await Promise.all([
      db.treeNode.findFirst({ where: { id: edgeToDelete.fromNodeId, treeId: treeId } }),
      db.treeNode.findFirst({ where: { id: edgeToDelete.toNodeId, treeId: treeId } }),
    ])
    if (!fromNode || !toNode) return { error: true, message: 'error-nodes-not-found' }

    await db.$transaction(async (tx) => {
      await tx.treeEdge.delete({ where: { id: edgeId } })

      await tx.activityLog.create({
        data: {
          treeId: treeId,
          createdBy: userId,
          action: 'EDGE_DELETED',
          entityId: edgeId,
          metadata: {
            fromNodeId: fromNode.id,
            fromNodeName: fromNode.fullName,
            toNodeId: toNode.id,
            toNodeName: toNode.fullName,
            type: edgeToDelete.type,
          },
        },
      })
    })

    revalidatePath('/')
    revalidatePath('/trees')
    revalidatePath(`/trees/${treeId}`)

    return { error: false }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2025') return { error: true, message: 'error-edge-not-found' }
    }
    Sentry.captureException(e, { tags: { action: 'deleteTreeEdge' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Get all tree nodes for a specific tree
 * @param treeId Tree id
 * @returns Promise<TreeNode[]>
 */
export const getTreeNodes = async (treeId: string): Promise<TreeNode[]> => {
  try {
    const userId = await assertAuthenticated()
    IdSchema.parse(treeId)

    const hasAccess = await db.treeAccess.findFirst({ where: { treeId, userId } })
    if (!hasAccess) return []

    return await db.treeNode.findMany({ where: { treeId } })
  } catch (error) {
    Sentry.captureException(error, { tags: { action: 'getTreeNodes' } })
    return []
  }
}

export type ShareTokenTtlDays = 1 | 7 | 30

interface ShareTokenResult {
  error: boolean
  message?: string
  token?: string
  expiresAt?: Date
}

interface JoinResult {
  error: boolean
  message?: string
  slug?: string
  alreadyMember?: boolean
}

interface ShareLink {
  token: string
  expiresAt: Date
}

/**
 * Generate (or rotate) a share token for a tree.
 * Auth required. ADMIN or EDITOR only.
 * Overwriting the token implicitly invalidates the previous one.
 */
export const generateShareToken = async (
  treeId: string,
  ttlDays: ShareTokenTtlDays
): Promise<ShareTokenResult> => {
  try {
    if (ttlDays !== 1 && ttlDays !== 7 && ttlDays !== 30)
      return { error: true, message: 'error-invalid-ttl' }

    const userId = await assertAuthenticated()
    await assertRole(treeId, userId)
    await assertTreeWritable(treeId)

    const token = crypto.randomBytes(24).toString('base64url')
    const expiresAt = new Date(Date.now() + ttlDays * 86_400_000)

    const tree = await db.tree.update({
      where: { id: treeId },
      data: { shareToken: token, shareTokenExpiresAt: expiresAt },
    })

    await db.activityLog.create({
      data: {
        treeId,
        createdBy: userId,
        action: 'SHARE_TOKEN_GENERATED',
        entityId: treeId,
        metadata: { ttlDays, expiresAt: expiresAt.toISOString() },
      },
    })

    revalidatePath('/trees')
    revalidatePath(`/trees/${tree.slug}`)

    return { error: false, token, expiresAt }
  } catch (e) {
    const message = getActionErrorMessage(e)
    if (isTreeWriteError(e)) return { error: true, message }
    if (message === 'unauthenticated') return { error: true, message: 'unauthenticated' }
    Sentry.captureException(e, { tags: { action: 'generateShareToken' } })
    return { error: true, message: 'error' }
  }
}

export const getShareLink = async (treeId: string): Promise<ShareLink | null> => {
  try {
    const userId = await assertAuthenticated()
    await assertRole(treeId, userId)

    const tree = await db.tree.findUnique({
      where: { id: treeId },
      select: { shareToken: true, shareTokenExpiresAt: true },
    })

    if (!tree?.shareToken || !tree.shareTokenExpiresAt) return null
    if (tree.shareTokenExpiresAt.getTime() < Date.now()) return null

    return { token: tree.shareToken, expiresAt: tree.shareTokenExpiresAt }
  } catch (e) {
    Sentry.captureException(e, { tags: { action: 'getShareLink' } })
    return null
  }
}

/**
 * Join a tree via share token. Auth required.
 * Creates TreeAccess with VIEWER role if one doesn't already exist.
 * Never demotes an existing member. Idempotent under race via P2002 catch.
 */
export const joinTreeViaShareToken = async (token: string): Promise<JoinResult> => {
  try {
    const userId = await assertAuthenticated()
    // an object such as { not: null } would match any shared tree
    if (!IdSchema.safeParse(token).success)
      return { error: true, message: 'error-share-token-invalid' }

    const tree = await db.tree.findFirst({
      where: { shareToken: token },
      select: { id: true, slug: true, shareTokenExpiresAt: true },
    })
    if (!tree) return { error: true, message: 'error-share-token-invalid' }

    if (!tree.shareTokenExpiresAt || tree.shareTokenExpiresAt.getTime() < Date.now())
      return { error: true, message: 'error-share-token-expired' }

    let alreadyMember = false
    try {
      await db.treeAccess.create({ data: { treeId: tree.id, userId, role: 'VIEWER' } })

      const user = await db.user.findUnique({ where: { id: userId }, select: { name: true } })
      await db.activityLog.create({
        data: {
          treeId: tree.id,
          createdBy: userId,
          action: 'MEMBER_JOINED_VIA_SHARE',
          entityId: userId,
          metadata: { joinedName: user?.name ?? null },
        },
      })
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        alreadyMember = true
      } else throw e
    }

    revalidatePath('/')
    revalidatePath('/trees')

    return { error: false, slug: tree.slug, alreadyMember }
  } catch (e) {
    if (getActionErrorMessage(e) === 'unauthenticated')
      return { error: true, message: 'unauthenticated' }
    Sentry.captureException(e, { tags: { action: 'joinTreeViaShareToken' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Create a Union. Returns the union id (or the existing one if a matching
 * union is already present).
 */
export const createUnion = async (
  values: z.infer<typeof CreateUnionSchema>
): Promise<TreeResult & { unionId?: string }> => {
  try {
    CreateUnionSchema.parse(values)
    const userId = await assertAuthenticated()
    await assertRole(values.treeId, userId)
    await assertTreeWritable(values.treeId)

    if (values.spouseBId && values.spouseAId === values.spouseBId)
      return { error: true, message: 'error-cannot-connect-to-self' }

    const spouseIds = [values.spouseAId, values.spouseBId].filter(Boolean) as string[]
    const spouses = await db.treeNode.findMany({
      where: { id: { in: spouseIds }, treeId: values.treeId },
    })
    if (spouses.length !== spouseIds.length)
      return { error: true, message: 'error-nodes-not-found' }
    const lifeDateError = getUnionLifeDateError(spouses, values)
    if (lifeDateError) return { error: true, message: lifeDateError }

    const [spouseAId, spouseBId] = values.spouseBId
      ? [values.spouseAId, values.spouseBId].sort()
      : [values.spouseAId, null]

    const existing = await db.union.findFirst({
      where: {
        treeId: values.treeId,
        OR: spouseBId
          ? [
              { spouseAId, spouseBId },
              { spouseAId: spouseBId, spouseBId: spouseAId },
            ]
          : [{ spouseAId, spouseBId: null }],
      },
    })
    if (existing) return { error: false, unionId: existing.id }

    if (spouseBId && (await hasReachedMarriageLimit(values.treeId, [spouseAId, spouseBId])))
      return { error: true, message: 'error-member-has-max-marriages' }

    const union = await db.union.create({
      data: {
        treeId: values.treeId,
        spouseAId,
        spouseBId,
        marriedAt: values.marriedAt ?? null,
        divorcedAt: values.divorcedAt ?? null,
        place: values.place ?? null,
      },
    })

    const spouseAName = spouses.find((s) => s.id === spouseAId)?.fullName ?? null
    const spouseBName = spouseBId
      ? (spouses.find((s) => s.id === spouseBId)?.fullName ?? null)
      : null

    await db.activityLog.create({
      data: {
        treeId: values.treeId,
        createdBy: userId,
        action: 'UNION_CREATED',
        entityId: union.id,
        metadata: {
          spouseAId,
          spouseBId,
          spouseAName,
          spouseBName,
          marriedAt: union.marriedAt?.toISOString() ?? null,
          divorcedAt: union.divorcedAt?.toISOString() ?? null,
          place: union.place ?? null,
        },
      },
    })

    revalidatePath('/')
    revalidatePath('/trees')
    revalidatePath(`/trees/${values.treeId}`)

    return { error: false, unionId: union.id }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    Sentry.captureException(e, { tags: { action: 'createUnion' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Update an existing Union's spouses and/or metadata.
 */
export const updateUnion = async (
  values: z.infer<typeof UpdateUnionSchema>
): Promise<TreeResult> => {
  try {
    UpdateUnionSchema.parse(values)
    const userId = await assertAuthenticated()
    await assertRole(values.treeId, userId)
    await assertTreeWritable(values.treeId)

    if (values.spouseBId && values.spouseAId === values.spouseBId)
      return { error: true, message: 'error-cannot-connect-to-self' }

    const union = await db.union.findFirst({
      where: { id: values.id, treeId: values.treeId },
      include: {
        spouseA: { select: { fullName: true } },
        spouseB: { select: { fullName: true } },
      },
    })
    if (!union) return { error: true, message: 'error-union-not-found' }

    const [spouseAId, spouseBId] = values.spouseBId
      ? [values.spouseAId, values.spouseBId].sort()
      : [values.spouseAId, null]

    const newSpouseIds = [spouseAId, spouseBId].filter(Boolean) as string[]
    const newSpouses = await db.treeNode.findMany({
      where: { id: { in: newSpouseIds }, treeId: values.treeId },
      select: { id: true, fullName: true, birthDate: true, deathDate: true },
    })
    if (newSpouses.length !== newSpouseIds.length)
      return { error: true, message: 'error-nodes-not-found' }
    const lifeDateError = getUnionLifeDateError(newSpouses, values)
    if (lifeDateError) return { error: true, message: lifeDateError }

    if (
      spouseBId &&
      (await hasReachedMarriageLimit(values.treeId, [spouseAId, spouseBId], union.id))
    )
      return { error: true, message: 'error-member-has-max-marriages' }

    await db.union.update({
      where: { id: union.id },
      data: {
        spouseAId,
        spouseBId,
        marriedAt: values.marriedAt ?? null,
        divorcedAt: values.divorcedAt ?? null,
        place: values.place ?? null,
      },
    })

    const spouseAName = newSpouses.find((s) => s.id === spouseAId)?.fullName ?? null
    const spouseBName = spouseBId
      ? (newSpouses.find((s) => s.id === spouseBId)?.fullName ?? null)
      : null

    const prevData = {
      spouseA: union.spouseA?.fullName ?? null,
      spouseB: union.spouseB?.fullName ?? null,
      marriedAt: union.marriedAt,
      divorcedAt: union.divorcedAt,
      place: union.place,
    }
    const newData = {
      spouseA: spouseAName,
      spouseB: spouseBName,
      marriedAt: values.marriedAt ?? null,
      divorcedAt: values.divorcedAt ?? null,
      place: values.place ?? null,
    }
    const changes = getChanges(prevData, newData, [
      'spouseA',
      'spouseB',
      'marriedAt',
      'divorcedAt',
      'place',
    ])

    if (changes)
      await db.activityLog.create({
        data: {
          treeId: values.treeId,
          createdBy: userId,
          action: 'UNION_UPDATED',
          entityId: union.id,
          metadata: { spouseAId, spouseBId, spouseAName, spouseBName, changes },
        },
      })

    revalidatePath('/')
    revalidatePath('/trees')
    revalidatePath(`/trees/${values.treeId}`)

    return { error: false }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    Sentry.captureException(e, { tags: { action: 'updateUnion' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Delete a Union together with the SPOUSE edge between its partners.
 * Children drawn under it are detached (childOfUnionId and parent links to the
 * partners removed) unless `deleteChildren` is set, in which case the child members are deleted too. All DB work runs
 * in a single transaction.
 */
export const deleteUnion = async (
  id: string,
  treeId: string,
  opts?: { deleteChildren?: boolean }
): Promise<TreeResult> => {
  try {
    const userId = await assertAuthenticated()
    await assertRole(treeId, userId)
    await assertTreeWritable(treeId)

    IdSchema.parse(id)
    const union = await db.union.findFirst({
      where: { id, treeId },
      include: {
        spouseA: { select: { fullName: true } },
        spouseB: { select: { fullName: true } },
      },
    })
    if (!union) return { error: true, message: 'error-union-not-found' }

    const fileKeys = await db.$transaction(async (tx) => {
      const { nodes, edges, unions } = await getTreeRelations(tx, treeId)
      const childIds = getUnionChildIds(id, nodes, edges, unions)
      const children = nodes.filter((node) => childIds.includes(node.id))

      if (union.spouseBId)
        await tx.treeEdge.deleteMany({
          where: {
            treeId,
            type: 'SPOUSE',
            OR: [
              { fromNodeId: union.spouseAId, toNodeId: union.spouseBId },
              { fromNodeId: union.spouseBId, toNodeId: union.spouseAId },
            ],
          },
        })

      const keys: string[] = []
      if (opts?.deleteChildren) {
        for (const child of children)
          keys.push(
            ...(await removeNodeInTransaction(tx, {
              nodeId: child.id,
              treeId,
              userId,
              nodeName: child.fullName,
            }))
          )
      } else if (childIds.length > 0) {
        const spouseIds = [union.spouseAId, union.spouseBId].filter((s): s is string => !!s)
        await removeParentLinks(tx, treeId, childIds, spouseIds)
      }
      // also clears stale ids on children that are drawn elsewhere or were not deleted
      await tx.treeNode.updateMany({
        where: {
          treeId,
          OR: [{ childOfUnionId: id }, { id: { in: opts?.deleteChildren ? [] : childIds } }],
        },
        data: { childOfUnionId: null },
      })

      await tx.union.delete({ where: { id } })

      await tx.activityLog.create({
        data: {
          treeId,
          createdBy: userId,
          action: 'UNION_DELETED',
          entityId: id,
          metadata: {
            spouseAId: union.spouseAId,
            spouseBId: union.spouseBId,
            spouseAName: union.spouseA?.fullName ?? null,
            spouseBName: union.spouseB?.fullName ?? null,
            marriedAt: union.marriedAt?.toISOString() ?? null,
            divorcedAt: union.divorcedAt?.toISOString() ?? null,
            place: union.place ?? null,
            deletedChildIds: opts?.deleteChildren ? children.map((c) => c.id) : [],
          },
        },
      })

      return keys
    }, TRANSACTION_OPTIONS)
    await cleanupS3Files(fileKeys, 'deleteUnion')

    revalidatePath('/')
    revalidatePath('/trees')
    revalidatePath(`/trees/${treeId}`)

    return { error: false }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    Sentry.captureException(e, { tags: { action: 'deleteUnion' } })
    return { error: true, message: 'error' }
  }
}

/**
 * Set (or clear) a child's childOfUnionId. `unionId: null` detaches the child
 * from the union it is drawn under, including its parent links to the partners.
 */
export const attachChildToUnion = async (
  values: z.infer<typeof AttachChildToUnionSchema>
): Promise<TreeResult> => {
  try {
    AttachChildToUnionSchema.parse(values)
    const userId = await assertAuthenticated()
    await assertRole(values.treeId, userId)
    await assertTreeWritable(values.treeId)

    const child = await db.treeNode.findFirst({
      where: { id: values.childNodeId, treeId: values.treeId },
    })
    if (!child) return { error: true, message: 'error-node-not-found' }

    if (values.unionId) {
      const union = await db.union.findFirst({
        where: { id: values.unionId, treeId: values.treeId },
      })
      if (!union) return { error: true, message: 'error-union-not-found' }
    }

    await db.$transaction(async (tx) => {
      if (!values.unionId) {
        const { nodes, edges, unions } = await getTreeRelations(tx, values.treeId)
        const drawnUnionId =
          inferChildOfUnionFromEdges(nodes, edges, unions).get(child.id) ?? child.childOfUnionId
        const union = unions.find((u) => u.id === drawnUnionId)
        if (union) {
          const spouseIds = [union.spouseAId, union.spouseBId].filter((s): s is string => !!s)
          await removeParentLinks(tx, values.treeId, [child.id], spouseIds)
        }
      }

      await tx.treeNode.update({
        where: { id: child.id },
        data: { childOfUnionId: values.unionId },
      })
    }, TRANSACTION_OPTIONS)

    revalidatePath('/')
    revalidatePath('/trees')
    revalidatePath(`/trees/${values.treeId}`)

    return { error: false }
  } catch (e) {
    if (isTreeWriteError(e)) return { error: true, message: getActionErrorMessage(e) }
    Sentry.captureException(e, { tags: { action: 'attachChildToUnion' } })
    return { error: true, message: 'error' }
  }
}
