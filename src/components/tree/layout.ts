import { Node, Edge, NodeChange, Position } from 'reactflow'

import { Tree, TreeEdge, TreeNode, Union } from '@/types'

import { inferChildOfUnionFromEdges } from '@/utils/child-of-union'

import { ocean } from '@/styles/colors'

const nodeWidth = 208
const nodeHeight = 80

const coupleNodeWidth = 2
const coupleNodeHeight = 2

const generationYStep = nodeHeight + 160

const siblingGap = 48
const unionGap = 120
const subtreeGap = 120

// how far a marriage button sits from a spouse's centre, clear of the bottom handle
const buttonOffset = 64
// horizontal child lines, measured down from the couple point
const busOffset = 28
const busStep = 18
const busLanes = 4

const COUPLE_ID_PREFIX = 'couple:'

const makeCoupleId = (unionId: string) => `${COUPLE_ID_PREFIX}${unionId}`

const isCoupleId = (id: string) => id.startsWith(COUPLE_ID_PREFIX)

type Pair = [string, string]

/** Who is married to whom, among the given people. Order follows `pairs`. */
function partnersOf(pairs: Pair[], present: Set<string>): Map<string, Set<string>> {
  const partners = new Map<string, Set<string>>()
  const add = (a: string, b: string) => {
    if (!partners.has(a)) partners.set(a, new Set())
    partners.get(a)!.add(b)
  }
  for (const [a, b] of pairs) {
    if (a === b || !present.has(a) || !present.has(b)) continue
    add(a, b)
    add(b, a)
  }
  return partners
}

/** Everyone connected by marriage shares one member list: one card. */
function marriageGroups(ids: string[], partners: Map<string, Set<string>>): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const start of [...partners.keys(), ...ids]) {
    if (groups.has(start)) continue
    const members = [start]
    groups.set(start, members)
    for (const id of members) {
      for (const other of partners.get(id) ?? []) {
        if (groups.has(other)) continue
        groups.set(other, members)
        members.push(other)
      }
    }
  }
  return groups
}

/**
 * The spouse whose own cell a marriage hangs from: the one with fewer
 * marriages. Null when neither does, i.e. it hangs from between them.
 */
function marriageCell(a: string, b: string, partners: Map<string, Set<string>>): string | null {
  const diff = (partners.get(a)?.size ?? 0) - (partners.get(b)?.size ?? 0)
  return diff < 0 ? a : diff > 0 ? b : null
}

function getNodeWidth(node: Node): number {
  if (isCoupleId(node.id) || node.type === 'COUPLE') return coupleNodeWidth

  const name = node.data?.node?.fullName || node.data?.node?.name || ''
  if (name.length <= 15) {
    const charWidth = 9
    const padding = 80
    const estimatedWidth = Math.max(nodeWidth, name.length * charWidth + padding)
    return Math.min(estimatedWidth, nodeWidth)
  }

  return nodeWidth
}

export function computeGenerations(
  nodes: TreeNode[],
  edges: TreeEdge[],
  unions: Union[]
): Map<string, number> {
  const gen = new Map<string, number>()
  const parentsOf = new Map<string, Set<string>>()

  const addParent = (childId: string, parentId: string) => {
    if (!parentsOf.has(childId)) parentsOf.set(childId, new Set())
    parentsOf.get(childId)!.add(parentId)
  }

  for (const e of edges) {
    if (e.type !== 'PARENT' && e.type !== 'CHILD') continue
    const parentId = e.type === 'PARENT' ? e.fromNodeId : e.toNodeId
    const childId = e.type === 'PARENT' ? e.toNodeId : e.fromNodeId
    addParent(childId, parentId)
  }

  const unionById = new Map<string, Union>()
  for (const u of unions) unionById.set(u.id, u)

  for (const n of nodes) {
    if (!n.childOfUnionId) continue
    const u = unionById.get(n.childOfUnionId)
    if (!u) continue
    addParent(n.id, u.spouseAId)
    if (u.spouseBId) addParent(n.id, u.spouseBId)
  }

  const spouseParent = new Map<string, string>()
  const findRoot = (id: string): string => {
    let r = id
    while (spouseParent.get(r) && spouseParent.get(r) !== r) r = spouseParent.get(r)!
    while (id !== r) {
      const next = spouseParent.get(id)!
      spouseParent.set(id, r)
      id = next
    }
    return r
  }
  const unite = (a: string, b: string) => {
    if (!spouseParent.has(a)) spouseParent.set(a, a)
    if (!spouseParent.has(b)) spouseParent.set(b, b)
    const ra = findRoot(a)
    const rb = findRoot(b)
    if (ra !== rb) spouseParent.set(ra, rb)
  }
  for (const u of unions) {
    if (u.spouseBId) unite(u.spouseAId, u.spouseBId)
  }
  for (const e of edges) {
    if (e.type === 'SPOUSE') unite(e.fromNodeId, e.toNodeId)
  }

  for (const n of nodes) gen.set(n.id, 0)

  const maxIters = nodes.length + 4
  let changed = true
  let iters = 0
  while (changed && iters++ < maxIters) {
    changed = false

    for (const n of nodes) {
      const parents = parentsOf.get(n.id)
      if (!parents || parents.size === 0) continue
      let maxParentGen = 0
      for (const p of parents) maxParentGen = Math.max(maxParentGen, gen.get(p) ?? 0)
      const next = maxParentGen + 1
      if ((gen.get(n.id) ?? 0) < next) {
        gen.set(n.id, next)
        changed = true
      }
    }

    const clusters = new Map<string, string[]>()
    for (const id of spouseParent.keys()) {
      const root = findRoot(id)
      if (!clusters.has(root)) clusters.set(root, [])
      clusters.get(root)!.push(id)
    }
    for (const members of clusters.values()) {
      let maxGen = 0
      for (const id of members) maxGen = Math.max(maxGen, gen.get(id) ?? 0)
      for (const id of members) {
        if ((gen.get(id) ?? 0) < maxGen) {
          gen.set(id, maxGen)
          changed = true
        }
      }
    }
  }

  return gen
}

/**
 * Calculate which nodes should be visible based on focus node and generation depth
 * @param allNodes {TreeNode[]} - All nodes in the tree
 * @param allEdges {TreeEdge[]} - All edges in the tree
 * @param allUnions {Union[]} - All unions in the tree
 * @param focusOnNode {string | null} - Node id to focus on
 * @param generationsUp {number} - Number of generations to show above focus node
 * @param generationsDown {number} - Number of generations to show below focus node
 * @param expandedNodes {Set<string>} - Set of node ids that are expanded
 */
export function getVisibleNodesAndEdges(
  allNodes: TreeNode[],
  allEdges: TreeEdge[],
  allUnions: Union[],
  focusOnNode: string | null,
  generationsUp: number = 2,
  generationsDown: number = 2,
  expandedNodes: Set<string> = new Set()
): {
  nodes: TreeNode[]
  edges: TreeEdge[]
  unions: Union[]
  hiddenCounts: Map<string, { parents: number; children: number }>
} {
  if (!focusOnNode || allNodes.length === 0)
    return {
      nodes: allNodes,
      edges: allEdges,
      unions: allUnions,
      hiddenCounts: new Map(),
    }

  const visible = new Set<string>([focusOnNode])
  const hiddenCounts = new Map<string, { parents: number; children: number }>()

  const getParents = (nodeId: string): string[] =>
    allEdges.filter((e) => e.toNodeId === nodeId && e.type !== 'SPOUSE').map((e) => e.fromNodeId)

  const getChildren = (nodeId: string): string[] =>
    allEdges.filter((e) => e.fromNodeId === nodeId && e.type !== 'SPOUSE').map((e) => e.toNodeId)

  const getSpouses = (nodeId: string): string[] => {
    const fromUnions = allUnions
      .filter((u) => u.spouseAId === nodeId || u.spouseBId === nodeId)
      .flatMap((u) =>
        [u.spouseAId, u.spouseBId].filter((id): id is string => !!id && id !== nodeId)
      )
    const fromEdges = allEdges
      .filter((e) => e.type === 'SPOUSE' && (e.fromNodeId === nodeId || e.toNodeId === nodeId))
      .map((e) => (e.fromNodeId === nodeId ? e.toNodeId : e.fromNodeId))
    return Array.from(new Set([...fromUnions, ...fromEdges]))
  }

  let currentLevel = [focusOnNode]
  for (let i = 0; i < generationsUp; i++) {
    const nextLevel: string[] = []
    currentLevel.forEach((nodeId) => {
      const parents = getParents(nodeId)
      parents.forEach((p) => {
        visible.add(p)
        nextLevel.push(p)
        getSpouses(p).forEach((s) => visible.add(s))
      })
    })
    currentLevel = nextLevel
  }

  currentLevel = [focusOnNode]
  for (let i = 0; i < generationsDown; i++) {
    const nextLevel: string[] = []
    currentLevel.forEach((nodeId) => {
      const isExpanded = expandedNodes.has(nodeId)
      const children = getChildren(nodeId)

      children.forEach((c) => {
        if (isExpanded || i < generationsDown - 1) {
          visible.add(c)
          nextLevel.push(c)
        }
      })
    })
    currentLevel = nextLevel
  }

  getSpouses(focusOnNode).forEach((s) => visible.add(s))

  visible.forEach((nodeId) => {
    const allParents = getParents(nodeId)
    const visibleParents = allParents.filter((p) => visible.has(p))
    const hiddenParents = allParents.length - visibleParents.length

    const allChildren = getChildren(nodeId)
    const visibleChildren = allChildren.filter((c) => visible.has(c))
    const hiddenChildren = allChildren.length - visibleChildren.length

    if (hiddenParents > 0 || hiddenChildren > 0)
      hiddenCounts.set(nodeId, { parents: hiddenParents, children: hiddenChildren })
  })

  const visibleNodes = allNodes.filter((n) => visible.has(n.id))
  const visibleEdges = allEdges.filter((e) => visible.has(e.fromNodeId) && visible.has(e.toNodeId))
  const visibleUnions = allUnions.filter(
    (u) => visible.has(u.spouseAId) || (u.spouseBId && visible.has(u.spouseBId))
  )

  return { nodes: visibleNodes, edges: visibleEdges, unions: visibleUnions, hiddenCounts }
}

export function familyTreeLayout(
  persons: TreeNode[],
  unions: Union[],
  generations: Map<string, number>,
  widthOf: Map<string, number>,
  spouseLinks: Pair[] = []
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>()
  if (persons.length === 0) return positions

  const personById = new Map<string, TreeNode>(persons.map((p) => [p.id, p]))
  const unionById = new Map<string, Union>(unions.map((u) => [u.id, u]))
  const present = new Set(personById.keys())

  const childrenOfUnion = new Map<string, string[]>()
  for (const p of persons) {
    if (!p.childOfUnionId) continue
    if (!unionById.has(p.childOfUnionId)) continue
    if (!childrenOfUnion.has(p.childOfUnionId)) childrenOfUnion.set(p.childOfUnionId, [])
    childrenOfUnion.get(p.childOfUnionId)!.push(p.id)
  }
  for (const [, ids] of childrenOfUnion) {
    ids.sort((a, b) => {
      const pa = personById.get(a)
      const pb = personById.get(b)
      const da = pa?.birthDate ? new Date(pa.birthDate).getTime() : Number.POSITIVE_INFINITY
      const db = pb?.birthDate ? new Date(pb.birthDate).getTime() : Number.POSITIVE_INFINITY
      if (da !== db) return da - db
      const ca = pa?.createdAt ? new Date(pa.createdAt).getTime() : 0
      const cb = pb?.createdAt ? new Date(pb.createdAt).getTime() : 0
      return ca - cb
    })
  }

  const widthForPerson = (id: string) => widthOf.get(id) ?? nodeWidth

  const unionIds = new Set(unions.map((u) => u.id))

  const inOrder = (list: TreeNode[]) =>
    [...list].sort((a, b) => {
      const ga = generations.get(a.id) ?? 0
      const gb = generations.get(b.id) ?? 0
      if (ga !== gb) return ga - gb
      const da = a.birthDate ? new Date(a.birthDate).getTime() : Number.POSITIVE_INFINITY
      const db = b.birthDate ? new Date(b.birthDate).getTime() : Number.POSITIVE_INFINITY
      return da - db
    })
  const rootsInOrder = inOrder(persons)
  const rootSortIndex = new Map(
    rootsInOrder
      .filter((p) => !p.childOfUnionId || !unionIds.has(p.childOfUnionId))
      .map((r, i) => [r.id, i])
  )

  const rootAncestorOf = (personId: string): string | null => {
    let cur: string | null = personId
    const seen = new Set<string>()
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      const node = personById.get(cur)
      if (!node?.childOfUnionId || !unionIds.has(node.childOfUnionId)) return cur
      const u = unionById.get(node.childOfUnionId)!
      cur = u.spouseAId
    }
    return cur
  }

  const partners = partnersOf(
    [
      ...unions.flatMap((u): Pair[] => (u.spouseBId ? [[u.spouseAId, u.spouseBId]] : [])),
      ...spouseLinks,
    ],
    present
  )
  const groupOf = marriageGroups([...present], partners)

  const unionsOfGroup = new Map<string[], Union[]>()
  for (const u of unions) {
    const member = [u.spouseAId, u.spouseBId].find((id) => !!id && present.has(id))
    if (!member) continue
    const group = groupOf.get(member)!
    if (!unionsOfGroup.has(group)) unionsOfGroup.set(group, [])
    unionsOfGroup.get(group)!.push(u)
  }

  // parents that are on the canvas, and not part of this very marriage group
  const hasParents = (id: string) => {
    const u = unionById.get(personById.get(id)?.childOfUnionId ?? '')
    const parent = u && [u.spouseAId, u.spouseBId].find((p) => !!p && present.has(p))
    return !!parent && groupOf.get(parent) !== groupOf.get(id)
  }
  const familyIndex = (id: string) => rootSortIndex.get(rootAncestorOf(id) ?? '') ?? -1

  // Each group is laid out once, under the parents of one member (its anchor):
  // the one from the right-most family, so a married-in spouse follows them.
  const anchorOf = new Map<string[], string>()
  for (const group of new Set(groupOf.values())) {
    const byMarriages = [...group].sort(
      (a, b) => (partners.get(b)?.size ?? 0) - (partners.get(a)?.size ?? 0)
    )
    const withParents = byMarriages.filter(hasParents)
    withParents.sort((a, b) => familyIndex(b) - familyIndex(a))
    anchorOf.set(group, withParents[0] ?? byMarriages[0])
  }

  // left-to-right order of the cells in a group's card
  const rowOf = (group: string[]): string[] => {
    if (group.length === 1) return group
    const anchor = anchorOf.get(group)!
    if (group.length === 2) {
      const other = group.find((id) => id !== anchor)!
      // the spouse whose family sits further left goes on the left
      const flip =
        hasParents(anchor) && hasParents(other) && familyIndex(other) < familyIndex(anchor)
      return flip ? [other, anchor] : [anchor, other]
    }
    // first spouse, the much-married person, then the other spouses in order
    const hub = group.reduce((best, id) =>
      partners.get(id)!.size > partners.get(best)!.size ? id : best
    )
    const seen = new Set([hub])
    const chain = (id: string): string[] => {
      if (seen.has(id)) return []
      seen.add(id)
      return [id, ...[...partners.get(id)!].flatMap(chain)]
    }
    const [first, ...rest] = [...partners.get(hub)!]
    const left = chain(first).reverse()
    return [...left, hub, ...rest.flatMap(chain)]
  }

  // A Contour captures a subtree's horizontal footprint per generation Y, so
  // packing only shifts by the max overlap on shared rows; narrow top rows
  // can tuck into the empty space beside a sibling's wider descendants.
  // placeSubtree returns LOCAL coords; the forest pass translates them.
  type Contour = Map<number, { left: number; right: number }>

  const makeRangeContour = (y: number, left: number, right: number): Contour =>
    new Map([[y, { left, right }]])

  const shiftContour = (c: Contour, dx: number): Contour => {
    const out: Contour = new Map()
    for (const [y, r] of c) out.set(y, { left: r.left + dx, right: r.right + dx })
    return out
  }

  const mergeContour = (a: Contour, b: Contour): Contour => {
    const out: Contour = new Map()
    for (const [y, r] of a) out.set(y, { left: r.left, right: r.right })
    for (const [y, r] of b) {
      const existing = out.get(y)
      if (!existing) out.set(y, { left: r.left, right: r.right })
      else
        out.set(y, {
          left: Math.min(existing.left, r.left),
          right: Math.max(existing.right, r.right),
        })
    }
    return out
  }

  const minShiftToAvoidOverlap = (prev: Contour, next: Contour, gap: number): number => {
    let shift = 0
    for (const [y, nextRange] of next) {
      const prevRange = prev.get(y)
      if (!prevRange) continue
      const required = prevRange.right + gap - nextRange.left
      if (required > shift) shift = required
    }
    return shift
  }

  interface SubtreeLayout {
    positions: Map<string, { x: number; y: number }>
    contour: Contour
  }

  const shiftLayout = (layout: SubtreeLayout, dx: number): SubtreeLayout => {
    const newPositions = new Map<string, { x: number; y: number }>()
    for (const [id, p] of layout.positions) newPositions.set(id, { x: p.x + dx, y: p.y })
    return { positions: newPositions, contour: shiftContour(layout.contour, dx) }
  }

  const packSubtrees = (
    subtrees: SubtreeLayout[],
    gap: number
  ): { positions: Map<string, { x: number; y: number }>; contour: Contour; offsets: number[] } => {
    const positions = new Map<string, { x: number; y: number }>()
    let contour: Contour = new Map()
    const offsets: number[] = []

    subtrees.forEach((s, idx) => {
      const shift = idx === 0 ? 0 : minShiftToAvoidOverlap(contour, s.contour, gap)
      offsets.push(shift)
      const shifted = idx === 0 ? s : shiftLayout(s, shift)
      for (const [id, p] of shifted.positions) positions.set(id, p)
      contour = idx === 0 ? shifted.contour : mergeContour(contour, shifted.contour)
    })

    return { positions, contour, offsets }
  }

  const placed = new Set<string[]>()

  const placeGroup = (group: string[]): SubtreeLayout => {
    placed.add(group)

    const rowIds = rowOf(group)
    const personY = (generations.get(rowIds[0]) ?? 0) * generationYStep
    const offsets: number[] = []
    let rowWidth = 0
    for (const id of rowIds) {
      offsets.push(rowWidth)
      rowWidth += widthForPerson(id)
    }
    const centreOf = (id: string) => offsets[rowIds.indexOf(id)] + widthForPerson(id) / 2

    // children are packed in the same left-to-right order as their parents
    const lineX = (u: Union) => {
      const [a, b] = [u.spouseAId, u.spouseBId].map((id) =>
        id && present.has(id) ? id : undefined
      )
      if (!a || !b) return centreOf((a ?? b)!)
      const cell = marriageCell(a, b, partners)
      return cell ? centreOf(cell) : (centreOf(a) + centreOf(b)) / 2
    }
    const unionLayouts = [...(unionsOfGroup.get(group) ?? [])]
      .sort((a, b) => lineX(a) - lineX(b))
      .map((u) => {
        const subtrees: SubtreeLayout[] = []
        for (const childId of childrenOfUnion.get(u.id) ?? []) {
          const childGroup = groupOf.get(childId)!
          // a child married into another family is placed there instead
          if (anchorOf.get(childGroup) !== childId || placed.has(childGroup)) continue
          subtrees.push(placeGroup(childGroup))
        }
        return packSubtrees(subtrees, siblingGap)
      })
    const children = packSubtrees(unionLayouts, unionGap)

    let rowStart = 0
    if (children.contour.size > 0) {
      const childRange = children.contour.get(Math.min(...children.contour.keys()))!
      rowStart = (childRange.left + childRange.right) / 2 - rowWidth / 2
    }

    const local = new Map<string, { x: number; y: number }>(children.positions)
    rowIds.forEach((id, i) => local.set(id, { x: rowStart + offsets[i], y: personY }))

    let minX = Number.POSITIVE_INFINITY
    for (const [, p] of local) if (p.x < minX) minX = p.x

    return shiftLayout(
      {
        positions: local,
        contour: mergeContour(
          makeRangeContour(personY, rowStart, rowStart + rowWidth),
          children.contour
        ),
      },
      -minX
    )
  }

  const rootGroups: string[][] = []
  for (const p of rootsInOrder) {
    const group = groupOf.get(p.id)!
    if (anchorOf.get(group) === p.id && !hasParents(p.id)) rootGroups.push(group)
  }
  const forestPack = packSubtrees(rootGroups.map(placeGroup), subtreeGap)
  for (const [id, p] of forestPack.positions) positions.set(id, p)

  let tailX = 0
  for (const [, p] of positions) if (p.x > tailX) tailX = p.x
  for (const [, r] of forestPack.contour) if (r.right > tailX) tailX = r.right
  tailX += subtreeGap

  // groups unreachable from any root (contradictory parent links)
  for (const p of persons) {
    const group = groupOf.get(p.id)!
    if (placed.has(group)) continue
    const shifted = shiftLayout(placeGroup(group), tailX)
    for (const [id, pp] of shifted.positions) positions.set(id, pp)
    for (const [, r] of shifted.contour) if (r.right > tailX) tailX = r.right
    tailX += subtreeGap
  }

  return positions
}

/**
 * Compute final node positions and edge styling. Uses the custom
 * family-tree layout; dagre is no longer involved.
 */
export function computedLayout(nodes: Node[], edges: Edge[]): { nodes: Node[]; edges: Edge[] } {
  const treeNodes: Node[] = []
  const coupleNodes: Node[] = []
  for (const n of nodes) {
    if (n.type === 'COUPLE' || isCoupleId(n.id)) coupleNodes.push(n)
    else treeNodes.push(n)
  }

  const persons: TreeNode[] = treeNodes
    .map((n) => n.data?.node as TreeNode | undefined)
    .filter((p): p is TreeNode => !!p)

  const unions: Union[] = coupleNodes
    .map((cn) => {
      const d = cn.data
      if (!d?.unionId || !d.spouseAId) return null
      return {
        id: d.unionId,
        treeId: persons[0]?.treeId ?? '',
        spouseAId: d.spouseAId,
        spouseBId: d.spouseBId ?? null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      } as Union
    })
    .filter((u): u is Union => !!u)

  const generations = new Map<string, number>()
  for (const n of treeNodes) {
    const g = n.data?.generation
    if (typeof g === 'number') generations.set(n.id, g)
  }

  const widthMap = new Map<string, number>()
  for (const n of treeNodes) widthMap.set(n.id, getNodeWidth(n))

  const isSpouse = (e: Edge) => e.data?.type === 'SPOUSE' || e.type === 'SPOUSE'
  const spouseLinks = edges.filter(isSpouse).map((e): Pair => [e.source, e.target])

  const layout = familyTreeLayout(persons, unions, generations, widthMap, spouseLinks)

  const partners = partnersOf(spouseLinks, new Set(widthMap.keys()))
  const groups = marriageGroups([...widthMap.keys()], partners)
  const cardOf = new Map<string, string[]>()
  for (const group of new Set(groups.values())) {
    if (group.length < 2) continue
    const row = [...group].sort((a, b) => layout.get(a)!.x - layout.get(b)!.x)
    for (const id of row) cardOf.set(id, row)
  }

  const positionedNodes: Node[] = nodes.map((node) => {
    const isCouple = node.type === 'COUPLE' || isCoupleId(node.id)
    if (isCouple) {
      // positionCoupleNodes assigns final X/Y downstream
      const { spouseAId, spouseBId } = node.data ?? {}
      return {
        ...node,
        data: { ...node.data, cellId: marriageCell(spouseAId, spouseBId, partners) },
        draggable: false,
        selectable: false,
        targetPosition: Position.Top,
        sourcePosition: Position.Bottom,
        position: node.position ?? { x: 0, y: 0 },
        style: { ...node.style, zIndex: 0 },
      }
    }
    const pos = layout.get(node.id)
    if (!pos) return node
    const row = cardOf.get(node.id)
    const data = row
      ? {
          ...node.data,
          groupIds: row,
          joinedLeft: row[0] !== node.id,
          joinedRight: row[row.length - 1] !== node.id,
        }
      : node.data
    return {
      ...node,
      data,
      targetPosition: Position.Top,
      sourcePosition: Position.Bottom,
      position: { x: pos.x, y: pos.y },
      style: { ...node.style },
    }
  })

  const nodePositionById = new Map<string, Node>(positionedNodes.map((n) => [n.id, n]))

  const computedEdges: Edge[] = edges.map((e) => {
    if (isSpouse(e)) {
      // node component only has `right` as a source and `left` as a target,
      // so the edge must always be drawn left to right
      const src = nodePositionById.get(e.source)
      const tgt = nodePositionById.get(e.target)
      const shouldSwap = !!(src && tgt && src.position.x > tgt.position.x)
      const source = shouldSwap ? e.target : e.source
      const target = shouldSwap ? e.source : e.target
      const left = nodePositionById.get(source)
      const right = nodePositionById.get(target)

      // the card never comes apart, so the button and label keep these offsets for good
      let buttonDx = 0
      let labelDx = 0
      let spouseName: string | undefined
      if (left && right) {
        const centre = (n: Node) => n.position.x + getNodeWidth(n) / 2
        const cell = marriageCell(source, target, partners)
        const buttonX =
          cell === source
            ? centre(left) + buttonOffset
            : cell === target
              ? centre(right) - buttonOffset
              : (centre(left) + centre(right)) / 2
        const leftEnd = left.position.x + getNodeWidth(left)
        buttonDx = buttonX - leftEnd

        // the label sits on the inner side of the spouse's cell; when the person
        // they married isn't the direct neighbour, it has to say who that is
        const spouseIsLeft = cell === source
        if (!spouseIsLeft) labelDx = right.position.x - leftEnd
        if (Math.abs(right.position.x - leftEnd) >= 1)
          spouseName = (spouseIsLeft ? right : left).data?.node?.fullName
      }

      return {
        ...e,
        type: 'SPOUSE',
        source,
        target,
        sourceHandle: 'right',
        targetHandle: 'left',
        selectable: false,
        data: { ...e.data, buttonDx, labelDx, spouseName },
      }
    }

    const isCoupleChildEdge = typeof e.id === 'string' && /^ue:[^:]+:c:/.test(e.id)
    const isStandaloneChildEdge = e.type === 'CHILD'

    let type: string = 'smoothstep'
    if (isCoupleChildEdge) type = 'COUPLE_BUS'
    else if (isStandaloneChildEdge) type = 'CHILD'

    return {
      ...e,
      type,
      animated: false,
      sourceHandle: 'bottom',
      targetHandle: 'top',
      selectable: false,
      style: { stroke: ocean[100], strokeWidth: 3 },
    }
  })

  return { nodes: positionedNodes, edges: computedEdges }
}

/**
 * A marriage card moves as one: a position change on any cell is applied, by the
 * same delta, to every cell. The first changed cell leads, which also undoes
 * the per-node grid snapping of a multi-selection drag.
 */
export function expandGroupChanges(changes: NodeChange[], nodes: Node[]): NodeChange[] {
  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const moved = new Map<string, NodeChange>()
  const rest = changes.filter((change) => {
    if (change.type !== 'position') return true
    const lead = nodeById.get(change.id)
    const group: string[] | undefined = lead?.data?.groupIds
    if (!lead || !group) return true
    if (moved.has(change.id)) return false

    const delta = change.position && {
      x: change.position.x - lead.position.x,
      y: change.position.y - lead.position.y,
    }
    for (const id of group) {
      const node = nodeById.get(id)
      if (!node) continue
      const position = delta && { x: node.position.x + delta.x, y: node.position.y + delta.y }
      moved.set(id, {
        id,
        type: 'position',
        dragging: change.dragging,
        ...(position && { position, positionAbsolute: position }),
      })
    }
    return false
  })
  return [...rest, ...moved.values()]
}

/**
 * Give horizontal child lines that would run into each other different heights,
 * so two marriages never look like one. Run on every position change.
 */
export function staggerChildLines(nodes: Node[], edges: Edge[]): Edge[] {
  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  type Span = { id: string; trunk: number; left: number; right: number; y: number }
  const spans = new Map<string, Span>()
  for (const e of edges) {
    if (!/^ue:[^:]+:c:/.test(e.id)) continue
    const from = nodeById.get(e.source)
    const to = nodeById.get(e.target)
    if (!from || !to) continue
    const trunkX = from.position.x + coupleNodeWidth / 2
    const childX = to.position.x + getNodeWidth(to) / 2
    const span = spans.get(e.source) ?? {
      id: e.source,
      trunk: trunkX,
      left: trunkX,
      right: trunkX,
      y: from.position.y,
    }
    span.left = Math.min(span.left, childX)
    span.right = Math.max(span.right, childX)
    spans.set(e.source, span)
  }

  // straight drops have no horizontal line
  const waiting = [...spans.values()]
    .filter((span) => span.right - span.left >= 1)
    .sort((a, b) => a.left - b.left)
  // a trunk starting within another marriage's span must turn off above it,
  // otherwise it runs down beside that marriage's child
  const startsWithin = (inner: Span, outer: Span) =>
    inner !== outer &&
    Math.abs(inner.y - outer.y) < 1 &&
    inner.trunk >= outer.left - busStep &&
    inner.trunk <= outer.right + busStep

  const offsets = new Map<string, number>()
  const taken: { span: Span; lane: number; height: number }[] = []
  while (waiting.length > 0) {
    const next = waiting.findIndex((s) => !waiting.some((other) => startsWithin(other, s)))
    const [span] = waiting.splice(Math.max(next, 0), 1)
    const collides = (lane: number) =>
      taken.some(
        (t) =>
          Math.abs(t.height - span.y - busOffset - lane * busStep) < busStep / 2 &&
          t.span.left <= span.right + busStep &&
          span.left <= t.span.right + busStep
      )
    let lane = 0
    for (const t of taken) if (startsWithin(t.span, span)) lane = Math.max(lane, t.lane + 1)
    while (collides(lane)) lane++
    lane = Math.min(lane, busLanes - 1)
    const offset = busOffset + lane * busStep
    offsets.set(span.id, offset)
    taken.push({ span, lane, height: span.y + offset })
  }

  return edges.map((e) => {
    const offset = offsets.get(e.source)
    return offset === undefined ? e : { ...e, data: { ...e.data, busOffset: offset } }
  })
}

/**
 * Convert domain (TreeNode/TreeEdge/Union) into reactflow (Node/Edge) shape.
 * One couple spacer node is synthesized per Union; PARENT/CHILD edges that
 * route through a union are suppressed in favor of the couple node.
 */
export function createTreeLayout(
  tree: Tree,
  nodes: TreeNode[],
  edges: TreeEdge[],
  unions: Union[],
  selectedNodeId: string | null,
  onInfo: (node: TreeNode) => void,
  onFocus: (node: string) => void,
  onExpand: (nodeId: string, expanded: boolean) => void,
  focusEnabled: boolean = false,
  collapseKey: number = 0,
  expandedNodes: Set<string> = new Set(),
  allEdges: TreeEdge[] = []
) {
  const unionById = new Map<string, Union>()
  for (const u of unions) unionById.set(u.id, u)

  // render-time only patch for legacy orphan children; the DB is untouched
  const inferredChildOfUnion = inferChildOfUnionFromEdges(nodes, edges, unions)

  const effectiveNodes =
    inferredChildOfUnion.size === 0
      ? nodes
      : nodes.map((n) =>
          inferredChildOfUnion.has(n.id)
            ? { ...n, childOfUnionId: inferredChildOfUnion.get(n.id)! }
            : n
        )

  const generations = computeGenerations(effectiveNodes, edges, unions)

  const highlightedNodes = new Set<string>()
  expandedNodes.forEach((nodeId) => {
    const parents = allEdges
      .filter((e) => e.toNodeId === nodeId && e.type !== 'SPOUSE')
      .map((e) => e.fromNodeId)
    parents.forEach((parentId) => highlightedNodes.add(parentId))
  })

  const unionsWithChildrenSpouseIds = new Set<string>()
  for (const u of unions) {
    const hasChildren = effectiveNodes.some((n) => n.childOfUnionId === u.id)
    if (!hasChildren) continue
    unionsWithChildrenSpouseIds.add(u.spouseAId)
    if (u.spouseBId) unionsWithChildrenSpouseIds.add(u.spouseBId)
  }

  const treeNodes: Node[] = effectiveNodes.map((node) => {
    const edgesFrom = edges.filter((e) => e.fromNodeId === node.id)
    const edgesTo = edges.filter((e) => e.toNodeId === node.id)

    return {
      id: node.id,
      type: 'DEFAULT',
      data: {
        node: { ...node, edgesFrom, edgesTo },
        selectedNodeId,
        onInfo,
        onFocus: focusEnabled ? onFocus : null,
        onExpand,
        collapseKey,
        isHighlighted: highlightedNodes.has(node.id),
        isExpanded: expandedNodes.has(node.id),
        generation: generations.get(node.id) ?? 0,
        hasUnionChildren: unionsWithChildrenSpouseIds.has(node.id),
        isRootGeneration: (generations.get(node.id) ?? 0) === 0,
        hasUnionParents: !!node.childOfUnionId,
      },
      position: { x: 0, y: 0 },
    }
  })

  const coupleNodes: Node[] = []
  const coupleEdges: Edge[] = []

  for (const union of unions) {
    const unionChildren = effectiveNodes.filter((n) => n.childOfUnionId === union.id)
    // childless unions still need a couple node so the layout pairs the spouses
    const coupleId = makeCoupleId(union.id)
    coupleNodes.push({
      id: coupleId,
      type: 'COUPLE',
      data: {
        unionId: union.id,
        spouseAId: union.spouseAId,
        spouseBId: union.spouseBId,
      },
      position: { x: 0, y: 0 },
    })

    if (union.spouseBId) {
      coupleEdges.push({
        id: `ue:${union.id}:s`,
        source: union.spouseAId,
        target: union.spouseBId,
        data: { type: 'SPOUSE', unionId: union.id, divorced: !!union.divorcedAt },
      })
    }

    for (const child of unionChildren) {
      coupleEdges.push({
        id: `ue:${union.id}:c:${child.id}`,
        source: coupleId,
        target: child.id,
      })
    }
  }

  const spouseKeys = new Set<string>()

  const keptTreeEdges: Edge[] = []
  for (const edge of edges) {
    if (edge.type === 'SPOUSE') {
      const key = [edge.fromNodeId, edge.toNodeId].sort().join(':')
      // with unions present, a SPOUSE edge without one is left over from a deleted marriage
      if (unions.length > 0 || spouseKeys.has(key)) continue
      spouseKeys.add(key)

      keptTreeEdges.push({
        id: edge.id,
        source: edge.fromNodeId,
        target: edge.toNodeId,
        data: { type: edge.type },
      })
      continue
    }

    if (edge.type !== 'PARENT' && edge.type !== 'CHILD') continue

    const parentId = edge.type === 'PARENT' ? edge.fromNodeId : edge.toNodeId
    const childId = edge.type === 'PARENT' ? edge.toNodeId : edge.fromNodeId
    const childNode = effectiveNodes.find((n) => n.id === childId)
    const union = childNode?.childOfUnionId ? unionById.get(childNode.childOfUnionId) : undefined
    const routedViaCouple =
      !!union && (union.spouseAId === parentId || union.spouseBId === parentId)

    if (routedViaCouple) continue

    // standalone parent/child edges get the CHILD type for the detach button
    keptTreeEdges.push({
      id: edge.id,
      source: edge.fromNodeId,
      target: edge.toNodeId,
      type: 'CHILD',
      animated: false,
      data: { type: edge.type },
    })
  }

  return {
    nodes: [...treeNodes, ...coupleNodes],
    edges: [...keptTreeEdges, ...coupleEdges],
  }
}

/**
 * Put each couple point (where a union's child lines start) on the bottom edge
 * of its card: under one spouse's cell, or between the two.
 */
export function positionCoupleNodes(layoutNodes: Node[]): Node[] {
  const nodeById = new Map(layoutNodes.map((n) => [n.id, n]))

  return layoutNodes.map((node) => {
    if (node.type !== 'COUPLE' && !isCoupleId(node.id)) return node

    const { spouseAId, spouseBId, cellId } = node.data ?? {}
    const spouses = (cellId ? [cellId] : [spouseAId, spouseBId])
      .map((id) => nodeById.get(id))
      .filter((n): n is Node => !!n)
    if (spouses.length === 0) return node

    const centres = spouses.map((n) => n.position.x + getNodeWidth(n) / 2)
    return {
      ...node,
      position: {
        x: centres.reduce((sum, x) => sum + x, 0) / centres.length - coupleNodeWidth / 2,
        y: Math.max(...spouses.map((n) => n.position.y)) + nodeHeight - coupleNodeHeight,
      },
    }
  })
}

export { nodeWidth, nodeHeight, isCoupleId, makeCoupleId }
