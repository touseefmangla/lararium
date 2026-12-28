/** Family name to display: the Urdu name in the Urdu locale, falling back to `name`. */
export const getTreeName = (
  tree: { name: string; nameUr?: string | null },
  locale: string
): string => (locale === 'ur' && tree.nameUr ? tree.nameUr : tree.name)
