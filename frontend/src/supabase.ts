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
