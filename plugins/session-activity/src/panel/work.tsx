import { Badge, Box, Callout, Collapsible, Link, Row, Stack, Text, read, update } from 'orca'
import type { AgentNow, Workspace } from '../model/types'
import { SessionLink } from './lane-link'
import { PrParts } from './pr-parts'
import { openDetailsAtom } from './shell-state'
import { agentLine, cardsOf, placeLine, workBadge, workLine } from './work/derive'

const OpenSession = ({ w }: { w: Workspace }) => (w.agent ? <SessionLink input={{ kind: 'workspace', workspaceId: w.id }} place="workspace" label="Open session" /> : null)

function LinksRow({ w }: { w: Workspace }) {
  if (!w.issue && !w.pr) return null
  return (
    <Row gap="sm" align="center" wrap>
      {w.issue && (w.issue.url ? <Link href={w.issue.url}>{w.issue.label}</Link> : <Text size="xs">{w.issue.label}</Text>)}
      {w.pr && <PrParts pr={w.pr} />}
    </Row>
  )
}

/** One workspace's work, with or without a ticket: what it is, what its agent does now, its PR, and where it runs. */
export function WorkCard({ w, now }: { w: Workspace; now: number }) {
  const badge = workBadge(w)
  const line = workLine(w, now)
  const asks = w.agent?.state === 'Needs you'
  return (
    <Box border radius="md" padding="sm">
      <Stack gap="xs">
        <Row gap="sm" align="start" wrap>
          {/* width 0% keeps a long title from sizing the Box, so it wraps beside the Badge. */}
          <Box grow width="0%" minWidth={180}>
            <Text weight="medium">{w.title}</Text>
          </Box>
          {badge && <Badge tone={badge.tone}>{badge.text}</Badge>}
        </Row>
        {line && <Text size="xs">{line}</Text>}
        {asks && (
          <Callout tone="warning" icon="warning" title={w.agent?.message ?? 'The session is waiting for you.'}>
            <OpenSession w={w} />
          </Callout>
        )}
        <LinksRow w={w} />
        <Text muted size="xs">{placeLine(w)}</Text>
        {!asks && <OpenSession w={w} />}
      </Stack>
    </Box>
  )
}

/** The work no ticket, run or epic shows: the focused workspace first, then those made from it, the quiet ones folded. */
export function WorkList({ workspaces, now }: { workspaces: readonly Workspace[]; now: number }) {
  const { focused, others, quiet } = cardsOf(workspaces)
  if (!focused && !others.length && !quiet.length) return null
  const open = read(openDetailsAtom)['quiet-workspaces'] ?? false
  return (
    <Stack gap="sm">
      {focused && <WorkCard w={focused} now={now} />}
      {others.length > 0 && <Text muted size="xs">Other workspaces</Text>}
      {others.map((w) => <WorkCard key={w.id} w={w} now={now} />)}
      {quiet.length > 0 && (
        <Collapsible title={`${quiet.length} idle ${quiet.length === 1 ? 'workspace' : 'workspaces'}`} open={open} onChange={(o) => update(openDetailsAtom, (m) => ({ ...m, 'quiet-workspaces': o }))}>
          <Stack gap="sm">{quiet.map((w) => <WorkCard key={w.id} w={w} now={now} />)}</Stack>
        </Collapsible>
      )}
    </Stack>
  )
}

/** The agent of an open row, and what it does this moment. */
export function AgentText({ agent, now, who }: { agent: AgentNow | null | undefined; now: number; who?: string }) {
  if (!agent) return null
  const line = agentLine(agent, now)
  return <Text size="xs" muted={agent.state === 'Idle'} tone={agent.state === 'Needs you' ? 'warning' : undefined}>{[who ? `${who}: ${line}` : line, agent.step].filter(Boolean).join(' · ')}</Text>
}
