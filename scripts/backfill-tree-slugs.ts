/**
 * One-shot migration: give every tree whose slug is not already a UUID a random UUID
 * slug. Old /trees/<slug> links stop working. Idempotent. Dry run unless --apply.
 *
 * Usage: npx tsx scripts/backfill-tree-slugs.ts [--apply]
 */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import crypto from 'node:crypto'

dotenv.config()

const db = new PrismaClient()

const apply = process.argv.slice(2).includes('--apply')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function main() {
  const trees = await db.tree.findMany({ select: { id: true, slug: true } })
  const stale = trees.filter((tree) => !UUID.test(tree.slug))
  console.log(
    `${stale.length} of ${trees.length} tree(s) need a new slug${apply ? '' : ' [dry-run]'}`
  )

  for (const tree of stale) {
    const slug = crypto.randomUUID()
    console.log(`- ${tree.id}: ${tree.slug} -> ${slug}`)
    if (apply) await db.tree.update({ where: { id: tree.id }, data: { slug } })
  }

  console.log(apply ? 'Done.' : 'Nothing written. Re-run with --apply to write.')
}

main()
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
  .finally(() => db.$disconnect())
