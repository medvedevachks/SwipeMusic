import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export type StoredOauthAppCredentials = {
  clientId: string
  clientSecret: string
  scope?: string
}

type Envelope = {
  v: 1
  alg: 'A256GCM'
  iv: string
  tag: string
  data: string
}

export function encryptOauthAppCredentials(
  key: Buffer,
  credentials: StoredOauthAppCredentials,
): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(credentials), 'utf8'),
    cipher.final(),
  ])
  const envelope: Envelope = {
    v: 1,
    alg: 'A256GCM',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: ciphertext.toString('base64'),
  }
  return JSON.stringify(envelope)
}

export function decryptOauthAppCredentials(
  key: Buffer,
  envelopeText: string,
): StoredOauthAppCredentials | null {
  try {
    const envelope = JSON.parse(envelopeText) as Envelope
    if (
      envelope.v !== 1 ||
      envelope.alg !== 'A256GCM' ||
      typeof envelope.iv !== 'string' ||
      typeof envelope.tag !== 'string' ||
      typeof envelope.data !== 'string'
    ) {
      return null
    }
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(envelope.iv, 'base64'),
    )
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.data, 'base64')),
      decipher.final(),
    ]).toString('utf8')
    return parseCredentials(JSON.parse(plaintext) as unknown)
  } catch {
    return null
  }
}

function parseCredentials(value: unknown): StoredOauthAppCredentials | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const record = value as Record<string, unknown>
  if (typeof record.clientId !== 'string' || record.clientId.trim().length === 0) {
    return null
  }
  if (typeof record.clientSecret !== 'string' || record.clientSecret.length === 0) {
    return null
  }
  return {
    clientId: record.clientId.trim(),
    clientSecret: record.clientSecret,
    ...(typeof record.scope === 'string' && record.scope.trim()
      ? { scope: record.scope.trim() }
      : {}),
  }
}

/** Публичный снимок без секрета. */
export function toOauthAppPublicView(
  credentials: StoredOauthAppCredentials | null,
): {
  configured: boolean
  hasSecret: boolean
  clientIdPreview: string | null
  scope: string | null
} {
  if (!credentials) {
    return {
      configured: false,
      hasSecret: false,
      clientIdPreview: null,
      scope: null,
    }
  }
  const id = credentials.clientId
  const preview =
    id.length <= 8 ? `${id.slice(0, 2)}…` : `${id.slice(0, 4)}…${id.slice(-4)}`
  return {
    configured: true,
    hasSecret: true,
    clientIdPreview: preview,
    scope: credentials.scope ?? null,
  }
}
