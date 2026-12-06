import { defineCheck } from 'orca/testing'
import { epicEnd } from './scenarios/epic-end'
import { empty } from './scenarios/empty'
import { reply } from './scenarios/reply'
import { shell } from './scenarios/shell'
import { startEpic } from './scenarios/start-epic'
import { statusBar } from './scenarios/status-bar'
import { ticketRow } from './scenarios/ticket-row'

export default defineCheck({ ...empty, ...epicEnd, ...reply, ...shell, ...startEpic, ...statusBar, ...ticketRow })
