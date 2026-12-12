import { createClient } from '@supabase/supabase-js'

function createAuthClient() {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim()
  const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()

  if (!url || !publishableKey) return null

  try {
    return createClient(url, publishableKey, {
      auth: { persistSession: true },
    })
  } catch {
    return null
  }
}

export const supabase = createAuthClient()

type PasswordChangeResult = { status: 'changed'; sessionRestored: boolean }
  | { status: 'verification_failed' | 'update_failed'; code?: string }

export async function changeAccountPassword(userId: string, email: string, currentPassword: string, password: string): Promise<PasswordChangeResult> {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim()
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
  if (!supabase || !url || !key) return { status: 'verification_failed' }

  // Recheck the current password even if the project doesn't enforce it on updateUser.
  const verifier = createClient(url, key, {
    auth: {
      storageKey: `rangkai-password-verification-${crypto.randomUUID()}`,
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
  let verified = false
  let sessionRestored = false
  try {
    const { data, error } = await verifier.auth.signInWithPassword({ email, password: currentPassword })
    if (error || !data.session) return { status: 'verification_failed', code: error?.code }
    verified = true
    if (data.user.id !== userId) return { status: 'verification_failed' }

    const update = await verifier.auth.updateUser({ password, current_password: currentPassword })
    if (update.error) return { status: 'update_failed', code: update.error.code }

    // Keep the fresh session when the original account is still open in the app.
    // Updating the password can revoke other sessions for this account.
    try {
      const { data: current } = await supabase.auth.getSession()
      if (current.session?.user.id === userId) {
        const { access_token, refresh_token } = data.session
        const restored = await supabase.auth.setSession({ access_token, refresh_token })
        sessionRestored = !restored.error && restored.data.session?.user.id === userId
      }
    } catch {
      // Updating the account succeeded even if the app session cannot be renewed.
    }
    return { status: 'changed', sessionRestored }
  } catch {
    return { status: verified ? 'update_failed' : 'verification_failed' }
  } finally {
    if (verified && !sessionRestored) {
      await verifier.auth.signOut({ scope: 'local' }).catch(() => undefined)
    }
  }
}
