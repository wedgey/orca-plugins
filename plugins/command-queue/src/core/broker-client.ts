import os from 'node:os'
import { readJsonSafe } from './config.ts'
import type {
  BrokerConnectionInfo,
  FullStatusSnapshot,
  MachineMetrics,
  MoveDirection,
  OutputProgress,
  Priority,
} from './types.ts'

export const BROKER_URL_ENV = 'COMMAND_QUEUE_BROKER_URL'
export const BROKER_TOKEN_ENV = 'COMMAND_QUEUE_BROKER_TOKEN'
export const HOST_ID_ENV = 'COMMAND_QUEUE_HOST_ID'
export const HOST_NAME_ENV = 'COMMAND_QUEUE_HOST_NAME'

export function resolveBrokerInfo(brokerFile: string, env: NodeJS.ProcessEnv = process.env): BrokerConnectionInfo | null {
  const fromFile = readJsonSafe<BrokerConnectionInfo>(brokerFile)
  const url = env[BROKER_URL_ENV]?.trim() || fromFile?.url
  const token = env[BROKER_TOKEN_ENV]?.trim() || fromFile?.token
  if (!url || !token) return null
  return {
    url: url.replace(/\/+$/, ''),
    token,
    hostId: env[HOST_ID_ENV]?.trim() || fromFile?.hostId || 'local',
    hostName: env[HOST_NAME_ENV]?.trim() || fromFile?.hostName || os.hostname(),
    pid: fromFile?.pid,
    updatedAt: fromFile?.updatedAt ?? Date.now(),
  }
}

/** The new address of the same broker, after a restart gave it or its tunnel another port. A host's own worker reuses the token, so the host id decides too. */
export function movedBroker(info: BrokerConnectionInfo, brokerFile: string): BrokerConnectionInfo | null {
  const now = readJsonSafe<BrokerConnectionInfo>(brokerFile)
  const url = now?.url?.replace(/\/+$/, '')
  return url && url !== info.url && now?.token === info.token && now.hostId === info.hostId ? { ...info, url } : null
}

export type BrokerHttpResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; error: string; data?: T }

async function requestJson<T>(
  info: BrokerConnectionInfo,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  timeoutMs = 1500,
): Promise<BrokerHttpResult<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${info.url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${info.token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    })
    const text = await res.text()
    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = null
    }
    if (!res.ok) {
      const msg = (parsed as { error?: string; reason?: string } | null)?.error ?? (parsed as { reason?: string } | null)?.reason ?? `HTTP ${res.status}`
      return { ok: false, status: res.status, error: msg, data: parsed as T }
    }
    return { ok: true, status: res.status, data: parsed as T }
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) }
  } finally {
    clearTimeout(timer)
  }
}

export type EnqueueResponse =
  | { ok: true; state: 'granted'; leaseId: string; slot: number; hostScope: string }
  | {
      ok: true
      state: 'waiting'
      ticket: string
      rank: number
      slots: number
      hostScope: string
      holders: { hostName: string; slot: number; command: string; ageMs: number }[]
    }
  | {
      ok: false
      duplicate?: { where: 'running'; slot: number; ageMs: number } | { where: 'waiting'; rank: number; ageMs: number }
    }

export type PollResponse =
  | { ok: true; state: 'granted'; leaseId: string; slot: number; hostScope: string }
  | { ok: true; state: 'cancelled' }
  | {
      ok: true
      state: 'waiting'
      ticket: string
      rank: number
      slots: number
      hostScope: string
      holders: { hostName: string; slot: number; command: string; ageMs: number }[]
    }

export function createBrokerClient(info: BrokerConnectionInfo) {
  return {
    info,
    health: (timeoutMs = 500) =>
      requestJson<{ ok: boolean; protocol: number; hostScope: string }>(info, 'GET', '/v1/health', undefined, timeoutMs),
    status: (sample = false, timeoutMs = 4000) =>
      requestJson<FullStatusSnapshot>(info, 'GET', `/v1/status${sample ? '?sample=1' : ''}`, undefined, timeoutMs),
    enqueue: (payload: {
      queue: string
      priority: Priority
      cwd: string
      command: string
      pid: number
      slots?: number
      workspaceId?: string
      machine: MachineMetrics
    }) =>
      requestJson<EnqueueResponse>(info, 'POST', '/v1/enqueue', {
        ...payload,
        hostId: info.hostId,
        hostName: info.hostName,
        platform: process.platform,
      }, 5000),
    poll: (ticket: string, machine: MachineMetrics) =>
      requestJson<PollResponse>(info, 'POST', '/v1/poll', { ticket, machine }),
    heartbeat: (payload: {
      leaseId: string
      pid?: number
      cpuPct?: number | null
      memKb?: number | null
      state?: 'busy' | 'idle' | 'unknown'
      output?: OutputProgress
      machine?: MachineMetrics
    }) => requestJson<{ ok: true; cancelRequested: boolean }>(info, 'POST', '/v1/heartbeat', payload, 2000),
    release: (payload: { leaseId?: string; ticket?: string }) =>
      requestJson<{ ok: true; removed: boolean }>(info, 'POST', '/v1/release', payload, 1500),
    stop: (payload: { hostId?: string; queue: string; slot: number; expectedPid?: number | null; expectedCommand?: string | null }) =>
      requestJson<{ ok: boolean; reason?: string; note?: string }>(info, 'POST', '/v1/stop', payload, 3000),
    move: (ticket: string, where: MoveDirection) =>
      requestJson<{ ok: boolean; reason?: string; note?: string }>(info, 'POST', '/v1/move', { ticket, where }, 3000),
    decide: (payload: {
      command: string
      background?: boolean
      cwd?: string
      launcher?: string
      powershell?: boolean
      env?: Record<string, string | undefined>
    }) =>
      requestJson<{ pass?: true; deny?: string; command?: string; suggest?: string; autoRewrite?: boolean }>(
        info,
        'POST',
        '/v1/decide',
        { ...payload, hostId: info.hostId },
        1000,
      ),
  }
}
