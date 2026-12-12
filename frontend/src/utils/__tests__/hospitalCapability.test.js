import { describe, it, expect } from 'vitest';
import {
  STATUS,
  annotateContacts,
  findRecord,
  nearestVsCapable,
  orderHospitalsByCapability,
  statusFor,
} from '../hospitalCapability';

const data = {
  profiles: { major: ['emergency_24x7', 'ct_24x7', 'general_surgeon_24x7'] },
  hospitals: [
    { id: 'phc', name: 'Town PHC', lat: 20.30, lon: 85.82, emergency_24x7: true, ct_24x7: false, general_surgeon_24x7: false, verified_on: '2026-12-14' },
    { id: 'dh', name: 'District Hospital', lat: 20.40, lon: 85.82, emergency_24x7: true, ct_24x7: true, general_surgeon_24x7: true, verified_on: '2026-12-14' },
    { id: 'pvt', name: 'City Nursing Home', lat: 20.31, lon: 85.83, emergency_24x7: true, ct_24x7: null, general_surgeon_24x7: true },
  ],
};

describe('statusFor', () => {
  it('can treat only when every requirement is confirmed', () => {
    expect(statusFor(data.hospitals[1], 'major', data).status).toBe(STATUS.CAN);
  });

  it('any confirmed gap means cannot treat, and names the gap', () => {
    const s = statusFor(data.hospitals[0], 'major', data);
    expect(s.status).toBe(STATUS.CANNOT);
    expect(s.missing).toEqual(['ct_24x7', 'general_surgeon_24x7']);
  });

  it('an unconfirmed field is never counted as yes', () => {
    const s = statusFor(data.hospitals[2], 'major', data);
    expect(s.status).toBe(STATUS.UNKNOWN);
    expect(s.unconfirmed).toEqual(['ct_24x7']);
  });

  it('an unknown injury profile gives unknown', () => {
    expect(statusFor(data.hospitals[1], 'burns', data).status).toBe(STATUS.UNKNOWN);
  });
});

describe('findRecord', () => {
  it('matches a search result at the same place', () => {
    expect(findRecord({ name: 'Govt Hospital', lat: 20.4005, lon: 85.8202 }, data)?.id).toBe('dh');
  });

  it('matches by name a little further away', () => {
    expect(findRecord({ name: 'district hospital', lat: 20.41, lon: 85.82 }, data)?.id).toBe('dh');
  });

  it('does not match an unrelated place', () => {
    expect(findRecord({ name: 'Somewhere', lat: 21.0, lon: 86.0 }, data)).toBeNull();
  });
});

describe('annotateContacts and ordering', () => {
  const here = { lat: 20.30, lon: 85.82 };
  const contacts = [
    { id: 'amb', category: 'ambulance', name: '108', distance: 0 },
    { id: 'a', category: 'hospital', name: 'Town PHC', lat: 20.30, lon: 85.82, distance: 0.1 },
    { id: 'pol', category: 'police', name: 'Police', distance: 1 },
  ];

  it('tags matched hospitals and adds checked hospitals the search missed', () => {
    const out = annotateContacts(contacts, here, 'major', data);
    expect(out.find((c) => c.id === 'a').capability.status).toBe(STATUS.CANNOT);
    expect(out.some((c) => c.id === 'checked-dh')).toBe(true);
    expect(out.find((c) => c.id === 'amb').capability).toBeUndefined();
  });

  it('does not add the same checked hospital twice when run again', () => {
    const once = annotateContacts(contacts, here, 'major', data);
    const twice = annotateContacts(once, here, 'major', data);
    expect(twice.filter((c) => c.id === 'checked-dh')).toHaveLength(1);
  });

  it('puts the hospital that can treat first, keeping other contacts in place', () => {
    const out = orderHospitalsByCapability(annotateContacts(contacts, here, 'major', data));
    expect(out[0].id).toBe('amb');
    expect(out[1].id).toBe('checked-dh');
    expect(out[2].id).toBe('pol');
    expect(out.map((c) => c.id)).toContain('a');
  });
});

describe('nearestVsCapable', () => {
  it('reports when the nearest hospital cannot treat', () => {
    const r = nearestVsCapable({ lat: 20.30, lon: 85.82 }, 'major', data);
    expect(r.nearest.id).toBe('phc');
    expect(r.nearestCapable.id).toBe('dh');
    expect(r.nearestCanTreat).toBe(false);
    expect(r.nearestCapable.km).toBeGreaterThan(10);
  });

  it('reports no capable hospital when none is confirmed', () => {
    const r = nearestVsCapable({ lat: 20.30, lon: 85.82 }, 'major', { ...data, hospitals: [data.hospitals[0]] });
    expect(r.nearestCapable).toBeNull();
    expect(r.nearestCanTreat).toBe(false);
  });
});
