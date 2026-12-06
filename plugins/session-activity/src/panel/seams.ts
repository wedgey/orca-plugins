// The props of the two components other tickets own. src/panel/ticket-row.tsx (#13) and src/panel/start-epic.tsx (#15)
// are replaced whole; the shell reads only these types, so neither ticket edits the shell.
import type { Epic, Ticket } from '../model/types'

export type TicketRowProps = {
  ticket: Ticket
  epic: Epic
  /** Whether the row is open. The shell owns it, so a "Go to" can open any row. */
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Date.now() at this render, for "N min ago" lines. */
  now: number
}

export type StartEpicProps = {
  /** Ids of the epics already running in this workspace. */
  runningEpicIds: string[]
  /**
   * The shell mounts StartEpic two ways, and each draws only its own part:
   * 'button' in the header, and 'form' as a Card below the header (when `open`).
   */
  placement: 'button' | 'form'
  /** Whether the form is open; the shell owns it so the button and the form stay in step. */
  open: boolean
  onOpenChange: (open: boolean) => void
}
