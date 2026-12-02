/** Пользовательские формулировки ошибок подключения без технических деталей. */
export function friendlyProviderAuthError(message: string): string | null {
  const lower = message.toLowerCase()
  if (
    lower.includes('aborted') ||
    lower.includes('отмен') ||
    lower.includes('yandex oauth aborted')
  ) {
    return null
  }
  if (lower.includes('истёк') || lower.includes('устарел')) {
    return 'Время вышло. Запросите новый код.'
  }
  if (lower.includes('отклон') || lower.includes('denied')) {
    return 'Вход не подтверждён. Можно попробовать снова.'
  }
  if (
    lower.includes('oauth') ||
    lower.includes('не настроен') ||
    lower.includes('client_id')
  ) {
    return 'Подключение Яндекса временно недоступно. Попробуйте позже.'
  }
  if (
    lower.includes('сеть') ||
    lower.includes('offline') ||
    lower.includes('failed to fetch')
  ) {
    return 'Нет связи. Проверьте интернет и попробуйте снова.'
  }
  if (lower.includes('сессия')) {
    return 'Сессия приложения сменилась. Войдите снова и повторите.'
  }
  return message
}
