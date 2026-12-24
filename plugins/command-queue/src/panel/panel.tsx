import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  Code,
  Collapsible,
  Grid,
  Heading,
  IconButton,
  Input,
  KeyValue,
  List,
  ListItem,
  type OrcaNode,
  type PanelContext,
  plugin,
  Progress,
  RadioGroup,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  type Tone,
  Toolbar,
  update,
} from 'orca'
import type {
  HostCapacity,
  HostGroupConfig,
  HostScope,
  MoveDirection,
  QueueGroupSnapshot,
  QueueHolder,
  QueueLane,
  QueueWaiter,
  SshHostConfig,
} from '../core/types.ts'
import type { PanelStatePayload } from '../protocol.ts'

// Persisted state survives panel remounts without flashing "Connecting..."
const panelState = atom<PanelStatePayload | null>('panelState', null, { persist: 'plugin', version: 3 })
const dismissedHostNudge = atom<boolean>('dismissedHostNudge', false, { persist: 'plugin' })
const activeTab = atom<string>('queue', 'queue', { persist: 'plugin' })

// Transient UI state
const busyAction = atom<string | null>(null)
const errorBanner = atom<string | null>(null)
const dismissedNote = atom<string | null>(null)
const dismissedHostAlertKey = atom<string | null>(null)
const expandedRows = atom<string[]>([])
const allHostsOpen = atom<boolean>(false)
const workspaceSearch = atom<string>('')

// Unified two-step inline confirmation keys
const confirmStopKey = atom<string | null>(null)
const confirmRemoveTicket = atom<string | null>(null)
const confirmDeleteLane = atom<string | null>(null)
const confirmHostAction = atom<{ hostId: string; kind: 'uninstall' | 'remove' } | null>(null)
const confirmDeleteGroup = atom<string | null>(null)
const confirmUninstall = atom<boolean>(false)

// Lanes form state (Settings tab)
const openPrefixInputLane = atom<string | null>(null)
const laneCmdDrafts = atom<Record<string, string>>({})
const newLaneId = atom<string>('')
const newLaneSlots = atom<string>('1')
const newLaneCommands = atom<string>('')
const newLaneDesc = atom<string>('')
const newLightCmd = atom<string>('')

// Host groups form state
const newGroupName = atom<string>('')
const newGroupHosts = atom<string[]>([])
const newGroupOverrides = atom<string>('')

// SSH host form & drawer draft state
const newHostName = atom<string>('')
const newHostTarget = atom<string>('')
const newHostPort = atom<string>('0')
const newHostOverrides = atom<string>('')
const hostTargetDrafts = atom<Record<string, string>>({})
const hostModeDrafts = atom<Record<string, 'auto' | 'direct' | 'tunnel'>>({})

// Settings hook install target ('active' | 'local' | 'all' | ssh hostId)
const hookInstallTarget = atom<string>('active')

// Settings policy draft state
const draftMinFreeMb = atom<string | null>(null)
const draftStallMinutes = atom<string | null>(null)
const draftTimeoutMinutes = atom<string | null>(null)
const draftAutoRewrite = atom<boolean | null>(null)
const draftBrokerBind = atom<string | null>(null)
const draftBrokerPort = atom<string | null>(null)

function clearPolicyDrafts(): void {
  set(draftMinFreeMb, null)
  set(draftStallMinutes, null)
  set(draftTimeoutMinutes, null)
  set(draftAutoRewrite, null)
  set(draftBrokerBind, null)
  set(draftBrokerPort, null)
}

function clearHostDraft(hostId: string): void {
  update(hostTargetDrafts, (prev) => {
    const next = { ...prev }
    delete next[hostId]
    return next
  })
  update(hostModeDrafts, (prev) => {
    const next = { ...prev }
    delete next[hostId]
    return next
  })
}

/** One decimal below 10, whole numbers above; never a trailing `.0`. */
function short(n: number): string {
  return String(n < 10 ? Math.round(n * 10) / 10 : Math.round(n))
}

const toGb = (kb: number) => short(kb / 1024 / 1024)
const toCores = (n: number) => String(Math.round(n * 10) / 10)
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

function shortHostName(name: string): string {
  return name.replace(/\.local$/i, '')
}

function stripOuterQuotes(s: string): string {
  const t = s.trim()
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    return t.slice(1, -1).trim()
  }
  return t
}

/** Strips command-queue/shell wrappers and leading `cd <dir> &&` so lane rows show the actual command cleanly. */
function formatCommandSummary(raw: string | null): { summary: string; cdDir: string | null } {
  if (!raw?.trim()) return { summary: '(unknown command)', cdDir: null }
  let s = raw.trim()
  let cdDir: string | null = null

  const hq = /^(?:&\s+)?(?:'[^']*'|[^ ]*?)command-queue(?:\.cmd)?\s+run\b[\s\S]*?\s--\s+([\s\S]+)$/.exec(s)
  if (hq?.[1]) s = hq[1].trim()

  for (let i = 0; i < 2; i += 1) {
    const sh = /^(?:(?:ba|z|da)?sh|pwsh(?:\.exe)?|powershell(?:\.exe)?)\s+(?:-[a-z]*c|-Command)\s+([\s\S]+)$/i.exec(s)
    if (!sh?.[1]) break
    s = stripOuterQuotes(sh[1])
  }

  const cd = /^(?:cd|Set-Location)\s+(?:'([^']+)'|"([^"]+)"|([^\s&;|'"]+))\s*(?:&&|;)\s*([\s\S]+)$/i.exec(s)
  if (cd?.[4]) {
    cdDir = cd[1] ?? cd[2] ?? cd[3] ?? null
    s = cd[4].trim()
  }

  while (/^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+/.test(s)) {
    s = s.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+/, '')
  }

  return { summary: s || raw.trim(), cdDir }
}

function deriveWorkspaceLabel(workspaceName: string | null, cwd: string | null, cdDir: string | null): string {
  if (workspaceName?.trim()) return workspaceName.trim()
  const pathStr = (cdDir || cwd || '').replace(/\\/g, '/').replace(/\/+$/, '')
  if (!pathStr || pathStr === '?') return 'unknown workspace'
  const parts = pathStr.split('/').filter(Boolean)
  return parts.at(-1) ?? pathStr
}

function parseSlotOverrides(text: string): Record<string, number> | undefined {
  const out: Record<string, number> = {}
  for (const part of text.split(/[,\n]+/)) {
    const clean = part.trim()
    if (!clean) continue
    const eq = clean.indexOf('=')
    if (eq <= 0) continue
    const k = clean.slice(0, eq).trim()
    const n = Number.parseInt(clean.slice(eq + 1).trim(), 10)
    if (/^[A-Za-z0-9_-]+$/.test(k) && Number.isFinite(n) && n >= 1 && n <= 64) {
      out[k] = n
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function computeFleetSummary(data: PanelStatePayload) {
  const configuredSsh = data.config.sshHosts.filter((h) => Boolean(h.remoteSetupAt) || h.enabled)
  const availableSsh = data.config.sshHosts.filter((h) => h.sshTarget.trim().length > 0 && !h.remoteSetupAt && !h.enabled)
  const erroredHosts: { host: SshHostConfig; error: string }[] = []
  let onlineSsh = 0
  for (const host of configuredSsh) {
    const live = data.status.hosts.find((h) => h.hostId === host.id)
    const isDirect = live?.connectionMode === 'direct' && Boolean(host.directUrl)
    const isError = !isDirect && live?.tunnelState === 'error'
    const isOnline = isDirect ? Boolean(live?.connected) : live?.tunnelState === 'connected'
    if (isOnline) onlineSsh += 1
    if (isError && live?.tunnelError) {
      erroredHosts.push({ host, error: live.tunnelError })
    }
  }
  const fleetTotal = 1 + configuredSsh.length
  const fleetOnline = 1 + onlineSsh
  return { configuredSsh, availableSsh, erroredHosts, fleetOnline, fleetTotal }
}

function hasAnyInstalledHook(data: PanelStatePayload): boolean {
  return (
    data.install.hooks.some((h) => h.installed) ||
    data.config.sshHosts.some((h) => Boolean(h.installedHooks && h.installedHooks.length > 0))
  )
}

function toggleExpanded(key: string): void {
  update(expandedRows, (prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
}

function isValidPanelState(value: unknown): value is PanelStatePayload {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return Boolean(
    v.status && typeof v.status === 'object' && v.config && typeof v.config === 'object' && v.install && typeof v.install === 'object' &&
      v.capacity && typeof v.capacity === 'object' && Array.isArray(v.workspaces) && Array.isArray(v.workspaceErrors),
  )
}

async function runAction(
  label: string,
  fn: () => Promise<PanelStatePayload | { state: PanelStatePayload; ok: boolean; message?: string }>,
): Promise<void> {
  set(busyAction, label)
  set(errorBanner, null)
  set(dismissedNote, null)
  try {
    const res = await fn()
    if ('state' in res) {
      if (isValidPanelState(res.state)) set(panelState, res.state)
      if (!res.ok && res.message) set(errorBanner, res.message)
    } else if (isValidPanelState(res)) {
      set(panelState, res)
    }
  } catch (err) {
    set(errorBanner, err instanceof Error ? err.message : String(err))
  } finally {
    set(busyAction, null)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('state.updated', (payload) => {
      if (isValidPanelState(payload)) {
        set(panelState, payload)
      }
    }),
    plugin.on('panel.focus', (payload) => {
      if (payload && typeof payload === 'object' && typeof payload.tab === 'string') {
        set(activeTab, payload.tab)
      }
    }),
  )
  void plugin
    .request('state.get')
    .then((payload) => {
      if (isValidPanelState(payload)) {
        set(panelState, payload)
        if (payload.focusTab) set(activeTab, payload.focusTab)
      }
    })
    .catch((err) => {
      set(errorBanner, err instanceof Error ? err.message : String(err))
    })
}

/** Shared notice strip rendered inside each tab so notices stay visible without shifting top Tabs. */
function SharedNotice({ data }: { data: PanelStatePayload }) {
  const err = read(errorBanner)
  const showNote = Boolean(data.note && data.note !== read(dismissedNote))

  if (!err && !showNote) return null

  return (
    <Stack gap="xs">
      {err ? (
        <Callout tone="danger" title="Action failed" icon="error">
          <Stack gap="xs">
            <Text size="xs">{err}</Text>
            <Row gap="xs">
              <Button size="xs" variant="ghost" onPress={() => set(errorBanner, null)}>
                Dismiss
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {showNote ? (
        <Box
          direction="row"
          justify="between"
          align="center"
          paddingX="sm"
          paddingY="xs"
          radius="md"
          background="muted"
          border
          gap="xs"
        >
          <Box grow minWidth={0}>
            <Text size="xs" muted truncate>
              {data.note}
            </Text>
          </Box>
          <IconButton
            size="xs"
            variant="ghost"
            icon="close"
            label="Dismiss notice"
            onPress={() => set(dismissedNote, data.note)}
          />
        </Box>
      ) : null}
    </Stack>
  )
}

/** Consistent inline confirmation strip: Cancel on left, destructive action on right. */
function ConfirmStrip({
  prompt,
  confirmLabel,
  busy,
  onCancel,
  onConfirm,
}: {
  prompt: string
  confirmLabel: string
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Box
      direction="row"
      justify="between"
      align="center"
      gap="xs"
      paddingX="sm"
      paddingY="xs"
      radius="sm"
      background="danger"
      border="danger"
      wrap
    >
      <Text size="xs" tone="danger" weight="medium">
        {prompt}
      </Text>
      <Row gap="xs" align="center">
        <Button size="xs" variant="ghost" disabled={busy} onPress={onCancel}>
          Cancel
        </Button>
        <Button size="xs" variant="solid" tone="danger" disabled={busy} onPress={onConfirm}>
          {confirmLabel}
        </Button>
      </Row>
    </Box>
  )
}

/** The pressable part of a task row. Orca allows no controls inside a pressable `ListItem`, so stop, arrows and × sit beside it. */
function TaskTitle({ title, rowKey, children }: { title: string; rowKey: string; children: OrcaNode }) {
  return (
    <Box grow minWidth={0}>
      <List label="Task">
        <ListItem title={title} current={read(expandedRows).includes(rowKey)} onPress={() => toggleExpanded(rowKey)}>
          {children}
        </ListItem>
      </List>
    </Box>
  )
}

function TaskDetails({ items }: { items: { label: string; value: string | null | undefined; code?: boolean }[] }) {
  return (
    <Box background="muted" radius="sm" padding="sm">
      <KeyValue items={items.flatMap((i) => (i.value ? [{ ...i, value: i.value }] : []))} />
    </Box>
  )
}

function HolderRow({ holder, group, data }: { holder: QueueHolder; group: QueueGroupSnapshot; data: PanelStatePayload }) {
  const rowKey = `holder:${holder.id}`
  const isConfirming = read(confirmStopKey) === rowKey
  const busy = read(busyAction) !== null
  const { summary: cleanCmd, cdDir } = formatCommandSummary(holder.command)
  const title = deriveWorkspaceLabel(holder.workspaceName, holder.cwd, cdDir)
  const out = holder.output
  const pct = out?.pct ?? null
  const failed = out?.failed ?? 0
  const quietMin = Math.floor((data.status.updatedAt - (out?.ts || holder.acquiredAt || data.status.updatedAt)) / 60_000)

  const confirmStop = () => {
    set(confirmStopKey, null)
    void runAction(`stop:${rowKey}`, () =>
      plugin.request('queue.stop', {
        hostId: holder.hostId,
        queue: holder.queue,
        slot: holder.slot,
        expectedPid: holder.pid,
        expectedCommand: holder.command,
        source: holder.source,
      }),
    )
  }

  const host = data.capacity.hosts.find((h) => h.hostId === holder.hostId)
  const uses = [
    holder.cpuPct !== null ? `${toCores(holder.cpuPct / 100)}${host ? ` of ${host.cores}` : ''} cores` : null,
    holder.memKb !== null ? `${toGb(holder.memKb)}${host?.memTotalKb ? ` of ${toGb(host.memTotalKb)}` : ''} GB` : null,
  ].filter(Boolean)

  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="xs">
        <TaskTitle title={title} rowKey={rowKey}>
          {holder.state === 'orphan' ? (
            <Text size="xs" tone="danger">
              Orphan process
            </Text>
          ) : holder.stalled ? (
            <Text size="xs" tone="warning">
              {`No output for ${quietMin}m`}
            </Text>
          ) : (
            <Row gap="sm" align="center">
              <Box minWidth={0}>
                <Text size="xs" muted truncate>
                  {holder.matchedCommand?.trim() || cleanCmd}
                </Text>
              </Box>
              {/* A long command must not cut these off. */}
              <Box shrink={false}>
                <Row gap="sm" align="center">
                  {pct !== null ? (
                    <Text size="xs" weight="medium">
                      {`${pct}%`}
                    </Text>
                  ) : out?.passed ? (
                    <Text size="xs" weight="medium">
                      {`${out.passed} passed`}
                    </Text>
                  ) : null}
                  {failed > 0 ? (
                    <Text size="xs" tone="danger">
                      {`${failed} failed`}
                    </Text>
                  ) : null}
                </Row>
              </Box>
            </Row>
          )}
        </TaskTitle>
        <Box shrink={false}>
          <Row gap="xs" align="center">
            {holder.acquiredAt ? <RelativeTime at={holder.acquiredAt} format="duration" muted /> : null}
            <IconButton
              size="xs"
              variant="ghost"
              icon="stop"
              label={`Stop ${title}`}
              disabled={busy}
              onPress={() => set(confirmStopKey, isConfirming ? null : rowKey)}
            />
          </Row>
        </Box>
      </Row>

      {holder.stalled || holder.state === 'orphan' ? null : pct !== null ? (
        <Progress value={pct} label={`${title} progress`} labelHidden />
      ) : (
        <Box paddingX="sm">
          <Text size="xs" muted truncate>
            {out?.lastLine ?? 'No output yet'}
          </Text>
        </Box>
      )}

      {isConfirming ? (
        <ConfirmStrip
          prompt="Stop this task?"
          confirmLabel="Stop"
          busy={busy}
          onCancel={() => set(confirmStopKey, null)}
          onConfirm={confirmStop}
        />
      ) : null}

      {read(expandedRows).includes(rowKey) ? (
        <TaskDetails
          items={[
            { label: 'Progress', value: out?.total ? `${out.done ?? 0} of ${out.total}${failed > 0 ? `, ${failed} failed` : ''}` : null },
            { label: 'Host', value: shortHostName(holder.hostName) },
            { label: 'Uses', value: uses.join(', ') },
            { label: 'Command', value: holder.command, code: true },
            { label: 'Folder', value: cdDir ?? holder.cwd, code: true },
            { label: 'Branch', value: holder.branch, code: true },
            { label: 'Last line', value: out?.lastLine, code: true },
            { label: 'Lane', value: `${group.queue}, slot ${holder.slot + 1} of ${group.slots}${holder.priority === 'gate' ? ', gate run' : ''}` },
            { label: 'Process', value: holder.pid === null ? null : String(holder.pid) },
          ]}
        />
      ) : null}
    </Stack>
  )
}

/** A host's own file queue keeps gate runs apart from normal runs, and it cannot reorder the broker's runs. */
const canPass = (waiter: QueueWaiter, other: QueueWaiter | undefined): boolean =>
  other !== undefined && other.source === waiter.source && (waiter.source === 'broker' || other.priority === waiter.priority)

function WaiterRow({ waiter, line }: { waiter: QueueWaiter; line: QueueWaiter[] }) {
  const at = line.indexOf(waiter)
  const rowKey = `waiter:${waiter.ticket}`
  const busy = read(busyAction) !== null
  const isConfirming = read(confirmRemoveTicket) === waiter.ticket
  const { summary: cleanCmd, cdDir } = formatCommandSummary(waiter.command)
  const title = deriveWorkspaceLabel(waiter.workspaceName, waiter.cwd, cdDir)
  const move = (where: MoveDirection) => () =>
    void runAction(`move:${waiter.ticket}:${where}`, () =>
      plugin.request('queue.move', { ticket: waiter.ticket, where, source: waiter.source }),
    )
  // An arrow with nothing to pass leaves its space, so the other controls stay in line.
  const arrow = (where: 'up' | 'down', possible: boolean) =>
    possible ? (
      <Button size="xs" variant="ghost" tooltip={`Move ${where}`} disabled={busy} onPress={move(where)}>
        {where === 'up' ? '↑' : '↓'}
      </Button>
    ) : (
      <Box width={24} />
    )

  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="xs">
        <Box width={12} shrink={false}>
          <Text size="xs" muted>
            {waiter.rank + 1}
          </Text>
        </Box>
        <TaskTitle title={title} rowKey={rowKey}>
          <Row gap="xs" align="center">
            {waiter.prioritized ? (
              <Text size="xs" weight="medium">
                Priority
              </Text>
            ) : null}
            <Text size="xs" muted truncate>
              {waiter.matchedCommand?.trim() || cleanCmd}
            </Text>
          </Row>
        </TaskTitle>
        <Box shrink={false}>
          <Row gap="xs" align="center">
            {waiter.enqueuedAt ? <RelativeTime at={waiter.enqueuedAt} format="duration" muted /> : null}
            <Row gap="none" align="center">
              {line.length > 1 ? (
                <Toolbar label={`Reorder ${title}`} gap="none">
                  {arrow('up', canPass(waiter, line[at - 1]))}
                  {arrow('down', canPass(waiter, line[at + 1]))}
                </Toolbar>
              ) : null}
              <IconButton
                size="xs"
                variant="ghost"
                icon="close"
                label={`Remove ${title} from the queue`}
                disabled={busy}
                onPress={() => set(confirmRemoveTicket, isConfirming ? null : waiter.ticket)}
              />
            </Row>
          </Row>
        </Box>
      </Row>

      {isConfirming ? (
        <ConfirmStrip
          prompt="Remove from the queue?"
          confirmLabel="Remove"
          busy={busy}
          onCancel={() => set(confirmRemoveTicket, null)}
          onConfirm={() => {
            set(confirmRemoveTicket, null)
            void runAction(`cancel:${waiter.ticket}`, () =>
              plugin.request('queue.cancel', { ticket: waiter.ticket, source: waiter.source }),
            )
          }}
        />
      ) : null}

      {read(expandedRows).includes(rowKey) ? (
        <TaskDetails
          items={[
            { label: 'Waits for', value: plural(Math.floor(waiter.waitedMs / 60_000), 'minute') },
            { label: 'Host', value: shortHostName(waiter.hostName) },
            { label: 'Command', value: waiter.command, code: true },
            { label: 'Folder', value: cdDir ?? waiter.cwd, code: true },
            { label: 'Branch', value: waiter.branch, code: true },
            { label: 'Lane', value: `${waiter.queue}${waiter.priority === 'gate' ? ', gate run' : ''}` },
          ]}
        />
      ) : null}
    </Stack>
  )
}

function Stat({ label, value, note, pct, tone }: { label: string; value: string; note: string; pct: number; tone?: Tone }) {
  return (
    <Box grow minWidth={66} gap="xs">
      <Stack gap="none">
        <Text size="xs" muted weight="medium">
          {label}
        </Text>
        <Text size="sm" weight="semibold" tone={tone ?? 'neutral'}>
          {value}
        </Text>
        <Text size="xs" muted truncate>
          {note}
        </Text>
      </Stack>
      <Progress value={pct} label={`${label} in use`} labelHidden />
    </Box>
  )
}

function HostStats({ host }: { host: HostCapacity }) {
  return (
    <>
      <Stat label="CPU" value={`${toCores(host.coresUsed)} of ${host.cores}`} note="cores" pct={host.cpuPct} />
      {host.memUsedKb !== null && host.memTotalKb !== null ? (
        <Stat
          label="Memory"
          value={`${toGb(host.memUsedKb)} of ${toGb(host.memTotalKb)}`}
          note="GB"
          pct={host.memPct ?? 0}
          tone={host.lowMemory ? 'warning' : 'neutral'}
        />
      ) : null}
      {host.swapUsedKb !== null && host.swapTotalKb !== null ? (
        <Stat label="Swap" value={`${toGb(host.swapUsedKb)} of ${toGb(host.swapTotalKb)}`} note="GB" pct={host.swapPct ?? 0} />
      ) : null}
    </>
  )
}

/** Slots, then the fullest host's CPU, memory and swap, each as used of total. */
function CapacityStrip({ data }: { data: PanelStatePayload }) {
  const { slotsBusy, slotsTotal, waiting, minFreeMb, hosts, unread } = data.capacity
  const top = hosts[0]
  const hasMore = hosts.length + unread.length > 1
  const compared = hosts.filter((h) => h.staleSince === null).length
  const open = read(allHostsOpen)

  return (
    <Stack gap="sm">
      <Box border radius="md" background="card" padding="sm" gap="xs">
        <Box direction="row" wrap gap="sm">
          <Stat
            label="Slots"
            value={`${slotsBusy} of ${slotsTotal}`}
            note={waiting > 0 ? `${waiting} waiting` : 'none waiting'}
            pct={slotsTotal > 0 ? Math.round((slotsBusy / slotsTotal) * 100) : 0}
            tone={slotsBusy > 0 && slotsBusy >= slotsTotal ? 'accent' : 'neutral'}
          />
          {top ? <HostStats host={top} /> : null}
        </Box>
        {top ? (
          <Row justify="between" align="center" gap="xs">
            <Box grow minWidth={0}>
              {top.lowMemory ? (
                <Text size="xs" tone="warning" truncate>
                  {shortHostName(top.hostName)} needs {toGb(minFreeMb * 1024)} GB free
                </Text>
              ) : (
                <Text size="xs" muted truncate>
                  {`${shortHostName(top.hostName)}${compared > 1 ? `, fullest of ${compared}` : ''}`}
                </Text>
              )}
            </Box>
            {hasMore ? (
              <Button size="xs" variant="ghost" onPress={() => set(allHostsOpen, !open)}>
                {open ? 'Hide' : 'All hosts'}
              </Button>
            ) : null}
          </Row>
        ) : null}
      </Box>

      {open && hasMore ? (
        <Box border radius="md" background="card" padding="sm" gap="sm">
          {hosts.map((h, idx) => (
            <Stack key={h.hostId} gap="xs">
              {idx > 0 ? <Separator /> : null}
              <Row justify="between" align="center" gap="xs">
                <Text size="xs" weight="medium" truncate>
                  {shortHostName(h.hostName)}
                </Text>
                {h.staleSince !== null ? (
                  <Text size="xs" muted>
                    Read <RelativeTime at={h.staleSince} format="short" muted />
                  </Text>
                ) : null}
              </Row>
              <Box direction="row" wrap gap="sm">
                <HostStats host={h} />
              </Box>
            </Stack>
          ))}
          {unread.map((h) => (
            <Stack key={h.hostId} gap="xs">
              <Separator />
              <Row justify="between" align="center" gap="xs">
                <Text size="xs" weight="medium" truncate>
                  {shortHostName(h.hostName)}
                </Text>
                <Text size="xs" muted>
                  {h.connected ? 'No reading' : 'Not connected'}
                </Text>
              </Row>
            </Stack>
          ))}
        </Box>
      ) : null}
    </Stack>
  )
}

function QueueTab({ data }: { data: PanelStatePayload }) {
  const { status, config } = data
  const busy = read(busyAction) !== null
  const activeGroups = status.queues.filter((q) => q.holders.length + q.waiters.length > 0)

  const { configuredSsh, availableSsh, erroredHosts } = computeFleetSummary(data)
  const hasAnyHook = hasAnyInstalledHook(data)
  const showSshStep = configuredSsh.length === 0 && availableSsh.length > 0 && !read(dismissedHostNudge)

  const firstHostError = erroredHosts[0] ?? null
  const hostAlertKey = firstHostError ? `${firstHostError.host.id}:${firstHostError.error}` : null
  const showHostAlert = Boolean(firstHostError && hostAlertKey !== read(dismissedHostAlertKey))

  const bucketSubtitle = (g: QueueGroupSnapshot) => {
    if (g.poolKind === 'group') return `Group · ${g.poolName}`
    if (g.poolKind === 'host') return shortHostName(g.poolName)
    return null
  }

  return (
    <Stack gap="sm">
      <SharedNotice data={data} />

      {showHostAlert && firstHostError ? (
        <Callout tone="danger" title={`${firstHostError.host.name} is offline`} icon="error">
          <Stack gap="xs">
            <Text size="xs">Its runs do not join this queue until it reconnects.</Text>
            <Text size="xs" muted>
              {firstHostError.error}
            </Text>
            <Row gap="xs" align="center">
              <Button size="xs" variant="outline" onPress={() => set(activeTab, 'hosts')}>
                View host
              </Button>
              <Button size="xs" variant="ghost" onPress={() => set(dismissedHostAlertKey, hostAlertKey)}>
                Dismiss
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      <CapacityStrip data={data} />

      {activeGroups.length > 0 ? (
        <Stack gap="sm">
          {activeGroups.map((group, laneIdx) => {
            const sub = bucketSubtitle(group)
            return (
              <Stack key={group.bucket} gap="sm">
                {laneIdx > 0 ? <Separator /> : null}
                <Row justify="between" align="center" gap="xs">
                  <Text size="xs" muted weight="medium">
                    {`${group.queue}${sub ? ` · ${sub}` : ''}`}
                  </Text>
                  <Text size="xs" muted>
                    {group.holders.length} of {group.slots} busy
                  </Text>
                </Row>
                {group.holders.map((h) => (
                  <HolderRow key={h.id} holder={h} group={group} data={data} />
                ))}
                {group.waiters.length > 0 ? (
                  <Text size="xs" muted>
                    Up next
                  </Text>
                ) : null}
                {group.waiters.map((w) => (
                  <WaiterRow key={w.ticket} waiter={w} line={group.waiters} />
                ))}
              </Stack>
            )
          })}
        </Stack>
      ) : (
        <Stack gap="sm">
          {/* Honest first-time onboarding when no agent hook is installed */}
          {!hasAnyHook ? (
            <Box border radius="md" padding="sm" background="card" gap="sm">
              <Row justify="between" align="start" gap="xs">
                <Stack gap="none">
                  <Text size="sm" weight="semibold">
                    Set up automatic queueing
                  </Text>
                  <Text size="xs" muted>
                    Heavy commands bypass the queue until a hook is installed.
                  </Text>
                </Stack>
                <Box shrink={false}>
                  <Text size="xs" muted>
                    0 of {showSshStep ? 2 : 1}
                  </Text>
                </Box>
              </Row>

              <Separator />

              <Row justify="between" align="center" gap="xs">
                <Box grow minWidth={0}>
                  <Stack gap="none">
                    <Text size="xs" weight="semibold">
                      1. Install an agent hook
                    </Text>
                    <Text size="xs" muted>
                      Claude Code, Codex, or Antigravity
                    </Text>
                  </Stack>
                </Box>
                <Box shrink={false}>
                  <Button size="xs" variant="solid" tone="accent" onPress={() => set(activeTab, 'settings')}>
                    Install →
                  </Button>
                </Box>
              </Row>

              {showSshStep ? (
                <Stack gap="sm">
                  <Separator />
                  <Row justify="between" align="center" gap="xs">
                    <Box grow minWidth={0}>
                      <Stack gap="none">
                        <Text size="xs" weight="semibold">
                          2. Connect SSH hosts
                        </Text>
                        <Text size="xs" muted>
                          Optional · {availableSsh.length} discovered from Orca
                        </Text>
                      </Stack>
                    </Box>
                    <Box shrink={false}>
                      <Row gap="xs" align="center">
                        <Button size="xs" variant="ghost" onPress={() => set(dismissedHostNudge, true)}>
                          Not now
                        </Button>
                        <Button size="xs" variant="outline" disabled={busy} onPress={() => set(activeTab, 'hosts')}>
                          Set up
                        </Button>
                      </Row>
                    </Box>
                  </Row>
                </Stack>
              ) : null}
            </Box>
          ) : showSshStep ? (
            /* Hooks already installed: calm dismissible SSH host nudge */
            <Box border radius="md" padding="sm" background="muted" gap="xs">
              <Row justify="between" align="center" gap="xs">
                <Box grow minWidth={0}>
                  <Stack gap="none">
                    <Text size="xs" weight="semibold">
                      Connect {availableSsh.length === 1 ? availableSsh[0]!.name : `${availableSsh.length} SSH hosts`}?
                    </Text>
                    <Text size="xs" muted>
                      Optional · share this queue with agents running over SSH.
                    </Text>
                  </Stack>
                </Box>
                <Box shrink={false}>
                  <Row gap="xs" align="center">
                    <Button size="xs" variant="ghost" onPress={() => set(dismissedHostNudge, true)}>
                      Not now
                    </Button>
                    <Button size="xs" variant="outline" disabled={busy} onPress={() => set(activeTab, 'hosts')}>
                      Set up
                    </Button>
                  </Row>
                </Box>
              </Row>
            </Box>
          ) : null}

          <Box border radius="md" padding="sm" background="card" gap="none">
            <Text size="sm" weight="semibold">
              Nothing is running
            </Text>
            <Text size="xs" muted>
              {`${config.lanes.map((l, i) => `${l.id} has ${i === 0 ? plural(l.slots, 'slot') : l.slots}`).join(', ')}.`}
            </Text>
          </Box>
        </Stack>
      )}
    </Stack>
  )
}

function PriorityTab({ data }: { data: PanelStatePayload }) {
  const busy = read(busyAction) !== null
  const search = read(workspaceSearch)
  const holders = data.status.queues.flatMap((q) => q.holders)
  const waiters = data.status.queues.flatMap((q) => q.waiters)
  const prioritized = data.config.priorityWorkspaces
  const known = new Map(data.workspaces.map((w) => [w.id, w]))

  const rows = [
    ...prioritized.map((p) => ({ id: p.id, name: known.get(p.id)?.name ?? p.name, on: true })),
    ...data.workspaces.filter((w) => !prioritized.some((p) => p.id === w.id)).map((w) => ({ id: w.id, name: w.name, on: false })),
  ].map((row) => {
    const active = holders.filter((h) => h.workspaceId === row.id).length
    const waiting = waiters.filter((w) => w.workspaceId === row.id).length
    const runs = [active > 0 ? `${plural(active, 'run')} active` : null, waiting > 0 ? `${plural(waiting, 'run')} waiting` : null]
    return {
      ...row,
      load: active + waiting,
      note: known.has(row.id)
        ? [known.get(row.id)?.project, runs.filter(Boolean).join(', ') || 'no runs'].filter(Boolean).join(' · ')
        : 'Not in Orca now',
    }
  })
  const needle = search.trim().toLowerCase()
  const shown = rows
    .filter((row) => `${row.name} ${row.note}`.toLowerCase().includes(needle))
    // Prioritized rows keep the order in which they were added, so a row does not jump while its runs change.
    .sort((a, b) => Number(b.on) - Number(a.on) || (a.on ? 0 : b.load - a.load || a.name.localeCompare(b.name)))

  const setPriority = (workspaceId: string, on: boolean) => () =>
    void runAction(`priority:${workspaceId}`, () => plugin.request('priority.set', { workspaceId, prioritized: on }))

  return (
    <Stack gap="sm">
      <SharedNotice data={data} />
      <Box border radius="md" padding="sm" background="card" gap="sm">
        <Stack gap="none">
          <Text size="sm" weight="semibold">
            Workspaces
          </Text>
          <Text size="xs" muted>
            A new task from a prioritized workspace joins above the other tasks, and below prioritized tasks that already wait.
          </Text>
        </Stack>
        <Input
          label="Find a workspace"
          labelHidden
          placeholder="Find a workspace"
          value={search}
          onChange={(v) => set(workspaceSearch, v)}
        />
        {shown.length === 0 ? (
          <Text size="xs" muted>
            {rows.length === 0 ? 'Orca lists no workspaces.' : 'No workspace matches.'}
          </Text>
        ) : null}
        {data.workspaceErrors.map((error) => (
          <Text key={error} size="xs" tone="warning">
            {error}
          </Text>
        ))}
        {shown.map((row, idx) => (
          <Stack key={row.id} gap="sm">
            {idx > 0 ? <Separator /> : null}
            <Row justify="between" align="center" gap="sm">
              <Box grow minWidth={0}>
                <Text size="sm" weight="medium" truncate>
                  {row.name}
                </Text>
                <Text size="xs" muted truncate>
                  {row.note}
                </Text>
              </Box>
              <Box shrink={false}>
                {row.on ? (
                  <Row gap="xs" align="center">
                    <Badge tone="neutral">Priority</Badge>
                    <IconButton
                      size="xs"
                      variant="ghost"
                      icon="close"
                      label={`Remove priority from ${row.name}`}
                      disabled={busy}
                      onPress={setPriority(row.id, false)}
                    />
                  </Row>
                ) : (
                  <Button size="xs" variant="outline" icon="add" disabled={busy} onPress={setPriority(row.id, true)}>
                    Prioritize
                  </Button>
                )}
              </Box>
            </Row>
          </Stack>
        ))}
      </Box>
    </Stack>
  )
}

const BUILTIN_LANE_PREFIXES: Record<'tests' | 'e2e', { prefixes: readonly string[]; note: string }> = {
  tests: {
    prefixes: [
      'npm/pnpm/yarn/bun test|build|typecheck|check|verify|ci',
      'vitest',
      'jest',
      'mocha',
      'node --test',
      'tsc',
      'next build',
      'pytest',
      'cargo test|build|check|clippy|nextest',
      'go test|build|vet',
      'turbo / nx / make',
      'gradle / mvn / dotnet / swift / rspec / phpunit',
    ],
    note: 'Auto-exempts watch/ui modes, --help/--version, and test runs of 1 or 2 named files.',
  },
  e2e: {
    prefixes: [
      'playwright test',
      'cypress run',
      'npm/pnpm/yarn/bun *e2e*',
      'turbo / nx / make *e2e*',
    ],
    note: 'Matches any test/build script containing e2e, playwright, or cypress (excludes :ui/:headed/:open).',
  },
}

function LanesSection({ data }: { data: PanelStatePayload }) {
  const busy = read(busyAction) !== null
  const cmdDrafts = read(laneCmdDrafts)
  const openAddLane = read(openPrefixInputLane)
  const deletingLaneId = read(confirmDeleteLane)

  const adjustSlots = (lane: QueueLane, delta: number) => {
    const next = Math.max(1, Math.min(64, lane.slots + delta))
    if (next === lane.slots) return
    void runAction(`lane.slots:${lane.id}`, () =>
      plugin.request('lane.save', { lane: { ...lane, slots: next } }),
    )
  }

  const addCmdToLane = (laneId: string, raw: string) => {
    const clean = raw.trim()
    if (!clean) return
    void runAction(`lane.addCmd:${laneId}`, async () => {
      const res = await plugin.request('lane.addCommand', { laneId, command: clean })
      if (res.ok) {
        update(laneCmdDrafts, (prev) => ({ ...prev, [laneId]: '' }))
        set(openPrefixInputLane, null)
      }
      return res
    })
  }

  const onCreateLane = () => {
    const id = read(newLaneId)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
    const slots = Number.parseInt(read(newLaneSlots).trim(), 10)
    if (!id) {
      set(errorBanner, 'Enter a lane name (for example: db-migrate or docker-build).')
      return
    }
    if (!Number.isFinite(slots) || slots < 1 || slots > 64) {
      set(errorBanner, 'Lane slots must be an integer between 1 and 64.')
      return
    }
    const commands = read(newLaneCommands)
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const description = read(newLaneDesc).trim() || undefined
    const lane: QueueLane = { id, slots, commands, ...(description ? { description } : {}) }
    void runAction(`lane.save:${id}`, async () => {
      const res = await plugin.request('lane.save', { lane })
      if (res.ok) {
        set(newLaneId, '')
        set(newLaneSlots, '1')
        set(newLaneCommands, '')
        set(newLaneDesc, '')
      }
      return res
    })
  }

  const addLight = (raw: string) => {
    const clean = raw.trim()
    if (!clean) return
    void runAction('light.add', async () => {
      const res = await plugin.request('light.add', { command: clean })
      if (res.ok) set(newLightCmd, '')
      return res
    })
  }

  return (
    <Stack gap="sm">
      {/* Single unified Queue lanes card with hairline-divided rows */}
      <Box border radius="md" padding="sm" background="card" gap="sm">
        <Row justify="between" align="center" gap="xs">
          <Text size="sm" weight="semibold">
            Queue lanes
          </Text>
          <Text size="xs" muted>
            Longer prefixes win
          </Text>
        </Row>

        <Stack gap="sm">
          {data.config.lanes.map((lane, idx) => {
            const cmdVal = cmdDrafts[lane.id] ?? ''
            const isAddingPrefix = openAddLane === lane.id
            const isConfirmingDelete = deletingLaneId === lane.id

            return (
              <Stack key={lane.id} gap="xs">
                {idx > 0 ? <Separator /> : null}

                {/* Lane header: name + kind on left, stepper + optional delete on right */}
                <Row justify="between" align="center" gap="xs">
                  <Row gap="xs" align="center">
                    <Text size="sm" weight="semibold">
                      {lane.id}
                    </Text>
                    <Badge tone="neutral">{lane.builtin ? 'built-in' : 'custom'}</Badge>
                  </Row>
                  <Row gap="xs" align="center">
                    <IconButton
                      size="xs"
                      variant="outline"
                      icon="remove"
                      label={`Decrease ${lane.id} slots`}
                      disabled={busy || lane.slots <= 1}
                      onPress={() => adjustSlots(lane, -1)}
                    />
                    <Text size="xs" weight="semibold">
                      {lane.slots} {lane.slots === 1 ? 'slot' : 'slots'}
                    </Text>
                    <IconButton
                      size="xs"
                      variant="outline"
                      icon="add"
                      label={`Increase ${lane.id} slots`}
                      disabled={busy || lane.slots >= 64}
                      onPress={() => adjustSlots(lane, 1)}
                    />
                    {!lane.builtin ? (
                      <Row gap="xs" align="center">
                        <Separator orientation="vertical" />
                        <IconButton
                          size="xs"
                          variant={isConfirmingDelete ? 'outline' : 'ghost'}
                          tone={isConfirmingDelete ? 'danger' : 'neutral'}
                          icon="delete"
                          label={`Delete ${lane.id} lane`}
                          disabled={busy}
                          onPress={() => set(confirmDeleteLane, isConfirmingDelete ? null : lane.id)}
                        />
                      </Row>
                    ) : null}
                  </Row>
                </Row>

                {lane.description ? (
                  <Text size="xs" muted>
                    {lane.description}
                  </Text>
                ) : null}

                {/* Built-in rules for tests / e2e lanes */}
                {lane.builtin ? (
                  <Stack gap="xs">
                    <Text size="xs" muted weight="medium">
                      Built-in prefixes
                    </Text>
                    <Row gap="xs" wrap>
                      {BUILTIN_LANE_PREFIXES[lane.builtin].prefixes.map((rule) => (
                        <Badge key={rule} tone="neutral">
                          {rule}
                        </Badge>
                      ))}
                    </Row>
                    <Text size="xs" muted>
                      {BUILTIN_LANE_PREFIXES[lane.builtin].note}
                    </Text>
                  </Stack>
                ) : null}

                {/* Custom prefix chips + inline Add prefix toggle */}
                <Stack gap="xs">
                  {lane.builtin ? (
                    <Text size="xs" muted weight="medium">
                      Custom prefixes
                    </Text>
                  ) : null}
                  <Row gap="xs" align="center" wrap>
                    {lane.commands.map((cmd) => (
                      <Box
                        key={cmd}
                        direction="row"
                        align="center"
                        gap="xs"
                        paddingX="xs"
                        radius="sm"
                        background="muted"
                        border
                      >
                        <Code>{cmd}</Code>
                        <IconButton
                          size="xs"
                          variant="ghost"
                          icon="close"
                          label={`Remove ${cmd}`}
                          disabled={busy}
                          onPress={() =>
                            void runAction(`lane.rmCmd:${lane.id}`, () =>
                              plugin.request('lane.removeCommand', { laneId: lane.id, command: cmd }),
                            )
                          }
                        />
                      </Box>
                    ))}
                    {!isAddingPrefix ? (
                      <Button
                        size="xs"
                        variant="outline"
                        icon="add"
                        disabled={busy}
                        onPress={() => set(openPrefixInputLane, lane.id)}
                      >
                        Add prefix
                      </Button>
                    ) : null}
                  </Row>
                </Stack>

                {/* On-demand prefix input row — only rendered for the lane being edited */}
                {isAddingPrefix ? (
                  <Row gap="xs" align="center">
                    <Box grow minWidth={0}>
                      <Input
                        label={`Add command to ${lane.id}`}
                        labelHidden
                        placeholder="e.g. pnpm verify — Enter"
                        value={cmdVal}
                        onChange={(v) => update(laneCmdDrafts, (prev) => ({ ...prev, [lane.id]: v }))}
                        onSubmit={(v) => addCmdToLane(lane.id, v)}
                      />
                    </Box>
                    <Button
                      size="xs"
                      variant="solid"
                      tone="accent"
                      disabled={busy || !cmdVal.trim()}
                      onPress={() => addCmdToLane(lane.id, cmdVal)}
                    >
                      Add
                    </Button>
                    <Button size="xs" variant="ghost" onPress={() => set(openPrefixInputLane, null)}>
                      Cancel
                    </Button>
                  </Row>
                ) : null}

                {/* Two-step inline delete confirmation for custom lane */}
                {isConfirmingDelete ? (
                  <ConfirmStrip
                    prompt={`Delete lane "${lane.id}"?`}
                    confirmLabel="Delete"
                    busy={busy}
                    onCancel={() => set(confirmDeleteLane, null)}
                    onConfirm={() => {
                      set(confirmDeleteLane, null)
                      void runAction(`lane.remove:${lane.id}`, () => plugin.request('lane.remove', { laneId: lane.id }))
                    }}
                  />
                ) : null}
              </Stack>
            )
          })}
        </Stack>
      </Box>

      <Collapsible
        title="Create custom lane"
        description="Isolate migrations, Docker builds, or deploys into their own queue."
      >
        <Stack gap="xs">
          <Grid columns={2} gap="xs">
            <Input label="Lane name" placeholder="db-migrate" value={read(newLaneId)} onChange={(v) => set(newLaneId, v)} />
            <Input label="Slots" placeholder="1" value={read(newLaneSlots)} onChange={(v) => set(newLaneSlots, v)} />
          </Grid>
          <Input
            label="Commands (comma-separated)"
            placeholder="pnpm db:migrate, supabase db reset"
            value={read(newLaneCommands)}
            onChange={(v) => set(newLaneCommands, v)}
          />
          <Input
            label="Description (optional)"
            placeholder="Serialize schema migrations"
            value={read(newLaneDesc)}
            onChange={(v) => set(newLaneDesc, v)}
          />
          <Button size="sm" variant="solid" tone="accent" disabled={busy} onPress={onCreateLane}>
            Create lane
          </Button>
        </Stack>
      </Collapsible>

      <Collapsible
        title={`Light exemptions (${data.config.lightCommands.length})`}
        description="Command prefixes that always bypass the queue."
      >
        <Stack gap="xs">
          {data.config.lightCommands.length > 0 ? (
            <Row gap="xs" wrap>
              {data.config.lightCommands.map((cmd) => (
                <Box
                  key={cmd}
                  direction="row"
                  align="center"
                  gap="xs"
                  paddingX="xs"
                  radius="sm"
                  background="muted"
                  border
                >
                  <Code>{cmd}</Code>
                  <IconButton
                    size="xs"
                    variant="ghost"
                    icon="close"
                    label={`Remove ${cmd}`}
                    disabled={busy}
                    onPress={() => void runAction(`light.rm:${cmd}`, () => plugin.request('light.remove', { command: cmd }))}
                  />
                </Box>
              ))}
            </Row>
          ) : null}
          <Row gap="xs" align="center">
            <Box grow minWidth={0}>
              <Input
                label="Exempt command prefix"
                labelHidden
                placeholder="e.g. pnpm build:docs — Enter"
                value={read(newLightCmd)}
                onChange={(v) => set(newLightCmd, v)}
                onSubmit={(v) => addLight(v)}
              />
            </Box>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !read(newLightCmd).trim()}
              onPress={() => addLight(read(newLightCmd))}
            >
              Exempt
            </Button>
          </Row>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

function HostsTab({ data }: { data: PanelStatePayload }) {
  const busy = read(busyAction) !== null
  const brokerPort = data.install.brokerPort
  const localSnap = data.status.hosts.find((h) => h.hostId === 'local')
  const localLabel = shortHostName(localSnap?.hostName ?? 'This machine')

  const { configuredSsh: configuredHosts, availableSsh: availableHosts, fleetOnline, fleetTotal } =
    computeFleetSummary(data)

  const expanded = read(expandedRows)
  const pendingHostAction = read(confirmHostAction)
  const pendingDeleteGroup = read(confirmDeleteGroup)

  const allHostChoices = [
    { id: 'local', name: `${localLabel} (local)` },
    ...data.config.sshHosts.map((h) => ({ id: h.id, name: h.name })),
  ]
  const groupSelectOptions = [
    { value: '', label: 'No group (independent)' },
    ...data.config.hostGroups.map((g) => ({ value: g.id, label: g.name })),
  ]

  const onCreateGroup = () => {
    const name = read(newGroupName).trim()
    if (!name) {
      set(errorBanner, 'Enter a group name (for example: staging-db or ci-cluster).')
      return
    }
    const id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')
    const hostIds = read(newGroupHosts)
    const slots = parseSlotOverrides(read(newGroupOverrides))
    const group: HostGroupConfig = { id, name, hostIds, ...(slots ? { slots } : {}) }
    void runAction(`group.save:${id}`, async () => {
      const res = await plugin.request('group.save', { group })
      if (res.ok) {
        set(newGroupName, '')
        set(newGroupHosts, [])
        set(newGroupOverrides, '')
      }
      return res
    })
  }

  const onAddHost = () => {
    const name = read(newHostName).trim()
    const sshTarget = read(newHostTarget).trim()
    const portNum = Number.parseInt(read(newHostPort).trim(), 10)
    if (!name || !sshTarget) {
      set(errorBanner, 'Enter both a display name and an SSH target (for example: devbox or ubuntu@10.0.0.5).')
      return
    }
    const id = `ssh:${name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}`
    const slots = parseSlotOverrides(read(newHostOverrides))
    const host: SshHostConfig = {
      id,
      name,
      sshTarget,
      remotePort: Number.isFinite(portNum) && portNum >= 1024 && portNum <= 65535 ? portNum : 0,
      connectionMode: 'auto',
      enabled: false,
      ...(slots ? { slots } : {}),
    }
    void runAction('ssh.save', async () => {
      const res = await plugin.request('ssh.save', { host })
      if (res.ok) {
        set(newHostName, '')
        set(newHostTarget, '')
        set(newHostOverrides, '')
      }
      return res
    })
  }

  const localGroup = data.config.hostGroups.find((g) => g.hostIds.includes('local'))

  return (
    <Stack gap="sm">
      <SharedNotice data={data} />

      {/* Single unified Connected fleet card */}
      <Box border radius="md" padding="sm" background="card" gap="sm">
        <Row justify="between" align="center" gap="xs">
          <Row gap="xs" align="center">
            <Text size="sm" weight="semibold">
              Connected fleet
            </Text>
            <Text size="xs" muted>
              {fleetOnline}/{fleetTotal} online
            </Text>
          </Row>
          <Button
            size="xs"
            variant="ghost"
            icon="refresh"
            tooltip="Discover Orca SSH hosts (also restores hidden hosts)"
            disabled={busy}
            onPress={() => void runAction('ssh.discover', () => plugin.request('ssh.discover'))}
          >
            Discover
          </Button>
        </Row>

        <Separator />

        {/* Local coordinator row */}
        <Stack gap="xs">
          <Row justify="between" align="center" gap="xs">
            <Row gap="xs" align="center" wrap>
              <Text size="sm" weight="medium">
                {localLabel}
              </Text>
              <Badge tone="success">Local broker</Badge>
              {localGroup && data.config.hostScope === 'grouped' ? (
                <Badge tone="neutral">{localGroup.name}</Badge>
              ) : null}
            </Row>
            {brokerPort > 0 ? (
              <Text size="xs" muted>
                :{brokerPort}
              </Text>
            ) : null}
          </Row>
          <Text size="xs" muted>
            Coordinator · {data.config.brokerBind}
          </Text>
          {data.config.hostScope === 'grouped' && data.config.hostGroups.length > 0 ? (
            <Select
              label="Host group"
              value={localGroup?.id ?? ''}
              options={groupSelectOptions}
              onChange={(gid) =>
                void runAction('group.assign:local', () =>
                  plugin.request('group.assignHost', { hostId: 'local', groupId: gid || null }),
                )
              }
            />
          ) : null}
        </Stack>

        {/* Configured SSH host rows */}
        {configuredHosts.map((host) => {
          const live = data.status.hosts.find((h) => h.hostId === host.id)
          const isDirect = live?.connectionMode === 'direct' && Boolean(host.directUrl)
          const tunnelState = live?.tunnelState ?? 'disconnected'
          const activePort = live?.remotePort || host.remotePort
          const statusTone = isDirect
            ? live?.connected
              ? 'success'
              : 'neutral'
            : tunnelState === 'connected'
              ? 'success'
              : tunnelState === 'error'
                ? 'danger'
                : 'neutral'
          const statusLabel = isDirect
            ? 'Direct'
            : tunnelState === 'connected'
              ? `Tunnel${activePort > 0 ? ` :${activePort}` : ''}`
              : tunnelState === 'error'
                ? 'Error'
                : tunnelState === 'connecting'
                  ? 'Connecting'
                  : 'Disconnected'

          const cfgKey = `hostcfg:${host.id}`
          const isCfgOpen = expanded.includes(cfgKey)
          const currentGroup = data.config.hostGroups.find((g) => g.hostIds.includes(host.id))
          const savedMode = host.connectionMode ?? 'auto'
          const targetDraft = read(hostTargetDrafts)[host.id] ?? host.sshTarget
          const modeDraft = read(hostModeDrafts)[host.id] ?? savedMode
          const hostDirty = targetDraft.trim() !== host.sshTarget || modeDraft !== savedMode
          const manualCmd = `ssh -N -R 127.0.0.1:${activePort || 0}:127.0.0.1:${brokerPort || '<port>'} ${host.sshTarget}`
          const isConfirmingHost = pendingHostAction?.hostId === host.id ? pendingHostAction.kind : null

          return (
            <Stack key={host.id} gap="xs">
              <Separator />

              <Row justify="between" align="center" gap="xs">
                <Row gap="xs" align="center" wrap>
                  <Text size="sm" weight="medium">
                    {host.name}
                  </Text>
                  <Badge tone={statusTone}>{statusLabel}</Badge>
                  {currentGroup && data.config.hostScope === 'grouped' ? (
                    <Badge tone="neutral">{currentGroup.name}</Badge>
                  ) : null}
                </Row>
                <Row gap="xs" align="center">
                  {!isDirect && tunnelState !== 'connected' && tunnelState !== 'connecting' ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onPress={() =>
                        void runAction(`ssh.connect:${host.id}`, () => plugin.request('ssh.connect', { hostId: host.id }))
                      }
                    >
                      {tunnelState === 'error' ? 'Reconnect' : 'Connect'}
                    </Button>
                  ) : null}
                  <IconButton
                    size="xs"
                    variant={isCfgOpen ? 'outline' : 'ghost'}
                    icon="settings"
                    label={isCfgOpen ? `Close ${host.name} configuration` : `Configure ${host.name}`}
                    onPress={() => toggleExpanded(cfgKey)}
                  />
                </Row>
              </Row>

              <Row justify="between" align="center" gap="xs" wrap>
                <Box grow minWidth={0}>
                  <Text size="xs" muted truncate>
                    {isDirect ? host.directUrl : host.sshTarget}
                  </Text>
                </Box>
                {host.installedHooks && host.installedHooks.length > 0 ? (
                  <Text size="xs" muted>
                    hooks: {host.installedHooks.join(', ')}
                  </Text>
                ) : null}
              </Row>

              {live?.tunnelError ? (
                <Callout tone="danger" icon="error">
                  <Text size="xs">{live.tunnelError}</Text>
                </Callout>
              ) : null}

              {/* On-demand host configuration drawer */}
              {isCfgOpen ? (
                <Box background="muted" border radius="sm" padding="sm" gap="xs">
                  <Input
                    label="SSH target"
                    placeholder="user@host or ~/.ssh/config alias"
                    value={targetDraft}
                    onChange={(v) => update(hostTargetDrafts, (prev) => ({ ...prev, [host.id]: v }))}
                  />

                  <Select
                    label="Connection mode"
                    value={modeDraft}
                    options={[
                      { value: 'auto', label: 'Auto (direct if reachable, else dynamic tunnel)' },
                      { value: 'direct', label: 'Direct only (no SSH tunnel)' },
                      { value: 'tunnel', label: 'Dynamic SSH tunnel only' },
                    ]}
                    onChange={(mode) => {
                      const nextMode: 'auto' | 'direct' | 'tunnel' =
                        mode === 'direct' || mode === 'tunnel' ? mode : 'auto'
                      update(hostModeDrafts, (prev) => ({ ...prev, [host.id]: nextMode }))
                    }}
                  />

                  {data.config.hostGroups.length > 0 ? (
                    <Select
                      label="Host group"
                      value={currentGroup?.id ?? ''}
                      options={groupSelectOptions}
                      onChange={(gid) =>
                        void runAction(`group.assign:${host.id}`, () =>
                          plugin.request('group.assignHost', { hostId: host.id, groupId: gid || null }),
                        )
                      }
                    />
                  ) : null}

                  {/* Dirty Save/Reset bar inside host drawer */}
                  {hostDirty ? (
                    <Box
                      direction="row"
                      justify="between"
                      align="center"
                      paddingX="sm"
                      paddingY="xs"
                      radius="sm"
                      background="card"
                      border
                      gap="xs"
                    >
                      <Text size="xs" muted>
                        Unsaved host changes
                      </Text>
                      <Row gap="xs" align="center">
                        <Button size="xs" variant="ghost" disabled={busy} onPress={() => clearHostDraft(host.id)}>
                          Reset
                        </Button>
                        <Button
                          size="xs"
                          variant="solid"
                          tone="accent"
                          disabled={busy || !targetDraft.trim()}
                          onPress={() =>
                            void runAction(`ssh.save:${host.id}`, async () => {
                              const res = await plugin.request('ssh.save', {
                                host: {
                                  ...host,
                                  sshTarget: targetDraft.trim(),
                                  connectionMode: modeDraft,
                                  ...(modeDraft === 'tunnel' ? { remotePort: 0 } : {}),
                                },
                              })
                              if (res.ok) clearHostDraft(host.id)
                              return res
                            })
                          }
                        >
                          Save
                        </Button>
                      </Row>
                    </Box>
                  ) : null}

                  <Row justify="between" align="center" gap="xs" wrap>
                    <Row gap="xs" align="center" wrap>
                      <Button
                        size="xs"
                        variant="outline"
                        icon="refresh"
                        disabled={busy || !data.install.cliBundleExists}
                        onPress={() =>
                          void runAction(`ssh.enable:${host.id}`, () => plugin.request('ssh.enable', { hostId: host.id }))
                        }
                      >
                        Re-sync CLI &amp; hooks
                      </Button>
                      {!isDirect && (tunnelState === 'connected' || tunnelState === 'connecting') ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          onPress={() =>
                            void runAction(`ssh.disconnect:${host.id}`, () =>
                              plugin.request('ssh.disconnect', { hostId: host.id }),
                            )
                          }
                        >
                          Disconnect
                        </Button>
                      ) : null}
                    </Row>
                    <Row gap="xs" align="center">
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onPress={() =>
                          set(
                            confirmHostAction,
                            isConfirmingHost === 'uninstall' ? null : { hostId: host.id, kind: 'uninstall' },
                          )
                        }
                      >
                        Uninstall
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onPress={() =>
                          set(
                            confirmHostAction,
                            isConfirmingHost === 'remove' ? null : { hostId: host.id, kind: 'remove' },
                          )
                        }
                      >
                        Remove
                      </Button>
                    </Row>
                  </Row>

                  {/* Two-step inline confirmation for Uninstall or Remove */}
                  {isConfirmingHost ? (
                    <ConfirmStrip
                      prompt={
                        isConfirmingHost === 'uninstall'
                          ? `Uninstall remote CLI & hooks on ${host.name}?`
                          : `Remove ${host.name} from Command Queue?`
                      }
                      confirmLabel={isConfirmingHost === 'uninstall' ? 'Uninstall' : 'Remove'}
                      busy={busy}
                      onCancel={() => set(confirmHostAction, null)}
                      onConfirm={() => {
                        const kind = isConfirmingHost
                        set(confirmHostAction, null)
                        if (kind === 'uninstall') {
                          void runAction(`ssh.uninstall:${host.id}`, () =>
                            plugin.request('ssh.uninstall', { hostId: host.id }),
                          )
                        } else {
                          void runAction(`ssh.remove:${host.id}`, () => plugin.request('ssh.remove', { hostId: host.id }))
                        }
                      }}
                    />
                  ) : null}

                  {!isDirect ? (
                    <Stack gap="xs">
                      <Text size="xs" muted>
                        Manual tunnel command
                      </Text>
                      <Code block>{manualCmd}</Code>
                    </Stack>
                  ) : null}
                </Box>
              ) : null}
            </Stack>
          )
        })}
      </Box>

      {/* Available / unconfigured SSH hosts */}
      {availableHosts.length > 0 ? (
        <Collapsible
          title={`Available SSH hosts (${availableHosts.length})`}
          description="Connect remote hosts or hide ones you do not need."
          defaultOpen={configuredHosts.length === 0}
        >
          <Stack gap="xs">
            {availableHosts.map((host, idx) => (
              <Stack key={host.id} gap="xs">
                {idx > 0 ? <Separator /> : null}
                <Row justify="between" align="center" gap="xs">
                  <Box grow minWidth={0}>
                    <Stack gap="none">
                      <Text size="sm" weight="medium">
                        {host.name}
                      </Text>
                      <Text size="xs" muted truncate>
                        {host.sshTarget}
                      </Text>
                    </Stack>
                  </Box>
                  <Box shrink={false}>
                    <Row gap="xs" align="center">
                      <Button
                        size="xs"
                        variant="outline"
                        icon="plug"
                        disabled={busy || !data.install.cliBundleExists}
                        onPress={() =>
                          void runAction(`ssh.enable:${host.id}`, () => plugin.request('ssh.enable', { hostId: host.id }))
                        }
                      >
                        Setup &amp; connect
                      </Button>
                      <IconButton
                        size="xs"
                        variant="ghost"
                        icon="close"
                        label={`Hide ${host.name}`}
                        disabled={busy}
                        onPress={() =>
                          void runAction(`ssh.remove:${host.id}`, () => plugin.request('ssh.remove', { hostId: host.id }))
                        }
                      />
                    </Row>
                  </Box>
                </Row>
              </Stack>
            ))}
          </Stack>
        </Collapsible>
      ) : null}

      {/* Host groups card */}
      {data.config.hostGroups.length > 0 ? (
        <Box border radius="md" padding="sm" background="card" gap="sm">
          <Row justify="between" align="center" gap="xs">
            <Text size="sm" weight="semibold">
              Host groups
            </Text>
            {data.config.hostScope !== 'grouped' ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onPress={() => void runAction('scope.grouped', () => plugin.request('scope.set', { hostScope: 'grouped' }))}
              >
                Use Groups mode
              </Button>
            ) : null}
          </Row>

          <Stack gap="xs">
            {data.config.hostGroups.map((group, idx) => {
              const memberNames = group.hostIds.map((hid) =>
                hid === 'local' ? localLabel : (data.config.sshHosts.find((h) => h.id === hid)?.name ?? hid),
              )
              const overrides = group.slots
                ? Object.entries(group.slots)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(', ')
                : null
              const isConfirmingGrp = pendingDeleteGroup === group.id

              return (
                <Stack key={group.id} gap="xs">
                  {idx > 0 ? <Separator /> : null}
                  <Row justify="between" align="center" gap="xs">
                    <Box grow minWidth={0}>
                      <Stack gap="none">
                        <Text size="sm" weight="medium">
                          {group.name}
                        </Text>
                        <Text size="xs" muted truncate>
                          {memberNames.length > 0 ? memberNames.join(' · ') : 'No hosts assigned'}
                        </Text>
                      </Stack>
                    </Box>
                    <Box shrink={false}>
                      <Row gap="xs" align="center">
                        {overrides ? (
                          <Text size="xs" muted>
                            {overrides}
                          </Text>
                        ) : null}
                        <IconButton
                          size="xs"
                          variant={isConfirmingGrp ? 'outline' : 'ghost'}
                          tone={isConfirmingGrp ? 'danger' : 'neutral'}
                          icon="delete"
                          label={`Delete group ${group.name}`}
                          disabled={busy}
                          onPress={() => set(confirmDeleteGroup, isConfirmingGrp ? null : group.id)}
                        />
                      </Row>
                    </Box>
                  </Row>

                  {isConfirmingGrp ? (
                    <ConfirmStrip
                      prompt={`Delete group "${group.name}"?`}
                      confirmLabel="Delete"
                      busy={busy}
                      onCancel={() => set(confirmDeleteGroup, null)}
                      onConfirm={() => {
                        set(confirmDeleteGroup, null)
                        void runAction(`group.rm:${group.id}`, () =>
                          plugin.request('group.remove', { groupId: group.id }),
                        )
                      }}
                    />
                  ) : null}
                </Stack>
              )
            })}
          </Stack>
        </Box>
      ) : null}

      <Collapsible
        title="Create host group"
        description="Share one queue per lane across hosts that share a database or staging cluster."
        defaultOpen={data.config.hostScope === 'grouped' && data.config.hostGroups.length === 0}
      >
        <Stack gap="xs">
          <Input label="Group name" placeholder="staging-db" value={read(newGroupName)} onChange={(v) => set(newGroupName, v)} />
          <Stack gap="xs">
            <Text size="xs" muted weight="medium">
              Members
            </Text>
            {allHostChoices.map((hc) => {
              const selected = read(newGroupHosts).includes(hc.id)
              return (
                <Checkbox
                  key={hc.id}
                  label={hc.name}
                  checked={selected}
                  onChange={(checked) =>
                    update(newGroupHosts, (prev) =>
                      checked ? [...new Set([...prev, hc.id])] : prev.filter((x) => x !== hc.id),
                    )
                  }
                />
              )
            })}
          </Stack>
          <Input
            label="Lane slot overrides (optional)"
            placeholder="tests=4, db-migrate=1"
            value={read(newGroupOverrides)}
            onChange={(v) => set(newGroupOverrides, v)}
          />
          <Button size="sm" variant="solid" tone="accent" disabled={busy} onPress={onCreateGroup}>
            Create group
          </Button>
        </Stack>
      </Collapsible>

      <Collapsible title="Add SSH host manually" description="Register any SSH config alias or user@host target.">
        <Stack gap="xs">
          <Input label="Display name" placeholder="build-box" value={read(newHostName)} onChange={(v) => set(newHostName, v)} />
          <Input
            label="SSH target"
            placeholder="ubuntu@build-box or devbox -p 2222"
            value={read(newHostTarget)}
            onChange={(v) => set(newHostTarget, v)}
          />
          <Input
            label="Remote tunnel port (0 = auto; unused if direct)"
            placeholder="0"
            value={read(newHostPort)}
            onChange={(v) => set(newHostPort, v)}
          />
          <Input
            label="Per-host lane slot overrides (optional)"
            placeholder="tests=4, e2e=2"
            value={read(newHostOverrides)}
            onChange={(v) => set(newHostOverrides, v)}
          />
          <Button size="sm" variant="solid" tone="accent" disabled={busy} onPress={onAddHost}>
            Add SSH host
          </Button>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

function SettingsTab({ data }: { data: PanelStatePayload }) {
  const { config, install } = data
  const busy = read(busyAction) !== null

  const minFreeMb = read(draftMinFreeMb) ?? String(config.minFreeMb)
  const stallMinutes = read(draftStallMinutes) ?? String(config.stallMinutes)
  const timeoutMinutes = read(draftTimeoutMinutes) ?? String(config.timeoutMinutes)
  const autoRewrite = read(draftAutoRewrite) ?? config.autoRewriteClaude
  const brokerBind = read(draftBrokerBind) ?? config.brokerBind
  const brokerPort = read(draftBrokerPort) ?? String(config.brokerPort)

  const hasUnsavedPolicy =
    minFreeMb !== String(config.minFreeMb) ||
    stallMinutes !== String(config.stallMinutes) ||
    timeoutMinutes !== String(config.timeoutMinutes) ||
    autoRewrite !== config.autoRewriteClaude
  const hasUnsavedBroker = brokerBind !== config.brokerBind || brokerPort !== String(config.brokerPort)

  const onSave = () => {
    const mem = Number.parseInt(minFreeMb, 10)
    const stall = Number.parseInt(stallMinutes, 10)
    const timeout = Number.parseInt(timeoutMinutes, 10)
    const port = Number.parseInt(brokerPort, 10)
    void runAction('config.save', async () => {
      const res = await plugin.request('config.save', {
        hostScope: config.hostScope,
        minFreeMb: Number.isFinite(mem) && mem >= 0 ? mem : config.minFreeMb,
        stallMinutes: Number.isFinite(stall) && stall >= 0 ? stall : config.stallMinutes,
        timeoutMinutes: Number.isFinite(timeout) && timeout >= 0 ? timeout : config.timeoutMinutes,
        autoRewriteClaude: autoRewrite,
        brokerBind: brokerBind.trim() || '127.0.0.1',
        brokerPort: Number.isFinite(port) && port >= 0 && port <= 65535 ? port : 0,
      })
      if (res.ok) clearPolicyDrafts()
      return res
    })
  }

  const allSsh = config.sshHosts.filter((s) => s.sshTarget.trim().length > 0)
  const activeSsh = allSsh.filter((s) => Boolean(s.remoteSetupAt) || s.enabled)
  const rawTarget = read(hookInstallTarget)
  const validTarget =
    allSsh.length === 0
      ? 'local'
      : rawTarget === 'active' && activeSsh.length > 0
        ? 'active'
        : rawTarget === 'all' || rawTarget === 'local' || allSsh.some((s) => s.id === rawTarget)
          ? rawTarget
          : activeSsh.length > 0
            ? 'active'
            : 'local'
  const targetHost = allSsh.find((s) => s.id === validTarget)
  const targetOptions = [
    ...(activeSsh.length > 0 ? [{ value: 'active', label: `Local + ${activeSsh.length} connected SSH` }] : []),
    { value: 'local', label: 'This machine (local) only' },
    ...allSsh.map((s) => ({
      value: s.id,
      label: s.remoteSetupAt ? `${s.name} (SSH)` : `${s.name} (SSH — setup & install)`,
    })),
    ...(allSsh.length > activeSsh.length
      ? [{ value: 'all', label: `All hosts (local + all ${allSsh.length} SSH)` }]
      : []),
  ]
  const visibleBadgeHosts = targetHost ? [targetHost] : validTarget === 'all' ? allSsh : activeSsh
  const isSingleTarget = Boolean(targetHost) || validTarget === 'local' || visibleBadgeHosts.length === 0

  const onChangeScope = (value: string) => {
    const next: HostScope = value === 'shared' ? 'shared' : value === 'grouped' ? 'grouped' : 'per-host'
    if (next === config.hostScope) return
    void runAction(`scope.set:${next}`, () => plugin.request('scope.set', { hostScope: next }))
  }

  return (
    <Stack gap="md">
      <SharedNotice data={data} />

      {/* Agent hooks card — spacious layout tailored for compact sidebar width */}
      <Box border radius="md" paddingX="sm" paddingY="md" background="card" gap="md">
        <Stack gap="xs">
          <Text size="sm" weight="semibold">
            Agent hooks
          </Text>
          <Text size="xs" muted>
            Intercept heavy commands before tools run.
          </Text>
        </Stack>

        {allSsh.length > 0 ? (
          <Select
            label="Install target"
            value={validTarget}
            options={targetOptions}
            onChange={(v) => set(hookInstallTarget, v)}
          />
        ) : null}

        <Stack gap="md">
          {install.hooks.map((h, idx) => {
            const sshTargetsForCheck =
              validTarget === 'local'
                ? []
                : validTarget === 'active'
                  ? activeSsh
                  : validTarget === 'all'
                    ? allSsh
                    : targetHost
                      ? [targetHost]
                      : []
            const targetFullyInstalled =
              validTarget === 'local'
                ? h.installed && !h.outdated
                : targetHost
                  ? Boolean(targetHost.installedHooks?.includes(h.agent))
                  : h.installed && !h.outdated && sshTargetsForCheck.every((s) => s.installedHooks?.includes(h.agent))
            const targetHasAny =
              validTarget === 'local'
                ? h.installed
                : targetHost
                  ? Boolean(targetHost.installedHooks?.includes(h.agent))
                  : h.installed || sshTargetsForCheck.some((s) => s.installedHooks?.includes(h.agent))
            const agentTitle = h.agent === 'claude' ? 'Claude Code' : h.agent === 'codex' ? 'Codex' : 'Antigravity'
            const relHookPath =
              h.agent === 'claude'
                ? '.claude/settings.json'
                : h.agent === 'codex'
                  ? '.codex/hooks.json'
                  : '.gemini/config/hooks.json'
            const formatRemotePath = (host: SshHostConfig) => {
              const sep = host.platform === 'win32' ? '\\' : '/'
              const rel = host.platform === 'win32' ? relHookPath.replace(/\//g, '\\') : relHookPath
              const base = host.remoteHome ? host.remoteHome.replace(/[\\/]+$/, '') : '~'
              return `${host.name}: ${base}${sep}${rel}`
            }
            const displayPath = targetHost
              ? formatRemotePath(targetHost)
              : isSingleTarget
                ? h.file
                : `~/${relHookPath}`

            const multiTotal = 1 + visibleBadgeHosts.length
            const multiInstalled =
              (h.installed ? 1 : 0) + visibleBadgeHosts.filter((s) => Boolean(s.installedHooks?.includes(h.agent))).length

            const summaryBadgeTone = isSingleTarget
              ? targetHost
                ? targetHasAny
                  ? 'success'
                  : 'neutral'
                : h.installed
                  ? h.outdated
                    ? 'warning'
                    : 'success'
                  : 'neutral'
              : multiInstalled === multiTotal
                ? 'success'
                : multiInstalled > 0
                  ? 'accent'
                  : 'neutral'
            const summaryBadgeLabel = isSingleTarget
              ? targetHost
                ? targetHasAny
                  ? 'Installed'
                  : 'Off'
                : h.installed
                  ? h.outdated
                    ? 'Outdated'
                    : 'Installed'
                  : 'Off'
              : `${multiInstalled}/${multiTotal} hosts`

            return (
              <Stack key={h.agent} gap="sm">
                {idx > 0 ? <Separator /> : null}
                <Row justify="between" align="center" gap="xs">
                  <Row gap="xs" align="center" wrap>
                    <Text size="sm" weight="semibold">
                      {agentTitle}
                    </Text>
                    <Badge tone={summaryBadgeTone}>{summaryBadgeLabel}</Badge>
                  </Row>
                  <Box shrink={false}>
                    <Row gap="xs" align="center">
                      <Button
                        size="xs"
                        variant={targetFullyInstalled ? 'outline' : 'solid'}
                        tone={targetFullyInstalled ? 'neutral' : 'accent'}
                        disabled={busy}
                        onPress={() =>
                          void runAction(`hooks.install:${h.agent}`, () =>
                            plugin.request('hooks.install', { agent: h.agent, target: validTarget }),
                          )
                        }
                      >
                        {targetFullyInstalled ? 'Reinstall' : 'Install'}
                      </Button>
                      {targetHasAny ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          tone="neutral"
                          disabled={busy}
                          onPress={() =>
                            void runAction(`hooks.remove:${h.agent}`, () =>
                              plugin.request('hooks.remove', { agent: h.agent, target: validTarget }),
                            )
                          }
                        >
                          Remove
                        </Button>
                      ) : null}
                    </Row>
                  </Box>
                </Row>

                {!isSingleTarget ? (
                  <Row gap="xs" wrap>
                    <Badge tone={h.installed ? (h.outdated ? 'warning' : 'success') : 'neutral'}>
                      {h.installed ? (h.outdated ? 'local (outdated)' : 'local') : 'local (off)'}
                    </Badge>
                    {visibleBadgeHosts.map((s) => {
                      const hasRemote = Boolean(s.installedHooks?.includes(h.agent))
                      return (
                        <Badge key={s.id} tone={hasRemote ? 'success' : 'neutral'}>
                          {hasRemote ? s.name : `${s.name} (off)`}
                        </Badge>
                      )
                    })}
                  </Row>
                ) : null}

                <Text size="xs" muted truncate>
                  {displayPath}
                </Text>
              </Stack>
            )
          })}
        </Stack>
      </Box>

      <Collapsible
        title="Lanes"
        description={config.lanes.map((l, i) => `${l.id} ${i === 0 ? plural(l.slots, 'slot') : l.slots}`).join(', ')}
      >
        <LanesSection data={data} />
      </Collapsible>

      {/* Queue scope card (moved from Queue tab since it changes infrequently) */}
      <Box border radius="md" paddingX="sm" paddingY="md" background="card" gap="sm">
        <Stack gap="none">
          <Text size="sm" weight="semibold">
            Queue scope
          </Text>
          <Text size="xs" muted>
            Choose how queue slots are shared across connected machines.
          </Text>
        </Stack>
        <RadioGroup
          label="Queue scope"
          labelHidden
          value={config.hostScope}
          disabled={busy}
          options={[
            {
              value: 'per-host',
              label: 'Per host',
              description: 'Each machine runs its own independent queue.',
            },
            {
              value: 'grouped',
              label: 'Host groups',
              description: `Hosts in a group share slots (${config.hostGroups.length} ${config.hostGroups.length === 1 ? 'group' : 'groups'}).`,
            },
            {
              value: 'shared',
              label: 'All hosts',
              description: 'One shared pool across local and all SSH hosts.',
            },
          ]}
          onChange={onChangeScope}
        />
      </Box>

      {/* Queue policy card — uncramped vertical + 2-col layout for compact widths */}
      <Box border radius="md" paddingX="sm" paddingY="md" background="card" gap="md">
        <Row justify="between" align="center" gap="xs">
          <Text size="sm" weight="semibold">
            Queue policy
          </Text>
          <Text size="xs" muted>
            0 disables limit
          </Text>
        </Row>

        <Switch
          label="Rewrite heavy commands in place (Claude & Antigravity)"
          checked={autoRewrite}
          onChange={(checked) => set(draftAutoRewrite, checked)}
        />

        <Separator />

        <Stack gap="sm">
          <Input label="Min free RAM (MB)" value={minFreeMb} onChange={(v) => set(draftMinFreeMb, v)} />
          <Grid columns={2} gap="sm">
            <Input label="Stall warn (min)" value={stallMinutes} onChange={(v) => set(draftStallMinutes, v)} />
            <Input label="Timeout (min)" value={timeoutMinutes} onChange={(v) => set(draftTimeoutMinutes, v)} />
          </Grid>
        </Stack>

        {hasUnsavedPolicy ? (
          <Box
            direction="row"
            justify="between"
            align="center"
            paddingX="sm"
            paddingY="xs"
            radius="sm"
            background="muted"
            border
            gap="xs"
          >
            <Text size="xs" muted>
              Unsaved policy changes
            </Text>
            <Row gap="xs" align="center">
              <Button size="xs" variant="ghost" disabled={busy} onPress={clearPolicyDrafts}>
                Reset
              </Button>
              <Button size="xs" variant="solid" tone="accent" disabled={busy} onPress={onSave}>
                Save policy
              </Button>
            </Row>
          </Box>
        ) : null}
      </Box>

      {/* CLI launcher, skill & broker networking */}
      <Collapsible
        title="CLI launcher, skill & broker"
        description={
          install.brokerPort > 0
            ? `Listening on ${config.brokerBind}:${install.brokerPort}`
            : 'Local CLI launcher, agent skill & broker networking'
        }
      >
        <Stack gap="sm">
          <Row justify="between" align="center" gap="xs">
            <Box grow minWidth={0}>
              <Stack gap="none">
                <Text size="xs" weight="medium">
                  Local CLI launcher
                </Text>
                <Text size="xs" muted truncate>
                  {install.launcher.path}
                </Text>
              </Stack>
            </Box>
            <Box shrink={false}>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onPress={() => void runAction('install.launcher', () => plugin.request('install.launcher'))}
              >
                {install.launcher.installed ? (install.launcher.outdated ? 'Update' : 'Reinstall') : 'Install'}
              </Button>
            </Box>
          </Row>

          <Separator />

          <Row justify="between" align="center" gap="xs">
            <Box grow minWidth={0}>
              <Stack gap="none">
                <Text size="xs" weight="medium">
                  Agent skill
                </Text>
                <Text size="xs" muted truncate>
                  {install.skill.path}
                </Text>
              </Stack>
            </Box>
            <Box shrink={false}>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onPress={() => void runAction('install.skill', () => plugin.request('install.skill'))}
              >
                {install.skill.installed ? 'Reinstall' : 'Install'}
              </Button>
            </Box>
          </Row>

          <Separator />

          <Stack gap="xs">
            {install.brokerUrl ? (
              <Text size="xs" muted>
                Broker URL: {install.brokerUrl}
              </Text>
            ) : null}
            <Grid columns={2} gap="xs">
              <Input label="Broker bind" value={brokerBind} onChange={(v) => set(draftBrokerBind, v)} />
              <Input label="Broker port (0=auto)" value={brokerPort} onChange={(v) => set(draftBrokerPort, v)} />
            </Grid>
            {hasUnsavedBroker ? (
              <Box
                direction="row"
                justify="between"
                align="center"
                paddingX="sm"
                paddingY="xs"
                radius="sm"
                background="muted"
                border
                gap="xs"
              >
                <Text size="xs" muted>
                  Unsaved broker changes
                </Text>
                <Row gap="xs" align="center">
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onPress={() => {
                      set(draftBrokerBind, null)
                      set(draftBrokerPort, null)
                    }}
                  >
                    Reset
                  </Button>
                  <Button size="xs" variant="solid" tone="accent" disabled={busy} onPress={onSave}>
                    Save
                  </Button>
                </Row>
              </Box>
            ) : null}
          </Stack>
        </Stack>
      </Collapsible>

      {/* Danger zone — consistent Cancel (left) -> Confirm (right) order */}
      <Collapsible
        title="Uninstall everything"
        description="Remove hooks, skill, launcher & ~/.agents/command-queue here and on every set-up SSH host."
      >
        {read(confirmUninstall) ? (
          <ConfirmStrip
            prompt="Remove hooks, launcher & queue state here and on every set-up SSH host?"
            confirmLabel="Confirm uninstall"
            busy={busy}
            onCancel={() => set(confirmUninstall, false)}
            onConfirm={() => {
              set(confirmUninstall, false)
              void runAction('uninstall.all', () => plugin.request('uninstall.all'))
            }}
          />
        ) : (
          <Button size="sm" variant="outline" tone="danger" disabled={busy} onPress={() => set(confirmUninstall, true)}>
            Uninstall everything
          </Button>
        )}
      </Collapsible>
    </Stack>
  )
}

export default function Panel() {
  const data = read(panelState)
  const err = read(errorBanner)
  const busy = read(busyAction)

  if (!data) {
    return (
      <Box gap="sm" padding="md">
        <Row gap="xs" align="center">
          <Spinner label="Loading Command Queue" />
          <Text muted>Connecting to queue broker…</Text>
        </Row>
        {err ? (
          <Callout tone="danger" title="Could not load queue" icon="error">
            {err}
          </Callout>
        ) : null}
      </Box>
    )
  }

  const totalBusy = data.status.queues.reduce((sum, q) => sum + q.holders.length, 0)
  const totalWaiting = data.status.queues.reduce((sum, q) => sum + q.waiters.length, 0)
  const stalled = data.status.queues.reduce((sum, q) => sum + q.holders.filter((h) => h.stalled).length, 0)
  const hasAnyHook = hasAnyInstalledHook(data)
  const { fleetOnline, fleetTotal } = computeFleetSummary(data)

  // Panels saved by 0.2 and older can still hold the Lanes tab, which is now in Settings.
  const tab = read(activeTab) === 'lanes' ? 'settings' : read(activeTab)
  const hostsTabLabel = fleetOnline < fleetTotal ? `Hosts (${fleetOnline}/${fleetTotal})` : 'Hosts'

  return (
    <Box gap="sm" padding="none">
      {/* Compact top header */}
      <Row justify="between" align="center" gap="xs">
        <Row gap="xs" align="center">
          <Heading level={2}>Command Queue</Heading>
          {stalled > 0 ? (
            <Badge tone="warning">{stalled} stalled</Badge>
          ) : totalBusy > 0 ? (
            <Badge tone="accent">
              {totalBusy} active{totalWaiting > 0 ? ` · ${totalWaiting} queued` : ''}
            </Badge>
          ) : !hasAnyHook ? (
            <Badge tone="neutral">Setup needed</Badge>
          ) : (
            <Badge tone="neutral">Idle</Badge>
          )}
        </Row>
        <IconButton
          size="sm"
          variant="ghost"
          icon="refresh"
          label="Refresh queue state"
          disabled={busy !== null}
          onPress={() => void runAction('refresh', () => plugin.request('state.refresh'))}
        />
      </Row>

      {/* Compact text-only tabs so all 4 fit cleanly at narrow (~320px) sidebar widths */}
      <Tabs label="Command Queue sections" value={tab} onChange={(v) => set(activeTab, v)}>
        <Tab value="queue" label={totalBusy + totalWaiting > 0 ? `Queue (${totalBusy + totalWaiting})` : 'Queue'}>
          <QueueTab data={data} />
        </Tab>
        <Tab value="priority" label="Priority">
          <PriorityTab data={data} />
        </Tab>
        <Tab value="hosts" label={hostsTabLabel}>
          <HostsTab data={data} />
        </Tab>
        <Tab value="settings" label="Settings">
          <SettingsTab data={data} />
        </Tab>
      </Tabs>
    </Box>
  )
}
