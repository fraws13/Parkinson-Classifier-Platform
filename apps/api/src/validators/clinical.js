import { readFileSync } from 'node:fs';
import { z } from 'zod';

export const featureSchema = JSON.parse(readFileSync(new URL('../../../../contracts/feature_schema.json', import.meta.url), 'utf8'));
const fields = Object.fromEntries(featureSchema.feature_names.map(name => [name,
  (name.endsWith('_pct') ? z.number().finite().min(0).max(1) : z.number().finite()).nullable(),
]));
export const features = z.object(fields).strict().refine(value => Object.values(value).some(v => v !== null), 'Inserisci almeno una misura numerica.');
export const newPatient = z.object({
  name: z.string().trim().min(2).max(100),
}).strict();
const informedConsent = z.boolean().refine(value => value === true, {
  message: 'Consenso informato obbligatorio (Art. 6 GDPR).',
});

export const newAssessment = z.object({
  features,
  informedConsent,
}).strict();

export const predictRequest = z.object({
  informedConsent,
}).strict();

export const clinicalFeedback = z.object({
  kind: z.enum(['CONFIRMED', 'CORRECTED']),
  clinicalLabel: z.enum(['H', 'PD']).optional(),
  note: z.string().trim().max(500).optional(),
  pendingToken: z.string().min(10).max(2048).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.kind === 'CORRECTED' && !value.clinicalLabel) {
    ctx.addIssue({
      code: 'custom',
      path: ['clinicalLabel'],
      message: 'Specifica la classe clinica corretta (H o PD).',
    });
  }
  if (value.kind === 'CORRECTED' && !value.note) {
    ctx.addIssue({
      code: 'custom',
      path: ['note'],
      message: 'In correzione manuale la nota clinica è obbligatoria.',
    });
  }
});
