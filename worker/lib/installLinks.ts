import { randomToken, sha256 } from './crypto'

// Expiring install links for testers-only apps. Only the hash of the token is stored, and KV drops the key
// when the link expires, so there is nothing to clean up.
const key = async (token: string) => `link:${await sha256(token)}`

export async function createInstallLink(kv: KVNamespace, appId: string, hours: number) {
  const token = `tfl_${randomToken(32)}`
  const seconds = hours * 3600
  await kv.put(await key(token), appId, { expirationTtl: seconds })
  return { token, expiresAt: Date.now() + seconds * 1000 }
}

export async function linkAllowsApp(kv: KVNamespace, token: string | undefined, appId: string) {
  if (!token || token.length > 200) return false
  return (await kv.get(await key(token))) === appId
}
