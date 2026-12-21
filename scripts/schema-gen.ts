import { format } from "oxfmt";
import { z } from "zod";

import config from "../oxfmt.config.mts";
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
  const { code, errors } = await format(path.pathname, JSON.stringify(json, null, 2), config);
  if (errors[0]) {
    throw new Error(`${name} schema: ${errors[0].message}`);
  }
  await Bun.write(path, code);
}
