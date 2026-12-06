import { Text } from 'orca'
import type { TicketRowProps } from './seams'

// Placeholder: #13 replaces this file with the ticket row.
export function TicketRow({ ticket }: TicketRowProps) {
  return <Text>{`#${ticket.number} ${ticket.title}`}</Text>
}
