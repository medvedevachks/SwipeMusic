export async function stopStandSession(
  userId: string,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const token = (env.ZAYCEV_STAND_TOKEN ?? '').trim()
  const base = (env.ZAYCEV_STAND_URL ?? '').trim().replace(/\/$/, '')
  if (!token || !base || typeof userId !== 'string' || userId.length === 0) return
  await fetchImpl(`${base}/api/command`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ op: 'stop', userId }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => undefined)
}
