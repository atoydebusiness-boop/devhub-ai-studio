import * as z from 'zod'

import type { InstalledSkill } from './skill'

const localizedTextSchema = z.object({ en: z.string(), zh: z.string().nullable() })

const marketplaceSkillSchema = z.object({
  id: z.string().min(1),
  name: localizedTextSchema,
  description: localizedTextSchema,
  domain: z.string(),
  author: z.string(),
  version: z.string(),
  tags: z.array(z.string()),
  githubRepoUrl: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  icon: z.string().nullable(),
  packageName: z.string().nullable(),
  packageSize: z.number().int().nonnegative().nullable(),
  hasPackage: z.boolean(),
  downloadUrl: z.url().nullable(),
  downloads: z.number().int().nonnegative(),
  releaseDate: z.string()
})

const marketplaceSkillDetailSchema = marketplaceSkillSchema.extend({ longDescription: localizedTextSchema })

type MarketplaceSkillBase = z.infer<typeof marketplaceSkillSchema>
export type MarketplaceSkillMember = { path: string; name: string; description?: string }
export type MarketplaceSkill = Omit<MarketplaceSkillBase, 'downloads'> & {
  downloads: number | null
  subscription?: { sourceId: string; kind: 'github' | 'zip'; url: string }
  members: MarketplaceSkillMember[]
  membersKnown: boolean
  isCollection: boolean
}
export type MarketplaceSkillDetail = MarketplaceSkill &
  Pick<z.infer<typeof marketplaceSkillDetailSchema>, 'longDescription'>
export type MarketplaceInstallResult = {
  members: MarketplaceSkillMember[]
  installed: InstalledSkill[]
  alreadyInstalled: InstalledSkill[]
  failed: Array<{ path: string; name: string; error: string }>
}

export type SkillSubscriptionSource = {
  id: string
  url: string
  name: string
  kind: 'github' | 'rss' | 'json'
  createdAt: number
}

export type SkillSubscriptionSnapshot = {
  source: SkillSubscriptionSource
  items: MarketplaceSkillDetail[]
  fetchedAt: number
  skipped: number
}
