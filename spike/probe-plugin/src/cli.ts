// Spike #18: can the worker run gh and orca with node:child_process and read their JSON?
import { execFile } from 'node:child_process'

export type CliResult = { cmd: string; ms: number; ok: boolean; bytes: number; topKeys: string[]; code?: string | number; error?: string }

export function runJson(file: string, args: string[]): Promise<CliResult> {
  const cmd = [file, ...args].join(' ')
  const t0 = Date.now()
  return new Promise((resolve) => {
    execFile(file, args, { maxBuffer: 16 << 20, timeout: 30_000 }, (err, stdout) => {
      const ms = Date.now() - t0
      if (err) return resolve({ cmd, ms, ok: false, bytes: 0, topKeys: [], code: (err as NodeJS.ErrnoException).code ?? undefined, error: String(err.message).slice(0, 200) })
      const bytes = Buffer.byteLength(stdout)
      try {
        const json = JSON.parse(stdout)
        resolve({ cmd, ms, ok: json?.ok !== false, bytes, topKeys: Object.keys(Array.isArray(json) ? json[0] ?? {} : json) })
      } catch {
        resolve({ cmd, ms, ok: false, bytes, topKeys: [], error: 'not JSON' })
      }
    })
  })
}
