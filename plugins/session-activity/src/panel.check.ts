import { defineCheck } from 'orca/testing'
import { empty } from './scenarios/empty'
import { shell } from './scenarios/shell'
import { statusBar } from './scenarios/status-bar'
import { ticketRow } from './scenarios/ticket-row'

export default defineCheck({ ...empty, ...shell, ...statusBar, ...ticketRow })
