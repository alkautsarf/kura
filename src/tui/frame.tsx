// What every view gets from the app.
import type { Look, Place } from "../look/index.ts";

export interface ViewProps { look: Look; place: Place }
