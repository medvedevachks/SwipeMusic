import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBotServer } from './server.mjs'

const ROOT = dirname(fileURLToPath(import.meta.url))
const ARTIFACTS = join(ROOT, 'artifacts')
mkdirSync(ARTIFACTS, { recursive: true })

function post(port, token, body) {
  return fetch(`http://127.0.0.1:${port}/api/command`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  }).then(async (response) => ({ status: response.status, body: await response.json() }))
}

const port = Number(process.env.ZAYCEV_BOT_PORT ?? 8796)
const { server, token, bot } = createBotServer()
await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))

const steps = []
function record(name, result) {
  const ok = result.body?.ok === true
  steps.push({ name, ok, status: result.status, body: result.body })
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${name}\n`)
  return ok
}

let failed = false
try {
  const denied = await fetch(`http://127.0.0.1:${port}/api/state`)
  steps.push({ name: 'auth', ok: denied.status === 401, status: denied.status })
  process.stdout.write(`${denied.status === 401 ? 'PASS' : 'FAIL'} auth\n`)
  if (denied.status !== 401) failed = true

  if (!record('start', await post(port, token, { op: 'start' }))) failed = true
  const search = await post(port, token, { op: 'search', query: 'Крылья' })
  const hits = search.body?.hits ?? []
  const picked = hits.find(
    (hit) => /rozhden/i.test(hit.artist) && /крыл/i.test(hit.title),
  )
  steps.push({
    name: 'search',
    ok: Boolean(picked) && hits.length > 0,
    count: hits.length,
    picked: picked ?? null,
    sample: hits.slice(0, 5),
  })
  process.stdout.write(`${picked ? 'PASS' : 'FAIL'} search count=${hits.length}\n`)
  if (!picked) failed = true

  if (picked) {
    if (!record('open', await post(port, token, { op: 'open', hit: picked }))) failed = true
    if (!record('play', await post(port, token, { op: 'play', hit: picked }))) failed = true
    if (!record('pause', await post(port, token, { op: 'pause' }))) failed = true
    if (!record('seek', await post(port, token, { op: 'seek', ratio: 0.45 }))) failed = true
    if (!record('next', await post(port, token, { op: 'next' }))) failed = true
  }
} finally {
  writeFileSync(join(ARTIFACTS, 'accept.json'), JSON.stringify({ failed, steps }, null, 2))
  await bot.stop()
  server.close()
}

process.exit(failed ? 1 : 0)
