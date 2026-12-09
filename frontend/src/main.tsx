import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'

const connectionLabels = {
  checking: 'Memeriksa koneksi backend…',
  connected: 'Backend terhubung',
  unavailable: 'Backend tidak dapat dihubungi',
}

function App() {
  const [connection, setConnection] = useState<keyof typeof connectionLabels>('checking')

  useEffect(() => {
    const controller = new AbortController()

    async function checkBackend() {
      try {
        const response = await fetch('/health', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        })
        const health = response.ok ? await response.json() : null
        setConnection(health?.status === 'ok' ? 'connected' : 'unavailable')
      } catch {
        if (!controller.signal.aborted) setConnection('unavailable')
      }
    }

    void checkBackend()
    return () => controller.abort()
  }, [])

  return (
    <main className="grid min-h-screen place-items-center bg-slate-950 p-6 text-slate-100">
      <section className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-8">
        <h1 className="text-4xl font-semibold tracking-tight">Rangkai</h1>
        <p role="status" className="mt-3 text-sm text-slate-300">
          {connectionLabels[connection]}
        </p>
      </section>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
