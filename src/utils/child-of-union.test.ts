import { describe, expect, it } from 'vitest'

import { getChildIdOfEdge, getUnionChildIds } from './child-of-union'

const node = (id: string, childOfUnionId: string | null = null) => ({ id, childOfUnionId }) as any
const edge = (type: 'PARENT' | 'CHILD', fromNodeId: string, toNodeId: string) =>
  ({ type, fromNodeId, toNodeId }) as any
const union = (id: string, spouseAId: string, spouseBId: string | null) =>
  ({ id, spouseAId, spouseBId }) as any

const unions = [union('u1', 'dad', 'mum'), union('u2', 'dad', 'other')]
const nodes = [node('stored', 'u1'), node('inferred'), node('moved', 'u1'), node('ambiguous')]
const edges = [
  edge('PARENT', 'mum', 'inferred'),
  edge('CHILD', 'moved', 'other'),
  edge('PARENT', 'dad', 'ambiguous'),
]

describe('getUnionChildIds', () => {
  it('counts stored and inferred children, and lets inference override', () => {
    expect(getUnionChildIds('u1', nodes, edges, unions)).toEqual(['stored', 'inferred'])
    expect(getUnionChildIds('u2', nodes, edges, unions)).toEqual(['moved'])
  })
})

describe('getChildIdOfEdge', () => {
  it('reads the child end by edge type', () => {
    expect(getChildIdOfEdge(edge('PARENT', 'p', 'c'))).toBe('c')
    expect(getChildIdOfEdge(edge('CHILD', 'c', 'p'))).toBe('c')
    expect(getChildIdOfEdge({ type: 'SPOUSE', fromNodeId: 'a', toNodeId: 'b' })).toBeNull()
  })
})
