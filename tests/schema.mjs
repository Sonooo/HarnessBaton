import { writeFileSync } from "node:fs";
import { z } from "zod";
import { manifest, workspace, event } from "../dist/model.js";
for (const [name, schema] of Object.entries({ manifest, workspace, event }))
  writeFileSync(
    "schema/" + name + ".v1.json",
    JSON.stringify(z.toJSONSchema(schema), null, 2) + "\n",
  );
