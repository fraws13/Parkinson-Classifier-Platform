import { z } from 'zod';

export const credentials = z.object({
  username: z.string().trim().min(1).max(254).transform(s => s.toLowerCase()),
  password: z.string().min(1).max(128),
}).strict();

export const changePassword = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(12).max(128),
}).strict().refine(value => value.currentPassword !== value.newPassword, {
  message: 'La nuova password deve essere diversa da quella attuale.',
  path: ['newPassword'],
});

export const totpCode = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Inserisci il codice a 6 cifre.'),
}).strict();

export const totpLogin = z.object({
  challengeToken: z.string().trim().min(20).max(200),
  code: z.string().trim().regex(/^\d{6}$/, 'Inserisci il codice a 6 cifre.'),
}).strict();

export const totpDisable = z.object({
  password: z.string().min(1).max(128),
  code: z.string().trim().regex(/^\d{6}$/, 'Inserisci il codice a 6 cifre.'),
}).strict();
