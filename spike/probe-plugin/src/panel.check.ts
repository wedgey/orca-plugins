// orca plugin check renders the panel once, before any probe runs.
import { defineCheck } from 'orca/testing'

export default defineCheck({ fresh: {} })
