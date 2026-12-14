import { getSourceDisplayName } from '../../utils/sourceDisplay'
import {
  getPlaybackAvailabilitySourceIndex,
  resolveSearchTrackPlayabilityFromIndex,
  searchPlayabilityLabel,
} from '../../services/searchEngine/searchPlayability.ts'
import { usePlaybackAvailabilityStore } from '../../store/playbackAvailabilityStore.ts'
import type { Track } from '../../types/track'

type SearchResultRowProps = {
  track: Track
  onPlay: () => void
  onOpenArtist?: () => void
  onOpenAlbum?: () => void
}

export function SearchResultRow({
  track,
  onPlay,
  onOpenArtist,
  onOpenAlbum,
}: SearchResultRowProps) {
  const playability = usePlaybackAvailabilityStore((state) => {
    const index = getPlaybackAvailabilitySourceIndex(state.byCanonicalId)
    return resolveSearchTrackPlayabilityFromIndex(track, index)
  })
  const playabilityLabel =
    track.sourceId === 'zaycev'
      ? 'На сайте Zaycev'
      : searchPlayabilityLabel(playability)
  const sourceLabel = getSourceDisplayName(track.sourceId)
  const album = track.album?.trim() || null
  const canOpenArtist = Boolean(onOpenArtist && track.artistExternalId)
  const canOpenAlbum = Boolean(onOpenAlbum && track.albumExternalId && album)

  return (
    <div
      className="flex w-full min-h-14 items-start gap-3 px-3 py-3 sm:items-center sm:gap-4 sm:px-4"
      data-testid="search-result-row"
    >
      <button
        type="button"
        className="mt-0.5 h-12 w-12 shrink-0 rounded-lg bg-cover bg-center transition-opacity hover:opacity-90 sm:mt-0 sm:h-14 sm:w-14"
        style={
          track.coverUrl
            ? { backgroundImage: `url(${track.coverUrl})` }
            : {
                backgroundColor: track.coverColor ?? 'var(--color-accent)',
              }
        }
        onClick={onPlay}
        aria-label={
          track.sourceId === 'zaycev'
            ? `Открыть на Zaycev.net: ${track.title} — ${track.artist}`
            : `Воспроизвести ${track.title} — ${track.artist}`
        }
        data-testid="search-result-play"
      />

      <div className="min-w-0 flex-1 space-y-0.5">
        <button
          type="button"
          className="block w-full truncate text-left text-sm font-medium text-[var(--color-fg)] hover:underline sm:text-[15px]"
          onClick={onPlay}
        >
          {track.title}
        </button>

        {canOpenArtist ? (
          <button
            type="button"
            className="block w-full truncate text-left text-xs text-[var(--color-muted)] hover:text-[var(--color-accent)] hover:underline sm:text-sm"
            onClick={onOpenArtist}
            data-testid="search-result-artist-link"
          >
            {track.artist}
          </button>
        ) : (
          <span className="block truncate text-xs text-[var(--color-muted)] sm:text-sm">
            {track.artist}
          </span>
        )}

        {album ? (
          canOpenAlbum ? (
            <button
              type="button"
              className="block w-full truncate text-left text-xs text-[var(--color-muted)] hover:text-[var(--color-accent)] hover:underline"
              onClick={onOpenAlbum}
              data-testid="search-result-album-link"
            >
              {album}
            </button>
          ) : (
            <span className="block truncate text-xs text-[var(--color-muted)]">
              {album}
            </span>
          )
        ) : null}

        <span className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="rounded-md bg-[color-mix(in_oklab,var(--color-accent)_14%,transparent)] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--color-accent)]">
            {sourceLabel}
          </span>
          {playabilityLabel ? (
            <span
              className={
                playability === 'unavailable'
                  ? 'rounded-md bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-400'
                  : 'rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400'
              }
              data-playability={playability}
            >
              {playabilityLabel}
            </span>
          ) : null}
        </span>
      </div>
    </div>
  )
}
