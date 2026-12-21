import { DEFAULT_SETTINGS, type AppInfo, type AppSettings, type Language } from '@/lib/contract'
import type { SceneKind } from '@/lib/procedural/types'
import { WEDDING_SCENES } from './shoot'

const DAY = 86_400_000

export const SCENE_LABELS: Partial<Record<Language, Record<SceneKind, string>>> & { en: Record<SceneKind, string> } = {
  fr: {
    prep: 'Préparatifs',
    ceremony: 'Cérémonie',
    groups: 'Photos de groupe',
    couple: 'Séance couple',
    cocktail: "Vin d'honneur",
    dinner: 'Dîner',
    party: 'Soirée dansante',
  },
  en: {
    prep: 'Getting ready',
    ceremony: 'Ceremony',
    groups: 'Group photos',
    couple: 'Couple session',
    cocktail: 'Cocktail hour',
    dinner: 'Dinner',
    party: 'Dance party',
  },
  es: {
    prep: 'Preparativos',
    ceremony: 'Ceremonia',
    groups: 'Fotos de grupo',
    couple: 'Sesión de pareja',
    cocktail: 'Cóctel',
    dinner: 'Cena',
    party: 'Fiesta',
  },
  de: {
    prep: 'Vorbereitungen',
    ceremony: 'Trauung',
    groups: 'Gruppenfotos',
    couple: 'Paarshooting',
    cocktail: 'Sektempfang',
    dinner: 'Abendessen',
    party: 'Party',
  },
  it: {
    prep: 'Preparativi',
    ceremony: 'Cerimonia',
    groups: 'Foto di gruppo',
    couple: 'Servizio di coppia',
    cocktail: 'Aperitivo',
    dinner: 'Cena',
    party: 'Festa',
  },
}

export const MOCK_APP_INFO: AppInfo = {
  version: '1.1.3',
  platform: 'macos',
  arch: 'aarch64',
  accelerator: 'CPU',
  modelsReady: true,
  capabilities: { faces: true, eyes: true, embeddings: true, aesthetic: true, textSearch: true },
  cpuThreads: 10,
  memoryBytes: 16 * 1024 ** 3,
  cpuCores: 10,
}

/** The newer version `?mockUpdate=available` publishes. */
export const MOCK_UPDATE_VERSION = '1.1.0'

/** Its release notes, written like a CHANGELOG.md section (English, then French). */
export const MOCK_UPDATE_NOTES = `- **Convert to JPEG** straight from the review.
- Faster grid on shoots of 5,000 photos.
- Fixes for Fujifilm RAF previews.

<details><summary>Français</summary>

- **Conversion en JPEG**, directement depuis la revue.
- Grille plus rapide sur les séances de 5 000 photos.
- Corrections des aperçus RAF de Fujifilm.

</details>`

export const MOCK_SETTINGS: AppSettings = {
  theme: 'dark',
  language: 'fr',
  acceleration: 'auto',
  background: false,
  cull: { ...DEFAULT_SETTINGS },
  onboarded: true,
  cacheDir: '/Users/camille/Library/Caches/io.github.juniormayhe.dupimg-remover',
  cacheSizeBytes: 1_934_000_000,
}

export interface MockProjectDef {
  id: string
  name: string
  rootPath: string
  count: number
  seed: number
  scenes: SceneKind[]
  twins: boolean
  /** day of the shoot (days before now) */
  shotDaysAgo: number
  openedDaysAgo: number
  analyzed: { daysAgo: number } | null
}

const ROOT = '/Users/camille/Photos/2026'

export const MOCK_PROJECTS: MockProjectDef[] = [
  {
    id: 'prj-lea-thomas',
    name: 'Mariage Léa & Thomas',
    rootPath: `${ROOT}/2026-10-24 Mariage Léa & Thomas`,
    count: 1284,
    seed: 7,
    scenes: WEDDING_SCENES,
    twins: true,
    shotDaysAgo: 10,
    openedDaysAgo: 0.08,
    analyzed: { daysAgo: 1.2 },
  },
  {
    id: 'prj-ines-karim',
    name: 'Mariage Inès & Karim',
    rootPath: `${ROOT}/2026-09-12 Mariage Inès & Karim – Domaine de Kerlann`,
    count: 2136,
    seed: 21,
    scenes: WEDDING_SCENES,
    twins: false,
    shotDaysAgo: 52,
    openedDaysAgo: 6,
    analyzed: { daysAgo: 20 },
  },
  {
    id: 'prj-manon-hugo',
    name: 'Séance couple Manon & Hugo',
    rootPath: `${ROOT}/2026-10-05 Séance couple Manon & Hugo`,
    count: 214,
    seed: 33,
    scenes: ['couple', 'cocktail'],
    twins: false,
    shotDaysAgo: 29,
    openedDaysAgo: 12,
    analyzed: { daysAgo: 27 },
  },
  {
    id: 'prj-bapteme-jules',
    name: 'Baptême de Jules',
    rootPath: `${ROOT}/2026-10-19 Baptême de Jules`,
    count: 356,
    seed: 48,
    scenes: ['ceremony', 'groups', 'cocktail', 'dinner'],
    twins: true,
    shotDaysAgo: 15,
    openedDaysAgo: 14,
    analyzed: null,
  },
  {
    id: 'prj-emma-grossesse',
    name: 'Séance grossesse Emma',
    rootPath: `${ROOT}/2026-09-28 Séance grossesse Emma`,
    count: 168,
    seed: 57,
    scenes: ['couple'],
    twins: false,
    shotDaysAgo: 49,
    openedDaysAgo: 19,
    analyzed: { daysAgo: 45 },
  },
  {
    id: 'prj-sarah-paul',
    name: 'Mariage Sarah & Paul',
    rootPath: `${ROOT}/2026-09-05 Mariage Sarah & Paul`,
    count: 1642,
    seed: 55,
    scenes: WEDDING_SCENES,
    twins: true,
    shotDaysAgo: 72,
    openedDaysAgo: 24,
    analyzed: { daysAgo: 63 },
  },
  {
    id: 'prj-le-gall',
    name: 'Famille Le Gall',
    rootPath: `${ROOT}/2026-08-30 Famille Le Gall`,
    count: 236,
    seed: 64,
    scenes: ['groups', 'couple'],
    twins: false,
    shotDaysAgo: 78,
    openedDaysAgo: 31,
    analyzed: { daysAgo: 70 },
  },
  {
    id: 'prj-clara-evjf',
    name: 'EVJF Clara',
    rootPath: `${ROOT}/2026-08-16 EVJF Clara`,
    count: 412,
    seed: 72,
    scenes: ['cocktail', 'party'],
    twins: true,
    shotDaysAgo: 92,
    openedDaysAgo: 38,
    analyzed: { daysAgo: 88 },
  },
  {
    id: 'prj-camille-antoine',
    name: 'Mariage Camille & Antoine',
    rootPath: `${ROOT}/2026-07-25 Mariage Camille & Antoine – Manoir de Kerbiquet`,
    count: 1928,
    seed: 81,
    scenes: WEDDING_SCENES,
    twins: true,
    shotDaysAgo: 114,
    openedDaysAgo: 52,
    analyzed: { daysAgo: 108 },
  },
  {
    id: 'prj-lou-naissance',
    name: 'Naissance de Lou',
    rootPath: `${ROOT}/2026-07-11 Naissance de Lou`,
    count: 142,
    seed: 86,
    scenes: ['prep', 'couple'],
    twins: false,
    shotDaysAgo: 128,
    openedDaysAgo: 66,
    analyzed: { daysAgo: 125 },
  },
  {
    id: 'prj-helix-corporate',
    name: 'Portraits corporate Helix',
    rootPath: `${ROOT}/2026-06-24 Portraits corporate Helix`,
    count: 318,
    seed: 93,
    scenes: ['groups'],
    twins: true,
    shotDaysAgo: 145,
    openedDaysAgo: 80,
    analyzed: { daysAgo: 140 },
  },
  {
    id: 'prj-julie-mathis',
    name: 'Mariage Julie & Mathis',
    rootPath: `${ROOT}/2026-06-13 Mariage Julie & Mathis`,
    count: 1374,
    seed: 104,
    scenes: WEDDING_SCENES,
    twins: true,
    shotDaysAgo: 156,
    openedDaysAgo: 95,
    analyzed: { daysAgo: 150 },
  },
  {
    id: 'prj-alba-bapteme',
    name: 'Baptême d’Alba',
    rootPath: `${ROOT}/2026-05-31 Baptême d’Alba`,
    count: 274,
    seed: 117,
    scenes: ['ceremony', 'groups', 'dinner'],
    twins: false,
    shotDaysAgo: 169,
    openedDaysAgo: 120,
    analyzed: { daysAgo: 165 },
  },
]

export const NEW_FOLDER = {
  name: '2026-11-01 Mariage Chloé & Maxime',
  rootPath: `${ROOT}/2026-11-01 Mariage Chloé & Maxime`,
  count: 1186,
  seed: 91,
}

export function daysAgo(days: number, now = Date.now()): number {
  return Math.round(now - days * DAY)
}

/**
 * Midnight `days` ago, in UTC: EXIF capture times carry no time zone and the
 * engine reads them as UTC, so the UI formats them in UTC too.
 */
export function shootDay(days: number, now = Date.now()): number {
  const d = new Date(now - days * DAY)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}
