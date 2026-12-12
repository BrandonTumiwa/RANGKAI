export class TeamRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export async function teamRequest<T>(path: string, token: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/teams${path}`, {
    method: body === undefined ? 'GET' : 'POST', cache: 'no-store', signal,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok) {
    const message = typeof result?.detail === 'string' ? result.detail : 'Permintaan Tim gagal. Coba lagi.'
    throw new TeamRequestError(response.status, message.replace(/\bbertenggat\b/g, 'dengan deadline')
      .replace(/\bTenggat\b/g, 'Deadline').replace(/\btenggat\b/g, 'deadline'))
  }
  return result as T
}
