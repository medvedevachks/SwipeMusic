import type { DatabaseSync } from 'node:sqlite'

export type OauthAppRow = {
  user_id: string
  provider_id: string
  encrypted_credentials: string
  created_at: string
  updated_at: string
}

export function createOauthAppRepository(db: DatabaseSync) {
  const getStmt = db.prepare(`
    SELECT user_id, provider_id, encrypted_credentials, created_at, updated_at
    FROM user_provider_oauth_apps
    WHERE user_id = ? AND provider_id = ?
  `)
  const saveStmt = db.prepare(`
    INSERT INTO user_provider_oauth_apps (
      user_id, provider_id, encrypted_credentials, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, provider_id) DO UPDATE SET
      encrypted_credentials = excluded.encrypted_credentials,
      updated_at = excluded.updated_at
  `)
  const deleteStmt = db.prepare(`
    DELETE FROM user_provider_oauth_apps
    WHERE user_id = ? AND provider_id = ?
  `)

  return {
    get(userId: string, providerId: string): OauthAppRow | null {
      const row = getStmt.get(userId, providerId) as OauthAppRow | undefined
      return row ?? null
    },

    save(
      userId: string,
      providerId: string,
      encryptedCredentials: string,
      now: string,
    ): void {
      const existing = getStmt.get(userId, providerId) as OauthAppRow | undefined
      saveStmt.run(
        userId,
        providerId,
        encryptedCredentials,
        existing?.created_at ?? now,
        now,
      )
    },

    delete(userId: string, providerId: string): void {
      deleteStmt.run(userId, providerId)
    },
  }
}
