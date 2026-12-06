// src/panel.check.ts
import { defineCheck } from "orca/testing";

// src/scenarios/empty.ts
var empty = { empty: {} };

// src/panel.check.ts
var panel_check_default = defineCheck({ ...empty });
export {
  panel_check_default as default
};
