import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const data = JSON.parse(
  readFileSync(join(root, 'artifacts', 'track-next-data.json'), 'utf8'),
)
const track = data?.props?.pageProps?.track
writeFileSync(
  join(root, 'artifacts', 'track-object.json'),
  JSON.stringify(track, null, 2),
)
console.log(
  JSON.stringify(
    {
      keys: track ? Object.keys(track) : null,
      track,
      hrefCanonical: data?.props?.pageProps?.hrefCanonical,
    },
    null,
    2,
  ),
)
