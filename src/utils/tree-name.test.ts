import { describe, expect, it } from 'vitest'

import { getTreeName } from './tree-name'

describe('getTreeName', () => {
  const tree = { name: 'Khan', nameUr: 'خان' }

  it('uses the Urdu name only in the Urdu locale', () => {
    expect(getTreeName(tree, 'ur')).toBe('خان')
    expect(getTreeName(tree, 'en')).toBe('Khan')
  })

  it('falls back to name when there is no Urdu name', () => {
    expect(getTreeName({ name: 'Khan', nameUr: null }, 'ur')).toBe('Khan')
    expect(getTreeName({ name: 'Khan' }, 'ur')).toBe('Khan')
  })
})
