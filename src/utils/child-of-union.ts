import type { TreeEdge, TreeNode, Union } from '@/types'

// Pure, so server actions can share it: components/tree/layout imports reactflow,
// which cannot be loaded server-side.

type ChildRef = Pick<TreeNode, 'id' | 'childOfUnionId'>
type EdgeRef = Pick<TreeEdge, 'type' | 'fromNodeId' | 'toNodeId'>
type UnionRef = Pick<Union, 'id' | 'spouseAId' | 'spouseBId'>

/**
 * Infer childOfUnionId from PARENT/CHILD edges for legacy nodes that don't
 * have it set. Conservative: skips ambiguous cases instead of guessing.
 */
export function inferChildOfUnionFromEdges(
  nodes: ChildRef[],
  edges: EdgeRef[],
  unions: UnionRef[]
): Map<string, string> {
  const inferred = new Map<string, string>()
  for (const p of nodes) {
    const parentIds = new Set<string>()
    for (const e of edges) {
      if (e.type === 'PARENT' && e.toNodeId === p.id) parentIds.add(e.fromNodeId)
      else if (e.type === 'CHILD' && e.fromNodeId === p.id) parentIds.add(e.toNodeId)
    }
    if (parentIds.size === 0) continue

    type Candidate = { u: UnionRef; coverage: number; size: number }
    const candidates: Candidate[] = []
    for (const u of unions) {
      const spouses = [u.spouseAId, u.spouseBId].filter((s): s is string => !!s)
      if (spouses.length === 0) continue
      const allParentsAreSpouses = Array.from(parentIds).every((pid) => spouses.includes(pid))
      if (!allParentsAreSpouses) continue
      const coverage = spouses.filter((s) => parentIds.has(s)).length
      candidates.push({ u, coverage, size: spouses.length })
    }

    if (candidates.length === 0) continue
    candidates.sort((a, b) => {
      if (a.coverage !== b.coverage) return b.coverage - a.coverage
      return b.size - a.size
    })
    const top = candidates[0]
    const second = candidates[1]
    if (second && top.coverage === second.coverage && top.size === second.size) continue

    const best = top.u
    if (p.childOfUnionId === best.id) continue
    inferred.set(p.id, best.id)
  }
  return inferred
}

/** Ids of the children drawn under a union: inference wins over the stored id, as in the layout. */
export function getUnionChildIds(
  unionId: string,
  nodes: ChildRef[],
  edges: EdgeRef[],
  unions: UnionRef[]
): string[] {
  const inferred = inferChildOfUnionFromEdges(nodes, edges, unions)
  return nodes.filter((n) => (inferred.get(n.id) ?? n.childOfUnionId) === unionId).map((n) => n.id)
}

/** The child end of a PARENT (parent -> child) or CHILD (child -> parent) edge. */
export function getChildIdOfEdge(edge: EdgeRef): string | null {
  if (edge.type === 'PARENT') return edge.toNodeId
  if (edge.type === 'CHILD') return edge.fromNodeId
  return null
}
