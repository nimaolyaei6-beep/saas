import { PasswordService } from '../../src/auth/password.service.js';
import { redactSensitiveObject, redactSensitiveText } from '../../src/common/logger/sanitized-logger.js';
import { evaluateSubscriptionEffectiveStatus } from '../../src/subscriptions/subscriptions.service.js';
import { SubscriptionStatus } from '../../generated/prisma/client.js';

describe('PasswordService (Argon2id), Log Redaction, and Effective Subscription Status', () => {
  it('hashes passwords with Argon2id and verifies matching/non-matching passwords', async () => {
    const service = new PasswordService();
    await service.onModuleInit();

    const hash = await service.hash('MyStr0ng!Pass#2026');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await service.verify(hash, 'MyStr0ng!Pass#2026')).toBe(true);
    expect(await service.verify(hash, 'wrong-password')).toBe(false);
  });

  it('redacts sensitive secrets, bearer tokens, and postgres connection strings', () => {
    const text = 'Error connecting to postgresql://admin:superpass@localhost:5432/identity_db with Bearer eyJhbGciOiJIUzI1NiJ9.abc.def';
    const sanitized = redactSensitiveText(text);
    expect(sanitized).not.toContain('superpass');
    expect(sanitized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(sanitized).toContain('postgresql://[REDACTED]');
    expect(sanitized).toContain('Bearer [REDACTED]');

    const obj = redactSensitiveObject({
      passwordHash: '$argon2id$secret',
      'x-internal-service-key': 'top-secret',
      safeField: 'hello',
    }) as Record<string, unknown>;
    expect(obj.passwordHash).toBe('[REDACTED]');
    expect(obj['x-internal-service-key']).toBe('[REDACTED]');
    expect(obj.safeField).toBe('hello');
  });

  it('evaluates overdue ACTIVE subscriptions as EXPIRED even before cron runs', () => {
    const now = new Date('2026-12-23T12:00:00Z');
    const overdue = evaluateSubscriptionEffectiveStatus(
      {
        status: SubscriptionStatus.ACTIVE,
        endsAt: new Date('2026-12-23T11:59:59Z'),
      },
      now,
    );
    expect(overdue.effectiveStatus).toBe(SubscriptionStatus.EXPIRED);
    expect(overdue.isCurrentlyValid).toBe(false);

    const valid = evaluateSubscriptionEffectiveStatus(
      {
        status: SubscriptionStatus.ACTIVE,
        endsAt: new Date('2026-12-24T12:00:00Z'),
      },
      now,
    );
    expect(valid.effectiveStatus).toBe(SubscriptionStatus.ACTIVE);
    expect(valid.isCurrentlyValid).toBe(true);
  });
});
