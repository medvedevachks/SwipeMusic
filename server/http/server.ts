import { createServer, type Server } from 'node:http'
import {
  createLoginRateLimiter,
  createRegisterRateLimiter,
  type ForgotPasswordLimiter,
  type LoginRateLimiter,
  type RegisterRateLimiter,
} from '../auth/rateLimit.ts'
import { createPasswordWorkLimiter, type PasswordWorkLimiter } from '../auth/passwordWork.ts'
import {
  addZaycevLogoutHook,
  attachAudioBridge,
  handleAudioBridgeHttp,
  type AudioBridgeState,
} from '../dev/audioBridge.ts'
import { stopStandSession } from '../dev/standLogout.ts'
import type { MailSender } from '../mail/MailSender.ts'
import { handleAuthRequest } from './authRoutes.ts'
import { handleLibraryRequest } from './libraryRoutes.ts'
import {
  handleYandexMusicProxy,
  handleYandexProviderRequest,
  type YandexRouteContext,
} from './yandexRoutes.ts'
import { isTrustedProxyPeer } from './clientIp.ts'
import { evaluateOrigin } from './originPolicy.ts'
import { handleRuntimeConfig, RUNTIME_CONFIG_PATH } from './runtimeConfig.ts'
import { handleHealth, handleYandexFetchProxy, handleYandexOauthProxy } from './yandexEdge.ts'
import type { HostResolver } from './yandexFetchPolicy.ts'
import type { YandexUpstream } from '../providers/yandexSession.ts'
import { handleZaycevDevHtmlFetch } from './zaycevDevFetch.ts'
import { handleZaycevStandProxy } from './zaycevStandProxy.ts'

export type AuthServerOptions = YandexRouteContext & {
  mail: MailSender
  limiter: ForgotPasswordLimiter
  loginLimiter?: LoginRateLimiter
  registerLimiter?: RegisterRateLimiter
  passwordWork?: PasswordWorkLimiter
  yandexOauthUpstream?: YandexUpstream
  yandexMetadataUpstream?: YandexUpstream
  resolveMetadataHost?: HostResolver
}

export type AuthServerWithBridge = Server & {
  audioBridgeState?: () => AudioBridgeState
}

export function createAuthServer(options: AuthServerOptions): AuthServerWithBridge {
  const loginLimiter = options.loginLimiter ?? createLoginRateLimiter()
  const registerLimiter = options.registerLimiter ?? createRegisterRateLimiter()
  const passwordWork = options.passwordWork ?? createPasswordWorkLimiter(4)
  const authOptions = { ...options, loginLimiter, registerLimiter, passwordWork }

  const attached = {
    hub: null as ReturnType<typeof attachAudioBridge>['hub'] | null,
    directory: null as ReturnType<typeof attachAudioBridge>['directory'] | null,
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const standRelease =
      (req.method ?? 'GET').toUpperCase() === 'POST' &&
      url.pathname === '/api/dev/audio-bridge/release' &&
      isTrustedProxyPeer(req.socket?.remoteAddress)
    const originDecision = evaluateOrigin({
      method: req.method ?? 'GET',
      origin: req.headers.origin,
      secFetchSite: req.headers['sec-fetch-site'],
      allowedOrigins: options.config.allowedOrigins,
    })
    if (!originDecision.ok && !standRelease) {
      const payload = JSON.stringify({ error: 'FORBIDDEN_ORIGIN' })
      res.writeHead(403, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(payload),
      })
      res.end(payload)
      return
    }

    const { pathname } = url
    const handler = pathname.startsWith('/api/dev/audio-bridge')
      ? Promise.resolve(
          attached.hub
            ? handleAudioBridgeHttp(req, res, options, attached.directory!)
            : (() => {
                const payload = JSON.stringify({ error: 'NOT_FOUND' })
                res.writeHead(404, {
                  'Content-Type': 'application/json; charset=utf-8',
                  'Cache-Control': 'no-store',
                  'Content-Length': Buffer.byteLength(payload),
                })
                res.end(payload)
                return true
              })(),
        )
      : pathname === RUNTIME_CONFIG_PATH
      ? Promise.resolve(handleRuntimeConfig(req, res))
      : pathname === '/api/health'
      ? Promise.resolve(handleHealth(req, res))
      : pathname === '/api/dev/zaycev-html'
        ? handleZaycevDevHtmlFetch(req, res, {
            nodeEnv: options.config.nodeEnv,
          })
        : pathname === '/api/dev/zaycev-stand/command'
          ? handleZaycevStandProxy(req, res, {
              nodeEnv: options.config.nodeEnv,
              db: options.db,
              config: options.config,
              bridges: attached.directory ?? undefined,
            })
      : pathname.startsWith('/api/yandex-oauth')
        ? handleYandexOauthProxy(req, res, options)
        : pathname === '/api/yandex-fetch'
          ? handleYandexFetchProxy(req, res, options)
          : pathname.startsWith('/api/yandex-music')
            ? handleYandexMusicProxy(req, res, options)
            : pathname.startsWith('/api/me/providers/')
              ? handleYandexProviderRequest(req, res, options)
              : pathname.startsWith('/api/me')
                ? handleLibraryRequest(req, res, options)
                : handleAuthRequest(req, res, authOptions)

    void handler.catch((error: unknown) => {
      if (res.headersSent) {
        res.end()
        return
      }
      const message = error instanceof Error ? error.name : 'Error'
      console.error(`auth request failed: ${message}`)
      const payload = JSON.stringify({ error: 'INTERNAL' })
      res.writeHead(500, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(payload)
    })
  }) as AuthServerWithBridge

  const bridge = attachAudioBridge(server, options)
  attached.hub = bridge.hub
  attached.directory = bridge.directory
  const removeStandStop = addZaycevLogoutHook((userId) => {
    void stopStandSession(userId)
  })
  server.on('close', () => removeStandStop())
  server.audioBridgeState = () => ({ ...bridge.hub.state })

  return server
}

export function listenAuthServer(options: AuthServerOptions): Promise<AuthServerWithBridge> {
  const server = createAuthServer(options)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.config.port, '127.0.0.1', () => {
      server.off('error', reject)
      resolve(server)
    })
  })
}
