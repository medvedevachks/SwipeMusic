/** Реальные треки и плейлист из VK-MUSIC-03 / 04. Только DEV. */
export type VkWidgetPocTrack = {
  id: string
  sourceId: 'vk-widget'
  externalId: string
  title: string
  artist: string
  audioHref: string
}

export const VK_WIDGET_PLAYLIST = {
  ownerId: -147845620,
  playlistId: 5,
  hash: 'c09c1c34cdf7190efb',
  playlistUrl: 'https://vk.ru/music/playlist/-147845620_5_c09c1c34cdf7190efb',
  elementId: 'vk_playlist_-147845620_5',
} as const

export const VK_WIDGET_POC_TRACKS: VkWidgetPocTrack[] = [
  {
    id: 'vk-widget:-2001632841_157632841',
    sourceId: 'vk-widget',
    externalId: '-2001632841_157632841',
    title: 'Все решено',
    artist: 'TAKETAKE, Elvira T',
    audioHref: 'https://vk.ru/audio-2001632841_157632841',
  },
  {
    id: 'vk-widget:-2001846219_157846219',
    sourceId: 'vk-widget',
    externalId: '-2001846219_157846219',
    title: 'ДЭНЧИК',
    artist: 'SEEMEE',
    audioHref: 'https://vk.ru/audio-2001846219_157846219',
  },
  {
    id: 'vk-widget:-2001796467_157796467',
    sourceId: 'vk-widget',
    externalId: '-2001796467_157796467',
    title: 'DIVA',
    artist: 'CREAM SODA',
    audioHref: 'https://vk.ru/audio-2001796467_157796467',
  },
  {
    id: 'vk-widget:-2001820155_157820155',
    sourceId: 'vk-widget',
    externalId: '-2001820155_157820155',
    title: 'Четыре лапы',
    artist: 'Так Надо, Минаева',
    audioHref: 'https://vk.ru/audio-2001820155_157820155',
  },
  {
    id: 'vk-widget:-2001856407_157856407',
    sourceId: 'vk-widget',
    externalId: '-2001856407_157856407',
    title: '24s',
    artist: 'Джон Гарик',
    audioHref: 'https://vk.ru/audio-2001856407_157856407',
  },
]

export const VK_WIDGET_CATALOG_KEY = 'swipe-music.dev.vk-music-04.catalog.v1'
