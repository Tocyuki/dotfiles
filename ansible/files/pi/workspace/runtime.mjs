import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Both the interactive extension and launchd's Node runner use this location.
export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
