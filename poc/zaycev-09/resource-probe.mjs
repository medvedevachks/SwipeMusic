import { chromium } from 'playwright'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

function chromePids() {
  const listed = spawnSync(
    'powershell',
    ['-NoProfile', '-Command', "(Get-CimInstance Win32_Process -Filter \"Name = 'chrome.exe'\").ProcessId -join ','"],
    { encoding: 'utf8' },
  )
  return new Set(String(listed.stdout).split(',').map((item) => Number(item)).filter((item) => item > 0))
}

const dir = mkdtempSync(join(tmpdir(), 'zaycev-09-ram-'))
const before = chromePids()
const browsers = []
for (let index = 0; index < 3; index += 1) {
  const context = await chromium.launchPersistentContext(join(dir, String(index)), {
    channel: 'chrome',
    headless: false,
    viewport: { width: 800, height: 600 },
  })
  const page = context.pages()[0] ?? (await context.newPage())
  await page.goto('about:blank')
  browsers.push(context)
}
const after = [...chromePids()].filter((pid) => !before.has(pid))
const sample = spawnSync(
  'powershell',
  ['-NoProfile', '-Command', `$ids = @(${after.join(',')}); if ($ids.Count -eq 0) { 0 } else { (Get-Process -Id $ids -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum }`],
  { encoding: 'utf8' },
)
const bytes = Number(String(sample.stdout).trim())
for (const context of browsers) await context.close()
rmSync(dir, { recursive: true, force: true })
process.stdout.write(`${JSON.stringify({ chromeProfiles: 3, workingSetBytes: Number.isFinite(bytes) ? bytes : null })}\n`)
