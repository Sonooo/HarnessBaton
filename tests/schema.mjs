import { writeFileSync } from "node:fs";
import { z } from "zod";
import {
  manifest,
  workspace,
  event,
  manifestV2,
  sessionMetaV2,
  messageV2,
} from "../dist/model.js";
for (const [name, schema] of Object.entries({ manifest, workspace, event }))
  writeFileSync(
    "schema/" + name + ".v1.json",
    JSON.stringify(z.toJSONSchema(schema), null, 2) + "\n",
  );
for (const [name, schema] of Object.entries({
  manifest: manifestV2,
  session: sessionMetaV2,
  message: messageV2,
}))
  writeFileSync(
    "schema/" + name + ".v2.json",
    JSON.stringify(z.toJSONSchema(schema), null, 2) + "\n",
  );
