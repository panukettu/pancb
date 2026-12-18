import { z } from "zod";

import {
  boardDocumentSchema,
  appSettingsSchema,
  keybindingsSchema,
} from "../src/shared/model/schema.ts";

const schemas = {
  board: boardDocumentSchema,
  settings: appSettingsSchema,
  keybindings: keybindingsSchema,
};

for (const [name, schema] of Object.entries(schemas)) {
  const path = new URL(`../schemas/${name}.schema.json`, import.meta.url);
  const json = z.toJSONSchema(schema, { reused: "ref" });
  await Bun.write(path, `${JSON.stringify(json, null, 2)}\n`);
}
