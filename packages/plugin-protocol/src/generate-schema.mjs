import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { DatabaseSchema, ManifestSchema, WidgetsFileSchema } from './index.ts';

// Semantic path, namespace and cross-reference checks also run in the native host.
const schema = z.toJSONSchema(ManifestSchema, {
  target: 'draft-7',
  io: 'input',
  unrepresentable: 'any',
});
writeFileSync(
  new URL('../schemas/manifest.schema.json', import.meta.url),
  `${JSON.stringify({ ...schema, $id: 'https://islune.app/schemas/plugin-manifest-v1.json', title: 'Islune Plugin Manifest v1' }, null, 2)}\n`,
);

writeFileSync(
  new URL('../schemas/widgets.schema.json', import.meta.url),
  JSON.stringify(z.toJSONSchema(WidgetsFileSchema, { target: 'draft-7', io: 'input' }), null, 2) +
    '\n',
);

writeFileSync(
  new URL('../schemas/database.schema.json', import.meta.url),
  JSON.stringify(z.toJSONSchema(DatabaseSchema, { target: 'draft-7', io: 'input' }), null, 2) +
    '\n',
);
