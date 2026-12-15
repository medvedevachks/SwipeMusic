import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { playerMatchesHit } from '../zaycev-06/playTarget.mjs'
import { createStandServer } from './server.mjs'
import { ZaycevBrowser } from '../zaycev-06/bot.mjs'

const ROOT = dirname(fileURLToPath(import.meta.url))
const ARTIFACTS = join(ROOT, 'artifacts')
mkdirSync(ARTIFACTS, { recursive: true })

const steps = []
let failed = false

function record(step) {
  steps.push(step)
  process.stdout.write(`${step.ok ? 'PASS' : 'FAIL'} ${step.name}\n`)
  if (!step.ok) failed = true
  return step.ok
}

const stand = createStandServer(
  new ZaycevBrowser({ artifactDir: ARTIFACTS }),
)
const { server, token } = stand
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const base = `http://127.0.0.1:${address.port}`

async function command(body, auth = token) {
  const response = await fetch(`${base}/api/command`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    },
    body: JSON.stringify(body),
  })
  const json = await response.json()
  return { status: response.status, json }
}

try {
  const anon = await command({ op: 'state' }, '')
  record({ name: 'auth', ok: anon.status === 401, status: anon.status })

  const started = await command({ op: 'start' })
  record({ name: 'start', ok: started.json.ok === true, href: started.json.href })

  const search = await command({ op: 'search', query: 'Крылья' })
  const wings = (search.json.hits ?? []).find(
    (hit) => /крыл/i.test(hit.title) && /rozhden/i.test(hit.artist),
  )
  record({
    name: 'search',
    ok: search.json.ok === true && Boolean(wings),
    count: search.json.hits?.length ?? 0,
    externalId: wings?.externalId ?? null,
  })

  const play = wings ? await command({ op: 'play', hit: wings }) : { json: { ok: false } }
  record({
    name: 'play',
    ok: play.json.ok === true && play.json.match?.ok === true,
    externalId: play.json.externalId ?? null,
    playerInfo: play.json.after?.playerInfo ?? null,
    advanced: play.json.advanced === true,
  })

  const pause = await command({ op: 'pause' })
  record({ name: 'pause', ok: pause.json.ok === true })

  const resume = wings ? await command({ op: 'play', hit: wings }) : { json: { ok: false } }
  record({
    name: 'resume-same-track',
    ok: resume.json.ok === true && resume.json.match?.ok === true,
    playerInfo: resume.json.after?.playerInfo ?? null,
  })

  const seek = await command({ op: 'seek', ratio: 0.45 })
  record({ name: 'seek', ok: seek.json.ok === true, delta: seek.json.delta ?? null })

  const next = await command({ op: 'next' })
  record({
    name: 'next',
    ok: next.json.ok === true,
    before: next.json.before?.playerInfo ?? null,
    after: next.json.after?.playerInfo ?? null,
  })

  const previous = await command({ op: 'previous' })
  const backToWings = wings
    ? playerMatchesHit(previous.json.after?.playerInfo, wings).ok
    : false
  record({
    name: 'previous',
    ok: previous.json.ok === true,
    before: previous.json.before?.playerInfo ?? null,
    after: previous.json.after?.playerInfo ?? null,
    backToWings,
  })

  if (wings && previous.json.after?.playing !== true) {
    await command({ op: 'play', hit: wings })
  }
  const during = await command({ op: 'search', query: 'Без тебя' })
  const duringStateOk =
    during.json.ok === true &&
    (!during.json.playbackAfter ||
      (wings ? playerMatchesHit(during.json.playerInfoAfter, wings).ok : false))
  record({
    name: 'search-while-playing',
    ok: duringStateOk,
    via: during.json.via ?? null,
    count: during.json.hits?.length ?? 0,
    playbackBefore: during.json.playbackBefore === true,
    playbackAfter: during.json.playbackAfter === true,
    playerInfoAfter: during.json.playerInfoAfter ?? null,
  })

  const other = (during.json.hits ?? []).find((hit) => hit.externalId !== wings?.externalId)
  const switched = other ? await command({ op: 'play', hit: other }) : { json: { ok: false } }
  const switchedAway = wings
    ? !playerMatchesHit(switched.json.after?.playerInfo, wings).ok
    : false
  record({
    name: 'switch-track',
    ok: switched.json.ok === true && switched.json.match?.ok === true && switchedAway,
    externalId: other?.externalId ?? null,
    playerInfo: switched.json.after?.playerInfo ?? null,
  })

  const capture = await command({ op: 'capture' })
  record({
    name: 'capture',
    ok:
      capture.json.ok === true &&
      capture.json.connectedToZaycev === false &&
      capture.json.verdict?.forwardToSwipe === false &&
      capture.json.verdict?.status === 'BLOCKED',
    dom: capture.json.dom ?? null,
    verdict: capture.json.verdict ?? null,
  })

  const tone = await command({ op: 'webrtc' })
  record({
    name: 'webrtc-tone',
    ok: tone.json.ok === true && tone.json.connectedToZaycev === false && tone.json.transport === 'tone.wav',
    contract: {
      transport: tone.json.transport,
      connectedToZaycev: tone.json.connectedToZaycev,
      bind: tone.json.bind,
    },
  })
} finally {
  writeFileSync(join(ARTIFACTS, 'accept.json'), JSON.stringify({ failed, steps }, null, 2))
  await stand.bot.stop()
  await new Promise((resolve) => server.close(resolve))
}

if (failed) process.exit(1)
