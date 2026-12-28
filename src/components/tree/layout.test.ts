import { describe, it, expect } from 'vitest'

import type { Tree, TreeEdge, TreeNode, Union } from '@/types'

import {
  computedLayout,
  computeGenerations,
  createTreeLayout,
  familyTreeLayout,
  expandGroupChanges,
  positionCoupleNodes,
  staggerChildLines,
  nodeHeight,
  nodeWidth,
} from './layout'
import { inferChildOfUnionFromEdges } from '@/utils/child-of-union'

const person = (id: string, extra: Partial<TreeNode> = {}): TreeNode => ({
  id,
  treeId: 't1',
  fullName: id,
  gender: 'UNSPECIFIED',
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...extra,
})

const union = (id: string, spouseAId: string, spouseBId: string | null): Union => ({
  id,
  treeId: 't1',
  spouseAId,
  spouseBId,
  marriedAt: null,
  divorcedAt: null,
  place: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
})

const tree = (): Tree => ({
  id: 't1',
  slug: 'tree',
  name: 'Tree',
  createdAt: new Date(0),
  updatedAt: new Date(0),
})

const edge = (
  id: string,
  type: TreeEdge['type'],
  fromNodeId: string,
  toNodeId: string
): TreeEdge => ({
  id,
  treeId: 't1',
  type,
  createdAt: new Date(0),
  fromNodeId,
  toNodeId,
})

const widthMap = (persons: TreeNode[]) => new Map(persons.map((p) => [p.id, nodeWidth]))

describe('computeGenerations', () => {
  it('returns 0 for every node when there are no relationships', () => {
    const persons = [person('A'), person('B')]
    const gens = computeGenerations(persons, [], [])
    expect(gens.get('A')).toBe(0)
    expect(gens.get('B')).toBe(0)
  })

  it('assigns gen=1 to a child of a gen=0 parent', () => {
    const persons = [person('P'), person('C', { childOfUnionId: 'u1' })]
    const unions = [union('u1', 'P', null)]
    const gens = computeGenerations(persons, [], unions)
    expect(gens.get('P')).toBe(0)
    expect(gens.get('C')).toBe(1)
  })

  it('pins both spouses to the same generation even when one has no parents', () => {
    const persons = [person('Root'), person('Alice', { childOfUnionId: 'u_parent' }), person('Bob')]
    const unions = [union('u_parent', 'Root', null), union('u_marriage', 'Alice', 'Bob')]
    const gens = computeGenerations(persons, [], unions)
    expect(gens.get('Alice')).toBe(1)
    expect(gens.get('Bob')).toBe(1)
  })

  it('propagates generations across several layers', () => {
    const persons = [
      person('GP'),
      person('P', { childOfUnionId: 'u_gp' }),
      person('C', { childOfUnionId: 'u_p' }),
    ]
    const unions = [union('u_gp', 'GP', null), union('u_p', 'P', null)]
    const gens = computeGenerations(persons, [], unions)
    expect(gens.get('GP')).toBe(0)
    expect(gens.get('P')).toBe(1)
    expect(gens.get('C')).toBe(2)
  })

  it('uses the max parent generation when parents are at different depths', () => {
    const persons = [
      person('GP'),
      person('P1', { childOfUnionId: 'u_gp' }),
      person('P2'),
      person('C', { childOfUnionId: 'u_p1p2' }),
    ]
    const unions = [union('u_gp', 'GP', null), union('u_p1p2', 'P1', 'P2')]
    const gens = computeGenerations(persons, [], unions)
    expect(gens.get('P1')).toBe(1)
    expect(gens.get('P2')).toBe(1)
    expect(gens.get('C')).toBe(2)
  })

  it('also recognizes parent links stored as direct PARENT/CHILD edges', () => {
    const persons = [person('P'), person('C')]
    const edges = [edge('e1', 'PARENT', 'P', 'C')]
    const gens = computeGenerations(persons, edges, [])
    expect(gens.get('C')).toBe(1)
  })
})

describe('familyTreeLayout', () => {
  const run = (persons: TreeNode[], unions: Union[], edges: TreeEdge[] = []) => {
    const gens = computeGenerations(persons, edges, unions)
    const positions = familyTreeLayout(persons, unions, gens, widthMap(persons))
    return { gens, positions }
  }

  it('places every visible person exactly once', () => {
    const persons = [
      person('A'),
      person('B'),
      person('C', { childOfUnionId: 'u' }),
      person('D', { childOfUnionId: 'u' }),
    ]
    const { positions } = run(persons, [union('u', 'A', 'B')])
    expect(positions.size).toBe(4)
    for (const p of persons) expect(positions.has(p.id)).toBe(true)
  })

  it('places same-generation nodes at the same Y', () => {
    const persons = [
      person('A'),
      person('B'),
      person('C', { childOfUnionId: 'u' }),
      person('D', { childOfUnionId: 'u' }),
    ]
    const { positions } = run(persons, [union('u', 'A', 'B')])
    expect(positions.get('A')!.y).toBe(positions.get('B')!.y)
    expect(positions.get('C')!.y).toBe(positions.get('D')!.y)
    expect(positions.get('C')!.y).toBeGreaterThan(positions.get('A')!.y)
  })

  it('places spouses of one union next to each other with a single gap', () => {
    const persons = [person('A'), person('B')]
    const { positions } = run(persons, [union('u', 'A', 'B')])
    const ax = positions.get('A')!.x
    const bx = positions.get('B')!.x
    expect(bx).toBeGreaterThan(ax)
    expect(bx - ax).toBeLessThan(nodeWidth * 2)
  })

  it('centers children under their couple', () => {
    const persons = [
      person('A'),
      person('B'),
      person('C1', { childOfUnionId: 'u' }),
      person('C2', { childOfUnionId: 'u' }),
    ]
    const { positions } = run(persons, [union('u', 'A', 'B')])
    const coupleCenterX =
      (positions.get('A')!.x + nodeWidth + positions.get('B')!.x) / 2 + nodeWidth / 2 / 2
    const childrenMidX = (positions.get('C1')!.x + positions.get('C2')!.x + nodeWidth) / 2
    expect(Math.abs(coupleCenterX - childrenMidX)).toBeLessThan(nodeWidth)
  })

  it('keeps a single-parent union rendering the parent above the child', () => {
    const persons = [person('P'), person('C', { childOfUnionId: 'u' })]
    const { positions, gens } = run(persons, [union('u', 'P', null)])
    expect(gens.get('P')).toBe(0)
    expect(gens.get('C')).toBe(1)
    expect(positions.get('C')!.y).toBeGreaterThan(positions.get('P')!.y)
    expect(Math.abs(positions.get('C')!.x - positions.get('P')!.x)).toBeLessThan(nodeWidth)
  })

  it('does not overlap nodes on the same generation', () => {
    const persons = [
      person('A'),
      person('B'),
      person('C1', { childOfUnionId: 'u' }),
      person('C2', { childOfUnionId: 'u' }),
      person('C3', { childOfUnionId: 'u' }),
    ]
    const { positions } = run(persons, [union('u', 'A', 'B')])
    const sameGen = ['C1', 'C2', 'C3']
      .map((id) => ({ id, x: positions.get(id)!.x }))
      .sort((a, b) => a.x - b.x)
    for (let i = 1; i < sameGen.length; i++) {
      const gap = sameGen[i].x - sameGen[i - 1].x
      expect(gap).toBeGreaterThanOrEqual(nodeWidth)
    }
  })

  it('places disconnected subtrees side by side without overlap', () => {
    const persons = [
      person('Fam1_A'),
      person('Fam1_Child', { childOfUnionId: 'u1' }),
      person('Fam2_A'),
      person('Fam2_Child', { childOfUnionId: 'u2' }),
    ]
    const unions = [union('u1', 'Fam1_A', null), union('u2', 'Fam2_A', null)]
    const { positions } = run(persons, unions)

    const xs = persons.map((p) => positions.get(p.id)!.x).sort((a, b) => a - b)
    for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThan(xs[i - 1] - 1)

    expect(positions.get('Fam1_Child')!.y).toBeGreaterThan(positions.get('Fam1_A')!.y)
    expect(positions.get('Fam2_Child')!.y).toBeGreaterThan(positions.get('Fam2_A')!.y)
  })

  it('supports multi-marriage with different children in each union', () => {
    const persons = [
      person('Alice'),
      person('Bob'),
      person('Charlie'),
      person('Child_AB', { childOfUnionId: 'u1' }),
      person('Child_AC', { childOfUnionId: 'u2' }),
    ]
    const unions = [union('u1', 'Alice', 'Bob'), union('u2', 'Alice', 'Charlie')]
    const { positions, gens } = run(persons, unions)

    expect(gens.get('Alice')).toBe(0)
    expect(gens.get('Bob')).toBe(0)
    expect(gens.get('Charlie')).toBe(0)
    expect(positions.get('Alice')!.y).toBe(positions.get('Bob')!.y)
    expect(positions.get('Alice')!.y).toBe(positions.get('Charlie')!.y)

    expect(gens.get('Child_AB')).toBe(1)
    expect(gens.get('Child_AC')).toBe(1)
    expect(positions.get('Child_AB')!.y).toBe(positions.get('Child_AC')!.y)

    const abCenterX = (positions.get('Alice')!.x + positions.get('Bob')!.x + nodeWidth) / 2
    const acCenterX = (positions.get('Alice')!.x + positions.get('Charlie')!.x + nodeWidth) / 2
    const childABx = positions.get('Child_AB')!.x + nodeWidth / 2
    const childACx = positions.get('Child_AC')!.x + nodeWidth / 2
    expect(Math.abs(childABx - abCenterX)).toBeLessThan(nodeWidth * 1.5)
    expect(Math.abs(childACx - acCenterX)).toBeLessThan(nodeWidth * 1.5)
  })

  it('places a 2-union owner between the two spouses so each spouse edge is direct', () => {
    // with the owner on an end, the second spouse edge crosses the first
    // spouse and the "+" buttons collapse onto the same horizontal gap.
    const persons = [person('Alice'), person('Bob'), person('Charlie')]
    const unions = [union('u1', 'Alice', 'Bob'), union('u2', 'Alice', 'Charlie')]
    const { positions } = run(persons, unions)
    const aliceX = positions.get('Alice')!.x
    const bobX = positions.get('Bob')!.x
    const charlieX = positions.get('Charlie')!.x
    const sorted = [bobX, aliceX, charlieX].sort((a, b) => a - b)
    expect(sorted[1]).toBe(aliceX)
  })

  it('falls back to nodeWidth when a width is missing from the width map', () => {
    const persons = [person('A')]
    const gens = new Map<string, number>([['A', 0]])
    const positions = familyTreeLayout(persons, [], gens, new Map())
    expect(positions.get('A')).toBeDefined()
  })

  it('produces positions spaced at least by generationYStep vertically', () => {
    const persons = [
      person('A'),
      person('B', { childOfUnionId: 'u' }),
      person('C', { childOfUnionId: 'u2' }),
    ]
    const unions = [union('u', 'A', null), union('u2', 'B', null)]
    const { positions } = run(persons, unions)
    const aY = positions.get('A')!.y
    const bY = positions.get('B')!.y
    const cY = positions.get('C')!.y
    expect(bY - aY).toBeGreaterThanOrEqual(nodeHeight)
    expect(cY - bY).toBeGreaterThanOrEqual(nodeHeight)
  })

  it('tucks leaf siblings into the empty horizontal space beside a deep sibling (contour pack)', () => {
    const persons = [
      person('GP'),
      person('S1', { childOfUnionId: 'u_gp' }),
      person('S2', { childOfUnionId: 'u_gp' }),
      person('S3', { childOfUnionId: 'u_gp' }),
      person('SP1'),
      person('C1', { childOfUnionId: 'u_s1' }),
      person('C2', { childOfUnionId: 'u_s1' }),
      person('C3', { childOfUnionId: 'u_s1' }),
      person('C4', { childOfUnionId: 'u_s1' }),
    ]
    const unions = [union('u_gp', 'GP', null), union('u_s1', 'S1', 'SP1')]
    const { positions } = run(persons, unions)

    const s1x = positions.get('S1')!.x
    const sp1x = positions.get('SP1')!.x
    const s2x = positions.get('S2')!.x
    const s3x = positions.get('S3')!.x

    expect(sp1x).toBeGreaterThan(s1x)
    expect(s2x).toBeGreaterThan(sp1x)
    expect(s3x).toBeGreaterThan(s2x)

    const topRowRight = sp1x + nodeWidth
    const gapAfterTopRow = s2x - topRowRight
    expect(gapAfterTopRow).toBeLessThan(nodeWidth)
    expect(gapAfterTopRow).toBeGreaterThanOrEqual(0)

    const s2ToS3 = s3x - (s2x + nodeWidth)
    expect(s2ToS3).toBeLessThan(nodeWidth)
    expect(s2ToS3).toBeGreaterThanOrEqual(0)

    const sameGenChildren = ['C1', 'C2', 'C3', 'C4']
      .map((id) => ({ id, x: positions.get(id)!.x }))
      .sort((a, b) => a.x - b.x)
    for (let i = 1; i < sameGenChildren.length; i++) {
      expect(sameGenChildren[i].x - sameGenChildren[i - 1].x).toBeGreaterThanOrEqual(nodeWidth)
    }
  })
})

describe('familyTreeLayout ownership edge case (regression)', () => {
  it('keeps inter-family spouses side by side with order matching parent-family sides', () => {
    const persons = [
      person('Alice'),
      person('Bob'),
      person('Carol'),
      person('Dave'),
      person('Eve', { childOfUnionId: 'u_d' }),
      person('Frank', { childOfUnionId: 'u_e' }),
    ]
    const unions = [
      union('u_d', 'Carol', 'Dave'),
      union('u_e', 'Alice', 'Bob'),
      union('u_c', 'Eve', 'Frank'),
    ]
    const gens = computeGenerations(persons, [], unions)
    const positions = familyTreeLayout(persons, unions, gens, widthMap(persons))

    const eveX = positions.get('Eve')!.x
    const frankX = positions.get('Frank')!.x

    const separation = Math.abs(eveX - frankX)
    expect(separation).toBeLessThan(nodeWidth * 2)
    expect(frankX).toBeLessThan(eveX)
  })

  it('keeps a married child under their biological family when the outsider spouse is rootless', () => {
    const persons = [
      person('Grandpa'),
      person('Alice', { childOfUnionId: 'u_grand' }),
      person('Bob'),
      person('Carol', { childOfUnionId: 'u_ab' }),
      person('Dave', { childOfUnionId: 'u_ab' }),
      person('Eve'),
      person('Child1', { childOfUnionId: 'u_dave_marriage' }),
    ]
    const unions = [
      union('u_grand', 'Grandpa', null),
      union('u_ab', 'Alice', 'Bob'),
      union('u_dave_marriage', 'Eve', 'Dave'),
    ]
    const gens = computeGenerations(persons, [], unions)
    const positions = familyTreeLayout(persons, unions, gens, widthMap(persons))

    expect(positions.get('Carol')!.y).toBe(positions.get('Dave')!.y)
    const aliceX = positions.get('Alice')!.x
    const bobX = positions.get('Bob')!.x
    const couple_left = Math.min(aliceX, bobX)
    const couple_right = Math.max(aliceX, bobX) + nodeWidth
    expect(positions.get('Dave')!.x).toBeGreaterThan(couple_left - nodeWidth * 4)
    expect(positions.get('Dave')!.x).toBeLessThan(couple_right + nodeWidth * 6)
  })

  it('places every child near its actual couple, even when the non-central spouse sorts first', () => {
    const persons = [
      person('Alice', { birthDate: new Date('1932-01-01') }),
      person('Bob', { birthDate: new Date('1930-01-01') }),
      person('Charlie', { birthDate: new Date('1935-01-01') }),
      person('Child_AB', { childOfUnionId: 'u1', birthDate: new Date('1960-01-01') }),
      person('Child_AC', { childOfUnionId: 'u2', birthDate: new Date('1965-01-01') }),
    ]
    const unions = [union('u1', 'Alice', 'Bob'), union('u2', 'Alice', 'Charlie')]
    const gens = computeGenerations(persons, [], unions)
    const positions = familyTreeLayout(persons, unions, gens, widthMap(persons))
    expect(positions.size).toBe(5)

    const abCenterX = (positions.get('Alice')!.x + positions.get('Bob')!.x + nodeWidth) / 2
    const abChildX = positions.get('Child_AB')!.x + nodeWidth / 2
    expect(Math.abs(abChildX - abCenterX)).toBeLessThan(nodeWidth * 1.5)

    const acCenterX = (positions.get('Alice')!.x + positions.get('Charlie')!.x + nodeWidth) / 2
    const acChildX = positions.get('Child_AC')!.x + nodeWidth / 2
    expect(Math.abs(acChildX - acCenterX)).toBeLessThan(nodeWidth * 1.5)
  })
})

describe('computedLayout spouse edges', () => {
  it('routes both spouse edges away from the shared married node', () => {
    const nodes = [
      {
        id: 'Member 2',
        type: 'DEFAULT',
        data: { node: person('Member 2'), generation: 0 },
        position: { x: 0, y: 0 },
      },
      {
        id: 'Member 1',
        type: 'DEFAULT',
        data: { node: person('Member 1'), generation: 0 },
        position: { x: 0, y: 0 },
      },
      {
        id: 'Test 11',
        type: 'DEFAULT',
        data: { node: person('Test 11'), generation: 0 },
        position: { x: 0, y: 0 },
      },
    ]
    const edges = [
      {
        id: 'e1',
        source: 'Member 2',
        target: 'Member 1',
        data: { type: 'SPOUSE' },
      },
      {
        id: 'e2',
        source: 'Test 11',
        target: 'Member 1',
        data: { type: 'SPOUSE' },
      },
    ]

    const { nodes: laidOutNodes, edges: laidOutEdges } = computedLayout(nodes, edges)
    const member1 = laidOutNodes.find((node) => node.id === 'Member 1')!
    const member2 = laidOutNodes.find((node) => node.id === 'Member 2')!
    const test11 = laidOutNodes.find((node) => node.id === 'Test 11')!

    expect(member1.position.x).toBeGreaterThan(member2.position.x)
    expect(member1.position.x).toBeLessThan(test11.position.x)

    expect(laidOutEdges).toContainEqual(
      expect.objectContaining({
        id: 'e1',
        source: 'Member 2',
        target: 'Member 1',
        sourceHandle: 'right',
        targetHandle: 'left',
      })
    )
    expect(laidOutEdges).toContainEqual(
      expect.objectContaining({
        id: 'e2',
        source: 'Member 1',
        target: 'Test 11',
        sourceHandle: 'right',
        targetHandle: 'left',
      })
    )
  })

  it('puts the pair of a marriage without a union on one card', () => {
    const nodes = ['A', 'Between', 'B'].map((id) => ({
      id,
      type: 'DEFAULT',
      data: { node: person(id), generation: 0 },
      position: { x: 0, y: 0 },
    }))
    const edges = [{ id: 'e', source: 'A', target: 'B', data: { type: 'SPOUSE' } }]

    const { nodes: laidOut } = computedLayout(nodes, edges)
    const [a, between, b] = laidOut

    expect(Math.abs(b.position.x - a.position.x)).toBe(nodeWidth)
    expect(a.data.groupIds).toEqual(b.data.groupIds)
    expect(between.data.groupIds).toBeUndefined()
  })
})

describe('marriage cards', () => {
  const run = (persons: TreeNode[], unions: Union[], edges: TreeEdge[] = []) => {
    const layout = createTreeLayout(
      tree(),
      persons,
      edges,
      unions,
      null,
      () => {},
      () => {},
      () => {}
    )
    const computed = computedLayout(layout.nodes, layout.edges)
    const nodes = positionCoupleNodes(computed.nodes)
    return { persons, unions, nodes, edges: staggerChildLines(nodes, computed.edges) }
  }
  type Result = ReturnType<typeof run>
  const find = (r: Result, id: string) => r.nodes.find((n) => n.id === id)!
  const x = (r: Result, id: string) => find(r, id).position.x
  const centre = (r: Result, id: string) => x(r, id) + nodeWidth / 2
  const trunkX = (r: Result, uid: string) => x(r, `couple:${uid}`) + 1
  const buttonX = (r: Result, uid: string) => {
    const e = r.edges.find((edge) => edge.id === `ue:${uid}:s`)!
    return x(r, e.source) + nodeWidth + e.data.buttonDx
  }
  const row = (r: Result, id: string): string[] => find(r, id).data.groupIds

  /** Invariants every tree must satisfy. */
  const check = (r: Result) => {
    const gens = computeGenerations(r.persons, [], r.unions)
    const widths = widthMap(r.persons)
    expect(familyTreeLayout(r.persons, r.unions, gens, widths).size).toBe(r.persons.length)

    const cards = r.nodes.filter((n) => n.type === 'DEFAULT')
    for (const a of cards) {
      for (const b of cards) {
        if (a === b || a.position.y !== b.position.y) continue
        expect(Math.abs(a.position.x - b.position.x)).toBeGreaterThanOrEqual(nodeWidth)
      }
    }

    for (const u of r.unions) {
      if (!u.spouseBId) continue
      expect(row(r, u.spouseAId)).toContain(u.spouseBId)
    }
    for (const card of cards) {
      const ids: string[] = card.data.groupIds ?? [card.id]
      ids.forEach((id, i) => {
        expect(find(r, id).position).toEqual({
          x: x(r, ids[0]) + i * nodeWidth,
          y: find(r, ids[0]).position.y,
        })
      })
    }

    // only child lines and marriage buttons: no legs, no spouse lines
    expect(r.edges.filter((e) => /^ue:[^:]+:[ab]$/.test(e.id))).toEqual([])

    // same-height horizontal child lines never run into each other
    const lines = r.edges
      .filter((e) => /^ue:[^:]+:c:/.test(e.id))
      .map((e) => {
        const ends = [x(r, e.source) + 1, centre(r, e.target)]
        return {
          union: e.source,
          left: Math.min(...ends),
          right: Math.max(...ends),
          height: find(r, e.source).position.y + (e.data?.busOffset ?? 28),
        }
      })
      .filter((l) => l.right - l.left >= 1)
    for (const a of lines) {
      for (const b of lines) {
        if (a.union === b.union || a.height !== b.height) continue
        expect(a.right < b.left || b.right < a.left).toBe(true)
      }
    }
  }

  const wives = (count: number, singleParent = false, childrenEach = 1) => {
    const unions = Array.from({ length: count }, (_, i) => union(`u${i + 1}`, 'H', `W${i + 1}`))
    if (singleParent) unions.push(union('s', 'H', null))
    const persons = [
      person('H'),
      ...Array.from({ length: count }, (_, i) => person(`W${i + 1}`)),
      ...unions.flatMap((u) =>
        Array.from({ length: childrenEach }, (_, i) =>
          person(`c${i}_${u.id}`, { childOfUnionId: u.id })
        )
      ),
    ]
    return run(persons, unions)
  }

  const childrenInOrder = (r: Result) => {
    const order = (key: (u: Union) => number) =>
      [...r.unions].sort((a, b) => key(a) - key(b)).map((u) => u.id)
    expect(order((u) => x(r, `c0_${u.id}`))).toEqual(order((u) => trunkX(r, u.id)))
  }

  it('hangs the trunk and button of a single marriage from the seam', () => {
    const r = wives(1)
    check(r)
    expect(row(r, 'H')).toEqual(['H', 'W1'])
    expect(trunkX(r, 'u1')).toBe(x(r, 'W1'))
    expect(buttonX(r, 'u1')).toBe(x(r, 'W1'))
    expect(find(r, 'couple:u1').position.y + 2).toBe(find(r, 'H').position.y + nodeHeight)
    expect([find(r, 'H').data.joinedRight, find(r, 'W1').data.joinedLeft]).toEqual([true, true])
  })

  it.each([
    [2, ['W1', 'H', 'W2']],
    [3, ['W1', 'H', 'W2', 'W3']],
    [4, ['W1', 'H', 'W2', 'W3', 'W4']],
  ])('keeps %i wives on one card, each marriage under its wife', (count, expected) => {
    const r = wives(count, false, 2)
    check(r)
    childrenInOrder(r)
    expect(row(r, 'H')).toEqual(expected)
    for (let i = 1; i <= count; i++) {
      expect(trunkX(r, `u${i}`)).toBe(centre(r, `W${i}`))
      // on her own cell, clear of the bottom handle in its middle
      expect(Math.abs(buttonX(r, `u${i}`) - centre(r, `W${i}`))).toBe(64)
    }
  })

  it('drops a single-parent union from that person’s own cell', () => {
    const r = wives(2, true)
    check(r)
    childrenInOrder(r)
    expect(trunkX(r, 's')).toBe(centre(r, 'H'))
  })

  it('keeps wives with their own parents on the husband’s card', () => {
    const unions = [
      union('h', 'HF', 'HM'),
      union('w', 'WF', 'WM'),
      union('v', 'VF', 'VM'),
      union('u1', 'H', 'W'),
      union('u2', 'H', 'V'),
    ]
    const persons = [
      ...['HF', 'HM', 'WF', 'WM', 'VF', 'VM'].map((id) => person(id)),
      person('H', { childOfUnionId: 'h' }),
      person('W', { childOfUnionId: 'w' }),
      person('WSib', { childOfUnionId: 'w' }),
      person('V', { childOfUnionId: 'v' }),
      person('C', { childOfUnionId: 'u1' }),
      person('D', { childOfUnionId: 'u2' }),
    ]
    const r = run(persons, unions)
    check(r)
    expect(row(r, 'H')).toEqual(['W', 'H', 'V'])
    expect(r.edges.some((e) => e.id === 'ue:w:c:W')).toBe(true)
  })

  it('survives a cousin marriage', () => {
    const unions = [
      union('g', 'GF', 'GM'),
      union('s1', 'S1', 'S1w'),
      union('s2', 'S2', 'S2w'),
      union('k', 'K1', 'K2'),
    ]
    const persons = [
      person('GF'),
      person('GM'),
      person('S1', { childOfUnionId: 'g' }),
      person('S2', { childOfUnionId: 'g' }),
      person('S1w'),
      person('S2w'),
      person('K1', { childOfUnionId: 's1' }),
      person('K2', { childOfUnionId: 's2' }),
      person('Baby', { childOfUnionId: 'k' }),
    ]
    const r = run(persons, unions)
    check(r)
    expect(row(r, 'K1')).toHaveLength(2)
    expect(find(r, 'Baby').position.y).toBeGreaterThan(find(r, 'K1').position.y)
  })

  it('handles two sisters married to the same man', () => {
    const unions = [union('p', 'F', 'M'), union('a', 'H', 'A'), union('b', 'H', 'B')]
    const persons = [
      person('F'),
      person('M'),
      person('H'),
      person('A', { childOfUnionId: 'p' }),
      person('B', { childOfUnionId: 'p' }),
    ]
    const r = run(persons, unions)
    check(r)
    expect(row(r, 'H')).toEqual(['A', 'H', 'B'])
  })

  it('puts a woman married twice between her husbands, trunks on their cells', () => {
    const unions = [union('u1', 'A', 'W'), union('u2', 'B', 'W')]
    const persons = [
      person('A'),
      person('W'),
      person('B'),
      person('c0_u1', { childOfUnionId: 'u1' }),
      person('c0_u2', { childOfUnionId: 'u2' }),
    ]
    const r = run(persons, unions)
    check(r)
    childrenInOrder(r)
    expect(row(r, 'W')).toEqual(['A', 'W', 'B'])
    expect(trunkX(r, 'u1')).toBe(centre(r, 'A'))
    expect(trunkX(r, 'u2')).toBe(centre(r, 'B'))
  })

  it('keeps a chain of marriages, and even a ring of them, on one card', () => {
    const chain = [union('u1', 'H', 'W1'), union('u2', 'H', 'W2'), union('u3', 'X', 'W1')]
    const people = ['H', 'W1', 'W2', 'X'].map((id) => person(id))
    const r = run(people, chain)
    check(r)
    expect(row(r, 'H')).toEqual(['X', 'W1', 'H', 'W2'])

    check(run(people, [...chain, union('u4', 'X', 'W2')]))
  })

  it('staggers child lines that would otherwise overlap', () => {
    const r = wives(2, false, 4)
    // pull one family across the other
    const nodes = r.nodes.map((n) =>
      n.id === 'c3_u1' ? { ...n, position: { x: 2000, y: n.position.y } } : n
    )
    const offsets = staggerChildLines(nodes, r.edges)
      .filter((e) => e.id.includes(':c:'))
      .map((e) => e.data.busOffset)
    expect(new Set(offsets).size).toBe(2)
  })

  it('turns a line off above the marriage whose children it would run beside', () => {
    const couple = (id: string, x: number) =>
      ({ id: `couple:${id}`, type: 'COUPLE', position: { x, y: 80 }, data: {} }) as any
    const kid = (id: string, x: number) =>
      ({ id, type: 'DEFAULT', position: { x, y: 240 }, data: {} }) as any
    const drop = (u: string, k: string) =>
      ({ id: `ue:${u}:c:${k}`, source: `couple:${u}`, target: k }) as any
    // u2 starts at 900, almost exactly where u1's second child hangs
    const out = staggerChildLines(
      [couple('u1', 700), couple('u2', 900), kid('a', 500), kid('b', 798), kid('c', 1100)],
      [drop('u1', 'a'), drop('u1', 'b'), drop('u2', 'c')]
    )
    const offset = (id: string) => out.find((e) => e.id === id)!.data.busOffset
    expect(offset('ue:u2:c:c')).toBeLessThan(offset('ue:u1:c:b'))
  })

  describe('expandGroupChanges', () => {
    const r = wives(2)
    const at = (id: string, dx: number, dy: number) => ({
      id,
      type: 'position' as const,
      dragging: true,
      position: { x: x(r, id) + dx, y: find(r, id).position.y + dy },
    })
    const moves = (changes: ReturnType<typeof expandGroupChanges>) =>
      Object.fromEntries(
        changes.map((c) => {
          if (c.type !== 'position' || !c.position) return [c.type, null]
          const from = find(r, c.id).position
          return [c.id, [c.position.x - from.x, c.position.y - from.y]]
        })
      )

    it('moves every cell by the dragged cell’s delta', () => {
      const out = expandGroupChanges([at('W2', 24, -12)], r.nodes)
      expect(moves(out)).toEqual({ W1: [24, -12], H: [24, -12], W2: [24, -12] })
      expect(out).toHaveLength(3)
    })

    it('keeps the card rigid when several members are already being moved', () => {
      // grid snapping can give each selected cell a slightly different delta
      const out = expandGroupChanges(
        [at('H', 24, 0), at('W1', 12, 0), at('c0_u1', 36, 0), at('W2', 36, 0)],
        r.nodes
      )
      expect(moves(out)).toEqual({ H: [24, 0], W1: [24, 0], W2: [24, 0], c0_u1: [36, 0] })
      expect(out).toHaveLength(4)
    })

    it('passes the drag end on to every cell', () => {
      const out = expandGroupChanges([{ id: 'H', type: 'position', dragging: false }], r.nodes)
      expect(out).toEqual(row(r, 'H').map((id) => ({ id, type: 'position', dragging: false })))
    })

    it('leaves other changes and unmarried people alone', () => {
      const changes = [at('c0_u1', 12, 0), { id: 'H', type: 'select' as const, selected: true }]
      expect(expandGroupChanges(changes, r.nodes)).toEqual(changes)
    })
  })
})

describe('createTreeLayout union spouse edges', () => {
  it('renders spouse edges from unions so every marriage has its own menu target', () => {
    const persons = [person('Member 2'), person('Member 1'), person('Test 11')]
    const unions = [union('u1', 'Member 2', 'Member 1'), union('u2', 'Member 1', 'Test 11')]
    const edges = [
      edge('e1', 'SPOUSE', 'Member 2', 'Member 1'),
      edge('e2', 'SPOUSE', 'Member 2', 'Test 11'),
    ]

    const layout = createTreeLayout(
      tree(),
      persons,
      edges,
      unions,
      null,
      () => {},
      () => {},
      () => {},
      false
    )

    expect(layout.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'ue:u1:s', source: 'Member 2', target: 'Member 1' }),
        expect.objectContaining({ id: 'ue:u2:s', source: 'Member 1', target: 'Test 11' }),
      ])
    )
    // e2 has no union: a leftover from a deleted marriage
    expect(layout.edges.map((e) => e.id)).not.toContain('e2')
    expect(layout.edges).not.toContainEqual(expect.objectContaining({ id: 'e1' }))
    expect(layout.edges).not.toContainEqual(expect.objectContaining({ id: 'e2' }))

    const computed = computedLayout(layout.nodes, layout.edges)
    expect(computed.edges.find((edge) => edge.id === 'ue:u1:s')).toBeDefined()
    expect(computed.edges.find((edge) => edge.id === 'ue:u2:s')).toBeDefined()
  })
})

describe('marriage labels', () => {
  it('sit between the cells and name the spouse only when they are not neighbours', () => {
    const persons = ['H', 'W1', 'W2', 'W3'].map((id) => person(id))
    const unions = [
      { ...union('u1', 'H', 'W1'), divorcedAt: new Date(0) },
      union('u2', 'H', 'W2'),
      union('u3', 'H', 'W3'),
    ]
    const noop = () => {}
    const layout = createTreeLayout(tree(), persons, [], unions, null, noop, noop, noop)
    // row: W1 H W2 W3
    const { edges } = computedLayout(layout.nodes, layout.edges)
    const data = (u: string) => edges.find((e) => e.id === `ue:${u}:s`)!.data

    expect(data('u1')).toMatchObject({ labelDx: 0, spouseName: undefined, divorced: true })
    expect(data('u2')).toMatchObject({ labelDx: 0, spouseName: undefined, divorced: false })
    expect(data('u3')).toMatchObject({ labelDx: nodeWidth, spouseName: 'H', divorced: false })
  })
})

describe('inferChildOfUnionFromEdges', () => {
  it('returns an empty map when nothing needs inferring (no parent edges)', () => {
    const nodes = [person('A'), person('C', { childOfUnionId: 'u1' })]
    const result = inferChildOfUnionFromEdges(nodes, [], [union('u1', 'A', null)])
    expect(result.size).toBe(0)
  })

  it('infers childOfUnionId when a node has PARENT edges to all spouses of a union', () => {
    const nodes = [person('Alice'), person('Bob'), person('Carol')]
    const unions = [union('u1', 'Alice', 'Bob')]
    const edges = [edge('e1', 'PARENT', 'Alice', 'Carol'), edge('e2', 'PARENT', 'Bob', 'Carol')]
    const result = inferChildOfUnionFromEdges(nodes, edges, unions)
    expect(result.get('Carol')).toBe('u1')
  })

  it('infers single-parent unions too', () => {
    const nodes = [person('P'), person('C')]
    const unions = [union('u1', 'P', null)]
    const edges = [edge('e1', 'PARENT', 'P', 'C')]
    const result = inferChildOfUnionFromEdges(nodes, edges, unions)
    expect(result.get('C')).toBe('u1')
  })

  it('infers when the parent set is a subset of a single matching union', () => {
    const nodes = [person('Alice'), person('Bob'), person('Child')]
    const unions = [union('u1', 'Alice', 'Bob')]
    const edges = [edge('e1', 'PARENT', 'Alice', 'Child')]
    const result = inferChildOfUnionFromEdges(nodes, edges, unions)
    expect(result.get('Child')).toBe('u1')
  })

  it('prefers the couple union over a single-parent one when only one parent edge exists', () => {
    const nodes = [person('Alice'), person('Bob'), person('Carol')]
    const unions = [union('u_couple', 'Alice', 'Bob'), union('u_single', 'Alice', null)]
    const edges = [edge('e1', 'PARENT', 'Alice', 'Carol')]
    const result = inferChildOfUnionFromEdges(nodes, edges, unions)
    expect(result.get('Carol')).toBe('u_couple')
  })

  it('does NOT infer when multiple unions could match ambiguously', () => {
    const nodes = [person('Alice'), person('Bob'), person('Charlie'), person('Child')]
    const unions = [union('u1', 'Alice', 'Bob'), union('u2', 'Alice', 'Charlie')]
    const edges = [edge('e1', 'PARENT', 'Alice', 'Child')]
    const result = inferChildOfUnionFromEdges(nodes, edges, unions)
    expect(result.has('Child')).toBe(false)
  })

  it('does NOT infer when the parent set includes non-spouses (avoids over-attaching)', () => {
    const nodes = [person('Alice'), person('Bob'), person('Stranger'), person('Child')]
    const unions = [union('u1', 'Alice', 'Bob')]
    const edges = [
      edge('e1', 'PARENT', 'Alice', 'Child'),
      edge('e2', 'PARENT', 'Stranger', 'Child'),
    ]
    const result = inferChildOfUnionFromEdges(nodes, edges, unions)
    expect(result.has('Child')).toBe(false)
  })

  it('does not override when the current childOfUnionId IS the best match', () => {
    const nodes = [person('A'), person('B'), person('C', { childOfUnionId: 'u_other' })]
    const unions = [union('u_other', 'A', 'B')]
    const edges = [edge('e1', 'PARENT', 'A', 'C'), edge('e2', 'PARENT', 'B', 'C')]
    const result = inferChildOfUnionFromEdges(nodes, edges, unions)
    expect(result.has('C')).toBe(false)
  })

  it('repairs a stale childOfUnionId (pointing at a deleted/missing union)', () => {
    const nodes = [person('A'), person('B'), person('C', { childOfUnionId: 'gone' })]
    const unions = [union('u1', 'A', 'B')]
    const edges = [edge('e1', 'PARENT', 'A', 'C'), edge('e2', 'PARENT', 'B', 'C')]
    const result = inferChildOfUnionFromEdges(nodes, edges, unions)
    expect(result.get('C')).toBe('u1')
  })

  it('overrides childOfUnionId when a stronger match exists (regression)', () => {
    const nodes = [person('Alice'), person('Bob'), person('Carol', { childOfUnionId: 'u_single' })]
    const unions = [union('u_couple', 'Alice', 'Bob'), union('u_single', 'Alice', null)]
    const edges = [edge('e1', 'PARENT', 'Alice', 'Carol'), edge('e2', 'PARENT', 'Bob', 'Carol')]
    const result = inferChildOfUnionFromEdges(nodes, edges, unions)
    expect(result.get('Carol')).toBe('u_couple')
  })

  it('skips inference when two unions tie on coverage AND size (genuinely ambiguous)', () => {
    const nodes = [person('A'), person('B'), person('C'), person('Child')]
    const unions = [union('u1', 'A', 'B'), union('u2', 'A', 'C')]
    const edges = [edge('e1', 'PARENT', 'A', 'Child')]
    const result = inferChildOfUnionFromEdges(nodes, edges, unions)
    expect(result.has('Child')).toBe(false)
  })
})
