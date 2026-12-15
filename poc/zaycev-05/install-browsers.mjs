import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { homedir } from 'node:os'

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const base = process.env.LOCALAPPDATA || join(homedir(), '.cache')
  process.env.PLAYWRIGHT_BROWSERS_PATH = join(base, 'ms-playwright')
}

console.log(
  JSON.stringify(
    {
      node: process.version,
      browsersPath: process.env.PLAYWRIGHT_BROWSERS_PATH,
      note: 'Installs Playwright Chromium + headless shell into a stable user cache',
    },
    null,
    2,
  ),
)

const result = spawnSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['playwright', 'install', 'chromium'],
  {
    env: process.env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  },
)

process.exit(result.status ?? 1)
