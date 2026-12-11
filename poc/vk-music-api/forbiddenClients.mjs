/**
 * Известные чужие OAuth-клиенты, которыми community-библиотеки
 * получают scope music. В PoC запрещены явно.
 *
 * Источник: issamansur/vkpymusic `vkpymusic/client.py` (публичный репозиторий).
 * Секреты здесь НЕ храним и НЕ используем — только id для denylist.
 */
export const FORBIDDEN_VK_CLIENT_IDS = Object.freeze([
  '2685278', // Kate Mobile
  '2274003', // VK Android official mobile app id (community default)
])

export function assertAllowedClientId(clientId) {
  const id = String(clientId ?? '').trim()
  if (!id) {
    return { ok: true, clientId: null }
  }
  if (FORBIDDEN_VK_CLIENT_IDS.includes(id)) {
    return {
      ok: false,
      clientId: id,
      reason: 'FORBIDDEN_FOREIGN_CLIENT_ID',
      message:
        'Чужой client_id (Kate/VK Android). PoC принимает только собственное приложение VK ID / Standalone.',
    }
  }
  return { ok: true, clientId: id }
}
