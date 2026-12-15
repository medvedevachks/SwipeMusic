export function searchRequestUrl(query) {
  return `https://zaycev.net/search?query_search=${encodeURIComponent(query)}&type=all`
}

export function queryFromSearchUrl(url) {
  try {
    return new URL(url).searchParams.get('query_search')
  } catch {
    return null
  }
}

export function searchFailureMessage(error) {
  switch (error) {
    case 'EMPTY_QUERY':
      return 'Пустой запрос'
    case 'SEARCH_STALE':
      return 'Результаты не обновились, старый список скрыт'
    case 'SEARCH_URL_MISMATCH':
      return 'Адрес страницы не совпал с запросом'
    case 'NO_HITS':
      return 'По этому запросу треков нет'
    case 'BROWSER_OFFLINE':
      return 'Chrome бота не запущен'
    default:
      return 'Поиск не выполнился'
  }
}

/**
 * Парсить хиты можно только когда адрес — этот запрос, документ уже сменился
 * и список не равен результатам предыдущего запроса.
 */
export function classifySearchSnapshot({
  query,
  url,
  hitIds,
  inputValue = '',
  previous,
  marked = false,
  settled = false,
}) {
  const urlQuery = queryFromSearchUrl(url)
  const ids = Array.isArray(hitIds) ? hitIds : []
  const typed = String(inputValue ?? '').trim()
  const urlOk = urlQuery === query
  const inputOk = typed.length === 0 || typed === query
  const previousIds = Array.isArray(previous?.hitIds) ? previous.hitIds : []
  const sameList = previousIds.length > 0 && previousIds.join('\n') === ids.join('\n')
  const queryChanged = Boolean(previous?.query) && previous.query !== query

  if (!urlOk || !inputOk || marked || (queryChanged && sameList) || ids.length === 0) {
    if (!settled) {
      return { ok: false, pending: true }
    }
    if (!urlOk || !inputOk) {
      return { ok: false, error: 'SEARCH_URL_MISMATCH' }
    }
    if (marked || (queryChanged && sameList)) {
      return { ok: false, error: 'SEARCH_STALE' }
    }
    return { ok: false, error: 'NO_HITS' }
  }
  return { ok: true }
}
