import { defineCheck } from 'orca/testing'
import { empty } from './scenarios/empty'
import { shell } from './scenarios/shell'

export default defineCheck({ ...empty, ...shell })
