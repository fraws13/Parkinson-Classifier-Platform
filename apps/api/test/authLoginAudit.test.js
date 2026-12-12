import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { createAuthService } from '../src/services/authService.js';

test('failed password login writes LOGIN_FAILED audit for a known active user', async () => {
  const passwordHash = await bcrypt.hash('correct-password', 4);
  const auditLogs = [];
  const user = {
    id: 'admin-1',
    name: 'Admin',
    email: 'admin@example.com',
    username: 'admin',
    role: 'ADMIN',
    active: true,
    passwordHash,
    totpEnabled: false,
    totpSecret: null,
  };
  const db = {
    user: {
      findFirst: async () => user,
    },
    auditLog: {
      create: async ({ data }) => {
        auditLogs.push(data);
        return data;
      },
    },
  };

  const auth = createAuthService(db);
  const result = await auth.login({ username: 'admin', password: 'wrong-password' });

  assert.equal(result, null);
  assert.equal(auditLogs.length, 1);
  assert.deepEqual(auditLogs[0], {
    actorId: 'admin-1',
    action: 'LOGIN_FAILED',
    targetId: 'admin-1',
  });
});

test('unknown username does not write an audit row (no actor FK)', async () => {
  const auditLogs = [];
  const db = {
    user: {
      findFirst: async () => null,
    },
    auditLog: {
      create: async ({ data }) => {
        auditLogs.push(data);
        return data;
      },
    },
  };

  const auth = createAuthService(db);
  const result = await auth.login({ username: 'nobody', password: 'anything' });

  assert.equal(result, null);
  assert.equal(auditLogs.length, 0);
});
