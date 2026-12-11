/**
 * Minimal VK API client for VK-BOT-01.
 *
 * Policy:
 * - no password grant
 * - no foreign OAuth client_ids
 * - no VKAndroidApp / Kate / vkhost User-Agent spoofing
 * - token only from env (caller)
 */

const API = 'https://api.vk.com/method'

/** Honest PoC identity — not an official VK client. */
const POC_UA = 'SwipeMusic-VK-BOT-01/1.0 (+local-dev; not-an-official-vk-client)'

export function createVkApi({
  token,
  apiVersion = '5.199',
  fetchImpl = fetch,
} = {}) {
  async function call(method, params = {}) {
    const body = new URLSearchParams({
      access_token: token || '',
      v: apiVersion,
      ...Object.fromEntries(
        Object.entries(params).map(([k, v]) => [k, String(v)]),
      ),
    })
    const response = await fetchImpl(`${API}/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': POC_UA,
      },
      body,
    })
    const text = await response.text()
    let json
    try {
      json = JSON.parse(text)
    } catch {
      return {
        httpStatus: response.status,
        parseError: true,
        rawPreview: text.slice(0, 200),
      }
    }
    return { httpStatus: response.status, ...json }
  }

  return {
    usersGet: () => call('users.get', { fields: 'photo_50' }),
    audioSearch: (q, count = 10) =>
      call('audio.search', { q, count, sort: 2, auto_complete: 0 }),
    audioGetById: (audios) => call('audio.getById', { audios }),
    /** Own library / favorites-like list (user audios). */
    audioGet: (count = 20) => call('audio.get', { count }),
    /** User playlists (albums). */
    audioGetPlaylists: (ownerId, count = 20) =>
      call('audio.getPlaylists', {
        owner_id: ownerId,
        count,
      }),
  }
}
