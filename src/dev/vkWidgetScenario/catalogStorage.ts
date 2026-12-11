import {
  VK_WIDGET_CATALOG_KEY,
  type VkWidgetPocTrack,
} from './tracks.ts'

export type VkWidgetCatalogItem = VkWidgetPocTrack & {
  savedAt: string
}

export function readVkWidgetCatalog(): VkWidgetCatalogItem[] {
  try {
    const raw = localStorage.getItem(VK_WIDGET_CATALOG_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as VkWidgetCatalogItem[]) : []
  } catch {
    return []
  }
}

export function writeVkWidgetCatalog(items: VkWidgetCatalogItem[]): void {
  localStorage.setItem(VK_WIDGET_CATALOG_KEY, JSON.stringify(items))
}

export function saveVkWidgetTrack(track: VkWidgetPocTrack): VkWidgetCatalogItem[] {
  const current = readVkWidgetCatalog()
  if (current.some((row) => row.id === track.id)) {
    return current
  }
  const next = [
    ...current,
    { ...track, savedAt: new Date().toISOString() },
  ]
  writeVkWidgetCatalog(next)
  return next
}
