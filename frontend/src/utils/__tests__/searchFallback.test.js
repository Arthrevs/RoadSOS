import { describe, it, expect } from 'vitest';
import { hasContacts, withServerPlace } from '../searchFallback';

describe('empty server replies', () => {
  it('counts an empty or missing list as no result', () => {
    expect(hasContacts({ contacts: [], count: 0 })).toBe(false);
    expect(hasContacts(null)).toBe(false);
    expect(hasContacts({ contacts: [{ name: 'A' }] })).toBe(true);
  });

  it('keeps the place and country found by the server', () => {
    const out = withServerPlace(
      { contacts: [{ name: 'A' }], landmark: null, country_code: 'US' },
      { contacts: [], landmark: 'MG Road', country_code: 'IN' },
    );
    expect(out.landmark).toBe('MG Road');
    expect(out.country_code).toBe('IN');
    expect(out.contacts).toHaveLength(1);
  });

  it('leaves the fallback as it is when the server found nothing', () => {
    expect(withServerPlace({ country_code: 'IN', landmark: 'X' }, undefined).country_code).toBe('IN');
  });
});
