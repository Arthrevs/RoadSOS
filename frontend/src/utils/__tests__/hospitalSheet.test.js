import { describe, it, expect } from 'vitest';
import { osmToRows, parseAnswer, parseCsv, sheetToHospitals, toCsv } from '../hospitalSheet';

describe('CSV round trip', () => {
  it('keeps commas, quotes and newlines inside fields', () => {
    const rows = [{ id: 'a', name: 'St. Mary\'s, "Main" Hospital', notes: 'line 1\nline 2' }];
    const back = parseCsv(toCsv(rows, ['id', 'name', 'notes']));
    expect(back).toEqual([{ id: 'a', name: 'St. Mary\'s, "Main" Hospital', notes: 'line 1\nline 2' }]);
  });

  it('handles Excel output: BOM, CRLF and blank lines', () => {
    expect(parseCsv('﻿id,name\r\nx,Y\r\n\r\n')).toEqual([{ id: 'x', name: 'Y' }]);
  });
});

describe('parseAnswer', () => {
  it('reads yes and no in common forms', () => {
    expect(parseAnswer('Yes')).toBe(true);
    expect(parseAnswer('haan')).toBe(true);
    expect(parseAnswer('N')).toBe(false);
  });

  it('anything else is unknown, never yes', () => {
    expect(parseAnswer('unsure')).toBeNull();
    expect(parseAnswer('')).toBeNull();
    expect(parseAnswer('sometimes')).toBeNull();
  });
});

describe('sheetToHospitals', () => {
  const base = { id: 'h1', name: 'District Hospital', lat: '20.3', lon: '85.8', verified_on: '2026-12-14', emergency_24x7: 'yes', ct_24x7: 'no', icu: 'unsure', spoke_to: 'casualty desk' };

  it('converts a called hospital', () => {
    const { hospitals, problems } = sheetToHospitals([base]);
    expect(problems).toEqual([]);
    expect(hospitals[0]).toMatchObject({ id: 'h1', lat: 20.3, emergency_24x7: true, ct_24x7: false, icu: null, blood_bank: null, source: 'phone call: casualty desk' });
  });

  it('skips rows not yet called', () => {
    expect(sheetToHospitals([{ ...base, verified_on: '' }]).hospitals).toEqual([]);
  });

  it('reports bad rows instead of guessing', () => {
    const { hospitals, problems } = sheetToHospitals([
      { ...base, lat: 'abc' },
      { ...base, id: 'h2', verified_on: '14/12/2026' },
      base,
      { ...base },
    ]);
    expect(hospitals).toHaveLength(1);
    expect(problems).toHaveLength(3);
    expect(problems.join(' ')).toMatch(/bad coordinates.*YYYY-MM-DD.*duplicate/s);
  });
});

describe('osmToRows', () => {
  it('uses node or way centre, skips unnamed places, sorts nearest first', () => {
    const rows = osmToRows([
      { type: 'way', id: 2, center: { lat: 20.5, lon: 85.8 }, tags: { name: 'Far Hospital', phone: '+91 1' } },
      { type: 'node', id: 1, lat: 20.31, lon: 85.8, tags: { name: 'Near Hospital', healthcare: 'hospital' } },
      { type: 'node', id: 3, lat: 20.3, lon: 85.8, tags: {} },
    ], { lat: 20.3, lon: 85.8 });
    expect(rows.map((r) => r.id)).toEqual(['osm-node-1', 'osm-way-2']);
    expect(rows[1].phone).toBe('+91 1');
  });
});
