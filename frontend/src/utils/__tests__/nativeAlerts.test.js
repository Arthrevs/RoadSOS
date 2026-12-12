import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_CONFIG } from '../crashDetector';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: () => null,
}));

const { serviceOptions } = await import('../nativeTripLogger');

describe('serviceOptions (real alerts are opt-in)', () => {
  const contacts = [{ phone: '+91 98765-43210' }, { phone: '' }];

  it('field-test trips stay record-only', () => {
    expect(serviceOptions({ realAlerts: false }, contacts, 'Asha')).toEqual({ alerts: false, numbers: [], name: '' });
    expect(serviceOptions({}, contacts, 'Asha').alerts).toBe(false);
  });

  it('real alerts carry cleaned numbers and the name', () => {
    expect(serviceOptions({ realAlerts: true }, contacts, 'Asha')).toEqual({ alerts: true, numbers: ['+919876543210'], name: 'Asha' });
  });

  it('real alerts are off when no contact has a number', () => {
    expect(serviceOptions({ realAlerts: true }, [{ phone: ' ' }], 'Asha').alerts).toBe(false);
  });
});

describe('Java crash rule matches the JavaScript rule', () => {
  const java = readFileSync(
    resolve(__dirname, '../../../android/app/src/main/java/in/roadsos/fieldtest/CrashRule.java'),
    'utf8',
  );
  const constant = (name) => {
    const m = java.match(new RegExp(`${name}\\s*=\\s*([\\d_.]+)`));
    return m ? Number(m[1].replace(/_/g, '')) : NaN;
  };

  it.each([
    ['VELOCITY_WINDOW_MS', 'velocityWindowMs'],
    ['SPEED_FROM_KMH', 'speedFromKmh'],
    ['SPEED_TO_KMH', 'speedToKmh'],
    ['DROP_MAX_MS', 'dropMaxMs'],
    ['MIN_SUSTAINED_SAMPLES', 'minSustainedSamples'],
    ['G_THRESHOLD', 'gThreshold'],
    ['ACCEL_CONFIRM_MS', 'accelConfirmMs'],
    ['COOLDOWN_MS', 'cooldownMs'],
  ])('%s equals %s', (javaName, jsName) => {
    expect(constant(javaName)).toBe(DEFAULT_CONFIG[jsName]);
  });
});
