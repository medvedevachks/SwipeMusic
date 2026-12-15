import { createProductionAuthGuards } from './auth/guards.ts'
import { createForgotPasswordLimiter } from './auth/rateLimit.ts'
import { loadConfig } from './config/env.ts'
import { openDatabase } from './db/database.ts'
import { startDevLanTurn } from './dev/lanTurn.ts'
import { listenAuthServer } from './http/server.ts'
import { createMailSender } from './mail/createMailSender.ts'
import { ensureSharedYandexOauthFromDevConfig } from './providers/ensureSharedYandexOauth.ts'
import { attachProviderSessionKey } from './providers/sessionKey.ts'

const config = attachProviderSessionKey(loadConfig())
const db = openDatabase(config.databasePath)
if (config.nodeEnv === 'development' && config.providerSessionKey) {
  const seeded = ensureSharedYandexOauthFromDevConfig({
    db,
    key: config.providerSessionKey,
  })
  if (seeded.applied) {
    console.log(`Yandex shared OAuth client loaded from ${seeded.source}`)
  }
}
const mail = createMailSender(config)
const limiter = createForgotPasswordLimiter(
  config.forgotPasswordLimit,
  config.forgotPasswordWindowMs,
)
const guards = createProductionAuthGuards()

const server = await listenAuthServer({ db, config, mail, limiter, ...guards })
const address = server.address()
const port = typeof address === 'object' && address ? address.port : config.port
console.log(`Swipe Music auth listening on 127.0.0.1:${port}`)
const turn = await startDevLanTurn({
  nodeEnv: config.nodeEnv,
  secret: process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN ?? '',
})
if (turn) {
  console.log(`DEV TURN ${turn.host}:${turn.port}`)
}
