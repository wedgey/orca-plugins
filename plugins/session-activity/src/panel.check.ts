import { defineCheck } from 'orca/testing'
import { epicEnd } from './scenarios/epic-end'
import { empty } from './scenarios/empty'
import { shell } from './scenarios/shell'
import { statusBar } from './scenarios/status-bar'
import { ticketRow } from './scenarios/ticket-row'

export default defineCheck({ ...empty, ...epicEnd, ...shell, ...statusBar, ...ticketRow })
