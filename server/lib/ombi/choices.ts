import { z } from 'zod';
import type { OmbiReport } from './import';
import { mappings } from './source';

const savedChoices = z.strictObject({
  version: z.literal(1),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  mapping: mappings,
});

// A matching fingerprint prevents accidental reuse across sources. It is
// not authentication. Never accept names, credentials or a reviewed digest.
export function readChoices(input: unknown, report: OmbiReport) {
  const result = savedChoices.safeParse(input);
  if (!result.success || result.data.fingerprint !== report.mappingFingerprint)
    return;
  const { users, media } = result.data.mapping;
  const owners = new Set(report.owners.map((owner) => owner.id));
  const targets = new Set(report.users.map((user) => user.id));
  const requests = new Set(report.rows.map((row) => row.key));
  if (
    Object.entries(users).some(
      ([id, target]) => !owners.has(id) || !targets.has(target)
    ) ||
    Object.keys(media).some((key) => !requests.has(key))
  )
    return;
  return { users, media };
}
