export type YandexOauthAppView = {
  configured: boolean
  hasSecret: boolean
  clientIdPreview: string | null
  scope: string | null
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
    return {
      configured: false,
      hasSecret: false,
      clientIdPreview: null,
      scope: null,
    }
  }
  const record = body as Record<string, unknown>
  return {
    configured: record.configured === true,
    hasSecret: record.hasSecret === true,
    clientIdPreview:
      typeof record.clientIdPreview === 'string' ? record.clientIdPreview : null,
    scope: typeof record.scope === 'string' ? record.scope : null,
  }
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

export async function saveYandexOauthApp(
  input: { clientId: string; clientSecret?: string; scope?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<YandexOauthAppView> {
  const result = await request('PUT', input, fetchImpl)
  if (result.status === 401) {
    throw new Error('UNAUTHENTICATED')
  }
  if (result.status !== 200) {
    const fields =
      result.body &&
      typeof result.body === 'object' &&
      (result.body as { fields?: Record<string, string> }).fields
    const message = fields
      ? Object.values(fields).join('; ')
      : 'Не удалось сохранить client_id'
    throw new Error(message)
  }
  return parseOauthAppView(result.body)
}

export async function clearYandexOauthApp(
  fetchImpl: typeof fetch = fetch,
): Promise<YandexOauthAppView> {
  const result = await request('DELETE', undefined, fetchImpl)
  if (result.status !== 200) {
    throw new Error('OAUTH_APP_CLEAR_FAILED')
  }
  return parseOauthAppView(result.body)
}
