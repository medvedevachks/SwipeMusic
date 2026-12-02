export type YandexOauthAppView = {
  /** Общий или legacy OAuth-клиент настроен на backend. */
  configured: boolean
}

const OAUTH_APP_URL = '/api/me/providers/yandex/oauth-app'

async function request(
  method: string,
  body?: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; body: unknown }> {
  const response = await fetchImpl(OAUTH_APP_URL, {
    method,
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  let parsed: unknown = null
  try {
    parsed = await response.json()
  } catch {
    parsed = null
  }
  return { status: response.status, body: parsed }
}

export function parseOauthAppView(body: unknown): YandexOauthAppView {
  if (!body || typeof body !== 'object') {
    return { configured: false }
  }
  const record = body as Record<string, unknown>
  return { configured: record.configured === true }
}

export async function readYandexOauthApp(
  fetchImpl: typeof fetch = fetch,
): Promise<YandexOauthAppView> {
  const result = await request('GET', undefined, fetchImpl)
  if (result.status === 401) {
    throw new Error('UNAUTHENTICATED')
  }
  if (result.status !== 200) {
    throw new Error('OAUTH_APP_STATUS_FAILED')
  }
  return parseOauthAppView(result.body)
}
