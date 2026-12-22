import { Text } from 'orca'
import type { PullRequest } from '../model/types'
import { prSegments } from './ticket-row/derive'
import { WebLink } from './web-link'

/**
 * "PR #n" and its facts as separate items of a wrapping Row, spaced by its gap.
 * shortcut: atoms cannot see where a Row wraps, so a "·" between items could start or end a line (§12c.4); the gap stands in for it until the host draws separators.
 */
export function PrParts({ pr, checksOnly = false }: { pr: PullRequest; checksOnly?: boolean }) {
  const parts = prSegments(pr).filter((s) => !checksOnly || (s.text !== pr.state && s.text !== pr.review))
  return (
    <>
      <WebLink href={pr.url}>{`PR #${pr.number}`}</WebLink>
      {parts.map((s) => <Text key={s.text} size="xs" tone={s.tone}>{s.text}</Text>)}
    </>
  )
}
